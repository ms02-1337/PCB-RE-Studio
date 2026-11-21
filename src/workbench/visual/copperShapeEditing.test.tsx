import { afterEach, beforeEach, expect, it } from "vitest";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { createPlacementStore } from "../placement/store";
import { SEED_TYPES, type Point, type ProjectDoc } from "../placement/projectDoc";
import { createCopperEditor, type CopperEditor } from "./CopperEditor";
import { copperHandles } from "./copperHandles";
import type { VisualPcb } from "./model";

let store: ReturnType<typeof createPlacementStore>, editor: CopperEditor;
beforeEach(async () => {
  localStorage.clear();
  const doc: ProjectDoc = { schemaVersion: 1, name: "Shape", createdAt: "t", updatedAt: "t", types: SEED_TYPES, boards: [], components: [], assets: {} };
  store = createPlacementStore({ openProject: async () => ({ doc, assets: {}, path: "C:\\shape.pcbre" }) });
  await store.openProject("C:\\shape.pcbre"); store.configureAutosave({ enabled: false }); store.visual.calibratePcb(10);
  render(() => { editor = createCopperEditor(store, () => true, () => {}); return <><editor.Toolbar /><editor.Inspector /><editor.Dialog /></>; });
});
afterEach(() => store.dispose());
function copper(patch: Partial<VisualPcb>) {
  const pcb = structuredClone(store.visual.activePcb()!);
  store.visual.replacePcb({ ...pcb, ...patch });
}
const layer = () => store.visual.activePcb()!.layers[0];
function recording() {
  let state = { globalAlpha: 1, lineWidth: 1, strokeStyle: "", fillStyle: "", dash: [] as number[] };
  const stack: typeof state[] = [], strokes: Array<typeof state & { points: Point[] }> = [];
  const rects: Array<{ args: number[]; fill: string }> = [];
  let points: Point[] = [];
  const ctx = new Proxy({}, {
    get: (_, key) => (...args: number[]) => {
      if (key === "save") stack.push({ ...state });
      if (key === "restore") state = stack.pop()!;
      if (key === "setLineDash") state.dash = args[0] as unknown as number[];
      if (key === "beginPath") points = [];
      if (key === "moveTo" || key === "lineTo") points.push({ x: args[0], y: args[1] });
      if (key === "stroke") strokes.push({ ...state, points: [...points] });
      if (key === "rect") rects.push({ args, fill: state.fillStyle });
      if (key === "measureText") return { width: 100 };
      return undefined;
    },
    set: (_, key, value) => { Object.assign(state, { [key]: value }); return true; },
  }) as CanvasRenderingContext2D;
  return { ctx, strokes, rects };
}
it.each([0.5, 2, 4])("draws a dashed screen-sized centerline and transparent real-width band at zoom %s", scale => {
  fireEvent.click(screen.getByRole("button", { name: "Place trace" }));
  const a = { x: 10, y: 20 }, b = { x: 73, y: 49 }, c = { x: 105, y: 117 };
  const before = JSON.stringify(store.doc());
  editor.down(a, scale, true, 0); editor.down(b, scale, true, 0); editor.move(c, scale, true);
  const { ctx, strokes } = recording(); editor.draw(ctx, scale);
  expect(strokes).toContainEqual(expect.objectContaining({ globalAlpha: 0.12, lineWidth: 5, dash: [], points: [a, b, c] }));
  expect(strokes).toContainEqual(expect.objectContaining({ globalAlpha: 1, strokeStyle: "#000000", lineWidth: 3.5 / scale, dash: [6 / scale, 6 / scale], points: [a, b, c] }));
  expect(strokes).toContainEqual(expect.objectContaining({ globalAlpha: 1, strokeStyle: "#ffffff", lineWidth: 1.5 / scale, dash: [6 / scale, 6 / scale], points: [a, b, c] }));
  const casing = strokes.findIndex(s => s.strokeStyle === "#000000" && s.globalAlpha === 1);
  expect(strokes[casing + 1].strokeStyle).toBe("#ffffff");
  expect((strokes[casing].lineWidth - strokes[casing + 1].lineWidth) * scale / 2).toBeCloseTo(1, 8);
  expect(strokes.some(s => s.globalAlpha === 1 && s.lineWidth === 5 && !s.dash.length)).toBe(false);
  expect(JSON.stringify(store.doc())).toBe(before);
  editor.down(c, scale, true, 0); editor.finish();
  expect(store.visual.activePcb()!.traces![0]).toMatchObject({ points: [a, b, c], width: 5 });
});
it.each([0.5, 2, 4])("draws a dashed line with white border and black casing when drawing a zone at zoom %s", scale => {
  fireEvent.click(screen.getByRole("button", { name: "Place zone" }));
  const a = { x: 10, y: 20 }, b = { x: 73, y: 49 }, c = { x: 105, y: 117 };
  editor.down(a, scale, true, 0); editor.down(b, scale, true, 0); editor.move(c, scale, true);
  const { ctx, strokes } = recording(); editor.draw(ctx, scale);
  expect(strokes).toContainEqual(expect.objectContaining({ globalAlpha: 1, strokeStyle: "#000000", lineWidth: 3.5 / scale, dash: [6 / scale, 6 / scale], points: [a, b, c] }));
  expect(strokes).toContainEqual(expect.objectContaining({ globalAlpha: 1, strokeStyle: "#ffffff", lineWidth: 1.5 / scale, dash: [6 / scale, 6 / scale], points: [a, b, c] }));
  const casing = strokes.findIndex(s => s.strokeStyle === "#000000" && s.globalAlpha === 1);
  expect(strokes[casing + 1].strokeStyle).toBe("#ffffff");
  expect((strokes[casing].lineWidth - strokes[casing + 1].lineWidth) * scale / 2).toBeCloseTo(1, 8);
});
it("does not close the polygon when drafting the first zone segment with 1 placed point", () => {
  fireEvent.click(screen.getByRole("button", { name: "Place zone" }));
  const a = { x: 10, y: 20 }, b = { x: 73, y: 49 };
  editor.down(a, 1, true, 0); editor.move(b, 1, true);
  const { ctx, strokes } = recording(); editor.draw(ctx, 1);
  expect(strokes).toContainEqual(expect.objectContaining({
    globalAlpha: 1,
    strokeStyle: "#000000",
    lineWidth: 3.5,
    dash: [6, 6],
    points: [a, b],
  }));
  expect(strokes).toContainEqual(expect.objectContaining({
    globalAlpha: 1,
    strokeStyle: "#ffffff",
    lineWidth: 1.5,
    dash: [6, 6],
    points: [a, b],
  }));
});
it("shows every trace vertex above the thick line, following its live draft with one undo entry", () => {
  const vertices = [{ x: 0, y: 0 }, { x: 100, y: 40 }, { x: 200, y: 0 }];
  copper({ traces: [{ id: "t", layerId: layer(), width: 30, points: vertices }] }); editor.setSelected("t");
  const before = JSON.stringify(store.doc());
  editor.down(vertices[1], 2, true, 0); editor.move({ x: 120, y: 70 }, 2, true);
  const { ctx, rects } = recording(); editor.draw(ctx, 2);
  expect(rects).toHaveLength(3);
  expect(rects[1]).toEqual({ args: [118, 68, 4, 4], fill: "#141a22" });
  expect(JSON.stringify(store.doc())).toBe(before);
  editor.up({ x: 120, y: 70 }, 2, true);
  expect(store.visual.activePcb()!.traces![0].points[1]).toEqual({ x: 120, y: 70 });
  store.undo(); expect(JSON.stringify(store.doc())).toBe(before); store.redo();
  expect(store.visual.activePcb()!.traces![0].points[1]).toEqual({ x: 120, y: 70 });
});
it("inserts a trace bend from a midpoint, snaps it to a via, and leaves click/cancel inert", () => {
  copper({ traces: [{ id: "t", layerId: layer(), width: 2, points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] }], vias: [{ id: "v", x: 50, y: 50, diameter: 4, drill: 2 }] });
  editor.setSelected("t"); const before = JSON.stringify(store.doc());
  expect(editor.hitHandle({ x: 50, y: 0 }, 1)?.kind).toBe("midpoint");
  editor.down({ x: 50, y: 0 }, 1, false, 0); editor.up({ x: 50, y: 0 }, 1, false); expect(JSON.stringify(store.doc())).toBe(before);
  editor.down({ x: 50, y: 0 }, 1, false, 0); editor.move({ x: 49, y: 48 }, 1, false);
  expect(JSON.stringify(store.doc())).toBe(before); editor.cancelDrag(); editor.up({ x: 49, y: 48 }, 1, false); expect(JSON.stringify(store.doc())).toBe(before);
  editor.down({ x: 50, y: 0 }, 1, false, 0); editor.up({ x: 49, y: 48 }, 1, false);
  expect(store.visual.activePcb()!.traces![0].points).toEqual([{ x: 0, y: 0 }, { x: 50, y: 50 }, { x: 100, y: 0 }]);
  store.undo(); expect(JSON.stringify(store.doc())).toBe(before);
});
it("edits a zone closing edge and rejects crossing corners", () => {
  const points = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
  copper({ zones: [{ id: "z", layerId: layer(), points }] }); editor.setSelected("z");
  const before = JSON.stringify(store.doc());
  editor.down({ x: 100, y: 0 }, 1, true, 0); editor.up({ x: -30, y: 50 }, 1, true);
  expect(JSON.stringify(store.doc())).toBe(before); expect(screen.getByRole("alert").textContent).toContain("cannot cross");
  expect(editor.hit({ x: -3, y: 50 }, 1)?.id).toBe("z");
  editor.down({ x: 0, y: 50 }, 1, true, 0); editor.up({ x: -20, y: 50 }, 1, true);
  expect(store.visual.activePcb()!.zones![0].points).toEqual([...points, { x: -20, y: 50 }]);
  store.undo(); expect(JSON.stringify(store.doc())).toBe(before);
});
it("previews and moves a joined vertex without moving a locked sibling", () => {
  const p = { x: 50, y: 50 };
  copper({ traces: [
    { id: "a", layerId: layer(), width: 2, points: [{ x: 0, y: 0 }, p] },
    { id: "b", layerId: layer(), width: 2, points: [p, { x: 100, y: 0 }] },
    { id: "locked", layerId: layer(), width: 2, locked: true, points: [p, { x: 100, y: 100 }] },
  ] }); editor.setSelected("a");
  editor.down(p, 1, true, 0); editor.move({ x: 70, y: 60 }, 1, true);
  const { ctx, strokes } = recording(); editor.draw(ctx, 1);
  expect(strokes.some(s => s.points[0]?.x === 70 && s.points[0]?.y === 60 && s.points[1]?.x === 100 && s.points[1]?.y === 0)).toBe(true);
  editor.up({ x: 70, y: 60 }, 1, true);
  expect(store.visual.activePcb()!.traces!.map(t => t.points)).toEqual([[{ x: 0, y: 0 }, { x: 70, y: 60 }], [{ x: 70, y: 60 }, { x: 100, y: 0 }], [p, { x: 100, y: 100 }]]);
});
it("hides locked handles, ignores stale releases, and cancels an insertion with Escape", () => {
  copper({ traces: [{ id: "t", layerId: layer(), width: 2, points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] }] }); editor.setSelected("t");
  editor.down({ x: 50, y: 0 }, 1, true, 0); editor.move({ x: 50, y: 40 }, 1, true); editor.key("Escape");
  editor.up({ x: 50, y: 40 }, 1, true); expect(store.visual.activePcb()!.traces![0].points).toHaveLength(2);
  editor.setSelected("t"); editor.down({ x: 0, y: 0 }, 1, true, 0); editor.move({ x: 20, y: 30 }, 1, true);
  copper({ traces: [{ ...store.visual.activePcb()!.traces![0], locked: true }] });
  const before = JSON.stringify(store.doc()); editor.up({ x: 20, y: 30 }, 1, true); expect(JSON.stringify(store.doc())).toBe(before);
  expect(editor.hitHandle({ x: 0, y: 0 }, 1)).toBeUndefined();
  const { ctx, rects } = recording(); editor.draw(ctx, 1); expect(rects.filter(r => r.fill === "#141a22")).toEqual([]);
});
it("keeps vertex handles at every zoom and omits overcrowded midpoint handles", () => {
  const trace = { id: "t", layerId: "f", width: 5, points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 200, y: 0 }] };
  expect(copperHandles(trace, 0.1).map(h => h.kind)).toEqual(["vertex", "vertex", "vertex"]);
  expect(copperHandles(trace, 1).filter(h => h.kind === "midpoint")).toHaveLength(2);
});
it("keeps a midpoint click inert even when a neighboring via would snap it", () => {
  copper({ traces: [{ id: "t", layerId: layer(), width: 2, points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] }], vias: [{ id: "v", x: 52, y: 4, diameter: 4, drill: 2 }] }); editor.setSelected("t");
  const before = JSON.stringify(store.doc()); editor.down({ x: 50, y: 0 }, 1, false, 0); editor.up({ x: 50, y: 0 }, 1, false);
  expect(JSON.stringify(store.doc())).toBe(before);
});
it("keeps bend geometry and a net merge atomic on cancel and confirmation", () => {
  copper({ nets: [{ id: "a", name: "A", color: "#ff0000" }, { id: "b", name: "B", color: "#0000ff" }], traces: [{ id: "t", netId: "a", layerId: layer(), width: 2, points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] }], vias: [{ id: "v", netId: "b", x: 50, y: 50, diameter: 4, drill: 2 }] }); editor.setSelected("t");
  const before = JSON.stringify(store.doc());
  const bend = () => { editor.down({ x: 50, y: 0 }, 1, false, 0); editor.up({ x: 49, y: 48 }, 1, false); };
  bend(); expect(screen.getByRole("dialog")).toBeTruthy(); expect(JSON.stringify(store.doc())).toBe(before);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" })); expect(JSON.stringify(store.doc())).toBe(before);
  bend(); fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
  expect(store.visual.activePcb()!.traces![0].points).toHaveLength(3);
  expect(store.visual.activePcb()!.traces![0].netId).toBe(store.visual.activePcb()!.vias![0].netId);
  store.undo(); expect(JSON.stringify(store.doc())).toBe(before);
});
