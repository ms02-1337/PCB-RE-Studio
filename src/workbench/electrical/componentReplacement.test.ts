import { expect, it } from "vitest";
import { fixtureComponent } from "./testFixtures";
import {
  prepareComponentReplacement,
  replacementNetConflict,
} from "./componentReplacement";
import { ensureSchematic } from "./domain";
import { resolveAnchorPoint } from "./schematicGeometry";
import type { VisualPcb } from "../visual/model";

function fixture(): VisualPcb {
  const first = fixtureComponent(),
    second = fixtureComponent("r2", "R2");
  second.x = 1000;
  const pcb: VisualPcb = {
    id: "p",
    name: "PCB",
    images: [],
    layers: ["front", "back"],
    pxPerMm: 10,
    components: [first, second],
    nets: [
      { id: "signal", name: "SIG", color: "#aaaaaa" },
      { id: "ground", name: "GND", color: "#bbbbbb" },
    ],
    traces: [
      {
        id: "t",
        layerId: "front",
        width: 1,
        points: [
          { x: -10, y: 0 },
          { x: -50, y: 0 },
        ],
        startPad: { componentId: "r1", terminal: "1" },
        netId: "signal",
      },
    ],
  };
  ensureSchematic(pcb);
  pcb.schematic!.wires = [
    {
      id: "w",
      points: [
        { x: 25, y: 30 },
        { x: 0, y: 30 },
      ],
      start: { componentId: "r1", terminal: "1", unit: 1 },
      netId: "signal",
    },
  ];
  return pcb;
}
it("changes only the selected snapshot, retains nets/pose and moves attached geometry", () => {
  const p = fixture(),
    original = structuredClone(p),
    d = structuredClone(p.components![0].definition);
  d.footprint.pads[0].x = -2;
  d.symbol!.units[0].pins[0].x = -8;
  d.value = "100k";
  const definitionBefore = structuredClone(d);
  const result = prepareComponentReplacement(p, "r1", d);
  expect(p).toEqual(original);
  expect(result.next.components![1]).toEqual(original.components![1]);
  expect(result.next.components![0].reference).toBe("R1");
  expect(result.next.components![0].value).toBe("100k");
  expect(result.next.components![0].terminals[0].netId).toBe("signal");
  expect(result.next.traces![0].points[0]).toEqual({ x: -20, y: 0 });
  expect(result.next.schematic!.wires[0].points[0]).toEqual(
    resolveAnchorPoint(result.next, {
      componentId: "r1",
      terminal: "1",
      unit: 1,
    }),
  );
  expect(d).toEqual(definitionBefore);
  expect(result.next.components![0].definition).not.toBe(d);
});
it("retargets removed symbol units and preserves the old symbol placement", () => {
  const p = fixture(),
    oldUnit = structuredClone(p.schematic!.units[0]),
    d = structuredClone(p.components![0].definition);
  d.symbol!.units[0].unit = 2;
  const next = prepareComponentReplacement(p, "r1", d).next;
  expect(
    next.schematic!.units.find((u) => u.componentId === "r1"),
  ).toMatchObject({ id: oldUnit.id, x: oldUnit.x, y: oldUnit.y, unit: 2 });
  expect(next.schematic!.wires[0].start?.unit).toBe(2);
});
it("resets an unavailable body style and preserves unrelated wire geometry", () => {
  const p = fixture(),
    d = structuredClone(p.components![0].definition);
  p.schematic!.units[0].bodyStyle = 2;
  d.symbol!.units.push({ unit: 0, bodyStyle: 2, graphics: [], pins: [] });
  p.schematic!.wires.push({
    id: "unrelated",
    points: [
      { x: 900, y: 0 },
      { x: 950, y: 50 },
    ],
  });
  const original = structuredClone(p.schematic!.wires[1]);
  const next = prepareComponentReplacement(p, "r1", d).next;
  expect(next.schematic!.units[0].bodyStyle).toBe(1);
  expect(next.schematic!.wires[1]).toEqual(original);
});
it("keeps moved mid-wire pin connections as visible anchored branches", () => {
  const p = fixture(),
    d = structuredClone(p.components![0].definition);
  p.schematic!.wires = [
    {
      id: "mid",
      points: [
        { x: 20, y: 30 },
        { x: 40, y: 30 },
      ],
      connections: [{ componentId: "r1", terminal: "1", unit: 1 }],
      netId: "signal",
    },
  ];
  d.symbol!.units[0].pins[0].y = 10;
  const next = prepareComponentReplacement(p, "r1", d).next;
  expect(next.schematic!.wires).toHaveLength(2);
  expect(next.schematic!.wires[0].connections).not.toContainEqual({ componentId: "r1", terminal: "1", unit: 1 });
  expect(next.schematic!.wires[1]).toMatchObject({
    end: { componentId: "r1", terminal: "1", unit: 1 },
    netId: "signal",
  });
  expect(next.schematic!.wires[1].points.at(-1)).toEqual(
    resolveAnchorPoint(next, next.schematic!.wires[1].end),
  );
});
it("reports removed connected pins and prunes every invalid anchor", () => {
  const p = fixture(),
    d = structuredClone(p.components![0].definition);
  p.schematic!.wires[0].end = { componentId: "r1", terminal: "2", unit: 1 };
  p.schematic!.labels = [
    {
      id: "l",
      x: 0,
      y: 0,
      netId: "ground",
      anchor: { componentId: "r1", terminal: "2", unit: 1 },
    },
  ];
  d.footprint.pads = d.footprint.pads.slice(0, 1);
  delete d.pinMap["2"];
  const plan = prepareComponentReplacement(p, "r1", d);
  expect(plan.detached).toContain("R1.2");
  expect(plan.next.schematic!.wires).toEqual([]);
  expect(plan.next.schematic!.labels).toEqual([]);
});
it("allows clearing NC and detects new physical net conflicts without mutating the source", () => {
  const p = fixture();
  p.components![0].terminals[0].nc = true;
  p.components![0].definition.ncPins = ["1"];
  const d = structuredClone(p.components![0].definition);
  d.ncPins = [];
  expect(
    prepareComponentReplacement(p, "r1", d).next.components![0].terminals[0].nc,
  ).toBe(false);
  p.components![1].x = 40;
  d.footprint.pads[1].x = 3;
  const plan = prepareComponentReplacement(p, "r1", d);
  expect(replacementNetConflict(plan.next, "r1").sort()).toEqual([
    "ground",
    "signal",
  ]);
  expect(p.components![0].definition.footprint.pads[1].x).toBe(1);
});
it("refuses locked components and invalid mapping targets", () => {
  const p = fixture(),
    d = structuredClone(p.components![0].definition);
  p.components![0].locked = true;
  expect(() => prepareComponentReplacement(p, "r1", d)).toThrow(/locked/);
  p.components![0].locked = false;
  d.pinMap["1"] = "missing";
  expect(() => prepareComponentReplacement(p, "r1", d)).toThrow(
    /pin assignments/,
  );
});
