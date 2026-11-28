import type { KPad } from "../../bridge/kicad";
import type { ElectricalComponent } from "./model";
import type { Point } from "../placement/projectDoc";
import { padLocalGeometry } from "./padLocalGeometry";

interface Geometry {
  contours: Point[][];
  hole: Point[];
  center: Point;
}
// Retain only geometry, never terminal/net objects. Limit poses per live pad.
const cache = new WeakMap<
  KPad,
  { definition: string; poses: Map<string, Geometry> }
>();
export function padWorldGeometry(
  pad: KPad,
  c: ElectricalComponent,
  px: number,
): Geometry {
  const definition = JSON.stringify(pad);
  let entry = cache.get(pad);
  if (!entry || entry.definition !== definition) {
    entry = { definition, poses: new Map() };
    cache.set(pad, entry);
  }
  const key = JSON.stringify([
    c.x,
    c.y,
    c.rotation,
    c.scale,
    Boolean(c.flip),
    px,
  ]);
  const prior = entry.poses.get(key);
  if (prior) return prior;
  const a = (c.rotation * Math.PI) / 180,
    s = c.scale * px,
    cos = Math.cos(a),
    sin = Math.sin(a);
  const transform = (p: Point): Point => {
    const x = c.flip ? -p.x : p.x;
    return {
      x: c.x + (x * cos - p.y * sin) * s,
      y: c.y + (x * sin + p.y * cos) * s,
    };
  };
  const geometry = {
    contours: padLocalGeometry(pad)
      .contours.filter((contour) => contour.length >= 3)
      .map((contour) => {
        const points = contour.map(transform);
        return [...points, points[0]];
      }),
    hole: padLocalGeometry(pad).hole.map(transform),
    center: transform(pad),
  };
  if (entry.poses.size >= 8)
    entry.poses.delete(entry.poses.keys().next().value!);
  entry.poses.set(key, geometry);
  return geometry;
}
