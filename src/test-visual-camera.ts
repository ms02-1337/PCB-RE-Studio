import type { VisualImage } from "./workbench/visual/model";
import { worldAabb } from "./workbench/visual/transform";

/** Gesture fixtures express points in their original scale=1, offset=30 view.
 * Project those same world points through the new initial fitted camera.
 * Initial-fit behavior itself is asserted independently in initialCanvasFit. */
export function initialVisualCamera(images: VisualImage[], width: number, height: number) {
  const box = worldAabb(images.filter(image => image.visible && image.opacity > 0));
  const scale = Math.max(0.001, Math.min(100, (width - 40) / Math.max(1, box.right - box.left), (height - 40) / Math.max(1, box.bottom - box.top)));
  const ox = (width - (box.right - box.left) * scale) / 2 - box.left * scale;
  const oy = (height - (box.bottom - box.top) * scale) / 2 - box.top * scale;
  return (x: number, y: number): [number, number] => [(x - 30) * scale + ox, (y - 30) * scale + oy];
}
