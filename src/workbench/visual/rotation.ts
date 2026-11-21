import type { Point } from "../placement/projectDoc";
import type { VisualImage, Warp2 } from "./model";
import { composeWarpLeft, normalizeRotation, rotationMatrix } from "./transform";

export type LineAxis = "horizontal" | "vertical";
export type VisualToolResult = number | LineAxis | null;
export interface RotationPatch { rotation?: number | null; warp?: Warp2 | null }
export interface RotationDraft { imageId: string; expectedPose: string; patch: RotationPatch }
export interface StraightenChoice { imageName: string; horizontal: number; vertical: number; axis: LineAxis }

/** Smallest rotation to an undirected axis: endpoint order never flips the photo. */
export function lineRotation(a: Point, b: Point, axis: LineAxis): number | null {
  if (![a.x, a.y, b.x, b.y].every(Number.isFinite) || (a.x === b.x && a.y === b.y)) return null;
  const dx = b.x - a.x, dy = b.y - a.y;
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  const angle = Math.atan2(dy, dx) * 180 / Math.PI;
  const delta = (axis === "horizontal" ? 0 : 90) - angle;
  return ((delta + 90) % 180 + 180) % 180 - 90;
}

/** Left-compose a WORLD rotation, preserving flips, scale and perspective. */
export function rotationPatch(image: VisualImage, delta: number): RotationPatch {
  if (image.warp) return { warp: composeWarpLeft(image.warp, rotationMatrix(delta)) };
  if (image.flipH === image.flipV) return { rotation: normalizeRotation((image.rotation ?? 0) + delta) };
  return { warp: rotationMatrix(delta) };
}

export function applyRotationPatch(image: VisualImage, patch: RotationPatch): VisualImage {
  const next = { ...image };
  if (patch.rotation === null || (patch.rotation !== undefined && Math.abs(patch.rotation) < 1e-9)) delete next.rotation;
  else if (patch.rotation !== undefined) next.rotation = patch.rotation;
  if (patch.warp === null || (patch.warp && Math.abs(patch.warp.a - 1) < 1e-12 && Math.abs(patch.warp.d - 1) < 1e-12 && Math.abs(patch.warp.b) < 1e-12 && Math.abs(patch.warp.c) < 1e-12)) delete next.warp;
  else if (patch.warp !== undefined) next.warp = patch.warp;
  return next;
}

/** Pose only: metadata and opacity changes do not invalidate a rotation draft. */
export function rotationPose(image: VisualImage): string {
  return JSON.stringify([image.id, image.assetHash, image.width, image.height, image.x, image.y,
    image.crop ?? null, image.rotation ?? 0, image.flipH, image.flipV, image.scaleX ?? 1,
    image.scaleY ?? 1, image.warp ?? null, image.perspective ?? null, image.cropQuad ?? null]);
}
