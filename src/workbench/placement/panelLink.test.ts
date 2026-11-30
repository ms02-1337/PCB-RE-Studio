// Panel link harness (docs/decisions/0017-detached-board-mapping-window.md):
// a real authority store and a real replica store in one process, joined by
// an ordered fake channel, so every claim about convergence, ordering and
// recovery is checked against the actual store code on both sides.

import { createRoot, createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPlacementStore, type PlacementStore } from "./store";
import { createPanelLinkHost, type PanelLinkHost } from "./panelLinkHost";
import { createReplicaLink, type ReplicaLinkOptions } from "./replicaStore";
import type { FrameMessage, GuestMessage, HostMessage, OpMessage, PanelTheme } from "./panelLinkProtocol";
import { jsonEqual } from "../jsonEqual";
import { UPRIGHT } from "./viewOrientation";
import { SEED_TYPES, type ProjectDoc } from "./projectDoc";
import type { LoadedProject } from "../../bridge/project";

const dialogs = vi.hoisted(() => ({
  pickProjectSave: vi.fn(),
  pickProjectOpen: vi.fn(),
  pickProjectImportSource: vi.fn(),
  pickImageImport: vi.fn(),
  pickImagesImport: vi.fn(),
  pickHtmlExportPath: vi.fn(),
}));
const assets = vi.hoisted(() => ({ importAsset: vi.fn(), readAsset: vi.fn() }));

vi.mock("../../bridge/dialog", () => dialogs);
// The replica's default asset bridge; everything else stays real.
vi.mock("../../bridge/project", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../bridge/project")>()),
  assetImport: assets.importAsset,
  assetRead: assets.readAsset,
}));

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const methodsOf = (messages: GuestMessage[]) =>
  messages.map((message) => (message.kind === "op" ? message.method : message.kind));
const leftEdge = (doc: ProjectDoc, id: string) =>
  (doc.components.find((component) => component.id === id)!.shape as { rect: { x: number } }).rect.x;

function fixtureDoc(name = "Demo"): ProjectDoc {
  return {
    schemaVersion: 1,
    name,
    createdAt: "2026-11-30T00:00:00Z",
    updatedAt: "2026-11-30T00:00:00Z",
    types: SEED_TYPES.map((type) => ({ ...type })),
    boards: [{ id: "b1", name: "Top", assetHash: "h1", width: 400, height: 300, sceneX: 0, sceneY: 0 }],
    components: [],
    assets: {},
    mappingTabs: [{ id: "t1", name: "Board 1", boardIds: ["b1"] }],
    activeMappingTabId: "t1",
    activeBoardId: "b1",
  };
}

function marking(refdes: string) {
  return {
    boardId: "b1",
    typeId: SEED_TYPES[0].id,
    shape: { rect: { x: 10, y: 10, w: 20, h: 20 } },
    refdes,
  };
}
/** The same marking with its left edge at `x`. */
function markingAt(refdes: string, x: number) {
  return { ...marking(refdes), shape: { rect: { x, y: 10, w: 20, h: 20 } } };
}

function harness() {
  const save = vi.fn(async () => ({
    path: "C:\\p\\demo.pcbre",
    bytes: 1,
    blobCount: 0,
    savedAt: "2026-11-30T10:00:00Z",
  }));
  const bridge = {
    newProject: vi.fn(),
    openProject: vi.fn(async (path: string): Promise<LoadedProject> => ({ doc: fixtureDoc(), assets: {}, path })),
    importProjectCopy: vi.fn(),
    save,
    saveAs: vi.fn(),
    close: vi.fn(async () => null),
    exportHtml: vi.fn(async () => 1),
    revealPath: vi.fn(async () => null),
    projectExportCopy: vi.fn(),
    projectDelete: vi.fn(),
  };
  let authority!: PlacementStore;
  let host!: PanelLinkHost;
  let replica!: ReturnType<typeof createReplicaLink>;
  let setTheme!: (value: string) => void;
  // Ordered, queued delivery in both directions so tests can interleave,
  // drop or inject messages exactly where the real link would carry them.
  const toHost: GuestMessage[] = [];
  const toGuest: HostMessage[] = [];
  const themes: string[] = [];
  const reveals: string[][] = [];
  let receiveOnHost: (message: GuestMessage) => void = () => {};
  // Both stores and the host live under one reactive root, as they do under
  // the window roots in the app, so every effect and timer is disposed.
  const disposeRoot = createRoot((dispose) => {
    const [theme, updateTheme] = createSignal<PanelTheme>("dark");
    setTheme = (value) => updateTheme(value as PanelTheme);
    authority = createPlacementStore(bridge);
    host = createPanelLinkHost({
      store: authority,
      theme: () => theme(),
      send: (message) => {
        toGuest.push(message);
      },
      listen: (handler) => {
        receiveOnHost = handler;
        return Promise.resolve(() => {});
      },
    });
    replica = createReplicaLink(
      { send: async (message) => {
        toHost.push(message);
      } },
      {
        onTheme: (value) => themes.push(value),
        onReveal: () => reveals.push([...replica.store.selectedIds()]),
      },
    );
    return dispose;
  });
  const wire = <T>(message: T): T => JSON.parse(JSON.stringify(message));
  /** Drains the guest's outgoing messages to the authority, lets its frame
   * flush run, then drains the frames back. `drop` loses every frame of the
   * round on the way, like a closed window would. */
  const deliver = async (options: { drop?: boolean } = {}) => {
    const outgoing = toHost.splice(0);
    for (const message of outgoing) receiveOnHost(wire(message));
    await tick();
    const frames = toGuest.splice(0) as FrameMessage[];
    if (options.drop) frames.length = 0;
    for (const message of frames) replica.receive(wire(message));
    return { outgoing, frames };
  };
  return {
    authority,
    replica,
    host,
    bridge,
    themes,
    reveals,
    deliver,
    setTheme,
    toAuthority: (message: object) => receiveOnHost(wire(message) as GuestMessage),
    toReplica: (message: object) => replica.receive(wire(message) as HostMessage),
    dispose: () => {
      disposeRoot();
      authority.dispose();
      replica.store.dispose();
    },
  };
}

type Harness = ReturnType<typeof harness>;

describe("panel link", () => {
  let h: Harness;
  beforeEach(async () => {
    h = harness();
    await h.authority.openProject("C:\\p\\demo.pcbre");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    h.dispose();
  });

  const guest = () => h.replica.store;
  async function attach() {
    h.replica.hello();
    const { frames } = await h.deliver();
    expect(h.replica.connected()).toBe(true);
    return frames;
  }
  const converged = () => expect(jsonEqual(guest().doc(), h.authority.doc())).toBe(true);

  it("streams nothing before hello, then attaches with the full document, view-state and theme", async () => {
    h.authority.renameBoard("b1", "Before attach");
    const before = await h.deliver();
    expect(before.frames).toEqual([]);
    expect(h.authority.doc()!.boards[0].name).toBe("Before attach");

    const kept = h.authority.addComponent(marking("R1"));
    h.authority.addComponent(marking("R2"));
    h.authority.undo(); // like every history step, this also clears the selection
    h.authority.setTool("rect");
    h.authority.setSelectedId(kept);
    const frames = await attach();
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({
      kind: "frame",
      session: h.authority.projectSession(),
      seq: 1,
      tool: "rect",
      selectedIds: [kept],
      theme: "dark",
      path: "C:\\p\\demo.pcbre",
      canUndo: true,
      canRedo: true,
    });
    expect(h.themes).toEqual(["dark"]);
    converged();
    expect(guest().tool()).toBe("rect");
    expect(guest().selectedIds()).toEqual([kept]);
    expect(guest().projectPath()).toBe("C:\\p\\demo.pcbre");
    expect(guest().projectSession()).toBe(h.authority.projectSession());
    expect(guest().canUndo()).toBe(true);
    expect(guest().canRedo()).toBe(true);
    expect(guest().doc()!.boards[0].name).toBe("Before attach");
    expect(guest().doc()!.components.map((component) => component.id)).toEqual([kept]);
  });

  it("mirrors a theme change on its own, without touching the document", async () => {
    await attach();
    h.setTheme("light");
    const { frames } = await h.deliver();
    expect(frames).toEqual([{ kind: "frame", session: h.authority.projectSession(), seq: 2, theme: "light" }]);
    expect(h.themes).toEqual(["dark", "light"]);
    converged();
  });

  it("sends one frame per synchronous turn, however many signals a mutator writes", async () => {
    await attach();
    // An edit writes the document, a history flag, the save state and the
    // status: all four travel in a single frame.
    guest().addComponent(marking("R1"));
    let round = await h.deliver();
    expect(round.frames).toHaveLength(1);
    expect(round.frames[0]).toMatchObject({ seq: 2, canUndo: true, saveState: "dirty", patch: { $patch: true } });

    // A history step writes the document, the selection, both history flags,
    // the save state and the status; the replica ends with the true flags.
    guest().undo();
    round = await h.deliver();
    expect(round.frames).toHaveLength(1);
    expect(round.frames[0]).toMatchObject({ seq: 3, canUndo: false, canRedo: true });
    expect(guest().canUndo()).toBe(false);
    expect(guest().canRedo()).toBe(true);
    expect(h.authority.canUndo()).toBe(false);
    expect(h.authority.canRedo()).toBe(true);

    // Operations that arrive back-to-back share one frame as well.
    guest().addComponent(marking("R2"));
    guest().renameBoard("b1", "Renamed");
    guest().addComponent(marking("R3"));
    round = await h.deliver();
    expect(round.outgoing).toHaveLength(3);
    expect(round.frames).toHaveLength(1);
    converged();
  });

  it("replays a guest edit with the optimistic id and converges both documents", async () => {
    await attach();
    const id = guest().addComponent(marking("R1"));
    // Optimistic: the edit is visible at once, before anything travelled.
    expect(guest().doc()!.components.map((component) => component.id)).toEqual([id]);
    expect(guest().canUndo()).toBe(false);

    const { outgoing, frames } = await h.deliver();
    const op = outgoing[0] as OpMessage;
    expect(op).toMatchObject({ kind: "op", session: h.authority.projectSession(), method: "addComponent", ids: [id] });
    expect(op.args[0]).toMatchObject({ refdes: "R1" });
    expect(h.authority.doc()!.components.map((component) => component.id)).toEqual([id]);
    expect(frames.some((message) => message.kind === "frame" && message.patch !== undefined)).toBe(true);
    converged();
    // The replica keeps no history of its own; the authority's flags arrive.
    expect(guest().canUndo()).toBe(true);
    expect(guest().saveState()).toBe(h.authority.saveState());
    expect(guest().statusMessage()).toBe(h.authority.statusMessage());
  });

  it("carries cleared optional fields through the wire", async () => {
    await attach();
    const id = guest().addComponent(marking("R1"));
    guest().updateComponent(id, { imageHash: "h1", description: "photo" });
    await h.deliver();
    guest().updateComponent(id, { imageHash: undefined });
    await h.deliver();
    const onAuthority = h.authority.doc()!.components[0];
    expect(onAuthority.imageHash).toBeUndefined();
    expect(onAuthority.description).toBe("photo");
    // What the authority holds is what a save writes: no image hash.
    expect(JSON.stringify(onAuthority)).not.toContain("imageHash");
    converged();
  });

  it("never lets an op computed against a stale document revert an authority change", async () => {
    await attach();
    // Both sides rename the same board while the frames are in flight.
    h.authority.renameBoard("b1", "Authority name");
    guest().renameBoard("b1", "Guest name");
    await h.deliver();
    // The replay applies to the authority's CURRENT document, so the guest's
    // edit is the last writer there, and the guest converges to it.
    expect(h.authority.doc()!.boards[0].name).toBe("Guest name");
    expect(guest().doc()!.boards[0].name).toBe("Guest name");
    converged();

    // An unrelated authority change survives a concurrent optimistic edit.
    h.authority.updateProjectMeta({ description: "kept" });
    const typeId = guest().addType({ name: "Cap", color: "#ffffff", prefix: "C" });
    await h.deliver();
    expect(h.authority.doc()!.description).toBe("kept");
    expect(h.authority.doc()!.types.at(-1)!.id).toBe(typeId);
    expect(guest().doc()!.description).toBe("kept");
    converged();

    // Same array, both ends: two insertions interleave without losing either.
    const guestId = guest().addComponent(marking("R9"));
    const authorityId = h.authority.addComponent(marking("R8"));
    await h.deliver();
    expect(h.authority.doc()!.components.map((component) => component.id).sort()).toEqual([authorityId, guestId].sort());
    converged();
  });

  it("answers a replay with another outcome than the optimistic run with the full document", async () => {
    await attach();
    const removed = guest().addComponent(marking("R1"));
    const kept = guest().addComponent(marking("R2"));
    await h.deliver();
    converged();

    // The authority removes R1 while its frame is still in flight, and the
    // guest locks R1 against the document it still has. The replay is a
    // no-op on the authority, so no patch would carry its outcome: the
    // shifted R2 would keep the optimistic lock with nothing to correct it.
    h.authority.deleteComponent(removed);
    guest().updateComponent(removed, { locked: true });
    const round = await h.deliver();
    expect(round.outgoing).toEqual([
      expect.objectContaining({ kind: "op", method: "updateComponent", changed: true }),
    ]);
    expect(round.frames).toHaveLength(1);
    expect(round.frames[0]).toMatchObject({ kind: "frame", doc: expect.any(Object) });
    expect(round.frames[0].patch).toBeUndefined();
    expect(h.authority.doc()!.components.map((component) => component.id)).toEqual([kept]);
    expect(guest().doc()!.components[0]).toMatchObject({ id: kept, locked: false });
    converged();

    // A replay that matched the optimistic run sends no full document.
    guest().updateComponent(kept, { locked: true });
    const matched = await h.deliver();
    expect(matched.frames).toHaveLength(1);
    expect(matched.frames[0].doc).toBeUndefined();
    converged();
  });

  it("drops stale-session ops, unknown methods and view-only calls", async () => {
    await attach();
    const session = h.authority.projectSession();
    h.toAuthority({ kind: "op", session: session + 1, method: "addComponent", args: [marking("STALE")], ids: ["stale"] });
    h.toAuthority({ kind: "op", session, method: "configureAutosave", args: [{ enabled: false }], ids: [] });
    h.toAuthority({ kind: "op", session, method: "newProject", args: ["C:\\p\\x.pcbre", "x"], ids: [] });
    h.toAuthority({ kind: "op", session, method: "setView", args: [{ scale: 99, offsetX: 0, offsetY: 0, orientation: UPRIGHT }], ids: [] });
    h.toAuthority({ kind: "op", session, method: "dispose", args: [], ids: [] });
    h.toAuthority({ kind: "bogus" });
    h.toAuthority({ kind: "op", session, method: "updateComponentShapes", args: {}, ids: [] });
    await h.deliver();
    expect(h.authority.doc()!.components).toHaveLength(0);
    expect(h.bridge.newProject).not.toHaveBeenCalled();
    expect(h.authority.view().scale).toBe(1);
    expect(h.authority.saveState()).toBe("idle");
    converged();

    // A replayed mutator runs with the recorded ids only; extra ids it does
    // not use are simply dropped.
    h.toAuthority({ kind: "op", session, method: "addComponent", args: [marking("R1")], ids: ["chosen-1", "unused-2"] });
    await h.deliver();
    expect(h.authority.doc()!.components.map((component) => component.id)).toEqual(["chosen-1"]);
    converged();
  });

  it("runs save and undo on the authority and mirrors their outcome", async () => {
    await attach();
    const id = guest().addComponent(marking("R1"));
    await h.deliver();
    void guest().requestSave();
    const { outgoing } = await h.deliver();
    expect(outgoing[0]).toMatchObject({ kind: "op", method: "requestSave", ids: [] });
    expect(h.bridge.save).toHaveBeenCalledTimes(1);
    expect(guest().saveState()).toBe("saved");
    expect(guest().statusMessage()).toMatch(/^Saved/);
    expect(h.authority.statusMessage()).toMatch(/^Saved/);

    // An undo step from the guest drops its local selection and crop draft
    // like the authority's own restoreHistory does.
    guest().setSelectedId(id);
    guest().setCropDraft({ x: 0, y: 0, w: 10, h: 10 });
    await h.deliver();
    expect(h.authority.cropDraft()).not.toBeNull();
    guest().undo();
    expect(guest().selectedIds()).toEqual([]);
    expect(guest().cropDraft()).toBeNull();
    const after = await h.deliver();
    expect(after.outgoing).toEqual([{ kind: "op", session: h.authority.projectSession(), method: "undo", args: [], ids: [] }]);
    expect(h.authority.doc()!.components).toHaveLength(0);
    expect(h.authority.cropDraft()).toBeNull();
    expect(guest().doc()!.components).toHaveLength(0);
    expect(guest().canUndo()).toBe(false);
    expect(guest().canRedo()).toBe(true);
    guest().redo();
    await h.deliver();
    expect(guest().doc()!.components.map((component) => component.id)).toEqual([id]);
    expect(guest().canUndo()).toBe(true);
    converged();
    // Exactly one save pipeline ran, and it was the authority's.
    expect(h.bridge.save).toHaveBeenCalledTimes(1);
  });

  it("keeps view-only state local and forwards the selection state mutators read", async () => {
    await attach();
    guest().setView({ scale: 3, offsetX: 1, offsetY: 2, orientation: UPRIGHT });
    guest().setViewport({ width: 800, height: 600 });
    guest().setDrawTypeId("custom");
    guest().setTypeManagerOpen(true);
    guest().toggleShowComponents();
    expect((await h.deliver()).outgoing).toEqual([]);
    expect(h.authority.view().scale).toBe(1);
    expect(h.authority.typeManagerOpen()).toBe(false);

    guest().setTool("rect");
    guest().toggleSelected("c2");
    guest().selectMany(["c3"]);
    guest().setBoardSelected(true);
    await h.deliver();
    expect(h.authority.tool()).toBe("rect");
    expect(h.authority.selectedIds()).toEqual(["c2", "c3"]);
    expect(h.authority.boardSelected()).toBe(true);
    expect(guest().view().scale).toBe(3);
    expect(guest().drawTypeId()).toBe("custom");
  });

  it("recovers with a full frame after a lost frame or an inapplicable patch", async () => {
    const attached = await attach();
    expect(attached).toHaveLength(1);

    // The frame of this edit never arrives.
    h.authority.renameBoard("b1", "lost");
    await h.deliver({ drop: true });
    expect(guest().doc()!.boards[0].name).toBe("Top");
    // The next frame exposes the gap: the replica refuses it instead of
    // patching a document it cannot vouch for, and asks for a full frame.
    h.authority.renameBoard("b1", "after the gap");
    let round = await h.deliver();
    expect(round.frames).toHaveLength(1);
    expect(round.frames[0]).toMatchObject({ seq: attached[0].seq + 2, patch: expect.anything() });
    expect(guest().doc()!.boards[0].name).toBe("Top");
    round = await h.deliver();
    expect(round.outgoing).toEqual([{ kind: "resync" }]);
    expect(round.frames).toHaveLength(1);
    expect(round.frames[0]).toMatchObject({
      doc: expect.anything(),
      session: h.authority.projectSession(),
      path: "C:\\p\\demo.pcbre",
      saveState: h.authority.saveState(),
    });
    expect(guest().doc()!.boards[0].name).toBe("after the gap");
    converged();

    // A patch that does not describe the replica's document (an object patch
    // for a number field) is refused whole: not even its scalars land.
    const session = h.authority.projectSession();
    const seq = round.frames[0].seq;
    h.toReplica({
      kind: "frame",
      session,
      seq: seq + 1,
      patch: { $patch: true, set: { schemaVersion: { $patch: true, set: { evil: true } } } },
      status: "Nowhere",
      saveState: "error",
    });
    expect(guest().doc()!.schemaVersion).toBe(1);
    expect(guest().statusMessage()).not.toBe("Nowhere");
    expect(guest().saveState()).toBe(h.authority.saveState());
    // A patch still in flight while the replica waits for that answer is
    // ignored, not applied onto the document it has come to distrust.
    h.toReplica({ kind: "frame", session, seq: seq + 2, patch: { $patch: true, remove: ["name"] } });
    expect(guest().doc()!.name).toBe("Demo");

    round = await h.deliver();
    expect(round.outgoing).toEqual([{ kind: "resync" }]);
    expect(round.frames).toHaveLength(1);
    expect(round.frames[0]).toMatchObject({ doc: expect.anything() });
    converged();
    expect(guest().saveState()).toBe(h.authority.saveState());
    expect(guest().statusMessage()).toBe(h.authority.statusMessage());
  });

  it("drops a selection the authority removed", async () => {
    await attach();
    const first = guest().addComponent(marking("R1"));
    const second = guest().addComponent(marking("R2"));
    await h.deliver();
    guest().setSelectedId(first);
    guest().selectMany([second]);
    await h.deliver();
    expect(guest().selectedIds()).toEqual([first, second]);
    h.authority.deleteComponent(first);
    await h.deliver();
    expect(guest().selectedIds()).toEqual([second]);
    h.authority.deleteComponent(second);
    await h.deliver();
    expect(guest().selectedIds()).toEqual([]);
    converged();
  });

  it("applies a reveal once its scene tab is active, and ignores stale reveals", async () => {
    const first = h.authority.addComponent(marking("R1"));
    const second = h.authority.addComponent(marking("R2"));
    h.authority.addMappingTab();
    await attach();
    expect(guest().activeMappingTab()?.name).toBe("Board 2");
    h.toReplica({ kind: "reveal", session: h.authority.projectSession() + 5, tabId: "t1", componentIds: [first, second] });
    h.authority.activateMappingTab("t1");
    h.host.reveal({ session: h.authority.projectSession(), tabId: "t1", componentIds: [first, second] });
    await h.deliver();
    expect(h.reveals).toEqual([[first, second]]);
    expect(guest().selectedIds()).toEqual([first, second]);
    expect(guest().activeMappingTab()?.id).toBe("t1");
    converged();
  });

  it("follows a project change on the authority and refuses edits from the previous project", async () => {
    await attach();
    guest().setTool("rect");
    guest().setSelectedId("c1");
    await h.deliver();
    const previous = guest().projectSession();

    await h.authority.openProject("C:\\p\\other.pcbre");
    h.toAuthority({ kind: "op", session: previous, method: "addComponent", args: [marking("STALE")], ids: ["stale"] });
    await h.deliver();
    expect(h.authority.doc()!.components.some((component) => component.id === "stale")).toBe(false);
    expect(guest().projectSession()).toBe(previous + 1);
    expect(guest().projectPath()).toBe("C:\\p\\other.pcbre");
    expect(guest().tool()).toBe("select");
    expect(guest().selectedIds()).toEqual([]);
    converged();

    await h.authority.closeProject();
    await h.deliver();
    expect(guest().doc()).toBeNull();
    expect(guest().projectPath()).toBeNull();
    expect(guest().canUndo()).toBe(false);
  });

  it("disposes cleanly: frames and ops stop at the authority", async () => {
    await attach();
    h.host.dispose();
    guest().addComponent(marking("R1"));
    const round = await h.deliver();
    expect(h.authority.doc()!.components).toHaveLength(0);
    expect(round.frames).toEqual([]);
  });

  it("restates the panel state before an op that reads it, so a main-window history step cannot blank it", async () => {
    await attach();
    const first = guest().addComponent(markingAt("R1", 10));
    const second = guest().addComponent(markingAt("R2", 50));
    await h.deliver();
    h.authority.updateProjectMeta({ description: "note" });
    await h.deliver();
    guest().selectMany([first, second]);
    await h.deliver();
    expect(h.authority.selectedIds()).toEqual([first, second]);

    // Undo in the main window reverts the description and, like every
    // history step there, clears the authority's selection. Both markings
    // still exist, so the guest keeps its selection.
    h.authority.undo();
    await h.deliver();
    expect(h.authority.selectedIds()).toEqual([]);
    expect(guest().selectedIds()).toEqual([first, second]);

    // The alignment therefore carries the selection it was computed with.
    guest().alignSelected("left");
    let round = await h.deliver();
    expect(methodsOf(round.outgoing)).toEqual([
      "setSelectedId", "selectMany", "setBoardSelected", "setCropDraft", "alignSelected",
    ]);
    expect(leftEdge(h.authority.doc()!, second)).toBe(10);
    expect(h.authority.selectedIds()).toEqual([first, second]);
    converged();

    // The same for the crop draft applyCrop reads.
    guest().setCropDraft({ x: 0, y: 0, w: 120, h: 80 });
    await h.deliver();
    h.authority.undo();
    await h.deliver();
    expect(h.authority.cropDraft()).toBeNull();
    expect(guest().cropDraft()).toEqual({ x: 0, y: 0, w: 120, h: 80 });
    guest().applyCrop();
    round = await h.deliver();
    expect(methodsOf(round.outgoing)).toEqual([
      "setSelectedId", "selectMany", "setBoardSelected", "setCropDraft", "applyCrop",
    ]);
    // The local applyCrop consumed the guest's draft before the restatement:
    // it must still reach the authority.
    expect(round.outgoing[3].kind === "op" && round.outgoing[3].args[0]).toEqual({ x: 0, y: 0, w: 120, h: 80 });
    expect(h.authority.doc()!.boards[0].crop).toEqual({ x: 0, y: 0, w: 120, h: 80 });
    expect(h.authority.cropDraft()).toBeNull();
    converged();
  });

  it("clears the scene selection when a frame switches the active tab, like the store does", async () => {
    h.authority.addMappingTab();
    await attach();
    expect(guest().activeMappingTab()?.id).not.toBe("t1");
    const id = guest().addComponent(marking("R1"));
    guest().setSelectedId(id);
    guest().setTool("rect");
    await h.deliver();
    expect(guest().selectedIds()).toEqual([id]);
    // A tab switch made in the main window travels as a document change.
    h.authority.activateMappingTab("t1");
    await h.deliver();
    expect(guest().activeMappingTab()?.id).toBe("t1");
    expect(guest().selectedIds()).toEqual([]);
    expect(guest().tool()).toBe("select");
    expect(h.authority.selectedIds()).toEqual([]);
    expect((await h.deliver()).outgoing).toEqual([]);
  });

  it("refuses what only the main window may do, and says so in the panel", async () => {
    await attach();
    const before = guest().doc();
    await guest().newProject("C:\\p\\x.pcbre", "x");
    await guest().openProject("C:\\p\\x.pcbre");
    await guest().closeProject();
    await guest().addVisualImageFlow();
    guest().configureAutosave({ enabled: true });
    await guest().finishElectricalBeforeLeave(true);
    expect(guest().panelError()).toBe("This action runs in the main window.");
    expect(guest().doc()).toBe(before);
    expect(h.authority.doc()!.name).toBe("Demo");
    expect(h.bridge.newProject).not.toHaveBeenCalled();
    expect(h.bridge.openProject).toHaveBeenCalledTimes(1);
    expect((await h.deliver()).outgoing).toEqual([]);
    expect(guest().electrical.enabled).toBe(false);
  });

  it("adds a board from the guest: the import runs there, both document mutations travel", async () => {
    await attach();
    dialogs.pickImageImport.mockResolvedValue("C:\\img\\bottom.png");
    assets.importAsset.mockResolvedValue({ hash: "h9", size: 2048, name: "bottom.png" });
    assets.readAsset.mockResolvedValue(new ArrayBuffer(8));
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => ({ width: 640, height: 480, close: vi.fn() })),
    );
    await guest().addBoardFlow();
    expect(assets.importAsset).toHaveBeenCalledWith("C:\\img\\bottom.png");
    // Optimistic at once: the asset and the board, under the id the replay reuses.
    expect(guest().doc()!.assets.h9).toEqual({ hash: "h9", size: 2048, name: "bottom.png" });
    const board = guest().doc()!.boards.at(-1)!;
    expect(board).toMatchObject({ name: "bottom", assetHash: "h9", width: 640, height: 480 });
    const { outgoing } = await h.deliver();
    expect(methodsOf(outgoing)).toEqual(["registerAsset", "addBoard"]);
    expect(outgoing[1].kind === "op" && outgoing[1].ids).toEqual([board.id]);
    expect(h.authority.doc()!.boards.at(-1)!.id).toBe(board.id);
    expect(h.authority.doc()!.assets.h9.name).toBe("bottom.png");
    converged();

    // A declined picker changes nothing anywhere.
    dialogs.pickImageImport.mockResolvedValue(undefined);
    await guest().addBoardFlow();
    expect((await h.deliver()).outgoing).toEqual([]);
    expect(h.authority.doc()!.boards).toHaveLength(2);
  });
});

describe("replica store on its own", () => {
  function standalone(options: ReplicaLinkOptions = {}) {
    const sent: GuestMessage[] = [];
    const replica = createReplicaLink(
      {
        send: async (message) => {
          sent.push(message);
        },
      },
      options,
    );
    return { replica, sent, store: replica.store };
  }

  it("reports an unreachable authority instead of failing silently", async () => {
    const replica = createReplicaLink({ send: async () => { throw new Error("gone"); } });
    replica.hello();
    await tick();
    expect(replica.connected()).toBe(false);
    expect(replica.store.statusMessage()).toBe("The main window could not be reached.");
    replica.store.dispose();
  });

  it("applies either history flag alone without resetting the other", () => {
    const { replica, store } = standalone();
    replica.receive({ kind: "frame", session: 1, seq: 1, doc: fixtureDoc(), path: null, canUndo: true, canRedo: true });
    expect(store.canUndo()).toBe(true);
    expect(store.canRedo()).toBe(true);
    // A frame that carries one flag leaves the other untouched.
    replica.receive({ kind: "frame", session: 1, seq: 2, canUndo: false });
    expect(store.canUndo()).toBe(false);
    expect(store.canRedo()).toBe(true);
    replica.receive({ kind: "frame", session: 1, seq: 3, canRedo: false, status: "Saved" });
    expect(store.canUndo()).toBe(false);
    expect(store.canRedo()).toBe(false);
    expect(store.statusMessage()).toBe("Saved");
    // Every mirrored scalar is independent of the others as well.
    replica.receive({ kind: "frame", session: 1, seq: 4, path: "C:\\p\\x.pcbre", saveState: "error" });
    expect(store.projectPath()).toBe("C:\\p\\x.pcbre");
    expect(store.saveState()).toBe("error");
    expect(store.statusMessage()).toBe("Saved");
    expect(store.canRedo()).toBe(false);
    store.dispose();
  });

  it("refuses a patch or scalars of another project session and asks for a full frame", () => {
    const { replica, sent, store } = standalone();
    replica.receive({ kind: "frame", session: 1, seq: 1, doc: fixtureDoc(), path: null });
    const document = store.doc();
    replica.receive({ kind: "frame", session: 2, seq: 2, patch: { $patch: true, remove: ["name"] }, status: "Elsewhere" });
    expect(store.doc()).toBe(document);
    expect(store.doc()!.name).toBe("Demo");
    expect(store.statusMessage()).toBe("Ready");
    expect(sent).toEqual([{ kind: "resync" }]);
    // Only a full frame of that session moves the replica to the new project.
    replica.receive({ kind: "frame", session: 2, seq: 5, doc: null, path: null });
    expect(store.doc()).toBeNull();
    expect(store.projectSession()).toBe(2);
    expect(replica.connected()).toBe(true);
    store.dispose();
  });

  it("ignores a reveal of another project session and keeps one until its tab is active", () => {
    const reveals: string[][] = [];
    const { replica, store } = standalone({ onReveal: () => reveals.push([...store.selectedIds()]) });
    const doc = fixtureDoc();
    doc.components = [{ id: "c1", ...marking("R1"), status: "identified", locked: false, mappingTabId: "t1" }];
    doc.mappingTabs = [...doc.mappingTabs!, { id: "t2", name: "Board 2", boardIds: [] }];
    replica.receive({ kind: "frame", session: 1, seq: 1, doc });
    expect(store.activeMappingTab()?.id).toBe("t1");

    replica.receive({ kind: "reveal", session: 9, tabId: "t1", componentIds: ["c1"] });
    expect(store.selectedIds()).toEqual([]);

    // The reveal's tab is not active yet: it waits for the frame that
    // activates it rather than selecting markings on another scene.
    replica.receive({ kind: "reveal", session: 1, tabId: "t2", componentIds: ["c1"] });
    expect(store.selectedIds()).toEqual([]);
    expect(reveals).toEqual([]);
    replica.receive({
      kind: "frame",
      session: 1,
      seq: 2,
      patch: { $patch: true, set: { activeMappingTabId: "t2" } },
    });
    expect(store.activeMappingTab()?.id).toBe("t2");
    expect(store.selectedIds()).toEqual(["c1"]);
    expect(reveals).toEqual([["c1"]]);
    store.dispose();
  });
});
