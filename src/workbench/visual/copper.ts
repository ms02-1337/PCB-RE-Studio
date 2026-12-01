import { padWorldGeometry } from "../electrical/padWorldGeometry";
import { padPoint } from "../electrical/domain";
import { cloneDocument } from "../documentMemory";
import type { Point } from "../placement/projectDoc";
import {
  visualId,
  resizeLayers,
  type VisualPcb,
  type CopperTrace,
  type CopperVia,
} from "./model";

export const distance = (a: Point, b: Point) =>
  Math.hypot(a.x - b.x, a.y - b.y);
export function layerResizePlan(
  pcb: VisualPcb,
  count: number,
  destination?: string,
) {
  if ([...(pcb.components ?? []), ...(pcb.traces ?? []), ...(pcb.zones ?? [])].some(e =>
    e.locked && (count === 1 ? e.layerId !== pcb.layers[0] : pcb.layers.slice(Math.max(1, count - 1), -1).includes(e.layerId)))) return null;
  const next = cloneDocument(pcb);
  resizeLayers(next, count);
  const moved = [...(next.traces ?? []), ...(next.zones ?? [])].filter(
    (e) => !next.layers.includes(e.layerId),
  );
  if (moved.length && (!destination || !next.layers.includes(destination)))
    return null;
  for (const e of moved) e.layerId = destination!;
  // Components live on the outer layers; collapse-to-one keeps the former
  // FRONT as the survivor (model.resizeLayers preserves old[0]), so back-side
  // parts join it exactly like the back photograph merges onto L1. Without
  // this their layerId would dangle and native save would reject the file
  // while the canvas stops hit-testing SMD pads (componentContains is
  // layer-gated).
  for (const c of next.components ?? [])
    if (!next.layers.includes(c.layerId)) c.layerId = next.layers[0];
  const priorNc = new Set(ncContacts(pcb));
  const newNc = ncContacts(next).filter(id => !priorNc.has(id));
  for (const c of next.components ?? []) for (const t of c.terminals)
    if (newNc.includes(`${c.id}:${t.number}`)) t.nc = false;
  const conflictGroups: string[][] = [];
  const seeds = [...moved.filter(e => "width" in e).map(e => e.id),
    ...(next.components ?? []).filter(c => pcb.components?.find(old => old.id === c.id)?.layerId !== c.layerId)
      .flatMap(c => c.terminals.map(t => `${c.id}:${t.number}`))];
  const resolve = createCopperConnectivity(next);
  for (const seed of seeds) {
    const group = resolve([seed]);
    const nets = [
      ...new Set(
        group.map((c) => c.netId).filter((id): id is string => Boolean(id)),
      ),
    ];
    if (nets.length > 1) {
      const joined = new Set(nets);
      for (let i = conflictGroups.length - 1; i >= 0; i--)
        if (conflictGroups[i].some(id => joined.has(id))) {
          conflictGroups.splice(i, 1)[0].forEach(id => joined.add(id));
        }
      conflictGroups.push([...joined]);
    }
    else if (nets.length === 1) for (const c of group) c.netId = nets[0];
  }
  return { next, conflicts: conflictGroups.flat(), conflictGroups, newNc };
}
export function project(p: Point, a: Point, b: Point): Point {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  const t = Math.max(
    0,
    Math.min(
      1,
      ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1),
    ),
  );
  return { x: a.x + t * dx, y: a.y + t * dy };
}
export function segmentsDistance(
  a: Point,
  b: Point,
  c: Point,
  d: Point,
): number {
  const cross = (p: Point, q: Point, r: Point) =>
    (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  if (
    cross(a, b, c) * cross(a, b, d) < 0 &&
    cross(c, d, a) * cross(c, d, b) < 0
  )
    return 0;
  return Math.min(
    distance(a, project(a, c, d)),
    distance(b, project(b, c, d)),
    distance(c, project(c, a, b)),
    distance(d, project(d, a, b)),
  );
}
export function inside(p: Point, points: Point[]): boolean {
  let yes = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i],
      b = points[j];
    if (distance(p, project(p, a, b)) < 1e-8) return true;
    if (
      a.y > p.y !== b.y > p.y &&
      p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x
    )
      yes = !yes;
  }
  return yes;
}
export const length = (points: Point[]) =>
  points.slice(1).reduce((n, p, i) => n + distance(points[i], p), 0);
export const area = (points: Point[]) =>
  Math.abs(
    points.reduce((n, p, i) => {
      const q = points[(i + 1) % points.length];
      return n + p.x * q.y - q.x * p.y;
    }, 0),
  ) / 2;
export function validPolygon(points: Point[]): boolean {
  if (
    points.length < 3 ||
    points.length > 4096 ||
    !points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)) ||
    area(points) < 1e-8
  )
    return false;
  for (let i = 0; i < points.length; i++)
    for (let j = i + 1; j < points.length; j++) {
      if (j === i + 1 || (i === 0 && j === points.length - 1)) continue;
      if (
        segmentsDistance(
          points[i],
          points[(i + 1) % points.length],
          points[j],
          points[(j + 1) % points.length],
        ) < 1e-8
      )
        return false;
    }
  return true;
}
export interface PadConductor extends CopperTrace {
  padTerminal: string;
  padCenter: Point;
  attachment: { componentId: string; terminal: string };
  hole?: Point[];
}
export type Conductor = CopperTrace | CopperVia | PadConductor;
export function padConductors(
  pcb: VisualPcb,
  includeNc = false,
): PadConductor[] {
  return (pcb.components ?? []).flatMap((c) => {
    return c.definition.footprint.pads.flatMap((p, i) => {
      if (!p.number || p.type === "np_thru_hole" || (!p.plated && p.drill))
        return [];
      const terminal = c.terminals.find((t) => t.number === p.number);
      if (!terminal || (!includeNc && terminal.nc)) return [];
      const layers = p.plated && p.drill ? pcb.layers : [c.layerId];
      const geometry=padWorldGeometry(p,c,pcb.pxPerMm??1);
      return geometry.contours.flatMap((pts, k) => {
        return layers.map((layerId) => ({
          id: c.id + ":" + p.number + ":" + layerId + ":" + i + ":" + k,
          padTerminal: c.id + ":" + p.number,
          attachment: { componentId: c.id, terminal: p.number },
          padCenter: geometry.center,
          layerId,
          points: pts,
          hole: geometry.hole,
          width: 0,
          get netId() {
            return terminal.netId;
          },
          set netId(value: string | undefined) {
            terminal.netId = value;
          },
        }));
      });
    });
  });
}
export interface Bounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
}
export interface CopperTreeEntry { element:Conductor; box:Bounds; order:number }
export interface CopperTree { box:Bounds; entries?:CopperTreeEntry[]; left?:CopperTree; right?:CopperTree }
export function queryCopperTree(root:CopperTree|undefined,box:Bounds):Conductor[]{
  const overlaps=(a:Bounds,b:Bounds)=>a.left<=b.right&&a.right>=b.left&&a.top<=b.bottom&&a.bottom>=b.top;
  const found:CopperTreeEntry[]=[];
  const visit=(node:CopperTree|undefined)=>{
    if(!node||!overlaps(node.box,box))return;
    if(node.entries){for(const item of node.entries)if(overlaps(item.box,box))found.push(item);}
    else{visit(node.left);visit(node.right);}
  };
  visit(root);return found.sort((a,b)=>a.order-b.order).map(item=>item.element);
}
function bounds(c: Conductor): Bounds {
  const points = "points" in c ? c.points : [c];
  const radius = "points" in c ? c.width / 2 : c.diameter / 2;
  let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity;
  for (const p of points) {
    left=Math.min(left,p.x);right=Math.max(right,p.x);
    top=Math.min(top,p.y);bottom=Math.max(bottom,p.y);
  }
  return {left:left-radius,right:right+radius,top:top-radius,bottom:bottom+radius};
}
/** Immutable-document index; broad-phase bounds avoid pairwise geometry scans. */
export function copperIndex(
  pcb: VisualPcb,
  conductors: Conductor[] = [
    ...(pcb.traces ?? []),
    ...(pcb.vias ?? []),
    ...padConductors(pcb),
  ],
) {
  const entries = conductors
    .map((element) => ({ element, box: bounds(element) }))
    .sort((a, b) => a.box.left - b.box.left)
    .map((entry, order) => ({...entry, order}));
  type Entry = typeof entries[number];
  type Node = CopperTree;
  const build=(items:Entry[]):Node|undefined=>{
    if (!items.length) return;
    const box:Bounds={left:Infinity,right:-Infinity,top:Infinity,bottom:-Infinity};
    for(const item of items){
      box.left=Math.min(box.left,item.box.left);box.right=Math.max(box.right,item.box.right);
      box.top=Math.min(box.top,item.box.top);box.bottom=Math.max(box.bottom,item.box.bottom);
    }
    if(items.length<=8)return {box,entries:items};
    const x=box.right-box.left>=box.bottom-box.top;
    items.sort((a,b)=>x ? a.box.left+a.box.right-b.box.left-b.box.right : a.box.top+a.box.bottom-b.box.top-b.box.bottom);
    const middle=items.length>>1;
    return {box,left:build(items.slice(0,middle)),right:build(items.slice(middle))};
  };
  const root=build(entries);
  return {
    tree:root,
    query: (box: Bounds) => queryCopperTree(root,box),
  };
}

export function touches(a: Conductor, b: Conductor): boolean {
  if (
    "padTerminal" in a &&
    "padTerminal" in b &&
    a.padTerminal === b.padTerminal
  )
    return true;
  if ("padTerminal" in a || "padTerminal" in b) {
    const p = ("padTerminal" in a ? a : b) as PadConductor,
      o = p === a ? b : a;
    if ("points" in o) {
      if (p.layerId !== o.layerId) return false;
      if (
        "padTerminal" in o &&
        p.points.some(
          (q) =>
            inside(q, o.points) &&
            !(o.hole?.length && inside(q, o.hole)) &&
            !(p.hole?.length && inside(q, p.hole)),
        )
      )
        return true;
      if (
        o.points.some(
          (q) => inside(q, p.points) && !(p.hole?.length && inside(q, p.hole)),
        )
      )
        return true;
    } else if (
      inside(o, p.points) &&
      !(p.hole?.length && inside(o, p.hole)) &&
      !p.points.every((q) => distance(q, o) < o.drill / 2)
    )
      return true;
  }
  if ("points" in a && "points" in b)
    return (
      a.layerId === b.layerId &&
      a.points
        .slice(1)
        .some((p, i) =>
          b.points
            .slice(1)
            .some(
              (q, j) =>
                segmentsDistance(a.points[i], p, b.points[j], q) <=
                (a.width + b.width) / 2 + 1e-8,
            ),
        )
    );
  if (!("points" in a) && !("points" in b)) {
    const d = distance(a, b);
    return (
      d <= (a.diameter + b.diameter) / 2 + 1e-8 &&
      d + a.diameter / 2 >= b.drill / 2 - 1e-8 &&
      d + b.diameter / 2 >= a.drill / 2 - 1e-8
    );
  }
  const t = ("points" in a ? a : b) as CopperTrace,
    v = ("points" in a ? b : a) as CopperVia;
  return t.points
    .slice(1)
    .some(
      (p, i) =>
        distance(v, project(v, t.points[i], p)) <=
          (v.diameter + t.width) / 2 + 1e-8 &&
        Math.max(distance(v, t.points[i]), distance(v, p)) + t.width / 2 >=
          v.drill / 2 - 1e-8,
    );
}
export function newNet(pcb: VisualPcb, name?: string) {
  pcb.nets ??= [];
  let n = 1;
  // Case-insensitive: a user net "net1" must still block auto "NET1" —
  // NetsPanel's duplicate check is case-insensitive too.
  while (pcb.nets.some((net) => net.name.toLowerCase() === `net${n}`)) n++;
  const palette = [
    "#e5484d",
    "#4f8fdb",
    "#9b6dff",
    "#e08a2e",
    "#2fbfa8",
    "#52b788",
    "#d9a406",
    "#d46cc1",
  ];
  const net = {
    id: visualId(),
    name: name?.trim() || `NET${n}`,
    color: palette[Math.floor(Math.random() * palette.length)],
  };
  pcb.nets.push(net);
  return net;
}
/** Resolve physical connectivity on a proposed copy, before a single store commit. */
export function createCopperConnectivity(pcb: VisualPcb) {
  const all: Conductor[] = [
    ...(pcb.traces ?? []),
    ...(pcb.vias ?? []),
    ...padConductors(pcb),
  ];
  const index = copperIndex(pcb, all);
  const byId = new Map(all.map((c) => [c.id, c]));
  const terminals = new Map<string, Conductor[]>();
  for (const c of all)
    if ("padTerminal" in c) {
      const group = terminals.get(c.padTerminal) ?? [];
      group.push(c);
      terminals.set(c.padTerminal, group);
    }
  const groups = new Map<string, Conductor[]>();
  // This context belongs to one fixed geometry. Net getters remain live while
  // callers resolve/adopt nets; never retain it across document edits or NC changes.
  return (seeds: string[]): Conductor[] => {
    const result: Conductor[] = [],
      seen = new Set<string>();
    for (const seed of seeds)
      for (const first of terminals.get(seed) ??
        (byId.has(seed) ? [byId.get(seed)!] : [])) {
        if (seen.has(first.id)) continue;
        let group = groups.get(first.id);
        if (!group) {
          group = [first];
          const visited = new Set([first.id]);
          for (let i = 0; i < group.length; i++) {
            const current = group[i];
            for (const c of [
              ...index.query(bounds(current)),
              ...("padTerminal" in current
                ? (terminals.get(current.padTerminal) ?? [])
                : []),
            ])
              if (!visited.has(c.id) && touches(current, c)) {
                visited.add(c.id);
                group.push(c);
              }
          }
          for (const c of group) groups.set(c.id, group);
        }
        for (const c of group)
          if (!seen.has(c.id)) {
            seen.add(c.id);
            result.push(c);
          }
      }
    return result;
  };
}
export function connected(pcb: VisualPcb, seeds: string[]): Conductor[] {
  return createCopperConnectivity(pcb)(seeds);
}
export function mergeNets(pcb: VisualPcb, ids: string[], survivor: string) {
  if (!ids.some(id=>id!==survivor)) return;
  for (const c of [
    ...(pcb.traces ?? []),
    ...(pcb.vias ?? []),
    ...(pcb.zones ?? []),
  ])
    if (c.netId && ids.includes(c.netId)) c.netId = survivor;
  for (const c of pcb.components ?? [])
    for (const t of c.terminals)
      if (t.netId && ids.includes(t.netId)) t.netId = survivor;
  for (const w of pcb.schematic?.wires ?? [])
    if (w.netId && ids.includes(w.netId)) w.netId = survivor;
  for (const l of pcb.schematic?.labels ?? [])
    if (ids.includes(l.netId)) l.netId = survivor;
  pcb.nets = pcb.nets?.filter((n) => !ids.includes(n.id) || n.id === survivor);
}

/** One member of a net: a component pad or a copper element, with the data
 * the net tables, the elements modal and canvas focusing all need. */
export interface NetElement {
  kind: "pad" | "trace" | "via" | "zone";
  /** Copper elements use their own id; pads use the owning component id. */
  id: string;
  /** Pad terminal number; absent for copper elements. */
  terminal?: string;
  name: string;
  layerId?: string;
  comment?: string;
  /** World-space AABB for canvas focusing. */
  bounds: { left: number; right: number; top: number; bottom: number };
}

/** Every element assigned to a net: component terminals first, then traces,
 * vias and zones — the single source for counts, listings and navigation. */
export function netElements(pcb: VisualPcb, netId: string): NetElement[] {
  const out: NetElement[] = [];
  visitNetElements(pcb, (id) => id === netId, (_id, element) => out.push(element));
  return out;
}

/** All net lists in one pass, scoped to the caller's current PCB revision. */
export function netElementsByNet(pcb: VisualPcb): Map<string, NetElement[]> {
  const result = new Map<string, NetElement[]>();
  visitNetElements(pcb, (id) => Boolean(id), (id, element) => {
    const list = result.get(id);
    if (list) list.push(element);
    else result.set(id, [element]);
  });
  return result;
}

function visitNetElements(
  pcb: VisualPcb,
  include: (id: string | undefined) => boolean,
  add: (id: string, element: NetElement) => void,
): void {
  const pxPerMm = pcb.pxPerMm ?? 1;
  for (const c of pcb.components ?? [])
    for (const t of c.terminals ?? []) {
      if (!include(t.netId)) continue;
      const pad = c.definition.footprint.pads.find(
        (p) => p.number === t.number,
      );
      const center = pad ? padPoint(c, pad, pxPerMm) : { x: c.x, y: c.y };
      const radius = pad ? Math.max(pad.width, pad.height) / 2 : 2;
      add(t.netId!, {
        kind: "pad",
        id: c.id,
        terminal: t.number,
        name: `${c.reference} pin ${t.number}`,
        layerId: c.layerId,
        comment: t.comment,
        bounds: {
          left: center.x - radius,
          right: center.x + radius,
          top: center.y - radius,
          bottom: center.y + radius,
        },
      });
    }
  for (const t of pcb.traces ?? []) {
    if (!include(t.netId)) continue;
    const xs = t.points.map((p) => p.x);
    const ys = t.points.map((p) => p.y);
    const left = Math.min(...xs) - t.width / 2;
    const right = Math.max(...xs) + t.width / 2;
    const top = Math.min(...ys) - t.width / 2;
    const bottom = Math.max(...ys) + t.width / 2;
    const widthMm = pcb.pxPerMm ? (t.width / pxPerMm).toFixed(2) : "0.00";
    const lengthMm = pcb.pxPerMm ? (length(t.points) / pxPerMm).toFixed(2) : "0.00";
    add(t.netId!, {
      kind: "trace",
      id: t.id,
      name: `Trace ${t.id} (${widthMm}mm, ${lengthMm}mm)`,
      layerId: t.layerId,
      comment: t.comment,
      bounds: { left, right, top, bottom },
    });
  }
  for (const v of pcb.vias ?? []) {
    if (!include(v.netId)) continue;
    add(v.netId!, {
      kind: "via",
      id: v.id,
      name: `Via ${v.id} (Ø ${(v.diameter / pxPerMm).toFixed(2)}mm)`,
      comment: v.comment,
      bounds: {
        left: v.x - v.diameter / 2,
        right: v.x + v.diameter / 2,
        top: v.y - v.diameter / 2,
        bottom: v.y + v.diameter / 2,
      },
    });
  }
  for (const z of pcb.zones ?? []) {
    if (!include(z.netId)) continue;
    const xs = z.points.map((p) => p.x);
    const ys = z.points.map((p) => p.y);
    add(z.netId!, {
      kind: "zone",
      id: z.id,
      name: `Zone ${z.id} (${z.points.length} vertices)`,
      layerId: z.layerId,
      comment: z.comment,
      bounds: {
        left: Math.min(...xs),
        right: Math.max(...xs),
        top: Math.min(...ys),
        bottom: Math.max(...ys),
      },
    });
  }
}

/** Mutates element comment in a PCB draft across pads, traces, vias, and zones. */
export function setElementComment(
  pcb: VisualPcb,
  element: NetElement,
  comment: string,
): void {
  const value = comment.trim() || undefined;
  if (element.kind === "pad") {
    const term = pcb.components
      ?.find((x) => x.id === element.id)
      ?.terminals?.find((x) => x.number === element.terminal);
    if (term) term.comment = value;
  } else if (element.kind === "trace") {
    const t = pcb.traces?.find((x) => x.id === element.id);
    if (t) t.comment = value;
  } else if (element.kind === "via") {
    const v = pcb.vias?.find((x) => x.id === element.id);
    if (v) v.comment = value;
  } else {
    const z = pcb.zones?.find((x) => x.id === element.id);
    if (z) z.comment = value;
  }
}

/** Renames a net in a PCB draft if valid (non-empty, non-duplicate). */
export function renameNet(
  pcb: VisualPcb,
  netId: string,
  newName: string,
): boolean {
  const trimmed = newName.trim();
  if (!trimmed) return false;
  const duplicate = pcb.nets?.some(
    (n) => n.id !== netId && n.name.toLowerCase() === trimmed.toLowerCase(),
  );
  if (duplicate) return false;
  const target = pcb.nets?.find((n) => n.id === netId);
  if (!target) return false;
  target.name = trimmed;
  return true;
}

/** Passive census only: a zone never electrically joins its contents. */
export function zoneCensus(
  pcb: VisualPcb,
  zone: { layerId: string; points: Point[] },
) {
  const edges = zone.points.map((p, i) => [
    p,
    zone.points[(i + 1) % zone.points.length],
  ]);
  const traces = (pcb.traces ?? []).filter(
    (t) =>
      t.layerId === zone.layerId &&
      (t.points.some((p) => inside(p, zone.points)) ||
        t.points
          .slice(1)
          .some((p, i) =>
            edges.some(
              ([a, b]) => segmentsDistance(t.points[i], p, a, b) <= t.width / 2,
            ),
          )),
  ).length;
  const vias = (pcb.vias ?? []).filter(
    (v) =>
      inside(v, zone.points) ||
      edges.some(([a, b]) => distance(v, project(v, a, b)) <= v.diameter / 2),
  ).length;
  return { traces, vias };
}

export function ncContacts(pcb: VisualPcb, changedComponents?: Set<string>, addedCopper?: Set<string>): string[] {
  const nc = new Set(
    (pcb.components ?? []).flatMap((c) =>
      c.terminals.filter((t) => t.nc).map((t) => c.id + ":" + t.number),
    ),
  );
  if (!nc.size) return [];
  const allPads = padConductors(pcb, true);
  const pads = allPads.filter((p) => nc.has(p.padTerminal));
  const candidates: Conductor[] = [
    ...(pcb.traces ?? []),
    ...(pcb.vias ?? []),
    ...allPads,
  ];
  const index = copperIndex(pcb, addedCopper ? candidates.filter(c=>addedCopper.has(c.id)) : candidates);
  const changedIndex=changedComponents ? copperIndex(pcb,allPads.filter(p=>changedComponents.has(p.attachment.componentId))) : undefined;
  // The touched side includes NC pads too, so NC↔NC contact between two
  // different terminals is flagged (two "don't care" pins shorted together
  // are no longer don't-care). Sibling contours of the SAME terminal are
  // excluded — a custom pad's overlapping contours are one pad, not a short.
  return [
    ...new Set(
      pads
        .filter((p) => {
          const box = bounds(p);
          // Keep the same contact tolerance as touches, including round-off at
          // rotated pad edges. The broad phase must not discard those contacts.
          const candidates=changedIndex && !changedComponents!.has(p.attachment.componentId) ? changedIndex : index;
          return candidates
            .query({left:box.left-1e-8,right:box.right+1e-8,top:box.top-1e-8,bottom:box.bottom+1e-8})
            .some(
              (c) =>
                ("padTerminal" in c ? c.padTerminal : "") !== p.padTerminal &&
                c.id !== p.id &&
                touches(p, c),
            );
        })
        .map((p) => p.padTerminal),
    ),
  ];
}
/** Open ends use physical contact, independent of logical net assignments. */
export function openTraceEnds(pcb: VisualPcb, traceIds?: Set<string>, index = copperIndex(pcb)): { traceId: string; layerId: string; point: Point }[] {
  return (pcb.traces ?? []).flatMap(trace => {
    if (traceIds && !traceIds.has(trace.id)) return [];
    if (trace.points.length < 2) return [];
    return [trace.points[0], trace.points[trace.points.length - 1]].flatMap(point => {
      const radius = trace.width / 2;
      const tip: CopperTrace = { ...trace, points: [point, point] };
      const contact = index.query({ left: point.x-radius, right: point.x+radius, top: point.y-radius, bottom: point.y+radius })
        .some(other => other.id !== trace.id && touches(tip, other));
      // A closed loop has no open ends.
      return contact || distance(trace.points[0], trace.points[trace.points.length-1]) < 1e-8
        ? [] : [{ traceId: trace.id, layerId: trace.layerId, point }];
    });
  });
}

/** Mirrors a zone's polygon points horizontally about its bounding box center,
 * preserving winding order. */
export function mirrorZonePoints(points: Point[]): Point[] {
  if (points.length < 2) return [...points];
  let minX = Infinity;
  let maxX = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
  }
  const sumX = minX + maxX;
  return points.map((p) => ({ x: sumX - p.x, y: p.y })).reverse();
}
