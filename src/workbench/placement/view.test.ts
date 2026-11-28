import { it, expect } from "vitest";
import {
  boardToScreen,
  clampScale,
  fitBounds,
  fitView,
  panBy,
  pivotView,
  scaleLimits,
  scaleTo100,
  sceneFullyVisible,
  screenDirectionToBoard,
  screenToBoard,
  viewMatrix,
  zoomAtPoint,
  type View,
} from "./view";
import { UPRIGHT, type Orientation } from "./viewOrientation";

const viewport = { width: 800, height: 600 };
const ORIENTATIONS: Orientation[] = [0, 1, 2, 3].flatMap((n) => [{ turns: n, mirrored: false }, { turns: n, mirrored: true }]);
const TURNED = { turns: 1, mirrored: false };

it("converts between board and screen coordinates", () => {
  const view = { scale: 2, offsetX: 100, offsetY: 50, orientation: UPRIGHT };
  expect(boardToScreen(view, { x: 10, y: 20 })).toEqual({ x: 120, y: 90 });
  expect(screenToBoard(view, { x: 120, y: 90 })).toEqual({ x: 10, y: 20 });
  const identity = { scale: 1, offsetX: 0, offsetY: 0, orientation: UPRIGHT };
  expect(boardToScreen(identity, { x: 5, y: 6 })).toEqual({ x: 5, y: 6 });
});

it("maps through a turned or mirrored view and back", () => {
  const turned: View = { scale: 2, offsetX: 100, offsetY: 50, orientation: TURNED };
  // A quarter turn clockwise on screen: (x, y) → (−y, x)
  expect(boardToScreen(turned, { x: 10, y: 20 })).toEqual({ x: 60, y: 70 });
  expect(screenToBoard(turned, { x: 60, y: 70 })).toEqual({ x: 10, y: 20 });
  const mirrored: View = { ...turned, orientation: { turns: 0, mirrored: true } };
  expect(boardToScreen(mirrored, { x: 10, y: 20 })).toEqual({ x: 80, y: 90 });
  expect(screenToBoard(mirrored, { x: 80, y: 90 })).toEqual({ x: 10, y: 20 });
});

it("screen and scene mappings are exact inverses in all eight orientations", () => {
  for (const orientation of ORIENTATIONS) {
    const view: View = { scale: 0.37, offsetX: -123.5, offsetY: 987.25, orientation };
    for (const point of [{ x: 0, y: 0 }, { x: -50, y: 720 }, { x: 1234.5, y: -0.25 }]) {
      const back = screenToBoard(view, boardToScreen(view, point));
      expect(back.x).toBeCloseTo(point.x, 9);
      expect(back.y).toBeCloseTo(point.y, 9);
    }
    // The canvas matrix draws the same mapping.
    const matrix = viewMatrix(view);
    const direct = boardToScreen(view, { x: 30, y: 40 });
    expect(matrix.a * 30 + matrix.c * 40 + matrix.e).toBeCloseTo(direct.x, 9);
    expect(matrix.b * 30 + matrix.d * 40 + matrix.f).toBeCloseTo(direct.y, 9);
  }
});

it("turns about the viewport centre without changing the zoom", () => {
  const view: View = { scale: 3, offsetX: -700, offsetY: 250, orientation: UPRIGHT };
  const centre = screenToBoard(view, { x: 400, y: 300 });
  for (const orientation of ORIENTATIONS) {
    const turned = pivotView(view, viewport, orientation);
    expect(turned.scale).toBe(3);
    expect(turned.orientation).toEqual(orientation);
    const after = screenToBoard(turned, { x: 400, y: 300 });
    expect(after.x).toBeCloseTo(centre.x);
    expect(after.y).toBeCloseTo(centre.y);
  }
});

it("translates an on-screen direction into the scene", () => {
  const upright: View = { scale: 1, offsetX: 0, offsetY: 0, orientation: UPRIGHT };
  expect(screenDirectionToBoard(upright, 1, 0)).toEqual({ x: 1, y: 0 });
  const turned: View = { ...upright, orientation: TURNED };
  // Turned clockwise, "right" on screen is "up" in the scene and "down" is "right".
  expect(screenDirectionToBoard(turned, 1, 0)).toEqual({ x: 0, y: -1 });
  expect(screenDirectionToBoard(turned, 0, 1)).toEqual({ x: 1, y: 0 });
  const mirrored: View = { ...upright, orientation: { turns: 0, mirrored: true } };
  expect(screenDirectionToBoard(mirrored, 1, 0)).toEqual({ x: -1, y: 0 });
  expect(screenDirectionToBoard(mirrored, 0, 1)).toEqual({ x: 0, y: 1 });
});

it("fits boards centered with the initial scale capped", () => {
  expect(fitView(viewport, { width: 1600, height: 1200 }, UPRIGHT)).toEqual({
    scale: 0.5,
    offsetX: 0,
    offsetY: 0,
    orientation: UPRIGHT,
  });
  const tiny = fitView(viewport, { width: 10, height: 10 }, UPRIGHT);
  expect(tiny.scale).toBe(2);
  expect(tiny.offsetX).toBe(390);
  expect(tiny.offsetY).toBe(290);
  const wide = fitView(viewport, { width: 3200, height: 100 }, UPRIGHT);
  expect(wide.scale).toBeCloseTo(0.25);
  expect(wide.offsetX).toBeCloseTo(0);
  expect(wide.offsetY).toBeCloseTo(287.5);
});

it("fits as the orientation turns the board", () => {
  // Turned 90°, the 3200×100 board is 100 wide and 3200 tall on screen.
  const turned = fitView(viewport, { width: 3200, height: 100 }, TURNED);
  expect(turned.scale).toBeCloseTo(0.1875);
  expect(turned.orientation).toEqual(TURNED);
  // Its centre (1600, 50) lands on the viewport centre.
  const centre = screenToBoard(turned, { x: 400, y: 300 });
  expect(centre.x).toBeCloseTo(1600);
  expect(centre.y).toBeCloseTo(50);
  // Every corner stays inside the viewport, whichever way the board is turned.
  const board = { width: 1600, height: 1200 };
  const corners = [{ x: 0, y: 0 }, { x: 1600, y: 0 }, { x: 0, y: 1200 }, { x: 1600, y: 1200 }];
  for (const orientation of ORIENTATIONS) {
    const view = fitView(viewport, board, orientation);
    for (const corner of corners) {
      const screen = boardToScreen(view, corner);
      expect(screen.x).toBeGreaterThanOrEqual(-1e-9);
      expect(screen.x).toBeLessThanOrEqual(viewport.width + 1e-9);
      expect(screen.y).toBeGreaterThanOrEqual(-1e-9);
      expect(screen.y).toBeLessThanOrEqual(viewport.height + 1e-9);
    }
  }
});

it("frames a scene-space box centered with padding, wherever it sits", () => {
  // A 400x300 box: padding 25% of 400 = 100 per side -> 600x500 fitted
  // (the 600px-tall viewport limits the scale to 1.2).
  const view = fitBounds(viewport, { x: 1000, y: 2000, w: 400, h: 300 }, UPRIGHT);
  expect(view.scale).toBeCloseTo(1.2);
  // Screen center (400, 300) must map back to the box center (1200, 2150).
  const center = screenToBoard(view, { x: viewport.width / 2, y: viewport.height / 2 });
  expect(center.x).toBeCloseTo(1200);
  expect(center.y).toBeCloseTo(2150);
  // Tiny boxes stop at the cap instead of over-zooming.
  expect(fitBounds(viewport, { x: 5, y: 5, w: 8, h: 8 }, UPRIGHT, 4).scale).toBe(4);
});

it("frames the box on the viewport centre in every orientation", () => {
  const box = { x: 1000, y: 2000, w: 400, h: 300 };
  for (const orientation of ORIENTATIONS) {
    const view = fitBounds(viewport, box, orientation);
    expect(view.orientation).toEqual(orientation);
    const center = screenToBoard(view, { x: viewport.width / 2, y: viewport.height / 2 });
    expect(center.x).toBeCloseTo(1200);
    expect(center.y).toBeCloseTo(2150);
  }
});

it("zooms at the cursor while keeping its board point fixed", () => {
  const fit = fitView(viewport, { width: 1600, height: 1200 }, UPRIGHT);
  const cursor = { x: 400, y: 300 };
  const boardPoint = screenToBoard(fit, cursor);
  const zoomed = zoomAtPoint(fit, cursor, 1.1, fit.scale);
  expect(zoomed.scale).toBeCloseTo(0.55);
  const restored = screenToBoard(zoomed, cursor);
  expect(restored.x).toBeCloseTo(boardPoint.x);
  expect(restored.y).toBeCloseTo(boardPoint.y);
});

it("clamps zoom within [fit*0.25, 32]", () => {
  const fitScale = 0.5;
  expect(scaleLimits(fitScale)).toEqual({ min: 0.125, max: 32 });
  expect(clampScale(40, fitScale)).toBe(32);
  expect(clampScale(0.01, fitScale)).toBeCloseTo(0.125);
  expect(clampScale(4, fitScale)).toBe(4);
  const zoomedIn = zoomAtPoint({ scale: 30, offsetX: 0, offsetY: 0, orientation: UPRIGHT }, { x: 1, y: 1 }, 4, fitScale);
  expect(zoomedIn.scale).toBe(32);
  const zoomedOut = zoomAtPoint({ scale: 30, offsetX: 0, offsetY: 0, orientation: UPRIGHT }, { x: 1, y: 1 }, 0.001, fitScale);
  expect(zoomedOut.scale).toBeCloseTo(0.125);
});

it("jumps to 100% around the viewport center and pans", () => {
  const fit = fitView(viewport, { width: 1600, height: 1200 }, UPRIGHT);
  const full = scaleTo100(fit, viewport, fit.scale);
  expect(full.scale).toBe(1);
  const before = screenToBoard(fit, { x: 400, y: 300 });
  const after = screenToBoard(full, { x: 400, y: 300 });
  expect(after.x).toBeCloseTo(before.x);
  expect(after.y).toBeCloseTo(before.y);
  const panned = panBy(full, 30, -20);
  expect(panned).toEqual({ scale: 1, offsetX: full.offsetX + 30, offsetY: full.offsetY - 20, orientation: UPRIGHT });
});

it("zoom, 100% and pan keep the orientation", () => {
  const orientation = { turns: 3, mirrored: true };
  const fit = fitView(viewport, { width: 1600, height: 1200 }, orientation);
  expect(fit.scale).toBeCloseTo(0.375); // the board is 1200 wide × 1600 tall on screen
  const cursor = { x: 500, y: 250 };
  const zoomed = zoomAtPoint(fit, cursor, 1.1, fit.scale);
  expect(zoomed.orientation).toEqual(orientation);
  // The board point under the cursor stays under it.
  const before = screenToBoard(fit, cursor);
  const after = screenToBoard(zoomed, cursor);
  expect(after.x).toBeCloseTo(before.x);
  expect(after.y).toBeCloseTo(before.y);
  expect(scaleTo100(zoomed, viewport, fit.scale).orientation).toEqual(orientation);
  expect(panBy(zoomed, 30, -20)).toEqual({
    scale: zoomed.scale,
    offsetX: zoomed.offsetX + 30,
    offsetY: zoomed.offsetY - 20,
    orientation,
  });
});

it("reports whether a scene box is wholly on screen", () => {
  const box = { x: 0, y: 0, width: 1600, height: 1200 };
  const view = fitView(viewport, box, UPRIGHT);
  expect(sceneFullyVisible(view, viewport, box)).toBe(true);
  // Panned so that the left edge is 2 px off screen (a 1 px tolerance covers rounding only).
  expect(sceneFullyVisible({ ...view, offsetX: view.offsetX - 2 }, viewport, box)).toBe(false);
  // A taller box than the one the view was fitted to.
  expect(sceneFullyVisible(view, viewport, { ...box, height: 1300 })).toBe(false);
  // Turned, the same scene is fitted too (taller than wide on screen now).
  const turned = fitView(viewport, box, TURNED);
  expect(sceneFullyVisible(turned, viewport, box)).toBe(true);
});
