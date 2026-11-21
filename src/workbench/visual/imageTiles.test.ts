import { expect, it, vi } from "vitest";
import { createImageTileCache, needsImageTiles, planImageTiles, TILE_CONCURRENCY, type Tile } from "./imageTiles";
import type { VisualImage } from "./model";
import { sourceToWorld } from "./transform";

const image: VisualImage = { id: "i", name: "Gigapixel", assetHash: "a".repeat(64), width: 27168, height: 37408, x: 0, y: 0, flipH: false, flipV: false, visible: true, opacity: 1, locked: false };
const meta = { width: image.width, height: image.height, tileSize: 512, levels: 8 };
const rectangle = (x: number, y: number, w: number, h: number) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
it("uses native detail only for the viewport, with bounded work at overview", () => {
  expect(needsImageTiles(image.width, image.height)).toBe(true);
  expect(needsImageTiles(1000, 1000)).toBe(false);
  const detail = planImageTiles(image, meta, rectangle(13000, 18000, 1000, 800), 1, 1);
  expect(detail.length).toBeLessThanOrEqual(9); expect(detail.every(t => t.level === 0)).toBe(true);
  expect(detail.every(t => t.sx + t.sw > 13000 && t.sy + t.sh > 18000)).toBe(true);
  const overview = planImageTiles(image, meta, rectangle(0, 0, image.width, image.height), .02, 2);
  expect(overview.length).toBeLessThanOrEqual(96); expect(overview.every(t => t.level >= 4)).toBe(true);
  expect(planImageTiles(image, meta, rectangle(-1000, -1000, 100, 100), 1, 1)).toEqual([]);
});
it("resolves source detail through rotation, flips, alignment, crop and perspective", () => {
  const transformed = { ...image, x: -300, y: 500, rotation: 30, flipH: true, scaleX: 1.2, scaleY: .8, warp: { a: 1, b: .1, c: .2, d: 1 }, crop: { x: 1000, y: 2000, w: 20000, h: 30000 }, perspective: { a: 1, b: 0, c: 0, d: 0, e: 1, f: 0, g: .000001, h: .000001 } };
  const source = rectangle(10000, 12000, 500, 500);
  const plan = planImageTiles(transformed, meta, source.map(p => sourceToWorld(transformed, p)), 1, 1);
  expect(plan.length).toBeGreaterThan(0);
  expect(plan.every(t => t.level === 0 && t.sx < 11000 && t.sy < 13000 && t.sx + t.sw > 9500 && t.sy + t.sh > 11500)).toBe(true);
});
const bitmap = () => ({ width: 512, height: 512, close: vi.fn() }) as unknown as ImageBitmap;
const tile = (x: number): Tile => ({ hash: image.assetHash, level: 0, x, y: 0 });
const settle = async () => { for (let i = 0; i < 15; i++) await Promise.resolve(); };
it("bounds decoded memory and closes evicted resources", async () => {
  const made: ImageBitmap[] = [];
  const load = vi.fn(async () => { const b = bitmap(); made.push(b); return b; });
  const cache = createImageTileCache(vi.fn(), vi.fn(), load, 2 * 512 * 512 * 4);
  // Move the viewport instead of requesting more simultaneous detail than the budget.
  for (let x = 0; x < 8; x++) { cache.request([tile(x)]); await settle(); }
  expect(cache.stats().bytes).toBeLessThanOrEqual(2 * 512 * 512 * 4);
  expect(made.filter(b => vi.mocked(b.close).mock.calls.length)).toHaveLength(6);
  cache.dispose(); expect(made.every(b => vi.mocked(b.close).mock.calls.length === 1)).toBe(true);
});
it("bounds concurrency, drops stale completions and never repopulates after disposal", async () => {
  const release: ((b: ImageBitmap) => void)[] = [];
  const load = vi.fn(() => new Promise<ImageBitmap>(resolve => release.push(resolve)));
  const redraw = vi.fn(), cache = createImageTileCache(redraw, vi.fn(), load);
  cache.request(Array.from({ length: 30 }, (_, i) => tile(i)));
  expect(load).toHaveBeenCalledTimes(TILE_CONCURRENCY);
  cache.request([tile(40)]);
  const stale = bitmap(); release[0](stale); await settle();
  expect(stale.close).toHaveBeenCalledOnce(); expect(load).toHaveBeenCalledTimes(TILE_CONCURRENCY + 1);
  cache.dispose(); redraw.mockClear(); const late = bitmap(); release[4](late); await settle();
  expect(late.close).toHaveBeenCalledOnce(); expect(cache.stats().bytes).toBe(0);
  expect(redraw).not.toHaveBeenCalled();
});
it("does not churn when the requested working set is larger than the cache", async () => {
  const load = vi.fn(async () => bitmap());
  const cache = createImageTileCache(vi.fn(), vi.fn(), load, 2 * 512 * 512 * 4);
  cache.request(Array.from({ length: 30 }, (_, i) => tile(i))); await settle();
  expect(load).toHaveBeenCalledTimes(2); expect(cache.stats().pending).toBe(0);
  cache.dispose();
});
it("reports per-asset loading and redraws when the last stale decode drains", async () => {
  let release!: (value: ImageBitmap) => void;
  const redraw = vi.fn(), cache = createImageTileCache(redraw, vi.fn(), () => new Promise(resolve => { release = resolve; }));
  cache.request([tile(0)]);
  expect(cache.isLoading(image.assetHash)).toBe(true); expect(cache.isLoading("b".repeat(64))).toBe(false);
  cache.request([]); // outstanding decoding still owns a resource until it settles
  expect(cache.isLoading(image.assetHash)).toBe(true);
  const stale = bitmap(); release(stale); await settle();
  expect(stale.close).toHaveBeenCalledOnce(); expect(cache.isLoading(image.assetHash)).toBe(false);
  expect(redraw).toHaveBeenCalledOnce(); expect(cache.stats().size).toBe(0);
  cache.dispose();
});
it("scopes failed tiles to their asset and clears that state on retry", async () => {
  const load = vi.fn().mockRejectedValueOnce(new Error("decode failed")).mockResolvedValue(bitmap());
  const cache = createImageTileCache(vi.fn(), vi.fn(), load);
  cache.request([tile(0)]); await settle();
  expect(cache.hasFailure(image.assetHash)).toBe(true); expect(cache.hasFailure("b".repeat(64))).toBe(false);
  cache.retry(); await settle();
  expect(cache.hasFailure(image.assetHash)).toBe(false); expect(cache.isLoading(image.assetHash)).toBe(false);
  cache.dispose();
});
it.each(["success", "error"])("invalidates an in-flight preview %s when final detail becomes available", async outcome => {
  const releases: Array<{ resolve: (bitmap: ImageBitmap) => void; reject: (error: Error) => void }> = [];
  const load = vi.fn(() => new Promise<ImageBitmap>((resolve, reject) => { releases.push({ resolve, reject }); }));
  const error = vi.fn(), cache = createImageTileCache(vi.fn(), error, load);
  cache.request([tile(0)]); cache.invalidate(tile(0));
  const preview = bitmap();
  if (outcome === "success") releases[0].resolve(preview); else releases[0].reject(new Error("old preview failed"));
  await settle();
  expect(cache.get(tile(0))).toBeUndefined(); expect(load).toHaveBeenCalledTimes(2);
  expect(cache.isLoading(image.assetHash)).toBe(true); expect(cache.hasFailure(image.assetHash)).toBe(false);
  expect(error).not.toHaveBeenCalled();
  if (outcome === "success") expect(preview.close).toHaveBeenCalledOnce();
  const final = bitmap(); releases[1].resolve(final); await settle();
  expect(cache.get(tile(0))).toBe(final); expect(cache.isLoading(image.assetHash)).toBe(false);
  cache.dispose(); expect(final.close).toHaveBeenCalledOnce();
});
