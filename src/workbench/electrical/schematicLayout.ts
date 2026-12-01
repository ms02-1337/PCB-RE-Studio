import type { KGraphic } from "../../bridge/kicad";
import type { Point } from "../placement/projectDoc";
import type { ElectricalComponent, SchematicUnit } from "./model";
import { graphicBoundsPoints } from "./graphicGeometry";
import { symbolPins } from "./schematicGeometry";

export const schematicFontFamily = '"Segoe UI", system-ui, sans-serif';
let textContext: OffscreenCanvasRenderingContext2D | null | undefined;

function textBounds(
  text: string,
  height: number,
  width = height,
): SymbolBounds {
  if (textContext === undefined)
    textContext =
      typeof OffscreenCanvas === "undefined"
        ? null
        : new OffscreenCanvas(1, 1).getContext("2d");
  if (textContext) {
    // Measure above raster hinting sizes, then scale back to schematic units.
    textContext.font = `${height * 100}px ${schematicFontFamily}`;
    const m = textContext.measureText(text),
      scale = width / height;
    return {
      minX: (-m.actualBoundingBoxLeft * scale) / 100,
      minY: -m.actualBoundingBoxAscent / 100,
      maxX: (m.actualBoundingBoxRight * scale) / 100,
      maxY: m.actualBoundingBoxDescent / 100,
    };
  }
  // Headless/older webviews lack OffscreenCanvas. Use a conservative em box.
  return {
    minX: 0,
    minY: -height,
    maxX: Array.from(text).length * width,
    maxY: height * 0.3,
  };
}

export function unitReference(
  component: ElectricalComponent,
  unit: number,
): string {
  const count = new Set(
    component.definition.symbol?.units
      .filter((s) => s.unit > 0)
      .map((s) => s.unit),
  ).size;
  return `${component.reference}${count > 1 ? ` / ${unit}` : ""}`;
}

export interface SymbolBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function boundsOf(points: Point[]): SymbolBounds {
  if (!points.length) return { minX: -1, minY: -1, maxX: 1, maxY: 1 };
  return points.reduce(
    (b, p) => ({
      minX: Math.min(b.minX, p.x),
      minY: Math.min(b.minY, p.y),
      maxX: Math.max(b.maxX, p.x),
      maxY: Math.max(b.maxY, p.y),
    }),
    { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity },
  );
}

export function boundsCorners(b: SymbolBounds): Point[] {
  return [
    { x: b.minX, y: b.minY },
    { x: b.maxX, y: b.minY },
    { x: b.maxX, y: b.maxY },
    { x: b.minX, y: b.maxY },
  ];
}

export function genericSymbolRect(component: ElectricalComponent) {
  return {
    x: -7.46,
    y: -7,
    width: 17,
    height: Math.max(12, component.terminals.length * 2.54 + 2),
  };
}

export function unitGraphics(
  component: ElectricalComponent,
  unit: number,
  bodyStyle = 1,
): KGraphic[] {
  return (
    component.definition.symbol?.units
      .filter(
        (s) =>
          (s.unit === unit || s.unit === 0) &&
          (s.bodyStyle === 0 || s.bodyStyle === bodyStyle),
      )
      .flatMap((s) => s.graphics) ?? []
  );
}

function symbolBodyPoints(
  component: ElectricalComponent,
  unit: number,
  bodyStyle = 1,
): Point[] {
  const points = unitGraphics(component, unit, bodyStyle).flatMap((g) => {
    if (g.kind !== "text")
      return graphicBoundsPoints({ ...g, width: Math.max(0.12, g.width) }).map(
        (p) => ({ x: p.x, y: -p.y }),
      );
    const origin = g.points[0];
    if (!origin || !g.text) return [];
    const angle = (-(g.rotation ?? 0) * Math.PI) / 180;
    return boundsCorners(
      textBounds(g.text, g.fontSize?.height ?? 1.5, g.fontSize?.width ?? 1.5),
    ).map((p) => ({
      x: origin.x + p.x * Math.cos(angle) - p.y * Math.sin(angle),
      y: -origin.y + p.x * Math.sin(angle) + p.y * Math.cos(angle),
    }));
  });
  if (!component.definition.symbol) {
    const r = genericSymbolRect(component);
    points.push(
      { x: r.x - 0.125, y: r.y - 0.125 },
      { x: r.x + r.width + 0.125, y: r.y + r.height + 0.125 },
    );
  }
  return points;
}

export function symbolBodyBounds(
  component: ElectricalComponent,
  unit: number,
  bodyStyle = 1,
): SymbolBounds {
  const points = symbolBodyPoints(component, unit, bodyStyle);
  return points.length
    ? boundsOf(points)
    : symbolBounds(component, unit, bodyStyle);
}

export function symbolBounds(
  component: ElectricalComponent,
  unit: number,
  bodyStyle = 1,
): SymbolBounds {
  const points = symbolBodyPoints(component, unit, bodyStyle);
  for (const pin of symbolPins(component, unit, bodyStyle)) {
    const a = (pin.rotation * Math.PI) / 180;
    points.push(
      { x: pin.x - 0.8, y: -pin.y - 0.8 },
      { x: pin.x + 0.8, y: -pin.y + 0.8 },
      {
        x: pin.x + Math.cos(a) * pin.length - 0.1,
        y: -pin.y - Math.sin(a) * pin.length - 0.1,
      },
      ...boundsCorners(
        textBounds(
          `${pin.number} ${pin.name}${pin.hidden ? " (hidden)" : ""}`,
          1.3,
        ),
      ).map((p) => ({ x: pin.x + 0.7 + p.x, y: -pin.y - 0.7 + p.y })),
      {
        x: pin.x + Math.cos(a) * pin.length + 0.1,
        y: -pin.y - Math.sin(a) * pin.length + 0.1,
      },
    );
  }
  const b = boundsOf(points),
    padding = 1;
  return {
    minX: b.minX - padding,
    minY: b.minY - padding,
    maxX: b.maxX + padding,
    maxY: b.maxY + padding,
  };
}

/** Local SVG coordinates (y down), transformed exactly like the symbol group. */
export function rotatedSymbolBounds(
  bounds: SymbolBounds,
  unit: SchematicUnit,
): SymbolBounds {
  const angle = (unit.rotation * Math.PI) / 180;
  return boundsOf(
    boundsCorners(bounds).map((p) => {
      const x = unit.flip ? -p.x : p.x;
      return {
        x: x * Math.cos(angle) - p.y * Math.sin(angle),
        y: x * Math.sin(angle) + p.y * Math.cos(angle),
      };
    }),
  );
}

export function symbolLabelLayout(
  bounds: SymbolBounds,
  unit: SchematicUnit,
  hasValue: boolean,
  bodyBounds = bounds,
) {
  const b = rotatedSymbolBounds(bounds, unit);
  const body = rotatedSymbolBounds(bodyBounds, unit);
  const valueY = b.minY - 1.2;
  return {
    x: (body.minX + body.maxX) / 2,
    referenceY: valueY - (hasValue ? 2.8 : 0),
    valueY,
  };
}

export function schematicUnitBounds(
  component: ElectricalComponent,
  unit: SchematicUnit,
): SymbolBounds {
  const bounds = symbolBounds(component, unit.unit, unit.bodyStyle ?? 1),
    b = rotatedSymbolBounds(bounds, unit),
    labels = symbolLabelLayout(
      bounds,
      unit,
      !!component.value,
      symbolBodyBounds(component, unit.unit, unit.bodyStyle ?? 1),
    );
  const reference = textBounds(unitReference(component, unit.unit), 2),
    value = textBounds(component.value, 1.6),
    referenceWidth = reference.maxX - reference.minX,
    valueWidth = value.maxX - value.minX,
    labelWidth = Math.max(referenceWidth, valueWidth);
  return {
    minX: unit.x + Math.min(b.minX, labels.x - labelWidth / 2),
    maxX: unit.x + Math.max(b.maxX, labels.x + labelWidth / 2),
    minY: unit.y + Math.min(b.minY, labels.referenceY - 2),
    maxY: unit.y + b.maxY,
  };
}
