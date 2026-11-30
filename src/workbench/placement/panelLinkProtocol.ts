// Messages between the main window (the document authority) and a detached
// panel window (docs/decisions/0017-detached-board-mapping-window.md). Pure
// data and validators, shared by both sides and by the tests, with no store
// import at runtime.
//
// Guest -> main: `hello` asks for the first full frame, `op` replays one
// store call, `resync` asks for a full frame after a lost or inapplicable
// patch, `show` raises a main-window tab. Main -> guest: `frame` carries the
// document (full or identity patch) plus whichever mirrored fields changed,
// `reveal` selects markings in the guest (Issues -> "Show on canvas").

import type { SaveState, Tool } from "./store";

export type PanelTheme = "dark" | "light";

export interface OpMessage {
  kind: "op";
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
}

export type GuestMessage =
  | { kind: "hello" }
  | { kind: "resync" }
  | OpMessage
  | { kind: "show"; tab: number };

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
}

export type HostMessage =
  | FrameMessage
  | { kind: "reveal"; session: number; tabId: string; componentIds: string[] };

/** Store calls the authority replays with the guest's ids: document mutators
 * plus the view-state they read (selection, tool, crop draft, paste ghost). */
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
  "cancelComponentPlacement", "rotatePendingPlacement",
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
  "visualLoadingMessage",
]);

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
// carry the marker instead, so the replay clears the same field.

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

/** Validates a message claimed to come from the guest; null when malformed. */
export function parseGuestMessage(value: unknown): GuestMessage | null {
  if (!record(value)) return null;
  switch (value.kind) {
    case "hello":
    case "resync":
      return { kind: value.kind };
    case "show":
      return Number.isInteger(value.tab) && (value.tab as number) >= 0
        ? { kind: "show", tab: value.tab as number }
        : null;
    case "op": {
      if (
        typeof value.session !== "number" ||
        typeof value.method !== "string" ||
        !Array.isArray(value.args) ||
        !stringArray(value.ids)
      ) {
        return null;
      }
      const op: OpMessage = { kind: "op", session: value.session, method: value.method, args: value.args, ids: value.ids };
      if (typeof value.changed === "boolean") op.changed = value.changed;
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
  return frame;
}
