import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { createPlacementStore } from "../placement/store";
import { SEED_TYPES, type ProjectDoc } from "../placement/projectDoc";
import { VisualCanvas } from "./VisualCanvas";
const bridge = vi.hoisted(() => ({ prepare: vi.fn(), tile: vi.fn(), original: vi.fn() }));
vi.mock("../../bridge/imageTiles", () => ({ prepareImage: bridge.prepare, readImageTile: bridge.tile, assetImageInfo: vi.fn(), assetExists: vi.fn(async () => true) }));
vi.mock("../../bridge/project", async original => ({ ...await original<object>(), assetRead: bridge.original }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const metadata = { width: 27168, height: 37408, tileSize: 512, levels: 8 };
async function fixture() {
  bridge.prepare.mockReset().mockResolvedValue(metadata); bridge.tile.mockReset().mockResolvedValue(new ArrayBuffer(4)); bridge.original.mockReset();
  const draws = vi.fn(); const made: ImageBitmap[] = [];
  const ctx = new Proxy({}, { get: (_, key) => key === "drawImage" ? draws : key === "measureText" ? () => ({ width: 20 }) : () => {}, set: () => true });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as CanvasRenderingContext2D);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ x: 0, y: 0, left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, toJSON: () => ({}) });
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => window.setTimeout(() => cb(performance.now()), 0));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => window.clearTimeout(id));
  vi.stubGlobal("createImageBitmap", vi.fn(async () => { const b = { width: 512, height: 512, close: vi.fn() } as unknown as ImageBitmap; made.push(b); return b; }));
  const doc: ProjectDoc = { schemaVersion: 1, name: "Tiles", createdAt: "t", updatedAt: "t", types: SEED_TYPES, boards: [], components: [], assets: {} };
  const store = createPlacementStore({ openProject: async () => ({ doc, assets: {}, path: "C:\\tiles.pcbre" }) });
  store.configureAutosave({ enabled: false }); await store.openProject("C:\\tiles.pcbre");
  store.visual.addImage(store.visual.activePcb()!.id, { hash: "a".repeat(64), size: 485938630, name: "high.jpg" }, "High", metadata.width, metadata.height);
  return { store, draws, made };
}
it("paints bounded tiles in original source coordinates and releases them on teardown", async () => {
  const { store, draws, made } = await fixture();
  try {
    const view = render(() => <VisualCanvas store={store} selected={null} select={() => {}} active tool={null} opacityDraft={null} flipX={false} flipY={false} onToolEnd={() => {}} onPrompt={() => {}} />);
    await waitFor(() => expect(draws).toHaveBeenCalled());
    expect(bridge.prepare).toHaveBeenCalledOnce(); expect(bridge.original).not.toHaveBeenCalled();
    expect(draws.mock.calls.some(args => args.length === 9 && args[3] <= 512 && args[4] <= 512 && args[7] > 512)).toBe(true);
    expect(store.visual.activePcb()!.images[0].width).toBe(metadata.width);
    view.unmount(); expect(made.every(b => vi.mocked(b.close).mock.calls.length === 1)).toBe(true);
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
