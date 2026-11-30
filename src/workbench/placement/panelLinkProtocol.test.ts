import { describe, expect, it } from "vitest";
import { createRoot } from "solid-js";
import { recordingIds, uid, withPresetIds } from "./ids";
import {
  INVOKE_METHODS,
  LOCAL_METHODS,
  REPLAY_METHODS,
  REFUSED_METHODS,
  STATE_READERS,
  STORE_ACCESSORS,
  pack,
  parseGuestMessage,
  parseHostMessage,
  unpack,
} from "./panelLinkProtocol";
import { createPlacementStore, type PlacementStore } from "./store";

describe("ids", () => {
  it("generates unique, prefixed ids", () => {
    const ids = new Set(Array.from({ length: 500 }, () => uid("c")));
    expect(ids.size).toBe(500);
    expect([...ids].every((id) => id.startsWith("c-"))).toBe(true);
  });

  it("records the ids a call generates and replays them in order", () => {
    const first = recordingIds(() => [uid("board"), uid("mapping"), uid("c")]);
    expect(first.ids).toEqual(first.result);
    expect(first.ids.every((id) => id.includes("-"))).toBe(true);

    const replayed = withPresetIds(first.ids, () => [uid("board"), uid("mapping"), uid("c")]);
    expect(replayed).toEqual(first.ids);
    // Outside a replay nothing is recorded or consumed.
    const fresh = uid("x");
    expect(first.ids).not.toContain(fresh);
    expect(recordingIds(() => 1).ids).toEqual([]);
  });

  it("mints fresh ids for extra calls, drops unused presets, and restores outer contexts", () => {
    const presets = ["p-1-aaaaaa", "p-2-bbbbbb"];
    const [a, b, c] = withPresetIds(presets, () => [uid("p"), uid("p"), uid("p")]);
    expect([a, b]).toEqual(presets);
    expect(presets).not.toContain(c);
    const outer = withPresetIds(["outer-1-cccccc"], () =>
      withPresetIds(["inner-1-dddddd"], () => uid("q")),
    );
    expect(outer).toBe("inner-1-dddddd");
    // After the nested call the outer preset is still in force.
    const outerOnly = withPresetIds(["outer-2-eeeeee"], () => {
      withPresetIds([], () => uid("q"));
      return uid("q");
    });
    expect(outerOnly).toBe("outer-2-eeeeee");
  });

  it("restores the recording context when the call throws", () => {
    expect(() => recordingIds(() => { throw new Error("boom"); })).toThrow("boom");
    const after = recordingIds(() => uid("z"));
    expect(after.ids).toHaveLength(1);
  });
});

describe("undefined packing", () => {
  it("survives a JSON round trip everywhere undefined can hide", () => {
    const args = [{ imageHash: undefined, imageHashes: ["h2"], nested: { a: undefined } }, undefined, [undefined, 1]];
    const wire = JSON.parse(JSON.stringify(pack(args)));
    expect(wire).not.toContain(undefined);
    const restored = unpack(wire) as unknown[];
    expect(restored).toEqual(args);
    expect(restored[1]).toBeUndefined();
    expect(restored[0]).toHaveProperty("imageHash", undefined);
    expect("imageHash" in (restored[0] as object)).toBe(true);
  });

  it("leaves every other value alone", () => {
    for (const value of [null, 0, "", false, { a: 1 }, [1], { $undefined: false }, { $undefined: true, other: 1 }]) {
      expect(unpack(pack(value))).toEqual(value);
    }
    expect(unpack({ $undefined: true })).toBeUndefined();
  });
});

describe("message validation", () => {
  it("accepts well-formed guest messages and rejects the rest", () => {
    expect(parseGuestMessage({ kind: "hello" })).toEqual({ kind: "hello" });
    expect(parseGuestMessage({ kind: "resync" })).toEqual({ kind: "resync" });
    expect(parseGuestMessage({ kind: "show", tab: 2 })).toEqual({ kind: "show", tab: 2 });
    const op = { kind: "op", session: 3, method: "addComponent", args: [{ a: 1 }], ids: ["c-1-x"] };
    expect(parseGuestMessage(op)).toEqual(op);
    for (const bad of [
      null, "hello", [], { kind: "nope" }, { kind: "op" },
      { ...op, session: "3" }, { ...op, args: {} }, { ...op, ids: [1] }, { ...op, ids: undefined },
      { kind: "show", tab: -1 }, { kind: "show", tab: 1.5 },
    ]) {
      expect(parseGuestMessage(bad)).toBeNull();
    }
  });

  it("accepts well-formed frames and reveals, drops unknown fields, rejects malformed ones", () => {
    const full = parseHostMessage({
      kind: "frame", session: 1, seq: 2, doc: { name: "x" }, path: null, saveState: "dirty",
      status: "Unsaved changes", canUndo: true, canRedo: false, tool: "rect", selectedIds: ["a"],
      theme: "light", extra: 1,
    });
    expect(full).toEqual({
      kind: "frame", session: 1, seq: 2, doc: { name: "x" }, path: null, saveState: "dirty",
      status: "Unsaved changes", canUndo: true, canRedo: false, tool: "rect", selectedIds: ["a"], theme: "light",
    });
    const patch = parseHostMessage({ kind: "frame", session: 1, seq: 3, patch: { $patch: true, remove: ["a"] } });
    expect(patch).toEqual({ kind: "frame", session: 1, seq: 3, patch: { $patch: true, remove: ["a"] } });
    // A full "no project" frame keeps its null document.
    expect(parseHostMessage({ kind: "frame", session: 2, seq: 4, doc: null })).toMatchObject({ doc: null });
    const reveal = parseHostMessage({ kind: "reveal", session: 1, tabId: "t", componentIds: ["c"] });
    expect(reveal).toEqual({ kind: "reveal", session: 1, tabId: "t", componentIds: ["c"] });
    // Out-of-vocabulary scalars are dropped rather than trusted.
    expect(parseHostMessage({ kind: "frame", session: 1, seq: 1, saveState: "bogus", tool: "nope", theme: "blue", canUndo: "yes" })).toEqual({ kind: "frame", session: 1, seq: 1 });
    for (const bad of [
      null, { kind: "op" }, { kind: "frame", seq: 1 }, { kind: "frame", session: 1 }, { kind: "frame", session: 1, seq: "1" },
      { kind: "reveal", session: 1, tabId: "t" }, { kind: "reveal", session: 1, componentIds: ["c"] },
    ]) {
      expect(parseHostMessage(bad)).toBeNull();
    }
  });

  it("names existing store methods only, split by how the authority runs them", () => {
    withStore({}, (store) => {
      const names = new Set(Object.keys(store));
      for (const method of [...REPLAY_METHODS, ...INVOKE_METHODS]) {
        expect(names.has(method), method).toBe(true);
        expect(typeof (store as unknown as Record<string, unknown>)[method]).toBe("function");
      }
      for (const method of REPLAY_METHODS) expect(INVOKE_METHODS.has(method), method).toBe(false);
      // View-only state and window-local members never travel.
      for (const local of ["setView", "setViewport", "turnView", "resetViewOrientation", "visual", "dispose"]) {
        expect(REPLAY_METHODS.has(local), local).toBe(false);
        expect(INVOKE_METHODS.has(local), local).toBe(false);
      }
    });
  });

  it("classifies every store member exactly once, so nothing reaches a detached window unclassified", () => {
    withStore({ replica: true }, (store) => {
      const groups = { REPLAY_METHODS, INVOKE_METHODS, LOCAL_METHODS, REFUSED_METHODS, STORE_ACCESSORS };
      for (const name of Object.keys(store)) {
        // The mirror port itself is the link's business, not a call.
        if (name === "replica") continue;
        const hits = Object.entries(groups).filter(([, set]) => set.has(name)).map(([group]) => group);
        expect(hits, `${name} is classified as: ${hits.join(", ") || "nothing"}`).toHaveLength(1);
      }
      // No stale entry names a member that no longer exists.
      for (const [group, set] of Object.entries(groups)) {
        for (const name of set) expect(name in store, `${group}: ${name}`).toBe(true);
      }
      // What reads panel state on the authority is replayed, never invoked.
      for (const reader of STATE_READERS) expect(REPLAY_METHODS.has(reader), reader).toBe(true);
    });
  });
});

/** Runs `run` with a fresh store under a reactive root, then disposes both. */
function withStore(options: { replica?: boolean }, run: (store: PlacementStore) => void) {
  createRoot((dispose) => {
    const store = createPlacementStore({}, undefined, undefined, options);
    try {
      run(store);
    } finally {
      store.dispose();
      dispose();
    }
  });
}
