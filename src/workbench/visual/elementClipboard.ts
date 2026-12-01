// Element clipboard for the Visual Editor. Ctrl+C copies the selected
// electrical elements — components, traces, vias and zones — as ONE group;
// Ctrl+V rides that group on the cursor as a translucent ghost until a click
// places it, the way the Board Mapping paste does. Photographs are never
// copied: a pasted element is a document mutation of the electrical overlay,
// not a picture import.
//
// Pure data and geometry plus a small controller. The canvas owns the
// gestures (keys, pointer, menu) and the ComponentEditor owns the commit, so
// a paste runs through the same reconciliation as placing or drawing: stale
// anchors dropped, NC contacts asked, distinct nets joined only through the
// merge dialog, one undo entry.

import { createEffect, createSignal, on } from "solid-js";
import type { ElectricalComponent } from "../electrical/model";
import {
  componentWorldBounds,
  drawFootprint,
  ensureSchematic,
  padPoint,
  terminalNumbers,
} from "../electrical/domain";
import type { Point } from "../placement/projectDoc";
import { visualId, type CopperTrace, type CopperVia, type CopperZone, type VisualPcb } from "./model";
import { geometryEditDraft } from "./netEdits";
import { drawTraceDraft, drawZoneDraft } from "./copperHandles";

/** What the canvas selection holds, as `onSelectionChange` reports it. */
export interface ElementSelection {
  componentIds: readonly string[];
  copperIds: readonly string[];
  /** `${componentId}:${terminal}` keys: a picked pad brings its component. */
  padIds: readonly string[];
}

/** The copied group. Snapshots of the sources' own fields; library
 * definitions stay shared like everywhere else in the document. */
export interface ElementClipboard {
  components: ElectricalComponent[];
  traces: CopperTrace[];
  vias: CopperVia[];
  zones: CopperZone[];
  /** Centre of the group's bounding box in the source PCB's world px: the
   * point that rides the cursor. */
  anchor: Point;
}

/** Copies as they land on a board: fresh ids, unlocked, no nets. */
export interface PlacedElements {
  components: ElectricalComponent[];
  traces: CopperTrace[];
  vias: CopperVia[];
  zones: CopperZone[];
}

export const elementCount = (group: ElementClipboard | PlacedElements): number =>
  group.components.length + group.traces.length + group.vias.length + group.zones.length;

/** Where Duplicate lands the group relative to where it was copied from:
 * the same nudge as the Board Mapping duplicate and the former paste. */
export const DUPLICATE_OFFSET: Point = { x: 12, y: 12 };

/** Deep copy of the selected electrical elements of `pcb`, or null when the
 * selection holds nothing copyable (empty, photographs only, stale ids). */
export function copyElements(pcb: VisualPcb, selection: ElementSelection): ElementClipboard | null {
  const componentIds = new Set(selection.componentIds);
  for (const key of selection.padIds) componentIds.add(key.slice(0, key.lastIndexOf(":")));
  const components = (pcb.components ?? [])
    .filter((c) => componentIds.has(c.id))
    .map((c) => ({ ...c, terminals: c.terminals.map((t) => ({ ...t })) }));
  const copperIds = new Set(selection.copperIds);
  const pick = <T extends { id: string }>(list: T[] | undefined, copy: (e: T) => T): T[] =>
    (list ?? []).filter((e) => copperIds.has(e.id)).map(copy);
  const traces = pick(pcb.traces, (t) => ({
    ...t,
    points: t.points.map((p) => ({ ...p })),
    ...(t.startPad ? { startPad: { ...t.startPad } } : {}),
    ...(t.endPad ? { endPad: { ...t.endPad } } : {}),
  }));
  const vias = pick(pcb.vias, (v) => ({ ...v }));
  const zones = pick(pcb.zones, (z) => ({ ...z, points: z.points.map((p) => ({ ...p })) }));
  if (!components.length && !traces.length && !vias.length && !zones.length) return null;
  return { components, traces, vias, zones, anchor: groupCentre(components, traces, vias, zones, pcb.pxPerMm ?? 1) };
}

/** Centre of the group's bounding box: footprint extents for components,
 * the copper band for traces, the diameter for vias, the vertices for zones. */
export function groupCentre(
  components: ElectricalComponent[],
  traces: CopperTrace[],
  vias: CopperVia[],
  zones: CopperZone[],
  pxPerMm: number,
): Point {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  const add = (x0: number, y0: number, x1: number, y1: number) => {
    left = Math.min(left, x0); top = Math.min(top, y0);
    right = Math.max(right, x1); bottom = Math.max(bottom, y1);
  };
  for (const c of components) {
    const b = componentWorldBounds(c, pxPerMm);
    if (b) add(b.minX, b.minY, b.maxX, b.maxY);
  }
  for (const t of traces) for (const p of t.points) add(p.x - t.width / 2, p.y - t.width / 2, p.x + t.width / 2, p.y + t.width / 2);
  for (const v of vias) add(v.x - v.diameter / 2, v.y - v.diameter / 2, v.x + v.diameter / 2, v.y + v.diameter / 2);
  for (const z of zones) for (const p of z.points) add(p.x, p.y, p.x, p.y);
  return { x: (left + right) / 2, y: (top + bottom) / 2 };
}

/** Layer fallbacks for a board: its active copper layer, and the layer a
 * component without a matching one is placed on. */
export interface LayerFallbacks {
  active: string;
  placement: string;
}

function nextReference(prefix: string, taken: Set<string>): string {
  let n = 1;
  while (taken.has((prefix + n).toLowerCase())) n++;
  taken.add((prefix + n).toLowerCase());
  return prefix + n;
}

/** The copies of `clipboard` as they land on `target` with the group's
 * anchor at `at`, turned `turns` quarter-turns clockwise about it (the same
 * y-down convention as component rotation). Copies are fresh elements:
 * unlocked, no marking link, no nets — components regenerate their terminals
 * from the definition (NC pins kept) and copper starts unassigned, so a
 * paste never silently joins the source's nets. A trace endpoint anchored
 * to a copied component follows the copy's pad; an anchor to anything else
 * is dropped (the point stays). Layers survive when `target` has them. */
export function instantiate(
  clipboard: ElementClipboard,
  target: VisualPcb,
  at: Point,
  turns: number,
  layers: LayerFallbacks,
): PlacedElements {
  const quarter = ((Math.trunc(turns) % 4) + 4) % 4;
  const cos = [1, 0, -1, 0][quarter], sin = [0, 1, 0, -1][quarter];
  const { anchor } = clipboard;
  const map = (p: Point): Point => ({
    x: at.x + (p.x - anchor.x) * cos - (p.y - anchor.y) * sin,
    y: at.y + (p.x - anchor.x) * sin + (p.y - anchor.y) * cos,
  });
  const px = target.pxPerMm ?? 1;
  const layerFor = (id: string, fallback: string) => (target.layers.includes(id) ? id : fallback);
  const taken = new Set((target.components ?? []).map((c) => c.reference.toLowerCase()));
  const bySource = new Map<string, ElectricalComponent>();
  const components = clipboard.components.map((source) => {
    const clone: ElectricalComponent = {
      ...source,
      ...map(source),
      id: visualId(),
      reference: nextReference(source.definition.referencePrefix || "U", taken),
      layerId: layerFor(source.layerId, layers.placement),
      rotation: (source.rotation + quarter * 90) % 360,
      terminals: terminalNumbers(source.definition).map((number) => ({
        number,
        ...(source.definition.ncPins?.includes(number) ? { nc: true } : {}),
      })),
    };
    delete clone.markingId;
    delete clone.locked;
    bySource.set(source.id, clone);
    return clone;
  });
  /** The anchor for a copied endpoint, or undefined when it must go: the
   * component was not copied, the pad is gone, or the source anchor was
   * already stale (its point no longer sat on the pad). */
  const reAnchor = (source: CopperTrace, index: number, points: Point[]): CopperTrace["startPad"] => {
    const anchor = index === 0 ? source.startPad : source.endPad;
    if (!anchor) return undefined;
    const origin = clipboard.components.find((c) => c.id === anchor.componentId);
    const pad = origin?.definition.footprint.pads.find((p) => p.number === anchor.terminal);
    if (!origin || !pad) return undefined;
    const home = padPoint(origin, pad, px);
    if (Math.hypot(source.points[index].x - home.x, source.points[index].y - home.y) > 1e-4) return undefined;
    const clone = bySource.get(origin.id)!;
    points[index] = padPoint(clone, pad, px);
    return { componentId: clone.id, terminal: anchor.terminal };
  };
  const traces = clipboard.traces.map((source) => {
    const points = source.points.map(map);
    const trace: CopperTrace = {
      id: visualId(),
      layerId: layerFor(source.layerId, layers.active),
      points,
      width: source.width,
      ...(source.comment ? { comment: source.comment } : {}),
    };
    const start = reAnchor(source, 0, points);
    if (start) trace.startPad = start;
    const end = reAnchor(source, source.points.length - 1, points);
    if (end) trace.endPad = end;
    return trace;
  });
  const vias = clipboard.vias.map((source) => ({
    id: visualId(),
    ...map(source),
    diameter: source.diameter,
    drill: source.drill,
    ...(source.comment ? { comment: source.comment } : {}),
  }));
  const zones = clipboard.zones.map((source) => ({
    id: visualId(),
    layerId: layerFor(source.layerId, layers.active),
    points: source.points.map(map),
    ...(source.comment ? { comment: source.comment } : {}),
    ...(source.flip ? { flip: true } : {}),
  }));
  return { components, traces, vias, zones };
}

/** The seeds a commit of these copies reconciles: every copied terminal and
 * copper element. */
export const seedsOf = (copies: PlacedElements): string[] => [
  ...copies.components.flatMap((c) => c.terminals.map((t) => `${c.id}:${t.number}`)),
  ...copies.traces.map((e) => e.id),
  ...copies.vias.map((e) => e.id),
  ...copies.zones.map((e) => e.id),
];

/** The board with `copies` added: an edit draft of `pcb` (shared immutable
 * geometry and library snapshots) with the copies appended and schematic
 * units created for the new components, as placement does. */
export function boardWith(pcb: VisualPcb, copies: PlacedElements): VisualPcb {
  const next = geometryEditDraft(pcb);
  next.components = [...(next.components ?? []), ...copies.components];
  next.traces = [...(next.traces ?? []), ...copies.traces];
  next.vias = [...(next.vias ?? []), ...copies.vias];
  next.zones = [...(next.zones ?? []), ...copies.zones];
  ensureSchematic(next);
  return next;
}

/** Draws pending copies in the editor's draft language: the placement
 * ghost's translucent footprints, the trace and zone drafts' white dashed
 * outline with black casing, vias in the same casing. Read on any photo and
 * never mistaken for committed copper's black-and-white unassigned pair. */
export function drawGhost(
  ctx: CanvasRenderingContext2D,
  copies: PlacedElements,
  scale: number,
  pxPerMm: number,
  showLabels: boolean,
): void {
  ctx.save();
  for (const z of copies.zones) drawZoneDraft(ctx, z.points, [], scale);
  for (const t of copies.traces) drawTraceDraft(ctx, t.points, t.width, scale);
  for (const v of copies.vias) {
    const ring = (radius: number) => {
      ctx.beginPath();
      ctx.arc(v.x, v.y, radius, 0, Math.PI * 2);
      ctx.strokeStyle = "#000000";
      ctx.lineWidth = 3.5 / scale;
      ctx.stroke();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.5 / scale;
      ctx.stroke();
    };
    ctx.setLineDash([6 / scale, 6 / scale]);
    ring(v.diameter / 2);
    ctx.setLineDash([]);
    ring(v.drill / 2);
  }
  ctx.globalAlpha = 0.55;
  for (const c of copies.components)
    drawFootprint(ctx, c, pxPerMm, "#ffcd11", undefined, false, undefined, showLabels, true, undefined, {
      viewScale: scale,
    });
  ctx.restore();
}

export interface ElementClipboardController {
  /** True while a paste ghost rides the cursor. */
  active: () => boolean;
  /** True when Ctrl+V would arm a ghost: a copy exists for this project. */
  canPaste: () => boolean;
  /** Copies the selection; returns how many elements, 0 for nothing. The
   * copy stays usable after the sources are deleted or undone. */
  copy: (selection: ElementSelection) => number;
  /** Arms the ghost with its anchor at `at` (default: wherever the cursor
   * last was, else over the source). False without a copy. */
  arm: (at?: Point) => boolean;
  move: (p: Point) => void;
  /** Turns the ghost a quarter-turn clockwise about its anchor. */
  rotate: () => boolean;
  /** Places the ghost where it stands: the copies are built against the
   * board as it is now and committed as one edit. Null when nothing is
   * armed. */
  place: () => PlacedElements | null;
  /** Copies the selection and lands the copies at once, `offset` from where
   * they were copied. Null when nothing is copyable. */
  duplicate: (selection: ElementSelection, offset?: Point) => PlacedElements | null;
  cancel: () => void;
  draw: (ctx: CanvasRenderingContext2D, scale: number, showLabels: boolean) => void;
}

export function createElementClipboard(deps: {
  pcb: () => VisualPcb | undefined;
  session: () => number;
  activeLayer: () => string;
  placementLayer: (target: VisualPcb) => string;
  /** Applies the copies to the board: `next` is the whole proposed PCB,
   * `seeds` what the copies touch. Runs the editors' reconciliation. */
  commit: (next: VisualPcb, seeds: string[]) => void;
  changed: () => void;
}): ElementClipboardController {
  let clipboard: ElementClipboard | null = null, clipboardSession = -1;
  let at: Point | null = null, turns = 0, cursor: Point | null = null;
  const [placed, setPlaced] = createSignal<PlacedElements | null>(null);
  /** The copy, dropped when the project changed since it was made: a copy
   * never crosses projects. */
  const current = () => {
    if (clipboard && clipboardSession !== deps.session()) clipboard = null;
    return clipboard;
  };
  const layers = () => {
    const pcb = deps.pcb();
    return pcb ? { active: deps.activeLayer(), placement: deps.placementLayer(pcb) } : null;
  };
  const refresh = () => {
    const source = current(), pcb = deps.pcb(), fallbacks = layers();
    setPlaced(source && at && pcb && fallbacks ? instantiate(source, pcb, at, turns, fallbacks) : null);
  };
  const cancel = () => {
    if (!placed()) return;
    at = null;
    setPlaced(null);
    deps.changed();
  };
  // A ghost belongs to the board and the project it was armed in: switching
  // to another PCB or project ends it. A same-id document update (an undo, a
  // concurrent commit) leaves it alone — place() instantiates against the
  // board as it is then, so the copies still come out right.
  createEffect(
    on(
      () => deps.pcb()?.id,
      (id, previous) => {
        if (id !== previous) cancel();
      },
    ),
  );
  createEffect(on(deps.session, cancel));
  const apply = (pcb: VisualPcb, copies: PlacedElements) => {
    deps.commit(boardWith(pcb, copies), seedsOf(copies));
    return copies;
  };
  return {
    active: () => placed() !== null,
    canPaste: () => current() !== null && Boolean(deps.pcb()),
    copy(selection) {
      const pcb = deps.pcb();
      const copied = pcb ? copyElements(pcb, selection) : null;
      if (!copied) return 0;
      clipboard = copied;
      clipboardSession = deps.session();
      return elementCount(copied);
    },
    arm(point) {
      const source = current(), pcb = deps.pcb(), fallbacks = layers();
      if (!source || !pcb || !fallbacks) return false;
      cursor = point ?? cursor ?? source.anchor;
      at = cursor;
      turns = 0;
      setPlaced(instantiate(source, pcb, at, turns, fallbacks));
      deps.changed();
      return true;
    },
    move(p) {
      if (!placed()) return;
      cursor = p;
      at = p;
      refresh();
      deps.changed();
    },
    rotate() {
      if (!placed()) return false;
      turns = (turns + 1) % 4;
      refresh();
      deps.changed();
      return true;
    },
    place() {
      const source = current(), pcb = deps.pcb(), fallbacks = layers();
      const target = at, quarter = turns;
      if (!placed() || !source || !target || !pcb || !fallbacks) return null;
      cancel();
      return apply(pcb, instantiate(source, pcb, target, quarter, fallbacks));
    },
    duplicate(selection, offset = DUPLICATE_OFFSET) {
      const pcb = deps.pcb(), fallbacks = layers();
      const copied = pcb ? copyElements(pcb, selection) : null;
      if (!pcb || !fallbacks || !copied) return null;
      clipboard = copied;
      clipboardSession = deps.session();
      return apply(pcb, instantiate(copied, pcb, { x: copied.anchor.x + offset.x, y: copied.anchor.y + offset.y }, 0, fallbacks));
    },
    cancel,
    draw(ctx, scale, showLabels) {
      const preview = placed(), pcb = deps.pcb();
      if (preview && pcb) drawGhost(ctx, preview, scale, pcb.pxPerMm ?? 1, showLabels);
    },
  };
}
