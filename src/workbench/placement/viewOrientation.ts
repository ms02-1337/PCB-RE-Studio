// View orientation: how a mapping scene sits on screen - quarter turns plus
// an optional left-right mirror. Like zoom and pan it is session-only view
// state: nothing here touches the document, the undo history or saving.
//
// The scene is first turned `turns` quarter turns clockwise, then mirrored
// left/right when `mirrored` is set. That order keeps every orientation
// unique (4 turns x mirrored or not = 8) and the turn rules below simple.

import type { Point } from "./projectDoc";
import type { MenuItem } from "./ContextMenu";

export interface Orientation {
  /** Quarter turns clockwise, 0-3. */
  readonly turns: number;
  /** Mirror the turned scene left/right. */
  readonly mirrored: boolean;
}

/** The default: upright, not mirrored. */
export const UPRIGHT: Orientation = Object.freeze({ turns: 0, mirrored: false });

export type ViewTurn =
  | "rotateRight"
  | "rotateLeft"
  | "flipHorizontal"
  | "flipVertical";

/** Integer entries of the scene -> screen linear part in canvas order
 * (x' = a*x + c*y, y' = b*x + d*y). Only quarter turns and mirrors occur, so
 * every entry is -1, 0 or 1 and the inverse is the transpose. */
export interface Basis {
  a: number;
  b: number;
  c: number;
  d: number;
}

/** One quarter turn clockwise in screen axes (y down): (x, y) -> (-y, x). */
const TURNED: readonly Basis[] = [
  { a: 1, b: 0, c: 0, d: 1 },
  { a: 0, b: 1, c: -1, d: 0 },
  { a: -1, b: 0, c: 0, d: -1 },
  { a: 0, b: -1, c: 1, d: 0 },
];

const quarter = (turns: number): number => ((turns % 4) + 4) % 4;

export function orientationBasis(orientation: Orientation): Basis {
  const turned = TURNED[quarter(orientation.turns)];
  // A left-right mirror negates x after the turn.
  return orientation.mirrored
    ? { a: -turned.a, b: turned.b, c: -turned.c, d: turned.d }
    : { ...turned };
}

/** Apply a basis to a vector (no scale, no offset). */
export function applyBasis(basis: Basis, x: number, y: number): Point {
  return { x: basis.a * x + basis.c * y, y: basis.b * x + basis.d * y };
}

/** Apply the inverse of a basis: the transpose of a quarter-turn/mirror basis. */
export function applyInverseBasis(basis: Basis, x: number, y: number): Point {
  return { x: basis.a * x + basis.b * y, y: basis.c * x + basis.d * y };
}

/** Degrees shown for an orientation: 0, 90, 180 or 270. */
export function orientationDegrees(orientation: Orientation): number {
  return quarter(orientation.turns) * 90;
}

/** Same turn count (mod 4) and mirror flag. */
export function sameOrientation(a: Orientation, b: Orientation): boolean {
  return quarter(a.turns) === quarter(b.turns) && a.mirrored === b.mirrored;
}

export function isUpright(orientation: Orientation): boolean {
  return sameOrientation(orientation, UPRIGHT);
}

/** The operation as seen on screen: "rotate right" always turns what the
 * user sees clockwise, mirrored or not (which is why the stored turn count
 * runs backwards while mirrored - a clockwise turn of a mirrored picture
 * unwinds the rotation that was applied before the mirror). */
export function turn(orientation: Orientation, op: ViewTurn): Orientation {
  switch (op) {
    case "rotateRight":
      return { turns: quarter(orientation.turns + (orientation.mirrored ? -1 : 1)), mirrored: orientation.mirrored };
    case "rotateLeft":
      return { turns: quarter(orientation.turns + (orientation.mirrored ? 1 : -1)), mirrored: orientation.mirrored };
    case "flipHorizontal":
      return { turns: quarter(orientation.turns), mirrored: !orientation.mirrored };
    case "flipVertical":
      return { turns: quarter(orientation.turns + 2), mirrored: !orientation.mirrored };
  }
}

export const VIEW_TURNS: readonly ViewTurn[] = ["rotateRight", "rotateLeft", "flipHorizontal", "flipVertical"];

export const VIEW_TURN_LABELS: Record<ViewTurn, string> = {
  rotateRight: "Rotate view right",
  rotateLeft: "Rotate view left",
  flipHorizontal: "Flip view horizontally",
  flipVertical: "Flip view vertically",
};

/** Key combinations as shown in the View menu, the canvas context menu
 * and the tab-row shortcuts card (Shift + the letter in VIEW_TURN_KEYS). */
export const VIEW_TURN_SHORTCUTS: Record<ViewTurn, string> = {
  rotateRight: "Shift+R",
  rotateLeft: "Shift+L",
  flipHorizontal: "Shift+H",
  flipVertical: "Shift+V",
};

/** The letter after Shift that triggers each operation on the canvas. */
export const VIEW_TURN_KEYS: Readonly<Record<string, ViewTurn>> = {
  r: "rotateRight",
  l: "rotateLeft",
  h: "flipHorizontal",
  v: "flipVertical",
};

export const RESET_VIEW_LABEL = "Reset view orientation";

/** The orientation menu shared by the header's View button and the canvas
 * context menu, so both always list the same operations and shortcuts. */
export function orientationMenuItems(options: {
  turn: (op: ViewTurn) => void;
  reset: () => void;
  upright: boolean;
}): MenuItem[] {
  return [
    ...VIEW_TURNS.map((op) => ({
      label: VIEW_TURN_LABELS[op],
      shortcut: VIEW_TURN_SHORTCUTS[op],
      run: () => options.turn(op),
    })),
    {
      label: RESET_VIEW_LABEL,
      disabled: options.upright,
      reason: "The view is already upright",
      run: options.reset,
    },
  ];
}
