// Diagnostic reproductions: assertions describe observed defects, not desired behavior.
import { expect, it, vi } from "vitest";
import { fixtureComponent } from "./electrical/testFixtures";
import { replacementBoards, padPoint, drawGraphics, footprintBounds } from "./electrical/domain";
import { buildSchematicFiles } from "./electrical/schematicExport";
import { resolveWireGeometry } from "./electrical/schematicGeometry";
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

it("AUDIT: manager replacement leaves anchored trace at the former pad location", () => {
  const p = pcb();
  const d = structuredClone(p.components![0].definition);
  d.footprint.pads[0].x = -20;
  const next = replacementBoards([p], ["r1"], d).boards[0];
  expect(next.traces![0].startPad).toEqual({ componentId: "r1", terminal: "1" });
  expect(next.traces![0].points[0].x).toBe(-1);
  expect(padPoint(next.components![0], d.footprint.pads[0], 1).x).toBe(-20);
});

it("AUDIT: recalibration moves pads without updating attached trace endpoints", () => {
  const doc = project(pcb());
  const actions = createVisualActions(() => doc, change => change(doc));
  actions.calibratePcb(20);
  const p = doc.visualEditor!.pcbs[0];
  expect(p.traces![0].points[0].x).toBe(-1);
  expect(padPoint(p.components![0], p.components![0].definition.footprint.pads[0], p.pxPerMm!).x).toBe(-20);
  expect(p.traces![0].startPad).toBeDefined();
});

it("AUDIT: collapsing layers misses shorts introduced by moved components", () => {
  const p = pcb();
  p.traces = [];
  const back = fixtureComponent("r2", "R2");
  back.layerId = "back";
  back.terminals[0].netId = "ground";
  p.components!.push(back);
  const plan = layerResizePlan(p, 1)!;
  expect(plan.conflicts).toEqual([]);
  expect(new Set(connected(plan.next, ["r1:1"]).map(m => m.netId))).toEqual(new Set(["signal", "ground"]));
});

it("AUDIT: exporting a named standalone schematic wire loses its net name", () => {
  const p = pcb();
  p.components = [];
  p.traces = [];
  p.schematic = { units: [], labels: [], wires: [{ id: "wire", netId: "signal", points: [{ x: 10, y: 10 }, { x: 20, y: 10 }] }] };
  const files = buildSchematicFiles(project(p), p);
  const sch = files.find(f => f.name.endsWith(".kicad_sch"))!.text;
  expect(sch).toContain("(wire ");
  expect(sch).not.toContain("SIGNAL");
  expect(files.find(f => f.name === "unfinished-work.txt")!.text).toContain("No unresolved electrical items detected");
});

it("AUDIT: independent layer-collapse conflicts are flattened into one merge set", () => {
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
  createVisualActions(() => doc, change => change(doc)).resizeLayers(1, "front", "a");
  expect(doc.visualEditor!.pcbs[0].nets!.map(n => n.id)).toEqual(["a"]);
});

it("AUDIT: moving a mid-wire schematic pin leaves an invisible logical connection", () => {
  const p = pcb();
  p.traces = [];
  p.schematic = { units: [{ id: "unit", componentId: "r1", unit: 1, x: 0, y: 0, rotation: 0 }], labels: [],
    wires: [{ id: "wire", netId: "signal", points: [{ x: -10, y: 0 }, { x: 10, y: 0 }], connections: [{ componentId: "r1", terminal: "1", unit: 1 }] }] };
  p.schematic.units[0].y = 30;
  const wire = p.schematic.wires[0];
  wire.points = resolveWireGeometry(p, wire);
  expect(wire.points.every(point => point.y === 0)).toBe(true);
  expect(electricalMembers(p, ["r1:1"])).toContain(wire);
});

it("AUDIT: footprint curves are drawn as straight control-point segments", () => {
  const context = { beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), arc: vi.fn(), bezierCurveTo: vi.fn(), stroke: vi.fn() };
  drawGraphics(context as unknown as CanvasRenderingContext2D, [{ kind: "arc", width: 1, fill: false,
    points: [{ x: -1, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 0 }] }]);
  expect(context.arc).not.toHaveBeenCalled();
  expect(context.lineTo).toHaveBeenCalledTimes(2);
});

it("AUDIT: circular footprint outline bounds omit its left/top/bottom extents", () => {
  const fp = fixtureComponent().definition.footprint;
  fp.pads = [];
  fp.graphics = [{ kind: "circle", width: 1, fill: false, points: [{ x: 0, y: 0 }, { x: 5, y: 0 }] }];
  expect(footprintBounds(fp)).toEqual({ minX: 0, minY: 0, maxX: 5, maxY: 0 });
});
