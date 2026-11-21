import type { ImagePyramid } from "../../bridge/imageTiles";
import { readImageTile } from "../../bridge/imageTiles";
import type { Point } from "../placement/projectDoc";
import type { VisualImage } from "./model";
import { sourceToWorld, worldToSource, visualCropRect, worldFootprint } from "./transform";

export const TILE_CACHE_BYTES = 96 * 1024 * 1024;
export const TILE_CONCURRENCY = 4;
export const needsImageTiles = (width: number, height: number) => width * height > 16 * 1024 * 1024 || Math.max(width, height) > 8192;
export interface Tile { hash: string; level: number; x: number; y: number }
export const tileKey = (t: Tile) => `${t.hash}:${t.level}:${t.x}:${t.y}`;
export interface SourceTile extends Tile { sx: number; sy: number; sw: number; sh: number }

/** Visible source rectangle through the same inverse used by tools, including deskew. */
export function planImageTiles(image: VisualImage, meta: ImagePyramid, worldCorners: Point[], scale: number, ratio: number): SourceTile[] {
  // Clip to the photograph before inversion: a perspective horizon outside
  // the image must not invalidate an otherwise perfectly visible viewport.
  let polygon = worldFootprint(image);
  const bounds = { left: Math.min(...worldCorners.map(p => p.x)), right: Math.max(...worldCorners.map(p => p.x)), top: Math.min(...worldCorners.map(p => p.y)), bottom: Math.max(...worldCorners.map(p => p.y)) };
  for (const [axis, boundary, direction] of [["x", bounds.left, 1], ["x", bounds.right, -1], ["y", bounds.top, 1], ["y", bounds.bottom, -1]] as const) {
    const clipped: Point[] = [];
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i], b = polygon[(i + 1) % polygon.length];
      const insideA = (a[axis] - boundary) * direction >= 0, insideB = (b[axis] - boundary) * direction >= 0;
      if (insideA) clipped.push(a);
      if (insideA !== insideB) { const t = (boundary - a[axis]) / (b[axis] - a[axis]); clipped.push({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) }); }
    }
    polygon = clipped;
  }
  if (!polygon.length) return [];
  const source = polygon.map(p => worldToSource(image, p));
  if (source.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return [];
  const crop = visualCropRect(image);
  const left = Math.max(0, crop.x, Math.min(...source.map(p => p.x)));
  const top = Math.max(0, crop.y, Math.min(...source.map(p => p.y)));
  const right = Math.min(meta.width, crop.x + crop.w, Math.max(...source.map(p => p.x)));
  const bottom = Math.min(meta.height, crop.y + crop.h, Math.max(...source.map(p => p.y)));
  if (right <= left || bottom <= top) return [];
  let magnification = 0;
  for (const p of [...source, { x: (left + right) / 2, y: (top + bottom) / 2 }]) {
    const o = sourceToWorld(image, p), a = sourceToWorld(image, { x: p.x + 1, y: p.y }), b = sourceToWorld(image, { x: p.x, y: p.y + 1 });
    magnification = Math.max(magnification, Math.hypot(a.x - o.x, a.y - o.y), Math.hypot(b.x - o.x, b.y - o.y));
  }
  let level = Math.max(0, Math.min(meta.levels - 1, Math.floor(Math.log2(1 / Math.max(1e-12, magnification * scale * ratio)))));
  // Extremely skewed transforms cannot enqueue unbounded native tile reads.
  const count = (l: number) => {
    const span = meta.tileSize * 2 ** l;
    return (Math.ceil(right / span) - Math.floor(left / span)) * (Math.ceil(bottom / span) - Math.floor(top / span));
  };
  while (level < meta.levels - 1 && count(level) > 96) level++;
  const span = meta.tileSize * 2 ** level;
  const result: SourceTile[] = [];
  for (let y = Math.floor(top / span); y < Math.ceil(bottom / span); y++)
    for (let x = Math.floor(left / span); x < Math.ceil(right / span); x++)
      result.push({ hash: image.assetHash, level, x, y, sx: x * span, sy: y * span, sw: Math.min(span, meta.width - x * span), sh: Math.min(span, meta.height - y * span) });
  // Center-first requests fill the user's focus before the edges.
  return result.sort((a, b) => Math.hypot(a.sx + a.sw / 2 - (left + right) / 2, a.sy + a.sh / 2 - (top + bottom) / 2) - Math.hypot(b.sx + b.sw / 2 - (left + right) / 2, b.sy + b.sh / 2 - (top + bottom) / 2));
}

/** One renderer-owned LRU across photographs; stale requests never repopulate it. */
export function createImageTileCache(redraw: () => void, error: (message: string) => void,
  load = async (t: Tile) => createImageBitmap(new Blob([await readImageTile(t.hash, t.level, t.x, t.y)])),
  budget = TILE_CACHE_BYTES) {
  const cache = new Map<string, ImageBitmap>();
  const pending = new Set<string>();
  const failed = new Set<string>();
  const revisions = new Map<string, number>();
  let wanted = new Map<string, Tile>();
  let bytes = 0, disposed = false, generation = 0;
  const get = (t: Tile) => {
    const key = tileKey(t), bitmap = cache.get(key);
    if (bitmap) { cache.delete(key); cache.set(key, bitmap); }
    return bitmap;
  };
  const pump = () => {
    if (disposed) return;
    for (const [key, t] of wanted) {
      if (pending.size >= TILE_CONCURRENCY) break;
      if (cache.has(key) || pending.has(key) || failed.has(key)) continue;
      const requestGeneration = generation;
      const revision = revisions.get(key) ?? 0;
      pending.add(key);
      void load(t).then(bitmap => {
        if (disposed || requestGeneration !== generation || revision !== (revisions.get(key) ?? 0) || !wanted.has(key)) { bitmap.close(); return; }
        const cost = bitmap.width * bitmap.height * 4;
        if (cost > budget) { bitmap.close(); return; }
        while (bytes + cost > budget && cache.size) {
          const oldest = cache.keys().next().value!; const old = cache.get(oldest)!;
          bytes -= old.width * old.height * 4; old.close(); cache.delete(oldest);
        }
        cache.set(key, bitmap); bytes += cost; redraw();
      }).catch(failure => {
        if (!disposed && requestGeneration === generation && revision === (revisions.get(key) ?? 0) && wanted.has(key)) { failed.add(key); error(failure instanceof Error ? failure.message : "A photograph tile could not be loaded."); }
      }).finally(() => {
        pending.delete(key); pump();
        // A stale completion may be the last in-flight tile. Notify even
        // when no bitmap was inserted, so loading controls cannot stay stuck.
        if (!disposed) redraw();
      });
    }
  };
  return {
    get,
    isLoading(hash: string) { return [...pending].some(key => key.startsWith(`${hash}:`)); },
    hasFailure(hash: string) { return [...failed].some(key => key.startsWith(`${hash}:`)); },
    invalidate(t: Tile) {
      const key = tileKey(t), bitmap = cache.get(key);
      // A preview read may still be decoding when final tiles are published.
      // Its late result/error must not replace or poison the final overview.
      revisions.set(key, (revisions.get(key) ?? 0) + 1);
      failed.delete(key);
      if (bitmap) { bytes -= bitmap.width * bitmap.height * 4; bitmap.close(); cache.delete(key); }
    },
    request(tiles: Tile[]) {
      if (!tiles.length) { this.clear(); return; }
      // The working set must fit the cache, otherwise evicted wanted tiles
      // would be fetched forever. Priority order is supplied by the renderer.
      const next = new Map<string, Tile>();
      const limit = Math.max(1, Math.floor(budget / (512 * 512 * 4)));
      for (const tile of tiles) { next.set(tileKey(tile), tile); if (next.size >= limit) break; }
      wanted = next; pump();
    },
    retry() { failed.clear(); pump(); },
    clear() { generation++; wanted.clear(); failed.clear(); revisions.clear(); for (const bitmap of cache.values()) bitmap.close(); cache.clear(); bytes = 0; },
    dispose() { disposed = true; this.clear(); },
    stats: () => ({ bytes, pending: pending.size, size: cache.size }),
  };
}
