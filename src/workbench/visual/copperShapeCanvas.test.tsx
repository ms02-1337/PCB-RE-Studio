import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createPlacementStore } from "../placement/store";
import { SEED_TYPES, type Point, type ProjectDoc } from "../placement/projectDoc";
import { createCopperEditor, type CopperEditor } from "./CopperEditor";
import { VisualCanvas } from "./VisualCanvas";

let store: ReturnType<typeof createPlacementStore>, editor: CopperEditor;
const trace = [{ x: 80, y: 80 }, { x: 180, y: 80 }, { x: 180, y: 180 }];
const zone = [{ x: 60, y: 60 }, { x: 160, y: 60 }, { x: 160, y: 160 }, { x: 60, y: 160 }];
beforeEach(async () => {
  localStorage.clear();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const doc: ProjectDoc = { schemaVersion: 1, name: "Shape canvas", createdAt: "t", updatedAt: "t", types: SEED_TYPES, boards: [], components: [], assets: {},
    visualEditor: { activePcbId: "pcb", pcbs: [{ id: "pcb", name: "PCB", layers: ["front", "back"], images: [], pxPerMm: 1,
      vias: [{ id: "bounds1", x: 0, y: 0, diameter: 2, drill: 1 }, { id: "bounds2", x: 400, y: 300, diameter: 2, drill: 1 }] }] } };
  store = createPlacementStore({ openProject: async () => ({ doc, assets: {}, path: "C:\\shape.pcbre" }) });
  await store.openProject("C:\\shape.pcbre"); store.configureAutosave({ enabled: false });
});
afterEach(() => { cleanup(); store.dispose(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function fixture(kind: "trace" | "zone", zoom = 1, flipX = false, flipY = false) {
  const pcb = structuredClone(store.visual.activePcb()!);
  if (kind === "trace") pcb.traces = [{ id: "t", layerId: "front", width: 20, points: trace }];
  else pcb.zones = [{ id: "z", layerId: "front", points: zone }];
  store.visual.replacePcb(pcb);
  render(() => { editor = createCopperEditor(store, () => true, () => {}); return <><editor.Toolbar /><editor.Inspector /><editor.Dialog /><VisualCanvas store={store} copper={editor} selected={null} select={() => {}} active opacityDraft={null} tool={null} flipX={flipX} flipY={flipY} onToolEnd={() => {}} onPrompt={() => {}} /></>; });
  const canvas = screen.getByLabelText("Visual editor photographs") as HTMLCanvasElement;
  Object.defineProperties(canvas, { setPointerCapture: { value: vi.fn() }, hasPointerCapture: { value: () => false }, releasePointerCapture: { value: vi.fn() } });
  fireEvent.click(screen.getByRole("button", { name: "Fit" }));
  if (zoom !== 1) fireEvent.wheel(canvas, { clientX: 400, clientY: 300, deltaY: -Math.log(zoom) / 0.001 });
  const scale = 560 / 302 * zoom;
  const pointer = (type: string, point: Point, shiftKey = false) => {
    const x = 400 + (point.x - 200) * scale, y = 300 + (point.y - 150) * scale;
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: flipX ? 800 - x : x, clientY: flipY ? 600 - y : y, button: 0, buttons: type === "pointerup" ? 0 : 1, shiftKey });
    Object.defineProperty(event, "pointerId", { value: 7 }); fireEvent(canvas, event);
  };
  const click = (p: Point) => { pointer("pointerdown", p); pointer("pointerup", p); };
  const drag = (a: Point, b: Point) => { pointer("pointerdown", a, true); pointer("pointermove", b, true); pointer("pointerup", b, true); };
  return { canvas, pointer, click, drag, scale };
}
it.each([[1, false, false], [2, true, false], [0.5, true, true]] as const)("edits selected trace corners and adds a bend at zoom %s with mirrors %s/%s", (zoom, fx, fy) => {
  const { click, drag } = fixture("trace", zoom, fx, fy);
  click({ x: 130, y: 80 }); expect(editor.selected()).toBe("t");
  expect(screen.getByText(/Drag square handles/)).toBeTruthy();
  const before = JSON.stringify(store.doc());
  drag(trace[1], { x: 220, y: 110 });
  let points = store.visual.activePcb()!.traces![0].points;
  expect(points[0].x).toBeCloseTo(80, 8); expect(points[2].y).toBeCloseTo(180, 8);
  expect(points[1].x).toBeCloseTo(220, 8); expect(points[1].y).toBeCloseTo(110, 8);
  store.undo(); expect(JSON.stringify(store.doc())).toBe(before); store.redo();
  drag({ x: 150, y: 95 }, { x: 140, y: 130 }); // midpoint of the changed first segment
  points = store.visual.activePcb()!.traces![0].points;
  expect(points).toHaveLength(4); expect(points[1].x).toBeCloseTo(140, 8); expect(points[1].y).toBeCloseTo(130, 8);
  expect(points[2].x).toBeCloseTo(220, 8);
});
it.each([[1, false, false], [2, true, false], [0.5, true, true]] as const)("edits polygon corners repeatedly instead of moving its body at zoom %s with mirrors %s/%s", (zoom, fx, fy) => {
  const { click, drag, scale } = fixture("zone", zoom, fx, fy);
  click({ x: 110, y: 110 }); expect(editor.selected()).toBe("z");
  drag(zone[1], { x: 180, y: 70 });
  let points = store.visual.activePcb()!.zones![0].points;
  expect(points[0]).toEqual(zone[0]); expect(points[2]).toEqual(zone[2]);
  expect(points[1].x).toBeCloseTo(180, 8); expect(points[1].y).toBeCloseTo(70, 8);
  // Grab just outside the polygon, still inside its screen-sized corner handle.
  const delta = 2 / scale;
  drag({ x: 60 - delta, y: 160 + delta }, { x: 70 - delta, y: 180 + delta });
  points = store.visual.activePcb()!.zones![0].points;
  expect(points[0]).toEqual(zone[0]); expect(points[3].x).toBeCloseTo(70, 8); expect(points[3].y).toBeCloseTo(180, 8);
});
it.each(["pointercancel", "lostpointercapture"])("discards a pending midpoint insertion on %s", event => {
  const { canvas, click, pointer } = fixture("trace"); click({ x: 130, y: 80 });
  const before = JSON.stringify(store.doc());
  pointer("pointerdown", { x: 130, y: 80 }, true); pointer("pointermove", { x: 140, y: 130 }, true);
  expect(JSON.stringify(store.doc())).toBe(before);
  fireEvent(canvas, new MouseEvent(event, { bubbles: true }));
  pointer("pointerup", { x: 140, y: 130 }, true); expect(JSON.stringify(store.doc())).toBe(before);
});
