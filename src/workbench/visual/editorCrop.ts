import type { CropRect, Point } from "../placement/projectDoc";
import type { VisualImage } from "./model";
import { cropPatch, visualCropRect, worldFootprint, worldToSource } from "./transform";
import { insideCropQuad, validCropQuad } from "./cropBoundary";

export type CropAlignment = "image" | "editor";
export interface CropPatch { crop: CropRect; x: number; y: number; cropQuad: Point[] | null }
export const rectCorners = (r: CropRect): Point[] => [
  { x: r.x, y: r.y }, { x: r.x + r.w, y: r.y },
  { x: r.x + r.w, y: r.y + r.h }, { x: r.x, y: r.y + r.h },
];
export function applyCropPatch(image: VisualImage, patch: CropPatch): VisualImage {
  const next = { ...image, ...patch, cropQuad: patch.cropQuad ?? undefined };
  if (!patch.cropQuad) delete next.cropQuad;
  return next;
}
const lerpRect = (a: CropRect, b: CropRect, t: number): CropRect => ({
  x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t,
  w: a.w + (b.w - a.w) * t, h: a.h + (b.h - a.h) * t,
});
/** A world rectangle is inside the photograph iff its four inverse-mapped
 * corners are inside the source rectangle (the valid homography has no pole). */
export function editorFrameInside(image: VisualImage, frame: CropRect): boolean {
  return rectCorners(frame).every(p => {
    const q = worldToSource(image, p);
    return Number.isFinite(q.x) && Number.isFinite(q.y) && q.x >= 0 && q.y >= 0 && q.x <= image.width && q.y <= image.height;
  });
}
/** Interpolate a valid frame toward the requested one. Convex source coverage
 * makes this interval monotonic; a fixed 40 steps bounds pointer work. */
export function constrainEditorFrame(image: VisualImage, before: CropRect, wanted: CropRect): CropRect {
  if (editorFrameInside(image, wanted)) return wanted;
  let lo = 0, hi = 1;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (editorFrameInside(image, lerpRect(before, wanted, mid))) lo = mid;
    else hi = mid;
  }
  return lerpRect(before, wanted, lo);
}
/** Inscribe an axis-aligned frame in the current boundary. Already-level
 * crops reopen at the same edges; switching axes can reduce the draft only. */
export function initialEditorFrame(image: VisualImage): CropRect {
  const corners = worldFootprint(image);
  const center = { x: corners.reduce((v,p) => v + p.x, 0) / 4, y: corners.reduce((v,p) => v + p.y, 0) / 4 };
  const w = Math.max(...corners.map(p => p.x)) - Math.min(...corners.map(p => p.x));
  const h = Math.max(...corners.map(p => p.y)) - Math.min(...corners.map(p => p.y));
  const wanted = { x: center.x - w / 2, y: center.y - h / 2, w, h };
  const source = image.cropQuad ?? rectCorners(visualCropRect(image));
  const inside = (r: CropRect) => editorFrameInside(image, r) && rectCorners(r).every(p => insideCropQuad(source, worldToSource(image, p)));
  let lo = 0, hi = 1;
  if (inside(wanted)) return wanted;
  for (let i = 0; i < 40; i++) {
    const t = (lo + hi) / 2;
    if (inside({ x: center.x - w * t / 2, y: center.y - h * t / 2, w: w * t, h: h * t })) lo = t;
    else hi = t;
  }
  return { x: center.x - w * lo / 2, y: center.y - h * lo / 2, w: w * lo, h: h * lo };
}
/** Store a precise source quad plus its outward-rounded source bounding rect.
 * The rect's center compensation preserves every pixel's world position. */
export function editorCropPatch(image: VisualImage, frame: CropRect): CropPatch | null {
  const quad = rectCorners(frame).map(p => worldToSource(image, p));
  if (!validCropQuad(quad, image)) return null;
  const x = Math.max(0, Math.floor(Math.min(...quad.map(p => p.x))));
  const y = Math.max(0, Math.floor(Math.min(...quad.map(p => p.y))));
  const right = Math.min(image.width, Math.ceil(Math.max(...quad.map(p => p.x))));
  const bottom = Math.min(image.height, Math.ceil(Math.max(...quad.map(p => p.y))));
  return { ...cropPatch(image, { x, y, w: right - x, h: bottom - y }), cropQuad: quad };
}
