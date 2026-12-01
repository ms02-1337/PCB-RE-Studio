import { padCopperContains } from "./padGeometry";
import { symbolFillMode, symbolGraphicsForRender } from "./symbolAppearance";
import { padLocalGeometry } from "./padLocalGeometry";
import { arcGeometry, graphicBoundsPoints } from "./graphicGeometry";
import { COPPER_BORDER, COPPER_BORDER_PX, SELECTED_BORDER, SELECTED_BORDER_PX } from "../visual/copperAppearance";
import type { Point } from "../placement/projectDoc";
import type { VisualPcb } from "../visual/model";
import { visualId } from "../visual/model";
import type { ElectricalComponent, SchematicDocument, WireAnchor } from "./model";
import type { ComponentDefinition, KFootprint, KGraphic } from "../../bridge/kicad";

/** KiCad field placeholders (e.g. "${REFERENCE}") and the fp_text reference
 * stub convention ("REF**"/"REF*") are substituted per placement: never
 * painted literally and never part of the footprint extents. */
export function isPlaceholderText(g: KGraphic): boolean {
  return (
    g.kind === "text" &&
    ((g.text?.includes("${") ?? false) ||
      /^REF\*+$/.test((g.text ?? "").trim()))
  );
}
export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}
const contourPaths=new WeakMap<Point[],Path2D>();
function contourPath(points:Point[]):Path2D|undefined {
  if(typeof Path2D==="undefined"||!points.length)return;
  let path=contourPaths.get(points);
  if(!path){path=new Path2D();path.moveTo(points[0].x,points[0].y);for(let i=1;i<points.length;i++)path.lineTo(points[i].x,points[i].y);path.closePath();contourPaths.set(points,path);}
  return path;
}
/** Axis-aligned limit of the drawn footprint geometry (graphics anchors plus pad extents), in local units. */
export function footprintBounds(fp: KFootprint): Bounds | undefined {
  const points: Point[] = [];
  for (const g of fp.graphics) {
    // Text is annotation, not body: reference/value anchors routinely sit
    // far outside the courtyard (generators offset them), so extents come
    // from drawn geometry and pads only.
    if (g.kind === "text") continue;
    points.push(...graphicBoundsPoints(g));
  }
  for (const pad of fp.pads) {
    const r = Math.hypot(pad.width, pad.height) / 2;
    points.push({ x: pad.x - r, y: pad.y - r }, { x: pad.x + r, y: pad.y + r });
  }
  if (!points.length) return undefined;
  return {
    minX: Math.min(...points.map((p) => p.x)),
    minY: Math.min(...points.map((p) => p.y)),
    maxX: Math.max(...points.map((p) => p.x)),
    maxY: Math.max(...points.map((p) => p.y)),
  };
}
export function padPoint(
  c: ElectricalComponent,
  p: Point,
  pxPerMm: number,
): Point {
  const a = (c.rotation * Math.PI) / 180,
    s = c.scale * pxPerMm,
    // Flipped (back-side) components mirror local X before rotation; the
    // same term appears in localPoint, drawFootprint and
    // componentWorldBounds so pads, hit tests and copper contact agree.
    x = c.flip ? -p.x : p.x;
  return {
    x: c.x + (x * Math.cos(a) - p.y * Math.sin(a)) * s,
    y: c.y + (x * Math.sin(a) + p.y * Math.cos(a)) * s,
  };
}
export function localPoint(
  c: ElectricalComponent,
  p: Point,
  pxPerMm: number,
): Point {
  const a = (-c.rotation * Math.PI) / 180,
    s = c.scale * pxPerMm,
    x = (p.x - c.x) / s,
    y = (p.y - c.y) / s,
    rx = x * Math.cos(a) - y * Math.sin(a),
    ry = x * Math.sin(a) + y * Math.cos(a);
  return { x: c.flip ? -rx : rx, y: ry };
}
export const padContains = padCopperContains;
export function terminalNumbers(d: ComponentDefinition) {
  return [
    ...new Set(
      d.footprint.pads
        .filter((p) => p.type !== "np_thru_hole" && !(p.drill && !p.plated))
        .map((p) => p.number)
        .filter(Boolean),
    ),
  ];
}
export function createInstance(
  pcb: VisualPcb,
  d: ComponentDefinition,
  p: Point,
  layerId: string,
  sharedDefinition = false,
): ElectricalComponent {
  let n = 1;
  const prefix = d.referencePrefix || "U";
  const references=new Set(pcb.components?.map(c=>c.reference.toLowerCase()));
  while (references.has((prefix+n).toLowerCase())) n++;
  return {
    id: visualId(),
    definition: sharedDefinition ? d : structuredClone(d),
    reference: prefix + n,
    value: d.value,
    partName: d.partName,
    x: p.x,
    y: p.y,
    layerId,
    rotation: 0,
    scale: 1,
    terminals: terminalNumbers(d).map((number) => ({
      number,
      ...(d.ncPins?.includes(number) ? { nc: true } : {}),
    })),
  };
}
export function ensureSchematic(pcb: VisualPcb) {
  pcb.schematic ??= { units: [], wires: [], labels: [] };
  const placed=new Set(pcb.schematic.units.map(u=>`${u.componentId}:${u.unit}`));
  for (const c of pcb.components ?? []) {
    const units = [
      ...new Set(
        c.definition.symbol?.units
          .filter((u) => u.bodyStyle <= 1 && u.unit > 0)
          .map((u) => u.unit) ?? [1],
      ),
    ];
    for (const unit of units)
      if (
        !placed.has(`${c.id}:${unit}`)
      ) {
        const n = pcb.schematic.units.length;
        pcb.schematic.units.push({
          id: visualId(),
          componentId: c.id,
          unit,
          x: 30 + (n % 5) * 50,
          y: 30 + Math.floor(n / 5) * 50,
          rotation: 0,
        });
        placed.add(`${c.id}:${unit}`);
      }
  }
}
export function mapReplacement(c: ElectricalComponent, d: ComponentDefinition) {
  const numbers = terminalNumbers(d);
  return {
    ...c,
    definition: structuredClone(d),
    terminals: numbers.map((number) => {
      const existing = c.terminals.find((t) => t.number === number);
      if (existing) {
        if (d.ncPins?.includes(number)) {
          return { ...existing, nc: true, netId: undefined };
        }
        return existing;
      }
      return {
        number,
        ...(d.ncPins?.includes(number) ? { nc: true } : {}),
      };
    }),
  };
}
export function drawGraphics(
  ctx: CanvasRenderingContext2D,
  graphics: KGraphic[],
  showText = true,
  labelsOpacity?: number,
  symbolBackground?: string,
) {
  const orderedGraphics = symbolBackground === undefined
    ? graphics
    : symbolGraphicsForRender(graphics);
  for (const g of orderedGraphics) {
    if (isPlaceholderText(g)) continue;
    if (g.kind === "text" && (!showText || (labelsOpacity !== undefined && labelsOpacity <= 0))) continue;
    ctx.lineWidth = g.width || 0.15;
    ctx.beginPath();
    const a = g.points[0],
      b = g.points[1];
    if (!a) continue;
    if (g.kind === "text") {
      ctx.save();
      if (labelsOpacity !== undefined) ctx.globalAlpha = labelsOpacity;
      ctx.font = "1px sans-serif";
      ctx.fillText(g.text ?? "", a.x, a.y);
      ctx.restore();
      continue;
    }
    if (g.kind === "circle" && b)
      ctx.arc(a.x, a.y, Math.hypot(b.x - a.x, b.y - a.y), 0, Math.PI * 2);
    else if (g.kind === "rect" && b) ctx.rect(a.x, a.y, b.x - a.x, b.y - a.y);
    else if (g.kind === "arc" && arcGeometry(g.points)) {
      const arc = arcGeometry(g.points)!;
      ctx.arc(arc.x, arc.y, arc.radius, arc.start, arc.end, arc.ccw);
    }
    else if (g.kind === "bezier" && g.points.length === 4) {
      const [, b, c, d] = g.points;
      ctx.moveTo(a.x, a.y);
      ctx.bezierCurveTo(b.x, b.y, c.x, c.y, d.x, d.y);
    }
    else {
      ctx.moveTo(a.x, a.y);
      for (const p of g.points.slice(1)) ctx.lineTo(p.x, p.y);
    }
    const fillMode = symbolBackground === undefined
      ? g.fillMode ?? (g.fill ? "outline" : "none")
      : symbolFillMode(g);
    if (fillMode !== "none") {
      const foreground = ctx.fillStyle;
      if (fillMode === "background" && symbolBackground !== undefined)
        ctx.fillStyle = symbolBackground;
      ctx.fill();
      ctx.fillStyle = foreground;
    }
    ctx.stroke();
  }
}
export function drawFootprint(
  ctx: CanvasRenderingContext2D,
  c: ElectricalComponent,
  px: number,
  color: string,
  highlightPads?: Set<string>,
  dimmed?: boolean,
  padColors?: Map<string, string> | Record<string, string> | ((padNumber: string) => string | undefined),
  showLabels = true,
  unassignedPadStyle = false,
  layerId?: string,
  appearance?: {
    viewScale: number;
    selected?: boolean;
    selectedPads?: Set<string>;
    opacity?: number;
    labelsOpacity?: number;
  },
) {
  const showBody = layerId === undefined || c.layerId === layerId;
  const compOp = appearance?.opacity ?? 1;
  const refOp = appearance?.labelsOpacity ?? 1;
  if (compOp <= 0 && refOp <= 0) return;
  ctx.save();
  if (dimmed) ctx.globalAlpha *= 0.25;
  if (appearance?.opacity !== undefined) ctx.globalAlpha *= appearance.opacity;
  ctx.translate(c.x, c.y);
  ctx.rotate((c.rotation * Math.PI) / 180);
  // T·R·F·S — the exact padPoint mapping: flip mirrors local X between
  // rotation and scale so geometry lands where padPoint says it does.
  ctx.scale((c.flip ? -c.scale : c.scale) * px, c.scale * px);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  if (showBody && compOp > 0) drawGraphics(ctx, c.definition.footprint.graphics, showLabels, appearance?.labelsOpacity);
  for (const p of c.definition.footprint.pads) {
    if (!showBody && !(p.plated && p.drill)) continue;
    if (compOp <= 0) continue;
    ctx.save();
    const isPadHl = highlightPads?.has(p.number);
    const isPadSelected = appearance?.selected || appearance?.selectedPads?.has(p.number);
    const {hole,contours} = padLocalGeometry(p);
    if (hole.length) {
      ctx.beginPath();
      ctx.rect(-1e6, -1e6, 2e6, 2e6);
      ctx.moveTo(hole[0].x, hole[0].y);
      for (const q of hole.slice(1)) ctx.lineTo(q.x, q.y);
      ctx.closePath();
      ctx.clip("evenodd");
    }
    if (isPadHl || isPadSelected) {
      ctx.globalAlpha = 1;
    }
    const netFill =
      typeof padColors === "function"
        ? padColors(p.number)
        : padColors instanceof Map
        ? padColors.get(p.number)
        : padColors?.[p.number];
    // Pads without a net never borrow a hue that could pass for one: in
    // editing views they render black with a white border — a pair no net
    // color imitates, and one half always contrasts the background.
    const unassigned = netFill === undefined && unassignedPadStyle;
    ctx.fillStyle = unassigned ? "#000000" : (netFill ?? color);
    const localScale = Math.max(1e-6, Math.abs(c.scale * px * (appearance?.viewScale ?? 1)));
    const borderColor = isPadSelected ? SELECTED_BORDER : isPadHl || unassigned ? "#ffffff" : appearance ? COPPER_BORDER : undefined;
    const borderWidth = isPadSelected
      ? Math.min(SELECTED_BORDER_PX / localScale, Math.min(p.width, p.height) / 4)
      : isPadHl ? 2.5 / localScale
      : unassigned ? 1.5 / localScale
      : Math.min(COPPER_BORDER_PX / localScale, Math.min(p.width, p.height) / 4);
    for (const pts of contours) {
      if (!pts.length) continue;
      const cached=contourPath(pts);
      if(cached){
        ctx.fill(cached);
        if(borderColor){ctx.save();ctx.strokeStyle=borderColor;ctx.lineWidth=borderWidth;ctx.stroke(cached);ctx.restore();}
        continue;
      }
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (const q of pts.slice(1)) ctx.lineTo(q.x, q.y);
      ctx.closePath();
      ctx.fill();
      if (borderColor) {
        ctx.save();
        ctx.strokeStyle = borderColor;
        ctx.lineWidth = borderWidth;
        ctx.stroke();
        ctx.restore();
      }
    }
    ctx.restore();
  }
  const bounds = footprintBounds(c.definition.footprint);
  if (showBody && showLabels && refOp > 0 && c.reference) {
    ctx.save();
    if (appearance?.labelsOpacity !== undefined) ctx.globalAlpha = refOp;
    ctx.font = "1px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    const cx = bounds ? (bounds.minX + bounds.maxX) / 2 : 0,
      ty = bounds ? bounds.minY - 0.25 : -2;
    if (c.flip) {
      ctx.save();
      ctx.translate(-cx, ty);
      ctx.scale(-1, 1);
      ctx.fillText(c.reference, 0, 0);
      ctx.restore();
    } else ctx.fillText(c.reference, cx, ty);
    ctx.restore();
  }
  ctx.restore();
}
/** Drop every schematic anchor whose component+terminal pair the `alive`
 * predicate rejects: wires whose start/end anchor dies are removed, mid-wire
 * `connections` entries are filtered in place, and anchored labels die with
 * their anchor. Shared by component deletion (component gone) and footprint
 * replacement (terminal gone) so every anchor kind is pruned consistently —
 * native save rejects dangling anchors of all three kinds. */
export function pruneSchematicAnchors(
  schematic: SchematicDocument,
  alive: (a: WireAnchor) => boolean,
): void {
  schematic.wires = schematic.wires.filter(
    (w) => (!w.start || alive(w.start)) && (!w.end || alive(w.end)),
  );
  for (const w of schematic.wires)
    if (w.connections) w.connections = w.connections.filter(alive);
  schematic.labels = schematic.labels.filter(
    (l) => !l.anchor || alive(l.anchor),
  );
}
export function replacementBoards(
  pcbs: VisualPcb[],
  ids: string[],
  definition: ComponentDefinition,
): { boards: VisualPcb[]; detached: string[] } {
  const boards = pcbs
      .filter((p) => p.components?.some((c) => ids.includes(c.id)))
      .map((p) => structuredClone(p)),
    detached: string[] = [];
  for (const p of boards) {
    for (const c of p.components ?? []) {
      if (!ids.includes(c.id)) continue;
      const allowed = new Set(terminalNumbers(definition));
      for (const t of c.terminals)
        if (!allowed.has(t.number) && t.netId)
          detached.push(c.reference + "." + t.number);
      Object.assign(c, mapReplacement(c, definition));
    }
    const terminals = new Map(
      (p.components ?? []).map((c) => [
        c.id,
        new Set(c.terminals.map((t) => t.number)),
      ]),
    );
    if (p.schematic) {
      pruneSchematicAnchors(
        p.schematic,
        (a) => terminals.get(a.componentId)?.has(a.terminal) ?? false,
      );
      p.schematic.units = p.schematic.units.filter((u) => {
        const c = p.components?.find((c) => c.id === u.componentId);
        return (
          c &&
          (!c.definition.symbol
            ? u.unit === 1
            : c.definition.symbol.units.some((s) => s.unit === u.unit))
        );
      });
    }
    for (const t of p.traces ?? [])
      for (const key of ["startPad", "endPad"] as const) {
        const a = t[key];
        if (a && !terminals.get(a.componentId)?.has(a.terminal)) delete t[key];
      }
    ensureSchematic(p);
  }
  return { boards, detached };
}
/** Footprint extent boxes closer than this many millimetres count as
 * "very near" even without intersecting. Extent boxes are conservative
 * (graphics anchors plus circumscribed pad extents, not courtyard outlines),
 * so the threshold stays small to avoid flagging legitimate dense layouts. */
export const NEAR_OVERLAP_MM = 0.5;
export interface ComponentProximity {
  a: ElectricalComponent;
  b: ElectricalComponent;
  /** True when the extent boxes intersect; touching counts. */
  overlapping: boolean;
  /** Box separation in millimetres; 0 when overlapping. */
  gapMm: number;
}
/** World-space AABB of a placed component's footprint extents — the same
 * geometry used for body hit-testing, mirrored (flip), rotated, scaled and
 * offset like padPoint. */
export function componentWorldBounds(
  c: ElectricalComponent,
  pxPerMm: number,
): Bounds | undefined {
  const b = footprintBounds(c.definition.footprint);
  if (!b) return undefined;
  const a = (c.rotation * Math.PI) / 180,
    s = c.scale * pxPerMm,
    cos = Math.cos(a) * s,
    sin = Math.sin(a) * s,
    corners = [
      { x: b.minX, y: b.minY },
      { x: b.maxX, y: b.minY },
      { x: b.minX, y: b.maxY },
      { x: b.maxX, y: b.maxY },
    ].map((p) => {
      const x = c.flip ? -p.x : p.x;
      return {
        x: c.x + x * cos - p.y * sin,
        y: c.y + x * sin + p.y * cos,
      };
    });
  return {
    minX: Math.min(...corners.map((p) => p.x)),
    minY: Math.min(...corners.map((p) => p.y)),
    maxX: Math.max(...corners.map((p) => p.x)),
    maxY: Math.max(...corners.map((p) => p.y)),
  };
}
/** Pairs of components whose footprint extent boxes overlap or sit closer
 * than `nearMm`. Same-layer pairs only: front and back components may stack
 * physically. Result order is deterministic so notifications stay stable
 * across redraws. */
export function componentProximities(
  components: ElectricalComponent[],
  pxPerMm: number,
  nearMm = NEAR_OVERLAP_MM,
): ComponentProximity[] {
  const px = pxPerMm > 0 ? pxPerMm : 1,
    near = nearMm * px,
    boxes = components.map((c) => ({
      c,
      box: componentWorldBounds(c, px),
    })),
    result: ComponentProximity[] = [];
  for (let i = 0; i < boxes.length; i++) {
    const first = boxes[i];
    if (!first.box) continue;
    for (let j = i + 1; j < boxes.length; j++) {
      const second = boxes[j];
      if (!second.box || first.c.layerId !== second.c.layerId) continue;
      const dx = Math.max(
          first.box.minX - second.box.maxX,
          second.box.minX - first.box.maxX,
        ),
        dy = Math.max(
          first.box.minY - second.box.maxY,
          second.box.minY - first.box.maxY,
        );
      if (dx > near || dy > near) continue;
      const gapPx = Math.hypot(Math.max(0, dx), Math.max(0, dy));
      if (gapPx > near) continue;
      result.push({
        a: first.c,
        b: second.c,
        overlapping: dx <= 0 && dy <= 0,
        gapMm: gapPx / px,
      });
    }
  }
  return result.sort(
    (x, y) =>
      x.a.reference.localeCompare(y.a.reference) ||
      x.b.reference.localeCompare(y.b.reference),
  );
}
/** Component body selection is deliberately broader than electrical copper hit testing. */
export function componentContains(
  c: ElectricalComponent,
  p: Point,
  px: number,
  layer: string,
): boolean {
  const local = localPoint(c, p, px);
  if (
    c.definition.footprint.pads.some(
      (pad) =>
        (c.layerId === layer || !!(pad.plated && pad.drill)) &&
        padContains(pad, local),
    )
  )
    return true;
  if (c.layerId !== layer) return false;
  const b = footprintBounds(c.definition.footprint);
  return (
    !!b &&
    local.x >= b.minX &&
    local.x <= b.maxX &&
    local.y >= b.minY &&
    local.y <= b.maxY
  );
}
