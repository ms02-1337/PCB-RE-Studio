import type { KPin } from "../../bridge/kicad";
import type { Point } from "../placement/projectDoc";
import type { VisualPcb } from "../visual/model";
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
