import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { createPlacementStore } from "./placement/store";
import { SEED_TYPES, type ProjectDoc } from "./placement/projectDoc";
import { CanvasStage } from "./placement/CanvasStage";
import { UPRIGHT } from "./placement/viewOrientation";
import { VisualCanvas } from "./visual/VisualCanvas";
import { assetRead } from "../bridge/project";
import { prepareImage } from "../bridge/imageTiles";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false }));
vi.mock("../bridge/project", async original => ({ ...await original<object>(), assetRead: vi.fn() }));
vi.mock("../bridge/imageTiles", async original => ({ ...await original<object>(), prepareImage: vi.fn() }));
let store: ReturnType<typeof createPlacementStore>;
let reopenedDoc: ProjectDoc | undefined;
let rect: DOMRect, resize: ResizeObserverCallback;
let ops: Array<{ op: string; args: number[] }>, frames: Map<number, FrameRequestCallback>, frameId: number;
const asset = { hash: "a".repeat(64), name: "photo.png", size: 8 };
beforeEach(async () => {
  localStorage.clear(); reopenedDoc = undefined; rect = new DOMRect(0, 0, 800, 600); ops = []; frames = new Map(); frameId = 0;
  vi.mocked(assetRead).mockReset().mockImplementation(() => new Promise(() => {}));
  vi.mocked(prepareImage).mockReset().mockImplementation(() => new Promise(() => {}));
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { const id = ++frameId; frames.set(id, cb); return id; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  vi.stubGlobal("ResizeObserver", class { constructor(cb: ResizeObserverCallback) { resize = cb; } observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => rect);
  const ctx = new Proxy({}, { get: (_, op) => (...args: number[]) => { ops.push({ op: String(op), args }); return op === "measureText" ? { width: 100 } : undefined; }, set: () => true }) as CanvasRenderingContext2D;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx);
  const doc: ProjectDoc = { schemaVersion: 1, name: "Fit", createdAt: "t", updatedAt: "t", types: SEED_TYPES, boards: [], components: [], assets: {} };
  store = createPlacementStore({ openProject: async () => ({ doc: reopenedDoc ?? doc, assets: {}, path: "C:\\fit.pcbre" }), save: vi.fn() });
  await store.openProject("C:\\fit.pcbre"); store.configureAutosave({ enabled: false, delayMs: 2000 });
});
afterEach(() => { cleanup(); store.dispose(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function flush() { const batch = [...frames.values()]; frames.clear(); for (const cb of batch) cb(0); }
function camera() {
  const start = ops.length - 1 - [...ops].reverse().findIndex(item => item.op === "clearRect");
  const scene = ops.slice(start), translate = scene.find(item => item.op === "translate")!, scale = scene.find(item => item.op === "scale")!;
  return { scale: scale.args[0], x: translate.args[0], y: translate.args[1] };
}
function addPhotos(large = false, id = store.visual.activePcb()!.id) {
  for (let i = 0; i < 2; i++) {
    store.visual.addImage(id, { ...asset, hash: (i ? "b" : "a").repeat(64) }, `Photo ${i}`, large ? 27000 : 1000, large ? 37000 : 1000);
  }
  const pcb = store.visual.editor()!.pcbs.find(pcb => pcb.id === id)!;
  store.visual.replacePcb({ ...pcb, images: pcb.images.map((image, i) => ({ ...image, x: 10000 + i * 1000, y: 20000 })) });
}
function visual(active: () => boolean = () => true) {
  render(() => <VisualCanvas store={store} selected={null} select={() => {}} active={active()} opacityDraft={null} tool={null} flipX={false} flipY={false} onToolEnd={() => {}} onPrompt={() => {}} />);
}
it.each([false, true])("fits multiple photographs from metadata before any decoding completes (large=%s)", large => {
  addPhotos(large); const before = JSON.stringify(store.doc()); visual(); flush();
  const view = camera(), width = large ? 28000 : 2000, height = large ? 37000 : 1000;
  expect(view.scale).toBeCloseTo(Math.min(760 / width, 560 / height), 10);
  expect((10000 + width / 2) * view.scale + view.x).toBeCloseTo(400, 8);
  expect((20000 + height / 2) * view.scale + view.y).toBeCloseTo(300, 8);
  expect(JSON.stringify(store.doc())).toBe(before);
});
it("waits for activation and a real viewport, then fits only once across later resizes", () => {
  rect = new DOMRect(); addPhotos(); const [active, setActive] = createSignal(false); visual(active);
  setActive(true); rect = new DOMRect(0, 0, 800, 600); resize([], {} as ResizeObserver); flush();
  expect(camera().scale).toBeCloseTo(0.38, 10);
  fireEvent.wheel(screen.getByLabelText("Visual editor photographs"), { deltaY: -300, clientX: 400, clientY: 300 }); flush();
  const zoomed = camera(); rect = new DOMRect(0, 0, 900, 700); resize([], {} as ResizeObserver); flush();
  expect(camera()).toEqual(zoomed);
});
it("does not refit a single photograph when its delayed bitmap finishes", async () => {
  let complete!: (bytes: ArrayBuffer) => void;
  vi.mocked(assetRead).mockImplementation(() => new Promise(resolve => { complete = resolve; }));
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 1000, height: 1000, close: vi.fn() })));
  store.visual.addImage(store.visual.activePcb()!.id, asset, "Photo", 1000, 1000); visual(); flush();
  fireEvent.wheel(screen.getByLabelText("Visual editor photographs"), { deltaY: -300, clientX: 400, clientY: 300 }); flush(); const zoomed = camera();
  complete(new ArrayBuffer(8)); for (let i = 0; i < 8; i++) await Promise.resolve(); flush();
  expect(camera()).toEqual(zoomed);
});
it("preserves visited PCB views and fits a newly visited PCB", () => {
  addPhotos(); const first = store.visual.activePcb()!.id; visual(); flush();
  fireEvent.wheel(screen.getByLabelText("Visual editor photographs"), { deltaY: -300, clientX: 400, clientY: 300 }); flush(); const zoomed = camera();
  store.visual.addPcb(); const second = store.visual.activePcb()!.id;
  store.visual.activate(first); addPhotos(false, second); store.visual.activate(second); flush(); expect(camera().scale).toBeCloseTo(0.38, 10);
  store.visual.activate(first); flush(); expect(camera()).toEqual(zoomed);
});
it("does not cache Board Mapping's default view while its panel has zero size", () => {
  rect = new DOMRect(); store.addBoard({ asset, name: "Board", width: 1000, height: 800 });
  render(() => <CanvasStage store={store} onAddBoard={() => {}} />);
  store.setView({ scale: 1, offsetX: 30, offsetY: 30, orientation: UPRIGHT });
  rect = new DOMRect(0, 0, 800, 600); resize([], {} as ResizeObserver); flush();
  expect(store.view().scale).toBeCloseTo(0.75, 10);
  const zoomed = { scale: 2, offsetX: -400, offsetY: 70, orientation: UPRIGHT }; store.setView(zoomed);
  rect = new DOMRect(0, 0, 900, 700); resize([], {} as ResizeObserver); expect(store.view()).toEqual(zoomed);
  const first = store.activeMappingTab()!.id; store.addMappingTab(); store.activateMappingTab(first);
  expect(store.view()).toEqual(zoomed);
});
it("fits the first picture of a Board Mapping tab that was shown empty at full size", () => {
  rect = new DOMRect(0, 0, 800, 600);
  render(() => <CanvasStage store={store} onAddBoard={() => {}} />);
  expect(store.view().scale).toBe(1); // nothing to fit yet
  // The empty tab was seen at this size, so its default view is on record -
  // which must not keep the picture from being fitted.
  store.addBoard({ asset, name: "Board", width: 1000, height: 800 }); flush();
  expect(store.view().scale).toBeCloseTo(0.75, 10);
  expect(store.view().offsetX).toBeCloseTo(25, 10); expect(store.view().offsetY).toBeCloseTo(0, 10);
});
it("fits afresh when a project is reopened instead of reusing its previous session camera", async () => {
  addPhotos(); reopenedDoc = structuredClone(store.doc()!); visual(); flush();
  fireEvent.wheel(screen.getByLabelText("Visual editor photographs"), { deltaY: -300, clientX: 400, clientY: 300 }); flush();
  expect(camera().scale).toBeGreaterThan(0.38);
  await store.openProject("C:\\fit.pcbre"); flush(); expect(camera().scale).toBeCloseTo(0.38, 10);
});
it("applies an explicit navigation request after hidden layout instead of overwriting it with the initial fit", () => {
  rect = new DOMRect(); addPhotos();
  const request = { token: 1, left: 100, top: 100, right: 200, bottom: 200 };
  render(() => <VisualCanvas store={store} selected={null} select={() => {}} active opacityDraft={null} tool={null} flipX={false} flipY={false} focusBox={() => request} onToolEnd={() => {}} onPrompt={() => {}} />);
  rect = new DOMRect(0, 0, 800, 600); resize([], {} as ResizeObserver); flush();
  expect(150 * camera().scale + camera().x).toBeCloseTo(400, 8);
  expect(150 * camera().scale + camera().y).toBeCloseTo(300, 8);
});
