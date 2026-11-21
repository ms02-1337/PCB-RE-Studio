import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import userEvent from "@testing-library/user-event";
import { createPlacementStore } from "../placement/store";
import { SEED_TYPES, type ProjectDoc } from "../placement/projectDoc";
import { VisualPanel } from "./VisualPanel";
import { VisualCanvas } from "./VisualCanvas";
import { initialEditorFrame, editorCropPatch, rectCorners } from "./editorCrop";
import { worldFootprint } from "./transform";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false }));
vi.mock("../../bridge/project", async original => ({ ...await original<object>(), assetRead: vi.fn(async () => new ArrayBuffer(8)) }));
let store: ReturnType<typeof createPlacementStore>;
const saved = vi.fn(async (doc: ProjectDoc) => ({ path: "C:\\crop.pcbre", bytes: 42, blobCount: 1, savedAt: doc.updatedAt }));
const image = () => store.visual.activePcb()!.images[0];
beforeEach(async () => {
  localStorage.clear(); saved.mockClear();
  const doc: ProjectDoc = { schemaVersion: 1, name: "Crop", createdAt: "t", updatedAt: "t", types: SEED_TYPES, boards: [], components: [], assets: {} };
  store = createPlacementStore({ openProject: async () => ({ doc, assets: {}, path: "C:\\crop.pcbre" }), save: saved });
  await store.openProject("C:\\crop.pcbre"); store.configureAutosave({ enabled: false, delayMs: 2000 });
  store.visual.addImage(store.visual.activePcb()!.id, { hash: "a".repeat(64), size: 8, name: "photo.png" }, "Front", 400, 300);
  store.visual.updateImageTransform(image().id, { rotation: 37.2 });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
});
afterEach(() => { cleanup(); store.dispose(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
it("selects both crop axes accessibly, applies once, saves the boundary and supports undo/redo and reopening", async () => {
  const user = userEvent.setup(), before = structuredClone(image());
  render(() => <VisualPanel store={store} active />);
  fireEvent.click(screen.getByRole("button", { name: "Front" })); fireEvent.click(screen.getByRole("button", { name: "Crop" }));
  const select = screen.getByRole("combobox", { name: "Crop alignment" });
  expect((select as HTMLSelectElement).value).toBe("image");
  await user.selectOptions(select, "editor"); expect(document.activeElement).toBe(select); expect(image()).toEqual(before);
  await user.selectOptions(select, "image"); await user.selectOptions(select, "editor");
  const canvas = screen.getByLabelText("Visual editor photographs"); canvas.focus(); fireEvent.keyDown(canvas, { key: "Enter" });
  const cropped = structuredClone(image()); expect(cropped.cropQuad).toHaveLength(4);
  const corners = worldFootprint(cropped); expect(corners[0].y).toBeCloseTo(corners[1].y, 8); expect(corners[0].x).toBeCloseTo(corners[3].x, 8);
  expect(screen.queryByRole("combobox", { name: "Crop alignment" })).toBeNull();
  store.undo(); expect(image()).toEqual(before); store.redo(); expect(image()).toEqual(cropped);
  await store.saveNow(); expect(saved).toHaveBeenCalled();
  const roundTrip = JSON.parse(JSON.stringify(saved.mock.calls[0][0])) as ProjectDoc;
  expect(roundTrip.visualEditor!.pcbs[0].images[0]).toEqual(cropped);
  const reopened = createPlacementStore({ openProject: async () => ({ doc: roundTrip, assets: {}, path: "C:\\crop.pcbre" }) });
  try { await reopened.openProject("C:\\crop.pcbre"); expect(reopened.visual.activePcb()!.images[0]).toEqual(cropped); }
  finally { reopened.dispose(); }
  fireEvent.click(screen.getByRole("button", { name: "Crop" }));
  expect((screen.getByRole("combobox", { name: "Crop alignment" }) as HTMLSelectElement).value).toBe("editor");
  fireEvent.keyDown(canvas, { key: "Enter" }); expect(image()).toEqual(cropped);
  store.undo(); expect(image()).toEqual(before); // reopening unchanged added no history
});
it.each(["position", "rotation", "boundary", "lock"])("rejects crop confirmation after a changed %s", change => {
  render(() => <VisualCanvas store={store} selected={image().id} select={() => {}} active opacityDraft={null} tool="crop" cropAlignment="editor" flipX={false} flipY={false} onToolEnd={() => {}} onPrompt={() => {}} />);
  if (change === "position") store.visual.updateImage(image().id, { x: 55 });
  if (change === "rotation") store.visual.updateImageTransform(image().id, { rotation: 12 });
  if (change === "boundary") store.visual.updateImageTransform(image().id, editorCropPatch(image(), initialEditorFrame(image()))!);
  if (change === "lock") store.visual.updateImage(image().id, { locked: true });
  const current = structuredClone(image());
  fireEvent.keyDown(screen.getByLabelText("Visual editor photographs"), { key: "Enter" });
  expect(image()).toEqual(current); expect(screen.getByText("The photograph changed. Start the crop again.")).toBeTruthy();
});
it("rejects invalid or out-of-crop boundaries atomically and respects locks", () => {
  const before = structuredClone(image()), quad = rectCorners({ x: 20, y: 20, w: 200, h: 200 });
  store.visual.updateImageTransform(image().id, { x: 99, cropQuad: [quad[0], quad[2], quad[1], quad[3]] }); expect(image()).toEqual(before);
  store.visual.updateImageTransform(image().id, { x: 99, crop: { x: 50, y: 50, w: 100, h: 100 }, cropQuad: quad }); expect(image()).toEqual(before);
  store.visual.updateImage(image().id, { cropQuad: quad }); expect(image().cropQuad).toBeUndefined();
  store.visual.updateImage(image().id, { locked: true });
  store.visual.updateImageTransform(image().id, { cropQuad: quad }); expect(image().cropQuad).toBeUndefined();
});
it.each([false, true])("clips the bitmap at the exact boundary before drawing (perspective=%s)", async perspective => {
  if (perspective) store.visual.updateImageTransform(image().id, { perspective: { a: 1, b: 0.01, c: 0, d: 0.01, e: 1, f: 0, g: 0.0001, h: 0 } });
  store.visual.updateImageTransform(image().id, editorCropPatch(image(), initialEditorFrame(image()))!);
  const boundary = worldFootprint(image()), ops: Array<{ name: PropertyKey; args: unknown[] }> = [];
  const ctx = new Proxy({}, { get: (_, name) => (...args: unknown[]) => { ops.push({ name, args }); return name === "measureText" ? { width: 100 } : undefined; }, set: () => true }) as CanvasRenderingContext2D;
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(ctx);
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 400, height: 300, close: vi.fn() })));
  render(() => <VisualCanvas store={store} selected={null} select={() => {}} active opacityDraft={null} tool={null} flipX flipY onToolEnd={() => {}} onPrompt={() => {}} />);
  await waitFor(() => expect(ops.some(op => op.name === "drawImage")).toBe(true));
  const path = ops.findIndex((op, i) => op.name === "moveTo" && op.args[0] === boundary[0].x && ops[i + 4]?.name === "closePath");
  expect(path).toBeGreaterThanOrEqual(0);
  expect(ops[path + 1]).toEqual({ name: "lineTo", args: [boundary[1].x, boundary[1].y] });
  expect(ops[path + 5].name).toBe("clip");
  expect(ops.slice(path + 6).some(op => op.name === "drawImage")).toBe(true);
});
