import type { KPad, KPoint, KGraphic } from "../../bridge/kicad";
const transform = (p: KPad, v: KPoint) => {
  const a = (p.rotation * Math.PI) / 180;
  return {
    x: p.x + v.x * Math.cos(a) - v.y * Math.sin(a),
    y: p.y + v.x * Math.sin(a) + v.y * Math.cos(a),
  };
};
function rounded(w: number, h: number, r: number): KPoint[] {
  const pts: KPoint[] = [];
  for (let corner = 0; corner < 4; corner++)
    for (let i = 0; i <= 24; i++) {
      const a = (corner * Math.PI) / 2 + (i * Math.PI) / 48;
      pts.push({
        x: (corner === 0 || corner === 3 ? w - r : -w + r) + r * Math.cos(a),
        y: (corner < 2 ? h - r : -h + r) + r * Math.sin(a),
      });
    }
  return pts;
}
function primitive(g: KGraphic): KPoint[][] {
  const a = g.points[0],
    b = g.points[1];
  if (!a) return [];
  if (
    g.kind === "arc" ||
    g.kind === "bezier" ||
    ((g.kind === "circle" || g.kind === "rect" || g.kind === "polyline") &&
      !g.fill)
  )
    throw new Error("Unsupported custom electrical primitive");
  if (g.kind === "circle" && b) {
    const r = Math.hypot(b.x - a.x, b.y - a.y) + g.width / 2;
    return [
      Array.from({ length: 128 }, (_, i) => ({
        x: a.x + r * Math.cos((i * Math.PI) / 64),
        y: a.y + r * Math.sin((i * Math.PI) / 64),
      })),
    ];
  }
  if (g.kind === "rect" && b)
    return [[a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }]];
  if (g.kind === "polyline" && g.fill) return [g.points];
  const result: KPoint[][] = [];
  for (let i = 1; i < g.points.length; i++) {
    const v = g.points[i - 1],
      w = g.points[i],
      angle = Math.atan2(w.y - v.y, w.x - v.x),
      len = Math.hypot(w.x - v.x, w.y - v.y),
      radius = g.width / 2;
    result.push(
      rounded(len / 2 + radius, radius, radius).map((p) => ({
        x: (v.x + w.x) / 2 + p.x * Math.cos(angle) - p.y * Math.sin(angle),
        y: (v.y + w.y) / 2 + p.x * Math.sin(angle) + p.y * Math.cos(angle),
      })),
    );
  }
  return result;
}
export function padContours(p: KPad): KPoint[][] {
  const w = p.width / 2,
    h = p.height / 2;
  let contours: KPoint[][];
  if (p.shape === "custom") {
    // KiCad's default anchor is the pad's own rect (a zero-radius circle
    // would erase the base copper entirely); schematicExport agrees.
    const anchor =
      (p as KPad & { anchor?: "circle" | "rect" }).anchor ?? "rect";
    const base: KPad = { ...p, shape: anchor, x: 0, y: 0, rotation: 0 };
    contours = [
      ...padContours(base),
      ...(p.primitives ?? []).flatMap(primitive),
    ];
  } else if (p.shape === "rect")
    contours = [
      [
        { x: -w, y: -h },
        { x: w, y: -h },
        { x: w, y: h },
        { x: -w, y: h },
      ],
    ];
  else if (p.shape === "trapezoid")
    throw new Error("Unsupported trapezoid pad geometry");
  else if (p.shape === "circle")
    contours = [
      Array.from({ length: 128 }, (_, i) => ({
        x: w * Math.cos((i * Math.PI) / 64),
        y: h * Math.sin((i * Math.PI) / 64),
      })),
    ];
  else
    contours = [
      rounded(
        w,
        h,
        p.shape === "oval"
          ? Math.min(w, h)
          : Math.min(w, h) * 2 * (p.roundrectRatio ?? 0.25),
      ),
    ];
  return contours.map((pts) => pts.map((v) => transform(p, v)));
}
export function padOutline(p: KPad): KPoint[] {
  return padContours(p)[0] ?? [];
}
export function padHole(p: KPad): KPoint[] {
  if (!p.drill) return [];
  const d = p.drill;
  return rounded(
    d.width / 2,
    d.height / 2,
    Math.min(d.width, d.height) / 2,
  ).map((v) => transform(p, { x: v.x + d.x, y: v.y + d.y }));
}
export function polygonContains(p: KPoint, pts: KPoint[]) {
  let yes = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i],
      b = pts[j];
    if (
      a.y > p.y !== b.y > p.y &&
      p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x
    )
      yes = !yes;
  }
  return yes;
}
export function padCopperContains(pad: KPad, p: KPoint) {
  return (
    padContours(pad).some((pts) => polygonContains(p, pts)) &&
    !polygonContains(p, padHole(pad))
  );
}
