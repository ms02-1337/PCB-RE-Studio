// @vitest-environment node
import { expect, it } from "vitest";
import { createVisualToolController, type VisualPointerEvent } from "./toolController";
import type { VisualImage } from "./model";
import { hitVisualImage } from "./model";
import { applyCropPatch, constrainEditorFrame, editorCropPatch, editorFrameInside, initialEditorFrame, rectCorners } from "./editorCrop";
import { sourceToWorld, worldFootprint, worldToSource } from "./transform";
import { validCropQuad } from "./cropBoundary";
import { planImageTiles } from "./imageTiles";

const base: VisualImage = { id: "photo", name: "Photo", assetHash: "a".repeat(64), width: 400, height: 300, x: 17, y: -30, flipH: false, flipV: false, visible: true, opacity: 1, locked: false };
const event = (phase: VisualPointerEvent["phase"], p: { x: number; y: number }): VisualPointerEvent => ({ phase, world: p, screen: p, shift: false });
const poses: Partial<VisualImage>[] = [
  { rotation: 37.2 },
  { rotation: 21, flipH: true, scaleX: 1.4, scaleY: 0.8 },
  { rotation: 18, warp: { a: 1.1, b: 0.12, c: -0.3, d: 0.9 } },
  { rotation: 14, flipV: true, perspective: { a: 1.02, b: 0.001, c: 0.5, d: -0.001, e: 1.01, f: -0.25, g: 0.0001, h: 0.0002 } },
];
it.each(poses)("keeps the crop level and pixels pinned under %j", pose => {
  const image = { ...base, ...pose }, snapshot = JSON.stringify(image);
  const controller = createVisualToolController(); controller.begin("crop", image, undefined); controller.setCropAlignment("editor");
  const overlay = controller.overlay().find(o => o.kind === "cropFrame")!;
  if (overlay.kind !== "cropFrame") throw Error("No frame");
  const [tl, tr, br, bl] = overlay.polygon;
  expect(tl.y).toBe(tr.y); expect(br.y).toBe(bl.y); expect(tl.x).toBe(bl.x); expect(tr.x).toBe(br.x);
  for (const line of overlay.grid) expect(line.a.x === line.b.x || line.a.y === line.b.y).toBe(true);
  // Shrink the top-left handle, then apply: preview and stored boundary agree.
  controller.pointer(event("down", tl)); controller.pointer(event("up", { x: tl.x + (tr.x - tl.x) * 0.1, y: tl.y + (bl.y - tl.y) * 0.1 }));
  const draft = controller.previewCrop()!;
  const commit = controller.key("Enter").find(i => i.kind === "commitCrop")!;
  if (commit.kind !== "commitCrop") throw Error("No crop");
  expect(commit.patch).toEqual(draft.patch); expect(JSON.stringify(image)).toBe(snapshot);
  const cropped = applyCropPatch(image, commit.patch), footprint = worldFootprint(cropped);
  expect(footprint[0].y).toBeCloseTo(footprint[1].y, 8); expect(footprint[0].x).toBeCloseTo(footprint[3].x, 8);
  expect(validCropQuad(cropped.cropQuad!, cropped)).toBe(true);
  for (const p of cropped.cropQuad!) {
    const a = sourceToWorld(image, p), b = sourceToWorld(cropped, p);
    expect(b.x).toBeCloseTo(a.x, 8); expect(b.y).toBeCloseTo(a.y, 8);
  }
  const reopened = createVisualToolController(); reopened.begin("crop", cropped, undefined); reopened.setCropAlignment("editor");
  expect(reopened.key("Enter")).toEqual([]);
});
it("constrains widening and translation to original pixels, with no empty corners", () => {
  const image = { ...base, rotation: 35 }, frame = initialEditorFrame(image);
  const huge = { x: frame.x - 1000, y: frame.y - 1000, w: frame.w + 2000, h: frame.h + 2000 };
  const bounded = constrainEditorFrame(image, frame, huge);
  expect(editorFrameInside(image, bounded)).toBe(true); expect(bounded.w).toBeLessThan(huge.w);
  const moved = constrainEditorFrame(image, frame, { ...frame, x: frame.x + 10000 });
  expect(editorFrameInside(image, moved)).toBe(true);
  const patch = editorCropPatch(image, { x: frame.x + 20, y: frame.y + 20, w: frame.w - 40, h: frame.h - 40 })!;
  const cropped = applyCropPatch(image, patch), smaller = initialEditorFrame(cropped);
  const widened = constrainEditorFrame(cropped, smaller, frame);
  expect(widened.w).toBeGreaterThan(smaller.w + 30);
});
it("draws a replacement rectangle outside the frame, moves it, and cancels without edits", () => {
  const image = { ...base, rotation: 37.2 }, before = JSON.stringify(image);
  const c = createVisualToolController(); c.begin("crop", image, undefined); c.setCropAlignment("editor");
  const a = sourceToWorld(image, { x: 20, y: 100 });
  const b = { x: a.x + 60, y: a.y + 60 };
  c.pointer(event("down", a)); c.pointer(event("up", b));
  const boundary = () => {
    const overlay = c.overlay().find(o => o.kind === "cropFrame");
    if (overlay?.kind !== "cropFrame") throw Error("No frame");
    return overlay.polygon;
  };
  expect(boundary()).toEqual(rectCorners({ x: a.x, y: a.y, w: 60, h: 60 }));
  const center = { x: a.x + 30, y: a.y + 30 };
  c.pointer(event("down", center)); c.pointer(event("up", { x: center.x + 10, y: center.y + 10 }));
  expect(boundary()[0].x).toBeCloseTo(a.x + 10, 8); expect(boundary()[0].y).toBeCloseTo(a.y + 10, 8);
  expect(c.pointer(event("down", { x: -10000, y: -10000 }))).toMatchObject([{ kind: "toast" }]);
  c.cancel(); expect(c.previewCrop()).toBeNull(); expect(JSON.stringify(image)).toBe(before);
});
it("excludes cut-off pixels from hits and tile planning, and permits image-axis recovery", () => {
  const image = { ...base, rotation: 37 }, frame = initialEditorFrame(image);
  const cropped = applyCropPatch(image, editorCropPatch(image, frame)!);
  const center = { x: frame.x + frame.w / 2, y: frame.y + frame.h / 2 };
  const mapper = (i: VisualImage, x: number, y: number) => worldToSource(i, { x, y });
  expect(hitVisualImage([cropped], center.x, center.y, undefined, mapper)?.id).toBe(image.id);
  const outside = sourceToWorld(image, { x: cropped.crop!.x, y: cropped.crop!.y });
  expect(hitVisualImage([cropped], outside.x, outside.y, undefined, mapper)).toBeUndefined();
  expect(planImageTiles(cropped, { width: 400, height: 300, levels: 1, tileSize: 512 }, rectCorners({ x: frame.x - 100, y: frame.y - 100, w: 10, h: 10 }), 1, 1)).toEqual([]);
  const c = createVisualToolController(); c.begin("crop", cropped, undefined);
  expect(c.previewCrop()!.patch.cropQuad).toBeNull();
  c.cancel(); expect(c.previewCrop()).toBeNull(); expect(cropped.cropQuad).toHaveLength(4);
});
it("rejects malformed boundaries including wrong winding order, nonfinite and outside points", () => {
  const quad = rectCorners({ x: 20, y: 20, w: 200, h: 150 });
  expect(validCropQuad(quad, base)).toBe(true); expect(validCropQuad([...quad].reverse(), base)).toBe(true);
  for (const bad of [quad.slice(0, 3), [quad[0], quad[2], quad[1], quad[3]], [{ x: -1, y: 20 }, ...quad.slice(1)], [{ x: NaN, y: 20 }, ...quad.slice(1)], [quad[0], quad[0], quad[2], quad[3]]]) expect(validCropQuad(bad, base)).toBe(false);
});
