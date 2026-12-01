import { createComponentEditor } from "../electrical/ComponentEditor";
import type { IssueReveal } from "../issues";
import { NetsSidebar } from "./NetsSidebar";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Show,
  on,
  onCleanup,
  untrack,
} from "solid-js";
import { isTauri } from "@tauri-apps/api/core";
import type { PlacementStore } from "../placement/store";
import { ActionIcon } from "../ActionIcon";
import { TabScroller } from "../TabScroller";
import { ContextMenu } from "../placement/ContextMenu";
import { layerLabel, type OverlayVisibility } from "./model";
import { OverlaysDropdown, type OverlayItemKind } from "./OverlaysDropdown";
import type { VisualToolId } from "./toolController";
import type { CropAlignment } from "./editorCrop";
import { VisualSettingsModal } from "./VisualSettingsModal";
import { ValuePromptModal } from "./ValuePromptModal";
import { StraightenModal } from "./StraightenModal";
import type { VisualToolResult } from "./rotation";
import { VisualCanvas, type VisualToolPrompt } from "./VisualCanvas";
import "./visual.css";
import { createCopperEditor } from "./CopperEditor";
import { createElementClipboard } from "./elementClipboard";
import { MultiSelectionInspector, type VisualSelection } from "./MultiSelectionInspector";

const TOOLS: Array<{ id: VisualToolId; label: string; title: string }> = [
  {
    id: "measure",
    label: "Measure",
    title: "Measure distances between points",
  },
  {
    id: "calibrate",
    label: "Calibrate",
    title: "Set the PCB scale from a known length",
  },
  { id: "rotate", label: "Rotate", title: "Rotate the photograph" },
  {
    id: "align",
    label: "Align",
    title: "Use this photograph as the fixed reference, then select another to align",
  },
  { id: "crop", label: "Crop", title: "Crop the photograph" },
  {
    id: "resize",
    label: "Resize",
    title: "Resize the photograph to real dimensions",
  },
  {
    id: "deskew",
    label: "Deskew",
    title: "Straighten the photograph by dragging its 4 corner handles",
  },
];
/** Tools that mutate image transforms: gated on the alignment lock and the
 * rewarp warning (AC24/AC25). */
const TRANSFORM_TOOLS = new Set<VisualToolId>([
  "rotate",
  "align",
  "crop",
  "resize",
  "deskew",
]);
/** Sidebar resize bounds (px). The right floor matches the width the
 * selection-details inspector needs: at 260px the narrowed pad table
 * (Pad/Func/Net/NC with the 110px net input) shows every column without a
 * horizontal scrollbar, so the panel can never be squeezed below what its
 * content fits. */
const LEFT_SIDEBAR_MIN = 220,
  RIGHT_SIDEBAR_MIN = 260,
  SIDEBAR_MAX = 600;

export function VisualPanel(props: { store: PlacementStore; active: boolean; issueReveal?: IssueReveal | null }) {
  const visual = props.store.visual;
  const imagesById = createMemo(
    () =>
      new Map(
        visual.activePcb()?.images.map((image) => [image.id, image]) ?? [],
      ),
  );
  const [selected, setSelected] = createSignal<string | null>(null);
  const [readyImages, setReadyImages] = createSignal<ReadonlySet<string>>(new Set());
  const [selectionGeneration, setSelectionGeneration] = createSignal(0);
  const [activeTool, setActiveTool] = createSignal<VisualToolId | null>(null);
  const [cropAlignment, setCropAlignment] = createSignal<CropAlignment>("image");
  /** Overlay visibility (components/traces/vias/zones): view-only session
   * state like the canvas mirrors — never written to the document, reset on
   * scene changes. Hidden families are excluded from rendering, hit testing,
   * snapping and selection (see OverlayVisibility). */
  const [showComponents, setShowComponents] = createSignal(true),
    [showTraces, setShowTraces] = createSignal(true),
    [showVias, setShowVias] = createSignal(true),
    [showZones, setShowZones] = createSignal(true);
  const [showReferences, setShowReferences] = createSignal(true);
  const [componentOpacity, setComponentOpacity] = createSignal(1),
    [traceOpacity, setTraceOpacity] = createSignal(1),
    [viaOpacity, setViaOpacity] = createSignal(1),
    [zoneOpacity, setZoneOpacity] = createSignal(1),
    [referenceOpacity, setReferenceOpacity] = createSignal(1);
  const [allOpacity, setAllOpacity] = createSignal(1);
  const [overlaysMenuOpen, setOverlaysMenuOpen] = createSignal(false);
  let overlaysButton: HTMLButtonElement | undefined;

  const overlayVisibility: OverlayVisibility = {
    isVisible: (kind) =>
      kind === "components"
        ? showComponents()
        : kind === "traces"
          ? showTraces()
          : kind === "vias"
            ? showVias()
            : showZones(),
    reveal: (kind) => {
      if (kind === "components") setShowComponents(true);
      else if (kind === "traces") setShowTraces(true);
      else if (kind === "vias") setShowVias(true);
      else setShowZones(true);
      setCopperFrame((n) => n + 1);
    },
    opacity: (kind) =>
      kind === "components"
        ? (showComponents() ? componentOpacity() : 0)
        : kind === "traces"
          ? (showTraces() ? traceOpacity() : 0)
          : kind === "vias"
            ? (showVias() ? viaOpacity() : 0)
            : (showZones() ? zoneOpacity() : 0),
  };

  const allVisible = () =>
    showComponents() &&
    showTraces() &&
    showVias() &&
    showZones() &&
    showReferences();

  const toggleAllVisibility = () => {
    const next = !allVisible();
    setShowComponents(next);
    setShowTraces(next);
    setShowVias(next);
    setShowZones(next);
    setShowReferences(next);
    setCopperFrame((n) => n + 1);
  };

  const toggleVisibility = (kind: OverlayItemKind) => {
    if (kind === "components") setShowComponents((v) => !v);
    else if (kind === "traces") setShowTraces((v) => !v);
    else if (kind === "vias") setShowVias((v) => !v);
    else if (kind === "zones") setShowZones((v) => !v);
    else if (kind === "references") setShowReferences((v) => !v);
    setCopperFrame((n) => n + 1);
  };

  const updateOpacity = (kind: OverlayItemKind, value: number) => {
    if (kind === "components") setComponentOpacity(value);
    else if (kind === "traces") setTraceOpacity(value);
    else if (kind === "vias") setViaOpacity(value);
    else if (kind === "zones") setZoneOpacity(value);
    else if (kind === "references") setReferenceOpacity(value);
    const c = kind === "components" ? value : componentOpacity();
    const t = kind === "traces" ? value : traceOpacity();
    const v = kind === "vias" ? value : viaOpacity();
    const z = kind === "zones" ? value : zoneOpacity();
    const r = kind === "references" ? value : referenceOpacity();
    if (c === t && t === v && v === z && z === r) {
      setAllOpacity(value);
    }
    setCopperFrame((n) => n + 1);
  };

  const updateAllOpacity = (value: number) => {
    setAllOpacity(value);
    setComponentOpacity(value);
    setTraceOpacity(value);
    setViaOpacity(value);
    setZoneOpacity(value);
    setReferenceOpacity(value);
    setCopperFrame((n) => n + 1);
  };

  const resetOverlays = () => {
    setShowComponents(true);
    setShowTraces(true);
    setShowVias(true);
    setShowZones(true);
    setShowReferences(true);
    setComponentOpacity(1);
    setTraceOpacity(1);
    setViaOpacity(1);
    setZoneOpacity(1);
    setReferenceOpacity(1);
    setAllOpacity(1);
    setCopperFrame((n) => n + 1);
  };
  /** Align/Rotate progress reported by the canvas controller: {placed, total}
   * while placing reference points, null otherwise. Gates the discard confirmation
   * so reflexive clicks cannot silently erase placed points. */
  const [toolProgress, setToolProgress] = createSignal<{
    placed: number;
    total: number;
  } | null>(null);
  const [copperFrame, setCopperFrame] = createSignal(0);
  const copper = createCopperEditor(
    props.store,
    () => props.active && !activeTool(),
    () => setCopperFrame((n) => n + 1),
    () => {
      // Copper tool buttons end the photograph tool; with placed align
      // points that discard is confirmed first. Declining leaves the align
      // running (copper gestures stay inert under an active tool anyway).
      if (!allowToolExit()) return;
      setActiveTool(null);
      setPrompt(null);
      components?.cancel();
    },
    () => components.open(),
    overlayVisibility,
  );
  const components = createComponentEditor(
    props.store,
    copper.layer,
    () => props.active && !activeTool() && copper.mode() === "select",
    () => setCopperFrame((n) => n + 1),
    copper.selectLayer,
    overlayVisibility,
    () => showReferences() && referenceOpacity() > 0,
    () => (showReferences() ? referenceOpacity() : 0),
  );
  // The element clipboard (Ctrl+C / Ctrl+V / Duplicate) builds its copies
  // against the board as shown and commits them through the component
  // editor's reconciliation; the canvas drives the ghost.
  const clipboard = createElementClipboard({
    pcb: () => props.store.visual.activePcb(),
    session: () => props.store.projectSession(),
    activeLayer: copper.layer,
    placementLayer: components.placementLayerFor,
    commit: components.commitElements,
    changed: () => setCopperFrame((n) => n + 1),
  });
  if(import.meta.env.VITE_ELECTRICAL_TEST === "1"){
    let disposed=false,stop:(()=>void)|undefined;
    void import("../electrical/background/desktopProbe").then(({installDesktopProbe})=>{if(!disposed)stop=installDesktopProbe(props.store,components,copper);});
    onCleanup(()=>{disposed=true;stop?.();});
  }
  createEffect(() => {
    if (!props.active) return;
    const onKey = (e: KeyboardEvent) => {
      // Escape ends a pending placement or paste from wherever focus is.
      if (e.key === "Escape" && (components.placementActive() || clipboard.active())) {
        e.preventDefault();
        components.cancel();
        clipboard.cancel();
      }
    };
    window.addEventListener("keydown", onKey);
    onCleanup(() => window.removeEventListener("keydown", onKey));
  });
  const [flipX, setFlipX] = createSignal(false),
    [flipY, setFlipY] = createSignal(false);
  /** Flip board view: toggle the shown copper layer between the front and
   * back outer layers; any inner-layer view returns to the front. Riding
   * copper.selectLayer keeps one switch path (drafts cancel, the
   * photograph/copper layer filter follows) while the document is never
   * written — a view-only side switch, distinct from the canvas mirrors. */
  const flipBoardView = () => {
    const layers = visual.activePcb()?.layers ?? [];
    if (layers.length < 2) return;
    copper.selectLayer(copper.layer() === layers[0] ? layers.at(-1)! : layers[0]);
  };
  /** True while the front side is shown. Inner layers count as the back
   * group so the pressed state always names where a click lands. */
  const showingFront = () => {
    const layers = visual.activePcb()?.layers ?? [];
    return layers.length < 2 || copper.layer() === layers[0];
  };
  const [prompt, setPrompt] = createSignal<{
    request: VisualToolPrompt;
    reply: (value: VisualToolResult) => void;
  } | null>(null);
  const [canvasSelection, setCanvasSelection] = createSignal<VisualSelection>({
    copperIds: [],
    componentIds: [],
    padIds: [],
  });
  const isMultiSelected = createMemo(() => {
    const sel = canvasSelection();
    return sel.copperIds.length + sel.componentIds.length + sel.padIds.length > 1;
  });
  // Cross-probe (docs/decisions/0018-detached-schematic-window-and-cross-probe.md):
  // what the canvas selects here selects the units of those components in the
  // Schematic, as a plain "select" (the Schematic frames them only when they
  // are out of view). The probe is read untracked, and one that already
  // matches this selection is not answered: applying the Schematic's probe
  // changes the selection here, and that must not travel back as a new probe.
  createEffect(
    on([canvasSelection, () => visual.activePcb()?.id], ([selection, pcbId]) => {
      if (!pcbId) return;
      const ids = [...selection.componentIds].sort();
      const current = untrack(() => props.store.crossProbe());
      if (
        current &&
        current.pcbId === pcbId &&
        current.componentIds.length === ids.length &&
        [...current.componentIds].sort().every((id, index) => id === ids[index])
      )
        return;
      props.store.setCrossProbe({
        session: props.store.projectSession(),
        pcbId,
        componentIds: [...selection.componentIds],
        source: "visual",
        intent: "select",
      });
    }),
  );
  const toolButtons: Partial<Record<VisualToolId, HTMLButtonElement>> = {};
  const selectedImage = createMemo(() => {
    const id = selected();
    return id ? (imagesById().get(id) ?? null) : null;
  });
  const activateImageLayer = (id: string) => {
    const layerId = imagesById().get(id)?.layerId;
    if (layerId && visual.activePcb()?.layers.includes(layerId)) copper.selectLayer(layerId);
  };
  /** True when the canvas selection is a photograph: a sidebar/image
   * selection with no copper element or electrical component holding the
   * selection. Transform tools act on photographs only - components rotate
   * and resize from the Selection details panel instead. */
  const photoSelected = () =>
    Boolean(selectedImage()) && !copper.selected() && !components.selected();
  /** Evaluated inside JSX expressions so enablement tracks the live selection. */
  const toolState = (tool: {
    id: VisualToolId;
    label: string;
    title: string;
  }) => {
    // Measure works anywhere on the canvas, with or without a selection.
    if (tool.id === "measure") return { enabled: true, title: tool.title };
    const locked = tool.id !== "align" && TRANSFORM_TOOLS.has(tool.id) && selectedImage()?.locked === true;
    if (TRANSFORM_TOOLS.has(tool.id)) {
      return {
        enabled: photoSelected() && !locked,
        title: !photoSelected()
          ? `${tool.label}: select a photograph first`
          : locked
            ? `${tool.label}: unlock the photograph first`
            : tool.title,
      };
    }
    const image = selectedImage();
    return {
      enabled: Boolean(image),
      title: !image
        ? `${tool.label}: select a photograph first`
        : tool.title,
    };
  };
  /** True when leaving the active tool may proceed: exiting while align has
   * placed points asks first — the points live in the canvas controller and
   * any exit (copper tool button, toolbar toggle, another tool) discards
   * them. The tool's own commit path is unaffected (the canvas unpresses the
   * button itself, bypassing this check). */
  const allowToolExit = () => {
    const progress = toolProgress();
    if (!progress || progress.placed === 0) return true;
    return window.confirm(
      `Cancel the ${activeTool() === "rotate" ? "rotation" : "alignment"} in progress? ${progress.placed} of ${progress.total} points placed.`,
    );
  };
  const activateTool = (id: VisualToolId) => {
    components?.cancel();
    if (activeTool() === id) {
      if (!allowToolExit()) return;
      setActiveTool(null);
      return;
    } // canvas cancels the controller
    // Switching to another tool replaces the controller state; confirm
    // before placed align points would be discarded with it.
    if (activeTool() && !allowToolExit()) return;
    // Measure needs no photograph: it works on plain canvas geometry.
    if (id === "measure") {
      setActiveTool(id);
      return;
    }
    const image = selectedImage();
    if (!image) return;
    if (TRANSFORM_TOOLS.has(id)) {
      if (image.locked && id !== "align") return;
      if (
        image.warp ||
        image.perspective ||
        visual.activePcb()?.images.some((entry) => entry.warp || entry.perspective)
      ) {
        if (
          !window.confirm(
            id === "align"
              ? `Aligning another photograph to "${image.name}" may break existing alignments. The reference will stay fixed. Continue?`
              : `Transforming "${image.name}" may break existing alignments. Continue?`,
          )
        )
          return;
      }
    }
    if (id === "crop" && image.cropQuad) setCropAlignment("editor");
    setActiveTool(id);
  };
  const [cancelGeneration, setCancelGeneration] = createSignal(0);
  const [mirrorError, setMirrorError] = createSignal("");
  const mirrorAll = (axis: "horizontal" | "vertical") => {
    const pcb = visual.activePcb();
    if (!pcb?.images.length || pcb.images.some(image => image.locked)) return;
    if ((pcb.components?.length || pcb.traces?.length || pcb.zones?.length || pcb.vias?.length) && !window.confirm("All photographs will be mirrored together and remain aligned. Existing components and copper will stay in place and may need repositioning. Continue?")) return;
    setActiveTool(null);
    setPrompt(null);
    components.cancel();
    copper.cancel();
    setCancelGeneration(n => n + 1);
    setMirrorError(visual.mirrorAllImages(axis) ? "" : "Photographs could not be mirrored because a transform is invalid. No photographs were changed.");
  };
  const flipImage = (id: string, patch: { flipH?: boolean; flipV?: boolean }) => {
    if (!readyImages().has(id) || imagesById().get(id)?.locked) return;
    if (visual.activePcb()?.images.some(image => image.warp) && !window.confirm("Flipping one photograph may break its alignment. Use Mirror all photographs to preserve the stack alignment. Continue?")) return;
    if (!readyImages().has(id)) return;
    visual.updateImage(id, patch);
  };
  const [renaming, setRenaming] = createSignal<string | null>(null);
  const [name, setName] = createSignal("");
  const [opacityDraft, setOpacityDraft] = createSignal<{
    id: string;
    value: number;
  } | null>(null);
  const [leftOpen, setLeftOpen] = createSignal(true),
    [rightOpen, setRightOpen] = createSignal(true);
  const [leftWidth, setLeftWidth] = createSignal(290),
    [rightWidth, setRightWidth] = createSignal(300);
  /** Camera requests from the nets sidebar; the token makes each request
   * fire exactly once in the canvas. */
  const [focusBox, setFocusBox] = createSignal<{
    left: number;
    right: number;
    top: number;
    bottom: number;
    token: number;
  } | null>(null);
  let focusToken = 0;
  let revealToken = 0;
  createEffect(() => {
    const request = props.issueReveal;
    if (!props.active || !request || request.token === revealToken || request.session !== props.store.projectSession() || request.issue.pcbId !== visual.activePcb()?.id) return;
    revealToken = request.token;
    queueMicrotask(() => {
      if (request !== props.issueReveal || request.session !== props.store.projectSession() || !props.active) return;
      const target = request.issue.target;
      if (!target) return;
      // "Show on canvas" must actually show: re-show families the target
      // lives in before selecting, or the reveal would land on hidden ink.
      if (target.traceId) setShowTraces(true);
      if (target.componentIds?.length) setShowComponents(true);
      setActiveTool(null); setPrompt(null); components.cancel(); copper.key("Escape");
      setCancelGeneration(n => n + 1);
      setSelected(null);
      copper.selectLayer(target.layerId);
      copper.setSelected(target.traceId ?? null);
      components.setSelected(target.componentIds?.[0] ?? "");
      setIssueHighlight(request);
    });
  });
  const [issueHighlight, setIssueHighlight] = createSignal<IssueReveal | null>(null);
  createEffect(() => {
    const request = issueHighlight(), target = request?.issue.target;
    if (request && target && (request.session !== props.store.projectSession() || request.issue.pcbId !== visual.activePcb()?.id || target.layerId !== copper.layer() || (target.traceId ? copper.selected() !== target.traceId : components.selected() !== target.componentIds?.[0]))) setIssueHighlight(null);
  });
  const focusOn = (bounds: {
    left: number;
    right: number;
    top: number;
    bottom: number;
  }) => setFocusBox({ ...bounds, token: ++focusToken });
  const [settingsOpen, setSettingsOpen] = createSignal(false);
  let settingsButton: HTMLButtonElement | undefined;
  const [busy, setBusy] = createSignal(false);
  const [tabMenu, setTabMenu] = createSignal<{
    id: string;
    name: string;
    x: number;
    y: number;
    target: HTMLElement;
  } | null>(null);
  const [dragSource, setDragSource] = createSignal<string | null>(null);
  const [dropTarget, setDropTarget] = createSignal<string | null>(null);
  let cardDrag: {
    id: string;
    pointerId: number;
    x: number;
    y: number;
    handle: HTMLButtonElement;
    started: boolean;
  } | null = null;
  const endCardDrag = (commit = false) => {
    const drag = cardDrag,
      target = dropTarget();
    cardDrag = null;
    setDragSource(null);
    setDropTarget(null);
    if (drag?.handle.hasPointerCapture?.(drag.pointerId))
      drag.handle.releasePointerCapture(drag.pointerId);
    if (commit && drag?.started && target && target !== drag.id) {
      visual.reorder(drag.id, target);
      focusImage(drag.id, true);
    }
  };
  const moveCardDrag = (event: PointerEvent) => {
    if (!cardDrag || event.pointerId !== cardDrag.pointerId) return;
    if (
      !cardDrag.started &&
      Math.hypot(event.clientX - cardDrag.x, event.clientY - cardDrag.y) < 5
    )
      return;
    cardDrag.started = true;
    setDragSource(cardDrag.id);
    const list = cardDrag.handle.closest<HTMLElement>(".ve-image-list");
    if (list) {
      const bounds = list.getBoundingClientRect();
      if (event.clientY > bounds.top && event.clientY < bounds.top + 28)
        list.scrollTop -= 16;
      else if (
        event.clientY < bounds.bottom &&
        event.clientY > bounds.bottom - 28
      )
        list.scrollTop += 16;
    }
    const card = document
      .elementFromPoint(event.clientX, event.clientY)
      ?.closest<HTMLElement>("[data-visual-image]");
    const id = card?.dataset.visualImage;
    setDropTarget(
      id &&
        id !== cardDrag.id &&
        visual.activePcb()?.images.some((image) => image.id === id)
        ? id
        : null,
    );
  };
  onCleanup(() => endCardDrag());
  let resize: { side: "left" | "right"; start: number; width: number } | null =
    null;
  let scene = "";
  const focusImage = (id: string | undefined, reorder = false) =>
    queueMicrotask(() => {
      const element = document.getElementById(
        `ve-${reorder ? "reorder" : "image"}-${id}`,
      );
      element?.focus();
    });
  createEffect(() => {
    const next = `${props.store.projectSession()}:${visual.activePcb()?.id}`;
    if (next !== scene) {
      scene = next;
      endCardDrag();
      setSelected(null);
      setRenaming(null);
      setOpacityDraft(null);
      setTabMenu(null);
      setSettingsOpen(false);
      setActiveTool(null);
      setFlipX(false);
      setFlipY(false);
      // Overlay visibility and opacity are per-scene view state, like the mirrors.
      resetOverlays();
      setOverlaysMenuOpen(false);
      setPrompt(null);
    }
    if (!props.active) {
      setSettingsOpen(false);
      setOverlaysMenuOpen(false);
      endCardDrag();
      setActiveTool(null);
      setPrompt(null);
    }
    if (
      selected() &&
      !visual.activePcb()?.images.some((image) => image.id === selected())
    )
      setSelected(null);
  });
  const startRename = (id: string, value: string) => {
    setRenaming(id);
    setName(value);
  };
  const finishRename = (tab: boolean) => {
    const id = renaming();
    if (id) {
      if (tab) visual.renamePcb(id, name());
      else visual.updateImage(id, { name: name().trim() });
    }
    setRenaming(null);
  };
  const renameInput = (tab: boolean) => (
    <input
      autofocus
      aria-label={tab ? "PCB name" : "Image name"}
      value={name()}
      onInput={(e) => setName(e.currentTarget.value)}
      onBlur={() => finishRename(tab)}
      onKeyDown={(e) => {
        if (e.key === "Enter") finishRename(tab);
        if (e.key === "Escape") setRenaming(null);
        e.stopPropagation();
      }}
    />
  );
  const commitOpacity = () => {
    const draft = opacityDraft();
    if (draft) visual.updateImage(draft.id, { opacity: draft.value });
    setOpacityDraft(null);
  };
  const separator = (side: "left" | "right") => (
    <div
      class="ve-resizer"
      role="separator"
      aria-label={`Resize ${side === "left" ? "images" : "selection details"}`}
      aria-orientation="vertical"
      tabIndex={0}
      aria-valuemin={side === "left" ? LEFT_SIDEBAR_MIN : RIGHT_SIDEBAR_MIN}
      aria-valuemax={SIDEBAR_MAX}
      aria-valuenow={side === "left" ? leftWidth() : rightWidth()}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        resize = {
          side,
          start: e.clientX,
          width: side === "left" ? leftWidth() : rightWidth(),
        };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!resize) return;
        const value = Math.max(
          side === "left" ? LEFT_SIDEBAR_MIN : RIGHT_SIDEBAR_MIN,
          Math.min(
            SIDEBAR_MAX,
            resize.width +
              (e.clientX - resize.start) * (side === "left" ? 1 : -1),
          ),
        );
        (side === "left" ? setLeftWidth : setRightWidth)(value);
      }}
      onPointerUp={() => {
        resize = null;
      }}
      onPointerCancel={() => {
        resize = null;
      }}
      onLostPointerCapture={() => {
        resize = null;
      }}
      onKeyDown={(e) => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        const current = side === "left" ? leftWidth() : rightWidth();
        (side === "left" ? setLeftWidth : setRightWidth)(
          Math.max(
            side === "left" ? LEFT_SIDEBAR_MIN : RIGHT_SIDEBAR_MIN,
            Math.min(
              SIDEBAR_MAX,
              current +
                (e.key === "ArrowRight" ? 20 : -20) *
                  (side === "left" ? 1 : -1),
            ),
          ),
        );
      }}
    />
  );
  return (
    <div
      class="visual-panel"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          endCardDrag();
          if (components.placementActive()) {
            components.cancel();
          }
        }
      }}
    >
      <div class="ve-toolbar" role="toolbar" aria-label="Visual editor tools">
        <h1>Visual Editor</h1>
        <span class="ve-tool-separator" aria-hidden="true" />
        <copper.Toolbar />
        <span class="ve-tool-separator" aria-hidden="true" />
        <For each={TOOLS}>
          {(tool) => (
            <button
              ref={(element) => {
                toolButtons[tool.id] = element;
              }}
              aria-pressed={activeTool() === tool.id ? "true" : "false"}
              classList={{ "is-active": activeTool() === tool.id }}
              disabled={!toolState(tool).enabled}
              title={toolState(tool).title}
              onClick={() => activateTool(tool.id)}
            >
              {tool.label}
            </button>
          )}
        </For>
        <Show when={activeTool() === "crop"}>
          <label>
            Crop alignment
            <select aria-label="Crop alignment" title="Editor axes keeps crop edges horizontal and vertical. Changing axes resets the draft frame." value={cropAlignment()} onChange={event => setCropAlignment(event.currentTarget.value as CropAlignment)}>
              <option value="image">Image axes</option>
              <option value="editor">Editor axes</option>
            </select>
          </label>
        </Show>
        <span class="ve-tool-separator" aria-hidden="true" />
        <button
          aria-label="Flip view horizontally"
          title="Flip view horizontally"
          aria-pressed={flipX() ? "true" : "false"}
          classList={{ "is-active": flipX() }}
          disabled={!visual.activePcb()}
          onClick={() => setFlipX(!flipX())}
        >
          <ActionIcon name="Mirror horizontal" />
        </button>
        <button
          aria-label="Flip view vertically"
          title="Flip view vertically"
          aria-pressed={flipY() ? "true" : "false"}
          classList={{ "is-active": flipY() }}
          disabled={!visual.activePcb()}
          onClick={() => setFlipY(!flipY())}
        >
          <ActionIcon name="Mirror vertical" />
        </button>
        <button
          aria-label="Flip board view"
          title={showingFront() ? "Flip board view — showing front, click to show back" : "Flip board view — showing back, click to show front"}
          aria-pressed={showingFront() ? "false" : "true"}
          classList={{ "is-active": !showingFront() }}
          disabled={!visual.activePcb() || (visual.activePcb()?.layers.length ?? 0) < 2}
          onClick={flipBoardView}
        >
          <ActionIcon name="Flip board view" />
        </button>
        <span class="ve-tool-separator" aria-hidden="true" />
        <button
          ref={overlaysButton}
          class="ve-overlays-button"
          aria-label="Overlays and transparency"
          title="Overlays visibility and transparency"
          aria-haspopup="dialog"
          aria-expanded={overlaysMenuOpen() ? "true" : "false"}
          classList={{ "is-active": overlaysMenuOpen() || !allVisible() || allOpacity() < 1 }}
          disabled={!visual.activePcb()}
          onClick={() => setOverlaysMenuOpen(!overlaysMenuOpen())}
        >
          <ActionIcon name={allVisible() ? "View" : "Hide"} />
          <span class="ve-btn-caret" aria-hidden="true">▾</span>
        </button>
        <OverlaysDropdown
          isOpen={overlaysMenuOpen()}
          onClose={() => setOverlaysMenuOpen(false)}
          triggerRef={overlaysButton ?? null}
          visibility={{
            components: showComponents(),
            traces: showTraces(),
            vias: showVias(),
            zones: showZones(),
            references: showReferences(),
          }}
          opacities={{
            components: componentOpacity(),
            traces: traceOpacity(),
            vias: viaOpacity(),
            zones: zoneOpacity(),
            references: referenceOpacity(),
          }}
          allOpacity={allOpacity()}
          onToggleVisibility={toggleVisibility}
          onToggleAllVisibility={toggleAllVisibility}
          onUpdateOpacity={updateOpacity}
          onUpdateAllOpacity={updateAllOpacity}
          onReset={resetOverlays}
        />
        <button
          ref={settingsButton}
          class="ve-settings-button"
          aria-label="Visual editor settings"
          title="Visual editor settings"
          aria-haspopup="dialog"
          disabled={!visual.activePcb()}
          onClick={() => setSettingsOpen(true)}
        >
          <ActionIcon name="Settings" />
        </button>
      </div>
      <Show when={props.store.panelError()}>
        <p role="alert" class="ve-error">
          {props.store.panelError()}
        </p>
      </Show>
      <div class="ve-body">
        <aside
          class="ve-sidebar ve-left"
          style={{ width: leftOpen() ? `${leftWidth()}px` : "34px" }}
          aria-label="Images"
        >
          <div class="ve-heading">
            <Show when={leftOpen()}>
              <h2>Images</h2>
              <Show when={mirrorError()}><span role="alert">{mirrorError()}</span></Show>
              <div class="ve-heading-mirror-group">
                <For each={["horizontal", "vertical"] as const}>{axis => (
                  <button
                    class="ve-icon"
                    aria-label={`Mirror all photographs ${axis}ly`}
                    title={visual.activePcb()?.images.some(image => image.locked) ? "Unlock all photographs before mirroring the stack" : `Mirror all photographs ${axis}ly`}
                    disabled={!visual.activePcb()?.images.length || visual.activePcb()!.images.some(image => image.locked) || busy()}
                    onClick={() => mirrorAll(axis)}
                  >
                    <ActionIcon name={axis === "horizontal" ? "Mirror horizontal" : "Mirror vertical"} />
                  </button>
                )}</For>
              </div>
              <button
                class="ve-icon ve-add-image"
                aria-label="Add image"
                title="Add image"
                disabled={!props.store.doc() || !isTauri() || busy()}
                onClick={() => {
                  setBusy(true);
                  void props.store
                    .addVisualImageFlow()
                    .finally(() => setBusy(false));
                }}
              >
                <ActionIcon name="Add image" />
              </button>
            </Show>
            <button
              class="ve-heading-toggle"
              aria-label={leftOpen() ? "Hide images" : "Show images"}
              aria-expanded={leftOpen()}
              onClick={() => setLeftOpen(!leftOpen())}
            >
              {leftOpen() ? (
                <ActionIcon name="Chevron left" />
              ) : (
                <ActionIcon name="Chevron right" />
              )}
            </button>
          </div>
          <Show when={leftOpen()}>
            <div class="ve-image-list">
              <Show when={props.store.visualLoadingMessage()}>
                <div class="ve-image-loading-card" role="status">
                  <span class="ve-loading-spinner" aria-hidden="true" />
                  <span>{props.store.visualLoadingMessage()}</span>
                </div>
              </Show>
              <For
                each={[...(visual.activePcb()?.images ?? [])]
                  .reverse()
                  .map((image) => image.id)}
              >
                {(imageId) => {
                  const initialImage = imagesById().get(imageId)!;
                  const image = () => imagesById().get(imageId) ?? initialImage;
                  return (
                    <article
                      data-visual-image={image().id}
                      class="ve-image-card"
                      classList={{
                        selected: selected() === image().id,
                        "is-dragging": dragSource() === image().id,
                        "is-drop-target": dropTarget() === image().id,
                      }}
                      onClick={(event) => {
                        const control = event.target instanceof Element ? event.target.closest("button,input,select,textarea,label,summary,a") : null;
                        // Photograph selection is explicit: comparison/edit
                        // controls must not activate its drawing layer.
                        if (control && !control.classList.contains("ve-image-name")) return;
                        setSelected(image().id);
                        setSelectionGeneration(value => value + 1);
                        activateImageLayer(image().id);
                      }}
                    >
                      <div class="ve-card-header">
                        <button
                          id={`ve-reorder-${image().id}`}
                          class="ve-icon ve-reorder"
                          title="Drag to reorder; arrow keys move image in stack"
                          aria-label={`Reorder ${image().name}`}
                          onClick={event => event.stopPropagation()}
                          onPointerDown={(event) => {
                            if (event.button !== 0 || !props.active) return;
                            event.preventDefault();
                            event.currentTarget.focus();
                            cardDrag = {
                              id: image().id,
                              pointerId: event.pointerId,
                              x: event.clientX,
                              y: event.clientY,
                              handle: event.currentTarget,
                              started: false,
                            };
                            event.currentTarget.setPointerCapture(
                              event.pointerId,
                            );
                          }}
                          onPointerMove={moveCardDrag}
                          onPointerUp={(event) => {
                            if (cardDrag?.pointerId === event.pointerId) {
                              moveCardDrag(event);
                              endCardDrag(true);
                            }
                          }}
                          onPointerCancel={() => endCardDrag()}
                          onLostPointerCapture={() => endCardDrag()}
                          onKeyDown={(e) => {
                            if (e.key !== "ArrowUp" && e.key !== "ArrowDown")
                              return;
                            e.preventDefault();
                            const list = visual.activePcb()?.images ?? [];
                            const index = list.findIndex(
                              (entry) => entry.id === image().id,
                            );
                            const target =
                              list[index + (e.key === "ArrowUp" ? 1 : -1)];
                            if (target) {
                              visual.reorder(image().id, target.id);
                              focusImage(image().id, true);
                            }
                          }}
                        >
                          <svg
                            width="14"
                            height="14"
                            viewBox="0 0 14 14"
                            aria-hidden="true"
                          >
                            <path
                              d="M4 2h1v1H4zM9 2h1v1H9zM4 6h1v1H4zM9 6h1v1H9zM4 10h1v1H4zM9 10h1v1H9z"
                              fill="currentColor"
                            />
                          </svg>
                        </button>
                        <button
                          class="ve-icon"
                          aria-label={`${image().visible ? "Hide" : "Show"} ${image().name}`}
                          title="Toggle visibility"
                          aria-pressed={image().visible}
                          onClick={() =>
                            visual.updateImage(image().id, {
                              visible: !image().visible,
                            })
                          }
                        >
                          <ActionIcon
                            name={image().visible ? "View" : "Hide"}
                          />
                        </button>
                        <Show
                          when={renaming() !== image().id}
                          fallback={renameInput(false)}
                        >
                          <button
                            id={`ve-image-${image().id}`}
                            class="ve-image-name"
                            title="Double-click or F2 to rename"
                            onDblClick={() =>
                              startRename(image().id, image().name)
                            }
                            onKeyDown={(e) => {
                              if (e.key === "F2")
                                startRename(image().id, image().name);
                            }}
                          >
                            {image().name}
                          </button>
                        </Show>
                        <button
                          class="ve-icon ve-lock"
                          classList={{ "is-locked": image().locked }}
                          aria-label={`${image().locked ? "Unlock" : "Lock"} ${image().name}`}
                          title="Lock position and flips"
                          aria-pressed={image().locked}
                          onClick={() =>
                            visual.updateImage(image().id, {
                              locked: !image().locked,
                            })
                          }
                        >
                          <ActionIcon
                            name={image().locked ? "Lock" : "Unlock"}
                          />
                        </button>
                        <button
                          class="ve-icon"
                          aria-label={`Delete ${image().name}`}
                          title="Delete image"
                          onClick={() => {
                            if (
                              window.confirm(`Delete image '${image().name}'?`)
                            ) {
                              const remaining = visual
                                .activePcb()
                                ?.images.filter(
                                  (entry) => entry.id !== image().id,
                                );
                              visual.deleteImage(image().id);
                              focusImage(remaining?.at(-1)?.id);
                            }
                          }}
                        >
                          <ActionIcon name="Delete" />
                        </button>
                      </div>
                      <div class="ve-card-options">
                        <details
                          class="ve-flip"
                          onFocusOut={(e) => {
                            if (
                              !(e.relatedTarget instanceof Node) ||
                              !e.currentTarget.contains(e.relatedTarget)
                            )
                              e.currentTarget.open = false;
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Escape") {
                              e.currentTarget.open = false;
                              e.currentTarget.querySelector("summary")?.focus();
                            }
                          }}
                        >
                          <summary>Flip</summary>
                          <div>
                            <label>
                              <input
                                type="checkbox"
                                checked={image().flipH}
                                disabled={image().locked || !readyImages().has(image().id)}
                                title={!readyImages().has(image().id) ? "Wait for the photograph to finish loading before flipping." : undefined}
                                onChange={(e) => {
                                  flipImage(image().id, {
                                    flipH: e.currentTarget.checked,
                                  });
                                  e.currentTarget.checked = image().flipH;
                                }}
                              />
                              Horizontal
                            </label>
                            <label>
                              <input
                                type="checkbox"
                                checked={image().flipV}
                                disabled={image().locked || !readyImages().has(image().id)}
                                title={!readyImages().has(image().id) ? "Wait for the photograph to finish loading before flipping." : undefined}
                                onChange={(e) => {
                                  flipImage(image().id, {
                                    flipV: e.currentTarget.checked,
                                  });
                                  e.currentTarget.checked = image().flipV;
                                }}
                              />
                              Vertical
                            </label>
                          </div>
                        </details>
                        <label>
                          Layer{" "}
                          <select
                            aria-label={`Layer for ${image().name}`}
                            value={image().layerId ?? ""}
                            onChange={(e) => {
                              const value = e.currentTarget.value;
                              visual.updateImage(image().id, {
                                layerId: value,
                              });
                              if (value) copper.selectLayer(value);
                            }}
                          >
                            <option value="">Unassigned</option>
                            <For each={visual.activePcb()?.layers}>
                              {(id, index) => (
                                <option value={id}>
                                  {layerLabel(
                                    index(),
                                    visual.activePcb()?.layers.length ?? 0,
                                  )}
                                </option>
                              )}
                            </For>
                          </select>
                        </label>
                      </div>
                      <label class="ve-opacity">
                        Opacity{" "}
                        <input
                          type="range"
                          min="0"
                          max="100"
                          step="1"
                          aria-label={`Opacity for ${image().name}`}
                          value={
                            opacityDraft()?.id === image().id
                              ? opacityDraft()!.value * 100
                              : image().opacity * 100
                          }
                          onInput={(e) =>
                            setOpacityDraft({
                              id: image().id,
                              value: Number(e.currentTarget.value) / 100,
                            })
                          }
                          onChange={commitOpacity}
                          onPointerUp={commitOpacity}
                          onBlur={commitOpacity}
                          onPointerCancel={() => setOpacityDraft(null)}
                        />
                        <output>
                          {Math.round(
                            (opacityDraft()?.id === image().id
                              ? opacityDraft()!.value
                              : image().opacity) * 100,
                          )}
                          %
                        </output>
                      </label>
                    </article>
                  );
                }}
              </For>
              <Show when={!visual.activePcb()?.images.length}>
                <p class="muted">No images added.</p>
              </Show>
            </div>
              <NetsSidebar
                store={props.store}
                copper={copper}
                onFocus={focusOn}
              />
          </Show>
        </aside>
        <Show when={leftOpen()}>{separator("left")}</Show>
        <VisualCanvas
          cancelGeneration={cancelGeneration()}
          copper={copper}
          components={components}
          clipboard={clipboard}
          copperFrame={copperFrame()}
          store={props.store}
          selected={selected()}
          select={setSelected}
          onSelectionChange={setCanvasSelection}
          onImageActivate={activateImageLayer}
          onImageReadiness={ids => setReadyImages(new Set(ids))}
          selectionGeneration={selectionGeneration()}
          active={props.active}
          opacityDraft={opacityDraft()}
          tool={activeTool()}
          cropAlignment={cropAlignment()}
          flipX={flipX()}
          flipY={flipY()}
          overlay={overlayVisibility}
          focusBox={focusBox}
          probe={props.store.crossProbe}
          issueHighlight={issueHighlight()}
          onToolEnd={() => {
            setActiveTool(null);
            setToolProgress(null);
            setPrompt(null);
          }}
          onToolProgress={setToolProgress}
          onPrompt={(request, reply) => setPrompt({ request, reply })}
        />
        <Show when={rightOpen()}>{separator("right")}</Show>
        <aside
          class="ve-sidebar ve-right"
          aria-label="Selection details"
          style={{ width: rightOpen() ? `${rightWidth()}px` : "34px" }}
        >
          <div class="ve-heading">
            <Show when={rightOpen()}>
              <h2>Selection details</h2>
            </Show>
            <button
              class="ve-heading-toggle"
              aria-label={
                rightOpen()
                  ? "Hide selection details"
                  : "Show selection details"
              }
              aria-expanded={rightOpen()}
              onClick={() => setRightOpen(!rightOpen())}
            >
              {rightOpen() ? (
                <ActionIcon name="Chevron right" />
              ) : (
                <ActionIcon name="Chevron left" />
              )}
            </button>
          </div>
          <Show when={rightOpen()}>
            <Show
              when={isMultiSelected()}
              fallback={
                <Show when={!(props.store.electrical?.enabled && components.placementActive())} fallback={<p class="ve-placement-ready">Click the board to place the component.</p>}>
                  <Show when={components.current()} fallback={<copper.Inspector />}>
                    <components.Inspector />
                  </Show>
                </Show>
              }
            >
              <MultiSelectionInspector
                store={props.store}
                copper={copper}
                selection={canvasSelection}
              />
            </Show>
          </Show>
        </aside>
      </div>
      <TabScroller class="ve-tabs" label="Visual editor PCBs">
        <For each={visual.editor()?.pcbs}>
          {(pcb) => (
            <Show when={renaming() !== pcb.id} fallback={renameInput(true)}>
              <button
                aria-current={
                  visual.activePcb()?.id === pcb.id ? "true" : undefined
                }
                onClick={() => visual.activate(pcb.id)}
                onDblClick={() => startRename(pcb.id, pcb.name)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setTabMenu({
                    id: pcb.id,
                    name: pcb.name,
                    x: e.clientX,
                    y: e.clientY,
                    target: e.currentTarget,
                  });
                }}
                onKeyDown={(e) => {
                  if (e.key === "F2") startRename(pcb.id, pcb.name);
                  if (
                    e.key === "ContextMenu" ||
                    (e.shiftKey && e.key === "F10")
                  ) {
                    e.preventDefault();
                    const rect = e.currentTarget.getBoundingClientRect();
                    setTabMenu({
                      id: pcb.id,
                      name: pcb.name,
                      x: rect.left,
                      y: rect.top,
                      target: e.currentTarget,
                    });
                  }
                }}
              >
                {pcb.name}
              </button>
            </Show>
          )}
        </For>
        <button
          class="ve-tab-add"
          aria-label="Add visual PCB"
          title="Add visual PCB"
          disabled={!props.store.doc()}
          onClick={() => visual.addPcb()}
        >
          <ActionIcon name="Add" />
        </button>
      </TabScroller>
      <Show when={settingsOpen()}>
        <VisualSettingsModal
          store={props.store}
          restoreFocusTo={settingsButton ?? null}
          onClose={() => setSettingsOpen(false)}
          onCopperDefaults={(next) => copper.applyDefaults(next)}
        />
      </Show>
      <components.Manager />
      <copper.Dialog />
      <Show when={prompt()} keyed>
        {(state) => state.request.kind === "straighten" ? (
          <StraightenModal choice={state.request} restoreFocusTo={toolButtons.rotate ?? null}
            onConfirm={axis => { setPrompt(null); state.reply(axis); }}
            onCancel={() => { setPrompt(null); state.reply(null); }} />
        ) : (
          <ValuePromptModal
            title={
              state.request.kind === "calibrate"
                ? "Calibrate PCB scale"
                : `Set real ${state.request.axis === "x" ? "width" : "height"}`
            }
            message={
              state.request.kind === "calibrate"
                ? `Measured ${state.request.spanPx.toFixed(1)} px. Enter the real length in mm:`
                : `Measured ${state.request.spanPx.toFixed(1)} px. Enter the real ${state.request.axis === "x" ? "width" : "height"} in mm:`
            }
            unit="mm"
            skipLabel={
              state.request.kind === "resizeAxis" ? "Skip this axis" : undefined
            }
            restoreFocusTo={
              activeTool() ? (toolButtons[activeTool()!] ?? null) : null
            }
            onConfirm={(value) => {
              setPrompt(null);
              state.reply(value);
            }}
            onCancel={() => {
              setPrompt(null);
              state.reply(null);
            }}
          />
        )}
      </Show>
      <Show when={tabMenu()} keyed>
        {(menu) => (
          <ContextMenu
            x={menu.x}
            y={menu.y}
            restoreFocus={menu.target}
            onClose={() => setTabMenu(null)}
            items={[
              {
                label: "Delete PCB",
                run: () => {
                  const pcb = props.store
                    .doc()
                    ?.visualEditor?.pcbs.find((p) => p.id === menu.id);
                  // Name the full scope: deleting a PCB destroys its copper,
                  // components and schematic, not just the photographs the
                  // old message promised.
                  const copper =
                    (pcb?.traces?.length ?? 0) +
                    (pcb?.zones?.length ?? 0) +
                    (pcb?.vias?.length ?? 0);
                  const parts = [
                    pcb?.images.length
                      ? `${pcb.images.length} photograph${pcb.images.length === 1 ? "" : "s"}`
                      : "",
                    copper ? `${copper} copper element${copper === 1 ? "" : "s"}` : "",
                    pcb?.components?.length
                      ? `${pcb.components.length} placed component${pcb.components.length === 1 ? "" : "s"}`
                      : "",
                  ].filter(Boolean);
                  const scope = parts.length
                    ? ` Its ${parts.join(", ")} and schematic will be deleted too.`
                    : "";
                  if (window.confirm(`Delete PCB '${menu.name}'?${scope}`))
                    visual.deletePcb(menu.id);
                },
              },
            ]}
          />
        )}
      </Show>
    </div>
  );
}
