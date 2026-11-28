import type { KPad } from "../../bridge/kicad";
import { padContours, padHole } from "./padGeometry";
const cache = new WeakMap<
  KPad,
  {
    key: string;
    contours: ReturnType<typeof padContours>;
    hole: ReturnType<typeof padHole>;
  }
>();
/** Internal read-only geometry shared by drawing and contact preparation. */
export function padLocalGeometry(pad: KPad) {
  const key = JSON.stringify(pad);
  let entry = cache.get(pad);
  if (!entry || entry.key !== key) {
    entry = { key, contours: padContours(pad), hole: padHole(pad) };
    cache.set(pad, entry);
  }
  return entry;
}
