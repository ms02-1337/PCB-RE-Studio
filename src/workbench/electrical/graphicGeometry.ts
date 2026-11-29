import type { KGraphic, KPoint } from "../../bridge/kicad";

const tau = 2 * Math.PI;
const mod = (a: number) => ((a % tau) + tau) % tau;
export function arcGeometry(points: KPoint[]) {
  const [a, b, c] = points;
  if (!a || !b || !c) return;
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
  if (Math.abs(d) < 1e-10) return;
  const sq = (p: KPoint) => p.x * p.x + p.y * p.y;
  const x =
    (sq(a) * (b.y - c.y) + sq(b) * (c.y - a.y) + sq(c) * (a.y - b.y)) / d;
  const y =
    (sq(a) * (c.x - b.x) + sq(b) * (a.x - c.x) + sq(c) * (b.x - a.x)) / d;
  const start = Math.atan2(a.y - y, a.x - x),
    end = Math.atan2(c.y - y, c.x - x);
  const ccw = mod(Math.atan2(b.y - y, b.x - x) - start) > mod(end - start);
  return {
    x,
    y,
    radius: Math.hypot(a.x - x, a.y - y),
    start,
    end,
    ccw,
    contains: (angle: number) =>
      ccw
        ? mod(start - angle) <= mod(start - end)
        : mod(angle - start) <= mod(end - start),
  };
}

export function graphicBoundsPoints(g: KGraphic): KPoint[] {
  const [a, b] = g.points;
  if (!a || g.kind === "text") return [];
  let points = g.points;
  if (g.kind === "circle" && b) {
    const r = Math.hypot(b.x - a.x, b.y - a.y);
    points = [
      { x: a.x - r, y: a.y - r },
      { x: a.x + r, y: a.y + r },
    ];
  } else if (g.kind === "arc") {
    const arc = arcGeometry(g.points);
    if (arc)
      points = [
        a,
        g.points[2],
        ...[0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]
          .filter(arc.contains)
          .map((t) => ({
            x: arc.x + arc.radius * Math.cos(t),
            y: arc.y + arc.radius * Math.sin(t),
          })),
      ];
  } else if (g.kind === "bezier" && g.points.length === 4) {
    const p = g.points;
    const ts = [0, 1];
    for (const axis of ["x", "y"] as const) {
      const A = -p[0][axis] + 3 * p[1][axis] - 3 * p[2][axis] + p[3][axis];
      const B = 2 * (p[0][axis] - 2 * p[1][axis] + p[2][axis]);
      const C = p[1][axis] - p[0][axis];
      if (Math.abs(A) < 1e-12) {
        if (Math.abs(B) > 1e-12) ts.push(-C / B);
      } else if (B * B - 4 * A * C >= 0) {
        const d = Math.sqrt(B * B - 4 * A * C);
        ts.push((-B + d) / (2 * A), (-B - d) / (2 * A));
      }
    }
    points = ts
      .filter((t) => t >= 0 && t <= 1)
      .map((t) => {
        const u = 1 - t;
        const at = (k: "x" | "y") =>
          u ** 3 * p[0][k] +
          3 * u * u * t * p[1][k] +
          3 * u * t * t * p[2][k] +
          t ** 3 * p[3][k];
        return { x: at("x"), y: at("y") };
      });
  }
  const margin = (g.width || 0.15) / 2;
  return points.flatMap((p) => [
    { x: p.x - margin, y: p.y - margin },
    { x: p.x + margin, y: p.y + margin },
  ]);
}
