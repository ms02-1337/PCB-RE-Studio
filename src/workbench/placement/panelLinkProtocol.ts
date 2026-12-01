// Messages between the main window (the document authority) and a detached
// panel window (docs/decisions/0017-detached-board-mapping-window.md,
// docs/decisions/0018-detached-schematic-window-and-cross-probe.md). Pure
// data and validators, shared by both sides and by the tests, with no store
// import at runtime.
//
// Guest -> main: `hello` asks for the first full frame, `op` replays one
// store call, `resync` asks for a full frame after a lost or inapplicable
// patch, `show` raises a main-window tab. Main -> guest: `frame` carries the
// document (full or identity patch) plus whichever mirrored fields changed
// (save state, history, theme, the cross-probe, the electrical queue), and
// `reveal` selects markings in the guest (Issues -> "Show on canvas").
//
// Every guest message names its sender (`from`). Rust stamps the real one
// on the way (panel_windows.rs), because every guest talks to the main
// window over the same event and the authority routes by sender.
//
// The Schematic needs two things Board Mapping did not: `store.visual` and
// `store.electrical`, whose members get a second, equally total
// classification here. A detached Schematic never writes the document
// itself; its edits travel as the descriptor the authority's worker
// validates, and the authority's queue and prompts come back in frames.

import { isPanelId, type PanelId } from "../../bridge/panelLink";
import type { CrossProbe, SaveState, Tool } from "./store";
import type { Confirmation, Edit } from "../electrical/background/protocol";
import type { Change } from "../electrical/background/patch";

export type PanelTheme = "dark" | "light";

export interface OpMessage {
  kind: "op";
  from: PanelId;
  /** Project session the call was computed against; a stale op is dropped. */
  session: number;
  method: string;
  args: unknown[];
  /** Ids the optimistic run generated, replayed in order by the authority. */
  ids: string[];
  /** Whether the optimistic run changed the document. The authority compares
   * it with its own replay: a run that edited a record the authority no
   * longer has is a no-op there and would never be corrected by a patch. */
  changed?: boolean;
  /** The guest's own id of an electrical operation it enqueued. The
   * authority acknowledges it (`ElectricalMirror.ack`) and echoes it on that
   * operation while it is queued, so the guest knows when its optimistic
   * result has been committed, cancelled or refused. */
  opId?: number;
}

export type GuestMessage =
  | { kind: "hello"; from: PanelId }
  | { kind: "resync"; from: PanelId }
  | OpMessage
  /** `replace` asks the Visual Editor to open the footprint/symbol
   * replacement flow for those component ids (the Schematic's "Change
   * footprint / symbol…" from a detached window). */
  | { kind: "show"; from: PanelId; tab: number; replace?: string[] };

/** What a queued geometry edit changes on one board. */
export interface QueuedChanges {
  pcbId: string;
  changes: Change[];
}

/** One operation on the authority's electrical queue as a guest needs it:
 * never its flags or approvals, which stay on the authority. */
export interface MirroredOperation {
  id: number;
  pcbId: string;
  label: string;
  /** The guest's id of the operation, when the guest enqueued it. */
  opId?: number;
  /** The changes of a geometry edit, by board (several for a batch); absent
   * for a replacement or a net assignment, which the preview does not draw.
   * The authority's preview draws every queued edit, and a guest drawing
   * the same preview computes its own next edit against the same "before"
   * values, which is what the worker's pending-edit check compares. Only
   * `after` matters for that, so the JSON transport dropping `undefined`
   * keys is harmless here. */
  changes?: QueuedChanges[];
}

/** The authority's electrical state (docs/decisions/0018). The guest runs no
 * worker; this is what its panels read and what settles their optimistic
 * edits. */
export interface ElectricalMirror {
  enabled: boolean;
  /** Highest guest operation id received so far. Every guest operation up to
   * it has been enqueued or refused, so one that is not listed in `queue`
   * is gone for good. */
  ack: number;
  queue: MirroredOperation[];
  /** The prompt the worker is waiting for, whichever window asked. */
  confirmation: { id: number; pcbId: string; prompt: Confirmation } | null;
  failure: string;
  /** A save or close is waiting for the queue on the authority. */
  waiting: boolean;
}

export interface FrameMessage {
  kind: "frame";
  session: number;
  /** Counts frames from the authority; a gap means a frame was lost. */
  seq: number;
  /** Full document (null: no project) on attach, resync and project change. */
  doc?: unknown;
  /** Identity diff against the previously sent document. */
  patch?: unknown;
  path?: string | null;
  saveState?: SaveState;
  status?: string;
  canUndo?: boolean;
  canRedo?: boolean;
  /** Present on attach only: the view-state the panel starts with. */
  tool?: Tool;
  selectedIds?: string[];
  theme?: PanelTheme;
  /** Present when the cross-probe changed (null: cleared). */
  probe?: CrossProbe | null;
  /** Present on full frames and whenever the authority's queue, prompt or
   * flags changed — including the acknowledgement of a guest operation. */
  electrical?: ElectricalMirror;
}

export type HostMessage =
  | FrameMessage
  | { kind: "reveal"; session: number; tabId: string; componentIds: string[] };

/** Store calls the authority replays with the guest's ids: document mutators
 * plus the view-state they read (selection, tool, crop draft, paste ghost)
 * and the cross-probe, which is view-state the other view reads. */
export const REPLAY_METHODS: ReadonlySet<string> = new Set([
  "updateProjectMeta", "registerAsset", "addBoard", "renameBoard", "deleteBoard",
  "activateBoard", "updateBoard", "applyCrop", "rotateBoard", "rotateBoardBy",
  "flipBoard", "setBoardScale", "clearBoardCrop", "bringBoardToFront", "sendBoardToBack",
  "addComponent", "updateComponent", "updateComponentShapes", "duplicateComponent",
  "commitComponentPlacement", "deleteComponent", "deleteComponents", "alignSelected",
  "matchSelectedSizes", "bringToFront", "sendToBack", "addType", "updateType", "deleteType",
  "addMappingTab", "activateMappingTab", "renameMappingTab", "deleteMappingTab",
  "setSelectedId", "toggleSelected", "selectMany", "setBoardSelected", "setTool",
  "setCropDraft", "cancelCrop", "copyComponent", "armComponentPaste",
  "cancelComponentPlacement", "rotatePendingPlacement", "setCrossProbe",
]);

/** Flows the authority runs on its own (one save pipeline, one history, one
 * project lifecycle); the guest only requests them. */
export const INVOKE_METHODS: ReadonlySet<string> = new Set([
  "undo", "redo", "requestSave", "saveNow", "saveAsFlow", "saveProjectAs",
  "newProjectFlow", "openProjectFlow", "importProjectFlow", "closeProjectFlow",
  "deleteProjectFlow", "openRecentFlow", "exportCopyFlow",
]);

/** Replay methods through which the authority reads the guest's panel state
 * (selection, crop draft). The replica restates that state right before
 * them, so a history step taken in the main window in between cannot turn
 * the replay into a no-op on a different selection. */
export const STATE_READERS: ReadonlySet<string> = new Set([
  "alignSelected", "matchSelectedSizes", "applyCrop",
]);

/** Calls the guest runs on its own: view-state the authority never reads,
 * read-only helpers, the HTML report (it only reads the document) and the
 * image import of the board flow (the picker and the asset import belong to
 * the window that was clicked; the replica forwards the document mutations
 * that follow, see replicaStore.ts). */
export const LOCAL_METHODS: ReadonlySet<string> = new Set([
  "setView", "turnView", "resetViewOrientation", "setViewport", "setDrawTypeId",
  "setTypeManagerOpen", "setComponentListOpen", "setShowComponents", "toggleShowComponents",
  "setPanelError",
  "exportHtmlFlow", "importBoardImage", "addBoardFlow", "probeAssets", "duplicateRefdesSet",
  "answerConfirmation", "dispose",
]);

/** Calls a replica refuses: the project lifecycle only the authority may
 * run, and editors the guest does not show. Refused calls say where they
 * belong instead of changing a document nobody else sees. Anything not in
 * one of these lists is refused as well. */
export const REFUSED_METHODS: ReadonlySet<string> = new Set([
  "newProject", "openProject", "closeProject", "configureAutosave",
  "finishElectricalBeforeLeave", "addVisualImageFlow",
]);

/** The store's read-only members (signals and derived accessors). Listing
 * them makes the classification total, which a test enforces: a new store
 * member has to be classified before a detached window can reach it. */
export const STORE_ACCESSORS: ReadonlySet<string> = new Set([
  "activeBoard", "activeMappingTab", "boardSelected", "canPasteComponent", "canRedo", "canUndo",
  "componentCount", "componentListOpen", "cropDraft", "doc", "drawTypeId", "electrical",
  "mappingTabs", "panelError", "pendingConfirmation", "pendingPlacement", "projectPath",
  "projectSession", "refdesClashes", "saveState", "sceneBoards", "sceneComponents",
  "selectedComponent", "selectedId", "selectedIds", "showComponents", "statusAction",
  "statusMessage", "tool", "typeById", "typeManagerOpen", "view", "viewport", "visual",
  "visualLoadingMessage", "crossProbe",
]);

// ---- store.visual, the Schematic's document side ---------------------------------
// The members of `store.visual` are classified exactly once as well. Only
// what a detached Schematic calls travels: the PCB switch is a document
// mutator like any other, and a whole-board replacement is replayed only
// while the checker is off (with it on, an edit has to travel as the
// electrical descriptor, see replicaStore.ts). Everything else belongs to
// the Visual Editor, which stays in the main window. Note before adding a
// replayed mutator that mints `visualId()`s internally (`addPcb`,
// `addImage`): those ids are not recorded by ids.ts, so the replay would
// mint different ones.

export const VISUAL_REPLAY_METHODS: ReadonlySet<string> = new Set([
  "visual.activate", "visual.replacePcb",
]);
export const VISUAL_ACCESSORS: ReadonlySet<string> = new Set(["editor", "activePcb"]);
export const VISUAL_REFUSED_METHODS: ReadonlySet<string> = new Set([
  "mirrorAllImages", "replacePcbs", "replaceCopper", "initialize", "addPcb", "renamePcb",
  "deletePcb", "resizeLayers", "addImage", "updateImage", "updateImageTransform",
  "calibratePcb", "deleteImage", "reorder",
]);

// ---- store.electrical, the Schematic's validation side ---------------------------
// The authority owns the one worker and the one queue. A detached Schematic
// shows their state from frames and asks the authority to act; it never
// runs a check of its own.

/** Calls forwarded to the authority's service, run there on its queue. */
export const ELECTRICAL_FORWARDED_METHODS: ReadonlySet<string> = new Set([
  "electrical.enqueue", "electrical.answer", "electrical.cancel", "electrical.retry",
  "electrical.cancelWait",
]);
/** Calls the replica answers itself: `edit` builds the same descriptor the
 * authority's service builds and forwards it as an enqueue; `dispose` has
 * no worker to stop. */
export const ELECTRICAL_LOCAL_METHODS: ReadonlySet<string> = new Set(["edit", "dispose"]);
/** Read on the guest from the mirrored state (or, for `preview` and
 * `pendingIds`, from its own optimistic edits). */
export const ELECTRICAL_ACCESSORS: ReadonlySet<string> = new Set([
  "enabled", "queue", "confirmation", "failure", "diagnostics", "version", "waiting",
  "preview", "pendingIds",
]);
/** Save- and close-time barriers: only the authority saves or closes. */
export const ELECTRICAL_REFUSED_METHODS: ReadonlySet<string> = new Set(["flush", "release"]);

// One entry per member of the store's unions: the compiler then refuses a
// tool, save state or theme that a frame could not carry.
const TOOL_NAMES: Record<Tool, true> = {
  select: true, rect: true, ellipse: true, square: true, circle: true, polygon: true, pan: true, crop: true,
};
const SAVE_STATE_NAMES: Record<SaveState, true> = { idle: true, dirty: true, saving: true, saved: true, error: true };
const THEME_NAMES: Record<PanelTheme, true> = { dark: true, light: true };
const TOOLS: ReadonlySet<string> = new Set(Object.keys(TOOL_NAMES));
const SAVE_STATES: ReadonlySet<string> = new Set(Object.keys(SAVE_STATE_NAMES));
const THEMES: ReadonlySet<string> = new Set(Object.keys(THEME_NAMES));

// ---- undefined in arguments -------------------------------------------------
// Clearing an optional field is `updateComponent(id, { imageHash: undefined })`,
// and JSON (the IPC transport) drops undefined properties. Packed arguments
// carry the marker instead, so the replay clears the same field. An
// electrical descriptor relies on this too: a removed wire is a change
// whose `after` is undefined.

const UNDEFINED_MARK = "$undefined";

function isUndefinedMark(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === 1 &&
    (value as Record<string, unknown>)[UNDEFINED_MARK] === true
  );
}

/** Deep-copies JSON data for the wire, replacing undefined with a marker. */
export function pack(value: unknown): unknown {
  if (value === undefined) return { [UNDEFINED_MARK]: true };
  if (Array.isArray(value)) return value.map(pack);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value)) out[key] = pack(nested);
    return out;
  }
  return value;
}

/** Inverse of pack. */
export function unpack(value: unknown): unknown {
  if (isUndefinedMark(value)) return undefined;
  if (Array.isArray(value)) return value.map(unpack);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value)) out[key] = unpack(nested);
    return out;
  }
  return value;
}

// ---- validation ---------------------------------------------------------------

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function optional<T extends string>(value: unknown, allowed: ReadonlySet<string>): T | undefined {
  return typeof value === "string" && allowed.has(value) ? (value as T) : undefined;
}

/** An authority operation id (from 1) or a guest's acknowledgement count
 * (from 0), both whole and non-negative. */
function counter(value: unknown, min = 0): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min;
}

/** A cross-probe as the wire carries it: undefined when malformed, so a
 * malformed one is dropped rather than read as "cleared" (null). */
export function parseCrossProbe(value: unknown): CrossProbe | null | undefined {
  if (value === null) return null;
  if (
    !record(value) ||
    !counter(value.session) ||
    typeof value.pcbId !== "string" ||
    !stringArray(value.componentIds) ||
    (value.source !== "visual" && value.source !== "schematic")
  ) {
    return undefined;
  }
  return {
    session: value.session,
    pcbId: value.pcbId,
    componentIds: [...new Set(value.componentIds)],
    source: value.source,
    intent: value.intent === "locate" ? "locate" : "select",
  };
}

function parseConfirmation(value: unknown): ElectricalMirror["confirmation"] | undefined {
  if (value === null) return null;
  if (
    !record(value) ||
    !counter(value.id, 1) ||
    typeof value.pcbId !== "string" ||
    !record(value.prompt) ||
    typeof value.prompt.title !== "string" ||
    typeof value.prompt.description !== "string"
  ) {
    return undefined;
  }
  const choices = value.prompt.choices;
  return {
    id: value.id,
    pcbId: value.pcbId,
    prompt: {
      title: value.prompt.title,
      description: value.prompt.description,
      ...(Array.isArray(choices)
        ? {
            choices: choices.flatMap((choice) =>
              record(choice) && typeof choice.id === "string" && typeof choice.name === "string"
                ? [{ id: choice.id, name: choice.name }]
                : [],
            ),
          }
        : {}),
    },
  };
}

function parseElectricalMirror(value: unknown): ElectricalMirror | undefined {
  if (
    !record(value) ||
    typeof value.enabled !== "boolean" ||
    !counter(value.ack) ||
    !Array.isArray(value.queue) ||
    typeof value.failure !== "string" ||
    typeof value.waiting !== "boolean"
  ) {
    return undefined;
  }
  const queue: MirroredOperation[] = [];
  for (const entry of value.queue) {
    if (!record(entry) || !counter(entry.id, 1) || typeof entry.pcbId !== "string" || typeof entry.label !== "string") return undefined;
    const item: MirroredOperation = { id: entry.id, pcbId: entry.pcbId, label: entry.label };
    if (counter(entry.opId, 1)) item.opId = entry.opId;
    if (Array.isArray(entry.changes)) {
      // The preview only reads `after` values, so the raw change lists are
      // enough; a malformed board entry is left out, not guessed.
      item.changes = entry.changes.flatMap((board) =>
        record(board) && typeof board.pcbId === "string" && Array.isArray(board.changes)
          ? [{ pcbId: board.pcbId, changes: board.changes as Change[] }]
          : [],
      );
    }
    queue.push(item);
  }
  const confirmation = parseConfirmation(value.confirmation);
  if (confirmation === undefined) return undefined;
  return { enabled: value.enabled, ack: value.ack, queue, confirmation, failure: value.failure, waiting: value.waiting };
}

/** Validates a message claimed to come from the guest; null when malformed
 * or from no known panel window. */
export function parseGuestMessage(value: unknown): GuestMessage | null {
  if (!record(value) || !isPanelId(value.from)) return null;
  const from = value.from;
  switch (value.kind) {
    case "hello":
    case "resync":
      return { kind: value.kind, from };
    case "show": {
      if (!Number.isInteger(value.tab) || (value.tab as number) < 0) return null;
      const show: Extract<GuestMessage, { kind: "show" }> = { kind: "show", from, tab: value.tab as number };
      if (stringArray(value.replace)) show.replace = value.replace;
      return show;
    }
    case "op": {
      if (
        typeof value.session !== "number" ||
        typeof value.method !== "string" ||
        !Array.isArray(value.args) ||
        !stringArray(value.ids)
      ) {
        return null;
      }
      const op: OpMessage = { kind: "op", from, session: value.session, method: value.method, args: value.args, ids: value.ids };
      if (typeof value.changed === "boolean") op.changed = value.changed;
      if (counter(value.opId, 1)) op.opId = value.opId;
      return op;
    }
    default:
      return null;
  }
}

/** Validates a message claimed to come from the authority; null when
 * malformed. Unknown fields are ignored so newer senders stay compatible. */
export function parseHostMessage(value: unknown): HostMessage | null {
  if (!record(value)) return null;
  if (value.kind === "reveal") {
    return typeof value.session === "number" &&
      typeof value.tabId === "string" &&
      stringArray(value.componentIds)
      ? { kind: "reveal", session: value.session, tabId: value.tabId, componentIds: value.componentIds }
      : null;
  }
  if (value.kind !== "frame") return null;
  if (typeof value.session !== "number" || typeof value.seq !== "number") return null;
  const frame: FrameMessage = { kind: "frame", session: value.session, seq: value.seq };
  if ("doc" in value) frame.doc = value.doc;
  if ("patch" in value) frame.patch = value.patch;
  if (value.path === null || typeof value.path === "string") frame.path = value.path;
  const saveState = optional<SaveState>(value.saveState, SAVE_STATES);
  if (saveState !== undefined) frame.saveState = saveState;
  if (typeof value.status === "string") frame.status = value.status;
  if (typeof value.canUndo === "boolean") frame.canUndo = value.canUndo;
  if (typeof value.canRedo === "boolean") frame.canRedo = value.canRedo;
  const tool = optional<Tool>(value.tool, TOOLS);
  if (tool !== undefined) frame.tool = tool;
  if (stringArray(value.selectedIds)) frame.selectedIds = value.selectedIds;
  const theme = optional<PanelTheme>(value.theme, THEMES);
  if (theme !== undefined) frame.theme = theme;
  if ("probe" in value) {
    const probe = parseCrossProbe(value.probe);
    // A malformed probe is left out rather than read as "cleared".
    if (probe !== undefined) frame.probe = probe;
  }
  if ("electrical" in value) {
    const electrical = parseElectricalMirror(value.electrical);
    if (electrical !== undefined) frame.electrical = electrical;
  }
  return frame;
}

/** Structural check of an edit descriptor before the authority queues it;
 * the worker validates its meaning. */
export function isEdit(value: unknown): value is Edit {
  if (!record(value) || typeof value.kind !== "string") return false;
  if (value.kind === "batch")
    return (
      Array.isArray(value.edits) &&
      value.edits.every((entry) => record(entry) && typeof entry.pcbId === "string" && isEdit(entry.edit))
    );
  if (value.kind === "replace") return typeof value.componentId === "string" && record(value.definition);
  if (value.kind === "assign") return record(value.targets);
  return (
    value.kind === "geometry" &&
    stringArray(value.seeds) &&
    Array.isArray(value.changes) &&
    value.changes.every((change) => record(change) && Array.isArray(change.path))
  );
}
