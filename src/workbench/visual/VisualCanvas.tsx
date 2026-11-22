import type { createComponentEditor } from "../electrical/ComponentEditor";
import type { IssueReveal } from "../issues";
import { applyRotationPatch, rotationPose, type StraightenChoice, type VisualToolResult } from "./rotation";
import { applyCropPatch, type CropAlignment } from "./editorCrop";
import { Show, on, createSignal, createEffect, onCleanup, onMount } from "solid-js";
import { assetRead } from "../../bridge/project";
import { prepareImage, type ImagePyramid } from "../../bridge/imageTiles";
import { createImageTileCache, needsImageTiles, planImageTiles, type SourceTile, type Tile } from "./imageTiles";
import { hitVisualImage, type VisualImage, type VisualPcb, type OverlayKind, type OverlayVisibility } from "./model";
import { padPoint, footprintBounds } from "../electrical/domain";
import type { PlacementStore } from "../placement/store";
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
  perspectiveMesh,
  worldAabb,
  worldFootprint,
  worldToSource,
} from "./transform";
import { drawVisualOverlays, screenToBase, screenToWorld } from "./overlays";
import type { CopperEditor } from "./CopperEditor";
import { pruneComponentReferences } from "../electrical/actions";

/** Seam overdraw: each clipped mesh triangle is inflated this many CSS px
 * beyond its vertices (radially from the centroid) so adjacent triangles
 * overlap instead of showing hairline seams from rasterizer rounding. */
const SEAM_OVERDRAW_PX = 0.75;

/** Measure/calibrate never touch the captured image; this placeholder keeps
 * the frozen begin(image) contract satisfied when no photograph exists. Its
 * empty id is falsy, so the "target disappeared" guard never fires. */
const MEASURE_PLACEHOLDER: VisualImage = {
  id: "", name: "", assetHash: "", width: 0, height: 0, x: 0, y: 0,
  flipH: false, flipV: false, visible: true, opacity: 1, locked: false,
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
  let boxSelect: {
    startWorld: Point;
    currentWorld: Point;
    startScreen: Point;
  } | null = null;
  let multiDrag: {
    startWorld: Point;
    currentWorld: Point;
  } | null = null;
  let capturedPointer: number | undefined;
  let identity = "";
  let loadGeneration = 0;
  let initialFitPending = true;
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
  const redraw = () => {
    if (!frame && !disposed) frame = requestAnimationFrame(draw);
  };
  const tileCache = createImageTileCache(redraw, setLoadError);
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
    props.select(null);
    props.components?.setSelected("");
    props.copper?.setSelected(null);
    props.store.visual.replacePcb(next);
    redraw();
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
    frame = 0;
    const ctx = canvas?.getContext("2d");
    if (!ctx) return;
    const ratio = window.devicePixelRatio || 1;
    // Clear the whole backing store, not the CSS box: once sizes come from
    // devicePixelContentBoxSize the bitmap can exceed css × dpr by a device
    // pixel, and a CSS-sized clear would leave a stale edge.
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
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
    const tileGroups: Tile[][] = [];
    const corners = [{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }].map(p => screenToWorld(view(), p));
    for (const image of images()) {
      if (!image.visible || opacity(image) === 0) continue;
      const bitmap = cache.get(image.assetHash);
      const pyramid = pyramids.get(image.assetHash);
      if (!bitmap && !pyramid) continue;
      const shown = displayed(image);
      let painted = false;
      const overview: SourceTile | undefined = pyramid ? { hash: image.assetHash, level: pyramid.levels - 1, x: 0, y: 0, sx: 0, sy: 0, sw: image.width, sh: image.height } : undefined;
      const plan = pyramid ? (preparedPyramids.has(image.assetHash) ? planImageTiles(shown, pyramid, corners, scale, ratio) : overview ? [overview] : []) : [];
      if (overview && plan.length) tileGroups.push([overview, ...plan]);
      const paintTiles = (target: CanvasRenderingContext2D, triangle?: Point[]) => {
        const crop = effectiveVisualTransform(shown).crop;
        const bounds = triangle ? { left: Math.min(...triangle.map(p => p.x)), top: Math.min(...triangle.map(p => p.y)), right: Math.max(...triangle.map(p => p.x)), bottom: Math.max(...triangle.map(p => p.y)) } : null;
        target.save(); target.beginPath(); target.rect(crop.x, crop.y, crop.w, crop.h); target.clip();
        for (const tile of plan) {
          if (bounds && (tile.sx > bounds.right || tile.sy > bounds.bottom || tile.sx + tile.sw < bounds.left || tile.sy + tile.sh < bounds.top)) continue;
          const ready = tileCache.get(tile);
          if (ready) { target.drawImage(ready, 0, 0, ready.width, ready.height, tile.sx, tile.sy, tile.sw, tile.sh); painted = true; }
          else if (overview) {
            const preview = tileCache.get(overview);
            if (preview) { target.drawImage(preview, tile.sx / shown.width * preview.width, tile.sy / shown.height * preview.height, tile.sw / shown.width * preview.width, tile.sh / shown.height * preview.height, tile.sx, tile.sy, tile.sw, tile.sh); painted = true; }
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
        ctx.beginPath(); ctx.moveTo(boundary[0].x, boundary[0].y);
        for (const p of boundary.slice(1)) ctx.lineTo(p.x, p.y);
        ctx.closePath(); ctx.clip();
      }
      if (shown.perspective) {
        // Deskewed: per-triangle affine mesh over the crop rect.
        drawPerspectiveImage(ctx, bitmap ? target => { target.drawImage(bitmap, 0, 0); painted = true; } : paintTiles, shown);
      } else {
        const anchor = imageAnchor(shown);
        const linear = imageLinear(shown);
        const crop = effectiveVisualTransform(shown).crop;
        ctx.translate(anchor.x, anchor.y);
        ctx.transform(linear.a, linear.b, linear.c, linear.d, 0, 0);
        if (pyramid) {
          ctx.translate(-crop.x - crop.w / 2, -crop.y - crop.h / 2);
          paintTiles(ctx);
        } else if (bitmap) { ctx.drawImage(
          bitmap,
          crop.x,
          crop.y,
          crop.w,
          crop.h,
          -crop.w / 2,
          -crop.h / 2,
          crop.w,
          crop.h,
        ); painted = true; }
      }
      ctx.restore();
      if (painted || (pyramid && preparedPyramids.has(image.assetHash) && !plan.length)) presentedAssets.add(image.assetHash);
      if (props.selected === image.id || selectedImages.has(image.id) || toolTarget === image.id) {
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
        for (const corner of footprint.slice(1)) ctx.lineTo(corner.x, corner.y);
        ctx.closePath();
        ctx.stroke();
        ctx.restore();
      }
    }
    ctx.restore();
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
    props.components?.draw(ctx, scale, multiOffset, selectedComponents, hlNet, hoverPad, selectedPads);
    props.copper?.draw(ctx, scale, multiOffset, selectedCopper, Boolean((props.copper as { drawZones?: unknown } | undefined)?.drawZones) ? "foreground" : "all");
    const issue = props.issueHighlight;
    const target = issue?.issue.target;
    if (target && issue?.session === props.store.projectSession() && issue.issue.pcbId === props.store.visual.activePcb()?.id && target.layerId === props.copper?.layer() && (target.traceId ? props.copper?.selected() === target.traceId : props.components?.selected() === target.componentIds?.[0])) {
      ctx.save(); ctx.strokeStyle = "#ffcd11"; ctx.lineWidth = 3 / scale;
      if (target.point) { ctx.beginPath(); ctx.arc(target.point.x,target.point.y,12/scale,0,Math.PI*2); ctx.stroke(); }
      else { const b=target.bounds; ctx.strokeRect(b.left-4/scale,b.top-4/scale,b.right-b.left+8/scale,b.bottom-b.top+8/scale); }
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
    for (let index = 0; index < Math.max(0, ...tileGroups.map(group => group.length)); index++)
      for (const group of tileGroups) if (group[index]) requestedTiles.push(group[index]);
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
    if (props.selected) {
      selectedImages.clear();
      selectedImages.add(props.selected);
    }
    void props.selected;
    void props.opacityDraft;
    void props.copperFrame;
    void props.copper?.layer();
    void props.store.visual.activePcb();
    retry();
    completedLoads();
    if (!props.active) {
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
                redraw();
              }
            }
          }, job.signal).then(meta => {
            if (!disposed && !job.signal.aborted && session === props.store.projectSession()) {
              pyramids.set(hash, meta); preparedPyramids.add(hash);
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
    for (const id of selectedCopper) if (hiddenCopper(id)) selectedCopper.delete(id);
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
    if (toastTimer !== undefined) clearTimeout(toastTimer);
    for (const bitmap of cache.values()) bitmap.close();
    for (const job of preparing.values()) job.abort();
    preparing.clear(); tileCache.dispose();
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
      <Show when={props.components?.placementActive()}><div role="status" style={{ position: "absolute", top: "12px", left: "12px", "pointer-events": "none", "z-index": 1, background: "var(--bg)", padding: "6px 10px", border: "1px solid var(--border)" }}>Click to place | R rotate | Esc cancel</div></Show>
      <canvas
        ref={canvas}
        tabIndex={0}
        aria-label="Visual editor photographs"
        onContextMenu={(e) => e.preventDefault()}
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
          const hitComponent = topCopper ? undefined : props.components?.hit(world);
          const hitPad = props.copper?.hitPad?.(world, scale);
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

          const totalSelected =
            selectedComponents.size +
            selectedCopper.size +
            selectedPads.size +
            selectedImages.size;
          const isHitSelected = hitCopper
            ? selectedCopper.has(hitCopper.id)
            : hitPad && selectedPads.has(`${hitPad.attachment.componentId}:${hitPad.attachment.terminal}`)
            ? true
            : hitComponent ? selectedComponents.has(hitComponent.id)
            : hitImg && !hitImg.locked && selectedImages.has(hitImg.id);

          if (isHitSelected && totalSelected > 0 && !(hitCopper && "points" in hitCopper && "width" in hitCopper && hitCopper.points.some(q => Math.hypot(world.x-q.x, world.y-q.y) < 8 / scale))) {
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
            if (vertex >= 0) {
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
              if (selectedImages.has(hitImg.id)) {
                selectedImages.delete(hitImg.id);
              } else {
                selectedImages.add(hitImg.id);
              }
              if (selectedImages.size === 1) {
                props.select(selectedImages.values().next().value ?? null);
              } else {
                props.select(null);
              }
              props.copper?.setSelected(null);
              props.components?.setSelected("");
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
          if (!controller.tool()) {
            props.components?.move(world);
            props.copper?.move(world, scale, e.shiftKey);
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
          if (!controller.tool() || (drag && !drag.imageId)) end(false);
        }}
        onPointerLeave={() => {
          props.copper?.clearHover?.();
          redraw();
        }}
        onKeyDown={(e) => {
          // Ctrl+C / Ctrl+V duplicate the selected placed component (before
          // the plain-key dispatch: editor.key() only handles r/Escape/Del).
          // The element clipboard is app-internal; the OS clipboard image is
          // not involved here. Holding the combo does not repeat a paste.
          if (!controller.tool() && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
            const combo = e.key.toLowerCase();
            if (combo === "c" && !e.repeat) {
              if (props.components?.copySelected()) e.preventDefault();
              return;
            }
            if (combo === "v" && !e.repeat) {
              if (props.components?.pasteClipboard()) {
                e.preventDefault();
                redraw();
              }
              return;
            }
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
    </div>
  );
}
