// Pure pointer/drawing state machine. The stage owns one mutable Draft at a
// time; geometry lives here during drags and commits to the store as a single
// write on pointer-up. Board coordinates in, commands out.

import type { Component, Point, Shape } from "./projectDoc";
import type { Tool } from "./store";
import type { View } from "./view";
import { boardToScreen, panBy } from "./view";
import { UPRIGHT, applyBasis, orientationBasis, type Orientation } from "./viewOrientation";
import type { EllipseHandle, RectHandle } from "./geometry";
import {
  bbox,
  ellipseFromAnchor,
  ellipseHandlePoints,
  insertPolygonVertex,
  movePolygonVertex,
  moveShape,
  normalizeRect,
  polygonIsCommittable,
  rectFromAnchor,
  rectHandlePoints,
  resizeEllipse,
  resizeRect,
  shapeHit,
} from "./geometry";

export const MIN_SHAPE_SIZE = 3;
export const HIT_TOLERANCE = 6;
const HANDLE_HIT_RADIUS = 4;

export interface PointerInput {
  boardPoint: Point;
  screenPoint: Point;
  button: number;
  shift: boolean;
}

export interface World {
  tool: Tool;
  components: Component[];
  selectedId: string | null;
  /** Ordered multi-selection (click order; index 0 = the reference). */
  selectedIds: string[];
  /** Composite screen/scene scale (the scene view scale; board scale is
   * already baked into scene coordinates, so this keeps the hit tolerance
   * in screen px without a second factor). */
  scale: number;
  view: View;
  spaceDown: boolean;
  /** Scene px → screen px. CanvasStage supplies the view's own mapping;
   * without it the controller applies the view (orientation, scale, offset)
   * itself, so the controller and its tests can run without a full scene
   * provider. */
  imageToScreen?: (point: Point) => Point;
}

export type Draft =
  | { kind: "none" }
  | { kind: "rect"; anchor: Point; current: Point; shift: boolean; fixed?: boolean }
  | { kind: "ellipse"; anchor: Point; current: Point; shift: boolean; fixed?: boolean }
  | { kind: "polygon"; points: Point[]; cursor: Point }
  | { kind: "move"; id: string; original: Shape; startBoard: Point; currentBoard: Point; members?: MoveMember[]; collapse?: boolean }
  | { kind: "rectResize"; id: string; handle: RectHandle; original: Shape }
  | { kind: "ellipseResize"; id: string; handle: EllipseHandle; original: Shape }
  | { kind: "vertexDrag"; id: string; original: Shape; index: number }
  | { kind: "rubber"; anchor: Point; current: Point }
  | { kind: "pan"; lastScreen: Point; origin: View }
  | { kind: "lockedDrag"; id: string };

/** One unlocked participant of a group move (grabbed marking included). */
export interface MoveMember { id: string; original: Shape }

/** CSS cursors the controller can request. A resize handle's direction
 * cursor follows the handle as it appears on screen, i.e. after the view
 * orientation (see cursorForHandle). */
export type Cursor =
  | "default"
  | "not-allowed"
  | "move"
  | "crosshair"
  | "nwse-resize"
  | "nesw-resize"
  | "ns-resize"
  | "ew-resize";

export type Command =
  | { type: "select"; id: string | null }
  | { type: "selectToggle"; id: string }
  | { type: "selectMany"; ids: string[] }
  | { type: "add"; shape: Shape }
  | { type: "updateShape"; id: string; shape: Shape }
  | { type: "updateShapes"; patches: Array<{ id: string; shape: Shape }> }
  | { type: "view"; view: View }
  | { type: "cursor"; cursor: Cursor };

export interface Step {
  draft: Draft;
  commands: Command[];
  /** Live shape preview while a drag is active. */
  preview?: Shape;
  /** All live previews for a group gesture (multi-selection move); falls
   * back to `preview` alone when absent. */
  previews?: Shape[];
}

export const none: Draft = { kind: "none" };

const tol = (world: World) => HIT_TOLERANCE / Math.max(world.scale, 0.0001);

/** Direction cursor for a rect/ellipse resize handle as it appears on
 * screen (corner letters pick the diagonal, single letters the axis): the
 * handle's scene direction is turned by the view orientation first, so an
 * east handle reads ns-resize in a 90°-turned view and the diagonals swap
 * under a mirror. */
export function cursorForHandle(handle: RectHandle | EllipseHandle, orientation: Orientation = UPRIGHT): Cursor {
  // Unit scene direction of the handle (n = up, e = right), as turned on screen.
  const direction = applyBasis(
    orientationBasis(orientation),
    handle.includes("e") ? 1 : handle.includes("w") ? -1 : 0,
    handle.includes("s") ? 1 : handle.includes("n") ? -1 : 0,
  );
  const horizontal = direction.x !== 0;
  const vertical = direction.y !== 0;
  if (vertical && horizontal) {
    return direction.x === direction.y ? "nwse-resize" : "nesw-resize";
  }
  return vertical ? "ns-resize" : "ew-resize";
}

function selected(world: World): Component | undefined {
  return world.components.find((component) => component.id === world.selectedId);
}

function topHit(world: World, point: Point): Component | undefined {
  for (let index = world.components.length - 1; index >= 0; index--) {
    const component = world.components[index];
    if (shapeHit(component.shape, point, tol(world))) return component;
  }
  return undefined;
}

/** Unlocked participants of a group move: every selected marking plus the
 * grabbed one (it may be freshly shift-added and not in the selection yet).
 * Undefined when fewer than two would move, so a plain single-move applies. */
function multiMembers(world: World, grabbedId: string): MoveMember[] | undefined {
  const ids = world.selectedIds.includes(grabbedId) ? world.selectedIds : [...world.selectedIds, grabbedId];
  const members = ids
    .map((id) => world.components.find((component) => component.id === id))
    .filter((component): component is Component => Boolean(component && !component.locked))
    .map((component) => ({ id: component.id, original: component.shape }));
  return members.length > 1 ? members : undefined;
}

/** Builds the move draft for a hit marking: a group move whenever the
 * multi-selection brings more than one unlocked member, otherwise the
 * single-move draft (locked hits stay a lockedDrag). `collapse` marks the
 * plain click on an already-selected member: a clean release then collapses
 * the selection to it. Shift-added members never collapse. */
function startMove(world: World, hit: Component, input: PointerInput, commands: Command[], collapse: boolean): Step {
  if (hit.locked) {
    return { draft: { kind: "lockedDrag", id: hit.id }, commands: [...commands, { type: "cursor", cursor: "not-allowed" }] };
  }
  const members = multiMembers(world, hit.id);
  return {
    draft: {
      kind: "move",
      id: hit.id,
      original: hit.shape,
      startBoard: input.boardPoint,
      currentBoard: input.boardPoint,
      ...(members ? { members } : {}),
      ...(members && collapse ? { collapse: true } : {}),
    },
    commands: [...commands, { type: "cursor", cursor: "move" }],
  };
}

/** bbox of `shape` intersected by the rubber band (strict inequalities, so a
 * zero-area band never catches anything). */
function bandCatches(band: { x: number; y: number; w: number; h: number }, shape: Shape): boolean {
  const box = bbox(shape);
  return band.x < box.x + box.w && band.x + band.w > box.x && band.y < box.y + box.h && band.y + band.h > box.y;
}

function toScreen(world: World, point: Point): Point {
  if (world.imageToScreen) return world.imageToScreen(point);
  return boardToScreen(world.view, point);
}

/** Handle hit for the selected, unlocked shape (screen-space radius).
 * With a multi-selection no resize handles are offered (they bind to the
 * single primary selection), so group drags start anywhere on a member. */
export function handleHit(world: World, screenPoint: Point): Draft | null {
  if (world.selectedIds.length > 1) return null;
  const component = selected(world);
  if (!component || component.locked) return null;
  const shape = component.shape;
  if ("rect" in shape) {
    for (const handle of rectHandlePoints(shape.rect)) {
      if (Math.hypot(toScreen(world, handle.point).x - screenPoint.x, toScreen(world, handle.point).y - screenPoint.y) <= HANDLE_HIT_RADIUS) {
        return { kind: "rectResize", id: component.id, handle: handle.handle, original: shape };
      }
    }
  } else if ("ellipse" in shape) {
    for (const handle of ellipseHandlePoints(shape.ellipse)) {
      if (Math.hypot(toScreen(world, handle.point).x - screenPoint.x, toScreen(world, handle.point).y - screenPoint.y) <= HANDLE_HIT_RADIUS) {
        return { kind: "ellipseResize", id: component.id, handle: handle.handle, original: shape };
      }
    }
  } else {
    for (const vertex of shape.polygon.points) {
      const screen = toScreen(world, vertex);
      if (Math.hypot(screen.x - screenPoint.x, screen.y - screenPoint.y) <= HANDLE_HIT_RADIUS) {
        return {
          kind: "vertexDrag",
          id: component.id,
          original: shape,
          index: shape.polygon.points.indexOf(vertex),
        };
      }
    }
    for (let edge = 0; edge < shape.polygon.points.length; edge++) {
      const a = shape.polygon.points[edge];
      const b = shape.polygon.points[(edge + 1) % shape.polygon.points.length];
      const midpoint = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const screen = toScreen(world, midpoint);
      if (Math.hypot(screen.x - screenPoint.x, screen.y - screenPoint.y) <= HANDLE_HIT_RADIUS) {
        const points = insertPolygonVertex(shape.polygon.points, edge);
        return {
          kind: "vertexDrag",
          id: component.id,
          original: { polygon: { points } },
          index: edge + 1,
        };
      }
    }
  }
  return null;
}

export function pointerDown(draft: Draft, input: PointerInput, world: World): Step {
  const commands: Command[] = [];
  // Panning wins over everything: middle button, Space, or the Pan tool.
  if (input.button === 1 || world.spaceDown || world.tool === "pan") {
    return { draft: { kind: "pan", lastScreen: input.screenPoint, origin: world.view }, commands };
  }
  if (input.button !== 0) return { draft, commands };

  if (world.tool === "rect" || world.tool === "ellipse" || world.tool === "square" || world.tool === "circle") {
    // Square/Circle are the constrained twins of rect/ellipse: the 1:1 lock
    // stays on for the whole drag (Shift gives the same result transiently).
    const constrained = world.tool === "square" || world.tool === "circle";
    return {
      draft: {
        kind: world.tool === "rect" || world.tool === "square" ? "rect" : "ellipse",
        anchor: input.boardPoint,
        current: input.boardPoint,
        shift: constrained || input.shift,
        ...(constrained ? { fixed: true } : {}),
      } as Extract<Draft, { kind: "rect" | "ellipse" }>,
      commands,
    };
  }
  if (world.tool === "polygon") {
    if (draft.kind === "polygon") {
      // Zone-style closure (visual-editor parity): clicking back onto the
      // first vertex — a screen-px tolerance, like the zone tool — commits
      // the ring instead of adding a near-duplicate vertex.
      if (
        draft.points.length >= 3 &&
        Math.hypot(input.boardPoint.x - draft.points[0].x, input.boardPoint.y - draft.points[0].y) < 9 / world.scale
      ) {
        return closePolygon(draft);
      }
      // Appending also moves the rubber-band anchor, so the line to the
      // cursor starts from the vertex just placed.
      return { draft: { ...draft, points: [...draft.points, input.boardPoint], cursor: input.boardPoint }, commands };
    }
    return { draft: { kind: "polygon", points: [input.boardPoint], cursor: input.boardPoint }, commands };
  }

  // Select tool.
  const handle = handleHit(world, input.screenPoint);
  if (handle) {
    // Starting a resize shows the handle's direction cursor; polygon
    // vertices drag freely, so they keep the move cursor.
    const cursor: Cursor =
      handle.kind === "rectResize" || handle.kind === "ellipseResize"
        ? cursorForHandle(handle.handle, world.view.orientation)
        : "move";
    return { draft: handle, commands: [{ type: "cursor", cursor }] };
  }
  const hit = topHit(world, input.boardPoint);
  // Shift over pictures/empty space starts the add-to-selection rubber band;
  // it never selects or moves the picture (plain drag keeps doing that).
  if (input.shift && !hit && world.components.length > 0) {
    return { draft: { kind: "rubber", anchor: input.boardPoint, current: input.boardPoint }, commands };
  }
  if (hit) {
    if (input.shift) {
      const wasSelected = world.selectedIds.includes(hit.id);
      commands.push({ type: "selectToggle", id: hit.id });
      // Removing ends the gesture; adding may start dragging the group.
      if (wasSelected) return { draft: none, commands };
      return startMove(world, hit, input, commands, false);
    }
    // A plain click on an already-selected member keeps the group and starts
    // a group move; a clean click (no movement) collapses the selection.
    const collapse = world.selectedIds.includes(hit.id);
    if (!collapse) commands.push({ type: "select", id: hit.id });
    return startMove(world, hit, input, commands, collapse);
  }
  commands.push({ type: "select", id: null });
  return { draft: none, commands };
}

function draftShape(draft: Draft, input: PointerInput): Shape | undefined {
  switch (draft.kind) {
    case "rect":
      return rectFromAnchor(draft.anchor, input.boardPoint, draft.shift);
    case "ellipse":
      return ellipseFromAnchor(draft.anchor, input.boardPoint, draft.shift);
    case "move":
      return moveShape(
        draft.original,
        input.boardPoint.x - draft.startBoard.x,
        input.boardPoint.y - draft.startBoard.y,
      );
    case "rectResize": {
      const rect = "rect" in draft.original ? draft.original.rect : { x: 0, y: 0, w: 1, h: 1 };
      return { rect: resizeRect(rect, draft.handle, input.boardPoint) };
    }
    case "ellipseResize": {
      const ellipse = "ellipse" in draft.original
        ? draft.original.ellipse
        : { cx: 0, cy: 0, rx: 1, ry: 1 };
      return { ellipse: resizeEllipse(ellipse, draft.handle, input.boardPoint) };
    }
    case "vertexDrag": {
      if (!("polygon" in draft.original)) return undefined;
      return {
        polygon: { points: movePolygonVertex(draft.original.polygon.points, draft.index, input.boardPoint) },
      };
    }
    default:
      return undefined;
  }
}

export function shapeIsValid(shape: Shape | undefined): boolean {
  if (!shape) return false;
  if ("rect" in shape) return shape.rect.w > 0 && shape.rect.h > 0;
  if ("ellipse" in shape) return shape.ellipse.rx > 0 && shape.ellipse.ry > 0;
  return polygonIsCommittable(shape.polygon.points);
}

export function pointerMove(draft: Draft, input: PointerInput, _world: World): Step {
  void _world;
  const commands: Command[] = [];
  switch (draft.kind) {
    case "rect":
    case "ellipse": {
      // `fixed` (Square/Circle tools) keeps the 1:1 constraint locked for the
      // whole drag regardless of the live Shift state.
      const next = { ...draft, current: input.boardPoint, shift: draft.fixed ? true : input.shift };
      return { draft: next, commands, preview: draftShape(next, input) };
    }
    case "polygon":
      return { draft: { ...draft, cursor: input.boardPoint }, commands };
    case "rubber":
      return { draft: { ...draft, current: input.boardPoint }, commands };
    case "move": {
      // currentBoard tracks the live pointer so pointer-up can tell a real
      // drag from a clean click.
      const next = { ...draft, currentBoard: input.boardPoint };
      if (!next.members) return { draft: next, commands, preview: draftShape(next, input) };
      const dx = input.boardPoint.x - next.startBoard.x;
      const dy = input.boardPoint.y - next.startBoard.y;
      const previews = next.members.map((member) => moveShape(member.original, dx, dy));
      const grabbed = next.members.findIndex((member) => member.id === next.id);
      return { draft: next, commands, preview: previews[grabbed] ?? previews[0], previews };
    }
    case "rectResize":
    case "ellipseResize":
    case "vertexDrag":
      return { draft, commands, preview: draftShape(draft, input) };
    case "pan": {
      const view = panBy(draft.origin, input.screenPoint.x - draft.lastScreen.x, input.screenPoint.y - draft.lastScreen.y);
      return { draft, commands: [{ type: "view", view }] };
    }
    case "lockedDrag":
      return { draft, commands: [{ type: "cursor", cursor: "not-allowed" }] };
    default:
      return { draft, commands };
  }
}

export function pointerUp(draft: Draft, input: PointerInput, world: World): Step {
  const commands: Command[] = [];
  switch (draft.kind) {
    case "rect":
    case "ellipse": {
      const preview = draftShape(draft, input);
      const box = preview ? bbox(preview) : { w: 0, h: 0 };
      if (box.w >= MIN_SHAPE_SIZE && box.h >= MIN_SHAPE_SIZE && preview) {
        commands.push({ type: "add", shape: preview });
      }
      return { draft: none, commands };
    }
    case "move": {
      if (draft.members) {
        const moved = draft.currentBoard.x !== draft.startBoard.x || draft.currentBoard.y !== draft.startBoard.y;
        if (!moved) {
          // Clean click on a selected member: collapse the selection to it.
          // (A shift-added member just joins — no collapse, no commit.)
          return { draft: none, commands: draft.collapse ? [{ type: "select", id: draft.id }] : [] };
        }
        const dx = input.boardPoint.x - draft.startBoard.x;
        const dy = input.boardPoint.y - draft.startBoard.y;
        const patches = draft.members
          .map((member) => ({ id: member.id, shape: moveShape(member.original, dx, dy) }))
          .filter((patch) => shapeIsValid(patch.shape));
        // One batched command: the stage commits it as a single mutation.
        if (patches.length > 0) commands.push({ type: "updateShapes", patches });
        return { draft: none, commands };
      }
      const preview = draftShape(draft, input);
      if (shapeIsValid(preview)) commands.push({ type: "updateShape", id: draft.id, shape: preview! });
      return { draft: none, commands };
    }
    case "rubber": {
      const band = normalizeRect(draft.anchor, input.boardPoint);
      const ids = world.components.filter((component) => bandCatches(band, component.shape)).map((component) => component.id);
      if (ids.length > 0) commands.push({ type: "selectMany", ids });
      return { draft: none, commands };
    }
    case "rectResize":
    case "ellipseResize":
    case "vertexDrag": {
      const preview = draftShape(draft, input);
      if (shapeIsValid(preview)) commands.push({ type: "updateShape", id: draft.id, shape: preview! });
      return { draft: none, commands };
    }
    case "polygon":
      // Click-driven draft: releasing the button must NOT end the polygon.
      // Vertices land on pointer-down; Enter or double-click commits
      // (closePolygon), Backspace undoes a point, Escape cancels.
      return { draft, commands };
    default:
      return { draft: none, commands };
  }
}

/** Finishes a polygon draft: >= 3 distinct points commit, otherwise discard. */
export function closePolygon(draft: Draft): Step {
  if (draft.kind !== "polygon") return { draft, commands: [] };
  const commands: Command[] = [];
  const points = draft.points.filter(
    (point, index) => index === draft.points.length - 1 || point.x !== draft.points[index + 1].x || point.y !== draft.points[index + 1].y,
  );
  if (polygonIsCommittable(points)) {
    commands.push({ type: "add", shape: { polygon: { points } } });
  }
  return { draft: none, commands };
}

export function keyDown(draft: Draft, key: string, world: World): Step {
  if (draft.kind === "polygon") {
    if (key === "Enter") return closePolygon(draft);
    if (key === "Backspace") {
      if (draft.points.length <= 1) return { draft: none, commands: [] };
      return { draft: { ...draft, points: draft.points.slice(0, -1) }, commands: [] };
    }
    if (key === "Escape") return { draft: none, commands: [] };
    return { draft, commands: [] };
  }
  if (key === "Escape" && draft.kind !== "none") return { draft: none, commands: [] };
  if (key === "Escape" && world.selectedId) {
    return { draft: none, commands: [{ type: "select", id: null }] };
  }
  return { draft, commands: [] };
}
