import { it, expect } from "vitest";
import {
  alignOffset,
  alignReference,
  bbox,
  center,
  distanceToSegment,
  ellipseFromAnchor,
  ellipseHandlePoints,
  insertPolygonVertex,
  matchShapeSize,
  movePolygonVertex,
  moveShape,
  nearPolygonEdge,
  normalizeRect,
  pointInPolygon,
  polygonIsCommittable,
  rectFromAnchor,
  rectHandlePoints,
  resizeEllipse,
  resizeRect,
  rotateShape,
  shapeHit,
  shapeKind,
} from "./geometry";

const triangle = { points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }] };

it("normalizes rects in any drag direction", () => {
  expect(normalizeRect({ x: 10, y: 12 }, { x: 4, y: 3 })).toEqual({ x: 4, y: 3, w: 6, h: 9 });
  expect(normalizeRect({ x: 0, y: 0 }, { x: 8, y: 5 })).toEqual({ x: 0, y: 0, w: 8, h: 5 });
});

it("locks squares with Shift while drawing", () => {
  const shape = rectFromAnchor({ x: 0, y: 0 }, { x: 30, y: 10 }, true);
  expect(shape).toEqual({ rect: { x: 0, y: 0, w: 30, h: 30 } });
  const circle = ellipseFromAnchor({ x: 0, y: 0 }, { x: 30, y: 10 }, true);
  expect(circle).toEqual({ ellipse: { cx: 15, cy: 15, rx: 15, ry: 15 } });
  const free = rectFromAnchor({ x: 5, y: 5 }, { x: -5, y: 25 }, false);
  expect(free).toEqual({ rect: { x: -5, y: 5, w: 10, h: 20 } });
});

it("computes bboxes and centers for every shape", () => {
  expect(bbox({ rect: { x: 2, y: 3, w: 8, h: 10 } })).toEqual({ x: 2, y: 3, w: 8, h: 10 });
  expect(bbox({ ellipse: { cx: 10, cy: 20, rx: 3, ry: 5 } })).toEqual({
    x: 7,
    y: 15,
    w: 6,
    h: 10,
  });
  expect(bbox({ polygon: triangle })).toEqual({ x: 0, y: 0, w: 10, h: 10 });
  expect(center({ polygon: triangle })).toEqual({ x: 5, y: 5 });
});

it("moves shapes without mutating them", () => {
  const shape = { rect: { x: 1, y: 1, w: 2, h: 2 } };
  expect(moveShape(shape, 10, 5)).toEqual({ rect: { x: 11, y: 6, w: 2, h: 2 } });
  expect(shape.rect.x).toBe(1);
  expect(moveShape({ polygon: { points: triangle.points } }, 1, 1)).toEqual({
    polygon: { points: [{ x: 1, y: 1 }, { x: 11, y: 1 }, { x: 1, y: 11 }] },
  });
});

it("rotates rects and ellipses in place; the turn swaps extents around the center", () => {
  const rect = { rect: { x: 2, y: 3, w: 8, h: 4 } };
  // Center (6,5) is preserved; w/h swap re-anchors the top-left corner.
  expect(rotateShape(rect, "cw")).toEqual({ rect: { x: 4, y: 1, w: 4, h: 8 } });
  // Rect/ellipse turns are direction-independent.
  expect(rotateShape(rect, "ccw")).toEqual(rotateShape(rect, "cw"));
  const ellipse = { ellipse: { cx: 10, cy: 20, rx: 3, ry: 5 } };
  expect(rotateShape(ellipse, "cw")).toEqual({ ellipse: { cx: 10, cy: 20, rx: 5, ry: 3 } });
  expect(rotateShape(ellipse, "ccw")).toEqual({ ellipse: { cx: 10, cy: 20, rx: 5, ry: 3 } });
  // The input shape is never mutated.
  expect(rect.rect.w).toBe(8);
});

it("rotates polygons clockwise on screen and round-trips with CCW", () => {
  const shape = { polygon: { points: triangle.points } };
  const cw = rotateShape(shape, "cw");
  // Center is the bbox center (5,5); y stays down, so clockwise on screen is
  // (x,y) -> (cx-(y-cy), cy+(x-cx)): the vertex right of center lands below
  // it. (0,0) -> (10,0), (10,0) -> (10,10), (0,10) -> (0,0).
  expect(cw).toEqual({
    polygon: { points: [{ x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 0 }] },
  });
  // CW then CCW restores the original points exactly.
  const back = rotateShape(cw, "ccw");
  expect(back).toEqual({ polygon: { points: triangle.points } });
  // The rotated outline still hit-tests where the turn put it.
  const box = bbox(cw);
  expect(shapeHit(cw, { x: box.x + box.w / 2, y: box.y + box.h / 2 }, 0)).toBe(true);
});

it("hit tests rect, ellipse, and polygon with tolerance", () => {
  expect(shapeHit({ rect: { x: 0, y: 0, w: 10, h: 10 } }, { x: -3, y: 5 }, 4)).toBe(true);
  expect(shapeHit({ rect: { x: 0, y: 0, w: 10, h: 10 } }, { x: -7, y: 5 }, 4)).toBe(false);
  expect(shapeHit({ ellipse: { cx: 10, cy: 10, rx: 5, ry: 5 } }, { x: 16, y: 10 }, 2)).toBe(true);
  expect(shapeHit({ ellipse: { cx: 10, cy: 10, rx: 5, ry: 5 } }, { x: 16.5, y: 10 }, 1)).toBe(false);
  expect(shapeHit({ polygon: triangle }, { x: 1, y: 1 }, 0)).toBe(true);
  expect(shapeHit({ polygon: triangle }, { x: 8, y: 8 }, 0)).toBe(false);
  expect(shapeHit({ polygon: triangle }, { x: 5, y: 5 }, 0)).toBe(true);
  // Near-edge tolerance catches outline hits.
  expect(shapeHit({ polygon: triangle }, { x: 5, y: 0.5 }, 1)).toBe(true);
});

it("supports even-odd raycasting and segment distance", () => {
  expect(pointInPolygon(triangle.points, { x: 2, y: 2 })).toBe(true);
  expect(pointInPolygon(triangle.points, { x: 8, y: 8 })).toBe(false);
  expect(pointInPolygon([...triangle.points, { x: 5, y: 5 }], { x: 2, y: 4 })).toBe(false);
  expect(distanceToSegment({ x: 5, y: 3 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBe(3);
  expect(distanceToSegment({ x: 5, y: 3 }, { x: 2, y: 2 }, { x: 2, y: 2 })).toBeCloseTo(
    Math.hypot(3, 1),
  );
  expect(nearPolygonEdge(triangle.points, { x: 20, y: 0 }, 5)).toBe(false);
});

it("resizes rects through zero and normalizes", () => {
  const rect = { x: 10, y: 10, w: 20, h: 20 };
  expect(resizeRect(rect, "e", { x: 60, y: 20 })).toEqual({ x: 10, y: 10, w: 50, h: 20 });
  // Dragging the east edge past the west edge inverts instead of collapsing.
  expect(resizeRect(rect, "e", { x: 0, y: 20 })).toEqual({ x: 0, y: 10, w: 10, h: 20 });
  expect(resizeRect(rect, "nw", { x: 5, y: 5 })).toEqual({ x: 5, y: 5, w: 25, h: 25 });
  expect(resizeRect(rect, "s", { x: 20, y: 2 })).toEqual({ x: 10, y: 2, w: 20, h: 8 });
});

it("keeps the aspect ratio when resizing rects from corner handles", () => {
  // 2:1 rect: the vertical delta (30/20 = 1.5x) dominates 50/40 = 1.25x, so
  // the width follows the height and the ratio survives.
  const wide = { x: 10, y: 10, w: 40, h: 20 };
  expect(resizeRect(wide, "se", { x: 60, y: 40 })).toEqual({ x: 10, y: 10, w: 60, h: 30 });
  // The opposite (nw) corner stays anchored; a square stays square.
  const square = { x: 10, y: 10, w: 20, h: 20 };
  expect(resizeRect(square, "nw", { x: 0, y: 0 })).toEqual({ x: 0, y: 0, w: 30, h: 30 });
});

it("resizes ellipse extents with the opposite extent fixed", () => {
  const ellipse = { cx: 10, cy: 10, rx: 5, ry: 5 };
  expect(resizeEllipse(ellipse, "e", { x: 20, y: 10 })).toEqual({
    cx: 12.5,
    cy: 10,
    rx: 7.5,
    ry: 5,
  });
  expect(resizeEllipse(ellipse, "n", { x: 10, y: 25 })).toEqual({
    cx: 10,
    cy: 20,
    rx: 5,
    ry: 5,
  });
  // Corner handles keep the ratio (a circle stays a circle): the vertical
  // delta (20/10 = 2x) dominates the horizontal (15/10 = 1.5x).
  expect(resizeEllipse(ellipse, "se", { x: 20, y: 25 })).toEqual({
    cx: 15,
    cy: 15,
    rx: 10,
    ry: 10,
  });
  // Dragging a corner past the opposite one inverts through zero, normalized,
  // still on the diagonal ratio.
  expect(resizeEllipse(ellipse, "nw", { x: 20, y: 25 })).toEqual({
    cx: 20,
    cy: 20,
    rx: 5,
    ry: 5,
  });
});

it("exposes handle points for all shapes", () => {
  expect(rectHandlePoints({ x: 0, y: 0, w: 10, h: 10 })).toHaveLength(8);
  expect(rectHandlePoints({ x: 0, y: 0, w: 10, h: 10 })[4]).toEqual({
    handle: "se",
    point: { x: 10, y: 10 },
  });
  // Ellipses carry the four edge extents plus the four bbox corners.
  const ellipse = ellipseHandlePoints({ cx: 10, cy: 10, rx: 5, ry: 5 });
  expect(ellipse.map((h) => h.handle)).toEqual(["n", "e", "s", "w", "nw", "ne", "se", "sw"]);
  expect(ellipse[1].point).toEqual({ x: 15, y: 10 });
  expect(ellipse[7].point).toEqual({ x: 5, y: 15 });
});

it("inserts and moves polygon vertices", () => {
  const grown = insertPolygonVertex(triangle.points, 0);
  expect(grown).toEqual([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }]);
  expect(movePolygonVertex(grown, 1, { x: 6, y: 1 })[1]).toEqual({ x: 6, y: 1 });
});

it("only commits polygons with three distinct points", () => {
  expect(polygonIsCommittable(triangle.points)).toBe(true);
  expect(polygonIsCommittable([{ x: 0, y: 0 }, { x: 1, y: 1 }])).toBe(false);
  expect(
    polygonIsCommittable([{ x: 0, y: 0 }, { x: 5, y: 5 }, { x: 0, y: 0 }]),
  ).toBe(false);
  expect(
    polygonIsCommittable([{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 5, y: 5 }]),
  ).toBe(false);
});

it("aligns shapes onto a target edge or center on the mode's axis", () => {
  const rect = { rect: { x: 0, y: 0, w: 10, h: 6 } };
  const ellipse = { ellipse: { cx: 10, cy: 10, rx: 4, ry: 2 } }; // bbox 6..14 x 8..12
  const polygon = { polygon: { points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }] } };
  // Vertical trio shares X and never touches Y.
  expect(alignOffset(rect, 100, "left")).toEqual({ dx: 100, dy: 0 });
  expect(alignOffset(rect, 110, "hcenter")).toEqual({ dx: 105, dy: 0 });
  expect(alignOffset(rect, 120, "right")).toEqual({ dx: 110, dy: 0 });
  expect(alignOffset(ellipse, 100, "left")).toEqual({ dx: 94, dy: 0 });
  expect(alignOffset(polygon, 120, "right")).toEqual({ dx: 110, dy: 0 });
  // Horizontal trio shares Y and never touches X.
  expect(alignOffset(rect, 50, "top")).toEqual({ dx: 0, dy: 50 });
  expect(alignOffset(rect, 55, "vcenter")).toEqual({ dx: 0, dy: 52 });
  expect(alignOffset(rect, 60, "bottom")).toEqual({ dx: 0, dy: 54 });
  expect(alignOffset(ellipse, 60, "bottom")).toEqual({ dx: 0, dy: 48 });
  expect(alignOffset(polygon, 55, "vcenter")).toEqual({ dx: 0, dy: 50 });
  // An already-aligned shape needs no translation.
  expect(alignOffset(rect, 0, "left")).toEqual({ dx: 0, dy: 0 });
});

it("reads the reference bbox edge or center as the align target", () => {
  const reference = { rect: { x: 100, y: 50, w: 20, h: 10 } };
  expect(alignReference(reference, "left")).toBe(100);
  expect(alignReference(reference, "hcenter")).toBe(110);
  expect(alignReference(reference, "right")).toBe(120);
  expect(alignReference(reference, "top")).toBe(50);
  expect(alignReference(reference, "vcenter")).toBe(55);
  expect(alignReference(reference, "bottom")).toBe(60);
  // Only the bbox matters: a polygon reads like its bounding rectangle.
  const polygon = { polygon: { points: [{ x: 100, y: 50 }, { x: 120, y: 60 }, { x: 100, y: 60 }] } };
  expect(alignReference(polygon, "right")).toBe(120);
  expect(alignReference(polygon, "bottom")).toBe(60);
});

it("classifies shapes into their parametric families", () => {
  expect(shapeKind({ rect: { x: 0, y: 0, w: 10, h: 6 } })).toBe("rect");
  expect(shapeKind({ ellipse: { cx: 0, cy: 0, rx: 4, ry: 2 } })).toBe("ellipse");
  expect(shapeKind({ polygon: triangle })).toBe("polygon");
});

it("matches rect sizes about each shape's own center", () => {
  const rect = { rect: { x: 0, y: 0, w: 10, h: 6 } };
  // Both extents: the 20x12 target keeps the original center at (5, 3).
  expect(matchShapeSize(rect, 20, 12, "both")).toEqual({ rect: { x: -5, y: -3, w: 20, h: 12 } });
  // One extent only: the other stays as drawn.
  expect(matchShapeSize(rect, 20, 12, "width")).toEqual({ rect: { x: -5, y: 0, w: 20, h: 6 } });
  expect(matchShapeSize(rect, 20, 12, "height")).toEqual({ rect: { x: 0, y: -3, w: 10, h: 12 } });
  // The center never moves, whatever the mode.
  for (const mode of ["both", "width", "height"] as const) {
    const next = matchShapeSize(rect, 20, 12, mode);
    expect(center(next!)).toEqual(center(rect));
  }
});

it("matches ellipse sizes through the half-extents rx and ry", () => {
  const ellipse = { ellipse: { cx: 300, cy: 120, rx: 10, ry: 5 } };
  // A 40x20 reference bbox means rx=20 and ry=10; cx/cy never move.
  expect(matchShapeSize(ellipse, 40, 20, "both")).toEqual({ ellipse: { cx: 300, cy: 120, rx: 20, ry: 10 } });
  expect(matchShapeSize(ellipse, 40, 20, "width")).toEqual({ ellipse: { cx: 300, cy: 120, rx: 20, ry: 5 } });
  expect(matchShapeSize(ellipse, 40, 20, "height")).toEqual({ ellipse: { cx: 300, cy: 120, rx: 10, ry: 10 } });
});

it("never matches polygon sizes: their outline is not parametric", () => {
  expect(matchShapeSize({ polygon: triangle }, 40, 20, "both")).toBeNull();
  expect(matchShapeSize({ polygon: triangle }, 40, 20, "width")).toBeNull();
});
