import type { createComponentEditor } from "../electrical/ComponentEditor";
import type { IssueReveal } from "../issues";
import { applyRotationPatch, rotationPose, type StraightenChoice, type VisualToolResult } from "./rotation";
import { applyCropPatch, type CropAlignment } from "./editorCrop";
import { Show, on, createSignal, createEffect, onCleanup, onMount, untrack } from "solid-js";
import type { JSX } from "solid-js";
import { assetRead } from "../../bridge/project";
import { prepareImage, type ImagePyramid } from "../../bridge/imageTiles";
import { createImageTileCache, needsImageTiles, planImageTiles, type SourceTile, type Tile } from "./imageTiles";
import { hitVisualImage, type VisualImage, type VisualPcb, type Warp2, type OverlayKind, type OverlayVisibility } from "./model";
import { padPoint, footprintBounds, componentWorldBounds, drawFootprint } from "../electrical/domain";
import { drawTraceDraft, drawZoneDraft } from "./copperHandles";
import type { PlacementStore } from "../placement/store";
import type { CrossProbe } from "../placement/store";
import type { Point } from "../placement/projectDoc";
import {
  createVisualToolController,
  type OverlayView,
  type ToolIntent,
  type VisualToolId,
} from "./toolController";
import {
  affineFromTriangle,
  effectiveVisualTransform,
  imageAnchor,
  imageLinear,
  perimeterHandles,
  perspectiveMesh,
  uniformScaleFromDrag,
  uniformWorldScale,
  worldAabb,
  worldFootprint,
  worldToSource,
} from "./transform";
import { drawVisualOverlays, screenToBase, screenToWorld, worldToScreen } from "./overlays";
import type { CopperEditor } from "./CopperEditor";
import { pruneComponentReferences } from "../electrical/actions";
import { ContextMenu, type MenuItem } from "../placement/ContextMenu";
import type { ElementClipboardController, PlacedElements } from "./elementClipboard";

/** Seam overdraw: each clipped mesh triangle is inflated this many CSS px
 * beyond its vertices (radially from the centroid) so adjacent triangles
 * overlap instead of showing hairline seams from rasterizer rounding. */
const SEAM_OVERDRAW_PX = 0.75;

/** Aspect-locked border resize (direct handle manipulation): grab and visual
 * radii in CSS px — sized between the copper vertex (8) and deskew corner
 * (14) conventions — plus the per-gesture factor clamp. The floor keeps the
 * folded warp's |det| = k²·|det L| comfortably above the 1e-9 validation
 * bound for any sane image, and the cap stops one wild drag. */
const HANDLE_GRAB_PX = 12;
const HANDLE_R_PX = 5.5;
const RESIZE_K_MIN = 0.02;
const RESIZE_K_MAX = 50;
/** Commit tolerance: a "drag" this close to k = 1 commits nothing. */
const RESIZE_K_EPSILON = 1e-3;
const HANDLE_IDLE = "#7db4ff";
const HANDLE_ACTIVE = "#ffcd11";
const HANDLE_BORDER = "#141a22";
/** Screen-space cursor per 45° sector of the fixed→handle direction. */
const HANDLE_CURSORS = ["ew-resize", "nwse-resize", "ns-resize", "nesw-resize"];

/** Measure/calibrate never touch the captured image; this placeholder keeps
 * the frozen begin(image) contract satisfied when no photograph exists. Its
 * empty id is falsy, so the "target disappeared" guard never fires. */
const MEASURE_PLACEHOLDER: VisualImage = {
  id: "", name: "", assetHash: "", width: 0, height: 0, x: 0, y: 0,
  flipH: false, flipV: false, visible: true, opacity: 1, locked: false,
};

/** The canvas hint banner: what a pending placement or paste expects. */
const HINT_STYLE: JSX.CSSProperties = {
  position: "absolute",
  top: "12px",
  left: "12px",
  "pointer-events": "none",
  "z-index": 1,
  background: "var(--bg)",
  padding: "6px 10px",
  border: "1px solid var(--border)",
};

/** Prompt requests forwarded to the panel (which owns the value modal),
 * together with a reply seam back into the controller: a number or Rotate
 * line axis confirms, 0 skips a resize axis, and null cancels. */
export type VisualToolPrompt =
  | { kind: "calibrate"; spanPx: number }
  | { kind: "resizeAxis"; axis: "x" | "y"; spanPx: number }
  | ({ kind: "straighten" } & StraightenChoice);

/** Camera math for "go to element": center a world box with a comfortable
 * margin, clamped so tiny elements never zoom in unbounded. Pure so the
 * fit-with-flips reasoning stays identical to fit(). */
export function centerBoxOn(
  box: { left: number; right: number; top: number; bottom: number },
  width: number,
  height: number,
  maxScale = 8,
): { scale: number; offsetX: number; offsetY: number } {
  const w = Math.max(1e-6, box.right - box.left);
  const h = Math.max(1e-6, box.bottom - box.top);
  const scale = Math.max(
    0.001,
    Math.min(
      maxScale,
      Math.min(Math.max(1, width - 80) / w, Math.max(1, height - 80) / h),
    ),
  );
  return {
    scale,
    offsetX: (width - w * scale) / 2 - box.left * scale,
    offsetY: (height - h * scale) / 2 - box.top * scale,
  };
}

export function VisualCanvas(props: {
  issueHighlight?: IssueReveal | null;
  copper?: CopperEditor;
  copperFrame?: number;
  components?: ReturnType<typeof createComponentEditor>;
  store: PlacementStore;
  selected: string | null;
  select: (id: string | null) => void;
  onSelectionChange?: (selection: {
    copperIds: string[];
    componentIds: string[];
    padIds: string[];
  }) => void;
  /** Explicit photograph click, including an already-selected member of a
   * group. Keeps drawing-layer activation independent of selection clearing. */
  onImageActivate?: (id: string) => void;
  active: boolean;
  opacityDraft: { id: string; value: number } | null;
  /** Active visual tool owned by the panel; null = idle. */
  tool: VisualToolId | null;
  cropAlignment?: CropAlignment;
  /** View-only whole-canvas mirrors (never written to the document). */
  cancelGeneration?: number;
  /** View-only overlay visibility (components/traces/vias/zones); absent =
   * everything visible. Filters rendering-side queries and selection. */
  overlay?: OverlayVisibility;
  /** Repeated explicit card selections also advance Align's image-selection step. */
  selectionGeneration?: number;
  /** The Schematic's cross-probe (docs/decisions/0018): its components become
   * the selection here; a `locate` frames them, a plain selection only moves
   * the camera when they are not fully in view. */
  probe?: () => CrossProbe | null;
  /** The element clipboard (Ctrl+C / Ctrl+V / Duplicate). While a paste is
   * armed the canvas is modal: the ghost rides the cursor, a plain left
   * click places it, Escape or a right click cancels, panning still works. */
  clipboard?: ElementClipboardController;
  flipX: boolean;
  flipY: boolean;
  /** Camera request from the nets browser: center this world box in view.
   * Each new token is applied once; null requests are ignored. */
  focusBox?: () => {
    left: number;
    right: number;
    top: number;
    bottom: number;
    token: number;
  } | null;
  /** Panel callback: the controller went idle after Esc/a commit, so the
   * toolbar button unpresses. */
  onToolEnd: () => void;
  /** Panel callback: Align/Rotate point progress while a tool runs ({placed, total};
   * null when idle or for the other tools), so the panel can confirm before
   * an action would discard placed points. */
  onToolProgress?: (progress: { placed: number; total: number } | null) => void;
  /** Image-card flips wait for a rendered source and settled decode/tile work. */
  onImageReadiness?: (readyImageIds: readonly string[]) => void;
  /** Panel callback: open the value modal for a prompt intent. */
  onPrompt: (
    prompt: VisualToolPrompt,
    reply: (value: VisualToolResult) => void,
  ) => void;
}) {
  let canvas!: HTMLCanvasElement;
  let previewCanvas!: HTMLCanvasElement;
  let host!: HTMLDivElement;
  const controller = createVisualToolController();
  const cache = new Map<string, ImageBitmap>();
  const pending = new Set<string>();
  const failed = new Set<string>();
  const pyramids = new Map<string, ImagePyramid>();
  const preparedPyramids = new Set<string>();
  const preparing = new Map<string, AbortController>();
  let disposed = false,
    frame = 0;
  let width = 1,
    height = 1;
  let scale = 1,
    offsetX = 30,
    offsetY = 30;
  let drag: {
    startWorld: Point;
    originX: number;
    originY: number;
    currentX: number;
    currentY: number;
    imageId?: string;
  } | null = null;
  const selectedImages = new Set<string>();
  const selectedComponents = new Set<string>();
  const selectedCopper = new Set<string>();
  const selectedPads = new Set<string>();

  function notifySelection() {
    props.onSelectionChange?.({
      copperIds: Array.from(selectedCopper),
      componentIds: Array.from(selectedComponents),
      padIds: Array.from(selectedPads),
    });
  }
  // Element clipboard gestures. The last pointer position in world px is
  // where Ctrl+V arms the ghost; a right click that cancels an armed paste
  // also swallows the context menu that follows it.
  let lastPointer: Point | null = null;
  let swallowContextMenu = false;
  const electricalSelection = () => ({
    componentIds: [...selectedComponents],
    copperIds: [...selectedCopper],
    padIds: [...selectedPads],
  });
  /** Copy and Duplicate act on electrical elements only: photographs are
   * never copied. */
  const hasElectricalSelection = () =>
    selectedComponents.size + selectedCopper.size + selectedPads.size > 0;
  /** Makes the copies the selection, reported like a click. */
  const selectPlaced = (placed: PlacedElements) => {
    selectedImages.clear();
    selectedComponents.clear();
    selectedCopper.clear();
    selectedPads.clear();
    for (const c of placed.components) selectedComponents.add(c.id);
    for (const e of [...placed.traces, ...placed.vias, ...placed.zones]) selectedCopper.add(e.id);
    props.select(null);
    props.components?.setSelected(selectedComponents.size === 1 ? placed.components[0]?.id ?? "" : "");
    props.copper?.setSelected(selectedCopper.size === 1 ? [...selectedCopper][0] : null);
    notifySelection();
  };
  const copySelection = () => {
    const count = props.clipboard?.copy(electricalSelection()) ?? 0;
    if (count) showToast(`Copied ${count} element${count === 1 ? "" : "s"}`);
    return count > 0;
  };
  const duplicateSelection = () => {
    const placed = props.clipboard?.duplicate(electricalSelection()) ?? null;
    if (!placed) return false;
    selectPlaced(placed);
    return true;
  };
  const armPaste = (at?: Point) => {
    if (!props.clipboard?.canPaste()) return false;
    // The paste takes over the canvas: a copper draft or a placement in
    // progress is discarded so the next click places the copy.
    if (props.copper?.drawing?.()) props.copper.key("Escape");
    if (props.components?.placementActive()) props.components.cancel();
    boxSelect = null;
    multiDrag = null;
    return props.clipboard.arm(at ?? lastPointer ?? screenToWorld(view(), { x: width / 2, y: height / 2 }));
  };
  /** The electrical element under a world point with the click handler's
   * precedence: handles, vias/traces, components, then zones. */
  const electricalHitAt = (world: Point): { componentId: string } | { copperId: string } | null => {
    const copperHandle = props.copper?.hitHandle?.(world, scale, selectedCopper);
    const topCopper = copperHandle?.element ??
      (props.copper?.hitViaOrTrace
        ? props.copper.hitViaOrTrace(world, scale)
        : props.copper?.hit
          ? (() => {
              const h = props.copper.hit(world, scale);
              return h && "points" in h && !("width" in h) ? undefined : h;
            })()
          : undefined);
    const hitComponent = topCopper ? undefined : props.components?.hit(world);
    const hitCopper = topCopper ??
      (hitComponent
        ? undefined
        : props.copper?.hitZone
          ? props.copper.hitZone(world, scale)
          : props.copper?.hit
            ? props.copper.hit(world, scale)
            : undefined);
    if (hitCopper) return { copperId: hitCopper.id };
    if (hitComponent) return { componentId: hitComponent.id };
    return null;
  };
  /** Selects exactly one electrical element, as a plain click would. */
  const selectOnly = (hit: { componentId: string } | { copperId: string }) => {
    selectedComponents.clear();
    selectedCopper.clear();
    selectedPads.clear();
    selectedImages.clear();
    if ("componentId" in hit) {
      selectedComponents.add(hit.componentId);
      props.components?.setSelected(hit.componentId);
      props.copper?.setSelected(null);
    } else {
      selectedCopper.add(hit.copperId);
      props.copper?.setSelected(hit.copperId);
      props.components?.setSelected("");
    }
    props.select(null);
    notifySelection();
  };
  let boxSelect: {
    startWorld: Point;
    currentWorld: Point;
    startScreen: Point;
  } | null = null;
  let multiDrag: {
    startWorld: Point;
    currentWorld: Point;
  } | null = null;
  /** Aspect-locked border-resize gesture (single selected photo, idle mode).
   * `start` is the record snapshot at grab time so the factor math and the
   * commit read one coherent state; `patch` is the last valid draft. */
  let resize: {
    imageId: string;
    start: VisualImage;
    /** Grabbed perimeter-handle index (0..7); index+4 is the fixed point. */
    index: number;
    /** World point that stays put: the opposite border handle. */
    fixed: Point;
    /** Grabbed handle's world position at gesture start (projection axis). */
    axis: Point;
    k: number;
    patch: { x: number; y: number; warp: Warp2 };
  } | null = null;
  let capturedPointer: number | undefined;
  let identity = "";
  let appliedImageSelection: string | null | undefined;
  let appliedSelectionGeneration: number | undefined;
  let loadGeneration = 0;
  let initialFitPending = true;
  // Cross-probe state (docs/decisions/0018; see selectProbed below). draw()
  // reads probeIds, so it is declared with the rest of the canvas state.
  /** The probe last applied, by identity: a repeated gesture is a new object.
   * Never reset: a probe is a gesture, not state, so it is not applied again
   * when the user returns to a board or tab it was made on. The Schematic
   * clears its selection when its board changes without saying so, and a
   * second application would select here what is no longer selected there. */
  let appliedProbe: CrossProbe | null = null;
  /** The probed components while they are exactly the selection (the accent
   * outline in draw() decides that on its own, so a local pick drops it). */
  let probeIds: string[] = [];
  /** Camera work the probe still owes, done once the canvas is shown and
   * laid out (the same wait "go to element" has). */
  let probeFrame: { box: { left: number; right: number; top: number; bottom: number }; intent: CrossProbe["intent"] } | null = null;
  // Per-PCB view memory: leaving a PCB snapshots its zoom/pan so switching
  // back restores the last view instead of resetting to the default.
  // Keyed by session:pcbId - session-only, never persisted.
  const pcbViews = new Map<string, { scale: number; offsetX: number; offsetY: number }>();
  const [loadError, setLoadError] = createSignal("");
  const [pendingCount, setPendingCount] = createSignal(0);
  const [retry, setRetry] = createSignal(0);
  const [completedLoads, setCompletedLoads] = createSignal(0);
  const [preparationMessage, setPreparationMessage] = createSignal("");
  const [toast, setToast] = createSignal<string | null>(null);
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  const loadingMessage = () =>
    props.store.visualLoadingMessage() ||
    preparationMessage() ||
    (pendingCount() > 1 ? "Loading images..." : pendingCount() === 1 ? "Loading image..." : null);
  // Copper layers filter electrical elements; photograph eyes control the photo stack.
  const images = () => props.store.visual.activePcb()?.images ?? [];
  let paintedCamera = "", previewOperation = 0;
  let previewIds = new Set<string>();
  let sceneDelay: ReturnType<typeof setTimeout> | undefined;
  function scheduleSceneAfterPreview() {
    clearTimeout(sceneDelay);
    sceneDelay = setTimeout(() => {
      sceneDelay = undefined;
      if (!frame && !disposed) frame = requestAnimationFrame(draw);
    }, 150);
  }
  const cameraKey = () => `${props.store.projectSession()}:${props.store.visual.activePcb()?.id}:${width}:${height}:${scale}:${offsetX}:${offsetY}:${props.flipX}:${props.flipY}`;
  const redraw = () => {
    if (disposed) return;
    const latest = props.store.electrical?.queue().at(-1)?.id ?? 0;
    const sameCamera = paintedCamera === cameraKey();
    if (props.active && !props.tool && latest && latest !== previewOperation && sameCamera && previewCanvas) {
      previewOperation = latest;
      previewIds = props.store.electrical.pendingIds(props.store.visual.activePcb()?.id ?? "");
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      untrack(drawPendingPreview);
      scheduleSceneAfterPreview();
      return;
    }
    if (sceneDelay !== undefined && sameCamera) return;
    if (!frame && !disposed) frame = requestAnimationFrame(draw);
  };
  function drawPendingPreview() {
    const pcb = props.store.visual.activePcb();
    if (!pcb || !previewCanvas) return;
    if (previewCanvas.width !== canvas.width) previewCanvas.width = canvas.width;
    if (previewCanvas.height !== canvas.height) previewCanvas.height = canvas.height;
    const ctx = previewCanvas.getContext("2d");
    if (!ctx) return;
    ctx.resetTransform();
    ctx.clearRect(0, 0, previewCanvas.width, previewCanvas.height);
    const ratio = window.devicePixelRatio || 1;
    ctx.scale(ratio, ratio);
    if (props.flipX) { ctx.translate(width,0);ctx.scale(-1,1); }
    if (props.flipY) { ctx.translate(0,height);ctx.scale(1,-1); }
    ctx.translate(offsetX,offsetY);ctx.scale(scale,scale);
    const ids = previewIds;
    const layer = props.copper?.layer();
    const visible = (kind: OverlayKind) => props.overlay?.isVisible(kind) !== false;
    ctx.strokeStyle="#fff";
    ctx.lineWidth=1.5/scale;
    ctx.setLineDash([5/scale,4/scale]);
    if (visible("components")) for (const c of pcb.components ?? []) {
      if (!ids.has(c.id) || (c.layerId !== layer && !c.definition.footprint.pads.some(p=>p.plated&&p.drill))) continue;
      const px=pcb.pxPerMm??1, box=componentWorldBounds(c,px);
      drawFootprint(ctx,c,px,"#ffcd11",undefined,false,undefined,true,false,layer);
      if(box&&c.layerId===layer)ctx.strokeRect(box.minX,box.minY,box.maxX-box.minX,box.maxY-box.minY);
    }
    if(visible("traces")) for(const trace of pcb.traces??[]) if(ids.has(trace.id)&&trace.layerId===layer) drawTraceDraft(ctx,trace.points,trace.width,scale);
    if(visible("zones")) for(const zone of pcb.zones??[]) if(ids.has(zone.id)&&zone.layerId===layer) drawZoneDraft(ctx,zone.points,[] ,scale);
    if(visible("vias")) for(const via of pcb.vias??[]) if(ids.has(via.id)) {
      ctx.beginPath();ctx.arc(via.x,via.y,via.diameter/2,0,2*Math.PI);ctx.stroke();
    }
  }
  let photoRevision = 0;
  const tileCache = createImageTileCache(() => { photoRevision++; redraw(); }, setLoadError);
  let photoSurface: HTMLCanvasElement | undefined;
  let paintedPhotos: { images: VisualImage[]; key: string; tiles: Tile[][] } | undefined;
  const presentedAssets = new Set<string>();
  let readyImageIds = new Set<string>();
  let readinessPublished = false;
  let readinessFrame = 0;
  function imageCanFlip(image: VisualImage) {
    if (!props.active) return false;
    if (!image.visible || opacity(image) === 0) return true;
    if (!presentedAssets.has(image.assetHash)) return false;
    return needsImageTiles(image.width, image.height)
      ? pyramids.has(image.assetHash) && !failed.has(image.assetHash) && !tileCache.isLoading(image.assetHash) && !tileCache.hasFailure(image.assetHash)
      : cache.has(image.assetHash) && !pending.has(image.assetHash) && !failed.has(image.assetHash);
  }
  function publishImageReadiness(allowNew = false) {
    if (!props.onImageReadiness) return;
    const next = new Set(images().filter(image => imageCanFlip(image) &&
      (allowNew || readyImageIds.has(image.id) || !image.visible || opacity(image) === 0)).map(image => image.id));
    if (readinessPublished && next.size === readyImageIds.size && [...next].every(id => readyImageIds.has(id))) return;
    readinessPublished = true;
    readyImageIds = next;
    props.onImageReadiness?.([...next]);
  }
  function scheduleImageReadiness() {
    if (!props.onImageReadiness || !images().some(image => !readyImageIds.has(image.id) && imageCanFlip(image))) return;
    if (!readinessFrame) readinessFrame = requestAnimationFrame(() => {
      readinessFrame = 0;
      if (!disposed) publishImageReadiness(true);
    });
  }
  const opacity = (image: VisualImage) =>
    props.opacityDraft?.id === image.id
      ? props.opacityDraft.value
      : image.opacity;
  /** Drag-draft positions ride along through the transform seam so previews,
   * outlines and hit tests track the gesture, not the committed record. */
  const displayed = (image: VisualImage): VisualImage => {
    const rotation = controller.previewRotation();
    if (rotation?.imageId === image.id && !image.locked && rotationPose(image) === rotation.expectedPose)
      return applyRotationPatch(image, rotation.patch);
    // Crop tool: render the photo through the live frame (anchor-pinned, so
    // nothing shifts) — widening the frame reveals recoverable pixels and the
    // committed-crop guard drops the draft if the record changed mid-tool.
    const cropDraft = controller.previewCrop();
    if (cropDraft?.imageId === image.id && !image.locked && rotationPose(image) === cropDraft.expectedPose)
      return applyCropPatch(image, cropDraft.patch);
    if (resize?.imageId === image.id) {
      const draft = uniformWorldScale(resize.start, resize.k, resize.fixed);
      if (draft) return { ...image, x: draft.x, y: draft.y, warp: draft.warp };
    }
    if (multiDrag && selectedImages.has(image.id) && !image.locked) {
      const dx = multiDrag.currentWorld.x - multiDrag.startWorld.x;
      const dy = multiDrag.currentWorld.y - multiDrag.startWorld.y;
      return { ...image, x: image.x + dx, y: image.y + dy };
    }
    if (drag?.imageId === image.id)
      return { ...image, x: drag.currentX, y: drag.currentY };
    return image;
  };
  const view = (): OverlayView => ({
    scale,
    offsetX,
    offsetY,
    flipX: props.flipX,
    flipY: props.flipY,
    width,
    height,
  });
  const showToast = (message: string) => {
    setToast(message);
    if (toastTimer !== undefined) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => setToast(null), 4000);
  };
  // transform.ts seams: hit tests and fit bounds run through the pure pipeline
  // (transform-aware crop containment and the union world AABB).
  const toSource = (image: VisualImage, x: number, y: number): Point =>
    worldToSource(displayed(image), { x, y });
  // ---- Aspect-locked border resize (idle mode, single selected photo) ----
  /** The one image the border handles attach to: no tool running, exactly
   * one image selected (panel selection ∪ canvas multi-selection, counted
   * over the currently shown list), unlocked and visible. */
  const resizeTarget = (): VisualImage | null => {
    if (props.tool || controller.tool()) return null;
    const chosen = images().filter(
      (image) => props.selected === image.id || selectedImages.has(image.id),
    );
    if (chosen.length !== 1) return null;
    const image = chosen[0];
    return image.locked || !image.visible ? null : image;
  };
  /** Index of the perimeter handle under the cursor (nearest within the
   * grab radius), or −1 — computed on the displayed (draft-aware) record. */
  const handleHit = (image: VisualImage, world: Point): number => {
    const grab = HANDLE_GRAB_PX / scale;
    let best = -1;
    let bestDist = grab;
    perimeterHandles(image).forEach((p, index) => {
      const d = Math.hypot(world.x - p.x, world.y - p.y);
      if (d < bestDist) {
        bestDist = d;
        best = index;
      }
    });
    return best;
  };
  /** Resize cursor for one handle: the fixed→handle direction in SCREEN
   * space (view flips included) bucketed into four 45° sectors. */
  const handleCursor = (image: VisualImage, index: number): string => {
    const perimeter = perimeterHandles(image);
    const fixed = worldToScreen(view(), perimeter[(index + 4) % 8]);
    const at = worldToScreen(view(), perimeter[index]);
    const sector =
      ((Math.round(Math.atan2(at.y - fixed.y, at.x - fixed.x) / (Math.PI / 4)) % 4) + 4) % 4;
    return HANDLE_CURSORS[sector];
  };
  const kindVisible = (kind: OverlayKind) => props.overlay?.isVisible(kind) ?? true;
  const visibleCopper = () => {
    const pcb = props.store.visual.activePcb();
    const layer = props.copper?.layer();
    return {
      traces: kindVisible("traces")
        ? (pcb?.traces ?? []).filter(
            (trace) => !layer || trace.layerId === layer,
          )
        : [],
      zones: kindVisible("zones")
        ? (pcb?.zones ?? []).filter(
            (zone) => !layer || zone.layerId === layer,
          )
        : [],
      vias: kindVisible("vias") ? pcb?.vias ?? [] : [],
    };
  };
  const hasVisibleCopper = () => {
    const copper = visibleCopper();
    return copper.traces.length + copper.zones.length + copper.vias.length > 0;
  };
  const sceneAabb = (list: VisualImage[]) => {
    const boxes = list.length ? [worldAabb(list)] : [];
    const copper = visibleCopper();
    for (const trace of copper.traces) {
      for (const p of trace.points)
        boxes.push({
          left: p.x - trace.width / 2,
          right: p.x + trace.width / 2,
          top: p.y - trace.width / 2,
          bottom: p.y + trace.width / 2,
        });
    }
    for (const zone of copper.zones) {
      for (const p of zone.points)
        boxes.push({ left: p.x, right: p.x, top: p.y, bottom: p.y });
    }
    for (const via of copper.vias)
      boxes.push({
        left: via.x - via.diameter / 2,
        right: via.x + via.diameter / 2,
        top: via.y - via.diameter / 2,
        bottom: via.y + via.diameter / 2,
      });
    if (!boxes.length) return null;
    return boxes.reduce((box, next) => ({
      left: Math.min(box.left, next.left),
      right: Math.max(box.right, next.right),
      top: Math.min(box.top, next.top),
      bottom: Math.max(box.bottom, next.bottom),
    }));
  };
  let promptGeneration = 0;
  const modalReply = (valid?: () => boolean) => {
    const generation = ++promptGeneration;
    const session = props.store.projectSession(), pcbId = props.store.visual.activePcb()?.id;
    return (value: VisualToolResult) => {
      if (generation !== promptGeneration || !props.active || session !== props.store.projectSession() || pcbId !== props.store.visual.activePcb()?.id) return;
      promptGeneration++;
      if (value !== null && valid && !valid()) {
        showToast("The photograph changed. Start the rotation again.");
        execute(controller.cancel());
        return;
      }
      execute(controller.modalResult(value));
    };
  };
  /** Executes controller intents: document commits go through the store
   * (one mutate per commit), toasts stay local, prompts forward to the panel.
   * When the controller ends up idle while a tool is still requested (Esc,
   * commit-and-exit, or a rejected begin), the toolbar button unpresses. */
  const execute = (intents: ToolIntent[]) => {
    for (const intent of intents) {
      switch (intent.kind) {
        case "commitRotation":
          if (!props.store.visual.activePcb()?.images.some(image => image.id === intent.imageId && !image.locked && rotationPose(image) === intent.expectedPose)) {
            showToast("The photograph changed. Start the rotation again.");
            execute(controller.cancel());
            return;
          }
          props.store.visual.updateImageTransform(intent.imageId, intent.patch);
          break;
        case "commitCrop": {
          // Same staleness contract as commitRotation: the crop tool holds a
          // long-lived snapshot, so the complete live pose must match the
          // one it opened on (undo/external edits otherwise misapply).
          const live = props.store.visual.activePcb()?.images.find((image) => image.id === intent.imageId);
          if (!live || live.locked || rotationPose(live) !== intent.expectedPose) {
            showToast("The photograph changed. Start the crop again.");
            execute(controller.cancel());
            return;
          }
          props.store.visual.updateImageTransform(intent.imageId, intent.patch);
          break;
        }
        case "commitAlign": {
          const list = props.store.visual.activePcb()?.images ?? [];
          const moving = list.find(image => image.id === intent.imageId);
          const reference = list.find(image => image.id === intent.referenceId);
          if (!moving || moving.locked || !reference || rotationPose(moving) !== intent.expectedPose || rotationPose(reference) !== intent.referencePose) {
            showToast("A photograph changed. Start the alignment again.");
            execute(controller.cancel());
            return;
          }
          props.store.visual.updateImageTransform(intent.imageId, intent.patch);
          break;
        }
        case "commitResize":
          props.store.visual.updateImageTransform(intent.imageId, {
            warp: intent.warp,
          });
          break;
        case "commitDeskew":
          props.store.visual.updateImageTransform(intent.imageId, {
            perspective: intent.perspective,
          });
          break;
        case "commitCalibrate":
          props.store.visual.calibratePcb(intent.pxPerMm);
          break;
        case "toast":
          showToast(intent.message);
          break;
        case "promptCalibrate":
          props.onPrompt({ kind: "calibrate", spanPx: intent.spanPx }, modalReply());
          break;
        case "promptResizeAxis":
          props.onPrompt(
            { kind: "resizeAxis", axis: intent.axis, spanPx: intent.spanPx },
            modalReply(),
          );
          break;
        case "promptStraighten": {
          const reply = modalReply(() => Boolean(props.store.visual.activePcb()?.images.some(image => image.id === intent.imageId && !image.locked && rotationPose(image) === intent.expectedPose)));
          props.onPrompt({ ...intent, kind: "straighten" }, reply);
          break;
        }
      }
    }
    if (props.tool && !controller.tool()) props.onToolEnd();
    // A photograph tool owns the pointer: a paste ghost waits no longer.
    if (controller.tool()) props.clipboard?.cancel();
    props.onToolProgress?.(controller.progress());
    redraw();
  };
  const commitMultiMove = (dx: number, dy: number) => {
    const pcb = props.store.visual.activePcb();
    if (!pcb) return;
    const next = structuredClone(pcb) as VisualPcb;

    // 1. Unlocked images
    for (const img of next.images ?? []) {
      if (selectedImages.has(img.id) && !img.locked) {
        img.x += dx;
        img.y += dy;
      }
    }

    // 2. Unlocked components
    for (const c of next.components ?? []) {
      if (selectedComponents.has(c.id) && !c.locked) {
        const before = structuredClone(c);
        c.x += dx;
        c.y += dy;
        for (const t of next.traces ?? []) {
          for (const [key, index] of [
            ["startPad", 0],
            ["endPad", t.points.length - 1],
          ] as const) {
            const anchor = t[key];
            if (anchor?.componentId !== before.id) continue;
            if (!selectedCopper.has(t.id)) {
              const pad = c.definition.footprint.pads.find(
                (p) => p.number === anchor.terminal,
              );
              if (pad) t.points[index] = padPoint(c, pad, next.pxPerMm ?? 1);
              else delete t[key];
            }
          }
        }
      }
    }

    // 3. Unlocked copper traces
    for (const t of next.traces ?? []) {
      if (selectedCopper.has(t.id) && !t.locked) {
        for (const p of t.points) {
          p.x += dx;
          p.y += dy;
        }
      }
    }

    // 4. Unlocked copper vias
    for (const v of next.vias ?? []) {
      if (selectedCopper.has(v.id) && !v.locked) {
        v.x += dx;
        v.y += dy;
      }
    }

    // 5. Unlocked copper zones
    for (const z of next.zones ?? []) {
      if (selectedCopper.has(z.id) && !z.locked) {
        for (const p of z.points) {
          p.x += dx;
          p.y += dy;
        }
      }
    }

    // Multi-selection moves commit through the same reconciliation pipeline
    // as single-element edits: stale pad anchors are dropped, new NC contacts
    // ask, and distinct nets joined by the new geometry open the merge dialog
    // instead of silently shorting. Raw replacePcb would skip all of it.
    const movedCopper = [
      ...(next.traces ?? []),
      ...(next.vias ?? []),
      ...(next.zones ?? []),
    ].filter((e) => selectedCopper.has(e.id) && !e.locked);
    const movedComponents = (next.components ?? []).filter(
      (c) => selectedComponents.has(c.id) && !c.locked,
    );
    if (props.copper && (movedCopper.length || movedComponents.length)) {
      props.copper.commitMoved(
        next,
        [
          ...movedCopper.map((e) => e.id),
          ...movedComponents.flatMap((c) =>
            c.terminals.map((t) => c.id + ":" + t.number),
          ),
        ],
      );
      return;
    }
    props.store.visual.replacePcb(next);
  };
  const deleteMultiSelection = () => {
    const pcb = props.store.visual.activePcb();
    if (!pcb) return;
    const next = structuredClone(pcb) as VisualPcb;
    const removedComponents = (next.components ?? [])
      .filter((c) => selectedComponents.has(c.id) && !c.locked)
      .map((c) => c.id);
    if (selectedImages.size > 0) {
      next.images = (next.images ?? []).filter(
        (img) => !selectedImages.has(img.id) || img.locked,
      );
    }
    if (selectedComponents.size > 0) {
      next.components = (next.components ?? []).filter(
        (c) => !selectedComponents.has(c.id) || c.locked,
      );
    }
    if (selectedCopper.size > 0) {
      next.traces = (next.traces ?? []).filter(
        (t) => !selectedCopper.has(t.id) || t.locked,
      );
      next.vias = (next.vias ?? []).filter(
        (v) => !selectedCopper.has(v.id) || v.locked,
      );
      next.zones = (next.zones ?? []).filter(
        (z) => !selectedCopper.has(z.id) || z.locked,
      );
    }
    // Delete the removed components' trace pad anchors and schematic
    // units/labels/wires so the document stays exportable; without this a
    // multi-delete strands "Schematic references a missing component."
    pruneComponentReferences(next, removedComponents);
    selectedImages.clear();
    selectedComponents.clear();
    selectedCopper.clear();
    selectedPads.clear();
    notifySelection();
    props.select(null);
    props.components?.setSelected("");
    props.copper?.setSelected(null);
    props.store.visual.replacePcb(next);
    redraw();
  };
  /** Select-all families the context menu and Ctrl+A offer. "all" is the
   * electrical union (components, pads, traces, vias, zones) — photographs
   * never join, so a mass Delete can never propose deleting board photos. */
  type SelectionFamily = "all" | "components" | "pads" | "traces" | "vias" | "zones";
  /** Members a family would select, using the rubber-band rules: overlay
   * visibility gates every family, the active layer filter applies to
   * traces/zones and to components (through-hole parts stay in scope on any
   * layer), while through-vias and the pads of in-scope components are
   * caught on every layer. */
  const familyMembers = (family: SelectionFamily) => {
    const pcb = props.store.visual.activePcb();
    const layer = props.copper?.layer();
    const members = {
      components: [] as string[],
      pads: [] as string[],
      traces: [] as string[],
      vias: [] as string[],
      zones: [] as string[],
    };
    if (pcb && (family === "all" || family === "components" || family === "pads")) {
      if (kindVisible("components")) {
        for (const c of pcb.components ?? []) {
          const inScope =
            !layer ||
            c.layerId === layer ||
            c.definition.footprint.pads.some((p) => p.plated && p.drill);
          if (!inScope) continue;
          if (family !== "pads") members.components.push(c.id);
          for (const pad of c.definition.footprint.pads) {
            if (!pad.number) continue;
            members.pads.push(`${c.id}:${pad.number}`);
          }
        }
      }
    }
    if (pcb && (family === "all" || family === "traces") && kindVisible("traces"))
      for (const t of pcb.traces ?? [])
        if (!layer || t.layerId === layer) members.traces.push(t.id);
    if (pcb && (family === "all" || family === "vias") && kindVisible("vias"))
      for (const v of pcb.vias ?? []) members.vias.push(v.id);
    if (pcb && (family === "all" || family === "zones") && kindVisible("zones"))
      for (const z of pcb.zones ?? [])
        if (!layer || z.layerId === layer) members.zones.push(z.id);
    return members;
  };
  /** Applies a family selection with box-select replace semantics: every
   * previous group clears (photographs included), the single-selection
   * signals sync like a finished rubber band, and the panel is notified.
   * An in-flight rubber band or move draft is discarded — the selection it
   * operated on is gone (same as Escape). */
  const selectFamily = (family: SelectionFamily) => {
    boxSelect = null;
    multiDrag = null;
    const members = familyMembers(family);
    selectedImages.clear();
    selectedComponents.clear();
    selectedCopper.clear();
    selectedPads.clear();
    for (const id of members.components) selectedComponents.add(id);
    for (const id of members.pads) selectedPads.add(id);
    for (const id of [...members.traces, ...members.vias, ...members.zones])
      selectedCopper.add(id);
    props.select(null);
    props.components?.setSelected(
      selectedComponents.size === 1 ? members.components[0] ?? "" : "",
    );
    const singleCopper =
      selectedCopper.size === 1 ? [...selectedCopper][0] : null;
    props.copper?.setSelected(singleCopper);
    notifySelection();
    redraw();
  };
  const [contextMenu, setContextMenu] = createSignal<{
    x: number;
    y: number;
    /** Where the menu opened in world px (Paste arms its ghost there). */
    world?: Point;
  } | null>(null);
  /** Context-menu items: the element clipboard commands, then the family
   * select-alls. Each entry is disabled when it would act on nothing (no
   * electrical selection, nothing copied, or a family that selects nothing:
   * empty, hidden by an overlay toggle, or filtered out by the active
   * layer), with the reason in the item title like the placement canvas
   * menus. `at` is where the menu opened, in world px: Paste arms its ghost
   * there. */
  const selectionMenuItems = (at?: Point): MenuItem[] => {
    const all = familyMembers("all");
    const labels: Record<Exclude<SelectionFamily, "all">, string> = {
      components: "Components",
      pads: "Pads / pins",
      traces: "Traces",
      vias: "Vias",
      zones: "Zones",
    };
    const families = Object.keys(labels) as Exclude<SelectionFamily, "all">[];
    const items: MenuItem[] = [
      {
        label: "Copy",
        shortcut: "Ctrl+C",
        disabled: !hasElectricalSelection(),
        reason: "Select components or copper to copy",
        run: copySelection,
      },
      {
        label: "Duplicate",
        shortcut: "Ctrl+D",
        disabled: !hasElectricalSelection(),
        reason: "Select components or copper to duplicate",
        run: duplicateSelection,
      },
      {
        label: "Paste",
        shortcut: "Ctrl+V",
        disabled: !props.clipboard?.canPaste(),
        reason: "Copy elements first",
        run: () => armPaste(at),
      },
      {
        label: "Select all",
        shortcut: "Ctrl+A",
        disabled:
          all.components.length +
            all.pads.length +
            all.traces.length +
            all.vias.length +
            all.zones.length ===
          0,
        reason: "Nothing selectable on this layer",
        run: () => selectFamily("all"),
      },
    ];
    for (const family of families) {
      const count =
        family === "components"
          ? all.components.length
          : family === "pads"
            ? all.pads.length
            : family === "traces"
              ? all.traces.length
              : family === "vias"
                ? all.vias.length
                : all.zones.length;
      // Pads share the components overlay family: hidden components hide
      // their pads from every selection path.
      const overlayKind =
        family === "pads" ? "components" : family;
      items.push({
        label: labels[family],
        disabled: count === 0,
        reason: !kindVisible(overlayKind)
          ? `${labels[family]} are hidden`
          : family === "vias"
            ? "No vias"
            : `No ${labels[family].toLowerCase()} on this layer`,
        run: () => selectFamily(family),
      });
    }
    return items;
  };
  /** Perspective render path: the straightened photo is approximated by an
   * affine per mesh triangle. Each triangle clips in WORLD space first (a
   * clip is captured in device space, so the path must be built while the
   * world transform is still active), is inflated radially by
   * SEAM_OVERDRAW_PX / scale to hide seams, and only then applies the
   * triangle's source→world affine and draws the full bitmap. */
  const drawPerspectiveImage = (
    ctx: CanvasRenderingContext2D,
    paint: (ctx: CanvasRenderingContext2D, source: Point[]) => void,
    shown: VisualImage,
  ) => {
    for (const tri of perspectiveMesh(shown)) {
      const A = affineFromTriangle(tri.src, tri.world);
      if (!A) continue;
      const [p0, p1, p2] = tri.world;
      const cx = (p0.x + p1.x + p2.x) / 3;
      const cy = (p0.y + p1.y + p2.y) / 3;
      const overdraw = SEAM_OVERDRAW_PX / Math.max(scale, 1e-6);
      const push = (p: Point): Point => {
        const dx = p.x - cx;
        const dy = p.y - cy;
        const len = Math.hypot(dx, dy) || 1;
        const k = (len + overdraw) / len;
        return { x: cx + dx * k, y: cy + dy * k };
      };
      const a = push(p0);
      const b = push(p1);
      const c = push(p2);
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.lineTo(c.x, c.y);
      ctx.closePath();
      ctx.clip();
      ctx.transform(A.a, A.b, A.c, A.d, A.e, A.f);
      paint(ctx, tri.src);
      ctx.restore();
    }
  };
  function draw() {
    const photoStart =
      import.meta.env.VITE_ELECTRICAL_TEST === "1" ? performance.now() : 0;
    frame = 0;
    paintedCamera = cameraKey();
    clearTimeout(sceneDelay);
    sceneDelay = undefined;
    if (previewCanvas?.width) previewCanvas.width = 0;
    const scene = canvas?.getContext("2d");
    if (!scene) return;
    let ctx = scene;
    const ratio = window.devicePixelRatio || 1;
    // Clear the whole backing store, not the CSS box: once sizes come from
    // devicePixelContentBoxSize the bitmap can exceed css × dpr by a device
    // pixel, and a CSS-sized clear would leave a stale edge.
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const photoImages = images();
    const cacheablePhotos =
      props.store.electrical?.enabled &&
      photoImages.length > 0 &&
      !props.tool &&
      !drag &&
      !resize &&
      !multiDrag &&
      !props.opacityDraft;
    const photoKey = JSON.stringify([
      canvas.width,
      canvas.height,
      ratio,
      scale,
      offsetX,
      offsetY,
      props.flipX,
      props.flipY,
      props.selected,
      [...selectedImages],
      photoRevision,
      completedLoads(),
      loadGeneration,
    ]);
    if (cacheablePhotos && !photoSurface)
      photoSurface = document.createElement("canvas");
    const photoContext = cacheablePhotos
      ? photoSurface?.getContext("2d")
      : undefined;
    const reusePhotos = Boolean(
      photoContext &&
      paintedPhotos?.images === photoImages &&
      paintedPhotos.key === photoKey,
    );
    const tileGroups: Tile[][] = reusePhotos ? paintedPhotos!.tiles : [];
    if (!reusePhotos) {
      if (photoContext && photoSurface) {
        if (photoSurface.width !== canvas.width)
          photoSurface.width = canvas.width;
        if (photoSurface.height !== canvas.height)
          photoSurface.height = canvas.height;
        ctx = photoContext;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, photoSurface.width, photoSurface.height);
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      }
      ctx.save();
      // View flips mirror the whole world pass about the canvas center; the
      // overlay pass below draws in screen space through worldToScreen instead.
      if (props.flipX) {
        ctx.translate(width, 0);
        ctx.scale(-1, 1);
      }
      if (props.flipY) {
        ctx.translate(0, height);
        ctx.scale(1, -1);
      }
      ctx.translate(offsetX, offsetY);
      ctx.scale(scale, scale);
      // While a photograph tool runs, its captured target gets a dashed outline
      // instead of the selection outline: the selection can change mid-procedure
      // (sidebar card clicks) without touching the tool, and the operator must
      // always see which photograph the gestures act on.
      const toolTarget = props.tool ? controller.targetId() : null;
      // Border-resize handles attach to the idle single selection only — never
      // while a photograph tool runs (its dashed target outline replaces them).
      const handleTarget = toolTarget ? null : resizeTarget();
      const corners = [
        { x: 0, y: 0 },
        { x: width, y: 0 },
        { x: width, y: height },
        { x: 0, y: height },
      ].map((p) => screenToWorld(view(), p));
      for (const image of photoImages) {
        if (!image.visible || opacity(image) === 0) continue;
        const bitmap = cache.get(image.assetHash);
        const pyramid = pyramids.get(image.assetHash);
        if (!bitmap && !pyramid) continue;
        const shown = displayed(image);
        let painted = false;
        const overview: SourceTile | undefined = pyramid
          ? {
              hash: image.assetHash,
              level: pyramid.levels - 1,
              x: 0,
              y: 0,
              sx: 0,
              sy: 0,
              sw: image.width,
              sh: image.height,
            }
          : undefined;
        const plan = pyramid
          ? preparedPyramids.has(image.assetHash)
            ? planImageTiles(shown, pyramid, corners, scale, ratio)
            : overview
              ? [overview]
              : []
          : [];
        if (overview && plan.length) tileGroups.push([overview, ...plan]);
        // Fully opaque photographs bleed each tile one bitmap pixel into its
        // neighbors: exactly-abutting draws under fractional world transforms
        // antialias their shared edge against the background and show hairline
        // seams (the grid visible between tiles while zooming). Translucent
        // photographs keep exact abutment — overlapping would double-paint the
        // strips at partial alpha and tint them.
        const opaque = opacity(image) === 1;
        const paintTiles = (
          target: CanvasRenderingContext2D,
          triangle?: Point[],
        ) => {
          const crop = effectiveVisualTransform(shown).crop;
          const bounds = triangle
            ? {
                left: Math.min(...triangle.map((p) => p.x)),
                top: Math.min(...triangle.map((p) => p.y)),
                right: Math.max(...triangle.map((p) => p.x)),
                bottom: Math.max(...triangle.map((p) => p.y)),
              }
            : null;
          target.save();
          target.beginPath();
          target.rect(crop.x, crop.y, crop.w, crop.h);
          target.clip();
          for (const tile of plan) {
            if (
              bounds &&
              (tile.sx > bounds.right ||
                tile.sy > bounds.bottom ||
                tile.sx + tile.sw < bounds.left ||
                tile.sy + tile.sh < bounds.top)
            )
              continue;
            const ready = tileCache.get(tile);
            if (ready) {
              if (opaque) {
                const ex = tile.sw / ready.width,
                  ey = tile.sh / ready.height;
                target.drawImage(
                  ready,
                  -1,
                  -1,
                  ready.width + 2,
                  ready.height + 2,
                  tile.sx - ex,
                  tile.sy - ey,
                  tile.sw + 2 * ex,
                  tile.sh + 2 * ey,
                );
              } else
                target.drawImage(
                  ready,
                  0,
                  0,
                  ready.width,
                  ready.height,
                  tile.sx,
                  tile.sy,
                  tile.sw,
                  tile.sh,
                );
              painted = true;
            } else if (overview) {
              const preview = tileCache.get(overview);
              if (preview) {
                if (opaque) {
                  const ex = 2 ** tile.level,
                    ey = 2 ** tile.level;
                  target.drawImage(
                    preview,
                    ((tile.sx - ex) / shown.width) * preview.width,
                    ((tile.sy - ey) / shown.height) * preview.height,
                    ((tile.sw + 2 * ex) / shown.width) * preview.width,
                    ((tile.sh + 2 * ey) / shown.height) * preview.height,
                    tile.sx - ex,
                    tile.sy - ey,
                    tile.sw + 2 * ex,
                    tile.sh + 2 * ey,
                  );
                } else
                  target.drawImage(
                    preview,
                    (tile.sx / shown.width) * preview.width,
                    (tile.sy / shown.height) * preview.height,
                    (tile.sw / shown.width) * preview.width,
                    (tile.sh / shown.height) * preview.height,
                    tile.sx,
                    tile.sy,
                    tile.sw,
                    tile.sh,
                  );
                painted = true;
              }
            }
          }
          target.restore();
        };
        ctx.save();
        ctx.globalAlpha = opacity(image);
        // Clip in world space before either affine bitmap or perspective/tile
        // rendering. The mask adds no offscreen bitmap or decoding work.
        if (shown.cropQuad) {
          const boundary = worldFootprint(shown);
          ctx.beginPath();
          ctx.moveTo(boundary[0].x, boundary[0].y);
          for (const p of boundary.slice(1)) ctx.lineTo(p.x, p.y);
          ctx.closePath();
          ctx.clip();
        }
        if (shown.perspective) {
          // Deskewed: per-triangle affine mesh over the crop rect.
          drawPerspectiveImage(
            ctx,
            bitmap
              ? (target) => {
                  target.drawImage(bitmap, 0, 0);
                  painted = true;
                }
              : paintTiles,
            shown,
          );
        } else {
          const anchor = imageAnchor(shown);
          const linear = imageLinear(shown);
          const crop = effectiveVisualTransform(shown).crop;
          ctx.translate(anchor.x, anchor.y);
          ctx.transform(linear.a, linear.b, linear.c, linear.d, 0, 0);
          if (pyramid) {
            ctx.translate(-crop.x - crop.w / 2, -crop.y - crop.h / 2);
            paintTiles(ctx);
          } else if (bitmap) {
            ctx.drawImage(
              bitmap,
              crop.x,
              crop.y,
              crop.w,
              crop.h,
              -crop.w / 2,
              -crop.h / 2,
              crop.w,
              crop.h,
            );
            painted = true;
          }
        }
        ctx.restore();
        if (
          painted ||
          (pyramid && preparedPyramids.has(image.assetHash) && !plan.length)
        )
          presentedAssets.add(image.assetHash);
        if (
          props.selected === image.id ||
          selectedImages.has(image.id) ||
          toolTarget === image.id
        ) {
          const footprint = worldFootprint(shown);
          ctx.save();
          if (toolTarget === image.id) {
            // The moving-marker orange, dashed: unmistakably "the tool acts
            // here", distinct from the solid yellow selection outline.
            ctx.strokeStyle = "#ffb648";
            ctx.setLineDash([6 / scale, 4 / scale]);
          } else {
            ctx.strokeStyle = "#ffcd11";
          }
          ctx.lineWidth = 1.5 / scale;
          ctx.beginPath();
          ctx.moveTo(footprint[0].x, footprint[0].y);
          for (const corner of footprint.slice(1))
            ctx.lineTo(corner.x, corner.y);
          ctx.closePath();
          ctx.stroke();
          ctx.restore();
          // Aspect-locked border handles ride on the selection outline, drawn
          // in world space with /scale radii so they keep their on-screen size.
          if (handleTarget === image) {
            const grabbed = resize?.imageId === image.id ? resize.index : -1;
            ctx.save();
            ctx.lineWidth = 1.5 / scale;
            ctx.strokeStyle = HANDLE_BORDER;
            perimeterHandles(shown).forEach((p, index) => {
              ctx.beginPath();
              ctx.arc(p.x, p.y, HANDLE_R_PX / scale, 0, Math.PI * 2);
              ctx.fillStyle = index === grabbed ? HANDLE_ACTIVE : HANDLE_IDLE;
              ctx.fill();
              ctx.stroke();
            });
            ctx.restore();
          }
        }
      }
      ctx.restore();
      if (photoContext)
        paintedPhotos = {
          images: photoImages,
          key: photoKey,
          tiles: tileGroups,
        };
    }
    ctx = scene;
    if (photoContext && photoSurface)
      ctx.drawImage(
        photoSurface,
        0,
        0,
        photoSurface.width / ratio,
        photoSurface.height / ratio,
      );
    if (photoStart)
      performance.measure("pcb.photos", {
        start: photoStart,
        end: performance.now(),
      });
    const copperStart = photoStart ? performance.now() : 0;
    ctx.save();
    if (props.flipX) {
      ctx.translate(width, 0);
      ctx.scale(-1, 1);
    }
    if (props.flipY) {
      ctx.translate(0, height);
      ctx.scale(1, -1);
    }
    ctx.translate(offsetX, offsetY);
    ctx.scale(scale, scale);
    const multiOffset = multiDrag
      ? {
          ids: new Set([...selectedComponents, ...selectedCopper]),
          dx: multiDrag.currentWorld.x - multiDrag.startWorld.x,
          dy: multiDrag.currentWorld.y - multiDrag.startWorld.y,
        }
      : undefined;
    const hlNet = props.copper?.highlightedNet?.() ?? "";
    const hoverPad = props.copper?.hoveredPad?.() ?? null;
    props.copper?.drawZones?.(ctx, scale, multiOffset, selectedCopper);
    props.components?.draw(
      ctx,
      scale,
      multiOffset,
      selectedComponents,
      hlNet,
      hoverPad,
      selectedPads,
    );
    props.copper?.draw(
      ctx,
      scale,
      multiOffset,
      selectedCopper,
      (props.copper as { drawZones?: unknown } | undefined)?.drawZones
        ? "foreground"
        : "all",
    );
    // The paste ghost rides above the overlays, in the same world transform.
    props.clipboard?.draw(ctx, scale, true);
    if (copperStart)
      performance.measure("pcb.copper", {
        start: copperStart,
        end: performance.now(),
      });
    const issue = props.issueHighlight;
    // Cross-probe accent (docs/decisions/0018): the components the Schematic
    // selected keep a bright outline while they are exactly what is selected
    // here, so "selected from the schematic" reads apart from a local pick.
    if (probeIds.length && probeIds.length === selectedComponents.size && probeIds.every((id) => selectedComponents.has(id))) {
      const pcb = props.store.visual.activePcb();
      const boxes = probeIds.flatMap((id) => {
        const c = pcb?.components?.find((entry) => entry.id === id);
        const b = c ? componentWorldBounds(c, pcb!.pxPerMm ?? 1) : undefined;
        return b ? [b] : [];
      });
      if (boxes.length) {
        ctx.save();
        ctx.strokeStyle = "#ffcd11";
        ctx.lineWidth = 3 / scale;
        for (const b of boxes)
          ctx.strokeRect(b.minX - 4 / scale, b.minY - 4 / scale, b.maxX - b.minX + 8 / scale, b.maxY - b.minY + 8 / scale);
        ctx.restore();
      }
    }
    const target = issue?.issue.target;
    if (
      target &&
      issue?.session === props.store.projectSession() &&
      issue.issue.pcbId === props.store.visual.activePcb()?.id &&
      target.layerId === props.copper?.layer() &&
      (target.traceId
        ? props.copper?.selected() === target.traceId
        : props.components?.selected() === target.componentIds?.[0])
    ) {
      ctx.save();
      ctx.strokeStyle = "#ffcd11";
      ctx.lineWidth = 3 / scale;
      if (target.point) {
        ctx.beginPath();
        ctx.arc(target.point.x, target.point.y, 12 / scale, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        const b = target.bounds;
        ctx.strokeRect(
          b.left - 4 / scale,
          b.top - 4 / scale,
          b.right - b.left + 8 / scale,
          b.bottom - b.top + 8 / scale,
        );
      }
      ctx.restore();
    }
    if (boxSelect) {
      const minX = Math.min(boxSelect.startWorld.x, boxSelect.currentWorld.x);
      const maxX = Math.max(boxSelect.startWorld.x, boxSelect.currentWorld.x);
      const minY = Math.min(boxSelect.startWorld.y, boxSelect.currentWorld.y);
      const maxY = Math.max(boxSelect.startWorld.y, boxSelect.currentWorld.y);
      ctx.save();
      ctx.fillStyle = "rgba(255, 205, 17, 0.12)";
      ctx.fillRect(minX, minY, maxX - minX, maxY - minY);
      ctx.strokeStyle = "rgba(255, 205, 17, 0.85)";
      ctx.lineWidth = 1.5 / scale;
      ctx.setLineDash([4 / scale, 4 / scale]);
      ctx.strokeRect(minX, minY, maxX - minX, maxY - minY);
      ctx.restore();
    }
    ctx.restore();
    // Screen-space overlays run after the scene so the loupe self-copy reads
    // fully painted pixels.
    controller.update(view());
    // Interleave images: every visible photograph gets its overview before
    // one photograph can consume the bounded detail working set.
    const requestedTiles: Tile[] = [];
    for (
      let index = 0;
      index < Math.max(0, ...tileGroups.map((group) => group.length));
      index++
    )
      for (const group of tileGroups)
        if (group[index]) requestedTiles.push(group[index]);
    tileCache.request(props.active ? requestedTiles : []);
    publishImageReadiness(); // Remove busy assets before the next input event.
    scheduleImageReadiness(); // Enable only after the frame has been presented.
    drawVisualOverlays(ctx, controller.overlay(), view());
  }
  function fit() {
    if (width <= 1 || height <= 1) return;
    const shown = images().filter(
      (image) => image.visible && opacity(image) > 0,
    );
    const box = sceneAabb(shown);
    if (!box) {
      scale = 1;
      offsetX = offsetY = 30;
      controller.update(view());
      redraw();
      return;
    }
    initialFitPending = false;
    const next = Math.max(
      0.001,
      Math.min(
        100,
        Math.min(
          Math.max(1, width - 40) / Math.max(1, box.right - box.left),
          Math.max(1, height - 40) / Math.max(1, box.bottom - box.top),
        ),
      ),
    );
    scale = next;
    offsetX = (width - (box.right - box.left) * scale) / 2 - box.left * scale;
    offsetY = (height - (box.bottom - box.top) * scale) / 2 - box.top * scale;
    controller.update(view());
    redraw();
  }
  function fitInitialView() {
    if (initialFitPending && props.active && width > 1 && height > 1 &&
        sceneAabb(images().filter(image => image.visible && opacity(image) > 0))) fit();
  }
  let handledFocusToken = 0;
  function applyFocusBox() {
    const request = props.focusBox?.();
    if (!request || request.token === handledFocusToken) return;
    if (width <= 1 || height <= 1) return;
    handledFocusToken = request.token;
    const next = centerBoxOn(request, width, height);
    initialFitPending = false;
    scale = next.scale;
    offsetX = next.offsetX;
    offsetY = next.offsetY;
    redraw();
  }
  createEffect(applyFocusBox);
  let handledIssueToken = 0;
  function applyIssueFocus() {
    const request = props.issueHighlight;
    if (!props.active || !request || request.token === handledIssueToken || request.session !== props.store.projectSession() || request.issue.pcbId !== props.store.visual.activePcb()?.id || !request.issue.target || width <= 1 || height <= 1) return;
    handledIssueToken = request.token;
    initialFitPending = false;
    const b = request.issue.target.bounds;
    const w = Math.max(1,b.right-b.left), h = Math.max(1,b.bottom-b.top);
    scale = Math.max(0.001,Math.min(8,Math.max(1,width-80)/w,Math.max(1,height-80)/h));
    offsetX = width/2-(b.left+b.right)/2*scale;
    offsetY = height/2-(b.top+b.bottom)/2*scale;
    canvas?.focus(); redraw();
  }
  createEffect(applyIssueFocus);
  createEffect(() => {
    const nextIdentity = `${props.store.projectSession()}:${props.store.visual.activePcb()?.id}`;
    if (identity !== nextIdentity) {
      loadGeneration++;
      presentedAssets.clear();
      // An uninitialized/hidden PCB must not cache its default camera.
      if (identity && !initialFitPending) pcbViews.set(identity, { scale, offsetX, offsetY });
      handledIssueToken = 0;
      identity = nextIdentity;
      appliedImageSelection = undefined;
      drag = null;
      boxSelect = null;
      multiDrag = null;
      selectedImages.clear();
      selectedComponents.clear();
      selectedCopper.clear();
      selectedPads.clear();
      notifySelection();
      const restored = pcbViews.get(nextIdentity);
      initialFitPending = !restored;
      scale = restored?.scale ?? 1;
      offsetX = restored?.offsetX ?? 30;
      offsetY = restored?.offsetY ?? 30;
      failed.clear();
      for (const job of preparing.values()) job.abort();
      preparing.clear(); pyramids.clear(); preparedPyramids.clear(); tileCache.clear();
      setLoadError("");
      setToast(null);
    }
    const current = images();
    if (props.selected !== appliedImageSelection || props.selectionGeneration !== appliedSelectionGeneration) {
      appliedImageSelection = props.selected;
      appliedSelectionGeneration = props.selectionGeneration;
      if (props.selected) {
        selectedImages.clear();
        selectedImages.add(props.selected);
      }
    }
    void props.selected;
    void props.opacityDraft;
    void props.copperFrame;
    void props.copper?.layer();
    void props.store.visual.activePcb();
    void props.store.electrical?.queue();
    void props.store.electrical?.diagnostics();
    retry();
    completedLoads();
    if (!props.active) {
      photoSurface = undefined;
      paintedPhotos = undefined;
      tileCache.clear();
      drag = null;
      boxSelect = null;
      multiDrag = null;
    }
    const hashes = new Set(current.map((image) => image.assetHash));
    for (const [hash, job] of preparing) {
      if (!props.active || !current.some(image => image.assetHash === hash && image.visible && opacity(image) > 0)) { job.abort(); preparing.delete(hash); if (!preparedPyramids.has(hash)) pyramids.delete(hash); }
    }
    if (!preparing.size) setPreparationMessage("");
    for (const hash of pyramids.keys()) if (!hashes.has(hash)) { pyramids.delete(hash); preparedPyramids.delete(hash); }
    for (const hash of presentedAssets) if (!hashes.has(hash)) presentedAssets.delete(hash);
    for (const [hash, bitmap] of cache)
      if (!hashes.has(hash)) {
        bitmap.close();
        cache.delete(hash);
      }
    for (const hash of hashes)
      if (!cache.has(hash) && !pending.has(hash) && !failed.has(hash)) {
        const image = current.find(entry => entry.assetHash === hash && entry.visible && opacity(entry) > 0)
          ?? current.find(entry => entry.assetHash === hash)!;
        if (needsImageTiles(image.width, image.height)) {
          if (!props.active || !image.visible || opacity(image) === 0 || pyramids.has(hash) || preparing.has(hash)) continue;
          const job = new AbortController(); preparing.set(hash, job);
          const session = props.store.projectSession();
          setPreparationMessage("Preparing large photograph...");
          void prepareImage(hash, progress => {
            if (!disposed && !job.signal.aborted) {
              setPreparationMessage(`Preparing ${image.name}: ${progress.phase} ${Math.round(100 * progress.completed / Math.max(1, progress.total))}%`);
              if (progress.phase === "preview" && !pyramids.has(hash)) {
                pyramids.set(hash, { width: image.width, height: image.height, tileSize: 512, levels: Math.max(1, 1 + Math.ceil(Math.log2(Math.max(image.width, image.height) / 512))) });
                photoRevision++;
                redraw();
              }
            }
          }, job.signal).then(meta => {
            if (!disposed && !job.signal.aborted && session === props.store.projectSession()) {
              pyramids.set(hash, meta); preparedPyramids.add(hash);
              photoRevision++;
              tileCache.invalidate({ hash, level: meta.levels - 1, x: 0, y: 0 });
              presentedAssets.delete(hash);
              publishImageReadiness();
              redraw();
            }
          }).catch(error => {
            if (!disposed && !job.signal.aborted) { failed.add(hash); publishImageReadiness(); const detail = (error as { detail?: string } | null)?.detail; setLoadError(error instanceof Error ? `${error.message}${detail ? ` ${detail}` : ""}` : "The photograph could not be prepared."); }
          }).finally(() => {
            if (preparing.get(hash) === job) preparing.delete(hash);
            if (!disposed && !preparing.size) setPreparationMessage("");
          });
          continue;
        }
        pending.add(hash);
        setPendingCount(pending.size);
        const requestGeneration = loadGeneration;
        void assetRead(hash)
          .then((bytes) => disposed || requestGeneration !== loadGeneration || !images().some(image => image.assetHash === hash) ? null : createImageBitmap(new Blob([bytes])))
          .then((bitmap) => {
            if (!bitmap) return;
            if (disposed || requestGeneration !== loadGeneration || !images().some((image) => image.assetHash === hash))
              bitmap.close();
            else {
              cache.set(hash, bitmap);
              photoRevision++;
              redraw();
            }
          })
          .catch(() => {
            if (!disposed && requestGeneration === loadGeneration && images().some(image => image.assetHash === hash)) {
              failed.add(hash);
              setLoadError("Some photographs could not be loaded.");
            }
          })
          .finally(() => {
            pending.delete(hash);
            if (!disposed) {
              setPendingCount(pending.size);
              // A PCB may have returned while this hash was still pending.
              setCompletedLoads(value => value + 1);
            }
          });
      }
    fitInitialView();
    publishImageReadiness();
    redraw();
  });
  // Hiding an overlay family also drops its members from live selections
  // (Board Mapping's toggle precedent): fully hidden elements cannot be
  // nudged, deleted or dragged through a stale selection.
  createEffect(() => {
    void props.overlay?.isVisible("components");
    void props.overlay?.isVisible("traces");
    void props.overlay?.isVisible("vias");
    void props.overlay?.isVisible("zones");
    const pcb = props.store.visual.activePcb();
    if (
      !kindVisible("components") &&
      (selectedComponents.size || props.components?.selected?.())
    ) {
      selectedComponents.clear();
      props.components?.setSelected?.("");
    }
    const hiddenCopper = (id: string) =>
      pcb?.traces?.some((t) => t.id === id)
        ? !kindVisible("traces")
        : pcb?.vias?.some((v) => v.id === id)
          ? !kindVisible("vias")
          : pcb?.zones?.some((z) => z.id === id)
            ? !kindVisible("zones")
            : false;
    const selectedId = props.copper?.selected?.();
    if (selectedId && hiddenCopper(selectedId)) props.copper?.setSelected?.(null);
    let prunedCopper = false;
    for (const id of selectedCopper) {
      if (hiddenCopper(id)) {
        selectedCopper.delete(id);
        prunedCopper = true;
      }
    }
    if (prunedCopper) notifySelection();
  });
  // Tool activation captures the reference for Align and the moving target
  // for other tools. Explicit selection below supplies Align's second photo.
  createEffect(on(() => props.tool, (tool) => {
    const running = controller.tool();
    if (tool && running !== tool) {
      // Measure needs no photograph selection: it falls back to the first
      // image and finally a placeholder (plain canvas-px geometry).
      const image =
        images().find((entry) => entry.id === props.selected) ??
        (tool === "measure" ? (images()[0] ?? MEASURE_PLACEHOLDER) : undefined);
      if (!image) {
        if (running) execute(controller.cancel());
        props.onToolEnd();
        return;
      }
      execute(
        controller.begin(tool, image, props.store.visual.activePcb()?.pxPerMm),
      );
      // The panel may have chosen the crop axes in the same batch that
      // started the tool (reopening a cropped photo): adopt the request here,
      // after the tool exists — the plain alignment effect can run before
      // this one, when there is no tool to sync yet.
      if (tool === "crop") controller.setCropAlignment(props.cropAlignment ?? "image");
      controller.update(view());
      redraw();
    } else if (!tool && running) {
      execute(controller.cancel());
    }
  }));
  createEffect(() => {
    const alignment = props.cropAlignment ?? "image";
    if (props.tool === "crop") {
      controller.setCropAlignment(alignment);
      redraw();
    }
  });
  // The captured target image disappeared (deleted/undone): cancel the tool.
  // Drawing-layer switches leave the photograph stack and its tool targets intact.
  createEffect(() => {
    const list = props.store.visual.activePcb()?.images ?? [];
    const alignment = controller.alignment();
    if (alignment && [alignment.reference, alignment.moving].some(snapshot => {
      if (!snapshot) return false;
      const live = list.find(image => image.id === snapshot.id);
      return !live || (snapshot === alignment.moving && live.locked) || rotationPose(live) !== rotationPose(snapshot);
    })) {
      showToast("A photograph changed. Start the alignment again.");
      execute(controller.cancel());
      return;
    }
    const target = controller.targetId();
    if (target && !list.some((image) => image.id === target))
      execute(controller.cancel());
    else if (target && props.tool === "rotate" && !controller.previewRotation() && !controller.progress()) {
      const current = list.find(image => image.id === target);
      if (current) execute(controller.begin("rotate", current, props.store.visual.activePcb()?.pxPerMm));
    }
  });
  createEffect(on(() => [props.selected, props.selectionGeneration] as const, ([id]) => {
    const image = images().find(entry => entry.id === id);
    if (image && controller.tool() === "align") execute(controller.selectAlignImage(image));
  }));
  createEffect(() => {
    void props.flipX;
    void props.flipY;
    controller.update(view());
    redraw();
  });
  createEffect(() => {
    if (canvas) canvas.style.cursor = props.tool ? "crosshair" : "";
  });
  createEffect(on(() => props.cancelGeneration, () => {
    drag = null;
    resize = null;
    execute(controller.cancel());
    if (capturedPointer !== undefined && canvas?.hasPointerCapture?.(capturedPointer)) canvas.releasePointerCapture?.(capturedPointer);
    capturedPointer = undefined;
    redraw();
  }, { defer: true }));
  createEffect(on(() => props.components?.placementGeneration(), generation => {
    if (!generation || !props.components?.placementActive()) return;
    props.components.move(screenToWorld(view(), { x: width / 2, y: height / 2 }));
    redraw();
    queueMicrotask(() => { if (props.active && props.components?.placementActive()) canvas?.focus(); });
  }));
  // ---- cross-probe (docs/decisions/0018-detached-schematic-window-and-cross-probe.md)
  // A symbol clicked in the Schematic selects its component here, and a
  // component selected here selects its units there, in the KiCad manner.
  // The probe lives in the store, so it reaches the other view whether that
  // is a tab of this window or a detached one. The canvas only answers probes
  // from the Schematic, and the panel skips emitting a probe that matches what
  // is selected, so the two views cannot echo each other.
  /** Makes the probed components the selection, photographs and copper
   * included in the clearing, like a plain click on a component. */
  function selectProbed(request: CrossProbe) {
    const pcb = props.store.visual.activePcb();
    // A probe of another project or board is stale by the time it lands: it
    // changes nothing here, not the selection nor a framing still owed.
    if (!pcb || request.session !== props.store.projectSession() || request.pcbId !== pcb.id) return;
    probeIds = [];
    probeFrame = null;
    probeIds = request.componentIds.filter((id) => pcb.components?.some((c) => c.id === id));
    boxSelect = null;
    multiDrag = null;
    selectedImages.clear();
    selectedComponents.clear();
    selectedCopper.clear();
    selectedPads.clear();
    for (const id of probeIds) selectedComponents.add(id);
    // A probe means "show me this": a hidden component family is revealed.
    if (probeIds.length) props.overlay?.reveal("components");
    const first = probeIds.length ? pcb.components!.find((c) => c.id === probeIds[0]) : undefined;
    // The component's layer becomes the active one, so the highlight is in
    // view on the board side it sits on; a copper tool mid-stroke keeps its
    // layer until it ends.
    if (first && first.layerId !== props.copper?.layer() && pcb.layers.includes(first.layerId) && props.copper?.mode() === "select")
      props.copper.selectLayer(first.layerId);
    props.select(null);
    props.components?.setSelected(probeIds.length === 1 ? probeIds[0] : "");
    props.copper?.setSelected(null);
    notifySelection();
    const boxes = probeIds.flatMap((id) => {
      const c = pcb.components!.find((entry) => entry.id === id);
      const b = c ? componentWorldBounds(c, pcb.pxPerMm ?? 1) : undefined;
      return b ? [b] : [];
    });
    if (boxes.length)
      probeFrame = {
        box: {
          left: Math.min(...boxes.map((b) => b.minX)),
          right: Math.max(...boxes.map((b) => b.maxX)),
          top: Math.min(...boxes.map((b) => b.minY)),
          bottom: Math.max(...boxes.map((b) => b.maxY)),
        },
        intent: request.intent,
      };
    redraw();
  }
  /** Moves the camera for the probe: a `locate` frames the components (as
   * "go to element" does); a plain selection only moves it when they are not
   * fully in view, keeping the zoom unless they do not fit. */
  function frameProbe() {
    const due = probeFrame;
    if (!due || width <= 1 || height <= 1) return;
    probeFrame = null;
    initialFitPending = false;
    const { box, intent } = due;
    if (intent === "select") {
      const a = worldToScreen(view(), { x: box.left, y: box.top });
      const b = worldToScreen(view(), { x: box.right, y: box.bottom });
      const margin = 24;
      const inside = (p: Point) => p.x >= margin && p.y >= margin && p.x <= width - margin && p.y <= height - margin;
      if (inside(a) && inside(b)) {
        redraw();
        return;
      }
      if (Math.abs(b.x - a.x) + 2 * margin <= width && Math.abs(b.y - a.y) + 2 * margin <= height) {
        // Fits at this zoom: center it and keep the zoom. The target position
        // in base coordinates is the canvas center whatever the flips mirror.
        const cx = (box.left + box.right) / 2,
          cy = (box.top + box.bottom) / 2;
        offsetX += width / 2 - (cx * scale + offsetX);
        offsetY += height / 2 - (cy * scale + offsetY);
        redraw();
        return;
      }
    }
    const next = centerBoxOn(box, width, height);
    scale = next.scale;
    offsetX = next.offsetX;
    offsetY = next.offsetY;
    redraw();
  }
  createEffect(() => {
    const request = props.probe?.();
    const active = props.active;
    if (request && request.source === "schematic" && request !== appliedProbe) {
      appliedProbe = request;
      untrack(() => selectProbed(request));
    }
    if (active) untrack(frameProbe);
  });
  onMount(() => {
    const resize = (entries?: ResizeObserverEntry[]) => {
      // Fractional CSS size: clientWidth would floor away subpixels that the
      // view/fit math still wants to see.
      const rect = host.getBoundingClientRect();
      const nextWidth = Math.max(1, rect.width),
        nextHeight = Math.max(1, rect.height);
      const ratio = window.devicePixelRatio || 1;
      // Prefer the observer's device-pixel box (already snapped, no
      // fractional drift); the direct on-mount call has no entries and
      // derives it instead. The array can be empty per spec, hence the guard.
      const box = entries?.[0]?.devicePixelContentBoxSize;
      const w = box?.length ? box[0].inlineSize : Math.round(nextWidth * ratio);
      const h = box?.length ? box[0].blockSize : Math.round(nextHeight * ratio);
      // Assigning canvas.width/height clears the bitmap even when the value is
      // unchanged, so an unchanged tick skips the assignment AND the draw
      // below (no-op resizes must not blank the canvas).
      if (
        width === nextWidth &&
        height === nextHeight &&
        canvas.width === w &&
        canvas.height === h
      )
        return;
      width = nextWidth;
      height = nextHeight;
      fitInitialView();
      applyFocusBox();
      applyIssueFocus();
      frameProbe();
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      // ResizeObserver fires after layout but BEFORE paint; deferring this
      // draw to rAF composites a blank frame on every resize tick (the
      // sidebar-resize flicker), so draw synchronously and drop any pending
      // frame it would have painted.
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      draw();
    };
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    observer?.observe(host);
    resize();
    onCleanup(() => observer?.disconnect());
  });
  onCleanup(() => {
    disposed = true;
    if (readinessFrame) cancelAnimationFrame(readinessFrame);
    cancelAnimationFrame(frame);
    clearTimeout(sceneDelay);
    if (toastTimer !== undefined) clearTimeout(toastTimer);
    for (const bitmap of cache.values()) bitmap.close();
    for (const job of preparing.values()) job.abort();
    preparing.clear(); tileCache.dispose();
  });
  // A paste ghost belongs to an idle, shown canvas: hiding the tab, starting
  // a copper tool or arming a placement ends it (a photograph tool does so in
  // execute; the controller itself follows the board and the project).
  createEffect(() => {
    if (!props.active || props.tool || props.copper?.drawing?.() || props.components?.placementActive())
      props.clipboard?.cancel();
  });
  const canvasPoint = (e: { clientX: number; clientY: number }): Point => {
    const rect = canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };
  const end = (commit: boolean) => {
    if (commit && drag?.imageId)
      props.store.visual.updateImage(drag.imageId, {
        x: drag.currentX,
        y: drag.currentY,
      });
    drag = null;
    redraw();
  };
  return (
    <div class="ve-canvas" ref={host}>
      <Show when={props.components?.placementActive()}><div role="status" style={HINT_STYLE}>Click to place | R rotate | Esc cancel</div></Show>
      <Show when={props.clipboard?.active()}><div role="status" style={HINT_STYLE}>Click to paste | R rotate | Esc or right click cancels</div></Show>
      <canvas
        ref={canvas}
        tabIndex={0}
        aria-label="Visual editor photographs"
        onContextMenu={(e) => {
          e.preventDefault();
          // The right click that cancelled an armed paste is spent.
          if (swallowContextMenu) {
            swallowContextMenu = false;
            return;
          }
          // No menu while a photograph tool runs — those gestures own the
          // pointer and Escape/right-click already have cancel semantics.
          if (!controller.tool() && !props.tool) {
            const world = screenToWorld(view(), canvasPoint(e));
            // Right-clicking an electrical element that is not selected
            // selects it first, so Copy and Duplicate act on what was
            // clicked (as in file managers); a click on a selected element
            // or empty space keeps the selection.
            const hit = electricalHitAt(world);
            const inSelection =
              hit && ("componentId" in hit
                ? selectedComponents.has(hit.componentId)
                : selectedCopper.has(hit.copperId));
            if (hit && !inSelection) selectOnly(hit);
            setContextMenu({ x: e.clientX, y: e.clientY, world });
          }
        }}
        onDblClick={() => {
          if (!props.tool) props.copper?.finish();
        }}
        onWheel={(e) => {
          e.preventDefault();
          initialFitPending = false;
          // Convert the cursor to world space with the CURRENT mapping (flips
          // included) first, then solve the offsets so that world point stays
          // under the cursor at the new scale.
          const screen = canvasPoint(e);
          const world = screenToWorld(view(), screen);
          const next = Math.max(
            0.001,
            Math.min(100, scale * Math.exp(-e.deltaY * 0.001)),
          );
          const base = screenToBase(view(), screen);
          offsetX = base.x - world.x * next;
          offsetY = base.y - world.y * next;
          scale = next;
          controller.update(view());
          // The ghost stays under the cursor: its world point moved with the zoom.
          if (!controller.tool()) props.clipboard?.move(screenToWorld(view(), screen));
          redraw();
        }}
        onPointerDown={(e) => {
          if (!props.active || ![0, 1, 2].includes(e.button)) return;
          initialFitPending = false;
          e.preventDefault();
          canvas.focus();
          capturedPointer = e.pointerId;
          canvas.setPointerCapture?.(e.pointerId);
          const screen = canvasPoint(e);
          const world = screenToWorld(view(), screen);
          lastPointer = world;
          swallowContextMenu = false;
          // An armed paste is modal: a plain left click places the copy where
          // the cursor is; a right click cancels it (and spends its context
          // menu). Panning — middle button, right drag, Alt drag — still
          // works under it.
          if (!controller.tool() && props.clipboard?.active()) {
            if (e.button === 0 && !e.altKey) {
              // The click point is where it lands, even when no hover move
              // preceded it (Board Mapping places the same way).
              props.clipboard.move(world);
              const placed = props.clipboard.place();
              if (placed) selectPlaced(placed);
              redraw();
              return;
            }
            if (e.button === 2) {
              props.clipboard.cancel();
              swallowContextMenu = true;
              redraw();
              return;
            }
          }
          // A right click closes a pending copper outline before the legacy
          // right-drag pan takes ownership of this pointer.
          if (
            !controller.tool() &&
            e.button === 2 &&
            props.copper?.down(world, scale, e.shiftKey, e.button)
          ) {
            redraw();
            return;
          }
          // Pan entry points: middle button under any tool; without a tool also
          // right-drag and Alt-drag (legacy behavior). Tool gestures use button 0.
          if (
            e.button === 1 ||
            (!controller.tool() && (e.button === 2 || e.altKey))
          ) {
            drag = {
              startWorld: world,
              originX: offsetX,
              originY: offsetY,
              currentX: offsetX,
              currentY: offsetY,
            };
            return;
          }
          if (controller.tool()) {
            if (e.button !== 0) return; // right button does nothing mid-tool
            const alignment = controller.alignment();
            if (alignment) {
              if (controller.progress()?.placed === 4 && !alignment.moving) {
                const hit = hitVisualImage(images(), world.x, world.y, opacity, toSource);
                if (hit) {
                  props.onImageActivate?.(hit.id);
                  props.select(hit.id);
                  execute(controller.selectAlignImage(hit));
                } else showToast("Select the photograph to move in Images or on the canvas");
                return; // selecting the second photo never consumes a feature point
              }
              const target = alignment.moving ?? alignment.reference;
              const live = images().find(image => image.id === target.id);
              if (!live || !hitVisualImage([live], world.x, world.y, opacity, toSource)) {
                showToast(`Click a feature on "${target.name}"`);
                return;
              }
            }
            controller.update(view());
            execute(
              controller.pointer({
                phase: "down",
                world,
                screen,
                shift: e.shiftKey,
              }),
            );
            return;
          }
          if (e.button === 0 && props.components?.placementActive()) {
            props.components.down(world);
            redraw();
            return;
          }
          if (props.copper?.drawing()) {
            props.copper.down(world, scale, e.shiftKey, e.button);
            redraw();
            return;
          }

          const copperHandle = props.copper?.hitHandle?.(world, scale, selectedCopper);
          const topCopper = copperHandle?.element ??
            (props.copper?.hitViaOrTrace
              ? props.copper.hitViaOrTrace(world, scale)
              : props.copper?.hit
              ? (() => {
                  const h = props.copper.hit(world, scale);
                  return h && "points" in h && !("width" in h) ? undefined : h;
                })()
              : undefined);
          const hitPad = props.copper?.hitPad?.(world, scale);
          const hitComponent = topCopper ? undefined : props.components?.hit(world);
          const hitCopper =
            topCopper ??
            (hitComponent
              ? undefined
              : props.copper?.hitZone
              ? props.copper.hitZone(world, scale)
              : props.copper?.hit
              ? props.copper.hit(world, scale)
              : undefined);
          const hitImg = hitVisualImage(
            images(),
            world.x,
            world.y,
            opacity,
            toSource,
          );
          if (!hitCopper && !hitComponent && hitImg) props.onImageActivate?.(hitImg.id);

          const totalSelected =
            selectedComponents.size +
            selectedCopper.size +
            selectedPads.size +
            selectedImages.size;
          const isHitSelected = hitCopper
            ? selectedCopper.has(hitCopper.id)
            : hitPad && selectedPads.has(`${hitPad.attachment.componentId}:${hitPad.attachment.terminal}`)
            ? true
            : hitComponent
            ? selectedComponents.has(hitComponent.id)
            : hitImg && !hitImg.locked && selectedImages.has(hitImg.id);

          const hitVertex = Boolean(copperHandle || (hitCopper && "points" in hitCopper && hitCopper.points.some(q => Math.hypot(world.x - q.x, world.y - q.y) < 8 / scale)));
          // A plain click on an already-selected hit re-targets the
          // inspector's pad row and prepares a drag of the whole selection.
          // Shift-clicks fall through instead so the branches below can
          // toggle the hit back out of the selection.
          if (isHitSelected && totalSelected > 0 && !hitVertex && !e.shiftKey) {
            if (hitPad)
              props.components?.focusPad?.(hitPad.attachment.componentId, hitPad.attachment.terminal);
            multiDrag = {
              startWorld: world,
              currentWorld: world,
            };
            redraw();
            return;
          }

          if (e.shiftKey && hitPad) {
            const padKey = `${hitPad.attachment.componentId}:${hitPad.attachment.terminal}`;
            if (selectedPads.has(padKey)) {
              selectedPads.delete(padKey);
            } else {
              selectedPads.add(padKey);
            }
            props.copper?.setSelected(null);
            props.components?.setSelected("");
            props.select(null);
            notifySelection();
            redraw();
            return;
          }

          if (hitComponent) {
            if (!e.shiftKey) {
              selectedComponents.clear();
              selectedCopper.clear();
              selectedPads.clear();
              selectedImages.clear();
              props.copper?.setSelected(null);
              props.select(null);
              selectedComponents.add(hitComponent.id);
              props.components?.setSelected(hitComponent.id);
              // A plain click on a pad selects its component and focuses the
              // matching pad row in the inspector's mapping table.
              if (hitPad && hitPad.attachment.componentId === hitComponent.id)
                props.components?.focusPad?.(hitComponent.id, hitPad.attachment.terminal);
            } else {
              if (selectedComponents.has(hitComponent.id)) {
                selectedComponents.delete(hitComponent.id);
              } else {
                selectedComponents.add(hitComponent.id);
              }
              if (selectedComponents.size === 1) {
                props.components?.setSelected(
                  selectedComponents.values().next().value ?? "",
                );
              } else {
                props.components?.setSelected("");
              }
              props.copper?.setSelected(null);
              props.select(null);
            }
            notifySelection();
            if (!hitComponent.locked) {
              multiDrag = {
                startWorld: world,
                currentWorld: world,
              };
            }
            redraw();
            return;
          }

          if (hitCopper) {
            if (!e.shiftKey) {
              selectedComponents.clear();
              selectedCopper.clear();
              selectedPads.clear();
              selectedImages.clear();
              props.components?.setSelected("");
              props.select(null);
              selectedCopper.add(hitCopper.id);
              props.copper?.setSelected(hitCopper.id);
            } else {
              if (selectedCopper.has(hitCopper.id)) {
                selectedCopper.delete(hitCopper.id);
              } else {
                selectedCopper.add(hitCopper.id);
              }
              if (selectedCopper.size === 1) {
                props.copper?.setSelected(
                  selectedCopper.values().next().value ?? null,
                );
              } else {
                props.copper?.setSelected(null);
              }
              notifySelection();
              props.components?.setSelected("");
              props.select(null);
            }
            notifySelection();
            const vertex =
              "points" in hitCopper
                ? hitCopper.points.findIndex(
                    (q) => Math.hypot(world.x - q.x, world.y - q.y) < 8 / scale,
                  )
                : -1;
            if (copperHandle || vertex >= 0) {
              props.copper?.down(world, scale, e.shiftKey, e.button);
            } else if (!hitCopper.locked) {
              multiDrag = {
                startWorld: world,
                currentWorld: world,
              };
            }
            redraw();
            return;
          }

          if (hitImg && !hitImg.locked) {
            if (!e.shiftKey) {
              selectedComponents.clear();
              selectedCopper.clear();
              selectedPads.clear();
              selectedImages.clear();
              props.components?.setSelected("");
              props.copper?.setSelected(null);
              selectedImages.add(hitImg.id);
              props.select(hitImg.id);
            } else {
              // Shift-click toggles photographs like every other family:
              // clicking an already-selected image removes it again.
              if (selectedImages.has(hitImg.id)) {
                selectedImages.delete(hitImg.id);
                props.select(null);
              } else {
                selectedImages.add(hitImg.id);
                props.select(hitImg.id);
              }
            }
            notifySelection();
            multiDrag = {
              startWorld: world,
              currentWorld: world,
            };
            redraw();
            return;
          }

          // Empty space or locked image: start box selection!
          if (!e.shiftKey) {
            selectedComponents.clear();
            selectedCopper.clear();
            selectedPads.clear();
            selectedImages.clear();
            props.components?.setSelected("");
            props.copper?.setSelected(null);
            props.select(hitImg?.locked ? hitImg.id : null);
            notifySelection();
          }
          boxSelect = {
            startWorld: world,
            currentWorld: world,
            startScreen: screen,
          };
          redraw();
        }}
        onPointerMove={(e) => {
          const screen = canvasPoint(e);
          const world = screenToWorld(view(), screen);
          lastPointer = world;
          // An armed paste owns the pointer: the ghost follows it and hover
          // feedback stays off — every interaction is about placing.
          const pasting = Boolean(props.clipboard?.active());
          if (!controller.tool()) {
            props.components?.move(world);
            if (pasting) props.clipboard?.move(world);
            else props.copper?.move(world, scale, e.shiftKey);
          }
          // Idle border-handle hover: announce the drag direction; a live
          // gesture keeps the cursor it started with (no mid-drag flicker).
          if (pasting) canvas.style.cursor = "copy";
          else if (!controller.tool() && !props.tool && !resize) {
            const target = resizeTarget();
            const index = target ? handleHit(displayed(target), world) : -1;
            const copperHandle = props.copper?.hitHandle?.(world, scale, selectedCopper);
            canvas.style.cursor = copperHandle ? (copperHandle.kind === "midpoint" ? "crosshair" : "move")
              : target && index >= 0 ? handleCursor(displayed(target), index) : "";
          }
          // An active pan (middle button) outranks the tool: it never started a gesture.
          if (drag && !drag.imageId) {
            // pan: keep the grabbed world point under the cursor
            const base = screenToBase(view(), screen);
            offsetX = base.x - drag.startWorld.x * scale;
            offsetY = base.y - drag.startWorld.y * scale;
            drag.currentX = offsetX;
            drag.currentY = offsetY;
            controller.update(view());
            redraw();
            return;
          }
          if (resize) {
            const k = Math.min(
              RESIZE_K_MAX,
              Math.max(RESIZE_K_MIN, uniformScaleFromDrag(resize.fixed, resize.axis, world)),
            );
            const patch = uniformWorldScale(resize.start, k, resize.fixed);
            if (patch) {
              resize.k = k;
              resize.patch = patch;
            }
            redraw();
            return;
          }
          if (boxSelect) {
            boxSelect.currentWorld = world;
            redraw();
            return;
          }
          if (multiDrag) {
            multiDrag.currentWorld = world;
            redraw();
            return;
          }
          if (controller.tool()) {
            controller.update(view());
            if (e.buttons === 0) controller.hover(world);
            else
              execute(
                controller.pointer({
                  phase: "move",
                  world,
                  screen,
                  shift: e.shiftKey,
                }),
              );
            redraw();
            return;
          }
          if (!drag) return;
          if (drag.imageId) {
            // translation is outermost: world deltas track 1:1
            drag.currentX = drag.originX + world.x - drag.startWorld.x;
            drag.currentY = drag.originY + world.y - drag.startWorld.y;
          }
          redraw();
        }}
        onPointerUp={(e) => {
          const screen = canvasPoint(e);
          const world = screenToWorld(view(), screen);
          if (!controller.tool()) {
            props.components?.up(world);
            props.copper?.up(world, scale, e.shiftKey);
          }
          if (drag && !drag.imageId) {
            // finish a mid-tool pan
            end(true);
            if (canvas.hasPointerCapture?.(e.pointerId))
              canvas.releasePointerCapture?.(e.pointerId);
            return;
          }
          if (resize) {
            const gesture = resize;
            resize = null;
            canvas.style.cursor = "";
            if (Math.abs(gesture.k - 1) > RESIZE_K_EPSILON) {
              props.store.visual.updateImageTransform(gesture.imageId, gesture.patch);
              // Same condition the panel confirms about before the transform
              // tools (AC24/AC25): scaling can break warp/perspective
              // alignments. A mid-drag confirm is impossible, so inform.
              const siblings = props.store.visual.activePcb()?.images ?? [];
              if (
                gesture.start.warp ||
                gesture.start.perspective ||
                siblings.some(
                  (entry) => entry.id !== gesture.imageId && (entry.warp || entry.perspective),
                )
              )
                showToast(`Resized "${gesture.start.name}" — existing alignments may need review.`);
            }
            redraw();
            if (canvas.hasPointerCapture?.(e.pointerId))
              canvas.releasePointerCapture?.(e.pointerId);
            return;
          }
          if (boxSelect) {
            const dist = Math.hypot(
              screen.x - boxSelect.startScreen.x,
              screen.y - boxSelect.startScreen.y,
            );
            if (dist >= 4) {
              const minX = Math.min(
                boxSelect.startWorld.x,
                boxSelect.currentWorld.x,
              );
              const maxX = Math.max(
                boxSelect.startWorld.x,
                boxSelect.currentWorld.x,
              );
              const minY = Math.min(
                boxSelect.startWorld.y,
                boxSelect.currentWorld.y,
              );
              const maxY = Math.max(
                boxSelect.startWorld.y,
                boxSelect.currentWorld.y,
              );

              selectedImages.clear();
              selectedComponents.clear();
              selectedCopper.clear();

              const pcb = props.store.visual.activePcb();
              const layer = props.copper?.layer();

              // 1. Images (exclude locked images!)
              for (const img of images()) {
                if (img.locked) continue;
                const fp = worldFootprint(displayed(img));
                const xs = fp.map((p) => p.x);
                const ys = fp.map((p) => p.y);
                const imgMinX = Math.min(...xs),
                  imgMaxX = Math.max(...xs);
                const imgMinY = Math.min(...ys),
                  imgMaxY = Math.max(...ys);
                if (
                  imgMinX <= maxX &&
                  imgMaxX >= minX &&
                  imgMinY <= maxY &&
                  imgMaxY >= minY
                ) {
                  selectedImages.add(img.id);
                }
              }

              // 2. Components (hidden components are not box-selectable)
              if (kindVisible("components")) {
                for (const c of pcb?.components ?? []) {
                  if (
                    !layer ||
                    c.layerId === layer ||
                    c.definition.footprint.pads.some((p) => p.plated && p.drill)
                  ) {
                    if (
                      c.x >= minX &&
                      c.x <= maxX &&
                      c.y >= minY &&
                      c.y <= maxY
                    ) {
                      selectedComponents.add(c.id);
                    } else {
                      const b = footprintBounds(c.definition.footprint);
                      if (b) {
                        const px = pcb?.pxPerMm ?? 1;
                        const cMinX = c.x + b.minX * px;
                        const cMaxX = c.x + b.maxX * px;
                        const cMinY = c.y + b.minY * px;
                        const cMaxY = c.y + b.maxY * px;
                        if (
                          cMinX <= maxX &&
                          cMaxX >= minX &&
                          cMinY <= maxY &&
                          cMaxY >= minY
                        ) {
                          selectedComponents.add(c.id);
                        }
                      }
                    }
                    for (const pad of c.definition.footprint.pads) {
                      if (!pad.number) continue;
                      const center = padPoint(c, pad, pcb?.pxPerMm ?? 1);
                      if (
                        center.x >= minX &&
                        center.x <= maxX &&
                        center.y >= minY &&
                        center.y <= maxY
                      ) {
                        selectedPads.add(`${c.id}:${pad.number}`);
                      }
                    }
                  }
                }
              }

              // 3. Copper traces (hidden traces are not box-selectable)
              if (kindVisible("traces"))
                for (const t of pcb?.traces ?? []) {
                  if (!layer || t.layerId === layer) {
                    const xs = t.points.map((p) => p.x);
                    const ys = t.points.map((p) => p.y);
                    const tMinX = Math.min(...xs),
                      tMaxX = Math.max(...xs);
                    const tMinY = Math.min(...ys),
                      tMaxY = Math.max(...ys);
                    if (
                      tMinX <= maxX &&
                      tMaxX >= minX &&
                      tMinY <= maxY &&
                      tMaxY >= minY
                    ) {
                      selectedCopper.add(t.id);
                    }
                  }
                }

              // 4. Copper vias (hidden vias are not box-selectable)
              if (kindVisible("vias"))
                for (const v of pcb?.vias ?? []) {
                  const r = (v.diameter || 0) / 2;
                  if (
                    v.x + r >= minX &&
                    v.x - r <= maxX &&
                    v.y + r >= minY &&
                    v.y - r <= maxY
                  ) {
                    selectedCopper.add(v.id);
                  }
                }

              // 5. Copper zones (hidden zones are not box-selectable)
              if (kindVisible("zones"))
                for (const z of pcb?.zones ?? []) {
                  if (!layer || z.layerId === layer) {
                    const xs = z.points.map((p) => p.x);
                    const ys = z.points.map((p) => p.y);
                    const zMinX = Math.min(...xs),
                      zMaxX = Math.max(...xs);
                    const zMinY = Math.min(...ys),
                      zMaxY = Math.max(...ys);
                    if (
                      zMinX <= maxX &&
                      zMaxX >= minX &&
                      zMinY <= maxY &&
                      zMaxY >= minY
                    ) {
                      selectedCopper.add(z.id);
                    }
                  }
                }

              if (selectedImages.size === 1) {
                props.select(selectedImages.values().next().value ?? null);
              } else {
                props.select(null);
              }
              if (selectedComponents.size === 1) {
                props.components?.setSelected(
                  selectedComponents.values().next().value ?? "",
                );
              } else {
                props.components?.setSelected("");
              }
              if (selectedCopper.size === 1) {
                props.copper?.setSelected(
                  selectedCopper.values().next().value ?? null,
                );
              } else {
                props.copper?.setSelected(null);
              }
              notifySelection();
            }
            boxSelect = null;
            redraw();
            if (canvas.hasPointerCapture?.(e.pointerId))
              canvas.releasePointerCapture?.(e.pointerId);
            return;
          }
          if (multiDrag) {
            const dx = multiDrag.currentWorld.x - multiDrag.startWorld.x;
            const dy = multiDrag.currentWorld.y - multiDrag.startWorld.y;
            if (Math.hypot(dx, dy) > 1e-4) {
              commitMultiMove(dx, dy);
            }
            multiDrag = null;
            redraw();
            if (canvas.hasPointerCapture?.(e.pointerId))
              canvas.releasePointerCapture?.(e.pointerId);
            return;
          }
          if (controller.tool()) {
            const screen = canvasPoint(e);
            controller.update(view());
            execute(
              controller.pointer({
                phase: "up",
                world: screenToWorld(view(), screen),
                screen,
                shift: e.shiftKey,
              }),
            );
            if (canvas.hasPointerCapture?.(e.pointerId))
              canvas.releasePointerCapture?.(e.pointerId);
            return;
          }
          end(true);
          if (canvas.hasPointerCapture?.(e.pointerId))
            canvas.releasePointerCapture?.(e.pointerId);
        }}
        onPointerCancel={(e) => {
          if (controller.tool() === "rotate" && !(drag && !drag.imageId)) {
            execute(controller.cancel());
            return;
          }
          props.components?.cancelDrag();
          props.copper?.cancelDrag();
          boxSelect = null;
          multiDrag = null;
          resize = null;
          canvas.style.cursor = "";
          if (drag && !drag.imageId) {
            end(false);
            return;
          } // abort a mid-tool pan
          if (controller.tool()) {
            // no cancel gesture in the contract: end it
            const screen = canvasPoint(e);
            controller.update(view());
            execute(
              controller.pointer({
                phase: "up",
                world: screenToWorld(view(), screen),
                screen,
                shift: false,
              }),
            );
            return;
          }
          end(false);
        }}
        onLostPointerCapture={() => {
          if (controller.previewRotation()) execute(controller.cancel());
          props.components?.cancelDrag();
          props.copper?.cancelDrag();
          boxSelect = null;
          multiDrag = null;
          resize = null;
          if (!controller.tool() || (drag && !drag.imageId)) end(false);
        }}
        onPointerLeave={() => {
          props.copper?.clearHover?.();
          redraw();
        }}
        onKeyDown={(e) => {
          // Escape aborts a live border resize: the still-captured pointer
          // keeps streaming moves, but the gesture is gone and pointerup
          // falls through to the ordinary no-op end path.
          if (resize && e.key === "Escape") {
            e.preventDefault();
            resize = null;
            canvas.style.cursor = "";
            redraw();
            return;
          }
          // Escape ends an armed paste first, keeping the selection as it is.
          if (e.key === "Escape" && props.clipboard?.active()) {
            e.preventDefault();
            props.clipboard.cancel();
            redraw();
            return;
          }
          // Ctrl+C copies the selected elements, Ctrl+V arms the paste ghost,
          // Ctrl+D duplicates the selection at once (before the plain-key
          // dispatch: editor.key() only handles r/Escape/Del). The element
          // clipboard is app-internal; the OS clipboard image is not involved
          // here. Holding a combo does not repeat it.
          if (!controller.tool() && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
            const combo = e.key.toLowerCase();
            if (combo === "c" && !e.repeat) {
              if (copySelection()) e.preventDefault();
              return;
            }
            if (combo === "v" && !e.repeat) {
              if (armPaste()) {
                e.preventDefault();
                redraw();
              }
              return;
            }
            if (combo === "d" && !e.repeat) {
              if (duplicateSelection()) {
                e.preventDefault();
                redraw();
              }
              return;
            }
            // Ctrl+A selects the electrical content (copper, components,
            // pads — never photographs) with the same visibility/layer
            // rules as the rubber band.
            if (combo === "a") {
              e.preventDefault();
              selectFamily("all");
              return;
            }
          }
          // R turns an armed paste ghost; only otherwise does it reach the
          // editors (placement ghost, selected component).
          if (!controller.tool() && e.key.toLowerCase() === "r" && props.clipboard?.active()) {
            e.preventDefault();
            props.clipboard.rotate();
            redraw();
            return;
          }
          if (!controller.tool() && props.components?.key(e.key)) {
            e.preventDefault();
            redraw();
            return;
          }
          if (!controller.tool() && props.copper?.key(e.key)) {
            e.preventDefault();
            redraw();
            return;
          }
          // Active-tool keys (deskew: ENTER applies). Escape deliberately
          // returns [] so the existing cancel branch below stays the single
          // exit path for every tool.
          if (controller.tool()) {
            const intents = controller.key(e.key);
            if (intents.length) {
              e.preventDefault();
              execute(intents);
              redraw();
              return;
            }
          }
          if (e.key === "Escape") {
            if (controller.tool()) {
              e.preventDefault();
              execute(controller.cancel());
              return;
            }
            props.components?.cancel();
            end(false);
            boxSelect = null;
            multiDrag = null;
            selectedImages.clear();
            selectedComponents.clear();
            selectedCopper.clear();
            selectedPads.clear();
            props.select(null);
            props.components?.setSelected("");
            props.copper?.setSelected(null);
            notifySelection();
            redraw();
          }
          if (e.key === "Delete") {
            // Inert while a photograph tool runs: Delete aimed at a misplaced
            // marker must never delete the selected photograph underneath.
            if (
              !controller.tool() &&
              selectedImages.size +
                selectedComponents.size +
                selectedCopper.size >
              0
            ) {
              // Photograph deletion always confirms — the sidebar trash asks
              // too, and the Delete key must not silently drop photos whose
              // transforms/alignments are expensive to rebuild. Declining
              // aborts the WHOLE multi-delete (never a partial one);
              // component/copper-only selections stay immediate like their
              // editors.
              const photos = (props.store.visual.activePcb()?.images ?? []).filter(
                (img) => selectedImages.has(img.id) && !img.locked,
              );
              if (
                photos.length > 0 &&
                !window.confirm(
                  photos.length === 1
                    ? `Delete image '${photos[0].name}'?`
                    : `Delete ${photos.length} images?`,
                )
              )
                return;
              e.preventDefault();
              deleteMultiSelection();
              return;
            }
          }
          if (e.key === "0") fit();
          if (e.key === "1") {
            initialFitPending = false;
            scale = 1;
            redraw();
          }
          if (controller.tool()) return; // arrow nudging yields to the tool
          const delta = (
            {
              ArrowLeft: [-1, 0],
              ArrowRight: [1, 0],
              ArrowUp: [0, -1],
              ArrowDown: [0, 1],
            } as Record<string, number[]>
          )[e.key];
          const image = images().find((i) => i.id === props.selected);
          if (delta && image) {
            e.preventDefault();
            props.store.visual.updateImage(image.id, {
              x: image.x + delta[0] * (e.shiftKey ? 10 : 1),
              y: image.y + delta[1] * (e.shiftKey ? 10 : 1),
            });
          }
        }}
      />
      <Show when={props.store.electrical?.enabled}><canvas ref={previewCanvas} class="ve-edit-preview" aria-hidden="true" /></Show>
      <div class="ve-view-controls">
        <button onClick={fit}>Fit</button>
        <button
          onClick={() => {
            initialFitPending = false;
            scale = 1;
            redraw();
          }}
        >
          100%
        </button>
      </div>
      {toast() && (
        <div class="ve-toast" role="status" aria-live="polite">
          {toast()}
        </div>
      )}
      {loadingMessage() && (
        <div class="ve-loading-banner" role="status" aria-live="polite">
          <span class="ve-loading-spinner" aria-hidden="true" />
          <span>{loadingMessage()}</span>
        </div>
      )}
      {loadError() && (
        <div class="ve-load-error" role="alert">
          {loadError()}{" "}
          <button
            onClick={() => {
              failed.clear();
              tileCache.clear(); pyramids.clear(); preparedPyramids.clear();
              setLoadError("");
              setRetry(retry() + 1);
            }}
          >
            Retry
          </button>
        </div>
      )}
      {!images().some((image) => image.visible && opacity(image) > 0) &&
        !props.components?.placementActive() && !hasVisibleCopper() && (
          <div class="ve-canvas-empty">
            Add photographs to compare PCB layers.
          </div>
        )}
      <Show when={contextMenu()} keyed>
        {(menu) => (
          <ContextMenu
            x={menu.x}
            y={menu.y}
            items={selectionMenuItems(menu.world)}
            onClose={() => setContextMenu(null)}
            restoreFocus={canvas}
          />
        )}
      </Show>
    </div>
  );
}
