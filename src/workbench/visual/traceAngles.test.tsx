import { afterEach, beforeEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createPlacementStore } from "../placement/store";
import { SEED_TYPES, type ProjectDoc } from "../placement/projectDoc";
import { createCopperEditor, type CopperEditor } from "./CopperEditor";
import { COPPER_DEFAULTS_STORAGE_KEY } from "./defaults";
import { VisualSettingsModal } from "./VisualSettingsModal";

let store: ReturnType<typeof createPlacementStore>, editor: CopperEditor;
beforeEach(async () => {
  localStorage.clear();
  localStorage.setItem(COPPER_DEFAULTS_STORAGE_KEY, JSON.stringify({ traceWidthMm: 0.7, viaDiameterMm: 1.2, viaDrillMm: 0.4, route45: true }));
  const doc: ProjectDoc = { schemaVersion: 1, name: "Free traces", createdAt: "t", updatedAt: "t", types: SEED_TYPES, boards: [], components: [], assets: {} };
  store = createPlacementStore({ openProject: async () => ({ doc, assets: {}, path: "C:\\free.pcbre" }), save: async () => ({ path: "C:\\free.pcbre", bytes: 0, blobCount: 0, savedAt: "t" }) });
  await store.openProject("C:\\free.pcbre"); store.configureAutosave({ enabled: false, delayMs: 2000 }); store.visual.calibratePcb(10);
  render(() => { editor = createCopperEditor(store, () => true, () => {}); return <><editor.Toolbar /><editor.Inspector /><editor.Dialog /></>; });
});
afterEach(() => { cleanup(); store.dispose(); });
function previewLines() {
  const lines: number[][] = [];
  const ctx = new Proxy({}, { get: (_, name) => (...args: number[]) => { if (name === "lineTo") lines.push(args); return name === "measureText" ? { width: 100 } : undefined; }, set: () => true }) as CanvasRenderingContext2D;
  editor.draw(ctx, 1); return lines;
}
it.each([false, true])("previews and commits arbitrary-angle segments with Shift=%s despite a legacy constraint, then undoes once", shift => {
  const before = JSON.stringify(store.doc());
  fireEvent.click(screen.getByRole("button", { name: "Place trace" }));
  const a = { x: 10, y: 20 }, b = { x: 73, y: 49 }, c = { x: 105, y: 117 };
  editor.down(a, 1, shift, 0); editor.move(b, 1, shift);
  expect(previewLines()).toContainEqual([b.x, b.y]); expect(JSON.stringify(store.doc())).toBe(before);
  editor.down(b, 1, shift, 0); editor.move(c, 1, shift);
  expect(previewLines()).toContainEqual([c.x, c.y]); editor.down(c, 1, shift, 0); editor.finish();
  const trace = store.visual.activePcb()!.traces![0];
  expect(trace.points).toEqual([a, b, c]); expect(trace.width).toBe(7);
  store.undo(); expect(JSON.stringify(store.doc())).toBe(before);
  store.redo(); expect(store.visual.activePcb()!.traces![0]).toEqual(trace);
});
it.each([false, true])("preserves via snapping and its Shift bypass (Shift=%s)", shift => {
  const pcb = store.visual.activePcb()!;
  store.visual.replaceCopper(pcb.id, { ...pcb, vias: [{ id: "via", x: 100, y: 50, diameter: 10, drill: 5 }] });
  fireEvent.click(screen.getByRole("button", { name: "Place trace" }));
  editor.down({ x: 10, y: 20 }, 1, shift, 0); editor.move({ x: 97, y: 46 }, 1, shift);
  const end = shift ? { x: 97, y: 46 } : { x: 100, y: 50 };
  expect(previewLines()).toContainEqual([end.x, end.y]);
  editor.down({ x: 97, y: 46 }, 1, shift, 0); editor.finish();
  expect(store.visual.activePcb()!.traces![0].points.at(-1)).toEqual(end);
});
it("removes angle controls while preserving dimensional defaults in the editor and settings", () => {
  fireEvent.click(screen.getByRole("button", { name: "Place trace" }));
  expect(screen.queryByRole("checkbox", { name: "45° routing" })).toBeNull();
  expect((screen.getByRole("spinbutton", { name: "Trace width (mm)" }) as HTMLInputElement).value).toBe("0.7");
  render(() => <VisualSettingsModal store={store} onClose={() => {}} restoreFocusTo={null} />);
  expect(screen.queryByRole("checkbox", { name: "45° routing by default" })).toBeNull();
  expect((screen.getByRole("spinbutton", { name: "Default trace width (mm)" }) as HTMLInputElement).value).toBe("0.7");
});
