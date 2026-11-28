import type { Point } from "../placement/projectDoc";
import type { CopperTrace, CopperZone } from "./model";

export type CopperPath = CopperTrace | CopperZone;
export interface CopperHandle {
  kind: "vertex" | "midpoint";
  /** Vertex index, or the segment's first vertex (including a zone's closing edge). */
  index: number;
  point: Point;
}
export const COPPER_HANDLE_GRAB_PX = 8;

export function copperHandles(path: CopperPath, scale: number): CopperHandle[] {
  const handles: CopperHandle[] = path.points.map((point, index) => ({ kind: "vertex", index, point }));
  const segments = path.points.length - ("width" in path ? 1 : 0);
  for (let i = 0; i < segments; i++) {
    const a = path.points[i], b = path.points[(i + 1) % path.points.length];
    // Keep handles distinct when zoomed out; all existing vertices remain visible.
    if (Math.hypot(b.x - a.x, b.y - a.y) * scale < 28) continue;
    handles.push({ kind: "midpoint", index: i, point: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } });
  }
  return handles;
}

export function hitCopperHandle(paths: CopperPath[], point: Point, scale: number): (CopperHandle & { element: CopperPath }) | undefined {
  // Existing vertices outrank segment insertions, even when several paths overlap.
  for (const kind of ["vertex", "midpoint"] as const) {
    let best: (CopperHandle & { element: CopperPath }) | undefined;
    let distance = COPPER_HANDLE_GRAB_PX / scale;
    for (const element of paths) for (const handle of copperHandles(element, scale)) {
      if (handle.kind !== kind) continue;
      const d = Math.hypot(point.x - handle.point.x, point.y - handle.point.y);
      if (d < distance) { distance = d; best = { ...handle, element }; }
    }
    if (best) return best;
  }
  return undefined;
}

export function drawCopperHandles(ctx: CanvasRenderingContext2D, path: CopperPath, scale: number): void {
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.setLineDash([]);
  ctx.lineWidth = 1.5 / scale;
  ctx.strokeStyle = "#ffcd11";
  ctx.fillStyle = "#141a22";
  for (const h of copperHandles(path, scale)) {
    ctx.beginPath();
    if (h.kind === "vertex") ctx.rect(h.point.x - 4 / scale, h.point.y - 4 / scale, 8 / scale, 8 / scale);
    else ctx.arc(h.point.x, h.point.y, 3 / scale, 0, Math.PI * 2);
    ctx.fill(); ctx.stroke();
  }
  ctx.restore();
}

/** A circular via drill, in the drawing space of the element being painted. */
export interface Drill {
  x: number;
  y: number;
  r: number;
}

/** Limits later painting to `box` minus the drills. A trace that ends on or
 * crosses a via therefore stops at the drill wall, and the photograph keeps
 * showing through the hole instead of the trace's color filling it in.
 * Even-odd winding cuts every drill out regardless of path direction. */
export function clipAroundDrills(
  ctx: CanvasRenderingContext2D,
  box: { left: number; right: number; top: number; bottom: number },
  drills: readonly Drill[],
): void {
  ctx.beginPath();
  ctx.rect(box.left, box.top, box.right - box.left, box.bottom - box.top);
  for (const d of drills) {
    // A fresh subpath per circle; arc() would otherwise join it to the previous one.
    ctx.moveTo(d.x + d.r, d.y);
    ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
  }
  ctx.clip("evenodd");
}

/** A white dashed center with black casing stays distinct on both bright
 * metal/white masks and dark/colored masks. Only the quiet band uses physical width. */
export function drawTraceDraft(ctx: CanvasRenderingContext2D, points: Point[], width: number, scale: number): void {
  ctx.save();
  ctx.strokeStyle = "#ffcd11";
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.setLineDash([]);
  ctx.beginPath();
  points.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
  ctx.globalAlpha = 0.12;
  ctx.lineWidth = width;
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.setLineDash([6 / scale, 6 / scale]);
  // Identical dash phase and geometry keep a 1 CSS-px black edge around white.
  // The wider gap keeps the round-ended casing visibly dashed too.
  ctx.strokeStyle = "#000000";
  ctx.lineWidth = 3.5 / scale;
  ctx.stroke();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 1.5 / scale;
  ctx.stroke();
  ctx.restore();
}

/** A translucent fill preview and a white dashed boundary with black casing
 * matching the trace draft style. */
export function drawZoneDraft(
  ctx: CanvasRenderingContext2D,
  polygon: Point[],
  placedVertices: Point[],
  scale: number,
): void {
  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.beginPath();
  polygon.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  // Only close and fill when there are at least 3 vertices (a real polygon).
  // Closing a 2-point line doubles back on itself, causing dashed-line interference.
  if (polygon.length >= 3) {
    ctx.closePath();
    ctx.fillStyle = "#ffcd11";
    ctx.globalAlpha = 0.22;
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  ctx.setLineDash([6 / scale, 6 / scale]);
  // Identical dash phase and geometry keep a 1 CSS-px black edge around white.
  ctx.strokeStyle = "#000000";
  ctx.lineWidth = 3.5 / scale;
  ctx.stroke();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 1.5 / scale;
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = "#ffcd11";
  for (const q of placedVertices) {
    ctx.beginPath();
    ctx.arc(q.x, q.y, 3.5 / scale, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

/** Draws 45-degree diagonal hatching lines across a zone polygon.
 * Unassigned zones display black diagonal hatching lines with a dashed
 * white border, and net-assigned zones display coloured diagonal hatching
 * lines in their net color.
 * The lines are clipped to the polygon boundary and spaced consistently
 * in screen pixels across zoom levels so the zone is immediately visible
 * on board photographs. */
export function drawZoneHatching(
  ctx: CanvasRenderingContext2D,
  pts: Point[],
  color: string,
  scale: number,
  alpha = 0.6,
): void {
  if (pts.length < 3 || !Number.isFinite(scale) || scale <= 0) return;
  let minX = pts[0].x, maxX = pts[0].x, minY = pts[0].y, maxY = pts[0].y;
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const w = maxX - minX;
  const h = maxY - minY;
  if (w <= 0 || h <= 0) return;

  const desiredScreenSpacing = 12;
  const step = desiredScreenSpacing / scale;
  if (!Number.isFinite(step) || step <= 0) return;
  const effectiveStep = Math.max(step, (w + h) / 300);

  ctx.save();
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  ctx.closePath();
  ctx.clip();

  ctx.beginPath();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5 / scale;
  ctx.globalAlpha = alpha;
  ctx.lineCap = "butt";
  ctx.setLineDash([]);

  const startX = Math.floor((minX - h) / effectiveStep) * effectiveStep;
  for (let x = startX; x <= maxX + effectiveStep; x += effectiveStep) {
    ctx.moveTo(x, maxY);
    ctx.lineTo(x + h, minY);
  }
  ctx.stroke();
  ctx.beginPath();
  ctx.restore();
}

