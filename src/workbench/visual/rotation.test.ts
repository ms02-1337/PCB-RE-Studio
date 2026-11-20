// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Point } from "../placement/projectDoc";
import type { VisualImage } from "./model";
import { applyRotationPatch, lineRotation, rotationPose } from "./rotation";
import { imageAnchor, sourceToWorld, visualCropRect } from "./transform";
import { createVisualToolController, type OverlayView, type VisualToolController, type VisualToolOverlay } from "./toolController";
import { worldToScreen } from "./overlays";

const image = (extra: Partial<VisualImage> = {}): VisualImage => ({
  id: "photo", name: "Front", assetHash: "a".repeat(64), width: 400, height: 300,
  x: 100, y: 80, flipH: false, flipV: false, visible: true, opacity: 1, locked: false, ...extra,
});
const view: OverlayView = { width: 900, height: 700, scale: 1, offsetX: 0, offsetY: 0, flipX: false, flipY: false };
const gizmo = (c: VisualToolController) => c.overlay().find(o => o.kind === "rotateGizmo") as Extract<VisualToolOverlay, { kind: "rotateGizmo" }>;
const click = (c: VisualToolController, p: Point, v = view) => {
  const event = { world: p, screen: worldToScreen(v, p), shift: false };
  const intents = c.pointer({ ...event, phase: "down" });
  expect(c.pointer({ ...event, phase: "up" })).toEqual([]);
  return intents;
};

describe("explicit line-axis rotation", () => {
  it("chooses the smallest undirected correction regardless of endpoint order", () => {
    for (let angle = -180; angle <= 180; angle += 5) {
      const a = { x: 14, y: 21 }, b = { x: 14 + 100 * Math.cos(angle * Math.PI / 180), y: 21 + 100 * Math.sin(angle * Math.PI / 180) };
      for (const axis of ["horizontal", "vertical"] as const) {
        const delta = lineRotation(a, b, axis)!;
        expect(delta).toBeGreaterThanOrEqual(-90);
        expect(delta).toBeLessThanOrEqual(90);
        // At a 90-degree tie either sign describes the same undirected axis.
        expect(Math.abs(Math.abs(delta) - 90) < 1e-8 || Math.abs(delta - lineRotation(b, a, axis)!) < 1e-8).toBe(true);
        const aligned = (angle + delta) * Math.PI / 180;
        expect(Math.abs(axis === "horizontal" ? Math.sin(aligned) : Math.cos(aligned))).toBeLessThan(1e-10);
      }
    }
    expect(lineRotation({ x: 0, y: 0 }, { x: 0, y: 0 }, "horizontal")).toBeNull();
    expect(lineRotation({ x: NaN, y: 0 }, { x: 1, y: 1 }, "vertical")).toBeNull();
  });

  for (const extra of [
    {}, { flipH: true }, { flipV: true, rotation: 76 },
    { flipH: true, flipV: true, scaleX: 2, scaleY: 0.4, rotation: 331 },
    { crop: { x: 40, y: 30, w: 260, h: 180 }, rotation: 37, warp: { a: 1.1, b: 0.2, c: -0.15, d: 0.9 } },
    { crop: { x: 40, y: 30, w: 260, h: 180 }, flipH: true, perspective: { a: 1, b: 0.05, c: 2, d: 0.02, e: 1, f: 3, g: 0.0001, h: 0.0002 } },
  ] satisfies Partial<VisualImage>[]) {
    for (const axis of ["horizontal", "vertical"] as const) {
      it(`levels transformed photo ${JSON.stringify(extra)} to ${axis} without resampling`, () => {
        const photo = image(extra), original = structuredClone(photo), crop = visualCropRect(photo);
        const a = { x: crop.x + crop.w * 0.1, y: crop.y + crop.h * 0.1 };
        const b = { x: crop.x + crop.w * 0.8, y: crop.y + crop.h * 0.7 };
        const worldA = sourceToWorld(photo, a), worldB = sourceToWorld(photo, b);
        const flipped = { ...view, scale: 1.7, offsetX: 19, offsetY: -12, flipX: true, flipY: true };
        const c = createVisualToolController(); c.update(flipped); c.begin("rotate", photo, undefined);
        expect(click(c, worldA, flipped)).toEqual([]);
        c.hover(worldB);
        expect(gizmo(c).line?.b).toEqual(worldB);
        expect(click(c, worldB, flipped)[0]).toMatchObject({ kind: "promptStraighten" });
        expect(c.previewRotation()).toBeNull();
        const result = c.modalResult(axis);
        const commit = result.find(i => i.kind === "commitRotation");
        if (!commit || commit.kind !== "commitRotation") throw new Error("Expected a rotation commit");
        expect(commit.expectedPose).toBe(rotationPose(photo));
        const next = applyRotationPatch(photo, commit.patch);
        const afterA = sourceToWorld(next, a), afterB = sourceToWorld(next, b);
        expect(Math.abs(axis === "horizontal" ? afterA.y - afterB.y : afterA.x - afterB.x)).toBeLessThan(1e-7);
        expect(Math.hypot(afterA.x - afterB.x, afterA.y - afterB.y)).toBeCloseTo(Math.hypot(worldA.x - worldB.x, worldA.y - worldB.y), 8);
        expect(imageAnchor(next)).toEqual(imageAnchor(photo));
        expect(next.crop).toEqual(photo.crop); expect(next.perspective).toEqual(photo.perspective);
        expect(photo).toEqual(original);
      });
    }
  }

  it("rejects off-photo points, retains the first point after a short second click, and cancels cleanly", () => {
    const c = createVisualToolController(); c.update(view); c.begin("rotate", image(), undefined);
    expect(click(c, { x: 0, y: 0 })[0]?.kind).toBe("toast");
    expect(c.progress()).toBeNull();
    click(c, { x: 120, y: 100 });
    expect(click(c, { x: 121, y: 101 })[0]?.kind).toBe("toast");
    expect(c.progress()).toEqual({ placed: 1, total: 2 });
    c.key("Backspace"); expect(c.progress()).toBeNull();
    click(c, { x: 120, y: 100 }); click(c, { x: 180, y: 140 });
    expect(c.modalResult(null)).toEqual([]); expect(gizmo(c).line).toBeUndefined();
    click(c, { x: 120, y: 100 }); click(c, { x: 180, y: 140 }); c.cancel();
    expect(c.modalResult("horizontal")).toEqual([]);
  });

  it("does not commit an already horizontal line", () => {
    const c = createVisualToolController(); c.update(view); c.begin("rotate", image(), undefined);
    click(c, { x: 120, y: 100 }); click(c, { x: 180, y: 100 });
    expect(c.modalResult("horizontal")).toEqual([{ kind: "toast", message: "Already horizontal" }]);
  });

  it("keeps the first point in world space while panning, zooming and flipping the view", () => {
    const c = createVisualToolController(); c.update(view); c.begin("rotate", image(), undefined);
    const a = { x: 120, y: 100 }, b = { x: 180, y: 140 };
    click(c, a);
    const changedView = { ...view, scale: 3, offsetX: -90, offsetY: 40, flipX: true };
    c.update(changedView); c.hover(b);
    expect(gizmo(c).line?.a).toEqual(a);
    expect(click(c, b, changedView)[0]).toMatchObject({ kind: "promptStraighten", horizontal: expect.closeTo(-33.6900675, 6) });
  });
});

it("previews knob rotation without mutation, honors release position, accumulates repeated turns, and cancels drafts", () => {
  const photo = image({ rotation: 17 }), original = structuredClone(photo);
  const c = createVisualToolController(); c.update(view); c.begin("rotate", photo, undefined);
  const turn = (delta: number, phase: "move" | "up") => {
    const g = gizmo(c), a = Math.atan2(g.knob.y - g.center.y, g.knob.x - g.center.x) + delta * Math.PI / 180;
    const p = { x: g.center.x + Math.cos(a) * g.radius, y: g.center.y + Math.sin(a) * g.radius };
    return c.pointer({ phase, world: p, screen: p, shift: false });
  };
  const first = gizmo(c).knob;
  c.pointer({ phase: "down", world: first, screen: first, shift: false });
  expect(turn(20, "move")).toEqual([]);
  expect(c.previewRotation()?.patch.rotation).toBeCloseTo(37, 8);
  // The overlay already previews +20, so +10 more at release totals +30.
  expect(turn(10, "up")[0]).toMatchObject({ kind: "commitRotation", patch: { rotation: expect.closeTo(47, 8) } });
  expect(c.previewRotation()).toBeNull(); expect(photo).toEqual(original);
  const second = gizmo(c).knob;
  c.pointer({ phase: "down", world: second, screen: second, shift: false });
  expect(turn(15, "up")[0]).toMatchObject({ kind: "commitRotation", patch: { rotation: expect.closeTo(62, 8) } });
  const third = gizmo(c).knob;
  c.pointer({ phase: "down", world: third, screen: third, shift: false });
  turn(20, "move"); c.cancel(); expect(c.previewRotation()).toBeNull(); expect(photo).toEqual(original);
});

it("does not snap or commit an off-grid image on a motionless Shift-click", () => {
  const c = createVisualToolController(); c.update(view); c.begin("rotate", image({ rotation: 17 }), undefined);
  const p = gizmo(c).knob;
  c.pointer({ phase: "down", world: p, screen: p, shift: true });
  expect(c.pointer({ phase: "up", world: p, screen: p, shift: true })).toEqual([]);
});
