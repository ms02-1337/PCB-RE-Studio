// Authority side of the panel link (docs/decisions/0017-detached-board-mapping-window.md):
// the main window replays the guest's operations on its own store and streams
// frames - the full document on attach and on every project change, identity
// patches in between, plus whichever mirrored fields changed. Create it
// inside a reactive scope: the frame effect is disposed with that scope.

import { createEffect, createSignal } from "solid-js";
import type { PlacementStore } from "./store";
import { withPresetIds } from "./ids";
import {
  INVOKE_METHODS,
  REPLAY_METHODS,
  unpack,
  type GuestMessage,
  type HostMessage,
  type OpMessage,
  type PanelTheme,
} from "./panelLinkProtocol";
import { diff, encodeFullDocument } from "./docPatch";
import type { ProjectDoc } from "./projectDoc";

export interface PanelLinkHostOptions {
  store: PlacementStore;
  theme: () => PanelTheme;
  /** Delivers a message to the guest window. */
  send(message: HostMessage): void;
  /** Installs the guest-message listener; resolves once messages can arrive. */
  listen(handler: (message: GuestMessage) => void): Promise<() => void>;
  /** The guest asked for a main-window tab (e.g. "Open the Projects tab"). */
  onShowTab?: (tab: number) => void;
}

type Method = (...args: unknown[]) => unknown;

export function createPanelLinkHost(options: PanelLinkHostOptions) {
  const { store } = options;
  const methods = store as unknown as Record<string, Method>;
  const [attached, setAttached] = createSignal(false);
  /** Document sent by the previous frame: the base of the next patch. */
  let lastDoc: ProjectDoc | null = null;
  let lastSession = -1;
  let seq = 0;
  let disposed = false;
  let last: {
    path: string | null;
    saveState: string;
    status: string;
    canUndo: boolean;
    canRedo: boolean;
    theme: string;
  } = { path: null, saveState: "", status: "", canUndo: false, canRedo: false, theme: "" };

  /** Builds one frame. Full frames (attach, resync) carry every mirrored
   * field; otherwise only the document patch and the fields that changed. */
  const frame = (full: boolean, withView: boolean) => {
    const doc = store.doc();
    const session = store.projectSession();
    const sessionChanged = session !== lastSession;
    const message: HostMessage = { kind: "frame", session, seq: 0 };
    let content = full;
    if (full || sessionChanged || doc === null || lastDoc === null) {
      message.doc = encodeFullDocument(doc);
      content = true;
    } else {
      const patch = diff(lastDoc, doc);
      if (patch !== undefined) {
        message.patch = patch;
        content = true;
      }
    }
    const path = store.projectPath();
    const saveState = store.saveState();
    const status = store.statusMessage();
    const canUndo = store.canUndo();
    const canRedo = store.canRedo();
    const theme = options.theme();
    // Every mirrored field marks the frame as content-bearing: a scalar-only
    // change (a save, an undo) must travel even without a document patch.
    const mirror = (changed: boolean, set: () => void) => {
      if (full || sessionChanged || changed) {
        set();
        content = true;
      }
    };
    mirror(path !== last.path, () => {
      message.path = path;
    });
    mirror(saveState !== last.saveState, () => {
      message.saveState = saveState;
    });
    mirror(status !== last.status, () => {
      message.status = status;
    });
    mirror(canUndo !== last.canUndo, () => {
      message.canUndo = canUndo;
    });
    mirror(canRedo !== last.canRedo, () => {
      message.canRedo = canRedo;
    });
    mirror(theme !== last.theme, () => {
      message.theme = theme;
    });
    if (withView) {
      message.tool = store.tool();
      message.selectedIds = store.selectedIds();
      content = true;
    }
    lastDoc = doc;
    lastSession = session;
    last = { path, saveState, status, canUndo, canRedo, theme };
    // The sequence counts sent frames only, or the guest would see a gap
    // after every silent run.
    if (content) {
      message.seq = ++seq;
      options.send(message);
    }
  };

  /** Applies one guest operation. Ops computed against a previous project
   * session are dropped; only allowlisted methods run with well-formed
   * arguments, and replayed mutators mint exactly the ids the optimistic
   * run recorded. A replay that changed the document where the optimistic
   * run did not, or the reverse, ran on a different document (an edit of
   * this window crossed in flight): the full document restores the guest. */
  const applyOp = (op: OpMessage) => {
    if (op.session !== store.projectSession()) return;
    if (!Array.isArray(op.args) || !Array.isArray(op.ids) || !op.ids.every((id) => typeof id === "string")) return;
    const method = methods[op.method];
    if (typeof method !== "function") return;
    const args = unpack(op.args) as unknown[];
    const before = store.doc();
    if (REPLAY_METHODS.has(op.method)) withPresetIds(op.ids, () => method(...args));
    else if (INVOKE_METHODS.has(op.method)) void method(...args);
    if (op.changed !== undefined && op.changed !== (store.doc() !== before)) requestFrame(true);
  };

  const handler = (message: GuestMessage) => {
    if (disposed) return;
    switch (message.kind) {
      case "hello":
      case "resync":
        // The attach is answered at once (nothing of this link is in flight
        // before it); later on, a resync joins the pending flush as a full
        // frame. The full frame goes out before `attached` flips: the effect
        // run that follows then finds nothing left to add.
        if (message.kind === "hello" || !attached()) {
          frame(true, true);
          setAttached(true);
        } else requestFrame(true);
        break;
      case "op":
        applyOp(message);
        break;
      case "show":
        options.onShowTab?.(message.tab);
        break;
    }
  };
  // Nothing is streamed before the guest said hello: its full frame carries
  // everything accumulated meanwhile. A run only notes that something
  // changed; the frame is built once per microtask, so a mutator that writes
  // several signals (document, save state, status, history flags) still
  // produces a single frame instead of one per signal.
  const mirrored = [
    store.doc,
    store.projectSession,
    store.projectPath,
    store.saveState,
    store.statusMessage,
    store.canUndo,
    store.canRedo,
    options.theme,
  ];
  let flushQueued = false;
  let fullPending = false;
  const requestFrame = (full: boolean) => {
    fullPending = fullPending || full;
    if (flushQueued) return;
    flushQueued = true;
    queueMicrotask(() => {
      flushQueued = false;
      const whole = fullPending;
      fullPending = false;
      if (!disposed) frame(whole, false);
    });
  };
  createEffect(() => {
    if (!attached()) return;
    for (const read of mirrored) read();
    requestFrame(false);
  });
  const stopping = options.listen(handler);
  const ready = stopping.then(() => undefined);
  const dispose = () => {
    disposed = true;
    void stopping.then((unlisten) => unlisten()).catch(() => undefined);
  };
  /** Asks the guest to select markings of the given scene tab; the caller
   * activates that tab on the authority and raises the guest window. */
  const reveal = (request: { session: number; tabId: string; componentIds: string[] }) => {
    if (!disposed) options.send({ kind: "reveal", ...request });
  };
  return { ready, dispose, reveal };
}

export type PanelLinkHost = ReturnType<typeof createPanelLinkHost>;
