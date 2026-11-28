// Mapping canvas: renders every positioned image in the active tab plus shapes, drafts, handles,
// labels, tooltips, and the context menu. Pointer state runs through the pure
// pointerController; the store is written once per gesture on pointer-up.
// The picture is drawn inside the view ∘ board-transform context (crop →
// rotate → flip → scale), while overlays are drawn in screen space via
// imageToScreen. The view may turn or mirror the whole scene for viewing
// (docs/decisions/0016-board-mapping-view-orientation.md); every pointer,
// drawing and fit path goes through the view helpers, so they all follow.

import { Show, createEffect, createMemo, createSignal, onCleanup, onMount, untrack } from "solid-js";
import { ActionIcon } from "../ActionIcon";
import type { Board, Component, Point, Shape } from "./projectDoc";
import { UNASSIGNED_TYPE_ID } from "./projectDoc";
import type { PlacementStore, Tool } from "./store";
import { ContextMenu, type MenuItem } from "./ContextMenu";
import * as geo from "./geometry";
import { nextRefdes } from "./refdes";
import { labelColor, withAlpha } from "./color";
import * as controller from "./pointerController";
import {
  displayToImage,
  effectiveBoardTransform,
  imageToScreen,
  imageToScreenMatrix,
  visibleImageRect,
} from "./boardTransform";
import {
  WHEEL_ZOOM_FACTOR,
  boardToScreen,
  scaleTo100,
  screenDirectionToBoard,
  screenToBoard,
  viewMatrix,
  zoomAtPoint,
  type View,
} from "./view";
import { fitScene, hitSceneImage, labelFontSize } from "./sceneGeometry";
import { UPRIGHT, VIEW_TURN_KEYS, isUpright, orientationMenuItems, sameOrientation } from "./viewOrientation";
import { withOhms } from "./resistance";
import { setHoverSummary } from "./hoverInfo";
import { assetRead } from "../../bridge/project";

const ACCENT = "#ffcd11";
const QUARTER_THRESHOLD = 4096;
const SMALL_BITMAP_SCALE = 0.5;
const MIN_CROP_SIZE = 3;

interface BoardBitmaps {
  full: ImageBitmap;
  small?: ImageBitmap;
}

export function CanvasStage(props: { store: PlacementStore; onAddBoard: () => void }) {
  const store = props.store;
  const bitmapCache = new Map<string, BoardBitmaps>();
  const loading = new Set<string>();
  let disposed = false;
  onCleanup(() => {
    disposed = true;
    for (const bitmap of bitmapCache.values()) { bitmap.full.close(); bitmap.small?.close(); }
    bitmapCache.clear();
  });
  let wrap: HTMLDivElement | undefined;
  let canvas: HTMLCanvasElement | undefined;

  const [size, setSize] = createSignal({ width: 0, height: 0 });
  const [hoverId, setHoverId] = createSignal<string | null>(null);
  const [tooltip, setTooltip] = createSignal<{ x: number; y: number; component: Component } | null>(null);
  const [readout, setReadout] = createSignal<{ x: number; y: number; text: string } | null>(null);
  const [menu, setMenu] = createSignal<{ x: number; y: number } | null>(null);
  const [spaceDown, setSpaceDown] = createSignal(false);
  const [cursor, setCursor] = createSignal("default");
  /** Live crop-drag rectangle in image px (UI state; the store is written
   * only on pointer-up via setCropDraft, then once more on Apply). */
  const [cropDragRect, setCropDragRect] = createSignal<{ x: number; y: number; w: number; h: number } | null>(null);
  /** Cursor position (scene coords) while a paste ghost is pending: the
   * ghost rides the mouse until a click commits or Escape cancels. */
  const [ghostCursor, setGhostCursor] = createSignal<Point | null>(null);

  /** Picture-drag draft in scene px: `start` is where the picture was
   * grabbed, `origin`/`current` its scene position before and now, so the
   * picture follows the pointer in any view orientation. */
  let imageDrag: { id: string; start: Point; origin: Point; current: Point } | null = null;
  const displayedBoard = (image: Board): Board => imageDrag?.id === image.id
    ? { ...image, sceneX: imageDrag.current.x, sceneY: imageDrag.current.y } : image;
  let draft: controller.Draft = controller.none;
  let cropDrag: { anchor: Point; current: Point } | null = null;
  /** Live drag previews (single draft or every group-move member). */
  let previewShapes: Shape[] = [];
  let dirty = true;
  let raf = 0;

  const markDirty = () => {
    dirty = true;
    // Re-arm the (self-stopping) frame loop; no idle frames are scheduled.
    if (!raf) raf = requestAnimationFrame(frame);
  };

  const board = () => store.activeBoard();
  const doc = () => store.doc();
  const view = () => store.view();
  const sceneComponents = createMemo(() => store.sceneComponents());
  const sceneIdentity = createMemo(() => `${store.projectSession()}:${store.activeMappingTab()?.id ?? ""}`);
  createEffect(() => {
    void sceneIdentity();
    imageDrag = null;
    cropDrag = null;
    draft = controller.none;
    previewShapes = [];
    setCropDragRect(null);
    setReadout(null);
    setHoverId(null);
    setTooltip(null);
    setMenu(null);
    setHoverSummary(null);
    // A pending ghost belongs to the scene it was armed in.
    if (untrack(() => store.pendingPlacement())) store.cancelComponentPlacement();
  });
  // Arming a paste ghost takes over the canvas: any in-progress gesture is
  // discarded so the next click places the copy.
  createEffect(() => {
    if (!store.pendingPlacement()) return;
    draft = controller.none;
    previewShapes = [];
    cropDrag = null;
    imageDrag = null;
    setCropDragRect(null);
    setReadout(null);
    setHoverId(null);
    setTooltip(null);
    markDirty();
  });
  createEffect(() => {
    store.showComponents();
    markDirty();
  });
  // Per-tab view memory: while a scene is active, every zoom/pan keeps its
  // entry live, so leaving a tab always leaves its true last view behind.
  // The switch itself writes nothing: the outgoing entry is already current,
  // and the incoming entry must not capture the outgoing view (this effect
  // may run before or after the fit/restore below - both orders are safe).
  // Keyed by session:tabId - session-only (never persisted), and unique tab
  // ids keep entries from different sessions/projects from colliding.
  const tabViews = new Map<string, View>();
  const initializedTabs = new Set<string>();
  /** Tabs whose entry is the view of a scene that has pictures. A tab seen
   * only without any keeps whatever zoom/pan it carried over, and that view
   * must not stand in for the fit of the tab's first picture. */
  const sceneTabs = new Set<string>();
  /** The last picture set each tab was seen with. A tab emptied by deleting
   * its last picture resumes the view it had when exactly those pictures
   * return (Undo); any other first picture fits afresh. */
  const sceneKeys = new Map<string, string>();
  let liveIdentity: string | undefined;
  createEffect(() => {
    const identity = sceneIdentity();
    const current = store.view();
    if (identity === liveIdentity && initializedTabs.has(identity)) tabViews.set(identity, current);
    liveIdentity = identity;
  });
  /** Composite screen scale: the scene view scale alone — board scale,
   * rotation and flips are already baked into scene coordinates, so nothing
   * else changes lengths on screen. */
  const compositeScale = () => view().scale;
  const fitScale = () => {
    const viewport = size();
    if (viewport.width === 0) return 1;
    return fitScene(viewport, store.sceneBoards(), view().orientation, Number.POSITIVE_INFINITY, sceneComponents()).scale;
  };
  const boardComponents = () => sceneComponents();

  const draw = () => {
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const dpr = window.devicePixelRatio || 1;
    const currentView = view();
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    // Clear the whole backing store, not the CSS box: once sizes come from
    // devicePixelContentBoxSize the bitmap can exceed css × dpr by a device
    // pixel, and a CSS-sized clear would leave a stale edge.
    context.clearRect(0, 0, canvas.width, canvas.height);
    for (const image of store.sceneBoards()) {
    const active = displayedBoard(image);
    const isActive = active.id === board()?.id;
    const t = effectiveBoardTransform(active);
    const visible = t.crop ?? { x: 0, y: 0, w: active.width, h: active.height };
    const composite = currentView.scale * t.scale / 100;

    // Image-space pass: draw the picture and the shapes inside the composed
    // view ∘ board-transform context, clipped to the visible (cropped) rect.
    const matrix = imageToScreenMatrix(currentView, active);
    context.setTransform(
      dpr * matrix.a,
      dpr * matrix.b,
      dpr * matrix.c,
      dpr * matrix.d,
      dpr * matrix.e,
      dpr * matrix.f,
    );
    context.save();
    context.beginPath();
    context.rect(visible.x, visible.y, visible.w, visible.h);
    context.clip();

    const bitmaps = bitmapCache.get(active.assetHash);
    context.imageSmoothingEnabled = composite < 4;
    if (bitmaps) {
      const useSmall =
        bitmaps.small !== undefined &&
        composite < SMALL_BITMAP_SCALE &&
        Math.max(active.width, active.height) > QUARTER_THRESHOLD;
      // Both bitmaps stretch to the ORIGINAL image dims inside the transform.
      context.drawImage(useSmall ? bitmaps.small! : bitmaps.full, 0, 0, active.width, active.height);
    } else {
      context.fillStyle = "rgba(128, 128, 128, 0.18)";
      context.fillRect(0, 0, active.width, active.height);
      context.strokeStyle = "rgba(160, 160, 160, 0.4)";
      context.strokeRect(0, 0, active.width, active.height);
    }

    // Crop overlay in image space: darken everything outside the pending
    // rectangle (live drag or the apply-pending draft).
    const pendingCrop = isActive ? store.cropDraft() ?? (cropDrag ? cropDragRect() : null) : null;
    if (pendingCrop) {
      context.beginPath();
      context.rect(visible.x, visible.y, visible.w, visible.h);
      context.rect(pendingCrop.x, pendingCrop.y, pendingCrop.w, pendingCrop.h);
      context.fillStyle = "rgba(0, 0, 0, 0.45)";
      context.fill("evenodd");
      context.strokeStyle = ACCENT;
      context.lineWidth = 1.5 / composite;
      context.setLineDash([5 / composite, 4 / composite]);
      context.strokeRect(pendingCrop.x, pendingCrop.y, pendingCrop.w, pendingCrop.h);
      context.setLineDash([]);
    }
    context.restore();

    // Screen-space overlays: labels, padlocks, rubber band, handles.
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    const transform = (p: Point) => imageToScreen(currentView, active, p);
    if (isActive && store.boardSelected() && !active.locked) {
      const rect = visibleImageRect(active);
      const corners = [{ x: rect.x, y: rect.y }, { x: rect.x + rect.w, y: rect.y }, { x: rect.x + rect.w, y: rect.y + rect.h }, { x: rect.x, y: rect.y + rect.h }].map(transform);
      context.strokeStyle = ACCENT; context.lineWidth = 1.5;
      context.beginPath(); context.moveTo(corners[0].x, corners[0].y);
      for (const point of corners.slice(1)) context.lineTo(point.x, point.y);
      context.closePath(); context.stroke();
    }
    }
    // Markings form a scene overlay independent of all picture transforms.
    if (store.showComponents()) {
      setSceneTransform(context, currentView, dpr);
      const selection = store.selectedIds();
      for (const component of sceneComponents()) {
        drawShape(context, component.shape, colorOf(component), {
          hovered: hoverId() === component.id,
          selected: selection[0] === component.id,
          coSelected: selection.length > 1 && selection.includes(component.id),
          scale: currentView.scale, dashed: component.locked,
        });
      }
      for (const preview of previewShapes) {
        drawShape(context, preview, ACCENT, {
          hovered: false, selected: false, scale: currentView.scale, dashed: draft.kind === "polygon",
        });
      }
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      const transform = (point: Point) => boardToScreen(currentView, point);
      if (draft.kind === "rubber") {
        // Shift+drag add-to-selection band; the scene rect as it appears on
        // screen (still axis-aligned: the view only turns by quarter turns).
        const band = geo.normalizeRect(draft.anchor, draft.current);
        const onScreen = screenBounds([
          { x: band.x, y: band.y },
          { x: band.x + band.w, y: band.y },
          { x: band.x + band.w, y: band.y + band.h },
          { x: band.x, y: band.y + band.h },
        ].map(transform));
        context.fillStyle = withAlpha(ACCENT, 0.08);
        context.fillRect(onScreen.x, onScreen.y, onScreen.w, onScreen.h);
        context.strokeStyle = withAlpha(ACCENT, 0.9); context.lineWidth = 1;
        context.setLineDash([4, 3]);
        context.strokeRect(onScreen.x, onScreen.y, onScreen.w, onScreen.h);
        context.setLineDash([]);
      }
      for (const component of sceneComponents()) {
        drawLabel(context, component, colorOf(component), transform);
        if (component.locked) drawPadlock(context, component.shape, transform);
      }
      const selected = sceneComponents().find((component) => component.id === store.selectedId());
      if (selection.length === 1 && selected && !selected.locked) drawHandles(context, selected.shape, transform);
    } else if (previewShapes.length > 0) {
      setSceneTransform(context, currentView, dpr);
      for (const preview of previewShapes) {
        drawShape(context, preview, ACCENT, {
          hovered: false, selected: false, scale: currentView.scale, dashed: draft.kind === "polygon",
        });
      }
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    // In-progress polygon draft, zone-style (visual-editor parity): every
    // placed segment plus the rubber band to the cursor, a translucent fill
    // preview of the closed ring, and a dot on each placed vertex — drawn in
    // its own pass so it shows whether or not markings are visible.
    if (draft.kind === "polygon" && draft.points.length > 0) {
      setSceneTransform(context, currentView, dpr);
      context.beginPath();
      [...draft.points, draft.cursor].forEach((q, i) => (i ? context.lineTo(q.x, q.y) : context.moveTo(q.x, q.y)));
      context.closePath();
      context.fillStyle = withAlpha(ACCENT, 0.22);
      context.fill();
      context.strokeStyle = withAlpha(ACCENT, 0.9);
      context.lineWidth = 1.5 / currentView.scale;
      context.setLineDash([5 / currentView.scale, 4 / currentView.scale]);
      context.stroke();
      context.setLineDash([]);
      context.fillStyle = withAlpha(ACCENT, 0.9);
      for (const q of draft.points) {
        context.beginPath();
        context.arc(q.x, q.y, 3.5 / currentView.scale, 0, Math.PI * 2);
        context.fill();
      }
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    // Pending paste ghost: the copied marking rides the cursor translucent
    // (centered on it) until a click commits or Escape cancels.
    const pending = store.pendingPlacement();
    const ghostAt = ghostCursor();
    if (pending && ghostAt) {
      const box = geo.bbox(pending.shape);
      setSceneTransform(context, currentView, dpr);
      context.globalAlpha = 0.55;
      drawShape(context, geo.moveShape(pending.shape, ghostAt.x - (box.x + box.w / 2), ghostAt.y - (box.y + box.h / 2)), colorOf(pending), {
        hovered: false, selected: false, scale: currentView.scale, dashed: true,
      });
      context.globalAlpha = 1;
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  };

  const colorOf = (component: Component): string =>
    store.typeById(component.typeId)?.color ?? "#8a8a8a";

  const frame = () => {
    raf = 0;
    // Idle: stop the loop. markDirty() re-arms it on the next change.
    if (!dirty) return;
    dirty = false;
    draw();
    if (dirty && !raf) raf = requestAnimationFrame(frame);
  };

  const resize = (entries?: ResizeObserverEntry[]) => {
    if (!wrap || !canvas) return;
    const rect = wrap.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const next = { width: rect.width, height: rect.height };
    // Prefer the observer's device-pixel box (already snapped, no fractional
    // drift); the direct on-mount call has no entries and derives it instead.
    // The array can be empty per spec, hence the length guard.
    const box = entries?.[0]?.devicePixelContentBoxSize;
    const w = box?.length ? box[0].inlineSize : Math.max(1, Math.round(rect.width * dpr));
    const h = box?.length ? box[0].blockSize : Math.max(1, Math.round(rect.height * dpr));
    const previous = size();
    // Assigning canvas.width/height clears the bitmap even when the value is
    // unchanged, so a fully unchanged tick must skip every write and the
    // repaint entirely (no-op resizes must not blank the canvas).
    if (previous.width === next.width && previous.height === next.height && canvas.width === w && canvas.height === h) return;
    if (previous.width !== next.width || previous.height !== next.height) {
      setSize(next);
      store.setViewport(next);
    }
    // A fractional CSS change can round to the same device pixels; the
    // bitmap is only cleared (and only needs the synchronous repaint below)
    // when the backing store actually changes.
    if (canvas.width === w && canvas.height === h) return;
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    // ResizeObserver fires after layout but BEFORE paint; leaving the
    // repaint to the frame loop would composite the just-cleared bitmap as a
    // blank frame on every resize tick (the sidebar-resize flicker). Paint
    // synchronously here - after the signal writes above (setSize runs the
    // fit effect, which may arm a frame via markDirty) - and drop any frame
    // this repaint supersedes.
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    dirty = false;
    draw();
  };

  let fittedScene = "";
  /** The tab (session:tabId) the last fit or restore below ran for. */
  let fittedTab: string | undefined;
  const fitIfNewBoard = () => {
    const images = store.sceneBoards();
    const viewport = size();
    if (viewport.width === 0 || viewport.height === 0) return;
    const identity = sceneIdentity();
    const key = identity + ":" + images.map((image) => image.id).join(",");
    if (!images.length && !sceneComponents().length) {
      // Nothing to fit. Zoom and pan carry over from the tab being left, as
      // they always did, but a tab keeps its own orientation: upright when
      // it is first seen - never the orientation of the tab being left - and
      // its own again on every later visit. Only entering the tab acts (the
      // scene key alone cannot tell a revisit from a resize), and the view
      // is read untracked: this effect must not follow zoom, pan or turns.
      if (identity !== fittedTab) {
        const orientation = initializedTabs.has(identity) ? tabViews.get(identity)?.orientation ?? UPRIGHT : UPRIGHT;
        untrack(() => {
          if (!sameOrientation(store.view().orientation, orientation)) store.setView({ ...store.view(), orientation });
        });
      }
      // Without pictures the view is no longer a scene's: the next picture
      // fits afresh instead of resuming it.
      sceneTabs.delete(identity);
      initializedTabs.add(identity);
      untrack(() => tabViews.set(identity, store.view()));
      fittedTab = identity;
      fittedScene = key;
      return;
    }
    // A scene seen with its pictures keeps its view: returning to the tab
    // resumes the zoom/pan/orientation it was left in, and so does a change
    // of its picture set (adding one never disturbs the user's zoom).
    if (fittedScene === key) return;
    fittedScene = key;
    fittedTab = identity;
    // Anything else fits fresh: a first visit, or the first pictures of a
    // tab seen so far only without any - unless its own last pictures return
    // (Undo after deleting them), which resumes the view they had. Upright,
    // unless the tab was visited and has an orientation of its own; never in
    // the orientation of the tab being left.
    const resumed = sceneTabs.has(identity) || sceneKeys.get(identity) === key;
    const saved = resumed ? tabViews.get(identity) : undefined;
    store.setView(saved ?? fitScene(viewport, images, initializedTabs.has(identity) ? store.view().orientation : UPRIGHT, undefined, sceneComponents()));
    initializedTabs.add(identity);
    sceneTabs.add(identity);
    sceneKeys.set(identity, key);
    tabViews.set(identity, store.view());
  };

  onMount(() => {
    // jsdom has no ResizeObserver; resize once and stay render-safe there.
    // The observer hands its entries to resize() so the backing store can
    // snap to devicePixelContentBoxSize instead of css × dpr.
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    observer?.observe(wrap!);
    // The direct call has no entries (fallback sizing) and paints once,
    // synchronously; later invalidations go through markDirty's frame loop.
    resize();
    onCleanup(() => {
      observer?.disconnect();
      if (raf) cancelAnimationFrame(raf);
    });
  });

  createEffect(() => {
    void doc();
    void view();
    void store.selectedId();
    void store.boardSelected();
    void hoverId();
    void cropDragRect();
    void store.cropDraft();
    markDirty();
  });

  createEffect(() => {
    void size();
    fitIfNewBoard();
  });

  createEffect(() => {
    void store.sceneBoards();
    fitIfNewBoard();
  });

  // Keep exactly the active scene's decoded images; pending reads are deduplicated.
  createEffect(() => {
    const images = store.sceneBoards();
    const hashes = new Set(images.map((image) => image.assetHash));
    for (const [hash, bitmap] of bitmapCache) {
      if (!hashes.has(hash)) { bitmap.full.close(); bitmap.small?.close(); bitmapCache.delete(hash); }
    }
    for (const image of images) {
      const hash = image.assetHash;
      if (bitmapCache.has(hash) || loading.has(hash)) continue;
      loading.add(hash);
      void (async () => {
        let full: ImageBitmap | undefined, small: ImageBitmap | undefined;
        try {
          const buffer = await assetRead(hash);
          if (disposed || typeof createImageBitmap !== "function") return;
          full = await createImageBitmap(new Blob([buffer]));
          if (Math.max(image.width, image.height) > QUARTER_THRESHOLD) {
            const quarter = document.createElement("canvas");
            quarter.width = Math.max(1, Math.round(full.width / 4));
            quarter.height = Math.max(1, Math.round(full.height / 4));
            const context = quarter.getContext("2d");
            if (context) { context.drawImage(full, 0, 0, quarter.width, quarter.height); small = await createImageBitmap(quarter); }
          }
          if (!disposed && store.sceneBoards().some((entry) => entry.assetHash === hash)) {
            bitmapCache.set(hash, { full, small }); full = undefined; small = undefined; markDirty();
          }
        } catch { /* Keep the neutral image placeholder on decode/read failure. */ }
        finally { loading.delete(hash); full?.close(); small?.close(); }
      })();
    }
    markDirty();
  });

  createEffect(() => {
    if (draft.kind !== "none" || cropDrag) return;
    setCursor(baselineCursor());
  });

  /** Cursor without any hover/drag context: per-tool baseline. */
  const baselineCursor = () =>
    store.tool() === "pan" ? "grab" : store.tool() === "select" ? "default" : "crosshair";

  /** Screen px → scene px ("board" here means scene: hit tests and drafts
   * work in scene coordinates). Undoes the view - orientation, scale and
   * offset - so drawing and selecting land where the pointer is in any
   * orientation. */
  const localPoint = (event: PointerEvent | WheelEvent | MouseEvent): { board: Point; screen: Point } => {
    const rect = canvas!.getBoundingClientRect();
    const screen = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    return { screen, board: screenToBoard(view(), screen) };
  };

  const world = (): controller.World => {
    const currentView = view();
    const show = store.showComponents();
    return {
      tool: store.tool(),
      components: show ? boardComponents() : [],
      selectedId: show ? store.selectedId() : null,
      selectedIds: show ? store.selectedIds() : [],
      scale: compositeScale(),
      view: currentView,
      spaceDown: spaceDown(),
      imageToScreen: (p) => boardToScreen(currentView, p),
    };
  };

  const apply = (commands: controller.Command[]) => {
    for (const command of commands) {
      if (command.type === "select") {
        store.setSelectedId(command.id);
        // Clicking a component clears board selection; an empty-canvas click
        // with the select tool selects the board picture instead.
        if (command.id !== null) store.setBoardSelected(false);
        else if (store.tool() === "select") store.setBoardSelected(false);
      } else if (command.type === "selectToggle") {
        store.toggleSelected(command.id);
      } else if (command.type === "selectMany") {
        store.selectMany(command.ids);
      } else if (command.type === "updateShapes") {
        store.updateComponentShapes(command.patches);
      } else if (command.type === "view") store.setView(command.view);
      else if (command.type === "cursor") setCursor(command.cursor);
      else if (command.type === "updateShape") store.updateComponent(command.id, { shape: command.shape });
      else if (command.type === "add") {
        store.setShowComponents(true);
        const active = board();
        const current = doc();
        if (!current) continue;
        const type = store.typeById(store.drawTypeId()) ?? current.types.find((t) => t.id === UNASSIGNED_TYPE_ID)!;
        const id = store.addComponent({
          boardId: active?.id ?? "",
          typeId: type.id,
          shape: command.shape,
          refdes: nextRefdes(type.prefix, current.components),
        });
        store.setTool("select");
        store.setSelectedId(id);
      }
    }
  };

  /** Clamps a crop rectangle into the currently visible image region. */
  const clampCropRect = (rect: { x: number; y: number; w: number; h: number }) => {
    const visible = visibleImageRect(board()!);
    const x1 = Math.max(visible.x, Math.min(rect.x, visible.x + visible.w));
    const y1 = Math.max(visible.y, Math.min(rect.y, visible.y + visible.h));
    const x2 = Math.max(visible.x, Math.min(rect.x + rect.w, visible.x + visible.w));
    const y2 = Math.max(visible.y, Math.min(rect.y + rect.h, visible.y + visible.h));
    return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
  };

  const onPointerDown = (event: PointerEvent) => {
    canvas?.focus();
    setMenu(null);
    const point = localPoint(event);
    // A pending paste ghost is modal: any plain left click places the copy
    // with its center at the cursor (Escape cancels). Pan gestures — Space
    // drag, middle button, the pan tool — still work while pending.
    if (store.pendingPlacement() && event.button === 0 && !spaceDown() && store.tool() !== "pan") {
      store.commitComponentPlacement(point.board);
      setGhostCursor(null);
      setCursor(baselineCursor());
      setHoverSummary(null);
      markDirty();
      return;
    }
    if (event.button === 0 && !spaceDown() && store.tool() !== "pan" && draft.kind === "none") {
      const hit = hitSceneImage(store.sceneBoards(), point.board);
      const componentHit = store.showComponents()
        ? [...sceneComponents()].reverse().find((component) => geo.shapeHit(component.shape, point.board, controller.HIT_TOLERANCE / compositeScale()))
        : undefined;
      // A selected component's resize handles retain priority over image dragging.
      const nearHandle = store.showComponents() ? controller.handleHit(world(), point.screen) : null;
      // Shift belongs to the multi-selection (toggle-click / rubber band): it
      // never selects or moves the board picture.
      if (store.tool() === "select" && !componentHit && !nearHandle && !event.shiftKey) {
        store.setSelectedId(null); store.setBoardSelected(Boolean(hit));
        if (!hit) { markDirty(); return; }
        if (hit.id !== board()?.id) store.activateBoard(hit.id);
        store.setBoardSelected(true);
        if (!hit.locked) {
          const origin = { x: hit.sceneX ?? 0, y: hit.sceneY ?? 0 };
          imageDrag = { id: hit.id, start: point.board, origin, current: origin };
          canvas?.setPointerCapture(event.pointerId); setCursor("move");
        }
        setHoverId(null); setTooltip(null); markDirty(); return;
      }
      if (store.tool() === "crop") {
        if (!hit) return;
        if (hit.id !== board()?.id) store.activateBoard(hit.id);
        store.setSelectedId(null); store.setBoardSelected(true);
      }
    }
    // Crop tool: left-drag defines the new crop rect in image px. Panning
    // (middle button / Space) still wins over cropping.
    if (store.tool() === "crop" && event.button === 0 && !spaceDown() && board()) {
      const local = displayToImage(board()!, point.board);
      cropDrag = { anchor: local, current: local };
      setCropDragRect(null);
      store.setCropDraft(null);
      canvas?.setPointerCapture(event.pointerId);
      setHoverId(null);
      setTooltip(null);
      markDirty();
      return;
    }
    const step = controller.pointerDown(draft, {
      boardPoint: point.board,
      screenPoint: point.screen,
      button: event.button,
      shift: event.shiftKey,
    }, world());
    draft = step.draft;
    apply(step.commands);
    if (draft.kind !== "none") {
      canvas?.setPointerCapture(event.pointerId);
      setHoverId(null);
      setTooltip(null);
    }
    previewShapes = [];
    markDirty();
  };

  /** Hover lookup at a scene point (no active drag): topmost component hit,
   * the one-line status-bar summary, and the Select-tool cursor - a handle of
   * the selected unlocked shape wins with its direction cursor, then an
   * unlocked component or picture reads "move", a locked component
   * "not-allowed", and a locked picture falls through to the tool baseline
   * (a locked backdrop is passive and must not read as forbidden), otherwise
   * the tool baseline. */
  const hoverState = (point: { board: Point; screen: Point }): {
    component?: Component;
    summary: string | null;
    cursor: string;
  } => {
    const component = store.showComponents()
      ? [...sceneComponents()].reverse().find((entry) =>
          geo.shapeHit(entry.shape, point.board, controller.HIT_TOLERANCE / view().scale))
      : undefined;
    const picture = component ? undefined : hitSceneImage(store.sceneBoards(), point.board);
    let cursor = baselineCursor();
    if (store.tool() === "select") {
      const handle = controller.handleHit(world(), point.screen);
      if (handle) {
        cursor = handle.kind === "rectResize" || handle.kind === "ellipseResize"
          ? controller.cursorForHandle(handle.handle, view().orientation)
          : "move";
      } else if (component) {
        cursor = component.locked ? "not-allowed" : "move";
      } else if (picture && !picture.locked) {
        // Unlocked pictures drag, so they read "move". A locked backdrop
        // image stays a passive reference: hover keeps the tool baseline
        // cursor instead of the forbidding "not-allowed".
        cursor = "move";
      }
    }
    const summary = component
      ? [component.refdes, typeChip(component).name, component.partNumber || withOhms(typeChip(component).name, component.value) || component.marking]
          .filter(Boolean)
          .join(" · ")
      : picture?.name ?? null;
    return { component, summary, cursor };
  };

  const onPointerMove = (event: PointerEvent) => {
    const point = localPoint(event);
    if (imageDrag) {
      // Scene-space deltas: the picture follows the pointer in any orientation.
      imageDrag.current = { x: imageDrag.origin.x + point.board.x - imageDrag.start.x, y: imageDrag.origin.y + point.board.y - imageDrag.start.y };
      markDirty(); return;
    }
    if (cropDrag) {
      if (!board()) return;
      cropDrag.current = displayToImage(board()!, point.board);
      const rect = geo.normalizeRect(cropDrag.anchor, cropDrag.current);
      setCropDragRect(clampCropRect(rect));
      markDirty();
      return;
    }
    if (draft.kind === "none") {
      // Pending paste ghost: track the cursor, hint in the status bar, and
      // suppress hover feedback — every interaction is about placing.
      if (store.pendingPlacement()) {
        setGhostCursor(point.board);
        setCursor("copy");
        setHoverId(null);
        setTooltip(null);
        setHoverSummary("Click to place the pasted component — Escape cancels");
        markDirty();
        return;
      }
      const hover = hoverState(point);
      setHoverId(hover.component?.id ?? null);
      setTooltip(hover.component ? { x: event.clientX, y: event.clientY, component: hover.component } : null);
      setHoverSummary(hover.summary);
      setCursor(hover.cursor);
      markDirty();
      return;
    }
    const step = controller.pointerMove(draft, {
      boardPoint: point.board,
      screenPoint: point.screen,
      button: event.button,
      shift: event.shiftKey,
    }, world());
    draft = step.draft;
    previewShapes = step.previews ?? (step.preview ? [step.preview] : []);
    apply(step.commands);
    if (draft.kind === "rect" || draft.kind === "ellipse") {
      const box = previewShapes[0] ? geo.bbox(previewShapes[0]) : null;
      if (box) {
        setReadout({
          x: event.clientX + 16,
          y: event.clientY + 16,
          text: `${Math.round(box.w)} × ${Math.round(box.h)} px`,
        });
      }
    }
    markDirty();
  };

  const onPointerUp = (event: PointerEvent) => {
    if (imageDrag) {
      const drag = imageDrag; imageDrag = null;
      if (drag.current.x !== drag.origin.x || drag.current.y !== drag.origin.y) store.updateBoard(drag.id, { sceneX: drag.current.x, sceneY: drag.current.y });
      setCursor("default"); markDirty(); return;
    }
    if (cropDrag) {
      const rect = cropDragRect();
      cropDrag = null;
      if (rect && rect.w >= MIN_CROP_SIZE && rect.h >= MIN_CROP_SIZE) {
        // One store write per gesture: the rect becomes the pending draft,
        // confirmed separately via applyCrop()/cancelCrop().
        setCropDragRect(null);
        store.setCropDraft(rect);
      } else {
        setCropDragRect(null);
      }
      markDirty();
      return;
    }
    if (draft.kind === "none") return;
    const point = localPoint(event);
    const step = controller.pointerUp(draft, {
      boardPoint: point.board,
      screenPoint: point.screen,
      button: event.button,
      shift: event.shiftKey,
    }, world());
    // Adopt the step's draft: every drag gesture ends here, but a click-driven
    // polygon draft survives pointer-up until Enter/double-click commits it.
    draft = step.draft;
    previewShapes = [];
    setReadout(null);
    apply(step.commands);
    markDirty();
  };

  const closeDraftPolygon = () => {
    const step = controller.closePolygon(draft);
    if (step.draft.kind === "none" && draft.kind === "polygon") {
      draft = step.draft;
      previewShapes = [];
      apply(step.commands);
      markDirty();
    }
  };

  const zoomKeys = (event: KeyboardEvent) => {
    const viewport = size();
    if (viewport.width === 0) return false;
    // Zoom/fit work against the DISPLAYED (transformed) board size.
    if (event.key === "0") {
      store.setView(fitScene(viewport, store.sceneBoards(), view().orientation, undefined, sceneComponents()));
      return true;
    }
    if (event.key === "1") {
      store.setView(scaleTo100(view(), viewport, fitScale()));
      return true;
    }
    if (event.key === "+" || event.key === "=") {
      store.setView(zoomAtPoint(view(), { x: viewport.width / 2, y: viewport.height / 2 }, WHEEL_ZOOM_FACTOR, fitScale()));
      return true;
    }
    if (event.key === "-" || event.key === "_") {
      store.setView(zoomAtPoint(view(), { x: viewport.width / 2, y: viewport.height / 2 }, 1 / WHEEL_ZOOM_FACTOR, fitScale()));
      return true;
    }
    return false;
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey) {
      const key = event.key.toLowerCase();
      if (key === "z" || key === "y") {
        event.preventDefault();
        imageDrag = null; cropDrag = null; draft = controller.none; previewShapes = []; setCropDragRect(null);
        if (key === "y" || event.shiftKey) store.redo(); else store.undo();
        markDirty();
      } else if (key === "d") {
        event.preventDefault();
        const id = store.selectedId();
        if (id) store.duplicateComponent(id);
      } else if (key === "c") {
        // Copy the selected marking to the app-internal clipboard (Ctrl+V
        // pastes it through the PropertiesPanel arbiter, which lets the OS
        // clipboard image win first). Copying is read-only: allowed while
        // locked.
        if (store.copyComponent(store.selectedId())) event.preventDefault();
      }
      return; // Ctrl+S and other shortcuts are handled globally.
    }
    if (event.key === " ") {
      event.preventDefault();
      setSpaceDown(true);
      return;
    }
    // Shift + R/L/H/V turns or flips the view, never the scene content, and
    // never falls through to the plain letter's tool or ghost shortcut. A
    // gesture in progress keeps its view: a drag's scene anchor and the pan
    // draft's view snapshot must keep matching the view they started in. A
    // click-driven polygon draft only stores scene points, so it may turn.
    const turnOp = event.shiftKey && !event.altKey ? VIEW_TURN_KEYS[event.key.toLowerCase()] : undefined;
    if (turnOp) {
      event.preventDefault();
      if ((draft.kind === "none" || draft.kind === "polygon") && !imageDrag && !cropDrag) store.turnView(turnOp);
      return;
    }
    const tools: Record<string, Tool> = {
      v: "select",
      r: "rect",
      e: "ellipse",
      s: "square",
      o: "circle",
      p: "polygon",
      h: "pan",
      c: "crop",
    };
    // A pending paste ghost is modal: R rotates it 90° clockwise about its
    // own center, so it keeps riding the cursor at the same spot.
    if (store.pendingPlacement() && event.key.toLowerCase() === "r") {
      event.preventDefault();
      store.rotatePendingPlacement();
      markDirty();
      return;
    }
    const tool = tools[event.key.toLowerCase()];
    if (tool) {
      // R with a selection rotates every unlocked member 90° clockwise
      // (one mutate, one undo entry) instead of switching to the rect tool;
      // a locked-only selection is read-only, so R is a no-op there.
      if (event.key.toLowerCase() === "r" && store.selectedIds().length > 0) {
        const selected = sceneComponents().filter((component) =>
          store.selectedIds().includes(component.id) && !component.locked);
        if (selected.length === 0) return;
        event.preventDefault();
        store.updateComponentShapes(selected.map((component) => ({
          id: component.id,
          shape: geo.rotateShape(component.shape, "cw"),
        })));
        return;
      }
      store.setTool(tool);
      return;
    }
    if (draft.kind === "polygon" && (event.key === "Enter" || event.key === "Backspace" || event.key === "Escape")) {
      event.preventDefault();
      const step = controller.keyDown(draft, event.key, world());
      draft = step.draft;
      apply(step.commands);
      // Escape discards the polygon and leaves the tool (Enter commits and
      // applies already returns to Select; Backspace keeps drawing).
      if (event.key === "Escape") store.setTool("select");
      markDirty();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      // Every discard below lands on Select: a canceled placement or gesture
      // must not leave a drawing/crop tool armed (mirrors the commit path,
      // which returns to Select after adding the shape).
      if (store.pendingPlacement()) {
        store.cancelComponentPlacement();
        setGhostCursor(null);
        setCursor(baselineCursor());
        setHoverSummary(null);
        store.setTool("select");
        markDirty();
        return;
      }
      if (imageDrag) { imageDrag = null; setCursor("default"); markDirty(); return; }
      if (cropDrag) {
        // A crop drag in progress: discard it without committing a draft.
        cropDrag = null;
        setCropDragRect(null);
        store.setTool("select");
        markDirty();
        return;
      }
      if (store.cropDraft()) {
        store.cancelCrop();
        store.setTool("select");
        markDirty();
        return;
      }
      const step = controller.keyDown(draft, event.key, world());
      draft = step.draft;
      apply(step.commands);
      // Escape also clears the board-picture selection (after apply, which
      // may have re-selected the board for an emptied component selection).
      if (store.boardSelected()) store.setBoardSelected(false);
      if (store.tool() !== "select") store.setTool("select");
      markDirty();
      return;
    }
    if ((event.key === "Delete" || event.key === "Backspace") && draft.kind === "none") {
      event.preventDefault();
      const ids = store.selectedIds();
      if (ids.length > 0) store.deleteComponents(ids);
      return;
    }
    if (event.key.startsWith("Arrow") && draft.kind === "none") {
      const movable = sceneComponents().filter((component) =>
        store.selectedIds().includes(component.id) && !component.locked);
      if (movable.length === 0) return;
      event.preventDefault();
      const distance = event.shiftKey ? 10 : 1;
      // The arrow's direction on screen, as a direction in the scene.
      const direction = screenDirectionToBoard(
        view(),
        event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0,
        event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0,
      );
      const dx = direction.x * distance;
      const dy = direction.y * distance;
      store.updateComponentShapes(movable.map((component) => ({ id: component.id, shape: geo.moveShape(component.shape, dx, dy) })));
      return;
    }
    if (zoomKeys(event)) event.preventDefault();
  };

  const onKeyUp = (event: KeyboardEvent) => {
    if (event.key === " ") setSpaceDown(false);
  };

  const onWheel = (event: WheelEvent) => {
    const viewport = size();
    event.preventDefault();
    event.stopPropagation();
    if (viewport.width === 0) return;
    const point = localPoint(event);
    const factor = event.deltaY < 0 ? WHEEL_ZOOM_FACTOR : 1 / WHEEL_ZOOM_FACTOR;
    store.setView(zoomAtPoint(view(), point.screen, factor, fitScale()));
  };

  /** The Align submenu for a multi-selection: Vertical shares X (left /
   * center / right edges), Horizontal shares Y (top / center / bottom) —
   * everything moves to the FIRST selected element. Disabled when no
   * non-reference member can move. */
  const alignMenuItem = (selection: string[], components: Component[]): MenuItem => {
    const movable = selection.some((id, index) =>
      index > 0 && !components.find((component) => component.id === id)?.locked);
    return {
      label: "Align",
      disabled: !movable,
      reason: "No unlocked elements to align",
      children: [
        {
          label: "Vertical",
          children: [
            { label: "Left", run: () => store.alignSelected("left") },
            { label: "Center", run: () => store.alignSelected("hcenter") },
            { label: "Right", run: () => store.alignSelected("right") },
          ],
        },
        {
          label: "Horizontal",
          children: [
            { label: "Top", run: () => store.alignSelected("top") },
            { label: "Center", run: () => store.alignSelected("vcenter") },
            { label: "Bottom", run: () => store.alignSelected("bottom") },
          ],
        },
      ],
    };
  };

  /** The Match size submenu for a multi-selection: every other member takes
   * the FIRST selected element's extents (rect/square: width & height;
   * ellipse/circle: the matching radii), resized about each member's own
   * center. Rectangles/squares match only rectangles/squares, circles/
   * ellipses only circles/ellipses; polygons and mixed selections cannot. */
  const matchSizeMenuItem = (selection: string[], components: Component[]): MenuItem => {
    const members = selection
      .map((id) => components.find((component) => component.id === id))
      .filter((component): component is Component => Boolean(component));
    const kinds = members.map((member) => geo.shapeKind(member.shape));
    // A polygon anywhere rules matching out first; then rect/ellipse mixing;
    // finally every other member being locked.
    const hasPolygon = kinds.includes("polygon");
    const uniform = kinds.length > 0 && kinds.every((kind) => kind === kinds[0]);
    const resizable = selection.some((id, index) =>
      index > 0 && !components.find((component) => component.id === id)?.locked);
    const reason = hasPolygon
      ? "Polygons cannot match sizes"
      : !uniform
        ? "Selection mixes rectangles and ellipses"
        : "No unlocked elements to resize";
    return {
      label: "Match size",
      disabled: hasPolygon || !uniform || !resizable,
      reason,
      children: [
        { label: "Both", run: () => store.matchSelectedSizes("both") },
        { label: "Width", run: () => store.matchSelectedSizes("width") },
        { label: "Height", run: () => store.matchSelectedSizes("height") },
      ],
    };
  };

  const menuItems = (): MenuItem[] => {
    const point = menu();
    const components = store.showComponents() ? boardComponents() : [];
    if (!point) return [];
    const hit = [...components].reverse().find((component) => geo.shapeHit(component.shape, localBoardPoint(point), controller.HIT_TOLERANCE / compositeScale()));
    // Only scene members count: stale ids (deleted / other tab) never enable
    // the multi-selection actions.
    const selection = store.selectedIds().filter((id) => components.some((component) => component.id === id));
    const multi = selection.length >= 2;
    if (hit && multi && selection.includes(hit.id)) {
      // Right-clicking a member of the multi-selection: selection menu.
      const anyMovable = selection.some((id) => !components.find((component) => component.id === id)?.locked);
      return [
        alignMenuItem(selection, components),
        matchSizeMenuItem(selection, components),
        {
          label: "Delete selected",
          shortcut: "Del",
          disabled: !anyMovable,
          reason: "All selected elements are locked",
          run: () => store.deleteComponents(selection),
        },
      ];
    }
    if (hit) {
      const selected = store.selectedId() === hit.id;
      const items: MenuItem[] = [
        { label: "Copy", shortcut: "Ctrl+C", run: () => store.copyComponent(hit.id) },
        { label: "Duplicate", shortcut: "Ctrl+D", run: () => store.duplicateComponent(hit.id) },
        {
          label: "Rotate 90° CW",
          disabled: hit.locked,
          reason: "Component is locked",
          run: () => store.updateComponent(hit.id, { shape: geo.rotateShape(hit.shape, "cw") }),
        },
        {
          label: "Rotate 90° CCW",
          disabled: hit.locked,
          reason: "Component is locked",
          run: () => store.updateComponent(hit.id, { shape: geo.rotateShape(hit.shape, "ccw") }),
        },
        {
          label: hit.locked ? "Unlock" : "Lock",
          run: () => store.updateComponent(hit.id, { locked: !hit.locked }),
        },
        { label: "Bring to front", run: () => store.bringToFront(hit.id), disabled: hit.locked, reason: "Component is locked" },
        { label: "Send to back", run: () => store.sendToBack(hit.id), disabled: hit.locked, reason: "Component is locked" },
        {
          label: "Paste",
          shortcut: "Ctrl+V",
          disabled: !store.canPasteComponent(),
          reason: "Copy a component first",
          run: () => store.armComponentPaste(),
        },
      ];
      if (!selected) items.unshift({ label: "Select", run: () => store.setSelectedId(hit.id) });
      items.push({
        label: "Delete",
        shortcut: "Del",
        disabled: hit.locked,
        reason: "Component is locked",
        run: () => store.deleteComponent(hit.id),
      });
      return items;
    }
    const canvasItems: MenuItem[] = [
      { label: "Add board image…", run: props.onAddBoard },
      {
        label: "Paste",
        shortcut: "Ctrl+V",
        disabled: !store.canPasteComponent(),
        reason: "Copy a component first",
        run: () => store.armComponentPaste(),
      },
      { label: "Fit to view", shortcut: "0", run: () => size().width && store.setView(fitScene(size(), store.sceneBoards(), view().orientation, undefined, sceneComponents())) },
      { label: "Zoom 100%", shortcut: "1", run: () => size().width && store.setView(scaleTo100(view(), size(), fitScale())) },
      {
        label: "View orientation",
        children: orientationMenuItems({
          turn: (op) => store.turnView(op),
          reset: () => store.resetViewOrientation(),
          upright: isUpright(view().orientation),
        }),
      },
    ];
    // Right-clicking a picture (no component under it): offer the picture's
    // own stacking commands. hitSceneImage honors crop/rotations and returns
    // the topmost picture, matching what the user sees at that point.
    const picture = hitSceneImage(store.sceneBoards(), localBoardPoint(point));
    if (picture && !multi)
      canvasItems.push(
        {
          label: `Bring "${picture.name}" to front`,
          disabled: picture.locked,
          reason: "Picture is locked",
          run: () => store.bringBoardToFront(picture.id),
        },
        {
          label: `Send "${picture.name}" to back`,
          disabled: picture.locked,
          reason: "Picture is locked",
          run: () => store.sendBoardToBack(picture.id),
        },
      );
    return multi
      ? [alignMenuItem(selection, components), matchSizeMenuItem(selection, components), ...canvasItems]
      : canvasItems;
  };

  const localBoardPoint = (point: { x: number; y: number }): Point => {
    const rect = canvas?.getBoundingClientRect() ?? new DOMRect();
    const screen = { x: point.x - rect.left, y: point.y - rect.top };
    return screenToBoard(view(), screen);
  };

  /** Screen-space position for the crop Apply/Cancel chips: anchored at the
   * bottom-right corner of the pending rect, clamped into the canvas wrap. */
  const cropChipPosition = (rect: { x: number; y: number; w: number; h: number }) => {
    const active = board();
    const viewport = size();
    if (!active) return { left: 8, top: 8 };
    // The pending rect's bottom-right corner as seen on screen: a turned view
    // puts the image-space corner somewhere else.
    const onScreen = screenBounds([
      { x: rect.x, y: rect.y },
      { x: rect.x + rect.w, y: rect.y },
      { x: rect.x + rect.w, y: rect.y + rect.h },
      { x: rect.x, y: rect.y + rect.h },
    ].map((point) => imageToScreen(view(), active, point)));
    const corner = { x: onScreen.x + onScreen.w, y: onScreen.y + onScreen.h };
    return {
      left: Math.max(4, Math.min(corner.x - 8, viewport.width - 120)),
      top: Math.max(4, Math.min(corner.y + 6, viewport.height - 34)),
    };
  };

  /** Inline style of the crop chips. Called from the JSX so the position is
   * recomputed whenever the view (zoom, pan, turn) or the canvas size changes
   * under a pending crop, not only when the draft appears. */
  const cropChipStyle = (rect: { x: number; y: number; w: number; h: number }) => {
    const pos = cropChipPosition(rect);
    return { left: `${pos.left}px`, top: `${pos.top}px` };
  };

  const typeChip = (component: Component) => {
    const type = store.typeById(component.typeId);
    return { color: type?.color ?? "#8a8a8a", name: type?.name ?? "Unassigned" };
  };

  return (
    <div class="canvas-wrap" ref={wrap}>
      <canvas
        ref={canvas}
        role="application"
        aria-label="Board canvas: draw and edit component markings"
        tabIndex={0}
        style={{ cursor: cursor() }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => { imageDrag = null; cropDrag = null; draft = controller.none; previewShapes = []; setCropDragRect(null); setReadout(null); setHoverSummary(null); setCursor(baselineCursor()); markDirty(); }}
        onPointerLeave={() => {
          // Leaving the canvas drops every hover affordance; an active drag
          // (pointer capture) must keep its own cursor and state.
          if (draft.kind !== "none" || imageDrag || cropDrag) return;
          setHoverId(null);
          setTooltip(null);
          setHoverSummary(null);
          setCursor(baselineCursor());
          markDirty();
        }}
        onDblClick={() => closeDraftPolygon()}
        onWheel={onWheel}
        onKeyDown={onKeyDown}
        onKeyUp={onKeyUp}
        onContextMenu={(event) => {
          event.preventDefault();
          setMenu({ x: event.clientX, y: event.clientY });
        }}
      />
      <Show when={tooltip()} keyed>
        {(tip) => {
          const chip = typeChip(tip.component);
          const info = tip.component;
          return (
            <div
              class="canvas-tooltip"
              role="tooltip"
              style={{
                left: `${Math.min(tip.x + 14, window.innerWidth - 220)}px`,
                top: `${Math.min(tip.y + 14, window.innerHeight - 120)}px`,
              }}
            >
              <strong>{info.refdes}</strong>
              <span class="tip-type">
                <span class="tip-dot" style={{ background: chip.color }} aria-hidden="true" />
                {chip.name}
              </span>
              <span>{info.partNumber || withOhms(chip.name, info.value) || "-"}</span>
              <Show when={info.marking}>
                <span class="tip-marking">Marking: {info.marking}</span>
              </Show>
              <Show when={info.locked}>
                <span class="tip-locked">Locked</span>
              </Show>
            </div>
          );
        }}
      </Show>
      <Show when={readout()} keyed>
        {(item) => (
          <div class="canvas-readout" style={{ left: `${item.x}px`, top: `${item.y}px` }}>
            {item.text}
          </div>
        )}
      </Show>
      <Show when={store.cropDraft()} keyed>
        {(rect) => {
          const locked = board()?.locked ?? false;
          return (
            <div
              class="pl-crop-chips"
              style={cropChipStyle(rect)}
              data-testid="crop-chips"
            >
              <button
                class="pl-crop-apply"
                disabled={locked}
                title={locked ? "Picture is locked - unlock to crop" : "Apply the crop"}
                onClick={() => {
                  store.applyCrop();
                  markDirty();
                }}
              >
                <ActionIcon name="apply" />
                Apply crop
              </button>
              <button
                class="pl-crop-cancel"
                onClick={() => {
                  store.cancelCrop();
                  markDirty();
                }}
              >
                <ActionIcon name="cancel" />
                Cancel
              </button>
            </div>
          );
        }}
      </Show>
      <Show when={menu()} keyed>
        {(point) => (
          <ContextMenu
            x={point.x}
            y={point.y}
            items={menuItems()}
            onClose={() => setMenu(null)}
            restoreFocus={canvas ?? null}
          />
        )}
      </Show>
    </div>
  );
}

/** Screen-space axis-aligned bounds of already transformed points. */
function screenBounds(points: Point[]): { x: number; y: number; w: number; h: number } {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** ctx transform for drawing in scene px: the view's orientation, scale and
 * offset, multiplied by the device pixel ratio. */
function setSceneTransform(context: CanvasRenderingContext2D, view: View, dpr: number): void {
  const matrix = viewMatrix(view);
  context.setTransform(dpr * matrix.a, dpr * matrix.b, dpr * matrix.c, dpr * matrix.d, dpr * matrix.e, dpr * matrix.f);
}

function drawShape(
  context: CanvasRenderingContext2D,
  shape: Shape,
  color: string,
  options: { hovered: boolean; selected: boolean; coSelected?: boolean; scale: number; dashed?: boolean },
): void {
  const alpha = options.hovered ? 0.32 : 0.22;
  context.fillStyle = withAlpha(color, alpha);
  context.strokeStyle = color;
  context.lineWidth = 1.5 / options.scale;
  context.setLineDash(options.dashed ? [4 / options.scale, 3 / options.scale] : []);
  context.beginPath();
  if ("rect" in shape) {
    context.rect(shape.rect.x, shape.rect.y, shape.rect.w, shape.rect.h);
  } else if ("ellipse" in shape) {
    context.ellipse(shape.ellipse.cx, shape.ellipse.cy, shape.ellipse.rx, shape.ellipse.ry, 0, 0, Math.PI * 2);
  } else {
    const points = shape.polygon.points;
    context.moveTo(points[0].x, points[0].y);
    for (const point of points.slice(1)) context.lineTo(point.x, point.y);
    context.closePath();
  }
  context.fill();
  context.stroke();
  const box = geo.bbox(shape);
  const pad = 2 / options.scale;
  if (options.selected) {
    context.strokeStyle = ACCENT;
    context.lineWidth = 1.5 / options.scale;
    context.setLineDash([]);
    context.strokeRect(box.x - pad, box.y - pad, box.w + pad * 2, box.h + pad * 2);
  } else if (options.coSelected) {
    // Non-reference member of a multi-selection: dimmer dashed accent box, so
    // the first-selected alignment reference stays visually distinct.
    context.strokeStyle = withAlpha(ACCENT, 0.55);
    context.lineWidth = 1 / options.scale;
    context.setLineDash([4 / options.scale, 3 / options.scale]);
    context.strokeRect(box.x - pad, box.y - pad, box.w + pad * 2, box.h + pad * 2);
  }
  context.setLineDash([]);
}

export function drawLabel(
  context: CanvasRenderingContext2D,
  component: Component,
  color: string,
  transform: (point: Point) => Point,
): void {
  const shape = component.shape;
  const box = geo.bbox(shape);
  const a = transform({ x: box.x, y: box.y });
  const b = transform({ x: box.x + box.w, y: box.y + box.h });
  const size = labelFontSize(Math.abs(b.x - a.x), Math.abs(b.y - a.y), component.refdes.length);
  if (size === null) return;
  context.save();
  context.beginPath();
  if ("ellipse" in shape) {
    const center = transform({ x: shape.ellipse.cx, y: shape.ellipse.cy });
    context.ellipse(center.x, center.y, Math.abs(b.x - a.x) / 2, Math.abs(b.y - a.y) / 2, 0, 0, Math.PI * 2);
  } else {
    const points = "polygon" in shape ? shape.polygon.points : [
      { x: box.x, y: box.y }, { x: box.x + box.w, y: box.y },
      { x: box.x + box.w, y: box.y + box.h }, { x: box.x, y: box.y + box.h },
    ];
    const first = transform(points[0]); context.moveTo(first.x, first.y);
    for (const point of points.slice(1)) { const screen = transform(point); context.lineTo(screen.x, screen.y); }
    context.closePath();
  }
  context.clip();
  const center = transform(geo.center(shape));
  const textColor = labelColor(color);
  context.font = `bold ${size}px "Segoe UI", system-ui, sans-serif`;
  context.textAlign = "center"; context.textBaseline = "middle";
  context.lineWidth = 2; context.strokeStyle = textColor === "#111827" ? "#f9fafb" : "#111827";
  context.strokeText(component.refdes, center.x, center.y);
  context.fillStyle = textColor; context.fillText(component.refdes, center.x, center.y);
  context.restore();
}

function drawPadlock(
  context: CanvasRenderingContext2D,
  shape: Shape,
  transform: (point: Point) => Point,
): void {
  const box = geo.bbox(shape);
  // Top-right corner as seen on screen: a turned or mirrored view would
  // otherwise park the padlock at another corner of the marking.
  const onScreen = screenBounds([
    { x: box.x, y: box.y },
    { x: box.x + box.w, y: box.y },
    { x: box.x + box.w, y: box.y + box.h },
    { x: box.x, y: box.y + box.h },
  ].map(transform));
  const corner = { x: onScreen.x + onScreen.w, y: onScreen.y };
  // Vector padlock (screen px): shackle arc + body rect, stroked twice -
  // a dark halo pass for contrast on any board, then the light glyph -
  // matching the stroke-line style of the titlebar icons.
  const width = 11;
  const height = 10;
  const left = corner.x - width - 6;
  const top = corner.y + 3;
  const bodyTop = top + height * 0.45;
  const radius = width * 0.28;
  const centerX = left + width / 2;
  const passes: Array<[string, number]> = [
    ["#111827", 4],
    ["#f9fafb", 1.5],
  ];
  for (const [color, lineWidth] of passes) {
    context.strokeStyle = color;
    context.lineWidth = lineWidth;
    context.lineJoin = "round";
    context.beginPath();
    context.arc(centerX, bodyTop, radius, Math.PI, 0);
    context.moveTo(left, bodyTop);
    context.rect(left, bodyTop, width, height * 0.55);
    context.stroke();
  }
}

function drawHandles(
  context: CanvasRenderingContext2D,
  shape: Shape,
  transform: (point: Point) => Point,
): void {
  const points: Point[] = [];
  if ("rect" in shape) {
    points.push(...geo.rectHandlePoints(shape.rect).map((handle) => handle.point));
  } else if ("ellipse" in shape) {
    points.push(...geo.ellipseHandlePoints(shape.ellipse).map((handle) => handle.point));
  } else {
    points.push(...shape.polygon.points);
    for (let edge = 0; edge < shape.polygon.points.length; edge++) {
      const a = shape.polygon.points[edge];
      const b = shape.polygon.points[(edge + 1) % shape.polygon.points.length];
      points.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    }
  }
  for (const point of points) {
    const screen = transform(point);
    context.fillStyle = ACCENT;
    context.strokeStyle = "#181818";
    context.lineWidth = 1;
    context.fillRect(screen.x - 3.5, screen.y - 3.5, 7, 7);
    context.strokeRect(screen.x - 3.5, screen.y - 3.5, 7, 7);
  }
}
