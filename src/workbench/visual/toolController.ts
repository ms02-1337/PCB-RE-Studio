// Pure visual-editor tool state machine (DOM-free, store-free). The canvas
// (VisualCanvas.tsx) feeds pointer/keyboard/view events in here and receives
// two things back: ToolIntents (document commits, prompts, toasts — executed
// by the caller against store.visual actions) and VisualToolOverlay
// descriptors (drawn in screen space by overlays.ts). High-frequency state
// lives in this controller, OUTSIDE the reactive store; every gesture commits
// at most one document mutation.
//
// Tool semantics (user-facing contract):
//  measure   — crosshair. Two modes: press-drag-release, or click → the line
//              follows the cursor → click again fixes it. The last line stays
//              visible until the next measurement or tool exit. Label shows
//              px always, mm only when the PCB has pxPerMm (else a hint).
//  calibrate — same interaction; when a span ≥ 2 px completes, emit
//              promptCalibrate; the modal reply commits PCB pxPerMm = span/mm.
//  rotate    — gizmo ring + knob at the image anchor (radius = quarter of the
//              image's smaller on-screen dimension, floored so it stays
//              grabbable). Drag the knob (or anywhere with Shift) to rotate
//              about the crop center; Shift snaps to 15°. Choose points along a
//              feature with click → move → click, then choose Horizontal or
//              Vertical in a modal. Knob movement is a render-only draft.
//  align     — 4 numbered features on the fixed reference, explicitly select
//              a different moving photograph, then its 4 matching features.
//              A magnifier loupe follows the cursor. After the 8th feature:
//              least-squares affine, composed left onto the moving image's
//              linear part (warp' = A·warp), anchor moves under A, residual
//              reported. Degenerate points → toast + markers reset.
//  crop      — an adjustable frame (Photoshop-style). It opens on the image's
//              CURRENT crop edge; 8 perimeter handles resize it (corners move
//              two edges, midpoints one), dragging inside moves it, dragging
//              outside replaces it with a fresh rectangle. All geometry lives
//              in either source axes or editor axes (horizontal/vertical),
//              constrained to original source coverage. While
//              the tool runs the renderer draws the photo through the frame
//              (previewCrop draft, anchor-pinned), so widening reveals
//              recoverable pixels; ENTER commits (integer rect, one undo
//              entry) and exits, ESC exits without committing.
//  resize    — step 1: drag a HORIZONTAL line across a known width (locked to
//              the anchor's y); step 2: a VERTICAL line (locked to anchor's x).
//              Each completed line prompts for the real mm; blank skips the
//              axis. factor = mm · pxPerMm / span; when pxPerMm is unset and
//              an axis is entered, that axis auto-calibrates (pxPerMm =
//              span/mm, factor 1). Applied as warp' = diag(fx,fy) · warp about
//              the image anchor (position unchanged).
//  deskew    — four corner handles over the selected photo (a 20%-inset rect
//              where the visible viewport overlaps the image footprint).
//              Drag a handle to pull that corner, or drag inside the quad to
//              translate all four. ENTER solves the perspective (quad corners
//              → an axis-aligned rect fitted inside the photo bounds) and
//              commits it as the image's non-destructive `perspective` field
//              (straightened source px, applied innermost); a failed solve
//              toasts the reason and keeps the quad for correction. ESC (the
//              canvas cancel path) exits without committing.

import type { CropRect, Point } from "../placement/projectDoc";
import type { Perspective3, VisualImage, Warp2 } from "./model";
import { constrainEditorFrame, editorCropPatch, editorFrameInside, initialEditorFrame, rectCorners, type CropAlignment, type CropPatch } from "./editorCrop";
import {
  composeWarpLeft,
  cropPatch,
  deskewHomography,
  imageAnchor,
  imageLinear,
  levelLine,
  maxResidualPx,
  rotationMatrix,
  snap15,
  solveAffine,
  sourceToWorld,
  visualCropRect,
  worldAabb,
  worldFootprint,
  worldToSource,
} from "./transform";
import { applyRotationPatch, lineRotation, rotationPatch, rotationPose, type RotationDraft, type StraightenChoice, type VisualToolResult } from "./rotation";
import { WARP_DET_MIN, composedWarpDet } from "./actions";
export type { RotationPatch } from "./rotation";

export type VisualToolId = "measure" | "calibrate" | "rotate" | "align" | "crop" | "resize" | "deskew";

/** Document commits and UI prompts emitted by the controller. The caller
 * executes them: commits via store.visual actions (one mutate per commit),
 * prompts by opening the value modal, toasts as transient messages. */
export type ToolIntent =
  | { kind: "promptCalibrate"; spanPx: number }
  | { kind: "commitCalibrate"; pxPerMm: number }
  | { kind: "promptResizeAxis"; axis: "x" | "y"; spanPx: number }
  | ({ kind: "commitRotation" } & RotationDraft)
  | ({ kind: "promptStraighten"; imageId: string; expectedPose: string } & StraightenChoice)
  | { kind: "commitCrop"; imageId: string; expected: CropRect; expectedPose: string; patch: CropPatch }
  | { kind: "commitAlign"; imageId: string; expectedPose: string; referenceId: string; referencePose: string; patch: { x: number; y: number; warp: Warp2 }; residualPx: number }
  | { kind: "commitResize"; imageId: string; warp: Warp2 }
  | { kind: "commitDeskew"; imageId: string; perspective: Perspective3 }
  | { kind: "toast"; message: string };

/** View state injected by the canvas so the controller can convert between
 * world and CSS-screen coordinates (including view flips) for hit thresholds
 * and gizmo geometry. Pure data; tests inject identity views. */
export interface OverlayView {
  scale: number;
  offsetX: number;
  offsetY: number;
  /** Visual-only whole-canvas mirroring (toolbar flip buttons). */
  flipX: boolean;
  flipY: boolean;
  width: number;
  height: number;
}

/** Screen-space overlay descriptors; geometry is in WORLD px unless a field
 * is explicitly screen (the loupe anchor tracks the cursor). overlays.ts
 * maps world → screen (applying view flips) when drawing. */
export type VisualToolOverlay =
  | { kind: "banner"; text: string; tone: "neutral" | "accent" | "danger" }
  | { kind: "measure"; a: Point; b: Point; label: string; hint?: string; live: boolean }
  | { kind: "rotateGizmo"; center: Point; knob: Point; /** World-space ring radius. */ radius: number; dragging: boolean; line?: { a: Point; b: Point; axis: "horizontal" | "vertical" } }
  | { kind: "alignMarkers"; points: Array<{ p: Point; index: number; phase: "moving" | "reference" }>; loupe: { at: Point } | null }
  | { kind: "cropFrame"; /** Frame outline polygon (world space, ≥ 4 pts, TL TR BR BL). */ polygon: Point[]; /** 8 perimeter handle positions (world space). */ handles: Point[]; /** Rule-of-thirds segments (world space), perspective-exact from the controller. */ grid: Array<{ a: Point; b: Point }>; /** Index of the grabbed handle, or null. */ dragging: number | null; /** True while the whole frame translates. */ moving: boolean }
  | { kind: "resizeLine"; a: Point; b: Point; axis: "x" | "y"; step: 1 | 2 }
  | { kind: "deskewQuad"; corners: Point[]; /** Index of the corner being dragged, or null. */ dragging: number | null; /** True while the whole quad translates. */ moving: boolean };

export interface VisualPointerEvent {
  phase: "down" | "move" | "up";
  world: Point;
  screen: Point;
  shift: boolean;
}

// ---------------------------------------------------------------------------
// The VisualToolController interface is a FROZEN contract; the canvas and
// panel are built against these signatures.
// ---------------------------------------------------------------------------

export interface VisualToolController {
  /** Activate against a captured image; Align starts with the fixed reference.
   * Locked moving images are rejected. Re-begin replaces prior state. */
  begin(tool: VisualToolId, image: VisualImage, pxPerMm: number | undefined): ToolIntent[];
  /** After four reference points, explicitly choose the different moving photo.
   * Changing it discards only its matching points, preserving the reference. */
  selectAlignImage(image: VisualImage): ToolIntent[];
  alignment(): { reference: VisualImage; moving: VisualImage | null } | null;
  /** Esc: cancel any in-progress gesture and exit the tool. */
  cancel(): ToolIntent[];
  /** The active tool, or null when idle. */
  tool(): VisualToolId | null;
  /** The captured target image id, or null when idle. */
  targetId(): string | null;
  /** Current view for hit thresholds and gizmo geometry; call on every
   * view change (zoom, pan, flip, resize) before overlay(). */
  update(view: OverlayView): void;
  pointer(e: VisualPointerEvent): ToolIntent[];
  /** Cursor tracking without buttons (click-click measure follow, loupe). */
  hover(world: Point): void;
  /** Numeric measurement reply, or an explicit line axis for Rotate; null cancels. */
  modalResult(value: VisualToolResult): ToolIntent[];
  /** Transient knob pose for the renderer; never touches document/history. */
  previewRotation(): RotationDraft | null;
  /** Transient crop-frame draft for the renderer (the anchor-compensated
   * patch plus the complete pose the image must still carry); never touches
   * document/history. Null outside the crop tool. */
  previewCrop(): { imageId: string; expected: CropRect; expectedPose: string; patch: CropPatch } | null;
  setCropAlignment(alignment: CropAlignment): void;
  /** Keyboard for the active tool (deskew/crop: Enter applies, Escape cancels
   * via the canvas cancel path). Unhandled keys return [] so the canvas keeps
   * its own shortcuts. Mirrors the CopperEditor key() precedent. */
  key(key: string): ToolIntent[];
  /** In-progress point count for Align or Rotate's line ({placed, total}); null
   * for the other tools. Lets the panel confirm before an action would
   * discard placed points. Additive like key(); no commit semantics. */
  progress(): { placed: number; total: number } | null;
  /** Overlay items to draw this frame; empty when idle. */
  overlay(): VisualToolOverlay[];
}

// ---------------------------------------------------------------------------
// Implementation. All pixel thresholds that "feel like" screen sizes are in
// CSS screen px; world-space equivalents divide by view.scale.
// ---------------------------------------------------------------------------

const CLICK_SLOP_PX = 3; // measure/calibrate: up within this of down = click
const MIN_SPAN_WORLD_PX = 2; // measure/calibrate: completed line minimum
const KNOB_SCREEN_PX = 11; // rotate gizmo knob radius
const KNOB_GRAB_SLACK_PX = 6; // extra grab tolerance around the knob
const LEVEL_LINE_MIN_PX = 8; // rotate level-line minimum screen span
const GIZMO_MIN_SCREEN_R_PX = 14; // ring stays grabbable when the image is tiny
const CROP_MIN_SCREEN_PX = 4; // crop new-rect drag minimum screen span
const CROP_MIN_SOURCE_PX = 1; // crop frame minimum per axis in source px
const CROP_HANDLE_GRAB_PX = 12; // crop frame handle grab radius (screen px)
const RESIZE_LINE_MIN_PX = 8; // resize reference line minimum screen span
const RESIZE_NOOP_EPS = 1e-4; // both factors within this of 1 = no-op
const ROTATION_EPS = 1e-9; // gizmo released without turning = no commit
const CORNER_GRAB_PX = 14; // deskew: nearest-corner grab radius (screen px)
/** Apply/Cancel pills shared by the frame tools (Deskew and Crop), drawn
 * top-center under the banner by overlays. v1 is visual + keyboard-operated
 * (ENTER/ESC); pointer activation is not wired. Geometry is shared through
 * these constants. */
export const TOOL_PILL = { width: 64, height: 22, gap: 8, top: 38 } as const;

interface MeasureState {
  kind: "measure" | "calibrate";
  image: VisualImage;
  pxPerMm: number | undefined;
  phase: "idle" | "dragging" | "pending" | "fixed";
  a: Point;
  b: Point | null;
  downScreen: Point | null;
  /** Calibrate: span of the line that prompted the modal. */
  pendingSpanPx: number | null;
}

interface RotateState {
  kind: "rotate";
  image: VisualImage;
  gizmo: null | { startAngleDeg: number; startAxisDeg: number; deltaDeg: number };
  line: null | { a: Point; b: Point; awaiting: boolean };
}

interface AlignState {
  kind: "align";
  image: VisualImage;
  moving: VisualImage | null;
  points: Point[]; // 0..3 fixed reference, 4..7 moving (world space)
  loupe: Point | null;
}

interface CropState {
  kind: "crop";
  image: VisualImage;
  alignment: CropAlignment;
  /** Adjustable frame in source or world pixels, according to alignment.
   * Image-axis frames round on Apply; editor-axis quads retain precision. */
  frame: CropRect;
  /** The crop rect at begin: Enter with an unchanged frame exits silently. */
  initial: CropRect;
  drag: null | {
    mode: "handle" | "inside" | "rect";
    /** Grabbed perimeter handle index (0..7; −1 for inside/rect). */
    handle: number;
    startSource: Point;
    startFrame: CropRect;
    downScreen: Point;
  };
}

interface ResizeState {
  kind: "resize";
  image: VisualImage;
  pxPerMm: number | undefined;
  step: 1 | 2;
  fx: number;
  fy: number;
  line: null | { a: Point; b: Point };
  drag: null | { anchor: Point; downScreen: Point };
  awaiting: null | { axis: "x" | "y"; spanPx: number };
}

interface DeskewState {
  kind: "deskew";
  image: VisualImage;
  /** Quad corners in WORLD px, TL,TR,BR,BL order. */
  corners: Point[];
  drag: null | {
    corner: 0 | 1 | 2 | 3 | "inside";
    startWorld: Point;
    startCorners: Point[];
  };
  moved: boolean;
}

type ActiveTool = MeasureState | RotateState | AlignState | CropState | ResizeState | DeskewState;

const dist = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

const deg = (rad: number): number => (rad * 180) / Math.PI;

function clampInt(value: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, Math.round(value)));
}

/** Normalized source-px rect between two corners, integer-clamped into the
 * image; degenerate axes collapse to 0 so the caller's min-size check fires. */
function clampedSourceRect(image: VisualImage, a: Point, b: Point): CropRect {
  const x0 = clampInt(Math.min(a.x, b.x), 0, image.width);
  const x1 = clampInt(Math.max(a.x, b.x), 0, image.width);
  const y0 = clampInt(Math.min(a.y, b.y), 0, image.height);
  const y1 = clampInt(Math.max(a.y, b.y), 0, image.height);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function createVisualToolController(): VisualToolController {
  let activeTool: VisualToolId | null = null;
  let active: ActiveTool | null = null;
  let view = { scale: 1, offsetX: 0, offsetY: 0, flipX: false, flipY: false, width: 800, height: 600 } as OverlayView;

  const clear = (): void => {
    activeTool = null;
    active = null;
  };

  /** World → CSS screen px (view flips mirror about the canvas center). */
  const toScreen = (p: Point): Point => ({
    x: view.flipX ? view.width - (p.x * view.scale + view.offsetX) : p.x * view.scale + view.offsetX,
    y: view.flipY ? view.height - (p.y * view.scale + view.offsetY) : p.y * view.scale + view.offsetY,
  });

  const banner = (text: string): VisualToolOverlay => ({ kind: "banner", text, tone: "accent" });

  // ---- rotate helpers ----------------------------------------------------

  const gizmoGeometry = (image: VisualImage): { center: Point; radius: number; knob: Point } => {
    const center = imageAnchor(image);
    const box = worldAabb([image]);
    const radius = Math.max(GIZMO_MIN_SCREEN_R_PX / Math.max(view.scale, 1e-6), Math.min(box.right - box.left, box.bottom - box.top) / 4);
    const L = imageLinear(image);
    const m = Math.hypot(L.a, L.b) || 1;
    const knob = { x: center.x + (L.a / m) * radius, y: center.y + (L.b / m) * radius };
    return { center, radius, knob };
  };

  /** World-space rotation delta → document patch. The linear part becomes
   * R(δ)·L, representable in exactly one of three ways:
   * a) warp present → fold R(δ) into it (rotation/flip/scale untouched);
   * b) no warp and flipH === flipV (F = ±I commutes) → into `rotation`;
   * c) no warp and a single-axis flip (R(δ)·F does not fold into F·R(δ′))
   *    → a fresh warp, rotation field untouched. Never rotation:null + warp. */
  const rotationDraft = (s: RotateState, delta: number): RotationDraft => ({
    imageId: s.image.id, expectedPose: rotationPose(s.image), patch: rotationPatch(s.image, delta),
  });
  const commitRotation = (s: RotateState, delta: number): ToolIntent[] => {
    if (Math.abs(delta) < ROTATION_EPS) return [];
    const draft = rotationDraft(s, delta);
    s.image = applyRotationPatch(s.image, draft.patch);
    return [{ kind: "commitRotation", ...draft }];
  };

  // ---- measure / calibrate -------------------------------------------------

  /** A line completed in either mode: measure keeps it fixed; calibrate
   * prompts and clears. Sub-minimum spans reset to empty in both. */
  const completeLine = (s: MeasureState, end: Point): ToolIntent[] => {
    const span = dist(s.a, end);
    if (span < MIN_SPAN_WORLD_PX) {
      s.phase = "idle";
      s.b = null;
      return [];
    }
    if (s.kind === "calibrate") {
      s.phase = "idle";
      s.b = null;
      s.pendingSpanPx = span;
      return [{ kind: "promptCalibrate", spanPx: span }];
    }
    s.b = end;
    s.phase = "fixed";
    return [];
  };

  const measureDown = (s: MeasureState, e: VisualPointerEvent): ToolIntent[] => {
    if (s.phase === "pending") return completeLine(s, e.world); // click 2 fixes
    s.phase = "dragging"; // fresh gesture (or restart of a lost one)
    s.a = e.world;
    s.b = e.world;
    s.downScreen = e.screen;
    return [];
  };

  const measureMove = (s: MeasureState, e: VisualPointerEvent): ToolIntent[] => {
    if (s.phase === "dragging") s.b = e.world;
    return [];
  };

  const measureUp = (s: MeasureState, e: VisualPointerEvent): ToolIntent[] => {
    if (s.phase !== "dragging" || !s.downScreen) return [];
    s.b = e.world;
    if (dist(s.downScreen, e.screen) < CLICK_SLOP_PX) {
      s.phase = "pending"; // click: the line follows hover until clicked again
      return [];
    }
    return completeLine(s, e.world); // drag-finish
  };

  const measureOverlay = (s: MeasureState): VisualToolOverlay[] => {
    const text = `${s.kind === "measure" ? "MEASURE" : "CALIBRATE"} — drag or click-click; Esc exits`;
    if (!s.b || s.phase === "idle") return [banner(text)];
    const px = dist(s.a, s.b);
    const label = s.pxPerMm === undefined ? `${px.toFixed(1)} px` : `${px.toFixed(1)} px = ${(px / s.pxPerMm).toFixed(2)} mm`;
    const hint = s.pxPerMm === undefined ? "Calibrate to show mm" : undefined;
    const item: VisualToolOverlay = hint === undefined
      ? { kind: "measure", a: s.a, b: s.b, label, live: s.phase === "dragging" || s.phase === "pending" }
      : { kind: "measure", a: s.a, b: s.b, label, hint, live: s.phase === "dragging" || s.phase === "pending" };
    return [banner(text), item];
  };

  const calibrateModal = (s: MeasureState, value: number | null): ToolIntent[] => {
    if (s.pendingSpanPx === null) return [];
    const spanPx = s.pendingSpanPx;
    s.pendingSpanPx = null;
    if (value !== null && value > 0) return [{ kind: "commitCalibrate", pxPerMm: spanPx / value }];
    return []; // 0 = no reply worth using, null = dismissed
  };

  // ---- rotate ---------------------------------------------------------------

  const rotateDown = (s: RotateState, e: VisualPointerEvent): ToolIntent[] => {
    if (s.line?.awaiting) return [];
    const pointOnPhoto = () => {
      const p = worldToSource(s.image, e.world), r = visualCropRect(s.image);
      return Number.isFinite(p.x) && Number.isFinite(p.y) &&
        p.x >= r.x - 1e-6 && p.x <= r.x + r.w + 1e-6 && p.y >= r.y - 1e-6 && p.y <= r.y + r.h + 1e-6;
    };
    if (s.line) {
      if (!pointOnPhoto()) return [{ kind: "toast", message: "Choose a point on the selected photograph." }];
      if (dist(toScreen(s.line.a), e.screen) < LEVEL_LINE_MIN_PX) return [shortLineToast];
      const horizontal = lineRotation(s.line.a, e.world, "horizontal");
      const vertical = lineRotation(s.line.a, e.world, "vertical");
      if (horizontal === null || vertical === null) return [shortLineToast];
      s.line.b = e.world;
      s.line.awaiting = true;
      return [{ kind: "promptStraighten", imageId: s.image.id, expectedPose: rotationPose(s.image),
        imageName: s.image.name, horizontal, vertical, axis: Math.abs(horizontal) <= Math.abs(vertical) ? "horizontal" : "vertical" }];
    }
    const g = gizmoGeometry(s.image);
    if (dist(toScreen(g.knob), e.screen) <= KNOB_SCREEN_PX + KNOB_GRAB_SLACK_PX || e.shift) {
      s.line = null;
      s.gizmo = {
        startAngleDeg: deg(Math.atan2(e.world.y - g.center.y, e.world.x - g.center.x)),
        startAxisDeg: deg(Math.atan2(g.knob.y - g.center.y, g.knob.x - g.center.x)),
        deltaDeg: 0,
      };
    } else {
      if (!pointOnPhoto()) return [{ kind: "toast", message: "Choose a point on the selected photograph." }];
      s.gizmo = null;
      s.line = { a: e.world, b: e.world, awaiting: false };
    }
    return [];
  };

  const rotateMove = (s: RotateState, e: VisualPointerEvent): ToolIntent[] => {
    if (s.gizmo) {
      const g = gizmoGeometry(s.image);
      const angleDeg = deg(Math.atan2(e.world.y - g.center.y, e.world.x - g.center.x));
      const delta = angleDeg - s.gizmo.startAngleDeg;
      s.gizmo.deltaDeg = Math.abs(delta) < ROTATION_EPS ? 0
        : e.shift ? snap15(s.gizmo.startAxisDeg + delta) - s.gizmo.startAxisDeg : delta;
    } else if (s.line && !s.line.awaiting) {
      s.line.b = e.world;
    }
    return [];
  };

  const shortLineToast: ToolIntent = { kind: "toast", message: "Points too close — choose a second point farther along the feature." };

  const rotateUp = (s: RotateState, e: VisualPointerEvent): ToolIntent[] => {
    if (s.gizmo) {
      rotateMove(s, e); // the release coordinate is final, even without a last move event
      const deltaDeg = s.gizmo.deltaDeg;
      s.gizmo = null;
      if (Math.abs(deltaDeg) < ROTATION_EPS) return []; // knob grab with no turn
      return commitRotation(s, deltaDeg);
    }
    return []; // point placement is click-click; releasing never levels the image
  };

  const rotateModal = (s: RotateState, value: VisualToolResult): ToolIntent[] => {
    if (!s.line?.awaiting) return [];
    if (value !== null && value !== "horizontal" && value !== "vertical") return [];
    const line = s.line;
    s.line = null;
    if (value === null) return [];
    const delta = lineRotation(line.a, line.b, value);
    if (delta === null) return [];
    const intents = commitRotation(s, delta);
    return [...intents, { kind: "toast", message: intents.length ? `Straightened to ${value}` : `Already ${value}` }];
  };

  const rotateOverlay = (s: RotateState): VisualToolOverlay[] => {
    const g = gizmoGeometry(s.image);
    // The knob shows the WOULD-BE +x axis: the current axis rotated by the
    // live delta (identity when not dragging).
    const deltaDeg = s.gizmo ? s.gizmo.deltaDeg : 0;
    const R = rotationMatrix(deltaDeg);
    const L = imageLinear(s.image);
    const rx = R.a * L.a + R.c * L.b;
    const ry = R.b * L.a + R.d * L.b;
    const m = Math.hypot(rx, ry) || 1;
    const knob = { x: g.center.x + (rx / m) * g.radius, y: g.center.y + (ry / m) * g.radius };
    const base = { kind: "rotateGizmo", center: g.center, knob, radius: g.radius, dragging: s.gizmo !== null } as const;
    if (!s.line) return [banner("ROTATE — drag the knob for live rotation (Shift snaps to 15°), or click the first point on a feature; Esc exits"), base];
    const level = levelLine(s.line.a, s.line.b);
    const item: VisualToolOverlay = { ...base, line: { a: s.line.a, b: s.line.b, axis: level ? level.axis : "horizontal" } };
    return [banner(s.line.awaiting ? "ROTATE — choose Horizontal or Vertical in the dialog" : "ROTATE — click the second point, then choose Horizontal or Vertical; Backspace resets; Esc exits"), item];
  };

  // ---- align ----------------------------------------------------------------

  const alignDown = (s: AlignState, e: VisualPointerEvent): ToolIntent[] => {
    if (s.points.length >= 4 && !s.moving)
      return [{ kind: "toast", message: "Select a different photograph to align to the reference" }];
    if (s.points.length >= 8) return [];
    s.points.push(e.world);
    if (s.points.length < 8) return [];
    const ref = s.points.slice(0, 4);
    const mov = s.points.slice(4);
    const T = solveAffine(mov, ref);
    if (!T) {
      s.points = []; // stay in the tool, start over
      s.moving = null;
      return [{ kind: "toast", message: "Points are collinear — alignment aborted" }];
    }
    // solveAffine only rejects degeneracy of the MOVING points; a collinear
    // reference quad still yields a singular (or near-singular) affine whose
    // warp cleanWarp would drop while the x/y translation half-commits.
    if (Math.abs(T.a * T.d - T.b * T.c) < 1e-6) {
      s.points = [];
      s.moving = null;
      return [{ kind: "toast", message: "Reference points are collinear — alignment aborted" }];
    }
    const image = s.moving!;
    // Even a non-degenerate A collapses a photograph whose existing warp is
    // squeezed hard enough (det(A·warp) = det(A)·det(warp) ≤ 1e-9). The store
    // would drop that warp while the patch's x/y still land — abort instead.
    if (
      Math.abs(composedWarpDet(image.warp ?? null, { a: T.a, b: T.b, c: T.c, d: T.d })) <=
      WARP_DET_MIN
    ) {
      s.points = [];
      s.moving = null;
      return [{ kind: "toast", message: "Alignment would collapse the photograph — aborted" }];
    }
    const r = visualCropRect(image);
    const t = imageAnchor(image);
    const residualPx = maxResidualPx(T, mov, ref);
    const patch = {
      x: T.a * t.x + T.c * t.y + T.e - (r.x + r.w / 2),
      y: T.b * t.x + T.d * t.y + T.f - (r.y + r.h / 2),
      warp: composeWarpLeft(image.warp ?? null, { a: T.a, b: T.b, c: T.c, d: T.d }),
    };
    const intents: ToolIntent[] = [
      { kind: "commitAlign", imageId: image.id, expectedPose: rotationPose(image), referenceId: s.image.id, referencePose: rotationPose(s.image), patch, residualPx },
      { kind: "toast", message: `Aligned (max residual ${residualPx.toFixed(1)} px)` },
    ];
    clear(); // done: exit the tool
    return intents;
  };

  const alignOverlay = (s: AlignState): VisualToolOverlay[] => {
    const n = (s.points.length % 4) + 1;
    const text = s.points.length < 4
      ? `ALIGN 1/2 — reference "${s.image.name}": click feature ${n}/4`
      : !s.moving
        ? `ALIGN — select a different photograph in Images or on the canvas to align to "${s.image.name}"`
        : `ALIGN 2/2 — moving "${s.moving.name}": click matching feature ${n}/4`;
    const points = s.points.map((p, i) => ({ p, index: (i % 4) + 1, phase: i < 4 ? ("reference" as const) : ("moving" as const) }));
    return [
      banner(text),
      { kind: "banner", text: "Esc exits · Backspace removes the last point", tone: "neutral" },
      { kind: "alignMarkers", points, loupe: s.loupe ? { at: s.loupe } : null },
    ];
  };

  // ---- crop (adjustable frame, Photoshop-style) ----------------------------

  /** Which frame edges each perimeter handle controls (cycle: 0 TL, 1 top,
   * 2 TR, 3 right, 4 BR, 5 bottom, 6 BL, 7 left). */
  const cropHandleEdges = (handle: number): { left: boolean; right: boolean; top: boolean; bottom: boolean } => ({
    left: handle === 0 || handle === 6 || handle === 7,
    right: handle === 2 || handle === 3 || handle === 4,
    top: handle === 0 || handle === 1 || handle === 2,
    bottom: handle === 4 || handle === 5 || handle === 6,
  });

  /** The 8 handle positions of a frame rect in world space: source-space
   * perimeter points mapped through the image pipeline, so they stay glued
   * under rotation/warp/deskew. */
  const cropFrameHandles = (image: VisualImage | null, frame: CropRect): Point[] => {
    const x0 = frame.x, y0 = frame.y, x1 = frame.x + frame.w, y1 = frame.y + frame.h;
    return [
      { x: x0, y: y0 }, { x: (x0 + x1) / 2, y: y0 }, { x: x1, y: y0 }, { x: x1, y: (y0 + y1) / 2 },
      { x: x1, y: y1 }, { x: (x0 + x1) / 2, y: y1 }, { x: x0, y: y1 }, { x: x0, y: (y0 + y1) / 2 },
    ].map((p) => image ? sourceToWorld(image, p) : p);
  };

  const cropFramePolygon = (image: VisualImage | null, frame: CropRect): Point[] =>
    [
      { x: frame.x, y: frame.y },
      { x: frame.x + frame.w, y: frame.y },
      { x: frame.x + frame.w, y: frame.y + frame.h },
      { x: frame.x, y: frame.y + frame.h },
    ].map((p) => image ? sourceToWorld(image, p) : p);

  /** Rule-of-thirds segments in world space: 2 vertical + 2 horizontal,
   * mapped from source space so they stay exact under perspective (ratios
   * are not preserved along edges, so interpolating the outline would drift). */
  const cropFrameGrid = (image: VisualImage | null, frame: CropRect): Array<{ a: Point; b: Point }> => {
    const { x, y, w, h } = frame;
    return ([
      { a: { x: x + w / 3, y }, b: { x: x + w / 3, y: y + h } },
      { a: { x: x + (2 * w) / 3, y }, b: { x: x + (2 * w) / 3, y: y + h } },
      { a: { x, y: y + h / 3 }, b: { x: x + w, y: y + h / 3 } },
      { a: { x, y: y + (2 * h) / 3 }, b: { x: x + w, y: y + (2 * h) / 3 } },
    ] as Array<{ a: Point; b: Point }>).map((line) => ({
      a: image ? sourceToWorld(image, line.a) : line.a,
      b: image ? sourceToWorld(image, line.b) : line.b,
    }));
  };

  const sourceInFrame = (source: Point, frame: CropRect): boolean =>
    source.x >= frame.x - 1e-6 && source.x <= frame.x + frame.w + 1e-6 &&
    source.y >= frame.y - 1e-6 && source.y <= frame.y + frame.h + 1e-6;

  /** Handle drag: the controlled edges follow the cursor (clamped into the
   * source bounds) and never cross their opposite edge minus the 1 px
   * minimum, so the frame cannot invert or collapse. */
  const frameFromHandleDrag = (image: VisualImage, start: CropRect, handle: number, at: Point): CropRect => {
    const p = {
      x: Math.max(0, Math.min(at.x, image.width)),
      y: Math.max(0, Math.min(at.y, image.height)),
    };
    const edges = cropHandleEdges(handle);
    const min = CROP_MIN_SOURCE_PX;
    let x0 = start.x, y0 = start.y, x1 = start.x + start.w, y1 = start.y + start.h;
    if (edges.left) x0 = Math.max(0, Math.min(p.x, x1 - min));
    if (edges.right) x1 = Math.max(x0 + min, Math.min(p.x, image.width));
    if (edges.top) y0 = Math.max(0, Math.min(p.y, y1 - min));
    if (edges.bottom) y1 = Math.max(y0 + min, Math.min(p.y, image.height));
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  };

  /** Inside drag: translate the frame, clamped so it stays inside the source
   * bounds; its size never changes. */
  const frameFromInsideDrag = (image: VisualImage, start: CropRect, from: Point, to: Point): CropRect => ({
    x: Math.max(0, Math.min(start.x + to.x - from.x, image.width - start.w)),
    y: Math.max(0, Math.min(start.y + to.y - from.y, image.height - start.h)),
    w: start.w,
    h: start.h,
  });

  /** Outside drag: the normalized rect between two source points, clamped
   * into the bounds (floats; the up-handler rejects degenerate rects). */
  const frameFromRectDrag = (image: VisualImage, a: Point, b: Point): CropRect => ({
    x: Math.max(0, Math.min(a.x, b.x)),
    y: Math.max(0, Math.min(a.y, b.y)),
    w: Math.min(image.width, Math.max(a.x, b.x)) - Math.max(0, Math.min(a.x, b.x)),
    h: Math.min(image.height, Math.max(a.y, b.y)) - Math.max(0, Math.min(a.y, b.y)),
  });

  const cropDown = (s: CropState, e: VisualPointerEvent): ToolIntent[] => {
    const source = s.alignment === "editor" ? e.world : worldToSource(s.image, e.world);
    let handle = -1;
    let nearest = CROP_HANDLE_GRAB_PX;
    cropFrameHandles(s.alignment === "editor" ? null : s.image, s.frame).forEach((world, index) => {
      const d = dist(world, e.world) * view.scale; // world → screen px
      if (d < nearest) {
        nearest = d;
        handle = index;
      }
    });
    const mode = handle >= 0 ? "handle" : sourceInFrame(source, s.frame) ? "inside" : "rect";
    if (s.alignment === "editor" && mode === "rect" && !editorFrameInside(s.image, { x: source.x, y: source.y, w: 0, h: 0 })) {
      s.drag = null;
      return [{ kind: "toast", message: "Start the crop rectangle inside the photograph" }];
    }
    s.drag = { mode, handle, startSource: source, startFrame: { ...s.frame }, downScreen: e.screen };
    return [];
  };

  const cropMove = (s: CropState, e: VisualPointerEvent): ToolIntent[] => {
    const drag = s.drag;
    if (!drag) return [];
    const source = s.alignment === "editor" ? e.world : worldToSource(s.image, e.world);
    if (s.alignment === "editor") {
      const start = drag.startFrame;
      let wanted: CropRect;
      if (drag.mode === "inside") wanted = { ...start, x: start.x + source.x - drag.startSource.x, y: start.y + source.y - drag.startSource.y };
      else if (drag.mode === "handle") {
        const edges = cropHandleEdges(drag.handle), min = 1e-4;
        const x0 = edges.left ? Math.min(source.x, start.x + start.w - min) : start.x;
        const y0 = edges.top ? Math.min(source.y, start.y + start.h - min) : start.y;
        const x1 = edges.right ? Math.max(source.x, start.x + min) : start.x + start.w;
        const y1 = edges.bottom ? Math.max(source.y, start.y + min) : start.y + start.h;
        wanted = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
      } else {
        const a = drag.startSource;
        const zero = { x: a.x, y: a.y, w: 0, h: 0 };
        if (!editorFrameInside(s.image, zero)) return [];
        wanted = { x: Math.min(a.x, source.x), y: Math.min(a.y, source.y), w: Math.abs(a.x - source.x), h: Math.abs(a.y - source.y) };
        s.frame = constrainEditorFrame(s.image, zero, wanted);
        return [];
      }
      s.frame = constrainEditorFrame(s.image, start, wanted);
      return [];
    }
    if (drag.mode === "handle") s.frame = frameFromHandleDrag(s.image, drag.startFrame, drag.handle, source);
    else if (drag.mode === "inside") s.frame = frameFromInsideDrag(s.image, drag.startFrame, drag.startSource, source);
    else s.frame = frameFromRectDrag(s.image, drag.startSource, source);
    return [];
  };

  const cropUp = (s: CropState, e: VisualPointerEvent): ToolIntent[] => {
    const drag = s.drag;
    if (!drag) return [];
    cropMove(s, e); // pointer-up is authoritative even without a final move
    s.drag = null;
    if (drag.mode !== "rect") return [];
    // A replaced rectangle must be usable: click-sized or sub-pixel rects
    // keep the previous frame (the toast teaches the minimum).
    const rect = s.alignment === "editor" ? s.frame : clampedSourceRect(s.image, drag.startSource, worldToSource(s.image, e.world));
    if (rect.w < CROP_MIN_SOURCE_PX || rect.h < CROP_MIN_SOURCE_PX || dist(drag.downScreen, e.screen) < CROP_MIN_SCREEN_PX) {
      s.frame = drag.startFrame;
      return [{ kind: "toast", message: "Crop area too small — try again" }];
    }
    return [];
  };

  /** ENTER: commit the frame (integer rect, every source pixel pinned at its
   * current world position — the same patch the live draft rendered, so
   * nothing shifts on apply) and exit. An untouched frame exits silently. */
  const cropApply = (s: CropState): ToolIntent[] => {
    if (s.alignment === "editor") {
      const patch = editorCropPatch(s.image, s.frame);
      if (!patch) return [{ kind: "toast", message: "Crop area too small or outside the photograph" }];
      clear();
      // An existing editor-axis crop can be reopened and applied without a write.
      const corners = rectCorners(s.frame);
      if (worldFootprint(s.image).every(p => corners.some(q => dist(p, q) < 1e-7))) return [];
      return [{ kind: "commitCrop", imageId: s.image.id, expected: s.initial, expectedPose: rotationPose(s.image), patch }, { kind: "toast", message: "Cropped" }];
    }
    const frame = clampedSourceRect(
      s.image,
      { x: s.frame.x, y: s.frame.y },
      { x: s.frame.x + s.frame.w, y: s.frame.y + s.frame.h },
    );
    const unchanged =
      frame.x === s.initial.x && frame.y === s.initial.y && frame.w === s.initial.w && frame.h === s.initial.h;
    clear(); // done: exit the tool either way
    if (unchanged && !s.image.cropQuad) return [];
    return [
      { kind: "commitCrop", imageId: s.image.id, expected: s.initial, expectedPose: rotationPose(s.image), patch: { ...cropPatch(s.image, frame), cropQuad: null } },
      { kind: "toast", message: "Cropped" },
    ];
  };

  const cropOverlay = (s: CropState): VisualToolOverlay[] => [
    banner(`CROP (${s.alignment === "editor" ? "editor axes" : "image axes"}) — drag handles or inside; ENTER applies, ESC cancels`),
    { kind: "banner", text: "Drag outside the frame to draw a new one", tone: "neutral" },
    {
      kind: "cropFrame",
      polygon: cropFramePolygon(s.alignment === "editor" ? null : s.image, s.frame),
      handles: cropFrameHandles(s.alignment === "editor" ? null : s.image, s.frame),
      grid: cropFrameGrid(s.alignment === "editor" ? null : s.image, s.frame),
      dragging: s.drag?.mode === "handle" ? s.drag.handle : null,
      moving: s.drag?.mode === "inside",
    },
  ];

  // ---- resize ---------------------------------------------------------------

  const resizeDown = (s: ResizeState, e: VisualPointerEvent): ToolIntent[] => {
    if (s.awaiting) return []; // modal open: gestures paused
    s.drag = { anchor: e.world, downScreen: e.screen };
    s.line = { a: e.world, b: e.world };
    return [];
  };

  const resizeMove = (s: ResizeState, e: VisualPointerEvent): ToolIntent[] => {
    if (!s.drag) return [];
    // Lock the second point to the axis being calibrated so the span is unambiguous.
    s.line = s.step === 1
      ? { a: s.drag.anchor, b: { x: e.world.x, y: s.drag.anchor.y } }
      : { a: s.drag.anchor, b: { x: s.drag.anchor.x, y: e.world.y } };
    return [];
  };

  const resizeUp = (s: ResizeState, e: VisualPointerEvent): ToolIntent[] => {
    const drag = s.drag;
    if (!drag || !s.line) return [];
    s.drag = null;
    // The up position is final: lock it to the axis being calibrated.
    const b = s.step === 1 ? { x: e.world.x, y: drag.anchor.y } : { x: drag.anchor.x, y: e.world.y };
    s.line = { a: drag.anchor, b };
    if (dist(drag.downScreen, e.screen) < RESIZE_LINE_MIN_PX) {
      s.line = null;
      return [{ kind: "toast", message: s.step === 1 ? "Drag across a feature of known width" : "Drag across a feature of known height" }];
    }
    const axis = s.step === 1 ? ("x" as const) : ("y" as const);
    const spanPx = axis === "x" ? Math.abs(b.x - drag.anchor.x) : Math.abs(b.y - drag.anchor.y);
    s.awaiting = { axis, spanPx };
    return [{ kind: "promptResizeAxis", axis, spanPx }];
  };

  const finishResize = (s: ResizeState): ToolIntent[] => {
    const { fx, fy } = s;
    const image = s.image;
    clear();
    if (Math.abs(fx - 1) < RESIZE_NOOP_EPS && Math.abs(fy - 1) < RESIZE_NOOP_EPS) {
      return [{ kind: "toast", message: "No resize applied (both axes unchanged)" }];
    }
    // A tiny factor (or a squeezed existing warp: det scales multiplicatively)
    // would make the store drop the warp key while the toast claims success.
    if (
      Math.abs(composedWarpDet(image.warp ?? null, { a: fx, b: 0, c: 0, d: fy })) <=
      WARP_DET_MIN
    ) {
      return [{ kind: "toast", message: "Resize would collapse the photograph — aborted" }];
    }
    return [
      { kind: "commitResize", imageId: image.id, warp: composeWarpLeft(image.warp ?? null, { a: fx, b: 0, c: 0, d: fy }) },
      { kind: "toast", message: `Resized — X ×${fx.toFixed(3)}, Y ×${fy.toFixed(3)}` },
    ];
  };

  const resizeModal = (s: ResizeState, value: number | null): ToolIntent[] => {
    if (!s.awaiting) return [];
    const { axis, spanPx } = s.awaiting;
    s.awaiting = null;
    s.line = null;
    if (value === null) {
      if (axis === "x") {
        clear(); // cancel on step 1 aborts the whole procedure
        return [];
      }
      return finishResize(s); // cancel on step 2 commits with fy = 1
    }
    if (value > 0) {
      if (s.pxPerMm === undefined) {
        // Auto-calibrate: this measurement DEFINES pxPerMm; that axis is 1:1.
        s.pxPerMm = spanPx / value;
        if (axis === "x") {
          s.fx = 1;
          s.step = 2;
          return [{ kind: "commitCalibrate", pxPerMm: s.pxPerMm }];
        }
        s.fy = 1;
        return [{ kind: "commitCalibrate", pxPerMm: s.pxPerMm }, ...finishResize(s)];
      }
      const factor = (value * s.pxPerMm) / spanPx;
      if (axis === "x") {
        s.fx = factor;
        s.step = 2;
        return [];
      }
      s.fy = factor;
      return finishResize(s);
    }
    // value === 0: explicit skip of this axis.
    if (axis === "x") {
      s.fx = 1;
      s.step = 2;
      return [];
    }
    s.fy = 1;
    return finishResize(s);
  };

  const resizeOverlay = (s: ResizeState): VisualToolOverlay[] => {
    const text = s.step === 1
      ? "RESIZE 1/2 — drag a horizontal line across a feature of known width; Esc exits"
      : "RESIZE 2/2 — drag a vertical line across a feature of known height; Esc exits";
    const items: VisualToolOverlay[] = [banner(text)];
    if (s.line) items.push({ kind: "resizeLine", a: s.line.a, b: s.line.b, axis: s.step === 1 ? "x" : "y", step: s.step });
    return items;
  };

  // ---- deskew ---------------------------------------------------------------

  /** CSS-screen px → world px (exact inverse of toScreen, flips included). */
  const toWorld = (p: Point): Point => {
    const base = { x: view.flipX ? view.width - p.x : p.x, y: view.flipY ? view.height - p.y : p.y };
    return { x: (base.x - view.offsetX) / view.scale, y: (base.y - view.offsetY) / view.scale };
  };

  /** Even-odd winding test for the (convex) quad: the point is inside when
   * the cross product against every edge keeps one sign. */
  const pointInQuad = (quad: Point[], p: Point): boolean => {
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const a = quad[i];
      const b = quad[(i + 1) % 4];
      const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
      if (Math.abs(cross) < 1e-9) continue; // on the edge counts as inside
      const s = cross > 0 ? 1 : -1;
      if (sign === 0) sign = s;
      else if (s !== sign) return false;
    }
    return true;
  };

  /** Initial quad: a 20%-inset rect over the intersection of the visible
   * world viewport with the image's world footprint, so the default quad
   * always sits inside the photograph (the apply path validates that).
   * Falls back to the inset footprint when the image is off-screen. */
  const initialDeskewQuad = (image: VisualImage): Point[] => {
    const box = worldAabb([image]);
    const a = toWorld({ x: 0, y: 0 });
    const b = toWorld({ x: view.width, y: view.height });
    const left = Math.max(box.left, Math.min(a.x, b.x));
    const right = Math.min(box.right, Math.max(a.x, b.x));
    const top = Math.max(box.top, Math.min(a.y, b.y));
    const bottom = Math.min(box.bottom, Math.max(a.y, b.y));
    const base = left < right && top < bottom ? { left, top, right, bottom } : box;
    const insetX = (base.right - base.left) * 0.2;
    const insetY = (base.bottom - base.top) * 0.2;
    const x0 = base.left + insetX, x1 = base.right - insetX;
    const y0 = base.top + insetY, y1 = base.bottom - insetY;
    return [
      { x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 },
    ];
  };

  const deskewDown = (s: DeskewState, e: VisualPointerEvent): ToolIntent[] => {
    let nearest = -1;
    let nearestScreen = Infinity;
    for (let i = 0; i < 4; i++) {
      const screen = dist(s.corners[i], e.world) * view.scale; // world → screen px
      if (screen <= CORNER_GRAB_PX && screen < nearestScreen) {
        nearest = i;
        nearestScreen = screen;
      }
    }
    const corner = nearest >= 0 ? (nearest as 0 | 1 | 2 | 3) : pointInQuad(s.corners, e.world) ? "inside" : null;
    if (corner === null) return [];
    s.drag = { corner, startWorld: e.world, startCorners: s.corners.map((p) => ({ ...p })) };
    return [];
  };

  const deskewMove = (s: DeskewState, e: VisualPointerEvent): ToolIntent[] => {
    const drag = s.drag;
    if (!drag) return [];
    if (drag.corner === "inside") {
      const dx = e.world.x - drag.startWorld.x;
      const dy = e.world.y - drag.startWorld.y;
      s.corners = drag.startCorners.map((p) => ({ x: p.x + dx, y: p.y + dy }));
    } else {
      s.corners[drag.corner] = { x: e.world.x, y: e.world.y };
    }
    s.moved = true;
    return [];
  };

  const deskewUp = (s: DeskewState): ToolIntent[] => {
    s.drag = null;
    return [];
  };

  /** ENTER: solve and commit, or explain and stay. No movement yet is a
   * gentle no-op; a failed homography keeps the quad on screen for fixing. */
  const deskewApply = (s: DeskewState): ToolIntent[] => {
    if (!s.moved) return [{ kind: "toast", message: "No changes — nothing to deskew" }];
    const result = deskewHomography(s.image, s.corners);
    if ("error" in result) return [{ kind: "toast", message: result.error }];
    const intents: ToolIntent[] = [
      { kind: "commitDeskew", imageId: s.image.id, perspective: result.perspective },
      { kind: "toast", message: "Deskewed" },
    ];
    clear(); // done: exit the tool
    return intents;
  };

  const deskewOverlay = (s: DeskewState): VisualToolOverlay[] => [
    banner("DESKEW — drag the corner handles, or drag inside to move all; ENTER applies, ESC cancels"),
    {
      kind: "deskewQuad",
      corners: s.corners,
      dragging: typeof s.drag?.corner === "number" ? s.drag.corner : null,
      moving: s.drag?.corner === "inside",
    },
  ];

  // ---- controller surface ---------------------------------------------------

  const controller: VisualToolController = {
    begin: (tool, image, pxPerMm) => {
      // Measure never mutates the photo; Align begins with a fixed reference.
      // Both accept a locked photo. Align checks its moving photo separately.
      if (image.locked && tool !== "measure" && tool !== "align") {
        clear();
        return [{ kind: "toast", message: "Image is locked" }];
      }
      const snapshot: VisualImage = { ...image }; // captured; commits address it by id
      activeTool = tool;
      switch (tool) {
        case "measure":
        case "calibrate":
          active = { kind: tool, image: snapshot, pxPerMm, phase: "idle", a: { x: 0, y: 0 }, b: null, downScreen: null, pendingSpanPx: null };
          break;
        case "rotate":
          active = { kind: "rotate", image: snapshot, gizmo: null, line: null };
          break;
        case "align":
          active = { kind: "align", image: snapshot, moving: null, points: [], loupe: null };
          break;
        case "crop": {
          const frame = visualCropRect(snapshot);
          active = { kind: "crop", image: snapshot, alignment: "image", frame, initial: { ...frame }, drag: null };
          break;
        }
        case "resize":
          active = { kind: "resize", image: snapshot, pxPerMm, step: 1, fx: 1, fy: 1, line: null, drag: null, awaiting: null };
          break;
        case "deskew":
          active = { kind: "deskew", image: snapshot, corners: initialDeskewQuad(snapshot), drag: null, moved: false };
          break;
      }
      return [];
    },
    cancel: () => {
      clear();
      return [];
    },
    tool: () => activeTool,
    targetId: () => active?.kind === "align" ? (active.moving ?? active.image).id : active?.image.id ?? null,
    alignment: () => active?.kind === "align" ? { reference: active.image, moving: active.moving } : null,
    selectAlignImage: (image) => {
      const s = active;
      if (s?.kind !== "align" || s.points.length < 4 || s.moving?.id === image.id) return [];
      s.points = s.points.slice(0, 4);
      s.moving = null;
      if (image.id === s.image.id) return [{ kind: "toast", message: "Select a different photograph; the first photograph stays fixed" }];
      if (image.locked) return [{ kind: "toast", message: "Unlock the photograph to align it to the reference" }];
      s.moving = { ...image };
      return [];
    },
    update: (next) => {
      view = next;
    },
    pointer: (e) => {
      const s = active;
      if (!s) return [];
      switch (s.kind) {
        case "measure":
        case "calibrate":
          return e.phase === "down" ? measureDown(s, e) : e.phase === "move" ? measureMove(s, e) : measureUp(s, e);
        case "rotate":
          return e.phase === "down" ? rotateDown(s, e) : e.phase === "move" ? rotateMove(s, e) : rotateUp(s, e);
        case "align":
          return e.phase === "down" ? alignDown(s, e) : [];
        case "crop":
          return e.phase === "down" ? cropDown(s, e) : e.phase === "move" ? cropMove(s, e) : cropUp(s, e);
        case "resize":
          return e.phase === "down" ? resizeDown(s, e) : e.phase === "move" ? resizeMove(s, e) : resizeUp(s, e);
        case "deskew":
          return e.phase === "down" ? deskewDown(s, e) : e.phase === "move" ? deskewMove(s, e) : deskewUp(s);
      }
    },
    hover: (world) => {
      const s = active;
      if (!s) return;
      if ((s.kind === "measure" || s.kind === "calibrate") && s.phase === "pending") s.b = world;
      else if (s.kind === "align") s.loupe = world;
      else if (s.kind === "rotate" && s.line && !s.line.awaiting) s.line.b = world;
    },
    modalResult: (value) => {
      const s = active;
      if (!s) return [];
      if (s.kind === "rotate") return rotateModal(s, value);
      if (typeof value === "number" || value === null) {
        if (s.kind === "calibrate") return calibrateModal(s, value);
        if (s.kind === "resize") return resizeModal(s, value);
      }
      return [];
    },
    previewRotation: () => active?.kind === "rotate" && active.gizmo
      ? rotationDraft(active, active.gizmo.deltaDeg) : null,
    previewCrop: () => {
      const s = active;
      if (s?.kind !== "crop") return null;
      const patch = s.alignment === "editor" ? editorCropPatch(s.image, s.frame) : { ...cropPatch(s.image, s.frame), cropQuad: null };
      return patch ? { imageId: s.image.id, expected: s.initial, expectedPose: rotationPose(s.image), patch } : null;
    },
    setCropAlignment: (alignment) => {
      const s = active;
      if (s?.kind !== "crop" || s.alignment === alignment) return;
      s.alignment = alignment;
      s.frame = alignment === "editor" ? initialEditorFrame(s.image) : visualCropRect(s.image);
      s.drag = null;
    },
    key: (key) => {
      const s = active;
      if (!s) return [];
      if (key === "Enter" && s.kind === "deskew") return deskewApply(s);
      if (key === "Enter" && s.kind === "crop") return cropApply(s);
      if (key === "Backspace" && s.kind === "rotate" && s.line && !s.line.awaiting) {
        s.line = null;
        return [{ kind: "toast", message: "Removed the first rotation point" }];
      }
      // Align: Backspace removes the last placed marker (misclick recovery —
      // one stray click must not force a full restart). The toast doubles as
      // the redraw trigger through execute().
      if (key === "Backspace" && s.kind === "align" && s.points.length > 0) {
        s.points.pop();
        if (s.points.length < 4) s.moving = null;
        return [{ kind: "toast", message: `Removed the last point — ${s.points.length} of 8 placed` }];
      }
      return []; // Escape cancels through the canvas's existing cancel path
    },
    progress: () => {
      const s = active;
      if (s?.kind === "align") return { placed: s.points.length, total: 8 };
      return s?.kind === "rotate" && s.line ? { placed: s.line.awaiting ? 2 : 1, total: 2 } : null;
    },
    overlay: () => {
      const s = active;
      if (!s) return [];
      switch (s.kind) {
        case "measure":
        case "calibrate":
          return measureOverlay(s);
        case "rotate":
          return rotateOverlay(s);
        case "align":
          return alignOverlay(s);
        case "crop":
          return cropOverlay(s);
        case "resize":
          return resizeOverlay(s);
        case "deskew":
          return deskewOverlay(s);
      }
    },
  };
  return controller;
}
