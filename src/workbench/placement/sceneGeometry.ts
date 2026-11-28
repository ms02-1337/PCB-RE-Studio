import type { Board, Component, Point } from "./projectDoc";
import { bbox } from "./geometry";
import type { Size, View } from "./view";
import { displaySize, displayToImage, visibleImageRect } from "./boardTransform";
import { fitView, pivotView, sceneFullyVisible } from "./view";
import { applyBasis, orientationBasis, sameOrientation, type Orientation } from "./viewOrientation";

export function sceneBounds(boards: Board[], components: Component[] = []) {
  if (!boards.length && !components.length) return { x: 0, y: 0, width: 1, height: 1 };
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity;
  for (const board of boards) {
    const size = displaySize(board);
    const left = board.sceneX ?? 0, top = board.sceneY ?? 0;
    x = Math.min(x, left); y = Math.min(y, top);
    right = Math.max(right, left + size.width); bottom = Math.max(bottom, top + size.height);
  }
  for (const component of components) {
    const box = bbox(component.shape);
    x = Math.min(x, box.x); y = Math.min(y, box.y);
    right = Math.max(right, box.x + box.w); bottom = Math.max(bottom, box.y + box.h);
  }
  return { x, y, width: right - x, height: bottom - y };
}

/** Frame the whole scene as it appears in the given orientation, centered in
 * the viewport. */
export function fitScene(viewport: Size, boards: Board[], orientation: Orientation, cap?: number, components: Component[] = []): View {
  const bounds = sceneBounds(boards, components);
  const fitted = fitView(viewport, bounds, orientation, cap);
  // fitView centers a box anchored at the scene origin; the real bounds may start elsewhere.
  const origin = applyBasis(orientationBasis(orientation), bounds.x, bounds.y);
  return { ...fitted, offsetX: fitted.offsetX - origin.x * fitted.scale, offsetY: fitted.offsetY - origin.y * fitted.scale };
}

/** Show the scene in another orientation (turn, flip or reset), following
 * the turning rule: the zoom is kept and the view turns about the viewport
 * centre - unless the whole scene was on screen and would be cut off, in
 * which case it is re-fitted so it stays whole. Re-fitting only ever zooms
 * out: a scene that fits at the current zoom keeps that zoom. */
export function reorientScene(view: View, viewport: Size, boards: Board[], components: Component[], orientation: Orientation): View {
  if (sameOrientation(view.orientation, orientation)) return view;
  if ((boards.length > 0 || components.length > 0) && sceneFullyVisible(view, viewport, sceneBounds(boards, components))) {
    const fitted = fitScene(viewport, boards, orientation, undefined, components);
    if (fitted.scale < view.scale * (1 - 1e-9)) return fitted;
  }
  return pivotView(view, viewport, orientation);
}

/** Last image is visually on top. Cropping/transforms use original-pixel hit tests. */
export function hitSceneImage(boards: Board[], point: Point): Board | undefined {
  for (let index = boards.length - 1; index >= 0; index--) {
    const board = boards[index];
    const local = displayToImage(board, point);
    const rect = visibleImageRect(board);
    if (local.x >= rect.x && local.y >= rect.y && local.x <= rect.x + rect.w && local.y <= rect.y + rect.h) return board;
  }
  return undefined;
}

/** Labels below 8 CSS pixels are omitted rather than moved outside a marking. */
export function labelFontSize(width: number, height: number, textLength: number): number | null {
  const size = Math.min(16, (width - 6) / Math.max(1, textLength * 0.8), (height - 4) * 0.7);
  return size >= 8 ? size : null;
}
