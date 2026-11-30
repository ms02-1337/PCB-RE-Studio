// Replica store for a detached panel window (docs/decisions/0017-detached-board-mapping-window.md).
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

import { createSignal } from "solid-js";
import { createPlacementStore, type PlacementStore } from "./store";
import { recordingIds } from "./ids";
import {
  INVOKE_METHODS,
  LOCAL_METHODS,
  REPLAY_METHODS,
  STATE_READERS,
  STORE_ACCESSORS,
  pack,
  type GuestMessage,
  type HostMessage,
  type OpMessage,
  type PanelTheme,
} from "./panelLinkProtocol";
import { PatchMismatchError, apply, decodeFullDocument } from "./docPatch";
import type { ProjectDoc } from "./projectDoc";

export interface ReplicaChannel {
  /** Delivers a message to the main window; rejects when that fails. */
  send(message: GuestMessage): Promise<void>;
}

export interface ReplicaLinkOptions {
  /** The authority's theme, whenever a frame carries a change. */
  onTheme?: (theme: PanelTheme) => void;
  /** A `reveal` landed and its scene tab is active: the shell frames the
   * scene once the canvas reports a real viewport. */
  onReveal?: () => void;
}

type Method = (...args: unknown[]) => unknown;

export function createReplicaLink(channel: ReplicaChannel, options: ReplicaLinkOptions = {}) {
  const base = createPlacementStore(undefined, undefined, undefined, { replica: true });
  const port = base.replica!;
  const [connected, setConnected] = createSignal(false);
  /** Sequence number of the last applied frame; -1 until the first full frame
   * and from a resync until its answer arrives. */
  let seq = -1;
  let pendingReveal: { tabId: string; componentIds: string[] } | null = null;
  const methods = base as unknown as Record<string, Method>;

  const send = (message: GuestMessage) => {
    channel.send(message).catch(() => {
      port.setStatusMessage("The main window could not be reached.");
    });
  };
  const op = (session: number, method: string, args: unknown[], ids: string[], changed?: boolean) => {
    const message: OpMessage = { kind: "op", session, method, args: pack(args) as unknown[], ids };
    if (changed !== undefined) message.changed = changed;
    send(message);
  };
  const resync = () => {
    seq = -1;
    send({ kind: "resync" });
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
  const restate = (session: number, state: ReturnType<typeof panelState>) => {
    op(session, "setSelectedId", [state.ids[0] ?? null], []);
    if (state.ids.length > 1) op(session, "selectMany", [state.ids.slice(1)], []);
    op(session, "setBoardSelected", [state.board], []);
    op(session, "setCropDraft", [state.draft], []);
  };
  /** Runs the mutator locally (recording the ids it mints) and forwards it.
   * The panel state is captured first: the local run may consume it, as
   * applyCrop does with the crop draft. Whether the run changed the document
   * travels with it: the authority answers a replay with a different outcome
   * with the full document. */
  const replayed = (method: string) => (...args: unknown[]) => {
    const session = base.projectSession();
    const state = STATE_READERS.has(method) ? panelState() : null;
    const before = base.doc();
    const { result, ids } = recordingIds(() => methods[method](...args));
    if (state) restate(session, state);
    op(session, method, args, ids, base.doc() !== before);
    return result;
  };
  /** Requests a flow the authority runs on its own (save, lifecycle). */
  const invoked = (method: string) => (...args: unknown[]) => {
    op(base.projectSession(), method, args, []);
    return Promise.resolve();
  };
  /** Like restoreHistory on the authority, an undo step drops the local
   * selection and crop draft so nothing points at a vanished record. */
  const historyStep = (method: "undo" | "redo") => () => {
    void invoked(method)();
    base.setSelectedId(null);
    base.setBoardSelected(false);
    base.setCropDraft(null);
  };

  const forwarded: Record<string, Method> = {};
  for (const method of REPLAY_METHODS) forwarded[method] = replayed(method);
  /** The picker and the asset import run in this window (the dialog belongs
   * to it, and the imported file is project state on disk, not document
   * state); the two document mutations that follow travel like any edit. */
  const addBoardFlow = async () => {
    const board = await base.importBoardImage();
    if (!board) return;
    forwarded.registerAsset(board.asset);
    forwarded.addBoard(board);
  };

  /** A refused call says where it belongs; it never touches the replica. */
  const refused = () => () => {
    base.setPanelError("This action runs in the main window.");
    return Promise.resolve();
  };
  const members: Record<string, unknown> = {};
  for (const [name, member] of Object.entries(base)) {
    if (name === "undo") members.undo = historyStep("undo");
    else if (name === "redo") members.redo = historyStep("redo");
    else if (REPLAY_METHODS.has(name)) members[name] = forwarded[name];
    else if (INVOKE_METHODS.has(name)) members[name] = invoked(name);
    else if (name === "addBoardFlow") members[name] = addBoardFlow;
    else if (LOCAL_METHODS.has(name) || STORE_ACCESSORS.has(name) || name === "replica") members[name] = member;
    else members[name] = refused();
  }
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
      port.adopt(decodeFullDocument(frame.doc), frame.path ?? null, frame.session);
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
    hello: () => send({ kind: "hello" }),
    resync,
    connected,
  };
}

export type ReplicaLink = ReturnType<typeof createReplicaLink>;
