import { afterEach, expect, it } from "vitest";
import { cleanup, render } from "@solidjs/testing-library";
import type { KFillMode, KGraphic } from "../../bridge/kicad";
import { Graphic } from "./SchematicPanel";
import { drawGraphics } from "./domain";
import { symbolFillMode, symbolGraphicsForRender } from "./symbolAppearance";
import { buildSchematicFiles } from "./schematicExport";
import { fixtureComponent } from "./testFixtures";
import type { ProjectDoc } from "../placement/projectDoc";
import type { VisualPcb } from "../visual/model";

afterEach(cleanup);
const graphic = (fillMode?: KFillMode): KGraphic => ({
  kind: "rect",
  points: [
    { x: -2, y: 1 },
    { x: 2, y: -1 },
  ],
  width: 0.15,
  fill: fillMode !== "none",
  ...(fillMode ? { fillMode } : {}),
});

it.each([
  ["none", "none"],
  ["background", "var(--surface)"],
  ["outline", "currentColor"],
  [undefined, "var(--surface)"],
] as const)(
  "renders %s SVG fill without changing the outline",
  (mode, fill) => {
    const { container } = render(() => (
      <svg>
        <Graphic graphic={graphic(mode)} />
      </svg>
    ));
    const g = container.querySelector("g")!;
    expect(g.getAttribute("fill")).toBe(fill);
    expect(g.getAttribute("stroke")).toBe("currentColor");
  },
);

it("keeps old unfilled graphics transparent and explicit modes authoritative", () => {
  expect(symbolFillMode({ ...graphic(), fill: false })).toBe("none");
  expect(symbolFillMode({ ...graphic("none"), fill: true })).toBe("none");
});

it("draws background bodies before internal strokes without mutating their definition", () => {
  const line: KGraphic = {
      kind: "line",
      points: [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
      ],
      fill: false,
      width: 0.2,
    },
    body = graphic("background"),
    solid = graphic("outline");
  const source = [line, solid, body];
  expect(symbolGraphicsForRender(source)).toEqual([body, line, solid]);
  expect(source).toEqual([line, solid, body]);
});

it("uses pane background for canvas symbols and preserves text/outline colors and footprint fills", () => {
  const events: string[] = [];
  const ctx = {
    fillStyle: "#eeeeee",
    strokeStyle: "#eeeeee",
    lineWidth: 0,
    beginPath() {},
    rect() {},
    moveTo() {},
    lineTo() {},
    fill() {
      events.push(`fill ${this.fillStyle}`);
    },
    stroke() {
      events.push(`stroke ${this.strokeStyle}`);
    },
  };
  const context = ctx as unknown as CanvasRenderingContext2D;
  drawGraphics(
    context,
    [graphic("outline"), graphic("none"), graphic("background")],
    true,
    undefined,
    "#202020",
  );
  expect(events).toEqual([
    "fill #202020",
    "stroke #eeeeee",
    "fill #eeeeee",
    "stroke #eeeeee",
    "stroke #eeeeee",
  ]);
  expect(ctx.fillStyle).toBe("#eeeeee");
  events.length = 0;
  drawGraphics(context, [graphic()], true, undefined, "#202020");
  expect(events[0]).toBe("fill #202020");
  events.length = 0;
  drawGraphics(context, [graphic()]);
  expect(events[0]).toBe("fill #eeeeee");
});

it("exports each symbol fill mode faithfully and keeps legacy/generic background fills", () => {
  const c = fixtureComponent();
  c.terminals.forEach((t) => {
    delete t.netId;
  });
  c.definition.symbol!.units[0].graphics = [
    graphic("none"),
    graphic("background"),
    graphic("outline"),
    graphic(),
  ];
  const project: ProjectDoc = {
    schemaVersion: 1,
    name: "Fill",
    createdAt: "t",
    updatedAt: "t",
    types: [],
    boards: [],
    components: [],
    assets: {},
  };
  const pcb: VisualPcb = {
    id: "p",
    name: "PCB",
    images: [],
    layers: ["front", "back"],
    components: [c],
    nets: [],
    schematic: {
      units: [
        {
          id: "u",
          componentId: c.id,
          unit: 1,
          x: 30,
          y: 30,
          rotation: 90,
          flip: true,
        },
      ],
      wires: [],
      labels: [],
    },
  };
  const library = () =>
    buildSchematicFiles(project, pcb).find((f) =>
      f.name.endsWith(".kicad_sym"),
    )!.text;
  expect(
    library().match(/\(fill \(type (none|background|outline)\)\)/g),
  ).toEqual([
    "(fill (type none))",
    "(fill (type background))",
    "(fill (type outline))",
    "(fill (type background))",
  ]);
  delete c.definition.symbol;
  expect(library()).toContain("(fill (type background))");
});
