import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { createPlacementStore } from "../placement/store";
import { SEED_TYPES, type ProjectDoc } from "../placement/projectDoc";
import { VisualCanvas } from "./VisualCanvas";
import { editorCropPatch, initialEditorFrame } from "./editorCrop";
import { worldFootprint } from "./transform";
const bridge = vi.hoisted(() => ({ prepare: vi.fn(), tile: vi.fn(), original: vi.fn() }));
vi.mock("../../bridge/imageTiles", () => ({ prepareImage: bridge.prepare, readImageTile: bridge.tile, assetImageInfo: vi.fn(), assetExists: vi.fn(async () => true) }));
vi.mock("../../bridge/project", async original => ({ ...await original<object>(), assetRead: bridge.original }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const metadata = { width: 27168, height: 37408, tileSize: 512, levels: 8 };
async function fixture() {
  bridge.prepare.mockReset().mockResolvedValue(metadata); bridge.tile.mockReset().mockResolvedValue(new ArrayBuffer(4)); bridge.original.mockReset();
  const draws = vi.fn(); const made: ImageBitmap[] = [];
  const ops: Array<{ key: PropertyKey; args: unknown[] }> = [];
  const ctx = new Proxy({}, { get: (_, key) => key === "drawImage" ? draws : key === "measureText" ? () => ({ width: 20 }) : (...args: unknown[]) => { ops.push({ key, args }); }, set: () => true });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as CanvasRenderingContext2D);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ x: 0, y: 0, left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, toJSON: () => ({}) });
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => window.setTimeout(() => cb(performance.now()), 0));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => window.clearTimeout(id));
  vi.stubGlobal("createImageBitmap", vi.fn(async () => { const b = { width: 512, height: 512, close: vi.fn() } as unknown as ImageBitmap; made.push(b); return b; }));
  const doc: ProjectDoc = { schemaVersion: 1, name: "Tiles", createdAt: "t", updatedAt: "t", types: SEED_TYPES, boards: [], components: [], assets: {} };
  const store = createPlacementStore({ openProject: async () => ({ doc, assets: {}, path: "C:\\tiles.pcbre" }) });
  store.configureAutosave({ enabled: false }); await store.openProject("C:\\tiles.pcbre");
  store.visual.addImage(store.visual.activePcb()!.id, { hash: "a".repeat(64), size: 485938630, name: "high.jpg" }, "High", metadata.width, metadata.height);
  return { store, draws, made, ops };
}
it("paints bounded tiles in original source coordinates and releases them on teardown", async () => {
  const { store, draws, made } = await fixture();
  try {
    const view = render(() => <VisualCanvas store={store} selected={null} select={() => {}} active tool={null} opacityDraft={null} flipX={false} flipY={false} onToolEnd={() => {}} onPrompt={() => {}} />);
    await waitFor(() => expect(draws).toHaveBeenCalled());
    expect(bridge.prepare).toHaveBeenCalledOnce(); expect(bridge.original).not.toHaveBeenCalled();
    expect(draws.mock.calls.some(args => args.length === 9 && args[3] <= 514 && args[4] <= 514 && args[7] > 512)).toBe(true);
    expect(store.visual.activePcb()!.images[0].width).toBe(metadata.width);
    view.unmount(); expect(made.every(b => vi.mocked(b.close).mock.calls.length === 1)).toBe(true);
  } finally { store.dispose(); }
});
it.each(["preview", "complete"])("invalidates a blank photograph cache when %s arrives after aligned hide/show", async phase => {
  const { store, draws } = await fixture();
  // Exercise the production photograph cache without starting electrical workers.
  store.electrical.enabled = true;
  let resolve!: (value: typeof metadata) => void;
  bridge.prepare.mockImplementation(() => new Promise<typeof metadata>(done => { resolve = done; }));
  try {
    const id=store.visual.activePcb()!.images[0].id;
    store.visual.updateImageTransform(id,{warp:{a:1,b:0.1,c:0.05,d:1}});
    render(() => <VisualCanvas store={store} selected={null} select={() => {}} active tool={null} opacityDraft={null} flipX={false} flipY={false} onToolEnd={() => {}} onPrompt={() => {}} />);
    await waitFor(()=>expect(draws.mock.calls.some(args=>args.length===5)).toBe(true));
    store.visual.updateImage(id,{visible:false});
    store.visual.updateImage(id,{visible:true});
    await waitFor(()=>expect(bridge.prepare).toHaveBeenCalledTimes(2));
    // Let the newly visible photograph cache its still-empty frame first.
    draws.mockClear();
    await waitFor(()=>expect(draws.mock.calls.some(args=>args.length===5)).toBe(true));
    expect(bridge.tile).not.toHaveBeenCalled();
    if(phase==="preview") bridge.prepare.mock.calls[1][1]({phase:"preview",completed:1,total:1});
    else resolve(metadata);
    await waitFor(()=>expect(bridge.tile).toHaveBeenCalled());
    await waitFor(()=>expect(draws.mock.calls.some(args=>args.length===9)).toBe(true));
  } finally { store.dispose(); }
});
it("bleeds opaque tile edges into neighbors and keeps translucent tiles exactly abutted", async () => {
  const { store, draws } = await fixture();
  try {
    const view = render(() => <VisualCanvas store={store} selected={null} select={() => {}} active tool={null} opacityDraft={null} flipX={false} flipY={false} onToolEnd={() => {}} onPrompt={() => {}} />);
    await waitFor(() => expect(draws).toHaveBeenCalled());
    const detail = () => draws.mock.calls.filter(args => args.length === 9);
    // Opaque (default): every tile draw expands one bitmap pixel past its
    // bounds so neighbors overlap and fractional seams cannot open.
    expect(detail().length).toBeGreaterThan(0);
    expect(detail().every(args => args[1] === -1 && args[2] === -1 && args[3] === 514 && args[4] === 514)).toBe(true);
    // Translucent: overlap would double-paint strips at partial alpha, so
    // tiles keep their exact source rectangles.
    const id = store.visual.activePcb()!.images[0].id;
    store.visual.updateImage(id, { opacity: 0.5 });
    draws.mockClear();
    await waitFor(() => expect(draws).toHaveBeenCalled());
    expect(detail().length).toBeGreaterThan(0);
    expect(detail().every(args => args[1] === 0 && args[2] === 0 && args[3] === 512 && args[4] === 512)).toBe(true);
    view.unmount();
  } finally { store.dispose(); }
});
it("cancels preparation when the visual workspace becomes inactive", async () => {
  const { store } = await fixture();
  bridge.prepare.mockImplementation(() => new Promise(() => {}));
  const [active, setActive] = createSignal(true);
  try {
    render(() => <VisualCanvas store={store} selected={null} select={() => {}} active={active()} tool={null} opacityDraft={null} flipX={false} flipY={false} onToolEnd={() => {}} onPrompt={() => {}} />);
    expect(bridge.prepare).toHaveBeenCalledOnce(); const signal = bridge.prepare.mock.calls[0][2] as AbortSignal;
    expect(signal.aborted).toBe(false); setActive(false); expect(signal.aborted).toBe(true);
  } finally { store.dispose(); }
});
it.each([false, true])("clips a gigapixel photograph without decoding its original (perspective=%s)", async perspective => {
  const { store, draws, ops } = await fixture();
  try {
    const id = store.visual.activePcb()!.images[0].id;
    store.visual.updateImageTransform(id, { rotation: 27, ...(perspective ? { perspective: { a: 1, b: 0, c: 0, d: 0, e: 1, f: 0, g: 0.000001, h: 0.000001 } } : {}) });
    const image = store.visual.activePcb()!.images[0];
    store.visual.updateImageTransform(id, editorCropPatch(image, initialEditorFrame(image))!);
    const boundary = worldFootprint(store.visual.activePcb()!.images[0]);
    render(() => <VisualCanvas store={store} selected={null} select={() => {}} active tool={null} opacityDraft={null} flipX={false} flipY={false} onToolEnd={() => {}} onPrompt={() => {}} />);
    await waitFor(() => expect(draws).toHaveBeenCalled());
    const at = ops.findIndex(op => op.key === "moveTo" && op.args[0] === boundary[0].x && op.args[1] === boundary[0].y);
    expect(at).toBeGreaterThanOrEqual(0); expect(ops[at + 5].key).toBe("clip");
    expect(bridge.original).not.toHaveBeenCalled(); expect(bridge.prepare).toHaveBeenCalledOnce();
    expect(draws.mock.calls.every(args => args.length === 9 && args[3] <= 514 && args[4] <= 514)).toBe(true);
  } finally { store.dispose(); }
});
