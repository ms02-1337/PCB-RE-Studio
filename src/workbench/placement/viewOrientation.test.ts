// View orientation (docs/decisions/0016-board-mapping-view-orientation.md):
// the turn/flip rules, the scene → screen basis they produce, and the menu
// the header's View button and the canvas context menu share.

import { describe, expect, it } from "vitest";
import { shortcutGroups } from "../shortcuts";
import {
  RESET_VIEW_LABEL,
  UPRIGHT,
  VIEW_TURN_KEYS,
  VIEW_TURN_LABELS,
  VIEW_TURN_SHORTCUTS,
  VIEW_TURNS,
  applyBasis,
  applyInverseBasis,
  isUpright,
  orientationBasis,
  orientationDegrees,
  orientationMenuItems,
  sameOrientation,
  turn,
  type Basis,
  type Orientation,
  type ViewTurn,
} from "./viewOrientation";

const ALL: Orientation[] = [0, 1, 2, 3].flatMap((n) => [{ turns: n, mirrored: false }, { turns: n, mirrored: true }]);
const key = (orientation: Orientation) => `${orientation.turns % 4}:${orientation.mirrored}`;
/** Entries as plain numbers: -0 and 0 must not read as different bases. */
const entries = (basis: Basis) => [basis.a || 0, basis.b || 0, basis.c || 0, basis.d || 0];
const expectPoint = (point: { x: number; y: number }, x: number, y: number) => {
  expect(point.x).toBeCloseTo(x, 9);
  expect(point.y).toBeCloseTo(y, 9);
};

/** Canvas-order product m2 ∘ m1 (m1 applied first). */
function compose(m2: Basis, m1: Basis): Basis {
  return {
    a: m2.a * m1.a + m2.c * m1.b,
    b: m2.b * m1.a + m2.d * m1.b,
    c: m2.a * m1.c + m2.c * m1.d,
    d: m2.b * m1.c + m2.d * m1.d,
  };
}

/** What the user sees happen, in screen axes (y grows downwards). */
const ROTATE_RIGHT: Basis = { a: 0, b: 1, c: -1, d: 0 }; // (x, y) → (−y, x)
const ROTATE_LEFT: Basis = compose(compose(ROTATE_RIGHT, ROTATE_RIGHT), ROTATE_RIGHT);
const MIRROR_LEFT_RIGHT: Basis = { a: -1, b: 0, c: 0, d: 1 };
const MIRROR_TOP_BOTTOM: Basis = { a: 1, b: 0, c: 0, d: -1 };

describe("turn rules", () => {
  it("start upright and reach eight distinct orientations", () => {
    expect(UPRIGHT).toEqual({ turns: 0, mirrored: false });
    expect(isUpright(UPRIGHT)).toBe(true);
    expect(new Set(ALL.map(key)).size).toBe(8);
  });

  it("do on screen what their names say, from every orientation", () => {
    const seenAs: Record<ViewTurn, Basis> = {
      rotateRight: ROTATE_RIGHT,
      rotateLeft: ROTATE_LEFT,
      flipHorizontal: MIRROR_LEFT_RIGHT,
      flipVertical: MIRROR_TOP_BOTTOM,
    };
    for (const orientation of ALL) {
      const before = orientationBasis(orientation);
      for (const op of VIEW_TURNS) {
        // The new view is the screen-space operation applied to the old view.
        const after = orientationBasis(turn(orientation, op));
        expect(entries(compose(seenAs[op], before))).toEqual(entries(after));
        expect(turn(orientation, op)).not.toEqual(orientation);
      }
    }
  });

  it("carry every on-screen point a quarter turn clockwise for Rotate view right", () => {
    for (const orientation of ALL) {
      const before = orientationBasis(orientation);
      const after = orientationBasis(turn(orientation, "rotateRight"));
      for (const point of [{ x: 120, y: -40 }, { x: 0, y: 77.5 }, { x: -300, y: -300 }]) {
        const seen = applyBasis(before, point.x, point.y);
        expectPoint(applyBasis(after, point.x, point.y), -seen.y, seen.x);
      }
    }
  });

  it("undo themselves: four turns, or two flips, or right then left", () => {
    for (const start of ALL) {
      let orientation = start;
      for (let index = 0; index < 4; index++) orientation = turn(orientation, "rotateRight");
      expect(sameOrientation(orientation, start)).toBe(true);
      orientation = start;
      for (let index = 0; index < 4; index++) orientation = turn(orientation, "rotateLeft");
      expect(sameOrientation(orientation, start)).toBe(true);
      expect(sameOrientation(turn(turn(start, "flipHorizontal"), "flipHorizontal"), start)).toBe(true);
      expect(sameOrientation(turn(turn(start, "flipVertical"), "flipVertical"), start)).toBe(true);
      expect(sameOrientation(turn(turn(start, "rotateRight"), "rotateLeft"), start)).toBe(true);
      // Both flips in a row are a half turn, whichever way the scene was turned.
      expect(sameOrientation(turn(turn(start, "flipHorizontal"), "flipVertical"), turn(turn(start, "rotateRight"), "rotateRight"))).toBe(true);
    }
  });

  it("count turns backwards in mirrored views, so the screen still turns the named way", () => {
    expect(turn({ turns: 1, mirrored: true }, "rotateRight")).toEqual({ turns: 0, mirrored: true });
    expect(turn({ turns: 0, mirrored: true }, "rotateLeft")).toEqual({ turns: 1, mirrored: true });
    expect(turn({ turns: 3, mirrored: false }, "rotateRight")).toEqual({ turns: 0, mirrored: false });
    // A vertical flip is a mirror plus a half turn; twice is nothing.
    expect(turn(UPRIGHT, "flipVertical")).toEqual({ turns: 2, mirrored: true });
    expect(turn({ turns: 2, mirrored: true }, "flipVertical")).toEqual(UPRIGHT);
    expect(turn({ turns: 1, mirrored: false }, "flipVertical")).toEqual({ turns: 3, mirrored: true });
  });

  it("report the angle shown and whether the view is upright", () => {
    expect(orientationDegrees(UPRIGHT)).toBe(0);
    expect(orientationDegrees(turn(UPRIGHT, "rotateRight"))).toBe(90);
    expect(orientationDegrees(turn(turn(UPRIGHT, "rotateRight"), "rotateRight"))).toBe(180);
    expect(orientationDegrees({ turns: 7, mirrored: false })).toBe(270); // wraps past four
    expect(isUpright({ turns: 4, mirrored: false })).toBe(true);
    expect(isUpright({ turns: 0, mirrored: true })).toBe(false);
    expect(isUpright({ turns: 2, mirrored: false })).toBe(false);
  });
});

describe("scene → screen basis", () => {
  it("is a quarter turn or a mirror in every orientation and inverts by its transpose", () => {
    for (const orientation of ALL) {
      const basis = orientationBasis(orientation);
      for (const entry of entries(basis)) expect([-1, 0, 1]).toContain(entry);
      // Exactly one non-zero entry per row and per column: lengths are kept.
      expect(Math.abs(basis.a) + Math.abs(basis.c)).toBe(1);
      expect(Math.abs(basis.b) + Math.abs(basis.d)).toBe(1);
      expect(Math.abs(basis.a) + Math.abs(basis.b)).toBe(1);
      expect(Math.abs(basis.c) + Math.abs(basis.d)).toBe(1);
      for (const [x, y] of [[0, 0], [1, 0], [0, 1], [-12.5, 300]]) {
        const turned = applyBasis(basis, x, y);
        expect(Math.hypot(turned.x, turned.y)).toBeCloseTo(Math.hypot(x, y), 9);
        expectPoint(applyInverseBasis(basis, turned.x, turned.y), x, y);
      }
    }
  });

  it("turns upright points clockwise, and mirrors across the named axis", () => {
    const basisOf = (op: ViewTurn) => orientationBasis(turn(UPRIGHT, op));
    // Right → down and down → left on screen (y grows downwards).
    expectPoint(applyBasis(basisOf("rotateRight"), 1, 0), 0, 1);
    expectPoint(applyBasis(basisOf("rotateRight"), 0, 1), -1, 0);
    expectPoint(applyBasis(basisOf("rotateLeft"), 1, 0), 0, -1);
    // A horizontal flip swaps left and right; a vertical flip swaps top and bottom.
    expectPoint(applyBasis(basisOf("flipHorizontal"), 1, 0), -1, 0);
    expectPoint(applyBasis(basisOf("flipHorizontal"), 0, 1), 0, 1);
    expectPoint(applyBasis(basisOf("flipVertical"), 1, 0), 1, 0);
    expectPoint(applyBasis(basisOf("flipVertical"), 0, 1), 0, -1);
  });
});

describe("orientation menu", () => {
  it("lists the four operations with their shortcuts, then Reset", () => {
    const items = orientationMenuItems({ turn: () => {}, reset: () => {}, upright: true });
    expect(items.map((item) => item.label)).toEqual([
      "Rotate view right",
      "Rotate view left",
      "Flip view horizontally",
      "Flip view vertically",
      "Reset view orientation",
    ]);
    expect(items.map((item) => item.shortcut)).toEqual(["Shift+R", "Shift+L", "Shift+H", "Shift+V", undefined]);
    // Reset is the only item without a shortcut, and disabled while upright.
    expect(items[4].disabled).toBe(true);
    expect(items.slice(0, 4).every((item) => item.disabled === undefined)).toBe(true);
  });

  it("runs the matching operation for each entry and enables Reset once turned", () => {
    const ran: string[] = [];
    const items = orientationMenuItems({ turn: (op) => ran.push(op), reset: () => ran.push("reset"), upright: false });
    expect(items[4].disabled).toBe(false);
    for (const item of items) item.run?.();
    expect(ran).toEqual(["rotateRight", "rotateLeft", "flipHorizontal", "flipVertical", "reset"]);
  });

  it("agrees with the shortcuts card and the canvas keys", () => {
    const view = shortcutGroups("Board Mapping").find((group) => group.title === "View");
    expect(view).toBeDefined();
    for (const op of VIEW_TURNS) {
      // Card: same label, same keys.
      expect(view!.items).toContainEqual({ keys: VIEW_TURN_SHORTCUTS[op], label: VIEW_TURN_LABELS[op] });
      // Canvas: the letter after Shift triggers that operation.
      expect(VIEW_TURN_KEYS[VIEW_TURN_SHORTCUTS[op].slice(-1).toLowerCase()]).toBe(op);
    }
    expect(RESET_VIEW_LABEL).toBe("Reset view orientation");
    expect(VIEW_TURNS).toHaveLength(4);
  });
});
