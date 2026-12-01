import { afterEach, expect, it, vi } from "vitest";
import { fixtureComponent } from "./testFixtures";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("uses scaled font ink metrics for library text instead of character-count boxes", async () => {
  vi.resetModules();
  const measureText = vi.fn(function (this: { font: string }, text: string) {
    const size = parseFloat(this.font);
    return {
      actualBoundingBoxLeft: size * 0.1,
      actualBoundingBoxRight: text.length * size * 0.6,
      actualBoundingBoxAscent: size * 0.75,
      actualBoundingBoxDescent: size * 0.25,
    };
  });
  const context = { font: "", measureText };
  const getContext = vi.fn(() => context);
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      getContext = getContext;
    },
  );
  const { symbolBounds } = await import("./schematicLayout");
  const c = fixtureComponent();
  c.terminals = [];
  c.definition.symbol!.units[0].pins = [];
  c.definition.symbol!.units[0].graphics = [
    {
      kind: "text",
      points: [{ x: 10, y: 20 }],
      text: "AB",
      fontSize: { width: 4, height: 2 },
      width: 0,
      fill: false,
    },
  ];
  const b = symbolBounds(c, 1);
  expect(b.minX).toBeCloseTo(8.6);
  expect(b.maxX).toBeCloseTo(15.8);
  expect(b.minY).toBeCloseTo(-22.5);
  expect(b.maxY).toBeCloseTo(-18.5);
  symbolBounds(c, 1);
  expect(getContext).toHaveBeenCalledTimes(1);
  expect(measureText).toHaveBeenCalledTimes(2);
  expect(context.font).toContain("200px");
});
