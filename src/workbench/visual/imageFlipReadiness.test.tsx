import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createPlacementStore } from "../placement/store";
import { SEED_TYPES, type ProjectDoc } from "../placement/projectDoc";
import { assetRead } from "../../bridge/project";
import { prepareImage, readImageTile, type ImageProgress, type ImagePyramid } from "../../bridge/imageTiles";
import { VisualPanel } from "./VisualPanel";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false }));
vi.mock("../../bridge/project", async original => ({ ...await original<object>(), assetRead: vi.fn() }));
vi.mock("../../bridge/imageTiles", async original => ({ ...await original<object>(), prepareImage: vi.fn(), readImageTile: vi.fn() }));
const deferred = <T,>() => { let resolve!: (value: T) => void, reject!: (error: Error) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const bitmap = () => ({ width: 512, height: 512, close: vi.fn() }) as unknown as ImageBitmap;
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
let store: ReturnType<typeof createPlacementStore>, frames: Map<number, FrameRequestCallback>, frameId: number;
let bytes: ReturnType<typeof deferred<ArrayBuffer>>, decode: ReturnType<typeof deferred<ImageBitmap>>, preparation: ReturnType<typeof deferred<ImagePyramid>>;
let progress: (value: ImageProgress) => void;
const meta = { width: 27168, height: 37408, tileSize: 512, levels: 8 };
beforeEach(async () => {
  localStorage.clear(); frames = new Map(); frameId = 0;
  bytes = deferred(); decode = deferred(); preparation = deferred();
  vi.mocked(assetRead).mockReset().mockReturnValue(bytes.promise);
  vi.mocked(prepareImage).mockReset().mockImplementation((_hash, onProgress) => { progress = onProgress; return preparation.promise; });
  vi.mocked(readImageTile).mockReset().mockResolvedValue(new ArrayBuffer(8));
  vi.stubGlobal("createImageBitmap", vi.fn(() => decode.promise));
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { const id = ++frameId; frames.set(id, cb); return id; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
  const ctx = new Proxy({}, { get: (_, key) => () => key === "measureText" ? { width: 100 } : undefined, set: () => true }) as CanvasRenderingContext2D;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx);
  const doc: ProjectDoc = { schemaVersion: 1, name: "Flip readiness", createdAt: "t", updatedAt: "t", types: SEED_TYPES, boards: [], components: [], assets: {} };
  store = createPlacementStore({ openProject: async () => ({ doc, assets: {}, path: "C:\\flip.pcbre" }), save: vi.fn() });
  await store.openProject("C:\\flip.pcbre"); store.configureAutosave({ enabled: false, delayMs: 2000 });
});
afterEach(() => { cleanup(); store.dispose(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function flush() { const batch = [...frames.values()]; frames.clear(); for (const cb of batch) cb(0); }
async function paint() { for (let i = 0; i < 6; i++) { await settle(); flush(); } }
function open(large = false) {
  store.visual.addImage(store.visual.activePcb()!.id, { hash: "a".repeat(64), size: 8, name: "photo.png" }, "Photo", large ? meta.width : 512, large ? meta.height : 512);
  render(() => <VisualPanel store={store} active />); fireEvent.click(screen.getByText("Flip"));
  return { horizontal: screen.getByRole("checkbox", { name: "Horizontal" }) as HTMLInputElement, vertical: screen.getByRole("checkbox", { name: "Vertical" }) as HTMLInputElement };
}
it("blocks both axes during source reading/decoding, then enables automatically after a rendered frame", async () => {
  const { horizontal, vertical } = open(), before = JSON.stringify(store.doc()), state = store.saveState();
  expect(horizontal.disabled).toBe(true); expect(vertical.disabled).toBe(true);
  fireEvent.change(horizontal, { target: { checked: true } }); fireEvent.change(vertical, { target: { checked: true } });
  expect(horizontal.checked).toBe(false); expect(vertical.checked).toBe(false);
  expect(JSON.stringify(store.doc())).toBe(before); expect(store.saveState()).toBe(state);
  bytes.resolve(new ArrayBuffer(8)); await settle(); flush();
  expect(horizontal.disabled).toBe(true);
  decode.resolve(bitmap()); await settle();
  expect(horizontal.disabled).toBe(true); // decoding alone does not establish a presented image
  flush(); expect(horizontal.disabled).toBe(true); flush();
  expect(horizontal.disabled).toBe(false); expect(vertical.disabled).toBe(false);
  fireEvent.click(horizontal); expect(store.visual.activePcb()!.images[0].flipH).toBe(true);
  store.undo(); expect(JSON.stringify(store.doc())).toBe(before);
  expect(assetRead).toHaveBeenCalledOnce(); expect(createImageBitmap).toHaveBeenCalledOnce();
});
it("restores the controlled checkbox when an alignment warning is cancelled", async () => {
  const { horizontal } = open();
  store.visual.updateImageTransform(store.visual.activePcb()!.images[0].id, { warp: { a: 1, b: 0.1, c: 0, d: 1 } });
  bytes.resolve(new ArrayBuffer(8)); decode.resolve(bitmap()); await paint();
  const before = JSON.stringify(store.doc()), confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  fireEvent.click(horizontal);
  expect(confirm).toHaveBeenCalledOnce(); expect(horizontal.checked).toBe(false); expect(JSON.stringify(store.doc())).toBe(before);
});
it("allows hidden photographs to flip without starting a native preparation", () => {
  const { horizontal } = open(true);
  store.visual.updateImage(store.visual.activePcb()!.images[0].id, { visible: false });
  expect(horizontal.disabled).toBe(false); fireEvent.click(horizontal);
  expect(store.visual.activePcb()!.images[0].flipH).toBe(true);
});
it("waits for preparation and a fresh final overview after an in-flight preview is invalidated", async () => {
  const { horizontal, vertical } = open(true), previewRead = deferred<ArrayBuffer>(), finalRead = deferred<ArrayBuffer>();
  vi.mocked(readImageTile).mockReturnValueOnce(previewRead.promise).mockReturnValue(finalRead.promise);
  const decoded: ImageBitmap[] = [];
  vi.mocked(createImageBitmap).mockImplementation(async () => { const b = bitmap(); decoded.push(b); return b; });
  progress({ phase: "preview", completed: 1, total: 1 }); await paint();
  expect(readImageTile).toHaveBeenCalledOnce(); expect(horizontal.disabled).toBe(true);
  preparation.resolve(meta); await paint();
  expect(horizontal.disabled).toBe(true); expect(vertical.disabled).toBe(true);
  previewRead.resolve(new ArrayBuffer(8)); await paint();
  expect(decoded[0].close).toHaveBeenCalledOnce();
  expect(vi.mocked(readImageTile).mock.calls.filter(([, level, x, y]) => level === meta.levels - 1 && x === 0 && y === 0)).toHaveLength(2);
  expect(horizontal.disabled).toBe(true);
  finalRead.resolve(new ArrayBuffer(8)); await paint();
  expect(horizontal.disabled).toBe(false); expect(vertical.disabled).toBe(false);
  fireEvent.click(horizontal); await paint();
  expect(store.visual.activePcb()!.images[0].flipH).toBe(true);
  expect(prepareImage).toHaveBeenCalledOnce(); expect(assetRead).not.toHaveBeenCalled();
});
it("disables flips again when zoom requests detail and restores them without another zoom", async () => {
  const { horizontal } = open(true);
  vi.mocked(createImageBitmap).mockImplementation(async () => bitmap());
  preparation.resolve(meta); await paint(); expect(horizontal.disabled).toBe(false);
  const detail = deferred<ArrayBuffer>(); vi.mocked(readImageTile).mockReturnValue(detail.promise);
  fireEvent.wheel(screen.getByLabelText("Visual editor photographs"), { deltaY: -3000, clientX: 500, clientY: 200 });
  flush(); expect(horizontal.disabled).toBe(true);
  const before = JSON.stringify(store.doc()); fireEvent.change(horizontal, { target: { checked: true } });
  expect(horizontal.checked).toBe(false); expect(JSON.stringify(store.doc())).toBe(before);
  detail.resolve(new ArrayBuffer(8)); await paint(); expect(horizontal.disabled).toBe(false);
});
it("does not inherit ready IDs when a canvas is remounted while its source is pending", async () => {
  const { horizontal } = open(); bytes.resolve(new ArrayBuffer(8)); decode.resolve(bitmap()); await paint();
  expect(horizontal.disabled).toBe(false); cleanup();
  bytes = deferred(); vi.mocked(assetRead).mockReturnValue(bytes.promise);
  render(() => <VisualPanel store={store} active />); fireEvent.click(screen.getByText("Flip"));
  expect((screen.getByRole("checkbox", { name: "Horizontal" }) as HTMLInputElement).disabled).toBe(true);
});
it("allows a settled rendered preview during background preparation and guards its final-detail handoff", async () => {
  const { horizontal } = open(true), detail = deferred<ArrayBuffer>();
  vi.mocked(createImageBitmap).mockImplementation(async () => bitmap());
  vi.mocked(readImageTile).mockResolvedValueOnce(new ArrayBuffer(8)).mockReturnValue(detail.promise);
  progress({ phase: "preview", completed: 1, total: 1 }); await paint();
  expect(horizontal.disabled).toBe(false);
  fireEvent.click(horizontal); await paint(); expect(store.visual.activePcb()!.images[0].flipH).toBe(true);
  preparation.resolve(meta); await settle();
  expect(horizontal.disabled).toBe(true); // revoke synchronously, before requesting replacement pixels
  await paint(); expect(horizontal.disabled).toBe(true);
  detail.resolve(new ArrayBuffer(8)); await paint(); expect(horizontal.disabled).toBe(false);
});
