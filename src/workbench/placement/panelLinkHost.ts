// Authority side of the panel link (docs/decisions/0017-detached-board-mapping-window.md,
// docs/decisions/0018-detached-schematic-window-and-cross-probe.md): one link
// per detached panel window. The main window replays that guest's operations
// on its own store and streams frames - the full document on attach and on
// every project change, identity patches in between, plus whichever mirrored
// fields changed. Create it inside a reactive scope: the frame effect is
// disposed with that scope.

import { createEffect, createSignal } from "solid-js";
import type { CrossProbe, PlacementStore } from "./store";
import { withPresetIds } from "./ids";
import type { PanelId } from "../../bridge/panelLink";
import type { Approval, Edit } from "../electrical/background/protocol";
import {
  ELECTRICAL_FORWARDED_METHODS,
  INVOKE_METHODS,
  REPLAY_METHODS,
  VISUAL_REPLAY_METHODS,
  isEdit,
  parseCrossProbe,
  unpack,
  type ElectricalMirror,
  type GuestMessage,
  type HostMessage,
  type OpMessage,
  type PanelTheme,
  type QueuedChanges,
} from "./panelLinkProtocol";
import { diff, encodeFullDocument } from "./docPatch";
import type { ProjectDoc } from "./projectDoc";

export interface PanelLinkHostOptions {
  /** The guest window this link serves. Every guest talks to the main window
   * over one event and Rust stamps the real sender on each message; a
   * message from another panel is not this link's business. */
  panel: PanelId;
  store: PlacementStore;
  theme: () => PanelTheme;
  /** Delivers a message to the guest window. */
  send(message: HostMessage): void;
  /** Installs the guest-message listener; resolves once messages can arrive. */
  listen(handler: (message: GuestMessage) => void): Promise<() => void>;
  /** The guest asked for a main-window tab (e.g. "Open the Projects tab");
   * `replace` asks the Visual Editor to open the footprint/symbol
   * replacement flow for those components. */
  onShowTab?: (tab: number, replace?: string[]) => void;
}

const ELECTRICAL_PREFIX = "electrical.";

export function createPanelLinkHost(options: PanelLinkHostOptions) {
  const { store } = options;
  const service = store.electrical;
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
    /** The cross-probe last sent, by identity: a repeated gesture is a new
     * object with the same content, and must travel again. */
    probe: CrossProbe | null;
    /** The electrical mirror last sent, without the queued changes (a queued
     * operation never rewrites its edit). */
    electrical: string;
  } = { path: null, saveState: "", status: "", canUndo: false, canRedo: false, theme: "", probe: null, electrical: "" };
  /** Guest operation ids by authority operation id, for the operations the
   * guest enqueued, so the mirror can echo them. */
  const guestOps = new Map<number, number>();
  /** Highest guest operation id received so far: a receipt, by which the
   * guest lets go of the edits the authority has dealt with. */
  let ack = 0;
  /** The mirror changed with no signal of its own (an acknowledgement). */
  let electricalDirty = false;
  let flushQueued = false;
  let fullPending = false;

  /** What a queued edit changes, by board: the part of it a preview draws. */
  const queuedChanges = (pcbId: string, edit: Edit): QueuedChanges[] | undefined => {
    const entries = edit.kind === "batch" ? edit.edits : [{ pcbId, edit }];
    const boards = entries.flatMap((entry) =>
      entry.edit.kind === "geometry" ? [{ pcbId: entry.pcbId, changes: entry.edit.changes }] : [],
    );
    return boards.length ? boards : undefined;
  };

  /** The authority's electrical state as a guest reads it. */
  const electricalMirror = (): ElectricalMirror => {
    const queue = service.queue();
    const live = new Set(queue.map((operation) => operation.id));
    for (const id of guestOps.keys()) if (!live.has(id)) guestOps.delete(id);
    const current = service.confirmation();
    return {
      enabled: service.enabled,
      ack,
      queue: queue.map((operation) => {
        const entry: ElectricalMirror["queue"][number] = {
          id: operation.id,
          pcbId: operation.pcbId,
          label: operation.label,
        };
        const opId = guestOps.get(operation.id);
        if (opId !== undefined) entry.opId = opId;
        const changes = queuedChanges(operation.pcbId, operation.edit);
        if (changes) entry.changes = changes;
        return entry;
      }),
      confirmation: current
        ? { id: current.operation.id, pcbId: current.operation.pcbId, prompt: current.prompt }
        : null,
      failure: service.failure(),
      waiting: service.waiting(),
    };
  };
  /** The mirror without the change lists, which the guest only draws. */
  const mirrorKey = (mirror: ElectricalMirror) =>
    JSON.stringify({
      ...mirror,
      queue: mirror.queue.map((entry) => ({ id: entry.id, pcbId: entry.pcbId, label: entry.label, opId: entry.opId })),
    });

  /** Nothing is streamed before the guest said hello: its full frame carries
   * everything accumulated meanwhile. A run only notes that something
   * changed; the frame is built once per microtask, so a mutator that writes
   * several signals (document, save state, status, history flags) still
   * produces a single frame instead of one per signal. */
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
    const probe = store.crossProbe();
    const electrical = electricalMirror();
    const electricalKey = mirrorKey(electrical);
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
    mirror(probe !== last.probe, () => {
      message.probe = probe;
    });
    mirror(electricalDirty || electricalKey !== last.electrical, () => {
      message.electrical = electrical;
    });
    if (withView) {
      message.tool = store.tool();
      message.selectedIds = store.selectedIds();
      content = true;
    }
    lastDoc = doc;
    lastSession = session;
    last = { path, saveState, status, canUndo, canRedo, theme, probe, electrical: electricalKey };
    electricalDirty = false;
    // The sequence counts sent frames only, or the guest would see a gap
    // after every silent run.
    if (content) {
      message.seq = ++seq;
      options.send(message);
    }
  };

  /** A store member by call name, dotted for the facades (`visual.activate`). */
  const resolve = (name: string): unknown =>
    name.split(".").reduce<unknown>((member, part) => (member as Record<string, unknown> | null)?.[part], store);

  /** Runs an electrical call of the guest on the authority's queue. Nothing
   * is returned: the next frame carries the queue, the prompt and the
   * acknowledgement, which is how the guest learns the outcome. */
  const applyElectrical = (op: OpMessage) => {
    if (!ELECTRICAL_FORWARDED_METHODS.has(op.method)) return;
    const args = unpack(op.args) as unknown[];
    const name = op.method.slice(ELECTRICAL_PREFIX.length);
    if (name === "enqueue") {
      const [pcbId, edit, label] = args;
      if (typeof pcbId !== "string" || !isEdit(edit) || typeof label !== "string") return;
      const before = new Set(service.queue().map((operation) => operation.id));
      if (service.enqueue(pcbId, edit, label)) {
        // Echoed with the guest's id while queued, so the guest can tell its
        // own optimistic edit from one made in the main window.
        const added = service.queue().find((operation) => !before.has(operation.id));
        if (added && op.opId !== undefined) guestOps.set(added.id, op.opId);
      } else if (!store.visual.editor()?.pcbs.some((pcb) => pcb.id === pcbId)) {
        // The board is gone here, so the guest's document is stale; only the
        // full one shows it. (Refused for a save in progress, an edit is
        // dropped as silently as it is in the main window.)
        requestFrame(true);
      }
    } else if (name === "answer") {
      const approval = args[0];
      if (typeof approval === "object" && approval !== null && !Array.isArray(approval))
        service.answer(approval as Approval);
    } else if (name === "cancel") service.cancel(typeof args[0] === "number" ? args[0] : undefined);
    else if (name === "retry") service.retry();
    else service.cancelWait();
    requestFrame(false);
  };

  /** Applies one guest operation. Ops computed against a previous project
   * session are dropped; only allowlisted methods run with well-formed
   * arguments, and replayed mutators mint exactly the ids the optimistic
   * run recorded. A replay that changed the document where the optimistic
   * run did not, or the reverse, ran on a different document (an edit of
   * this window crossed in flight): the full document restores the guest. */
  const applyOp = (op: OpMessage) => {
    if (op.opId !== undefined) {
      // Acknowledged on receipt, whatever becomes of it: the guest must never
      // keep an optimistic edit the authority did not queue. The frame goes
      // out even when the op is dropped below.
      ack = Math.max(ack, op.opId);
      electricalDirty = true;
      requestFrame(false);
    }
    if (op.session !== store.projectSession()) return;
    if (!Array.isArray(op.args) || !Array.isArray(op.ids) || !op.ids.every((id) => typeof id === "string")) return;
    if (op.method.startsWith(ELECTRICAL_PREFIX)) {
      applyElectrical(op);
      return;
    }
    if (op.method === "setCrossProbe") {
      // Session view state, not a document edit: validated like a frame's
      // probe (a malformed one is dropped, not read as "cleared") and never
      // replayed.
      const args = unpack(op.args) as unknown[];
      const probe = parseCrossProbe(args[0]);
      if (probe !== undefined) store.setCrossProbe(probe);
      return;
    }
    const replayed = REPLAY_METHODS.has(op.method) || VISUAL_REPLAY_METHODS.has(op.method);
    const invoked = INVOKE_METHODS.has(op.method);
    if (!replayed && !invoked) return;
    const method = resolve(op.method);
    if (typeof method !== "function") return;
    const args = unpack(op.args) as unknown[];
    const before = store.doc();
    if (replayed) withPresetIds(op.ids, () => method(...args));
    else void method(...args);
    if (op.changed !== undefined && op.changed !== (store.doc() !== before)) requestFrame(true);
  };

  const handler = (message: GuestMessage) => {
    if (disposed || message.from !== options.panel) return;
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
        options.onShowTab?.(message.tab, message.replace);
        break;
    }
  };
  const mirrored = [
    store.doc,
    store.projectSession,
    store.projectPath,
    store.saveState,
    store.statusMessage,
    store.canUndo,
    store.canRedo,
    store.crossProbe,
    service.queue,
    service.confirmation,
    service.failure,
    service.waiting,
    options.theme,
  ];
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
