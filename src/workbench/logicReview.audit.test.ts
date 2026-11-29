import { prepareComponentReplacement } from "./electrical/componentReplacement";
// Regression coverage for the logic review repairs.
import { expect, it, vi } from "vitest";
import { fixtureComponent } from "./electrical/testFixtures";
import { padPoint, drawGraphics, footprintBounds } from "./electrical/domain";
import { buildSchematicFiles } from "./electrical/schematicExport";
import { reconcileSchematicGeometry } from "./electrical/schematicGeometry";
import { electricalMembers } from "./electrical/actions";
import { connected, layerResizePlan } from "./visual/copper";
import { createVisualActions } from "./visual/actions";
import type { VisualPcb } from "./visual/model";
import type { ProjectDoc } from "./placement/projectDoc";

const pcb = (): VisualPcb => ({
  id: "audit", name: "Audit", layers: ["front", "back"], images: [], pxPerMm: 1,
  nets: ["signal", "ground"].map(id => ({ id, name: id.toUpperCase(), color: "#ffffff" })),
  components: [fixtureComponent()],
  traces: [{ id: "trace", layerId: "front", width: 0.1, netId: "signal",
    points: [{ x: -1, y: 0 }, { x: -10, y: 0 }], startPad: { componentId: "r1", terminal: "1" } }],
});
const project = (p: VisualPcb): ProjectDoc => ({
  schemaVersion: 1, name: "Audit", createdAt: "t", updatedAt: "t", types: [], boards: [], components: [], assets: {},
  visualEditor: { pcbs: [p], activePcbId: p.id },
});

it("replacement moves anchored traces to the new pad location", () => {
  const p = pcb();
  const d = structuredClone(p.components![0].definition);
  d.footprint.pads[0].x = -20;
  const next = prepareComponentReplacement(p, "r1", d).next;
  expect(next.traces![0].startPad).toEqual({ componentId: "r1", terminal: "1" });
  expect(next.traces![0].points[0].x).toBe(-20);
  expect(padPoint(next.components![0], d.footprint.pads[0], 1).x).toBe(-20);
});

it("recalibration keeps existing pads and attachments fixed", () => {
  const doc = project(pcb());
  const actions = createVisualActions(() => doc, change => change(doc));
  actions.calibratePcb(20);
  const p = doc.visualEditor!.pcbs[0];
  expect(p.traces![0].points[0].x).toBe(-1);
  expect(padPoint(p.components![0], p.components![0].definition.footprint.pads[0], p.pxPerMm!).x).toBe(-1);
  expect(p.traces![0].startPad).toBeDefined();
});

it("collapsing layers detects shorts introduced by moved components", () => {
  const p = pcb();
  p.traces = [];
  const back = fixtureComponent("r2", "R2");
  back.layerId = "back";
  back.terminals[0].netId = "ground";
  p.components!.push(back);
  const plan = layerResizePlan(p, 1)!;
  expect(new Set(plan.conflicts)).toEqual(new Set(["signal", "ground"]));
  expect(new Set(connected(plan.next, ["r1:1"]).map(m => m.netId))).toEqual(new Set(["signal", "ground"]));
});

it("export preserves a named standalone schematic wire", () => {
  const p = pcb();
  p.components = [];
  p.traces = [];
  p.schematic = { units: [], labels: [], wires: [{ id: "wire", netId: "signal", points: [{ x: 10, y: 10 }, { x: 20, y: 10 }] }] };
  const files = buildSchematicFiles(project(p), p);
  const sch = files.find(f => f.name.endsWith(".kicad_sch"))!.text;
  expect(sch).toContain("(wire ");
  expect(sch).toContain('(label "SIGNAL"');
  expect(files.find(f => f.name === "unfinished-work.txt")!.text).toContain("no component terminal attached");
});

it("independent layer-collapse conflicts retain separate survivors", () => {
  const p = pcb();
  p.components = [];
  p.nets = ["a", "b", "c", "d"].map(id => ({ id, name: id, color: "#ffffff" }));
  p.traces = ["a", "b", "c", "d"].map((netId, i) => ({
    id: netId, netId, layerId: i % 2 ? "back" : "front", width: 1,
    points: [{ x: Math.floor(i / 2) * 100, y: 0 }, { x: Math.floor(i / 2) * 100 + 10, y: 0 }],
  }));
  const plan = layerResizePlan(p, 1, "front")!;
  expect(new Set(plan.conflicts)).toEqual(new Set(["a", "b", "c", "d"]));
  const doc = project(p);
  createVisualActions(() => doc, change => change(doc)).resizeLayers(1, "front", plan.conflictGroups.map(group => group[0]));
  expect(doc.visualEditor!.pcbs[0].nets).toHaveLength(2);
});

it("moving a mid-wire pin creates an explicit connecting branch", () => {
  const p = pcb();
  p.traces = [];
  p.schematic = { units: [{ id: "unit", componentId: "r1", unit: 1, x: 0, y: 0, rotation: 0 }], labels: [],
    wires: [{ id: "wire", netId: "signal", points: [{ x: -10, y: 0 }, { x: 10, y: 0 }], connections: [{ componentId: "r1", terminal: "1", unit: 1 }] }] };
  const previous = structuredClone(p); p.schematic.units[0].y = 30;
  const wire = p.schematic.wires[0];
  reconcileSchematicGeometry(previous, p);
  expect(p.schematic.wires).toHaveLength(2); expect(p.schematic.wires[1].points.at(-1)!.y).toBe(30);
  expect(electricalMembers(p, ["r1:1"])).toContain(wire);
});

it("footprint arcs use curved canvas geometry", () => {
  const context = { beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), arc: vi.fn(), bezierCurveTo: vi.fn(), stroke: vi.fn() };
  drawGraphics(context as unknown as CanvasRenderingContext2D, [{ kind: "arc", width: 1, fill: false,
    points: [{ x: -1, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 0 }] }]);
  expect(context.arc).toHaveBeenCalledOnce();
  expect(context.lineTo).not.toHaveBeenCalled();
});

it("circular footprint bounds include all extents and stroke", () => {
  const fp = fixtureComponent().definition.footprint;
  fp.pads = [];
  fp.graphics = [{ kind: "circle", width: 1, fill: false, points: [{ x: 0, y: 0 }, { x: 5, y: 0 }] }];
  expect(footprintBounds(fp)).toEqual({ minX: -5.5, minY: -5.5, maxX: 5.5, maxY: 5.5 });
});

it("layer collapse preserves the document until NC clearing is approved and refuses locked moves", () => {
  const p = pcb();
  p.traces = [];
  const back = fixtureComponent("r2", "R2");
  back.layerId = "back";
  back.terminals[0] = { number: "1", nc: true };
  p.components!.push(back);
  const before = structuredClone(p);
  const plan = layerResizePlan(p, 1)!;
  expect(plan.newNc).toContain("r2:1");
  const doc = project(p);
  const actions = createVisualActions(() => doc, change => change(doc));
  actions.resizeLayers(1);
  expect(p).toEqual(before);
  actions.resizeLayers(1, undefined, plan.conflictGroups.map(group => group[0]), true);
  expect(p.layers).toEqual(["front"]);
  expect(p.components![1].terminals[0].nc).toBe(false);
  const locked = structuredClone(before);
  locked.components![1].locked = true;
  expect(layerResizePlan(locked, 1)).toBeNull();
});
