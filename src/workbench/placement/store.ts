import { createVisualActions } from "../visual/actions";
import { createElectricalService, type WorkerPort } from "../electrical/background/service";
import { diff } from "../electrical/background/patch";
import { electricalPcb } from "../electrical/background/protocol";
import { jsonEqual } from "../jsonEqual";
import { cloneDocument, shareDocument, retainedBytes } from "../documentMemory";
import { initialVisualEditor } from "../visual/model";
// Placement store: document slice, UI slice, and the autosave scheduler
// (2s debounce, promise-chain queue so saves never overlap, trailing save,
// retry on failure except typed validation errors, which wait for user
// action). View/selection changes never touch the save pipeline; only doc
// mutations do. Lifecycle flows live here so every surface (Projects tab,
// placement header) shares them: new/open/close confirm
// before discarding unsaved work; delete and open-recent flush-save first
// so nothing is lost by surprise. Successful loads record recent projects.

import { createSignal, getOwner, onCleanup } from "solid-js";
import type { AssetInfo, Board, Component, ComponentType, Point, ProjectDoc, Shape } from "./projectDoc";
import { normalizeMappingTabs, UNASSIGNED_TYPE_ID } from "./projectDoc";
import { moveShape, alignOffset, alignReference, bbox, matchShapeSize, rotateShape, shapeKind, type AlignMode, type SizeMatchMode } from "./geometry";
import { nextRefdes, duplicateRefdes, refdesNumber } from "./refdes";
import { uid } from "./ids";
import { displaySize, effectiveBoardTransform } from "./boardTransform";
import { buildProjectHtml } from "./htmlExport";
import { collectAssetUsages, type AssetUsage } from "../issues";
import type { View } from "./view";
import { reorientScene } from "./sceneGeometry";
import { UPRIGHT, turn, type ViewTurn } from "./viewOrientation";
import type { LoadedProject, SaveResult } from "../../bridge/project";
import type { ComponentDefinition } from "../../bridge/kicad";
import { ProjectBridgeError } from "../../bridge/project";
import * as bridge from "../../bridge/project";
import { assetExists, assetImageInfo, type ImageInfo } from "../../bridge/imageTiles";
import { needsImageTiles } from "../visual/imageTiles";
import { pickHtmlExportPath, pickImageImport, pickImagesImport, pickProjectImportSource, pickProjectOpen, pickProjectSave } from "../../bridge/dialog";
import { addRecent, removeRecent } from "../projects/recent";

export const AUTOSAVE_DELAY_MS = 2000;
export const MIN_AUTOSAVE_DELAY_MS = 500;
export const MAX_AUTOSAVE_DELAY_MS = 60000;
export const AUTOSAVE_MAX_WAIT_MS = 60000;

export type Tool = "select" | "rect" | "ellipse" | "square" | "circle" | "polygon" | "pan" | "crop";
export type SaveState = "idle" | "dirty" | "saving" | "saved" | "error";

/** Clickable companion for a status message, rendered by the save badge
 * until the next status change replaces both. Used by export flows to
 * offer "Show in folder" for the file that was just written. */
export interface StatusAction {
  label: string;
  /** Tooltip (usually the full path). */
  title?: string;
  run: () => Promise<void>;
}

export interface PlacementBridge {
  newProject: (path: string, name: string) => Promise<LoadedProject>;
  openProject: (path: string) => Promise<LoadedProject>;
  importProjectCopy: (sourcePath: string, destPath: string) => Promise<LoadedProject>;
  save: (doc: ProjectDoc) => Promise<SaveResult>;
  saveAs: (doc: ProjectDoc, path: string) => Promise<SaveResult>;
  close: () => Promise<null>;
  exportHtml: (html: string, path: string) => Promise<unknown>;
  /** Reveals a file in the OS file manager; used by the export
   * notification's "Show in folder" action. */
  revealPath: (path: string) => Promise<null>;
  projectExportCopy: (doc: ProjectDoc, path: string) => Promise<SaveResult>;
  projectDelete: () => Promise<null>;
}

export interface PlacementAssets {
  importAsset: (path: string) => Promise<AssetInfo>;
  readAsset: (hash: string) => Promise<ArrayBuffer>;
  imageInfo?: (hash: string) => Promise<ImageInfo>;
  checkAsset?: (hash: string) => Promise<boolean>;
}

export interface NewBoard {
  name: string;
  asset: AssetInfo;
  width: number;
  height: number;
}

export interface NewComponent {
  boardId: string;
  typeId: string;
  shape: Shape;
  refdes: string;
}

function defaultBridge(): PlacementBridge {
  return {
    newProject: bridge.projectNew,
    openProject: bridge.projectOpen,
    importProjectCopy: bridge.projectImportCopy,
    save: bridge.projectSave,
    saveAs: bridge.projectSaveAs,
    close: bridge.projectClose,
    exportHtml: bridge.projectExportHtml,
    revealPath: bridge.projectRevealPath,
    projectExportCopy: bridge.projectExportCopy,
    projectDelete: bridge.projectDelete,
  };
}

const defaultAssets: PlacementAssets = {
  importAsset: bridge.assetImport,
  readAsset: bridge.assetRead,
  imageInfo: assetImageInfo,
  checkAsset: assetExists,
};

function fileBaseName(path: string): string {
  const segments = path.split(/[\\/]/);
  const file = segments[segments.length - 1] || "Untitled";
  return file.replace(/\.[^.]+$/, "") || "Untitled";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown error";
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Typed validation failures can never succeed on a retry timer - they need a
 * document change or an explicit save - so autosave must not loop on them. */
function isValidationError(error: unknown): boolean {
  return error instanceof ProjectBridgeError && error.code === "invalid_data";
}

/** A confirmation the UI shows through the app's own modal (ConfirmDialog)
 * and answers with the store's answerConfirmation. */
export interface ConfirmationRequest {
  /** Dialog title, e.g. "Delete project?". */
  title: string;
  /** Question shown in the dialog body. */
  message: string;
  /** Label of the accepting button, e.g. "Delete". */
  confirmLabel: string;
}

/** "Saved HH:MM:SS" clock text from a savedAt timestamp (or now). */
export function clockText(savedAt?: string): string {
  const date = savedAt ? new Date(savedAt) : new Date();
  const valid = !Number.isNaN(date.getTime());
  const used = valid ? date : new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(used.getHours())}:${pad(used.getMinutes())}:${pad(used.getSeconds())}`;
}

/** Mirror port of a replica store (docs/decisions/0017-detached-board-mapping-window.md):
 * the detached window's store receives the authority's document, save state
 * and history flags through these setters instead of producing them itself. */
export interface ReplicaPort {
  /** Adopts an authoritative document: a new project session resets the
   * view-state like a load does; the same session keeps it (resync). */
  adopt(doc: ProjectDoc | null, path: string | null, session: number): void;
  /** Replaces the document with an in-session update (patched or local). */
  setDocument(doc: ProjectDoc): void;
  setPath(path: string | null): void;
  setSaveState(state: SaveState): void;
  setStatusMessage(message: string): void;
  /** Mirrors the authority's history flags. A frame carries only what changed
   * there, so either flag may arrive alone; the other one stays as it is. */
  setHistory(flags: { canUndo?: boolean; canRedo?: boolean }): void;
  /** Mirrors the authority's cross-probe (see CrossProbe). */
  setCrossProbe(probe: CrossProbe | null): void;
}

/** A selection made in one electrical view for the other to show
 * (docs/decisions/0018-detached-schematic-window-and-cross-probe.md), in the
 * KiCad manner: clicking a symbol in the Schematic highlights the component
 * in the Visual Editor and the other way round. Session view-state, never
 * document data: it lives in the store so it reaches the other view whether
 * that is a tab of this window or a detached one. The view that issued it
 * never acts on it, and a view acting on it never issues a new one, so the
 * two cannot echo each other. */
export interface CrossProbe {
  /** Project session the probe was made in; a probe of another session is ignored. */
  session: number;
  pcbId: string;
  /** Distinct ids of the placed components the selection stands for; empty
   * when the other view's selection holds no component. */
  componentIds: string[];
  /** The view whose user selected; the other view highlights. */
  source: "visual" | "schematic";
  /** `select`: a plain selection, which only brings an off-screen target into
   * view; `locate`: an explicit jump ("Locate on PCB", "Show in schematic")
   * that frames its target. */
  intent: "select" | "locate";
}

export interface PlacementStoreOptions {
  /** Replica mode for a detached panel window: no autosave, no history, no
   * project lifecycle and no electrical worker - the main window owns all of
   * those and this store mirrors them through the `replica` port. */
  replica?: boolean;
}

export function createPlacementStore(
  deps: Partial<PlacementBridge> = {},
  assets: PlacementAssets = defaultAssets,
  worker?: () => WorkerPort,
  options: PlacementStoreOptions = {},
) {
  const replica = Boolean(options.replica);
  const api: PlacementBridge = { ...defaultBridge(), ...deps };
  if (replica) {
    // Only the authority may touch the project file; a stray call surfaces
    // as an honest panel error instead of a second writer.
    const refused = async (): Promise<never> => {
      throw new Error("This action runs in the main window.");
    };
    for (const key of [
      "newProject", "openProject", "importProjectCopy", "save", "saveAs", "close",
      "projectExportCopy", "projectDelete",
    ] as const) {
      Object.assign(api, { [key]: refused });
    }
  }
  const [doc, setDoc] = createSignal<ProjectDoc | null>(null);
  const [projectPath, setProjectPath] = createSignal<string | null>(null);
  const [projectSession, setProjectSession] = createSignal(0);
  const [saveState, setSaveState] = createSignal<SaveState>("idle");
  const [statusMessage, setStatusMessageSignal] = createSignal("Ready");
  const [statusAction, setStatusAction] = createSignal<StatusAction | null>(null);
  /** Sets the status text; an optional action renders as a clickable button
   * in the save badge. Every call without an action clears any previous
   * one, so a click can never outlive its message. */
  function setStatusMessage(message: string, action?: StatusAction) {
    setStatusMessageSignal(message);
    setStatusAction(action ?? null);
  }
  const [panelError, setPanelError] = createSignal("");
  const [tool, setTool] = createSignal<Tool>("select");
  // Ordered multi-selection (click order); index 0 is the PRIMARY selection -
  // the alignment reference the Properties panel and resize handles bind to.
  const [selectedIds, setSelectedIds] = createSignal<string[]>([]);
  const selectedId = () => selectedIds()[0] ?? null;
  const [boardSelected, setBoardSelected] = createSignal(false);
  const [view, setView] = createSignal<View>({ scale: 1, offsetX: 0, offsetY: 0, orientation: UPRIGHT });
  const [typeManagerOpen, setTypeManagerOpen] = createSignal(false);
  const [componentListOpen, setComponentListOpen] = createSignal(false);
  const [drawTypeId, setDrawTypeId] = createSignal<string>(UNASSIGNED_TYPE_ID);
  const [viewport, setViewport] = createSignal({ width: 0, height: 0 });
  const [showComponents, setShowComponentsRaw] = createSignal(true);
  const setShowComponents = (value: boolean) => {
    if (!value && selectedId()) setSelectedIds([]);
    setShowComponentsRaw(value);
  };
  const toggleShowComponents = () => setShowComponents(!showComponents());
  const [canUndo, setCanUndo] = createSignal(false);
  const [canRedo, setCanRedo] = createSignal(false);
  const undoStack: ProjectDoc[] = [];
  const redoStack: ProjectDoc[] = [];
  const HISTORY_LIMIT = 60;
  const refreshHistory = () => { setCanUndo(undoStack.length > 0); setCanRedo(redoStack.length > 0); };
  const clearHistory = () => { undoStack.length = 0; redoStack.length = 0; refreshHistory(); };
  /** Replica mode mirrors the authority's history flags (the local stacks
   * stay empty); each flag is written only when the frame carries it. */
  const setHistory = (flags: { canUndo?: boolean; canRedo?: boolean }) => {
    if (flags.canUndo !== undefined) setCanUndo(flags.canUndo);
    if (flags.canRedo !== undefined) setCanRedo(flags.canRedo);
  };
  /** The latest cross-probe (see CrossProbe): null until either view selects. */
  const [crossProbe, setCrossProbe] = createSignal<CrossProbe | null>(null);
  const assetReferences = (value: ProjectDoc) => [...new Set([
    ...value.boards.map((board) => board.assetHash),
    ...(value.visualEditor?.pcbs.flatMap((pcb) => pcb.images.map((image) => image.assetHash)) ?? []),
    ...value.components.flatMap((component) => [component.datasheetHash, component.imageHash, ...(component.imageHashes ?? [])].filter((hash): hash is string => Boolean(hash))),
  ])].sort().join(",");
  /** Pending crop rectangle in ORIGINAL image px; UI state, never doc data
   * until applyCrop() commits it. */
  const [cropDraft, setCropDraft] = createSignal<{ x: number; y: number; w: number; h: number } | null>(null);

  let dirty = false;
  let saving = false;
  let pendingSave = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let autosaveDeadline: number | undefined;
  let mutationCount = 0;
  const autosaveSettings = { enabled: !replica, delayMs: AUTOSAVE_DELAY_MS };
  // Tail of the save queue: every save (autosave, Ctrl+S, save-as) runs after
  // the previous one settles, so two saves never overlap and the saving state
  // stays accurate. Jobs handle their own errors; the chain never rejects.
  let saveChain: Promise<void> = Promise.resolve();

  function serializeSave(job: () => Promise<void>): Promise<void> {
    const run = saveChain.then(job);
    saveChain = run.catch(() => undefined);
    return run;
  }

  const clearTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
  if (getOwner()) onCleanup(clearTimer);

  const scheduleAutosave = () => {
    clearTimer();
    autosaveDeadline ??= Date.now() + AUTOSAVE_MAX_WAIT_MS;
    timer = setTimeout(() => {
      autosaveDeadline = undefined;
      void performAutosave();
    }, Math.max(0, Math.min(autosaveSettings.delayMs, autosaveDeadline - Date.now())));
  };

  /** Runtime autosave configuration: clamp the delay, then reschedule (or
   * drop) the pending timer so a dirty document still saves on schedule.
   * A replica never saves, so it stays disabled there. */
  function configureAutosave(config: { enabled?: boolean; delayMs?: number }): void {
    if (config.enabled !== undefined && !replica) autosaveSettings.enabled = config.enabled;
    if (config.delayMs !== undefined) {
      autosaveSettings.delayMs = clamp(config.delayMs, MIN_AUTOSAVE_DELAY_MS, MAX_AUTOSAVE_DELAY_MS);
    }
    if (!autosaveSettings.enabled) { clearTimer(); autosaveDeadline = undefined; }
    else if (dirty) scheduleAutosave();
  }

  const markDirty = () => {
    dirty = true;
    mutationCount += 1;
    if (saving) pendingSave = true;
    // A replica mirrors save state and status from the authority's frames.
    if (replica) return;
    setSaveState("dirty");
    setStatusMessage("Unsaved changes");
    if (autosaveSettings.enabled) scheduleAutosave();
  };

  async function performAutosave(): Promise<void> {
    if (!doc() || !dirty || saving) {
      if (saving) pendingSave = true;
      return;
    }
    await runSave(() => api.save(doc()!), false);
  }

  async function runSave(job: () => Promise<SaveResult>, rememberPath: boolean): Promise<void> {
    if (replica) return;
    await serializeSave(async () => {
      if (!doc()) return;
      saving = true;
      autosaveDeadline = undefined;
      pendingSave = false;
      // The snapshot below includes every mutation made so far; anything that
      // lands during the await stays dirty and schedules the trailing save.
      const snapshotCount = mutationCount;
      let retryable = true;
      setSaveState("saving");
      setStatusMessage("Saving…");
      try {
        const result = await job();
        dirty = mutationCount > snapshotCount;
        if (rememberPath) setProjectPath(result.path);
        setSaveState(dirty ? "dirty" : "saved");
        setStatusMessage(dirty ? "Unsaved changes" : `Saved ${clockText(result.savedAt)}`);
      } catch (error) {
        dirty = true;
        retryable = !isValidationError(error);
        setSaveState("error");
        // Typed backend errors carry the concrete reason (e.g. which
        // validation rule failed, which blob is missing) - surface it so the
        // status bar explains the refusal instead of naming a category.
        const detail =
          error instanceof ProjectBridgeError && error.detail
            ? ` (${error.detail.slice(0, 200)})`
            : "";
        setStatusMessage(`Save failed: ${errorMessage(error)}${detail}`);
      } finally {
        saving = false;
        if (retryable && (dirty || pendingSave) && autosaveSettings.enabled) scheduleAutosave();
      }
    });
  }

  /** Immediate flush (Ctrl+S). A save already in flight is awaited via the
   * queue, so requests run sequentially instead of overlapping. */
  async function saveNow(): Promise<void> {
    if (!doc()) return;
    const session = projectSession();
    if (electrical.queue().length && !await electrical.flush()) return;
    if (session !== projectSession()) return;
    await runSave(() => api.save(doc()!), false);
  }

  /** Manual save with the UI-side refdes guards, mirroring the backend
   * validator: no blank component IDs, no duplicates. */
  async function requestSave(): Promise<void> {
    if (replica || !doc()) return;
    const blank = doc()!.components.filter((component) => !component.refdes.trim()).length;
    if (blank > 0) {
      setSaveState("error");
      setStatusMessage(`Save blocked: ${blank} marking${blank === 1 ? " has" : "s have"} no component ID - see Issues`);
      return;
    }
    if (duplicateRefdesSet().size > 0) {
      setSaveState("error");
      setStatusMessage("Save blocked: fix duplicate refdes values first - see Issues");
      return;
    }
    await saveNow();
  }

  /** Read-only dangling-asset probe for the Issues browser: checks every
   * referenced hash through the same staging-then-container lookup the
   * backend save performs, so a failure here predicts exactly which asset
   * the next save would refuse. A browser preview has no backend - universal
   * preview failures mean "unknown", never "dangling". */
  async function probeAssets(): Promise<AssetUsage[]> {
    const current = doc();
    const readAsset = async (hash: string) => {
      if (assets.checkAsset) {
        if (!await assets.checkAsset(hash)) throw new ProjectBridgeError("missing_blob", "A referenced project asset is missing.");
      } else await assets.readAsset(hash);
    };
    if (!current || !projectPath() || !readAsset) return [];
    const usages = collectAssetUsages(current);
    const probes = await Promise.allSettled(usages.map((usage) => readAsset(usage.hash)));
    const allPreview =
      probes.length > 0 &&
      probes.every(
        (probe) =>
          probe.status === "rejected" &&
          probe.reason instanceof ProjectBridgeError &&
          probe.reason.code === "preview_unavailable",
      );
    if (allPreview) return [];
    return usages.filter((_, index) => probes[index].status === "rejected");
  }

  /** Runs a dialog-backed flow, surfacing failures through `panelError`. */
  async function guarded<T>(action: () => Promise<T>): Promise<T | undefined> {
    setPanelError("");
    try {
      return await action();
    } catch (error) {
      setPanelError(error instanceof Error ? error.message : "The operation could not be completed.");
      return undefined;
    }
  }

  /** Shared gate for flows that would discard the current project (new/open/
   * close). With no unsaved work it passes silently; otherwise it requires an
   * explicit confirmation, stating that the last save failed when it did. A
   * declined confirm leaves the current project fully usable. */
  function confirmDiscardChanges(): boolean {
    const failed = saveState() === "error";
    const savingNow = saveState() === "saving";
    if (!dirty && !failed && !savingNow) return true;
    const detail = failed
      ? " The last save failed, so the newest changes exist only in memory."
      : savingNow
        ? " A save is still running."
        : "";
    return window.confirm(`This project has unsaved changes.${detail} Discard them and continue?`);
  }

  /** The confirmation currently awaiting an answer through the app's
   * modal; null when no flow is asking. */
  const [pendingConfirmation, setPendingConfirmation] =
    createSignal<ConfirmationRequest | null>(null);
  let answerPending: ((accepted: boolean) => void) | null = null;

  /** Asks through the in-app confirmation modal (ConfirmDialog), so the
   * prompt keeps the app's theme, keyboard focus and focus restoration
   * instead of depending on the webview's native dialog. Resolves once the
   * UI answers; a second prompt while one is pending declines the first. */
  function confirmInApp(request: ConfirmationRequest): Promise<boolean> {
    answerPending?.(false);
    return new Promise<boolean>((resolve) => {
      answerPending = resolve;
      setPendingConfirmation(request);
    });
  }

  /** Delivers the UI's answer to the waiting flow and clears the modal. */
  function answerConfirmation(accepted: boolean): void {
    const answer = answerPending;
    answerPending = null;
    setPendingConfirmation(null);
    answer?.(accepted);
  }

  const newProjectFlow = () =>
    guarded(async () => {
      if (!confirmDiscardChanges()) return;
      const path = await pickProjectSave("Untitled.pcbrew");
      if (!path) return;
      await newProject(path, fileBaseName(path));
    });

  const openProjectFlow = () =>
    guarded(async () => {
      if (!confirmDiscardChanges()) return;
      const path = await pickProjectOpen();
      if (!path) return;
      await openProject(path);
    });

  /** Imports a project as a separate file. The active project is saved first
   * if needed; both paths are chosen before the native copy changes project
   * state, and cancellation leaves the current project active. */
  const importProjectFlow = () =>
    guarded(async () => {
      if (electrical.queue().length && !await electrical.flush()) return;
      await saveChain;
      if (dirty) {
        if (!window.confirm("This project has unsaved changes. Save them before importing another project?")) {
          return;
        }
        await saveNow();
        if (dirty) {
          setPanelError("Unsaved changes could not be saved, so the project was not imported.");
          return;
        }
      }
      const source = await pickProjectImportSource();
      if (!source) return;
      const destination = await pickProjectSave(`${fileBaseName(source)}-copy.pcbrew`);
      if (!destination) return;
      if (!await finishElectricalBeforeLeave()) return;
      try {
      await serializeSave(async () => {
        const previousMessage = statusMessage();
        setStatusMessage("Importing project and verifying original images…");
        try {
          const loaded = await api.importProjectCopy(source, destination);
          resetFor(loaded);
          setSaveState("idle");
          setStatusMessage("Ready");
          addRecent(loaded.path, loaded.doc.name);
        } catch (error) {
          setStatusMessage(dirty ? "Unsaved changes" : previousMessage);
          throw error;
        }
      });
      } finally { electrical.release(); }
    });

  const saveAsFlow = () =>
    guarded(async () => {
      const current = doc();
      if (!current) return;
      const path = await pickProjectSave(`${current.name}.pcbrew`);
      if (!path) return;
      await saveProjectAs(path);
    });

  const closeProjectFlow = () => guarded(closeProject);

  /** Picks and imports a board image - the picker, the asset import and the
   * size read - without changing the document yet. Null when nothing was
   * picked or the project changed meanwhile; a failure is reported like any
   * flow's. A detached panel window runs this part itself (the dialog belongs
   * to its window) and forwards the two document mutations instead, see
   * placement/replicaStore.ts. */
  const importBoardImage = () =>
    guarded(async (): Promise<NewBoard | null> => {
      const session = projectSession();
      const tabId = activeMappingTab()?.id;
      const valid = () => projectSession() === session && activeMappingTab()?.id === tabId && Boolean(doc());
      if (!valid()) return null;
      const path = await pickImageImport();
      if (!path || !valid()) return null;
      const asset = await assets.importAsset(path);
      if (!valid()) return null;
      const buffer = await assets.readAsset(asset.hash);
      if (!valid()) return null;
      if (typeof createImageBitmap !== "function") {
        throw new Error("Board images are available in the desktop app.");
      }
      const bitmap = await createImageBitmap(new Blob([buffer]));
      const width = bitmap.width;
      const height = bitmap.height;
      bitmap.close();
      if (!valid()) return null;
      if (!width || !height) throw new Error("The image has no usable dimensions.");
      return { name: fileBaseName(path), asset, width, height };
    });

  const addBoardFlow = () =>
    guarded(async () => {
      const board = await importBoardImage();
      if (!board) return;
      registerAsset(board.asset);
      addBoard(board);
    });

  /** Exports a standalone HTML report. Never touches saveState/dirty - the
   * document did not change, so the transient status message is enough.
   * Success attaches a "Show in folder" action that reveals the written
   * file in the OS file manager; the action lives exactly as long as this
   * status message does. */
  const exportHtmlFlow = () =>
    guarded(async () => {
      if (electrical.queue().length && !await electrical.flush()) return;
      if (!doc()) return;
      const path = await pickHtmlExportPath(`${doc()!.name}.html`);
      if (!path) return;
      // The dialog await can span an autosave that swaps the document
      // object; build from what is current NOW, not a pre-dialog snapshot.
      const current = doc();
      if (!current) return;
      const html = buildProjectHtml(current);
      await api.exportHtml(html, path);
      setStatusMessage(`HTML exported to ${path}`, {
        label: "Show in folder",
        title: path,
        run: async () => {
          try {
            await api.revealPath(path);
          } catch (error) {
            setStatusMessage(
              `Could not open the file location: ${errorMessage(error)}`,
            );
          }
        },
      });
    });

  /** Saves a standalone copy of the current document under a chosen path.
   * The open project is untouched: saveState, dirty, and projectPath stay
   * as they were (the document did not change). */
  const exportCopyFlow = () =>
    guarded(async () => {
      if (electrical.queue().length && !await electrical.flush()) return;
      if (!doc()) return;
      const path = await pickProjectSave(`${doc()!.name}-copy.pcbre`);
      if (!path) return;
      // Same staleness guard as exportHtmlFlow: copy the post-dialog doc.
      const current = doc();
      if (!current) return;
      await api.projectExportCopy(current, path);
      setStatusMessage(`Project copy exported to ${path}`);
    });

  /** Permanently deletes the open project file. Unsaved work is flushed
   * first (nothing is lost by surprise); a declined confirmation, a failed
   * flush, or a failed delete keeps the project open. */
  const deleteProjectFlow = () =>
    guarded(async () => {
      if (electrical.queue().length && !await electrical.flush()) return;
      const target = projectPath();
      if (!doc() || !target) return;
      // Mirror closeProject: let any in-flight save settle before deciding.
      await saveChain;
      const wasDirty = dirty;
      if (wasDirty) {
        await saveNow();
        if (dirty) {
          setPanelError("Unsaved changes could not be saved, so the project was not deleted.");
          return;
        }
      }
      const accepted = await confirmInApp({
        title: "Delete project?",
        message:
          `Permanently delete ${target} from disk?` +
          (wasDirty ? " Unsaved changes were saved first." : "") +
          " This cannot be undone.",
        confirmLabel: "Delete",
      });
      if (!accepted) return;
      await serializeSave(async () => {
        if (projectPath() !== target) return;
        await api.projectDelete();
        // Forget the file before the Projects recent list remounts.
        removeRecent(target);
        clearProjectState();
      });
    });

  /** Opens a recent project by path. Unsaved work is flushed first -
   * nothing is discarded - and a failed flush or a failed open keeps the
   * current project open (openProject only resets on success). */
  const openRecentFlow = (path: string) =>
    guarded(async () => {
      if (electrical.queue().length && !await electrical.flush()) return;
      await saveChain;
      if (dirty) {
        if (!window.confirm(`This project has unsaved changes. Save them and open ${path}?`)) {
          return;
        }
        await saveNow();
        if (dirty) {
          setPanelError(`Unsaved changes could not be saved, so ${path} was not opened.`);
          return;
        }
      }
      await openProject(path);
    });

  /** Component selection clears the board-picture selection; an explicit null
   * (empty-canvas click handled by the canvas) can reselect the board.
   * Selecting one element collapses any multi-selection. */
  function selectComponent(id: string | null): void {
    setSelectedIds(id ? [id] : []);
    if (id !== null) setBoardSelected(false);
  }

  /** Shift+click toggle: appends to the selection (click order preserved, so
   * the reference stays first) or removes. The board-picture selection yields. */
  function toggleSelected(id: string): void {
    setSelectedIds((current) => (current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]));
    setBoardSelected(false);
  }

  /** Rubber-band commit: catches `ids` (document order) and appends the ones
   * not already selected; whoever was selected first stays the reference. */
  function selectMany(ids: string[]): void {
    if (ids.length === 0) return;
    setSelectedIds((current) => [...current, ...ids.filter((id) => !current.includes(id))]);
    setBoardSelected(false);
  }

  function mutate(change: (draft: ProjectDoc) => void): void {
    const current = doc();
    if (!current) return;
    const next = cloneDocument(current);
    change(next);
    commitMutation(current,next);
  }

  // Only complete PCB snapshot replacements use this draft. Their callbacks
  // replace PCB fields and synchronize marking metadata; geometry stays owned
  // by the submitted snapshot, while unrelated project branches stay shared.
  function mutateVisualSnapshots(change: (draft: ProjectDoc) => void): void {
    const current = doc();
    if (!current) return;
    const next: ProjectDoc = {
      ...current,
      components: current.components.map((c) => ({ ...c })),
      ...(current.visualEditor
        ? {
            visualEditor: {
              ...current.visualEditor,
              pcbs: current.visualEditor.pcbs.map((p) => ({ ...p })),
            },
          }
        : {}),
    };
    change(next);
    next.components = next.components.map((c, i) =>
      jsonEqual(c, current.components[i]) ? current.components[i] : c,
    );
    if (next.visualEditor)
      next.visualEditor.pcbs = next.visualEditor.pcbs.map((p, i) =>
        jsonEqual(p, current.visualEditor?.pcbs[i])
          ? current.visualEditor!.pcbs[i]
          : p,
      );
    commitMutation(current, next);
  }

  function commitMutation(current: ProjectDoc, next: ProjectDoc): void {
    const markingIds = new Set(next.components.map((c) => c.id));
    if (next.visualEditor) {
      const pcbs = next.visualEditor.pcbs.map((p) => {
        if (
          !p.components?.some((c) => c.markingId && !markingIds.has(c.markingId))
        )
          return p;
        return {
          ...p,
          components: p.components.map((c) => {
            if (!c.markingId || markingIds.has(c.markingId)) return c;
            const clean = { ...c };
            delete clean.markingId;
            return clean;
          }),
        };
      });
      next.visualEditor = { ...next.visualEditor, pcbs };
    }
    next = shareDocument(current, next);
    if (next === current) return;
    // A replica keeps no history: the authority owns undo/redo and the
    // replica mirrors canUndo/canRedo from its frames.
    if (replica) {
      setDoc(next);
      markDirty();
      return;
    }
    // Asset GC runs on save. History never resurrects blobs that may have
    // been collected: crossing an asset-reference boundary clears history.
    if (assetReferences(next) !== assetReferences(current)) clearHistory();
    else {
      undoStack.push(current);
      if (undoStack.length > HISTORY_LIMIT) undoStack.shift();
      while (undoStack.length > 1 && retainedBytes([next, ...undoStack]) > 64 * 1024 * 1024) undoStack.shift();
      redoStack.length = 0;
      refreshHistory();
    }
    setDoc(next);
    markDirty();
  }
  function restoreHistory(from: ProjectDoc[], to: ProjectDoc[]): void {
    const current = doc(), previous = from.pop();
    if (!current || !previous) return;
    to.push(current);
    setDoc(previous);
    setSelectedIds([]); setBoardSelected(false); setCropDraft(null);
    refreshHistory(); markDirty();
  }
  const undo = () => electrical.queue().length ? electrical.cancel() : restoreHistory(undoStack, redoStack);
  const redo = () => { if (!electrical.queue().length) restoreHistory(redoStack, undoStack); };

  /** Project metadata edits. Names are trimmed and cannot be emptied; the
   * description is capped client-side (Rust stays the authority). A
   * rejected edit sets a status message and mutates nothing. */
  const MAX_DESCRIPTION_LENGTH = 4000;
  function updateProjectMeta(patch: { name?: string; description?: string }): void {
    const current = doc();
    if (!current) return;
    const name = patch.name !== undefined ? patch.name.trim() : undefined;
    if (name !== undefined && !name) {
      setStatusMessage("Project name cannot be empty");
      return;
    }
    const description = patch.description !== undefined ? patch.description.trim() : undefined;
    if (description !== undefined && description.length > MAX_DESCRIPTION_LENGTH) {
      setStatusMessage(`Description must be ${MAX_DESCRIPTION_LENGTH} characters or fewer`);
      return;
    }
    mutate((draft) => {
      if (name !== undefined) draft.name = name;
      if (description !== undefined) draft.description = description;
    });
  }

  const findComponent = (id: string | null) =>
    doc()?.components.find((component) => component.id === id);

  async function newProject(path: string, name: string): Promise<void> {
    if (!await finishElectricalBeforeLeave()) return;
    try {
    await serializeSave(async () => {
      const loaded = await api.newProject(path, name);
      resetFor(loaded);
      setStatusMessage(`Saved ${clockText()}`);
      setSaveState("saved");
      addRecent(loaded.path, loaded.doc.name);
    });
    } finally { electrical.release(); }
  }

  async function openProject(path: string): Promise<void> {
    if (!await finishElectricalBeforeLeave()) return;
    try {
    await serializeSave(async () => {
      const loaded = await api.openProject(path);
      resetFor(loaded);
      setSaveState("idle");
      setStatusMessage("Ready");
      addRecent(loaded.path, loaded.doc.name);
    });
    } finally { electrical.release(); }
  }

  function resetFor(loaded: LoadedProject): void {
    autosaveDeadline = undefined;
    answerConfirmation(false); // a prompt about the previous project is moot
    clearHistory();
    componentClipboard = null; // a copied marking never crosses projects
    setPendingPlacement(null);
    setProjectSession((session) => session + 1);
    clearTimer();
    dirty = false;
    pendingSave = false;
    const visualEditor = loaded.doc.visualEditor ?? initialVisualEditor();
    // Native hydration can return identical snapshots as separate JS objects.
    // Intern them once on open so both workers reuse geometry across placements.
    const definitions = new Map<string,ComponentDefinition>();
    const pcbs = visualEditor.pcbs.map(pcb => {
      if (!pcb.components?.length) return pcb;
      return { ...pcb, components: pcb.components.map(component => {
        const key = JSON.stringify(component.definition);
        const shared = definitions.get(key);
        if (!shared) { definitions.set(key,component.definition); return component; }
        return shared === component.definition ? component : { ...component, definition: shared };
      }) };
    });
    setDoc(normalizeMappingTabs({ ...loaded.doc, visualEditor: { ...visualEditor, pcbs } }));
    setProjectPath(loaded.path);
    setSelectedIds([]);
    setBoardSelected(false);
    setTool("select");
    setCropDraft(null);
  }

  /** Saves to a new path, switches the active target, and adopts the file's
   * base name as the project name (drives the window title). Queued behind any
   * in-flight save so saves never overlap. A successful save-as records the
   * new target as the most recent project. */
  async function saveProjectAs(path: string): Promise<void> {
    if (replica || !doc()) return;
    if (electrical.queue().length && !await electrical.flush()) return;
    let current: ProjectDoc | null = null;
    let snapshot: ProjectDoc | null = null;
    await runSave(() => {
      // Capture inside the queue, alongside runSave's revision count.
      current = doc()!;
      snapshot = { ...current, name: fileBaseName(path) };
      return api.saveAs(snapshot, path);
    }, true);
    // Adopt the renamed doc only if nothing mutated while the save ran.
    if (saveState() !== "error" && doc() === current && snapshot) setDoc(snapshot);
    const savedPath = projectPath();
    if (saveState() !== "error" && savedPath === path) addRecent(savedPath, fileBaseName(path));
  }

  /** Full reset after the Rust side closed/cleared the project: document,
   * path, selection, tool, pending crop, and the save pipeline go idle. */
  function clearProjectState(): void {
    autosaveDeadline = undefined;
    answerConfirmation(false); // a prompt about the closed project is moot
    clearHistory();
    componentClipboard = null;
    setPendingPlacement(null);
    setProjectSession((session) => session + 1);
    clearTimer();
    dirty = false;
    pendingSave = false;
    setDoc(null);
    setProjectPath(null);
    setSelectedIds([]);
    setBoardSelected(false);
    setTool("select");
    setCropDraft(null);
    setSaveState("idle");
    setStatusMessage("Ready");
  }

  async function closeProject(): Promise<void> {
    if (!await finishElectricalBeforeLeave()) return;
    try {
    // Let any in-flight (or queued) save settle before deciding; a pending
    // autosave timer is cancelled below and would no-op without a doc anyway.
    await serializeSave(async () => {
      if (doc() && !confirmDiscardChanges()) return;
      await api.close();
      clearProjectState();
    });
    } finally { electrical.release(); }
  }

  async function finishElectricalBeforeLeave(forceSave = false): Promise<boolean> {
    const hadPending = forceSave || electrical.queue().length > 0;
    if (!await electrical.flush(true)) { electrical.release(); return false; }
    if (hadPending) {
      await saveChain;
      if (dirty) await saveNow();
      if (dirty || saveState() === "error") { electrical.release(); return false; }
    }
    return true;
  }

  function registerAsset(asset: AssetInfo): void {
    mutate((draft) => {
      draft.assets[asset.hash] = asset;
    });
  }

  function addBoard(board: NewBoard): void {
    mutate((draft) => {
      draft.assets[board.asset.hash] = board.asset;
      const id = uid("board");
      const tab = draft.mappingTabs?.find((entry) => entry.id === draft.activeMappingTabId);
      const neighbors = draft.boards.filter((entry) => tab?.boardIds.includes(entry.id));
      const sceneX = neighbors.length ? Math.max(...neighbors.map((entry) => (entry.sceneX ?? 0) + displaySize(entry).width)) + 40 : 0;
      draft.boards.push({
        id,
        name: board.name,
        assetHash: board.asset.hash,
        width: board.width,
        height: board.height,
        sceneX,
        sceneY: 0,
      });
      tab?.boardIds.push(id);
      draft.activeBoardId = id;
    });
    setSelectedIds([]);
    setBoardSelected(false);
  }

  function renameBoard(id: string, name: string): void {
    const trimmed = name.trim();
    if (!trimmed) return;
    mutate((draft) => {
      const board = draft.boards.find((entry) => entry.id === id);
      if (board) board.name = trimmed;
    });
  }

  /** Board field edits; a locked board only accepts lock toggles (mirrors
   * component semantics). */
  function updateBoard(id: string, patch: Partial<Board>): void {
    if ((patch.sceneX !== undefined && !Number.isFinite(patch.sceneX)) ||
        (patch.sceneY !== undefined && !Number.isFinite(patch.sceneY))) return;
    const current = doc()?.boards.find((entry) => entry.id === id);
    if (!current) return;
    if (current.locked) {
      const keys = Object.keys(patch);
      if (!(keys.length === 1 && keys[0] === "locked")) return;
    }
    mutate((draft) => {
      const board = draft.boards.find((entry) => entry.id === id);
      if (board) Object.assign(board, patch);
    });
  }

  /** Commits the pending crop rect to the active board: clamps to the image
   * bounds and rejects empty rectangles (the draft stays for another try).
   * A locked picture rejects the crop outright - the draft survives until
   * unlocked or cancelled. */
  function applyCrop(): void {
    const active = activeBoard();
    const draft = cropDraft();
    if (!active || !draft) return;
    if (active.locked) return;
    const x = clamp(Math.round(draft.x), 0, active.width);
    const y = clamp(Math.round(draft.y), 0, active.height);
    const w = clamp(Math.round(draft.w), 0, active.width - x);
    const h = clamp(Math.round(draft.h), 0, active.height - y);
    if (w <= 0 || h <= 0) return;
    updateBoard(active.id, { crop: { x, y, w, h } });
    setCropDraft(null);
  }

  function cancelCrop(): void {
    setCropDraft(null);
  }

  /** Quarter-turn rotation (`quarters × 90°`, e.g. ±1) wrapping into
   * [0, 360). The result rounds to one decimal like rotateBoardBy, so a
   * board carrying a noisy imported rotation (e.g. 27.333°) snaps back to
   * a clean 117.3 instead of accumulating float residue.
   * Transform field only; locked boards are rejected by updateBoard. */
  function rotateBoard(id: string, quarters: number): void {
    const current = doc()?.boards.find((entry) => entry.id === id);
    if (!current) return;
    const rotation = effectiveBoardTransform(current).rotation;
    const wrapped = (((rotation + quarters * 90) % 360) + 360) % 360;
    const next = (Math.round(wrapped * 10) / 10) % 360;
    updateBoard(id, { rotation: next });
  }

  /** Fine-grained rotation by arbitrary degrees (UI: ±0.1° steps).
   * Rule: `round10(wrap(current + degrees))` where wrap lands in [0, 360)
   * and round10 rounds half-up to one decimal; a result rounded to 360
   * becomes 0. Non-finite degrees and locked boards are no-ops (the lock
   * via updateBoard, same as rotateBoard). */
  function rotateBoardBy(id: string, degrees: number): void {
    if (!Number.isFinite(degrees)) return;
    const current = doc()?.boards.find((entry) => entry.id === id);
    if (!current) return;
    const rotation = effectiveBoardTransform(current).rotation;
    const wrapped = (((rotation + degrees) % 360) + 360) % 360;
    const next = (Math.round(wrapped * 10) / 10) % 360;
    updateBoard(id, { rotation: next });
  }

  function flipBoard(id: string, axis: "h" | "v"): void {
    const current = doc()?.boards.find((entry) => entry.id === id);
    if (!current) return;
    if (axis === "h") updateBoard(id, { flipH: !current.flipH });
    else updateBoard(id, { flipV: !current.flipV });
  }

  function setBoardScale(id: string, percent: number): void {
    if (!Number.isFinite(percent)) return;
    updateBoard(id, { scale: clamp(Math.round(percent), 10, 800) });
  }

  /** Clears the board's crop, restoring the full picture (the crop tool
   * can only ever set one; this is the only way back to uncropped). */
  function clearBoardCrop(id: string): void {
    updateBoard(id, { crop: undefined });
  }

  /** Scene picture stacking: pictures draw in board order, last on top.
   * Locked pictures stay put (read-only like every other transform). */
  function reorderBoard(id: string, toFront: boolean): void {
    const current = doc()?.boards.find((entry) => entry.id === id);
    if (!current || current.locked) return;
    mutate((draft) => {
      const board = draft.boards.find((entry) => entry.id === id);
      if (!board) return;
      draft.boards = draft.boards.filter((entry) => entry.id !== id);
      if (toFront) draft.boards.push(board);
      else draft.boards.unshift(board);
    });
  }

  function deleteBoard(id: string): void {
    mutate((draft) => {
      draft.boards = draft.boards.filter((board) => board.id !== id);
      draft.components = draft.components.filter((component) => component.coordinateSpace === "scene" || component.boardId !== id);
      for (const tab of draft.mappingTabs ?? []) tab.boardIds = tab.boardIds.filter((boardId) => boardId !== id);
      if (draft.activeBoardId === id) {
        draft.activeBoardId = draft.mappingTabs?.find((tab) => tab.id === draft.activeMappingTabId)?.boardIds[0];
      }
    });
    setSelectedIds([]);
    setBoardSelected(false);
    setCropDraft(null);
    // A paste ghost aimed at the emptied scene has no board left to land on.
    if (!sceneBoards().length) setPendingPlacement(null);
  }

  function activateBoard(id: string): void {
    if (!sceneBoards().some((board) => board.id === id)) return;
    if (doc()?.activeBoardId === id) return;
    mutate((draft) => {
      draft.activeBoardId = id;
    });
    setSelectedIds([]);
    setBoardSelected(false);
    // The pending crop targeted the previously active board; without this it
    // would silently apply to the newly activated one.
    setCropDraft(null);
  }

  const mappingTabs = () => doc()?.mappingTabs ?? [];
  const activeMappingTab = () => mappingTabs().find((tab) => tab.id === doc()?.activeMappingTabId);
  const sceneBoards = () => {
    const ids = activeMappingTab()?.boardIds ?? [];
    const boards = doc()?.boards ?? [];
    return ids.flatMap((id) => {
      const board = boards.find((entry) => entry.id === id);
      return board ? [board] : [];
    });
  };
  const sceneComponents = () => doc()?.components.filter((component) => component.mappingTabId === activeMappingTab()?.id) ?? [];
  /** View-only orientation changes (docs/decisions/0016-board-mapping-view-orientation.md):
   * like zoom and pan they touch neither the document, the undo history nor
   * the save state, and each tab keeps its own through the per-tab view memory. */
  function turnView(op: ViewTurn): void {
    setView(reorientScene(view(), viewport(), sceneBoards(), sceneComponents(), turn(view().orientation, op)));
  }
  function resetViewOrientation(): void {
    setView(reorientScene(view(), viewport(), sceneBoards(), sceneComponents(), UPRIGHT));
  }
  function clearSceneSelection(): void {
    setSelectedIds([]);
    setBoardSelected(false);
    setCropDraft(null);
    setPendingPlacement(null); // a pending ghost belongs to its scene
    setTool("select");
  }
  function addMappingTab(): void {
    mutate((draft) => {
      const id = uid("mapping");
      (draft.mappingTabs ??= []).push({ id, name: `Board ${draft.mappingTabs.length + 1}`, boardIds: [] });
      draft.activeMappingTabId = id;
      delete draft.activeBoardId;
    });
    clearSceneSelection();
  }
  function activateMappingTab(id: string): void {
    if (!mappingTabs().some((tab) => tab.id === id) || activeMappingTab()?.id === id) return;
    mutate((draft) => {
      draft.activeMappingTabId = id;
      draft.activeBoardId = draft.mappingTabs?.find((tab) => tab.id === id)?.boardIds[0];
    });
    clearSceneSelection();
  }
  function renameMappingTab(id: string, name: string): void {
    const trimmed = name.trim();
    if (!trimmed || !mappingTabs().some((tab) => tab.id === id)) return;
    mutate((draft) => { draft.mappingTabs!.find((tab) => tab.id === id)!.name = trimmed; });
  }
  function deleteMappingTab(id: string): void {
    const tab = mappingTabs().find((entry) => entry.id === id);
    if (!tab) return;
    mutate((draft) => {
      const removed = new Set(tab.boardIds);
      draft.boards = draft.boards.filter((board) => !removed.has(board.id));
      draft.components = draft.components.filter((component) => component.mappingTabId !== id && (component.coordinateSpace === "scene" || !removed.has(component.boardId)));
      draft.mappingTabs = draft.mappingTabs!.filter((entry) => entry.id !== id);
      if (!draft.mappingTabs.length) draft.mappingTabs.push({ id: uid("mapping"), name: "Board 1", boardIds: [] });
      if (draft.activeMappingTabId === id) {
        draft.activeMappingTabId = draft.mappingTabs[0].id;
        draft.activeBoardId = draft.mappingTabs[0].boardIds[0];
      }
    });
    clearSceneSelection();
  }

  function addComponent(input: NewComponent): string {
    const id = uid("c");
    mutate((draft) => {
      draft.components.push({
        id,
        boardId: input.boardId,
        refdes: input.refdes,
        typeId: input.typeId,
        shape: input.shape,
        coordinateSpace: "scene",
        mappingTabId: draft.activeMappingTabId,
        status: "identified",
        locked: false,
      });
    });
    return id;
  }

  /** Field and shape edits; locked components only accept lock changes. */
  function updateComponent(id: string, patch: Partial<Component>): void {
    const current = findComponent(id);
    if (!current) return;
    if (patch.description !== undefined && patch.description.length > 4000) { setStatusMessage("Description must be 4000 characters or fewer"); return; }
    // imageNames is passed as the complete record (empty string clears a
    // name); Rust stays the authority for key format.
    if (patch.imageNames !== undefined) {
      const labels = Object.values(patch.imageNames);
      if (labels.length > 64 || labels.some((label) => label.length > 200)) {
        setStatusMessage("Image names must be 64 entries or fewer with labels of 200 characters or fewer");
        return;
      }
    }
    if (current.locked && !("locked" in patch)) return;
    mutate((draft) => {
      const component = draft.components.find((entry) => entry.id === id);
      if (!component) return;
      if (patch.typeId !== undefined && patch.typeId !== component.typeId && patch.refdes === undefined) {
        const oldType = draft.types.find((entry) => entry.id === component.typeId);
        const newType = draft.types.find((entry) => entry.id === patch.typeId);
        const oldPrefix = oldType?.prefix ?? "X";
        if (newType && oldPrefix !== newType.prefix) {
          if (refdesNumber(oldPrefix, component.refdes) !== null) {
            component.refdes = nextRefdes(
              newType.prefix,
              draft.components.filter((entry) => entry.id !== id),
            );
          }
        }
      }
      Object.assign(component, patch);
      for(const pcb of draft.visualEditor?.pcbs??[])for(const c of pcb.components??[])if(c.markingId===id){c.reference=component.refdes;c.value=component.value??"";c.partName=component.partNumber??"";}
    });
  }

  /** Copy shape + all fields, offset +12/+12 board px, fresh refdes, unlocked. */
  function duplicateComponent(id: string): string | null {
    const source = findComponent(id);
    const current = doc();
    if (!source || !current) return null;
    const type = current.types.find((entry) => entry.id === source.typeId);
    const refdes = nextRefdes(type?.prefix ?? "X", current.components);
    const newId = uid("c");
    mutate((draft) => {
      const original = draft.components.find((entry) => entry.id === id);
      if (!original) return;
      const copy: Component = JSON.parse(JSON.stringify(original)) as Component;
      copy.id = newId;
      copy.refdes = refdes;
      copy.locked = false;
      copy.shape = moveShape(original.shape, 12, 12);
      draft.components.push(copy);
    });
    setSelectedIds([newId]);
    return newId;
  }

  // ---- element clipboard (Ctrl+C / Ctrl+V) --------------------------------
  // App-internal clipboard, deliberately NOT the OS clipboard: a pasted
  // marking is a document mutation, not a system paste. Plain closure state —
  // the canvas shortcut, the paste arbiter and the context menu read it
  // imperatively.

  /** Internal clipboard: one copied component marking. */
  let componentClipboard: Component | null = null;

  /** Pending paste: the copied marking rides the cursor as a transparent
   * ghost (the canvas draws it); a click commits it where clicked, Escape
   * cancels. Reactive so the canvas repaints the ghost. */
  const [pendingPlacement, setPendingPlacement] = createSignal<Component | null>(null);

  /** Stashes a deep clone of the component as the paste source. Copying a
   * locked component is allowed (read-only); the paste always comes out
   * unlocked. False when there is nothing to copy. */
  function copyComponent(id: string | null): boolean {
    const component = id ? findComponent(id) : null;
    if (!component) return false;
    componentClipboard = JSON.parse(JSON.stringify(component)) as Component;
    return true;
  }

  /** True when Ctrl+V would land: a copied marking exists and the ACTIVE
   * scene has at least one board image to mark on. */
  function canPasteComponent(): boolean {
    return componentClipboard !== null && sceneBoards().length > 0;
  }

  /** Arms the clipboard marking as a pending paste: it rides the cursor as a
   * transparent ghost and a click commits it where clicked. False when there
   * is nothing to paste or the ACTIVE scene has no board image. Re-arming
   * replaces any pending ghost. */
  function armComponentPaste(): boolean {
    if (!canPasteComponent()) return false;
    const copy = JSON.parse(JSON.stringify(componentClipboard)) as Component;
    copy.locked = false;
    setPendingPlacement(copy);
    return true;
  }

  /** Drops the pending paste ghost without committing anything. */
  function cancelComponentPlacement(): void {
    setPendingPlacement(null);
  }

  /** Rotates the pending paste ghost 90° clockwise about its own center, so
   * it keeps riding the cursor at the same spot. False when nothing is
   * pending. */
  function rotatePendingPlacement(): boolean {
    const ghost = pendingPlacement();
    if (!ghost) return false;
    setPendingPlacement({ ...ghost, shape: rotateShape(ghost.shape, "cw") });
    return true;
  }

  /** Commits the pending paste ghost with its shape CENTER at `center`
   * (scene coordinates): fresh id and refdes, unlocked, retargeted to the
   * ACTIVE tab (its active board, else its first board), one undo entry, and
   * the copy is selected. Null when nothing is pending or the active scene
   * has no board. */
  function commitComponentPlacement(center: Point): string | null {
    const ghost = pendingPlacement();
    const current = doc();
    if (!ghost || !current) return null;
    const type = current.types.find((entry) => entry.id === ghost.typeId);
    const refdes = nextRefdes(type?.prefix ?? "X", current.components);
    const newId = uid("c");
    mutate((draft) => {
      const tab = draft.mappingTabs?.find((entry) => entry.id === draft.activeMappingTabId);
      const boardIds = tab?.boardIds ?? [];
      const boardId = boardIds.includes(ghost.boardId)
        ? ghost.boardId
        : draft.activeBoardId && boardIds.includes(draft.activeBoardId)
          ? draft.activeBoardId
          : boardIds[0];
      if (!boardId) return;
      const copy = JSON.parse(JSON.stringify(ghost)) as Component;
      copy.id = newId;
      copy.refdes = refdes;
      copy.locked = false;
      // The ghost was drawn with its center on the cursor: commit exactly
      // there instead of the old fixed +12/+12 offset.
      const box = bbox(copy.shape);
      copy.shape = moveShape(copy.shape, center.x - (box.x + box.w / 2), center.y - (box.y + box.h / 2));
      copy.boardId = boardId;
      copy.mappingTabId = draft.activeMappingTabId;
      draft.components.push(copy);
    });
    if (!findComponent(newId)) return null; // mutate no-op guard tripped
    setPendingPlacement(null);
    setSelectedIds([newId]);
    return newId;
  }

  function deleteComponent(id: string): void {
    const current = findComponent(id);
    if (!current || current.locked) return;
    mutate((draft) => {
      draft.components = draft.components.filter((component) => component.id !== id);
      for(const pcb of draft.visualEditor?.pcbs??[])for(const c of pcb.components??[])if(c.markingId===id)delete c.markingId;
    });
    if (selectedIds().includes(id)) setSelectedIds((selection) => selection.filter((entry) => entry !== id));
  }

  /** Multi-selection delete: unlocked members only, ONE mutate (one undo
   * entry), visual-editor marking links pruned like the single delete.
   * Locked members survive and stay selected. */
  function deleteComponents(ids: string[]): void {
    const targets = new Set(ids.filter((id) => {
      const component = findComponent(id);
      return Boolean(component && !component.locked);
    }));
    if (targets.size === 0) return;
    mutate((draft) => {
      draft.components = draft.components.filter((component) => !targets.has(component.id));
      for (const pcb of draft.visualEditor?.pcbs ?? []) for (const c of pcb.components ?? []) if (c.markingId && targets.has(c.markingId)) delete c.markingId;
    });
    setSelectedIds((selection) => selection.filter((id) => !targets.has(id)));
  }

  /** Batch shape commit for group gestures (multi-drag, arrow-key nudge):
   * ONE mutate so undo steps one gesture no matter how many shapes moved.
   * Locked members are skipped. */
  function updateComponentShapes(patches: Array<{ id: string; shape: Shape }>): void {
    if (patches.length === 0) return;
    mutate((draft) => {
      for (const patch of patches) {
        const component = draft.components.find((entry) => entry.id === patch.id);
        if (!component || component.locked) continue;
        component.shape = patch.shape;
      }
    });
  }

  /** Aligns every other UNLOCKED selected marking to the FIRST selected
   * element (the reference): its bbox edge/center provides the target.
   * Vertical: left/horizontal-center/right (shared X); Horizontal:
   * top/middle/bottom (shared Y). One mutate → one undo entry; the
   * selection survives so vertical and horizontal can be chained. Locked
   * members never move; a locked reference is fine (it stays put). */
  function alignSelected(mode: AlignMode): void {
    const ids = selectedIds();
    if (ids.length < 2) return;
    const reference = findComponent(ids[0]);
    if (!reference) return;
    const target = alignReference(reference.shape, mode);
    mutate((draft) => {
      for (const id of ids.slice(1)) {
        const component = draft.components.find((entry) => entry.id === id);
        if (!component || component.locked) continue;
        const { dx, dy } = alignOffset(component.shape, target, mode);
        if (dx === 0 && dy === 0) continue;
        component.shape = moveShape(component.shape, dx, dy);
      }
    });
  }

  /** Matches the size of every other UNLOCKED selected rect/ellipse marking
   * to the FIRST selected element (the reference, same convention as
   * alignSelected): its bbox extents are copied, each target resized about
   * its own center so nothing moves. One mutate → one undo entry; the
   * selection survives so matches and alignment can be chained. Locked
   * members never resize (a locked reference is fine), and any member whose
   * shape kind differs from the reference — or a polygon anywhere — is
   * skipped defensively; the menu screens this, the store stays robust. */
  function matchSelectedSizes(mode: SizeMatchMode): void {
    const ids = selectedIds();
    if (ids.length < 2) return;
    const reference = findComponent(ids[0]);
    if (!reference) return;
    const kind = shapeKind(reference.shape);
    if (kind === "polygon") return;
    const size = bbox(reference.shape);
    mutate((draft) => {
      for (const id of ids.slice(1)) {
        const component = draft.components.find((entry) => entry.id === id);
        if (!component || component.locked || shapeKind(component.shape) !== kind) continue;
        const next = matchShapeSize(component.shape, size.w, size.h, mode);
        if (next) component.shape = next;
      }
    });
  }

  function bringToFront(id: string): void {
    mutate((draft) => {
      const index = draft.components.findIndex((component) => component.id === id);
      if (index >= 0) {
        const [moved] = draft.components.splice(index, 1);
        draft.components.push(moved);
      }
    });
  }

  function sendToBack(id: string): void {
    mutate((draft) => {
      const index = draft.components.findIndex((component) => component.id === id);
      if (index >= 0) {
        const [moved] = draft.components.splice(index, 1);
        draft.components.unshift(moved);
      }
    });
  }

  function addType(type: Omit<ComponentType, "id">): string {
    const id = uid("type");
    mutate((draft) => {
      draft.types.push({ ...type, id });
    });
    return id;
  }

  function updateType(id: string, patch: Partial<Omit<ComponentType, "id">>): void {
    mutate((draft) => {
      const type = draft.types.find((entry) => entry.id === id);
      if (type) Object.assign(type, patch);
    });
  }

  /** Types in use are undeletable (deleteType never reassigns components);
   * the built-in Unassigned fallback is undeletable too. Both are no-ops. */
  function deleteType(id: string): void {
    if (id === UNASSIGNED_TYPE_ID) return;
    if (doc()?.components.some((component) => component.typeId === id)) return;
    mutate((draft) => {
      draft.types = draft.types.filter((type) => type.id !== id);
    });
  }

  const selectedComponent = () => findComponent(selectedId());
  const activeBoard = () => {
    const current = doc();
    if (!current?.activeBoardId) return undefined;
    return current.boards.find((board) => board.id === current.activeBoardId);
  };
  const duplicateRefdesSet = () => {
    const current = doc();
    return current ? duplicateRefdes(current.components) : new Set<string>();
  };
  /** Tab-scoped duplicate rule for one marking: true when another marking on
   * the SAME mapping tab shares its exact refdes (the same ID on another tab
   * is the same part in another photo, never a conflict). */
  const refdesClashes = (component: Component | null | undefined): boolean => {
    const current = doc();
    if (!current || !component || !component.refdes.trim()) return false;
    const tab = component.mappingTabId ?? "";
    return current.components.some((other) =>
      other.id !== component.id &&
      other.refdes === component.refdes &&
      (other.mappingTabId ?? "") === tab,
    );
  };
  const typeById = (id: string) => doc()?.types.find((type) => type.id === id);
  const componentCount = (boardId: string) =>
    doc()?.components.filter((component) => component.boardId === boardId).length ?? 0;

  const visual = createVisualActions(doc, mutate, mutateVisualSnapshots);
  const replaceValidatedPcb = visual.replacePcb;
  const replaceValidatedPcbs = visual.replacePcbs;
  const electrical = createElectricalService({
    boards: () => doc()?.visualEditor?.pcbs ?? [], session: projectSession,
    commit: pcb => replaceValidatedPcb(pcb), commitMany: replaceValidatedPcbs, status: setStatusMessage, worker,
    disabled: replica,
  });
  const committedActivePcb = visual.activePcb;
  visual.activePcb = () => {
    const pcb = committedActivePcb();
    return electrical.enabled && pcb ? electrical.preview(pcb.id) ?? pcb : pcb;
  };
  if (electrical.enabled) {
    visual.replacePcbs = values => {
      if(!values.length)return;
      electrical.enqueue(values[0].id,{kind:"batch",edits:values.flatMap(next=>{
        const previous=visual.editor()?.pcbs.find(p=>p.id===next.id);
        if (!previous) return [];
        const definitions = new Map(previous.components?.map(c=>[c.id,c.definition]));
        const seeds = (next.components??[]).filter(c=>!jsonEqual(definitions.get(c.id),c.definition)).flatMap(c=>c.terminals.map(t=>`${c.id}:${t.number}`));
        return [{pcbId:next.id,edit:{kind:"geometry" as const,changes:diff(electricalPcb(previous),electricalPcb(next)),seeds,component:true,adopt:true,auto:false}}];
      })},"Edit components");
    };
    visual.replacePcb = next => {
      const previous=electrical.preview(next.id);
      if(previous)electrical.edit(previous,next,[],true,false);
    };
    visual.replaceCopper = (id,value) => {
      const previous=electrical.preview(id);
      if(previous)electrical.edit(previous,{...previous,...value},[],true,false);
    };
  }
  const [visualLoadingMessage, setVisualLoadingMessage] = createSignal<string | null>(null);
  const addVisualImageFlow = (explicitPaths?: string[]) => guarded(async () => {
    const session = projectSession();
    const pcbId = visual.activePcb()?.id;
    const valid = () => projectSession() === session && visual.activePcb()?.id === pcbId && Boolean(doc());
    if (!pcbId || !valid()) return;
    const selection = explicitPaths ?? await (typeof pickImagesImport === "function" ? pickImagesImport() : pickImageImport());
    if (!selection || !valid()) return;
    const paths = Array.isArray(selection) ? selection : [selection];
    if (paths.length === 0 || !valid()) return;
    try {
      for (let i = 0; i < paths.length; i++) {
        const path = paths[i];
        if (!valid()) return;
        setVisualLoadingMessage(
          paths.length === 1
            ? `Loading image: ${fileBaseName(path)}...`
            : `Loading images (${i + 1}/${paths.length}): ${fileBaseName(path)}...`,
        );
        const asset = await assets.importAsset(path);
        if (!valid()) return;
        // Native header inspection never transfers/decodes a gigapixel image in the webview.
        const header = assets.imageInfo ? await assets.imageInfo(asset.hash) : null;
        const dimensions = header && needsImageTiles(header.width, header.height) ? header : await (async () => {
          const bytes = await assets.readAsset(asset.hash);
          const bitmap = await createImageBitmap(new Blob([bytes]));
          const result = { width: bitmap.width, height: bitmap.height }; bitmap.close(); return result;
        })();
        const { width, height } = dimensions;
        if (!valid()) return;
        if (!width || !height) throw new Error(`The image '${fileBaseName(path)}' has no usable dimensions.`);
        visual.addImage(pcbId, asset, fileBaseName(path), width, height);
      }
    } finally {
      setVisualLoadingMessage(null);
    }
  });
  /** Present in replica mode only; see ReplicaPort. */
  const replicaPort: ReplicaPort | undefined = replica ? {
    adopt(loaded, path, session) {
      autosaveDeadline = undefined;
      answerConfirmation(false);
      clearHistory();
      componentClipboard = null;
      setPendingPlacement(null);
      clearTimer();
      dirty = false;
      pendingSave = false;
      const fresh = session !== projectSession();
      setProjectSession(session);
      setDoc(loaded);
      setProjectPath(path);
      if (fresh) {
        setSelectedIds([]);
        setBoardSelected(false);
        setTool("select");
        setCropDraft(null);
      }
    },
    setDocument: setDoc,
    setPath: setProjectPath,
    setSaveState,
    setStatusMessage,
    setHistory,
    setCrossProbe,
  } : undefined;
  return {
    visual, electrical, finishElectricalBeforeLeave, addVisualImageFlow, visualLoadingMessage,
    replica: replicaPort,
    crossProbe, setCrossProbe,
    undo, redo, canUndo: () => electrical.queue().length > 0 || canUndo(), canRedo: () => !electrical.queue().length && canRedo(), sceneComponents,
    doc,
    projectPath,
    projectSession,
    saveState,
    statusMessage,
    statusAction,
    panelError,
    /** Shows (or, with "", clears) a failure in the panel's error banner -
     * the one surface for panel-window failures too, see App.tsx. */
    setPanelError,
    pendingConfirmation,
    answerConfirmation,
    tool,
    selectedId,
    selectedIds,
    boardSelected,
    view,
    typeManagerOpen,
    componentListOpen,
    drawTypeId,
    viewport,
    showComponents,
    setShowComponents,
    toggleShowComponents,
    cropDraft,
    newProject,
    openProject,
    saveNow,
    requestSave,
    saveProjectAs,
    closeProject,
    newProjectFlow,
    openProjectFlow,
    importProjectFlow,
    saveAsFlow,
    closeProjectFlow,
    addBoardFlow,
    importBoardImage,
    exportHtmlFlow,
    exportCopyFlow,
    deleteProjectFlow,
    openRecentFlow,
    updateProjectMeta,
    addBoard,
    registerAsset,
    renameBoard,
    deleteBoard,
    activateBoard,
    updateBoard,
    applyCrop,
    cancelCrop,
    rotateBoard,
    rotateBoardBy,
    flipBoard,
    setBoardScale,
    clearBoardCrop,
    bringBoardToFront: (id: string) => reorderBoard(id, true),
    sendBoardToBack: (id: string) => reorderBoard(id, false),
    addComponent,
    updateComponent,
    updateComponentShapes,
    duplicateComponent,
    copyComponent,
    canPasteComponent,
    pendingPlacement,
    armComponentPaste,
    cancelComponentPlacement,
    rotatePendingPlacement,
    commitComponentPlacement,
    deleteComponent,
    deleteComponents,
    alignSelected,
    matchSelectedSizes,
    toggleSelected,
    selectMany,
    bringToFront,
    sendToBack,
    addType,
    updateType,
    deleteType,
    configureAutosave,
    setTool,
    setSelectedId: selectComponent,
    setBoardSelected,
    setView,
    turnView,
    resetViewOrientation,
    setTypeManagerOpen,
    setComponentListOpen,
    setDrawTypeId,
    setViewport,
    setCropDraft,
    selectedComponent,
    activeBoard,
    mappingTabs,
    activeMappingTab,
    sceneBoards,
    addMappingTab,
    activateMappingTab,
    renameMappingTab,
    deleteMappingTab,
    duplicateRefdesSet,
    refdesClashes,
    probeAssets,
    typeById,
    componentCount,
    dispose: () => { clearTimer(); electrical.dispose(); },
  };
}

export type PlacementStore = ReturnType<typeof createPlacementStore>;
