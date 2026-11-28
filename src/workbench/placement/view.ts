// View transforms between scene pixels and CSS screen pixels: a uniform
// scale, the view orientation (quarter turns / a mirror) and an offset, so
// screen = scale * orientation * scene + offset. The canvas multiplies by
// devicePixelRatio itself; everything here is CSS px.

import type { Point } from "./projectDoc";
import type { BBox } from "./geometry";
import { applyBasis, applyInverseBasis, orientationBasis, type Orientation } from "./viewOrientation";

export interface View {
  scale: number;
  offsetX: number;
  offsetY: number;
  /** How the scene sits on screen; session-only view state, never persisted. */
  orientation: Orientation;
}

export interface Size {
  width: number;
  height: number;
}

export const MIN_ZOOM_FACTOR = 0.25;
export const MAX_SCALE = 32;
export const FIT_SCALE_CAP = 2;
export const WHEEL_ZOOM_FACTOR = 1.1;

/** Scene px -> screen px through the view orientation, scale and offset. */
export function boardToScreen(view: View, point: Point): Point {
  const turned = applyBasis(orientationBasis(view.orientation), point.x, point.y);
  return {
    x: turned.x * view.scale + view.offsetX,
    y: turned.y * view.scale + view.offsetY,
  };
}

/** Exact inverse of boardToScreen (screen px -> scene px). */
export function screenToBoard(view: View, point: Point): Point {
  return applyInverseBasis(
    orientationBasis(view.orientation),
    (point.x - view.offsetX) / view.scale,
    (point.y - view.offsetY) / view.scale,
  );
}

/** A direction on screen as a direction in the scene (unit steps only, so
 * lengths stay whatever unit the caller moves in): arrow keys use it to move
 * a selection the way the arrow points in the current orientation. */
export function screenDirectionToBoard(view: View, dx: number, dy: number): Point {
  return applyInverseBasis(orientationBasis(view.orientation), dx, dy);
}

/** Canvas-order matrix for drawing in scene px (x' = a*x + c*y + e;
 * y' = b*x + d*y + f); multiply by devicePixelRatio for ctx.setTransform. */
export function viewMatrix(view: View): { a: number; b: number; c: number; d: number; e: number; f: number } {
  const basis = orientationBasis(view.orientation);
  return {
    a: basis.a * view.scale,
    b: basis.b * view.scale,
    c: basis.c * view.scale,
    d: basis.d * view.scale,
    e: view.offsetX,
    f: view.offsetY,
  };
}

/** Show the scene in another orientation without changing the zoom: the
 * scene point at the viewport centre stays exactly there. */
export function pivotView(view: View, viewport: Size, orientation: Orientation): View {
  const centre = screenToBoard(view, { x: viewport.width / 2, y: viewport.height / 2 });
  // Where the centre point lands under the new orientation with the old
  // offset; the offset moves by the difference to bring it back.
  const landed = boardToScreen({ ...view, orientation }, centre);
  return {
    scale: view.scale,
    offsetX: view.offsetX + viewport.width / 2 - landed.x,
    offsetY: view.offsetY + viewport.height / 2 - landed.y,
    orientation,
  };
}

/** Whether every corner of a scene box is inside the viewport (1 px
 * tolerance for the floating-point edges of an exact fit). */
export function sceneFullyVisible(view: View, viewport: Size, box: Point & Size): boolean {
  const corners = [
    boardToScreen(view, { x: box.x, y: box.y }),
    boardToScreen(view, { x: box.x + box.width, y: box.y }),
    boardToScreen(view, { x: box.x + box.width, y: box.y + box.height }),
    boardToScreen(view, { x: box.x, y: box.y + box.height }),
  ];
  return corners.every(
    (corner) =>
      corner.x >= -1 && corner.y >= -1 && corner.x <= viewport.width + 1 && corner.y <= viewport.height + 1,
  );
}

export function scaleLimits(fitScale: number): { min: number; max: number } {
  return { min: fitScale * MIN_ZOOM_FACTOR, max: MAX_SCALE };
}

export function clampScale(scale: number, fitScale: number): number {
  const { min, max } = scaleLimits(fitScale);
  return Math.min(max, Math.max(min, scale));
}

/** Zoom keeping the board point under `screen` fixed. */
export function zoomAtPoint(
  view: View,
  screen: Point,
  factor: number,
  fitScale: number,
): View {
  const scale = clampScale(view.scale * factor, fitScale);
  const ratio = scale / view.scale;
  return {
    scale,
    offsetX: screen.x - (screen.x - view.offsetX) * ratio,
    offsetY: screen.y - (screen.y - view.offsetY) * ratio,
    orientation: view.orientation,
  };
}

/** Fit a w x h box anchored at the scene origin, centered in the viewport
 * as the orientation turns it, initial scale capped. */
export function fitView(viewport: Size, board: Size, orientation: Orientation, cap = FIT_SCALE_CAP): View {
  const safeWidth = Math.max(1, board.width);
  const safeHeight = Math.max(1, board.height);
  const basis = orientationBasis(orientation);
  // A quarter turn swaps width and height on screen; a mirror does not.
  const shownWidth = Math.abs(basis.a) * safeWidth + Math.abs(basis.c) * safeHeight;
  const shownHeight = Math.abs(basis.b) * safeWidth + Math.abs(basis.d) * safeHeight;
  const scale = Math.min(
    viewport.width / shownWidth,
    viewport.height / shownHeight,
    cap,
  );
  const center = applyBasis(basis, safeWidth / 2, safeHeight / 2);
  return {
    scale,
    offsetX: viewport.width / 2 - center.x * scale,
    offsetY: viewport.height / 2 - center.y * scale,
    orientation,
  };
}

/** Frame one scene-space bounding box, centered, with relative padding
 * (25% of its larger side) and a stricter scale cap than a whole-scene fit. */
export function fitBounds(viewport: Size, box: BBox, orientation: Orientation, cap = FIT_SCALE_CAP, padding = 0.25): View {
  const pad = Math.max(box.w, box.h, 1) * padding;
  const width = Math.max(1, box.w + pad * 2);
  const height = Math.max(1, box.h + pad * 2);
  const fitted = fitView(viewport, { width, height }, orientation, cap);
  // The padded frame is centred on the box's centre, wherever the turn puts it.
  const center = applyBasis(orientationBasis(orientation), box.x + box.w / 2, box.y + box.h / 2);
  return {
    scale: fitted.scale,
    offsetX: viewport.width / 2 - center.x * fitted.scale,
    offsetY: viewport.height / 2 - center.y * fitted.scale,
    orientation,
  };
}

/** 100% zoom around the viewport center. */
export function scaleTo100(view: View, viewport: Size, fitScale: number): View {
  return zoomAtPoint(
    view,
    { x: viewport.width / 2, y: viewport.height / 2 },
    1 / view.scale,
    fitScale,
  );
}

export function panBy(view: View, dx: number, dy: number): View {
  return { scale: view.scale, offsetX: view.offsetX + dx, offsetY: view.offsetY + dy, orientation: view.orientation };
}
