import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import type { KGraphic } from "../../bridge/kicad";
import { createPlacementStore } from "../placement/store";
import type { ProjectDoc } from "../placement/projectDoc";
import type { ElectricalComponent, SchematicUnit } from "./model";
import { SchematicPanel } from "./SchematicPanel";
import { fixtureComponent } from "./testFixtures";
import {
  boundsCorners,
  genericSymbolRect,
  rotatedSymbolBounds,
  schematicUnitBounds,
  symbolBodyBounds,
  symbolBounds,
  symbolLabelLayout,
  unitReference,
} from "./schematicLayout";

afterEach(cleanup);
const unit = (overrides: Partial<SchematicUnit> = {}): SchematicUnit => ({
  id: "u",
  componentId: "r1",
  unit: 1,
  x: 30,
  y: 30,
  rotation: 0,
  ...overrides,
});
const rect = (x1: number, y1: number, x2: number, y2: number): KGraphic => ({
  kind: "rect",
  points: [
    { x: x1, y: y1 },
    { x: x2, y: y2 },
  ],
  width: 0.2,
  fill: false,
});
function graphicComponent(graphic: KGraphic) {
  const c = fixtureComponent();
  c.terminals = [];
  c.definition.symbol!.units[0].pins = [];
  c.definition.symbol!.units[0].graphics = [graphic];
  return c;
}

it("fits a small symbol's body, pins, and pin annotations instead of a fixed square", () => {
  const b = symbolBounds(fixtureComponent(), 1);
  expect(b.minX).toBeLessThan(-5.6);
  expect(b.maxX).toBeGreaterThan(5.6);
  expect(b.maxX - b.minX).toBeLessThan(20);
  expect(b.maxY - b.minY).toBeLessThan(10);
});

it("follows a large, off-origin body with a consistent stroke and padding allowance", () => {
  expect(symbolBounds(graphicComponent(rect(10, 70, 65, -40)), 1)).toEqual({
    minX: 8.9,
    minY: -71.1,
    maxX: 66.1,
    maxY: 41.1,
  });
});

it("includes only the selected unit and body style, plus their common graphics", () => {
  const c = graphicComponent(rect(-2, 1, 2, -1));
  c.definition.symbol!.units.push(
    { unit: 0, bodyStyle: 0, pins: [], graphics: [rect(-7, 2, -5, -2)] },
    { unit: 1, bodyStyle: 2, pins: [], graphics: [rect(-30, 30, 30, -30)] },
    { unit: 2, bodyStyle: 1, pins: [], graphics: [rect(-100, 100, 100, -100)] },
  );
  expect(symbolBounds(c, 1).minX).toBeCloseTo(-8.1);
  expect(symbolBounds(c, 1).maxX).toBeCloseTo(3.1);
  expect(symbolBounds(c, 1, 2).maxX).toBeCloseTo(31.1);
  expect(symbolBounds(c, 2).maxX).toBeCloseTo(101.1);
});

it.each([
  {
    kind: "circle",
    points: [
      { x: 4, y: 5 },
      { x: 4, y: 15 },
    ],
  },
  {
    kind: "arc",
    points: [
      { x: 14, y: 5 },
      { x: 4, y: 15 },
      { x: -6, y: 5 },
    ],
  },
  {
    kind: "bezier",
    points: [
      { x: -6, y: 5 },
      { x: -6, y: 20 },
      { x: 14, y: 20 },
      { x: 14, y: 5 },
    ],
  },
] satisfies Partial<KGraphic>[])(
  "encloses $kind extrema rather than just its stored endpoints",
  (graphic) => {
    const b = symbolBounds(
      graphicComponent({ ...graphic, width: 0.2, fill: false }),
      1,
    );
    expect(b.minX).toBeCloseTo(-7.1);
    expect(b.maxX).toBeCloseTo(15.1);
    expect(b.minY).toBeLessThan(-15);
  },
);

it("includes rotated text-only symbols and long/hidden pin annotations", () => {
  const c = graphicComponent({
    kind: "text",
    points: [{ x: 20, y: 10 }],
    width: 0,
    fill: false,
    text: "TEXT",
    fontSize: { width: 2, height: 2 },
    rotation: 90,
  });
  expect(symbolBounds(c, 1).minY).toBeLessThan(-17);
  const pin = fixtureComponent();
  pin.definition.symbol!.units[0].pins[1].name = "LONG_PIN_NAME";
  pin.definition.symbol!.units[0].pins[1].hidden = true;
  expect(symbolBounds(pin, 1).maxX).toBeGreaterThan(
    symbolBounds(fixtureComponent(), 1).maxX,
  );
});

it("bounds every generic fallback pin, including tall components and empty symbols", () => {
  const c = fixtureComponent();
  delete c.definition.symbol;
  c.terminals = Array.from({ length: 40 }, (_, i) => ({
    number: String(i + 1),
  }));
  const b = symbolBounds(c, 1),
    r = genericSymbolRect(c);
  expect(b.minX).toBeLessThan(-10.6);
  expect(b.minY).toBeLessThan(r.y);
  expect(b.maxY).toBeGreaterThan(r.y + r.height);
  expect(
    symbolBounds(
      graphicComponent({ kind: "line", points: [], width: 0, fill: false }),
      1,
    ),
  ).toEqual({ minX: -2, minY: -2, maxX: 2, maxY: 2 });
});

it.each([0, 90, 180, 270, 37])(
  "keeps labels just above the rotated and mirrored visible symbol at %s degrees",
  (rotation) => {
    const c = graphicComponent(rect(10, 20, 50, -30));
    for (const flip of [false, true]) {
      const u = unit({ rotation, flip }),
        b = symbolBounds(c, 1),
        rotated = rotatedSymbolBounds(b, u),
        labels = symbolLabelLayout(b, u, true);
      expect(labels.x).toBeCloseTo((rotated.minX + rotated.maxX) / 2);
      expect(rotated.minY - labels.valueY).toBeCloseTo(1.2);
      expect(labels.valueY - labels.referenceY).toBeCloseTo(2.8);
      expect(symbolLabelLayout(b, u, false).referenceY).toBe(labels.valueY);
    }
  },
);

it("only adds a unit suffix for distinct units, not alternate bodies", () => {
  const c = fixtureComponent();
  c.definition.symbol!.units.push({
    unit: 1,
    bodyStyle: 2,
    pins: [],
    graphics: [],
  });
  expect(unitReference(c, 1)).toBe("R1");
  c.definition.symbol!.units.push({
    unit: 2,
    bodyStyle: 1,
    pins: [],
    graphics: [],
  });
  expect(unitReference(c, 2)).toBe("R1 / 2");
});

it("keeps reference/value centered on the body when pin names extend to one side", () => {
  const c = fixtureComponent();
  c.definition.symbol!.units[0].pins[1].name = "A_VERY_LONG_PIN_NAME";
  for (const rotation of [0, 90, 180, 270]) {
    const u = unit({ rotation, flip: true }),
      body = symbolBodyBounds(c, 1),
      b = rotatedSymbolBounds(body, u);
    expect(symbolLabelLayout(symbolBounds(c, 1), u, true, body).x).toBeCloseTo(
      (b.minX + b.maxX) / 2,
    );
  }
});

async function open(component: ElectricalComponent, u = unit()) {
  const doc: ProjectDoc = {
    schemaVersion: 1,
    name: "Layout",
    createdAt: "t",
    updatedAt: "t",
    types: [],
    boards: [],
    components: [],
    assets: {},
    visualEditor: {
      activePcbId: "p",
      pcbs: [
        {
          id: "p",
          name: "PCB",
          images: [],
          layers: ["front", "back"],
          components: [component],
          nets: [],
          schematic: { units: [u], wires: [], labels: [] },
        },
      ],
    },
  };
  const store = createPlacementStore({
    openProject: async () => ({ doc, assets: {}, path: "layout.pcbrew" }),
  });
  store.configureAutosave({ enabled: false });
  await store.openProject("layout.pcbrew");
  render(() => <SchematicPanel store={store} active />);
  return store;
}

it("renders a fitted selection, keeps labels upright, and updates layout after rotate/mirror without moving pins", async () => {
  const c = fixtureComponent(),
    store = await open(c);
  try {
    fireEvent.keyDown(screen.getByRole("button", { name: "R1 unit 1" }), {
      key: " ",
    });
    const b = symbolBounds(c, 1),
      frame = document.querySelector(".symbol-selection")!;
    expect(Number(frame.getAttribute("width"))).toBeCloseTo(b.maxX - b.minX);
    expect(Number(frame.getAttribute("height"))).toBeCloseTo(b.maxY - b.minY);
    expect(frame.getAttribute("pointer-events")).toBe("none");
    fireEvent.click(screen.getByRole("button", { name: "Rotate" }));
    fireEvent.click(screen.getByRole("button", { name: "Mirror" }));
    const symbol = screen.getByRole("button", { name: "R1 unit 1" }),
      reference = symbol.querySelector(".symbol-reference")!;
    const placed = store.visual.activePcb()!.schematic!.units[0];
    expect(symbol.getAttribute("transform")).toBe(
      `translate(${placed.x} ${placed.y})`,
    );
    expect(reference.parentElement).toBe(symbol);
    expect(
      symbol
        .querySelector(".symbol-selection")!
        .parentElement!.getAttribute("transform"),
    ).toBe("rotate(90) scale(-1 1)");
    expect(Number(reference.getAttribute("y"))).toBeCloseTo(
      symbolLabelLayout(symbolBounds(c, 1), placed, true).referenceY,
    );
    expect(placed.x).toBe(30);
    expect(placed.y).toBe(30);
    expect(
      store.visual.activePcb()!.components![0].definition.symbol!.units[0].pins,
    ).toEqual(c.definition.symbol!.units[0].pins);
  } finally {
    store.dispose();
  }
});

it("fits and locates large off-origin symbols and long values without clipping", async () => {
  const c = graphicComponent(rect(20, 150, 140, -130));
  c.value = "A_LONG_COMPONENT_VALUE_".repeat(10);
  const u = unit({ rotation: 90, flip: true }),
    before = structuredClone(c),
    store = await open(c, u);
  try {
    const svg = screen.getByLabelText("Schematic canvas");
    const expectVisible = () => {
      const [x, y, w, h] = svg.getAttribute("viewBox")!.split(" ").map(Number);
      for (const p of boundsCorners(schematicUnitBounds(c, u))) {
        expect(p.x).toBeGreaterThanOrEqual(x);
        expect(p.x).toBeLessThanOrEqual(x + w);
        expect(p.y).toBeGreaterThanOrEqual(y);
        expect(p.y).toBeLessThanOrEqual(y + h);
      }
    };
    fireEvent.click(screen.getByRole("button", { name: "Fit" }));
    expectVisible();
    for (const intent of ["select", "locate"] as const) {
      store.setCrossProbe({
        session: store.projectSession(),
        pcbId: "p",
        source: "visual",
        componentIds: [c.id],
        intent,
      });
      expectVisible();
    }
    expect(store.visual.activePcb()!.components![0]).toEqual(before);
    expect(store.visual.activePcb()!.schematic!.units).toEqual([u]);
  } finally {
    store.dispose();
  }
});
