import type { KPin } from "../../bridge/kicad";
import type { Point } from "../placement/projectDoc";
import type { VisualPcb } from "../visual/model";
import { visualId } from "../visual/model";
import { distance, project, copperIndex, queryCopperTree } from "../visual/copper";
import type {
  ElectricalComponent,
  SchematicUnit,
  SchematicWire,
  WireAnchor,
} from "./model";
export function symbolPins(
  c: ElectricalComponent,
  unit: number,
  bodyStyle = 1,
): (KPin & { terminal: string })[] {
  if (!c.definition.symbol)
    return c.terminals.map((t, i) => ({
      number: t.number,
      terminal: t.number,
      name: t.number,
      x: -10,
      y: 5 - i * 2.54,
      rotation: 0,
      length: 2.54,
      electricalType: "passive",
      hidden: false,
    }));
  const pins = c.definition.symbol.units
    .filter(
      (u) =>
        (u.unit === unit || u.unit === 0) &&
        (u.bodyStyle === 0 || u.bodyStyle === bodyStyle),
    )
    .flatMap((u) => u.pins);
  const result = pins.flatMap((pin) => {
    const mapped = Object.entries(c.definition.pinMap)
      .filter(([, num]) => num === pin.number)
      .map(([terminal]) => ({ ...pin, terminal }));
    return mapped.length ? mapped : [{ ...pin, terminal: "" }];
  });
  if (unit === 1)
    for (const t of c.terminals)
      if (!c.definition.pinMap[t.number])
        result.push({
          number: t.number,
          terminal: t.number,
          name: "Unmapped",
          x: -15,
          y: -result.length * 2.54,
          rotation: 0,
          length: 2.54,
          electricalType: "passive",
          hidden: false,
        });
  return result;
}
export function schematicPoint(unit: SchematicUnit, p: Point): Point {
  const r = (unit.rotation * Math.PI) / 180,
    x = unit.flip ? -p.x : p.x,
    y = -p.y;
  return {
    x: unit.x + x * Math.cos(r) - y * Math.sin(r),
    y: unit.y + x * Math.sin(r) + y * Math.cos(r),
  };
}
export function orthogonal(a: Point, b: Point): Point[] {
  return a.x === b.x || a.y === b.y ? [a, b] : [a, { x: b.x, y: a.y }, b];
}
export function resolveAnchorPoint(
  pcb: VisualPcb,
  anchor?: WireAnchor,
): Point | undefined {
  if (!anchor) return;
  const c = pcb.components?.find((c) => c.id === anchor.componentId);
  const unit = pcb.schematic?.units.find(
    (u) =>
      u.componentId === anchor.componentId &&
      (!anchor.unit || u.unit === anchor.unit),
  );
  if (!c || !unit) return;
  const pin = symbolPins(c, unit.unit, unit.bodyStyle ?? 1).find(
    (pin) => pin.terminal === anchor.terminal,
  );
  return pin ? schematicPoint(unit, pin) : undefined;
}
export function resolveWireGeometry(
  pcb: VisualPcb,
  wire: SchematicWire,
): Point[] {
  const points = wire.points.map((p) => ({ ...p })),
    a = resolveAnchorPoint(pcb, wire.start),
    b = resolveAnchorPoint(pcb, wire.end);
  if (a) points[0] = a;
  if (b) points[points.length - 1] = b;
  return points.flatMap((p, i) =>
    i ? orthogonal(points[i - 1], p).slice(1) : [p],
  );
}

/** Preserve mid-wire attachments with explicit branches when their pins move. */
export function reconcileSchematicGeometry(previous: VisualPcb, next: VisualPcb): void {
  if (!next.schematic) return;
  for (const wire of [...next.schematic.wires]) {
    const start = resolveAnchorPoint(next, wire.start), end = resolveAnchorPoint(next, wire.end);
    if ((start && wire.points[0] && distance(start, wire.points[0]) > 1e-6) ||
      (end && wire.points.at(-1) && distance(end, wire.points.at(-1)!) > 1e-6))
      wire.points = resolveWireGeometry(next, wire);
    const keep: WireAnchor[] = [];
    for (const anchor of wire.connections ?? []) {
      const to = resolveAnchorPoint(next, anchor);
      if (!to) continue;
      const candidates = wire.points.slice(1).map((p, i) => project(to, wire.points[i], p));
      if (!candidates.length) continue;
      const join = candidates.reduce((a, b) => distance(to, a) < distance(to, b) ? a : b);
      if (distance(to, join) < 1e-6) { keep.push(anchor); continue; }
      const from = resolveAnchorPoint(previous, anchor) ?? to;
      const oldJoins = wire.points.slice(1).map((p, i) => project(from, wire.points[i], p));
      const origin = oldJoins.reduce((a, b) => distance(from, a) < distance(from, b) ? a : b);
      next.schematic.wires.push({ id: visualId(), points: orthogonal(origin, to), end: { ...anchor }, ...(wire.netId ? { netId: wire.netId } : {}) });
    }
    if (wire.connections) wire.connections = keep;
  }
  // Persist new geometric contacts too: later net edits must follow them
  // without rescanning every unrelated wire for each placement pin.
  const wires = new Map(next.schematic.wires.map(w => [w.id, w]));
  const tree = copperIndex(next, next.schematic.wires.map(w => ({ ...w, width: 0, layerId: "schematic" }))).tree;
  for (const unit of next.schematic.units) {
    const c = next.components?.find(c => c.id === unit.componentId);
    if (!c) continue;
    for (const pin of symbolPins(c, unit.unit, unit.bodyStyle ?? 1).filter(p => p.terminal)) {
      const point = schematicPoint(unit, pin);
      for (const candidate of queryCopperTree(tree, { left: point.x - 1e-6, right: point.x + 1e-6, top: point.y - 1e-6, bottom: point.y + 1e-6 })) {
        const wire = wires.get(candidate.id)!;
        if ([wire.start, wire.end, ...(wire.connections ?? [])].some(a => a?.componentId === c.id && a.terminal === pin.terminal && (!a.unit || a.unit === unit.unit))) continue;
        if (wire.points.slice(1).some((p, i) => distance(point, project(point, wire.points[i], p)) < 1e-6))
          (wire.connections ??= []).push({ componentId: c.id, terminal: pin.terminal, unit: unit.unit });
      }
    }
  }
  for (const label of next.schematic.labels) {
    const point = resolveAnchorPoint(next, label.anchor);
    if (point) Object.assign(label, point);
  }
}
