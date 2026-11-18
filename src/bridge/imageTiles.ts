import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { ProjectBridgeError } from "./project";

export interface ImageInfo { width: number; height: number }
export interface ImagePyramid extends ImageInfo { tileSize: number; levels: number }
export interface ImageProgress { completed: number; total: number; phase: string }
async function call<T>(command: string, args: Record<string, unknown>): Promise<T> {
  if (!isTauri()) throw new ProjectBridgeError("preview_unavailable", "Photographs require the desktop app.");
  try { return await invoke<T>(command, args); }
  catch (error) {
    const value = error as { code?: string; message?: string; detail?: string };
    throw new ProjectBridgeError(value?.code ?? "image_error", value?.message ?? "The photograph could not be loaded.", value?.detail);
  }
}
export const assetImageInfo = (hash: string) => call<ImageInfo>("asset_image_info", { hash });
export const assetExists = (hash: string) => call<boolean>("asset_exists", { hash });
export function prepareImage(hash: string, progress: (value: ImageProgress) => void, signal: AbortSignal): Promise<ImagePyramid> {
  if (signal.aborted) return Promise.reject(new DOMException("Cancelled", "AbortError"));
  const jobId = crypto.randomUUID();
  const channel = new Channel<ImageProgress>();
  channel.onmessage = value => { if (!signal.aborted) progress(value); };
  const cancel = () => { void call("asset_cancel_image", { jobId }).catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  return call<ImagePyramid>("asset_prepare_image", { hash, jobId, progress: channel })
    .finally(() => signal.removeEventListener("abort", cancel));
}
export const readImageTile = (hash: string, level: number, x: number, y: number) =>
  call<ArrayBuffer>("asset_image_tile", { hash, level, x, y });
