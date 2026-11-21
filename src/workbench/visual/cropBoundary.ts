import type { Point } from "../placement/projectDoc";
import type { VisualImage } from "./model";

/** Ordered convex quadrilateral, in original source pixels. Either winding
 * is valid (a mirrored photograph reverses it). */
export function validCropQuad(points: Point[], image: Pick<VisualImage, "width" | "height">): boolean {
  if (points.length !== 4 || points.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x < 0 || p.y < 0 || p.x > image.width || p.y > image.height)) return false;
  const turns = points.map((a, i) => {
    const b = points[(i + 1) % 4], c = points[(i + 2) % 4];
    return (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
  });
  return turns.every(n => n > 1e-9) || turns.every(n => n < -1e-9);
}

export function insideCropQuad(points: Point[], p: Point): boolean {
  let sign = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    if (Math.abs(cross) <= 1e-7) continue;
    const next = Math.sign(cross);
    if (sign && next !== sign) return false;
    sign = next;
  }
  return true;
}
