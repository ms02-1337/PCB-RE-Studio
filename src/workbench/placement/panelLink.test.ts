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
import { parseGuestMessage, unpack } from "./panelLinkProtocol";
import { MAPPING_PANEL, SCHEMATIC_PANEL } from "../../bridge/panelLink";
import { fakeWorkerPool } from "../electrical/background/fakeWorker";
import { geometryEdit } from "../electrical/background/service";
import { fixtureComponent } from "../electrical/testFixtures";
import { jsonEqual } from "../jsonEqual";
import { UPRIGHT } from "./viewOrientation";
import { SEED_TYPES, type ProjectDoc } from "./projectDoc";
import type { LoadedProject } from "../../bridge/project";
import type { VisualPcb } from "../visual/model";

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

/** A board the checker can work on: one via on net SIG, next to a GND net. */
function checkerBoard(): VisualPcb {
  return {
    id: "p",
    name: "PCB",
    layers: ["front", "back"],
    images: [],
    pxPerMm: 1,
    nets: [
      { id: "gnd", name: "GND", color: "#fff" },
      { id: "sig", name: "SIG", color: "#f00" },
    ],
    vias: [{ id: "v", x: 0, y: 0, diameter: 2, drill: 1, netId: "sig" }],
    traces: [],
    zones: [],
    components: [],
  };
}
/** The board with its via moved to `x`: the edit a canvas drag makes. */
function viaAt(pcb: VisualPcb, x: number): VisualPcb {
  const next = structuredClone(pcb);
  next.vias![0].x = x;
  return next;
}
/** A board a Schematic has something to edit: a placed resistor with its
 * symbol (pin 1 on GND), a SIG wire where pin 1 lands once the symbol is
 * dragged onto it (which the authority's checker asks about) and a via on
 * no net, for a net assignment. */
function schematicBoard(id: string): VisualPcb {
  const pcb = checkerBoard();
  pcb.id = id;
  pcb.name = `PCB ${id}`;
  pcb.vias = [...pcb.vias!, { id: `${id}v2`, x: 5, y: 5, diameter: 2, drill: 1 }];
  const component = fixtureComponent(`${id}r1`, id === "p" ? "R1" : "R2");
  component.x = 100;
  component.terminals[0].netId = "gnd";
  component.terminals[1].netId = "sig";
  pcb.components = [component];
  pcb.schematic = {
    units: [{ id: `${id}u1`, componentId: component.id, unit: 1, x: 100, y: 0, rotation: 0 }],
    wires: [{ id: `${id}w1`, netId: "sig", points: [{ x: -20, y: 0 }, { x: 20, y: 0 }] }],
    labels: [],
  };
  return pcb;
}
/** Two such boards: the second one stands in for a PCB the user switches to. */
function schematicDoc(): ProjectDoc {
  return { ...fixtureDoc("Wired"), visualEditor: { activePcbId: "p", pcbs: [schematicBoard("p"), schematicBoard("q")] } };
}

/** `schematic`: a project with two PCBs a Schematic can edit. `worker`: the
 * authority runs the electrical checker (on by default for that project). */
function harness(options: { schematic?: boolean; worker?: boolean } = {}) {
  const projectDocument = () => (options.schematic ? schematicDoc() : fixtureDoc());
  const save = vi.fn(async () => ({
    path: "C:\\p\\demo.pcbre",
    bytes: 1,
    blobCount: 0,
    savedAt: "2026-11-30T10:00:00Z",
  }));
  const bridge = {
    newProject: vi.fn(),
    openProject: vi.fn(async (path: string): Promise<LoadedProject> => ({
      doc: projectDocument(),
      assets: {},
      path,
    })),
    importProjectCopy: vi.fn(),
    save,
    saveAs: vi.fn(),
    close: vi.fn(async () => null),
    exportHtml: vi.fn(async () => 1),
    revealPath: vi.fn(async () => null),
    projectExportCopy: vi.fn(),
    projectDelete: vi.fn(),
  };
  // With the checker on, the authority runs the real engine behind in-process
  // workers that answer only when a test drains them.
  const pool = fakeWorkerPool();
  let authority!: PlacementStore;
  let host!: PanelLinkHost;
  let schematicHost!: PanelLinkHost;
  let replica!: ReturnType<typeof createReplicaLink>;
  let schematic!: ReturnType<typeof createReplicaLink>;
  let setTheme!: (value: string) => void;
  // Ordered, queued delivery in both directions so tests can interleave,
  // drop or inject messages exactly where the real link would carry them.
  // Both guests talk to the main window over one event; each link answers
  // on its guest's own.
  const toHost: GuestMessage[] = [];
  const toGuest: HostMessage[] = [];
  const toSchematic: HostMessage[] = [];
  const themes: string[] = [];
  const reveals: string[][] = [];
  const shownTabs: [number, string[] | undefined][] = [];
  const schematicShownTabs: [number, string[] | undefined][] = [];
  let receiveOnHost: (message: GuestMessage) => void = () => {};
  let receiveOnSchematicHost: (message: GuestMessage) => void = () => {};
  // Both stores and the hosts live under one reactive root, as they do under
  // the window roots in the app, so every effect and timer is disposed.
  const disposeRoot = createRoot((dispose) => {
    const [theme, updateTheme] = createSignal<PanelTheme>("dark");
    setTheme = (value) => updateTheme(value as PanelTheme);
    authority = createPlacementStore(
      bridge,
      undefined,
      (options.worker ?? options.schematic) ? pool.worker : undefined,
    );
    host = createPanelLinkHost({
      panel: MAPPING_PANEL,
      store: authority,
      theme: () => theme(),
      send: (message) => {
        toGuest.push(message);
      },
      listen: (handler) => {
        receiveOnHost = handler;
        return Promise.resolve(() => {});
      },
      onShowTab: (tab, replace) => shownTabs.push([tab, replace]),
    });
    // One link per detached panel window, as App.tsx creates them.
    schematicHost = createPanelLinkHost({
      panel: SCHEMATIC_PANEL,
      store: authority,
      theme: () => theme(),
      send: (message) => {
        toSchematic.push(message);
      },
      listen: (handler) => {
        receiveOnSchematicHost = handler;
        return Promise.resolve(() => {});
      },
      onShowTab: (tab, replace) => schematicShownTabs.push([tab, replace]),
    });
    replica = createReplicaLink(
      { send: async (message) => {
        toHost.push(message);
      } },
      {
        panel: MAPPING_PANEL,
        onTheme: (value) => themes.push(value),
        onReveal: () => reveals.push([...replica.store.selectedIds()]),
      },
    );
    schematic = createReplicaLink(
      { send: async (message) => {
        toHost.push(message);
      } },
      { panel: SCHEMATIC_PANEL },
    );
    return dispose;
  });
  const wire = <T>(message: T): T => JSON.parse(JSON.stringify(message));
  /** Every link hears every guest message, as the main window's listener
   * hands it to each of them. */
  const receiveOnMain = (message: GuestMessage) => {
    receiveOnHost(wire(message));
    receiveOnSchematicHost(wire(message));
  };
  /** Drains the guests' outgoing messages to the authority, lets its frame
   * flush run, then drains the frames back to each guest. `drop` loses every
   * frame of the round on the way, like a closed window would. */
  const deliver = async (options: { drop?: boolean } = {}) => {
    const outgoing = toHost.splice(0);
    for (const message of outgoing) receiveOnMain(message);
    await tick();
    const frames = toGuest.splice(0) as FrameMessage[];
    const schematicFrames = toSchematic.splice(0) as FrameMessage[];
    if (options.drop) {
      frames.length = 0;
      schematicFrames.length = 0;
    }
    for (const message of frames) replica.receive(wire(message));
    for (const message of schematicFrames) schematic.receive(wire(message));
    return { outgoing, frames, schematicFrames };
  };
  /** The message with the sender Rust stamps: `panel`'s name, whatever the
   * message claims, unless the test names another panel. */
  const stamped = (panel: string, message: object) => {
    const { from, ...rest } = message as { from?: string };
    return { ...rest, from: from ?? panel };
  };
  return {
    authority,
    replica,
    schematic,
    host,
    bridge,
    pool,
    themes,
    reveals,
    shownTabs,
    schematicShownTabs,
    deliver,
    setTheme,
    /** As if the guest had sent it: Rust stamps the sender and the main
     * window validates the message before the links see it, exactly as
     * App.tsx wires the listener. */
    toAuthority: (message: object) => {
      const parsed = parseGuestMessage(wire(stamped(MAPPING_PANEL, message)));
      if (parsed) receiveOnMain(parsed);
    },
    toSchematicAuthority: (message: object) => {
      const parsed = parseGuestMessage(wire(stamped(SCHEMATIC_PANEL, message)));
      if (parsed) receiveOnMain(parsed);
    },
    /** Straight to the links, past validation: for their own guards. */
    rawToAuthority: (message: object) => receiveOnMain(wire(stamped(MAPPING_PANEL, message)) as GuestMessage),
    toReplica: (message: object) => replica.receive(wire(message) as HostMessage),
    toSchematic: (message: object) => schematic.receive(wire(message) as HostMessage),
    dispose: () => {
      host.dispose();
      schematicHost.dispose();
      disposeRoot();
      authority.dispose();
      replica.store.dispose();
      schematic.store.dispose();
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
    // Past the validator as well: the link's own guards hold on their own.
    h.rawToAuthority({ kind: "bogus" });
    h.rawToAuthority({ kind: "op", session, method: "updateComponentShapes", args: {}, ids: [] });
    h.rawToAuthority({ kind: "op", session, method: "addComponent", args: [marking("RAW")], ids: [7] });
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

  it("acts only on messages stamped with its own guest's name", async () => {
    await attach();
    const session = h.authority.projectSession();
    // Every guest talks to the main window over one event and Rust stamps the
    // real sender. A name Rust would never stamp is nobody's business.
    h.rawToAuthority({ from: "bogus", kind: "hello" });
    h.rawToAuthority({ from: "bogus", kind: "op", session, method: "addComponent", args: [marking("FOREIGN")], ids: ["foreign"] });
    let round = await h.deliver();
    expect(round.frames).toEqual([]);
    expect(round.schematicFrames).toEqual([]);

    // The Schematic window's hello is not Board Mapping's: its answer goes to
    // that window alone, and so does the receipt of its operations.
    h.rawToAuthority({ from: "schematic", kind: "hello" });
    h.rawToAuthority({
      from: "schematic",
      kind: "op",
      session,
      method: "electrical.enqueue",
      args: ["zzz", { kind: "assign", targets: {} }, "Nowhere"],
      ids: [],
      opId: 9,
    });
    round = await h.deliver();
    expect(round.frames).toEqual([]);
    expect(round.schematicFrames).toHaveLength(2);
    expect(round.schematicFrames[1]).toMatchObject({ electrical: { ack: 9, queue: [] } });

    // Board Mapping's own edit is replayed once, by its own link.
    h.toAuthority({ kind: "op", session, method: "addComponent", args: [marking("OWN")], ids: ["own"] });
    round = await h.deliver();
    expect(h.authority.doc()!.components.map((component) => component.id)).toEqual(["own"]);
    expect(round.frames).toHaveLength(1);
    converged();
  });

  it("routes a guest's tab request to the main window, with the components to replace", async () => {
    await attach();
    h.toAuthority({ kind: "show", tab: 2, replace: ["c1"] });
    h.toAuthority({ kind: "show", tab: 0, replace: "not-a-list" });
    h.toAuthority({ kind: "show", tab: -1 });
    expect(h.shownTabs).toEqual([[2, ["c1"]], [0, undefined]]);
    expect((await h.deliver()).frames).toEqual([]);
  });

  it("mirrors the cross-probe both ways, and a repeated gesture again", async () => {
    await attach();
    const session = h.authority.projectSession();
    // A gesture in the guest (a symbol clicked in a detached Schematic).
    guest().setCrossProbe({ session, pcbId: "p", componentIds: ["c1"], source: "schematic", intent: "select" });
    expect((await h.deliver()).outgoing).toEqual([
      {
        kind: "op",
        from: "mapping",
        session,
        method: "setCrossProbe",
        args: [{ session, pcbId: "p", componentIds: ["c1"], source: "schematic", intent: "select" }],
        ids: [],
        changed: false,
      },
    ]);
    expect(h.authority.crossProbe()).toEqual({ session, pcbId: "p", componentIds: ["c1"], source: "schematic", intent: "select" });
    expect((await h.deliver()).frames).toEqual([]);

    // A gesture in the main window (a component located in the Visual Editor).
    const locate = { session, pcbId: "p", componentIds: ["c2"], source: "visual" as const, intent: "locate" as const };
    h.authority.setCrossProbe(locate);
    let round = await h.deliver();
    expect(round.frames).toEqual([expect.objectContaining({ probe: locate })]);
    expect(guest().crossProbe()).toEqual(locate);
    // The same gesture again is a new probe: it travels again.
    h.authority.setCrossProbe({ ...locate });
    round = await h.deliver();
    expect(round.frames).toHaveLength(1);
    expect(round.frames[0].probe).toEqual(locate);
    // Clearing travels as null, and nothing of it travels back as an op.
    h.authority.setCrossProbe(null);
    round = await h.deliver();
    expect(round.frames[0].probe).toBeNull();
    expect(guest().crossProbe()).toBeNull();
    expect(round.outgoing).toEqual([]);
  });

  it("drops a malformed cross-probe from the guest, as a frame's would be", async () => {
    await attach();
    const session = h.authority.projectSession();
    const op = (probe: unknown) =>
      ({ kind: "op", session, method: "setCrossProbe", args: [probe], ids: [], changed: false });
    h.rawToAuthority(op({ session, pcbId: "p", componentIds: "c1", source: "schematic", intent: "select" }));
    h.rawToAuthority(op({ session, pcbId: "p", componentIds: ["c1"], source: "elsewhere" }));
    h.rawToAuthority(op({ session: -1, pcbId: "p", componentIds: [], source: "visual" }));
    h.rawToAuthority(op(undefined));
    expect(h.authority.crossProbe()).toBeNull();
    // A well-formed one lands, duplicates folded.
    h.rawToAuthority(op({ session, pcbId: "p", componentIds: ["c1", "c1", "c2"], source: "schematic", intent: "locate" }));
    expect(h.authority.crossProbe()).toEqual({ session, pcbId: "p", componentIds: ["c1", "c2"], source: "schematic", intent: "locate" });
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
    expect(after.outgoing).toEqual([{ kind: "op", from: "mapping", session: h.authority.projectSession(), method: "undo", args: [], ids: [] }]);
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
    expect(round.outgoing).toEqual([{ kind: "resync", from: "mapping" }]);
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
    expect(round.outgoing).toEqual([{ kind: "resync", from: "mapping" }]);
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
    // The checker flag is the authority's, read from its frames.
    expect(guest().electrical.enabled).toBe(h.authority.electrical.enabled);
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

describe("detached Schematic window (docs/decisions/0018-detached-schematic-window-and-cross-probe.md)", () => {
  let h: Harness;
  afterEach(() => h?.dispose());
  const guest = () => h.schematic.store;
  /** The board each side shows: the window's preview against the authority's. */
  const shown = (store: PlacementStore) => store.visual.activePcb()!;
  const unitX = (pcb: VisualPcb) => pcb.schematic!.units[0].x;
  /** Every seed a Schematic edit carries: all terminals of the board. */
  const terminalsOf = (pcb: VisualPcb) =>
    (pcb.components ?? []).flatMap((c) => c.terminals.map((t) => `${c.id}:${t.number}`));
  const queueOf = (service: PlacementStore["electrical"]) =>
    service.queue().map(({ id, pcbId, label }) => `${id}:${pcbId}:${label}`);
  /** Both sides show the same board and hold the same queue, prompt and flags. */
  const converged = () => {
    expect(jsonEqual(shown(guest()), shown(h.authority))).toBe(true);
    expect(jsonEqual(guest().doc()!.visualEditor, h.authority.doc()!.visualEditor)).toBe(true);
    expect(queueOf(guest().electrical)).toEqual(queueOf(h.authority.electrical));
    expect(guest().electrical.confirmation()?.operation.id).toBe(
      h.authority.electrical.confirmation()?.operation.id,
    );
    expect(guest().electrical.failure()).toBe(h.authority.electrical.failure());
    expect(guest().electrical.waiting()).toBe(h.authority.electrical.waiting());
  };
  /** An opened project with the detached Schematic attached to it; returns
   * the attach frame. */
  async function opened(options: Parameters<typeof harness>[0] = { schematic: true }) {
    h = harness(options);
    await h.authority.openProject("C:\\p\\demo.pcbre");
    h.schematic.hello();
    const { schematicFrames } = await h.deliver();
    expect(schematicFrames).toHaveLength(1);
    return schematicFrames[0];
  }
  /** The symbol of the active board moved to `x`, exactly as a drag in the
   * Schematic hands it to the store (SchematicPanel.tsx): the board it shows
   * and the board it will show instead, with every terminal as a seed. */
  const moveSymbol = (x: number) => {
    const previous = shown(guest());
    const next = structuredClone(previous);
    next.schematic!.units[0].x = x;
    return guest().electrical.edit(previous, next, terminalsOf(next), true, false, false);
  };

  it("attaches with the checker's state and commits a symbol moved in the window", async () => {
    const attach = await opened();
    expect(h.schematic.connected()).toBe(true);
    expect(attach).toMatchObject({
      kind: "frame",
      session: h.authority.projectSession(),
      seq: 1,
      doc: expect.any(Object),
      electrical: { enabled: true, ack: 0, queue: [], confirmation: null, failure: "", waiting: false },
    });
    expect(guest().electrical.enabled).toBe(true);
    expect(unitX(shown(guest()))).toBe(100);

    // The drag shows at once, as the preview of an edit the authority has
    // not heard of yet: nothing is queued anywhere, nothing is committed.
    expect(moveSymbol(60)).toBe(true);
    expect(unitX(shown(guest()))).toBe(60);
    expect(unitX(guest().doc()!.visualEditor!.pcbs[0])).toBe(100);
    expect(unitX(shown(h.authority))).toBe(100);
    expect(guest().electrical.queue()).toEqual([]);
    expect(guest().electrical.pendingIds("p")).toEqual(new Set(["pu1"]));

    // The edit travels as the very descriptor the authority's service builds.
    const { outgoing, schematicFrames } = await h.deliver();
    expect(outgoing).toHaveLength(1);
    const op = outgoing[0] as OpMessage;
    expect(op).toMatchObject({
      kind: "op",
      from: "schematic",
      session: h.authority.projectSession(),
      method: "electrical.enqueue",
      ids: [],
      opId: 1,
    });
    const committed = h.authority.doc()!.visualEditor!.pcbs[0];
    const moved = structuredClone(committed);
    moved.schematic!.units[0].x = 60;
    expect(unpack(op.args)).toEqual([
      "p",
      geometryEdit(committed, moved, terminalsOf(committed), true, false),
      "Component edit",
    ]);
    // Queued on the authority and echoed with the window's own operation id
    // and its changes, which the window's preview now draws.
    expect(queueOf(h.authority.electrical)).toEqual(["1:p:Component edit"]);
    expect(schematicFrames).toHaveLength(1);
    expect(schematicFrames[0]).toMatchObject({
      seq: 2,
      electrical: {
        ack: 1,
        queue: [{ id: 1, pcbId: "p", label: "Component edit", opId: 1, changes: [{ pcbId: "p" }] }],
      },
    });
    expect(unitX(shown(h.authority))).toBe(60);
    expect(unitX(shown(guest()))).toBe(60);
    expect(unitX(guest().doc()!.visualEditor!.pcbs[0])).toBe(100);
    expect(guest().electrical.pendingIds("p")).toEqual(new Set(["pu1"]));

    // The authority's worker validates it: one commit, one frame, no reply.
    await h.pool.drain();
    const done = await h.deliver();
    expect(done.outgoing).toEqual([]);
    expect(done.schematicFrames).toHaveLength(1);
    expect(unitX(h.authority.doc()!.visualEditor!.pcbs[0])).toBe(60);
    expect(unitX(guest().doc()!.visualEditor!.pcbs[0])).toBe(60);
    expect(unitX(shown(guest()))).toBe(60);
    expect(guest().electrical.pendingIds("p")).toEqual(new Set());
    expect(queueOf(h.authority.electrical)).toEqual([]);
    converged();
  });

  it("mirrors the checker's prompt for an edit made in the window, and the answer given there", async () => {
    await opened();
    // Pin 1 (GND) lands on the SIG wire: the authority's checker asks.
    expect(moveSymbol(0)).toBe(true);
    await h.deliver();
    await h.pool.drain();
    const asked = await h.deliver();
    expect(asked.outgoing).toEqual([]);
    const prompt = h.authority.electrical.confirmation()!;
    expect(prompt.prompt.title).toBe("Join connected nets");
    // Nothing is committed anywhere; the window shows the authority's prompt
    // for the operation it queued, by its label.
    expect(unitX(h.authority.doc()!.visualEditor!.pcbs[0])).toBe(100);
    expect(unitX(shown(h.authority))).toBe(0);
    expect(guest().electrical.confirmation()).toEqual({
      operation: { id: prompt.operation.id, pcbId: "p", label: "Component edit" },
      prompt: prompt.prompt,
    });
    expect(unitX(shown(guest()))).toBe(0);
    converged();

    guest().electrical.answer({ choice: "gnd" });
    const answered = await h.deliver();
    expect(answered.outgoing).toEqual([
      { kind: "op", from: "schematic", session: h.authority.projectSession(), method: "electrical.answer", args: [{ choice: "gnd" }], ids: [] },
    ]);
    expect(h.authority.electrical.confirmation()).toBeNull();
    expect(guest().electrical.confirmation()).toBeNull();
    await h.pool.drain();
    const done = await h.deliver();
    expect(done.outgoing).toEqual([]);
    // Committed with the join: the wire and the via follow GND now.
    const board = h.authority.doc()!.visualEditor!.pcbs[0];
    expect(unitX(board)).toBe(0);
    expect(board.schematic!.wires[0].netId).toBe("gnd");
    expect(board.vias!.find((via) => via.id === "v")!.netId).toBe("gnd");
    expect(unitX(shown(guest()))).toBe(0);
    expect(queueOf(h.authority.electrical)).toEqual([]);
    converged();
  });

  it("cancels the pending edit from the window: the preview returns to the committed board", async () => {
    await opened();
    moveSymbol(0);
    await h.deliver();
    await h.pool.drain();
    await h.deliver();
    expect(guest().electrical.confirmation()).not.toBeNull();

    guest().electrical.cancel();
    const round = await h.deliver();
    expect(round.outgoing).toEqual([
      { kind: "op", from: "schematic", session: h.authority.projectSession(), method: "electrical.cancel", args: [], ids: [] },
    ]);
    expect(queueOf(h.authority.electrical)).toEqual([]);
    expect(h.authority.electrical.confirmation()).toBeNull();
    // The edit is gone for good: the window lets its optimistic result go.
    expect(unitX(shown(guest()))).toBe(100);
    expect(guest().electrical.confirmation()).toBeNull();
    expect(guest().electrical.pendingIds("p")).toEqual(new Set());
    expect(guest().statusMessage()).toBe("Pending edit cancelled");
    converged();

    // The window can still edit: a fresh move gets a fresh operation id.
    expect(moveSymbol(60)).toBe(true);
    const again = await h.deliver();
    expect(again.outgoing[0]).toMatchObject({ method: "electrical.enqueue", opId: 2 });
    expect(again.schematicFrames[0]).toMatchObject({ electrical: { ack: 2, queue: [{ id: 2, opId: 2 }] } });
  });

  it("shows a worker failure in the window and retries from there without losing the edit", async () => {
    await opened();
    moveSymbol(60);
    await h.deliver();
    // The authority's worker dies twice: the first crash restarts it, the
    // second stops the checks.
    h.pool.workers[0].onerror?.({ message: "crash", preventDefault: () => {} } as ErrorEvent);
    await tick();
    h.pool.workers[2].onerror?.({ message: "boom", preventDefault: () => {} } as ErrorEvent);
    await h.deliver();
    expect(h.authority.electrical.failure()).toBe("boom");
    expect(guest().electrical.failure()).toBe("boom");
    expect(guest().statusMessage()).toBe("Electrical checks stopped. Retry or cancel pending edits.");
    // Still queued on the authority, so still shown in the window.
    expect(queueOf(guest().electrical)).toEqual(["1:p:Component edit"]);
    expect(unitX(shown(guest()))).toBe(60);
    converged();

    guest().electrical.retry();
    const retried = await h.deliver();
    expect(methodsOf(retried.outgoing)).toEqual(["electrical.retry"]);
    expect(h.authority.electrical.failure()).toBe("");
    expect(guest().electrical.failure()).toBe("");
    await h.pool.drain();
    const done = await h.deliver();
    expect(done.outgoing).toEqual([]);
    expect(unitX(h.authority.doc()!.visualEditor!.pcbs[0])).toBe(60);
    expect(unitX(shown(guest()))).toBe(60);
    expect(queueOf(h.authority.electrical)).toEqual([]);
    converged();
  });

  it("mirrors edits queued in the main window board by board, and follows a PCB switch made in the window", async () => {
    await opened();
    // The Visual Editor in the main window moves the symbols of both PCBs.
    const boards = h.authority.doc()!.visualEditor!.pcbs;
    const entry = (pcb: VisualPcb) => {
      const next = structuredClone(pcb);
      next.schematic!.units[0].x = 105;
      return { pcbId: pcb.id, edit: geometryEdit(pcb, next, [], true, false) };
    };
    expect(h.authority.electrical.enqueue("p", { kind: "batch", edits: boards.map(entry) }, "Move symbols")).toBe(true);
    let round = await h.deliver();
    expect(round.outgoing).toEqual([]);
    expect(round.schematicFrames).toHaveLength(1);
    expect(round.schematicFrames[0]).toMatchObject({
      electrical: {
        queue: [{ id: 1, pcbId: "p", label: "Move symbols", changes: [{ pcbId: "p" }, { pcbId: "q" }] }],
      },
    });
    // The window previews every board the batch touches, as the authority does.
    expect(unitX(shown(guest()))).toBe(105);
    expect(unitX(guest().electrical.preview("q")!)).toBe(105);
    expect(unitX(h.authority.electrical.preview("q")!)).toBe(105);
    expect(unitX(guest().doc()!.visualEditor!.pcbs[0])).toBe(100);

    // The PCB switch is a document mutation like any other.
    guest().visual.activate("q");
    round = await h.deliver();
    expect(round.outgoing).toEqual([
      { kind: "op", from: "schematic", session: h.authority.projectSession(), method: "visual.activate", args: ["q"], ids: [], changed: true },
    ]);
    expect(h.authority.doc()!.visualEditor!.activePcbId).toBe("q");
    expect(shown(guest()).id).toBe("q");
    expect(unitX(shown(guest()))).toBe(105);
    expect(unitX(shown(h.authority))).toBe(105);

    await h.pool.drain();
    round = await h.deliver();
    expect(unitX(h.authority.doc()!.visualEditor!.pcbs[0])).toBe(105);
    expect(unitX(h.authority.doc()!.visualEditor!.pcbs[1])).toBe(105);
    expect(queueOf(h.authority.electrical)).toEqual([]);
    converged();
  });

  it("mirrors a copper drag and a net assignment queued in the main window", async () => {
    await opened();
    // A via dragged on the canvas: the window's preview draws that change.
    const board = h.authority.doc()!.visualEditor!.pcbs[0];
    expect(h.authority.electrical.edit(board, viaAt(board, 30), ["v"], false, true)).toBe(true);
    let round = await h.deliver();
    expect(round.schematicFrames[0]).toMatchObject({
      electrical: { queue: [{ id: 1, pcbId: "p", label: "Copper edit", changes: [{ pcbId: "p" }] }] },
    });
    expect(shown(guest()).vias!.find((via) => via.id === "v")!.x).toBe(30);
    expect(guest().electrical.pendingIds("p")).toEqual(new Set(["v"]));
    expect(guest().doc()!.visualEditor!.pcbs[0].vias!.find((via) => via.id === "v")!.x).toBe(0);

    // An assignment has nothing to preview: the queue entry carries no changes.
    expect(h.authority.electrical.enqueue("p", { kind: "assign", targets: { copperIds: ["pv2"] }, netId: "gnd" }, "Assign net")).toBe(true);
    round = await h.deliver();
    const mirror = round.schematicFrames[0].electrical!;
    expect(mirror.queue.map(({ id, label, opId, changes }) => ({ id, label, echoed: opId !== undefined, boards: changes?.map((entry) => entry.pcbId) }))).toEqual([
      { id: 1, label: "Copper edit", echoed: false, boards: ["p"] },
      { id: 2, label: "Assign net", echoed: false, boards: undefined },
    ]);
    expect(mirror.queue[0].changes![0].changes).toEqual([expect.objectContaining({ before: 0, after: 30 })]);
    expect(guest().electrical.queue()).toEqual([
      { id: 1, pcbId: "p", label: "Copper edit" },
      { id: 2, pcbId: "p", label: "Assign net" },
    ]);
    await h.pool.drain();
    round = await h.deliver();
    const committed = h.authority.doc()!.visualEditor!.pcbs[0];
    expect(committed.vias!.find((via) => via.id === "v")).toMatchObject({ x: 30, netId: "sig" });
    expect(committed.vias!.find((via) => via.id === "pv2")!.netId).toBe("gnd");
    expect(shown(guest()).vias!.find((via) => via.id === "pv2")!.netId).toBe("gnd");
    expect(queueOf(h.authority.electrical)).toEqual([]);
    converged();
  });

  it("with the checker off, an edit is a plain document mutation the authority replays", async () => {
    const attach = await opened({ schematic: true, worker: false });
    expect(attach.electrical).toMatchObject({ enabled: false, ack: 0, queue: [] });
    expect(h.authority.electrical.enabled).toBe(false);
    expect(guest().electrical.enabled).toBe(false);
    // The panel's fallback (SchematicPanel.tsx): replace the board.
    const next = structuredClone(shown(guest()));
    next.schematic!.units[0].x = 60;
    guest().visual.replacePcb(next);
    expect(unitX(shown(guest()))).toBe(60);
    const { outgoing, schematicFrames } = await h.deliver();
    expect(outgoing).toEqual([
      { kind: "op", from: "schematic", session: h.authority.projectSession(), method: "visual.replacePcb", args: [expect.any(Object)], ids: [], changed: true },
    ]);
    expect(unitX(h.authority.doc()!.visualEditor!.pcbs[0])).toBe(60);
    expect(schematicFrames).toHaveLength(1);
    expect(schematicFrames[0].patch).toBeDefined();
    expect(guest().electrical.queue()).toEqual([]);
    converged();
  });

  it("refuses what only the main window may do, and says so in the window", async () => {
    await opened();
    const before = guest().doc();
    guest().visual.deletePcb("q");
    guest().visual.replacePcbs([]);
    guest().visual.calibratePcb(2);
    guest().visual.addPcb();
    expect(guest().panelError()).toBe("This action runs in the main window.");
    expect(guest().doc()).toBe(before);
    // Save- and close-time barriers belong to the authority as well.
    expect(await guest().electrical.flush(true)).toBe(false);
    guest().electrical.release();
    guest().electrical.dispose();
    expect(h.authority.electrical.enabled).toBe(true);
    expect(h.authority.doc()!.visualEditor!.pcbs).toHaveLength(2);
    expect((await h.deliver()).outgoing).toEqual([]);
  });

  it("restores the window with the full document when it edits a board the main window removed", async () => {
    await opened();
    guest().visual.activate("q");
    await h.deliver();
    // The main window removes that board; the frame of it is lost on the way.
    h.authority.visual.deletePcb("q");
    await h.deliver({ drop: true });
    expect(guest().doc()!.visualEditor!.pcbs.map((pcb) => pcb.id)).toEqual(["p", "q"]);
    expect(moveSymbol(60)).toBe(true);
    expect(unitX(shown(guest()))).toBe(60);
    const round = await h.deliver();
    expect(round.schematicFrames).toHaveLength(1);
    expect(round.schematicFrames[0]).toMatchObject({ doc: expect.any(Object) });
    expect(guest().doc()!.visualEditor!.pcbs.map((pcb) => pcb.id)).toEqual(["p"]);
    // The edit went with the board: the window shows the remaining one as it is.
    expect(shown(guest()).id).toBe("p");
    expect(unitX(shown(guest()))).toBe(100);
    expect(guest().electrical.queue()).toEqual([]);
    expect(queueOf(h.authority.electrical)).toEqual([]);
    converged();
  });

  it("serves Board Mapping and the Schematic side by side, each under its own name", async () => {
    await opened();
    h.replica.hello();
    await h.deliver();
    expect(h.replica.connected()).toBe(true);
    // An edit from Board Mapping reaches the authority and the Schematic alike.
    const id = h.replica.store.addComponent(marking("R1"));
    let round = await h.deliver();
    expect(round.outgoing).toEqual([
      { kind: "op", from: "mapping", session: h.authority.projectSession(), method: "addComponent", args: [expect.any(Object)], ids: [id], changed: true },
    ]);
    expect(round.frames).toHaveLength(1);
    expect(round.schematicFrames).toHaveLength(1);
    expect(guest().doc()!.components.map((component) => component.id)).toEqual([id]);
    expect(h.authority.doc()!.components.map((component) => component.id)).toEqual([id]);

    // An edit from the Schematic commits once and reaches both windows.
    moveSymbol(60);
    await h.deliver();
    await h.pool.drain();
    round = await h.deliver();
    expect(round.frames).toHaveLength(1);
    expect(round.schematicFrames).toHaveLength(1);
    expect(unitX(h.replica.store.doc()!.visualEditor!.pcbs[0])).toBe(60);
    expect(unitX(guest().doc()!.visualEditor!.pcbs[0])).toBe(60);
    converged();
    expect(jsonEqual(h.replica.store.doc(), h.authority.doc())).toBe(true);

    // Each window's tab request reaches the main window as its own.
    h.toAuthority({ kind: "show", tab: 2, replace: ["c1"] });
    h.toSchematicAuthority({ kind: "show", tab: 2 });
    expect(h.shownTabs).toEqual([[2, ["c1"]]]);
    expect(h.schematicShownTabs).toEqual([[2, undefined]]);
  });

  it("carries the cross-probe of either side through the Schematic window", async () => {
    await opened();
    const session = h.authority.projectSession();
    // A symbol clicked in the detached Schematic.
    guest().setCrossProbe({ session, pcbId: "p", componentIds: ["pr1"], source: "schematic", intent: "select" });
    expect((await h.deliver()).outgoing).toEqual([
      {
        kind: "op",
        from: "schematic",
        session,
        method: "setCrossProbe",
        args: [{ session, pcbId: "p", componentIds: ["pr1"], source: "schematic", intent: "select" }],
        ids: [],
        changed: false,
      },
    ]);
    expect(h.authority.crossProbe()).toEqual({ session, pcbId: "p", componentIds: ["pr1"], source: "schematic", intent: "select" });
    // A component located in the Visual Editor: the Schematic window hears of it.
    const locate = { session, pcbId: "p", componentIds: ["pr1"], source: "visual" as const, intent: "locate" as const };
    h.authority.setCrossProbe(locate);
    const round = await h.deliver();
    expect(round.schematicFrames).toEqual([expect.objectContaining({ probe: locate })]);
    expect(guest().crossProbe()).toEqual(locate);
    expect(round.outgoing).toEqual([]);
  });
});

describe("replica store on its own", () => {
  function standalone(options: Partial<ReplicaLinkOptions> = {}) {
    const sent: GuestMessage[] = [];
    const replica = createReplicaLink(
      {
        send: async (message) => {
          sent.push(message);
        },
      },
      { panel: MAPPING_PANEL, ...options },
    );
    return { replica, sent, store: replica.store };
  }

  it("names its panel on every message and reports an unreachable authority instead of failing silently", async () => {
    const replica = createReplicaLink(
      { send: async () => { throw new Error("gone"); } },
      { panel: SCHEMATIC_PANEL },
    );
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
    expect(sent).toEqual([{ kind: "resync", from: "mapping" }]);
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

  it("queues a Schematic edit only while the checker runs, and drops one the authority never received", async () => {
    const sent = vi.fn(async () => {
      throw new Error("gone");
    });
    const replica = createReplicaLink({ send: sent }, { panel: SCHEMATIC_PANEL });
    const store = replica.store;
    const off = { enabled: false, ack: 0, queue: [], confirmation: null, failure: "", waiting: false };
    replica.receive({ kind: "frame", session: 1, seq: 1, doc: schematicDoc(), path: null, electrical: off });
    const move = (x: number) => {
      const previous = store.visual.activePcb()!;
      const next = structuredClone(previous);
      next.schematic!.units[0].x = x;
      return store.electrical.edit(previous, next, ["pr1:1", "pr1:2"], true, false, false);
    };
    const unitX = () => store.visual.activePcb()!.schematic!.units[0].x;
    // Without the checker nothing is queued: the edit goes nowhere.
    expect(move(60)).toBe(false);
    expect(sent).not.toHaveBeenCalled();
    expect(unitX()).toBe(100);

    // With it, even while a save on the authority waits for the queue.
    const on = { ...off, enabled: true, waiting: true };
    replica.receive({ kind: "frame", session: 1, seq: 2, electrical: on });
    expect(store.electrical.waiting()).toBe(true);
    expect(move(60)).toBe(true);
    expect(sent).toHaveBeenCalledTimes(1);
    expect(unitX()).toBe(60);
    // The message never left this window: the optimistic result is dropped
    // rather than left to outlive every frame, and the panel is told why.
    await tick();
    expect(unitX()).toBe(100);
    expect(store.electrical.pendingIds("p")).toEqual(new Set());
    expect(store.statusMessage()).toBe("The main window could not be reached.");

    // An unknown board is not an edit either.
    expect(store.electrical.enqueue("zzz", { kind: "assign", targets: {} }, "Nowhere")).toBe(false);
    expect(sent).toHaveBeenCalledTimes(1);
    store.dispose();
  });
});
