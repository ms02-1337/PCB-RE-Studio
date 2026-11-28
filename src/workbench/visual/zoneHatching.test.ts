import { describe, expect, it, vi } from "vitest";
import { drawZoneHatching } from "./copperHandles";
import type { Point } from "../placement/projectDoc";

describe("drawZoneHatching", () => {
  function createMockCtx() {
    const strokes: Array<{
      strokeStyle: string;
      lineWidth: number;
      globalAlpha: number;
      dash: number[];
      path: Point[];
    }> = [];
    let currentPath: Point[] = [];
    const clipCalls: Point[][] = [];
    let clippedPath: Point[] = [];

    const state = {
      strokeStyle: "#000000",
      lineWidth: 1,
      globalAlpha: 1,
      dash: [] as number[],
    };
    const savedStates: typeof state[] = [];

    const ctx = {
      save: vi.fn(() => savedStates.push({ ...state })),
      restore: vi.fn(() => {
        const prev = savedStates.pop();
        if (prev) Object.assign(state, prev);
      }),
      beginPath: vi.fn(() => {
        currentPath = [];
      }),
      closePath: vi.fn(),
      moveTo: vi.fn((x: number, y: number) => {
        currentPath.push({ x, y });
      }),
      lineTo: vi.fn((x: number, y: number) => {
        currentPath.push({ x, y });
      }),
      clip: vi.fn(() => {
        clippedPath = [...currentPath];
        clipCalls.push(clippedPath);
      }),
      stroke: vi.fn(() => {
        strokes.push({
          strokeStyle: state.strokeStyle,
          lineWidth: state.lineWidth,
          globalAlpha: state.globalAlpha,
          dash: [...state.dash],
          path: [...currentPath],
        });
      }),
      setLineDash: vi.fn((d: number[]) => {
        state.dash = [...d];
      }),
      get strokeStyle() {
        return state.strokeStyle;
      },
      set strokeStyle(v: string) {
        state.strokeStyle = v;
      },
      get lineWidth() {
        return state.lineWidth;
      },
      set lineWidth(v: number) {
        state.lineWidth = v;
      },
      get globalAlpha() {
        return state.globalAlpha;
      },
      set globalAlpha(v: number) {
        state.globalAlpha = v;
      },
      get lineCap() {
        return "butt";
      },
      set lineCap(_: string) {},
    } as unknown as CanvasRenderingContext2D;

    return { ctx, strokes, clipCalls, getCurrentPath: () => [...currentPath] };
  }

  it("draws black diagonal lines for an unassigned zone", () => {
    const { ctx, strokes, clipCalls } = createMockCtx();
    const polygon: Point[] = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
      { x: 0, y: 100 },
    ];
    drawZoneHatching(ctx, polygon, "#000000", 1);

    expect(clipCalls).toHaveLength(1);
    expect(clipCalls[0]).toEqual(polygon);
    expect(strokes).toHaveLength(1);
    expect(strokes[0].strokeStyle).toBe("#000000");
    expect(strokes[0].lineWidth).toBe(1.5);
    expect(strokes[0].globalAlpha).toBe(0.6);
    expect(strokes[0].dash).toEqual([]);
    // Multiple 45° diagonal segments generated inside the box
    expect(strokes[0].path.length).toBeGreaterThan(6);
  });

  it("draws coloured diagonal lines for a net-assigned zone", () => {
    const { ctx, strokes, clipCalls } = createMockCtx();
    const polygon: Point[] = [
      { x: 10, y: 10 },
      { x: 80, y: 10 },
      { x: 80, y: 80 },
      { x: 10, y: 80 },
    ];
    drawZoneHatching(ctx, polygon, "#00aaff", 2);

    expect(clipCalls).toHaveLength(1);
    expect(strokes).toHaveLength(1);
    expect(strokes[0].strokeStyle).toBe("#00aaff");
    expect(strokes[0].lineWidth).toBe(1.5 / 2);
    expect(strokes[0].globalAlpha).toBe(0.6);
  });

  it("clips to the exact polygon boundary on concave/complex shapes", () => {
    const { ctx, clipCalls } = createMockCtx();
    const lShape: Point[] = [
      { x: 0, y: 0 },
      { x: 50, y: 0 },
      { x: 50, y: 20 },
      { x: 20, y: 20 },
      { x: 20, y: 50 },
      { x: 0, y: 50 },
    ];
    drawZoneHatching(ctx, lShape, "#a0a0a0", 1);
    expect(clipCalls[0]).toEqual(lShape);
  });

  it("safely ignores degenerate or empty polygons", () => {
    const { ctx, strokes, clipCalls } = createMockCtx();
    // Fewer than 3 points
    drawZoneHatching(ctx, [{ x: 0, y: 0 }, { x: 10, y: 10 }], "#a0a0a0", 1);
    expect(clipCalls).toHaveLength(0);
    expect(strokes).toHaveLength(0);

    // Zero-width/height polygon
    drawZoneHatching(
      ctx,
      [
        { x: 5, y: 10 },
        { x: 5, y: 20 },
        { x: 5, y: 30 },
      ],
      "#a0a0a0",
      1,
    );
    expect(clipCalls).toHaveLength(0);
    expect(strokes).toHaveLength(0);

    // Invalid scale
    drawZoneHatching(
      ctx,
      [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 10, y: 10 },
      ],
      "#a0a0a0",
      0,
    );
    expect(clipCalls).toHaveLength(0);
    expect(strokes).toHaveLength(0);
  });

  it("bounds hatching density under extreme zoom out", () => {
    const { ctx, strokes } = createMockCtx();
    const polygon: Point[] = [
      { x: 0, y: 0 },
      { x: 10000, y: 0 },
      { x: 10000, y: 10000 },
      { x: 0, y: 10000 },
    ];
    // Extreme zoom out scale = 0.0001
    drawZoneHatching(ctx, polygon, "#a0a0a0", 0.0001);
    expect(strokes).toHaveLength(1);
    // Number of line vertices is bounded, not millions
    expect(strokes[0].path.length).toBeLessThanOrEqual(650);
  });

  it("clears the path upon return so subsequent strokes do not redraw diagonal lines", () => {
    const { ctx, getCurrentPath } = createMockCtx();
    const polygon: Point[] = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
      { x: 0, y: 100 },
    ];
    drawZoneHatching(ctx, polygon, "#a0a0a0", 1);
    expect(getCurrentPath()).toEqual([]);
  });
});
