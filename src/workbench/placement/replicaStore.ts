// Replica store for a detached panel window (docs/decisions/0017-detached-board-mapping-window.md,
// docs/decisions/0018-detached-schematic-window-and-cross-probe.md).
// The guest runs the real placement store in replica mode: every edit
// executes locally at once (synchronous return values, immediate canvas
// feedback, unchanged panel components) and is then forwarded as an operation
// that the main window replays on the authoritative document with the same
// ids. Frames from the main window keep the local document converged, so an
// optimistic result never survives a rejected or no-op replay: each op says
// whether the optimistic run changed the document, and the authority answers
// a replay with another outcome with the full document.
//
// Every member of the store is classified (panelLinkProtocol.ts): replayed,
// invoked on the authority, local, read-only or refused. A call that is none
// of the first four is refused, because a mutation the authority never hears
// of would leave the replica diverged from the base of every later patch.
//
// The Schematic also reads `store.visual` and `store.electrical`, which get
// facades here. The authority owns the one electrical worker and queue; the
// guest shows their state from frames and describes its edits with the very
// descriptor the authority's service builds (geometryEdit), so both sides
// compute the same diff. Until the authority acknowledges such an edit it
// lives in a local queue and shows through `preview`, exactly like a queued
// edit shows through the authority's preview.

import { batch, createMemo, createSignal } from "solid-js";
import { createPlacementStore, type PlacementStore } from "./store";
import { recordingIds } from "./ids";
import { applyPcb, geometryEdit, type ElectricalService } from "../electrical/background/service";
import type { Edit } from "../electrical/background/protocol";
import type { VisualPcb } from "../visual/model";
import type { PanelId } from "../../bridge/panelLink";
import {
  INVOKE_METHODS,
  LOCAL_METHODS,
  REPLAY_METHODS,
  STATE_READERS,
  STORE_ACCESSORS,
  VISUAL_REFUSED_METHODS,
  pack,
  type ElectricalMirror,
  type GuestMessage,
  type HostMessage,
  type OpMessage,
  type PanelTheme,
  type QueuedChanges,
} from "./panelLinkProtocol";
import { PatchMismatchError, apply, decodeFullDocument } from "./docPatch";
import type { ProjectDoc } from "./projectDoc";

export interface ReplicaChannel {
  /** Delivers a message to the main window; rejects when that fails. */
  send(message: GuestMessage): Promise<void>;
}

export interface ReplicaLinkOptions {
  /** The panel window this store serves; every message names it. */
  panel: PanelId;
  /** The authority's theme, whenever a frame carries a change. */
  onTheme?: (theme: PanelTheme) => void;
  /** A `reveal` landed and its scene tab is active: the shell frames the
   * scene once the canvas reports a real viewport. */
  onReveal?: () => void;
}

type Method = (...args: unknown[]) => unknown;
/** An edit this window enqueued that the authority has not echoed yet. */
interface LocalOperation {
  opId: number;
  boards: QueuedChanges[];
}

const NO_ELECTRICAL: ElectricalMirror = {
  enabled: false,
  ack: 0,
  queue: [],
  confirmation: null,
  failure: "",
  waiting: false,
};

/** The boards an edit touches with its field-level changes: the part of it
 * a preview draws (a replacement or a net assignment has none). */
function boardsOf(pcbId: string, edit: Edit): QueuedChanges[] {
  const entries = edit.kind === "batch" ? edit.edits : [{ pcbId, edit }];
  return entries.flatMap((entry) =>
    entry.edit.kind === "geometry" ? [{ pcbId: entry.pcbId, changes: entry.edit.changes }] : [],
  );
}

export function createReplicaLink(channel: ReplicaChannel, options: ReplicaLinkOptions) {
  const base = createPlacementStore(undefined, undefined, undefined, { replica: true });
  const port = base.replica!;
  const from = options.panel;
  const [connected, setConnected] = createSignal(false);
  /** Sequence number of the last applied frame; -1 until the first full frame
   * and from a resync until its answer arrives. */
  let seq = -1;
  let pendingReveal: { tabId: string; componentIds: string[] } | null = null;
  const methods = base as unknown as Record<string, Method>;

  const send = (message: GuestMessage, onFailure?: () => void) => {
    channel.send(message).catch(() => {
      // An edit that never left this window is never acknowledged: drop it,
      // or its optimistic result would outlive every frame.
      onFailure?.();
      port.setStatusMessage("The main window could not be reached.");
    });
  };
  const op = (
    method: string,
    args: unknown[],
    ids: string[],
    changed?: boolean,
    opId?: number,
    onFailure?: () => void,
  ) => {
    const message: OpMessage = {
      kind: "op",
      from,
      session: base.projectSession(),
      method,
      args: pack(args) as unknown[],
      ids,
    };
    if (changed !== undefined) message.changed = changed;
    if (opId !== undefined) message.opId = opId;
    send(message, onFailure);
  };
  const resync = () => {
    seq = -1;
    send({ kind: "resync", from });
  };

  /** Runs one store call locally (recording the ids it mints) and forwards
   * it. The panel state is captured first: the local run may consume it, as
   * applyCrop does with the crop draft. Whether the run changed the document
   * travels with it: the authority answers a replay with a different outcome
   * with the full document. */
  const forward = <T>(method: string, args: unknown[], localRun: () => T): T => {
    const state = STATE_READERS.has(method) ? panelState() : null;
    const before = base.doc();
    const { result, ids } = recordingIds(localRun);
    if (state) restate(state);
    op(method, args, ids, base.doc() !== before);
    return result;
  };
  /** The panel state an authority-side mutator may read. */
  const panelState = () => ({
    ids: base.selectedIds(),
    board: base.boardSelected(),
    draft: base.cropDraft(),
  });
  /** Restates captured panel state without running anything locally: the op
   * that follows is replayed against exactly the state it was computed with,
   * even if the main window took a history step (which clears its own
   * selection) in the meantime. */
  const restate = (state: ReturnType<typeof panelState>) => {
    op("setSelectedId", [state.ids[0] ?? null], []);
    if (state.ids.length > 1) op("selectMany", [state.ids.slice(1)], []);
    op("setBoardSelected", [state.board], []);
    op("setCropDraft", [state.draft], []);
  };
  const replayed = (method: string) => (...args: unknown[]) =>
    forward(method, args, () => methods[method](...args));
  /** Requests a flow the authority runs on its own (save, lifecycle). */
  const invoked = (method: string) => (...args: unknown[]) => {
    op(method, args, []);
    return Promise.resolve();
  };
  /** Like restoreHistory on the authority, an undo step drops the local
   * selection and crop draft so nothing points at a vanished record. */
  const historyStep = () => {
    base.setSelectedId(null);
    base.setBoardSelected(false);
    base.setCropDraft(null);
  };
  /** A refused call says where it belongs; it never touches the replica. */
  const refused = () => () => {
    base.setPanelError("This action runs in the main window.");
    return Promise.resolve();
  };

  // ---- electrical: the authority's worker and queue, mirrored ----------------

  const [mirror, setMirror] = createSignal<ElectricalMirror>(NO_ELECTRICAL);
  const [local, setLocal] = createSignal<LocalOperation[]>([]);
  let opSequence = 0;
  /** The changes the authority's queue will hold once every local edit has
   * arrived: its mirrored queue, then this window's edits it has not echoed
   * yet, in the order they were sent. */
  const pending = createMemo<QueuedChanges[]>(() => {
    const queue = mirror().queue;
    const echoed = new Set(queue.flatMap((entry) => (entry.opId === undefined ? [] : [entry.opId])));
    return [
      ...queue.flatMap((entry) => entry.changes ?? []),
      ...local().filter((operation) => !echoed.has(operation.opId)).flatMap((operation) => operation.boards),
    ];
  });
  /** Adopts the authority's queue and lets go of every local edit it has
   * dealt with: one that is acknowledged and no longer queued has been
   * committed, cancelled or refused, and the document frame carries the
   * outcome. One still queued is echoed with this window's id. */
  const settle = (next: ElectricalMirror) => {
    batch(() => {
      setMirror(next);
      if (!next.ack) return;
      const queued = new Set(next.queue.flatMap((entry) => (entry.opId === undefined ? [] : [entry.opId])));
      setLocal((operations) => operations.filter((operation) => operation.opId > next.ack || queued.has(operation.opId)));
    });
  };
  /** Every committed board with the queued edits applied, as the authority's
   * preview shows it (a memo there as well, so a board keeps its identity
   * while nothing changed). */
  const previews = createMemo(() => {
    const queued = pending();
    const boards = new Map<string, VisualPcb>();
    for (const board of base.visual.editor()?.pcbs ?? []) {
      boards.set(
        board.id,
        queued.reduce((next, entry) => (entry.pcbId === board.id ? applyPcb(next, entry.changes) : next), board),
      );
    }
    return boards;
  });
  const preview = (id: string): VisualPcb | undefined => previews().get(id);
  const boards = () => base.visual.editor()?.pcbs ?? [];
  const enqueue = (pcbId: string, edit: Edit, label: string): boolean => {
    if (!mirror().enabled || !boards().some((pcb) => pcb.id === pcbId)) return false;
    const opId = ++opSequence;
    setLocal((operations) => [...operations, { opId, boards: boardsOf(pcbId, edit) }]);
    op(
      "electrical.enqueue",
      [pcbId, edit, label],
      [],
      undefined,
      opId,
      () => setLocal((operations) => operations.filter((operation) => operation.opId !== opId)),
    );
    return true;
  };
  /** Calls the authority runs on its queue: the arguments travel, the result
   * comes back as a frame. */
  const forwarded = (name: string) => (...args: unknown[]) => {
    op(`electrical.${name}`, args, []);
  };
  const queue = createMemo(() =>
    mirror().queue.map(({ id, pcbId, label, opId }) => ({ id, pcbId, label, opId })),
  );
  const confirmation = createMemo(() => {
    const current = mirror().confirmation;
    if (!current) return null;
    const operation = queue().find((entry) => entry.id === current.id);
    return { operation: { id: current.id, pcbId: current.pcbId, label: operation?.label ?? "" }, prompt: current.prompt };
  });
  const failure = createMemo(() => mirror().failure);
  const waiting = createMemo(() => mirror().waiting);
  const pendingIds = (pcbId: string) =>
    new Set(
      pending()
        .filter((entry) => entry.pcbId === pcbId)
        .flatMap((entry) => entry.changes)
        .flatMap((change) => {
          const part = change.path.find((segment) => typeof segment !== "string");
          return part && typeof part === "object" ? [part.value] : [];
        }),
    );
  const electrical = {
    get enabled() {
      return mirror().enabled;
    },
    queue,
    confirmation,
    failure,
    waiting,
    /** No worker runs here; the Visual Editor, the only reader of
     * diagnostics, stays in the main window. */
    diagnostics: () => ({}),
    version: () => 0,
    enqueue,
    cancel: forwarded("cancel"),
    answer: forwarded("answer"),
    retry: forwarded("retry"),
    cancelWait: forwarded("cancelWait"),
    /** Save- and close-time barriers belong to the authority; a caller that
     * met one here would be told it did not finish. */
    flush: () => Promise.resolve(false),
    release: () => undefined,
    dispose: () => undefined,
    preview,
    pendingIds,
    edit: (
      previous: VisualPcb,
      next: VisualPcb,
      seeds: string[],
      component: boolean,
      adopt: boolean,
      auto = false,
      added?: string,
      schematic?: Parameters<ElectricalService["edit"]>[7],
      targets?: string[],
    ) =>
      enqueue(
        next.id,
        geometryEdit(previous, next, seeds, component, adopt, auto, added, schematic, targets),
        component ? "Component edit" : "Copper edit",
      ),
  };

  // ---- visual: the Schematic's document side ---------------------------------

  const baseVisual = base.visual;
  const committed = baseVisual.activePcb;
  const visualFacade: Record<string, unknown> = {
    editor: baseVisual.editor,
    /** The committed board, or the preview while the checker runs: the
     * same choice the authority's store makes. */
    activePcb: () => {
      const pcb = committed();
      return electrical.enabled && pcb ? preview(pcb.id) ?? pcb : pcb;
    },
    activate: (id: string) => forward("visual.activate", [id], () => baseVisual.activate(id)),
    /** With the checker on, an edit travels as the electrical descriptor
     * computed against the preview; with it off, it is a plain document
     * mutation. */
    replacePcb: (next: VisualPcb) => {
      if (electrical.enabled) {
        const previous = preview(next.id);
        if (previous) electrical.edit(previous, next, [], true, false);
        return;
      }
      forward("visual.replacePcb", [next], () => baseVisual.replacePcb(next));
    },
  };
  for (const name of VISUAL_REFUSED_METHODS) visualFacade[name] = refused();

  const forwardedMethods: Record<string, Method> = {};
  for (const method of REPLAY_METHODS) forwardedMethods[method] = replayed(method);
  /** The picker and the asset import run in this window (the dialog belongs
   * to it, and the imported file is project state on disk, not document
   * state); the two document mutations that follow travel like any edit. */
  const addBoardFlow = async () => {
    const board = await base.importBoardImage();
    if (!board) return;
    forwardedMethods.registerAsset(board.asset);
    forwardedMethods.addBoard(board);
  };

  const members: Record<string, unknown> = {};
  for (const [name, member] of Object.entries(base)) {
    if (name === "undo") {
      members.undo = () => {
        void invoked("undo")();
        historyStep();
      };
    } else if (name === "redo") {
      members.redo = () => {
        void invoked("redo")();
        historyStep();
      };
    } else if (REPLAY_METHODS.has(name)) members[name] = forwardedMethods[name];
    else if (INVOKE_METHODS.has(name)) members[name] = invoked(name);
    else if (name === "addBoardFlow") members[name] = addBoardFlow;
    else if (LOCAL_METHODS.has(name) || STORE_ACCESSORS.has(name) || name === "replica") members[name] = member;
    else members[name] = refused();
  }
  members.visual = visualFacade;
  members.electrical = electrical as unknown as ElectricalService;
  const store = members as unknown as PlacementStore;

  /** The store clears the scene selection, the crop draft and the paste
   * ghost when the active tab changes; a switch that arrives in a frame gets
   * the same treatment, locally only (the authority made it already). */
  const followTabSwitch = (before: ProjectDoc | null, after: ProjectDoc | null) => {
    if (!before?.activeMappingTabId || before.activeMappingTabId === after?.activeMappingTabId) return;
    base.setSelectedId(null);
    base.setBoardSelected(false);
    base.setCropDraft(null);
    base.cancelComponentPlacement();
    base.setTool("select");
  };
  /** Drops selected markings the authority removed, keeping the order of the rest. */
  const pruneSelection = () => {
    const current = base.doc();
    const selected = base.selectedIds();
    if (!current || selected.length === 0) return;
    const alive = new Set(current.components.map((component) => component.id));
    if (selected.every((id) => alive.has(id))) return;
    const board = base.boardSelected();
    const kept = selected.filter((id) => alive.has(id));
    base.setSelectedId(kept[0] ?? null);
    if (kept.length > 1) base.selectMany(kept.slice(1));
    base.setBoardSelected(board);
  };
  /** Applies a pending reveal once its scene tab is the active one (the tab
   * switch travels in a frame that may land after the reveal). */
  const settleReveal = () => {
    if (!pendingReveal) return;
    const current = base.doc();
    if (!current || current.activeMappingTabId !== pendingReveal.tabId) return;
    const { componentIds } = pendingReveal;
    pendingReveal = null;
    base.setSelectedId(componentIds[0] ?? null);
    base.selectMany(componentIds);
    options.onReveal?.();
  };

  const receive = (message: HostMessage) => {
    if (message.kind === "reveal") {
      if (message.session === base.projectSession()) {
        pendingReveal = message;
        settleReveal();
      }
      return;
    }
    const frame = message;
    if ("doc" in frame) {
      // The authority's complete answer (attach or resync): it supersedes
      // every frame that may still be in flight and restarts the sequence.
      const before = base.doc();
      const previousSession = base.projectSession();
      port.adopt(decodeFullDocument(frame.doc), frame.path ?? null, frame.session);
      // An edit of the previous project was dropped with that project.
      if (previousSession !== base.projectSession()) setLocal([]);
      followTabSwitch(before, base.doc());
      if (frame.tool) base.setTool(frame.tool);
      if (frame.selectedIds) {
        base.setSelectedId(frame.selectedIds[0] ?? null);
        base.selectMany(frame.selectedIds);
      }
    } else {
      // Between a resync and its answer only the full frame counts: a patch
      // still in flight describes a document this replica cannot vouch for.
      if (seq === -1) return;
      if (frame.seq !== seq + 1 || frame.session !== base.projectSession()) {
        resync();
        return;
      }
      const current = base.doc();
      if (frame.patch !== undefined && current) {
        try {
          const next = apply(current, frame.patch) as ProjectDoc;
          port.setDocument(next);
          followTabSwitch(current, next);
        } catch (error) {
          if (!(error instanceof PatchMismatchError)) throw error;
          resync();
          return;
        }
      }
    }
    // Either history flag may travel alone; neither one ever resets the other.
    if (frame.path !== undefined) port.setPath(frame.path);
    if (frame.saveState !== undefined) port.setSaveState(frame.saveState);
    if (frame.status !== undefined) port.setStatusMessage(frame.status);
    if (frame.canUndo !== undefined || frame.canRedo !== undefined) {
      port.setHistory({ canUndo: frame.canUndo, canRedo: frame.canRedo });
    }
    if (frame.probe !== undefined) port.setCrossProbe(frame.probe);
    // After the document: a local edit is dropped once its commit is in.
    if (frame.electrical !== undefined) settle(frame.electrical);
    if (frame.theme !== undefined) options.onTheme?.(frame.theme);
    seq = frame.seq;
    setConnected(true);
    pruneSelection();
    settleReveal();
  };

  return {
    store,
    receive,
    /** Asks for the first full frame; call once the listener is in place. */
    hello: () => send({ kind: "hello", from }),
    resync,
    connected,
  };
}

export type ReplicaLink = ReturnType<typeof createReplicaLink>;
