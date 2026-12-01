import { describe, expect, it } from "vitest";
import { createRoot } from "solid-js";
import { recordingIds, uid, withPresetIds } from "./ids";
import {
  ELECTRICAL_ACCESSORS,
  ELECTRICAL_FORWARDED_METHODS,
  ELECTRICAL_LOCAL_METHODS,
  ELECTRICAL_REFUSED_METHODS,
  INVOKE_METHODS,
  LOCAL_METHODS,
  REPLAY_METHODS,
  REFUSED_METHODS,
  STATE_READERS,
  STORE_ACCESSORS,
  VISUAL_ACCESSORS,
  VISUAL_REFUSED_METHODS,
  VISUAL_REPLAY_METHODS,
  isEdit,
  pack,
  parseCrossProbe,
  parseGuestMessage,
  parseHostMessage,
  unpack,
  type ElectricalMirror,
} from "./panelLinkProtocol";
import { createPlacementStore, type PlacementStore } from "./store";
import { createReplicaLink } from "./replicaStore";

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

  it("keeps a removed schematic wire removed on the way to the authority", () => {
    // A wire deleted in a detached Schematic is a change whose `after` is
    // undefined. Plain JSON would drop the key, and the authority's worker
    // would see a change that sets nothing.
    const removal = {
      path: ["schematic", "wires", { id: "w" }],
      before: { id: "w", points: [{ x: 0, y: 0 }] },
      after: undefined,
    };
    const restored = unpack(JSON.parse(JSON.stringify(pack([removal])))) as typeof removal[];
    expect(restored).toEqual([removal]);
    expect("after" in restored[0]).toBe(true);
    expect(restored[0].after).toBeUndefined();
  });
});

describe("message validation", () => {
  it("accepts well-formed guest messages and rejects the rest", () => {
    expect(parseGuestMessage({ kind: "hello", from: "mapping" })).toEqual({ kind: "hello", from: "mapping" });
    expect(parseGuestMessage({ kind: "resync", from: "schematic" })).toEqual({ kind: "resync", from: "schematic" });
    expect(parseGuestMessage({ kind: "show", from: "schematic", tab: 2 })).toEqual({ kind: "show", from: "schematic", tab: 2 });
    expect(parseGuestMessage({ kind: "show", from: "schematic", tab: 2, replace: ["c1"] })).toEqual({
      kind: "show",
      from: "schematic",
      tab: 2,
      replace: ["c1"],
    });
    const op = { kind: "op", from: "mapping", session: 3, method: "addComponent", args: [{ a: 1 }], ids: ["c-1-x"] };
    expect(parseGuestMessage(op)).toEqual(op);
    // The optional flags travel only when well-formed.
    expect(parseGuestMessage({ ...op, changed: false, opId: 4 })).toEqual({ ...op, changed: false, opId: 4 });
    expect(parseGuestMessage({ ...op, changed: "yes", opId: 0 })).toEqual(op);
    // A malformed replacement list is ignored, not trusted: the tab shows
    // and the Visual Editor opens no flow for ids it cannot read.
    expect(parseGuestMessage({ kind: "show", from: "mapping", tab: 2, replace: "c1" })).toEqual({
      kind: "show",
      from: "mapping",
      tab: 2,
    });
    for (const bad of [
      null, "hello", [], { kind: "nope" }, { kind: "op" },
      // A message from no known panel window is nobody's: the authority
      // routes by sender, so an unstamped one is dropped outright.
      { kind: "hello" }, { kind: "hello", from: "main" }, { kind: "hello", from: "Mapping" },
      { ...op, from: "bogus" }, { kind: "show", tab: 2 },
      { ...op, session: "3" }, { ...op, args: {} }, { ...op, ids: [1] }, { ...op, ids: undefined },
      { kind: "show", from: "mapping", tab: -1 }, { kind: "show", from: "mapping", tab: 1.5 },
      { kind: "show", from: "mapping" },
    ]) {
      expect(parseGuestMessage(bad)).toBeNull();
    }
  });

  it("reads a cross-probe as sent, normalizes it, and tells malformed from cleared", () => {
    const probe = { session: 1, pcbId: "p", componentIds: ["c1", "c1", "c2"], source: "visual", intent: "locate" };
    // Duplicate ids are collapsed; a missing intent is a plain selection.
    expect(parseCrossProbe(probe)).toEqual({ ...probe, componentIds: ["c1", "c2"] });
    expect(parseCrossProbe({ ...probe, intent: "jump" })).toEqual({ ...probe, componentIds: ["c1", "c2"], intent: "select" });
    expect(parseCrossProbe({ ...probe, intent: undefined, extra: 1 })).toEqual({
      session: 1,
      pcbId: "p",
      componentIds: ["c1", "c2"],
      source: "visual",
      intent: "select",
    });
    // Cleared is null; malformed is undefined, so a frame never clears a
    // selection because one field of the probe went missing.
    expect(parseCrossProbe(null)).toBeNull();
    for (const bad of [
      undefined, "probe", {}, { ...probe, session: 0.5 }, { ...probe, session: "1" }, { ...probe, pcbId: 1 },
      { ...probe, componentIds: "c1" }, { ...probe, componentIds: [1] }, { ...probe, componentIds: undefined },
      { ...probe, source: "bom" }, { ...probe, source: undefined },
    ]) {
      expect(parseCrossProbe(bad)).toBeUndefined();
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

  it("carries the electrical mirror a guest reads, tidying what it only displays", () => {
    const change = { path: ["vias", { id: "v" }, "x"], before: 0, after: 3 };
    // Untyped on purpose: the malformed entries are what is under test.
    const mirror = {
      enabled: true,
      ack: 2,
      queue: [
        // A geometry edit the guest itself enqueued: echoed with its own id
        // and with the changes its preview draws. A malformed board entry is
        // left out rather than guessed at.
        {
          id: 1,
          pcbId: "p",
          label: "Copper edit",
          opId: 1,
          changes: [{ pcbId: "p", changes: [change] }, { pcbId: 7, changes: [] }, { pcbId: "q" }],
        },
        // A replacement has nothing a preview draws.
        { id: 2, pcbId: "p", label: "Replace component definition" },
      ],
      confirmation: {
        id: 1,
        pcbId: "p",
        prompt: {
          title: "Join connected nets",
          description: "SIG and GND are connected.",
          choices: [{ id: "gnd", name: "GND" }, { id: 4, name: "x" }, { name: "no id" }],
        },
      },
      failure: "",
      waiting: true,
    };
    const parsed = parseHostMessage({ kind: "frame", session: 1, seq: 3, electrical: mirror });
    expect(parsed).toEqual({
      kind: "frame",
      session: 1,
      seq: 3,
      electrical: {
        ...mirror,
        queue: [
          { id: 1, pcbId: "p", label: "Copper edit", opId: 1, changes: [{ pcbId: "p", changes: [change] }] },
          { id: 2, pcbId: "p", label: "Replace component definition" },
        ],
        confirmation: {
          id: 1,
          pcbId: "p",
          prompt: { title: "Join connected nets", description: "SIG and GND are connected.", choices: [{ id: "gnd", name: "GND" }] },
        },
      },
    });
    // No prompt is null, and a prompt without choices keeps its "Apply" form.
    const idle: ElectricalMirror = { enabled: false, ack: 0, queue: [], confirmation: null, failure: "", waiting: false };
    expect(parseHostMessage({ kind: "frame", session: 1, seq: 4, electrical: idle })).toEqual({
      kind: "frame",
      session: 1,
      seq: 4,
      electrical: idle,
    });
    expect(
      parseHostMessage({
        kind: "frame",
        session: 1,
        seq: 5,
        electrical: { ...idle, confirmation: { id: 1, pcbId: "p", prompt: { title: "Clear NC terminals", description: "d" } } },
      }),
    ).toMatchObject({ electrical: { confirmation: { prompt: { title: "Clear NC terminals" } } } });
    // A mirror with one thing missing is left out whole: the guest keeps its
    // last consistent state instead of reading a queue that is not one.
    const edit = { id: 1, pcbId: "p", label: "Copper edit" };
    for (const bad of [
      "off", {}, { ...idle, enabled: "yes" }, { ...idle, ack: undefined }, { ...idle, ack: -1 }, { ...idle, queue: {} },
      { ...idle, failure: undefined }, { ...idle, waiting: 1 },
      { ...idle, queue: [edit], confirmation: { id: 1, pcbId: "p" } },
      { ...idle, queue: [edit], confirmation: { pcbId: "p", prompt: { title: "t", description: "d" } } },
      { ...idle, queue: [{ ...edit, id: 0 }] }, { ...idle, queue: [{ ...edit, label: 3 }] }, { ...idle, queue: ["x"] },
    ]) {
      expect(parseHostMessage({ kind: "frame", session: 1, seq: 6, electrical: bad })).toEqual({ kind: "frame", session: 1, seq: 6 });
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
  it("classifies the facades a detached Schematic reads exactly once as well", () => {
    const visual = { VISUAL_REPLAY_METHODS, VISUAL_ACCESSORS, VISUAL_REFUSED_METHODS };
    const electrical = {
      ELECTRICAL_FORWARDED_METHODS,
      ELECTRICAL_LOCAL_METHODS,
      ELECTRICAL_ACCESSORS,
      ELECTRICAL_REFUSED_METHODS,
    };
    // A dotted name is never also a store-level call, so the authority
    // routes each op exactly one way.
    for (const name of [...VISUAL_REPLAY_METHODS, ...ELECTRICAL_FORWARDED_METHODS])
      expect(REPLAY_METHODS.has(name) || INVOKE_METHODS.has(name), name).toBe(false);
    expect([...VISUAL_REPLAY_METHODS].every((name) => name.startsWith("visual."))).toBe(true);
    expect([...ELECTRICAL_FORWARDED_METHODS].every((name) => name.startsWith("electrical."))).toBe(true);
    createRoot((dispose) => {
      const link = createReplicaLink({ send: async () => {} }, { panel: "schematic" });
      try {
        // What the detached window actually calls...
        classifiedOnce(link.store.visual, visual, "visual.");
        classifiedOnce(link.store.electrical, electrical, "electrical.");
        // ...and the authority's own members, so one added there is classified
        // before a detached window could ever reach it.
        withStore({ replica: true }, (authority) => {
          classifiedOnce(authority.visual, visual, "visual.");
          classifiedOnce(authority.electrical, electrical, "electrical.");
        });
      } finally {
        link.store.dispose();
        dispose();
      }
    });
  });
});

/** Every member of `members` is in exactly one of `groups`, and no group
 * names a member that does not exist. The methods that travel as ops are
 * stored with the facade's dotted `prefix` (`visual.activate`); the rest
 * are bare names. */
function classifiedOnce(members: object, groups: Record<string, ReadonlySet<string>>, prefix: string) {
  for (const name of Object.keys(members)) {
    const hits = Object.entries(groups)
      .filter(([, set]) => set.has(name) || set.has(prefix + name))
      .map(([group]) => group);
    expect(hits, `${prefix}${name} is classified as: ${hits.join(", ") || "nothing"}`).toHaveLength(1);
  }
  for (const [group, set] of Object.entries(groups))
    for (const name of set) {
      // A listed name belongs to this facade, dotted or bare, and to no other.
      for (const other of ["visual.", "electrical."])
        expect(other === prefix || !name.startsWith(other), `${group}: ${name} belongs to another facade`).toBe(true);
      const bare = name.startsWith(prefix) ? name.slice(prefix.length) : name;
      expect(bare in members, `${group}: ${name}`).toBe(true);
    }
}

describe("edit descriptors", () => {
  it("checks the shape of an edit before the authority queues it; the worker judges its meaning", () => {
    const geometry = {
      kind: "geometry",
      seeds: ["c:1"],
      changes: [{ path: ["vias", { id: "v" }, "x"], before: 0, after: 3 }],
    };
    expect(isEdit(geometry)).toBe(true);
    expect(isEdit({ ...geometry, changes: [{ path: ["schematic", "wires", { id: "w" }], before: {}, after: undefined }] })).toBe(true);
    expect(isEdit({ kind: "replace", componentId: "c", definition: { id: "d", name: "R" } })).toBe(true);
    expect(isEdit({ kind: "assign", targets: { copperIds: ["v"] }, netId: "gnd" })).toBe(true);
    expect(isEdit({ kind: "assign", targets: {} })).toBe(true);
    expect(isEdit({ kind: "batch", edits: [] })).toBe(true);
    expect(isEdit({ kind: "batch", edits: [{ pcbId: "p", edit: geometry }, { pcbId: "q", edit: { kind: "replace", componentId: "c", definition: {} } }] })).toBe(true);
    for (const bad of [
      null, "geometry", [], {}, { kind: "geometry" }, { ...geometry, seeds: "c:1" }, { ...geometry, seeds: [1] },
      { ...geometry, changes: {} }, { ...geometry, changes: [{}] }, { ...geometry, changes: [{ path: "x" }] },
      { kind: "replace" }, { kind: "replace", componentId: 1, definition: {} }, { kind: "replace", componentId: "c" },
      { kind: "assign" }, { kind: "assign", targets: ["v"] },
      { kind: "batch" }, { kind: "batch", edits: {} }, { kind: "batch", edits: [{ edit: geometry }] },
      { kind: "batch", edits: [{ pcbId: "p" }] }, { kind: "batch", edits: [{ pcbId: "p", edit: { kind: "nope" } }] },
      { kind: "sync", changes: [] },
    ]) {
      expect(isEdit(bad)).toBe(false);
    }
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
