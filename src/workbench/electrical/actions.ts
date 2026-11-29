import type { VisualPcb } from "../visual/model";
import type { SchematicWire, WireAnchor } from "./model";
import {
  createCopperConnectivity,
  mergeNets,
  distance,
  project,
} from "../visual/copper";
import { pruneSchematicAnchors } from "./domain";
import { schematicPoint, symbolPins } from "./schematicGeometry";
interface NetMember {
  netId?: string;
  nc?: boolean;
}
/** One edit may query many pins. Build its geometry once, after NC changes. */
export function createElectricalConnectivity(pcb: VisualPcb, includeGeometricPins = false) {
  const physical = createCopperConnectivity(pcb);
  const terminals = new Map(
    (pcb.components ?? []).flatMap((c) =>
      c.terminals.map((t) => [c.id + ":" + t.number, t] as const),
    ),
  );
  const schematicPins = (includeGeometricPins ? pcb.schematic?.units ?? [] : []).flatMap(unit => {
    const c = pcb.components?.find(c => c.id === unit.componentId);
    return c ? symbolPins(c, unit.unit, unit.bodyStyle ?? 1).filter(p => p.terminal).map(p => ({ ...schematicPoint(unit, p), key: `${c.id}:${p.terminal}` })) : [];
  });
  return (seeds: string[]): NetMember[] => {
    const keys = new Set(seeds),
      members: NetMember[] = [],
      memberObjects = new Set<NetMember>(),
      visited = new Set<string>(),
      processed = new Set<string>();
    // Only reached wires can extend this group. Scanning every unrelated wire
    // for every candidate made each placement pin pay a quadratic cost.
    const reachedWires: SchematicWire[] = [];
    let more = true;
    const anchorKey = (a: WireAnchor) => a.componentId + ":" + a.terminal;
    while (more) {
      more = false;
      const freshSeeds = [...keys].filter(seed => !processed.has(seed));
      for (const seed of freshSeeds) processed.add(seed);
      // Resolve the union once: selected pads often share the same conductor
      // group, so resolving each seed separately revisited that group per pad.
      if (freshSeeds.length) {
        for (const c of physical(freshSeeds)) {
          if (!visited.has(c.id)) {
            visited.add(c.id);
            members.push(c);
            memberObjects.add(c);
            more = true;
          }
          if ("padTerminal" in c && !keys.has(c.padTerminal)) {
            keys.add(c.padTerminal);
            more = true;
          }
        }
      }
      for (const key of keys) {
        const t = terminals.get(key);
        if (t && !memberObjects.has(t)) {
          memberObjects.add(t);
          members.push(t);
          more = true;
        }
      }
      for (const w of pcb.schematic?.wires ?? []) {
        if (visited.has(w.id)) continue;
        const anchors = [w.start, w.end, ...(w.connections ?? [])].filter(
          (a): a is WireAnchor => Boolean(a),
        );
        const on = (p: { x: number; y: number }, other: typeof w) =>
          other.points
            .slice(1)
            .some((q, i) => distance(p, project(p, other.points[i], q)) < 1e-6);
        const touchesVisited = reachedWires.some(
          (other) =>
            ([w.points[0], w.points.at(-1)].some((p) => p && on(p, other)) ||
              [other.points[0], other.points.at(-1)].some(
                (p) => p && on(p, w),
              )),
        );
        if (
          !visited.has(w.id) &&
          (anchors.some((a) => keys.has(anchorKey(a))) || touchesVisited || schematicPins.some(pin => keys.has(pin.key) && on(pin, w)))
        ) {
          visited.add(w.id);
          reachedWires.push(w);
          members.push(w);
          for (const a of anchors) keys.add(anchorKey(a));
          more = true;
        }
      }
      for (const l of pcb.schematic?.labels ?? [])
        if (
          !members.includes(l) &&
          ((l.anchor && keys.has(anchorKey(l.anchor))) ||
            reachedWires.some(
              (w) =>
                w.points
                  .slice(1)
                  .some(
                    (q, i) => distance(l, project(l, w.points[i], q)) < 1e-6,
                  ),
            ))
        ) {
          members.push(l);
          more = true;
        }
      for (const pin of schematicPins)
        if (!keys.has(pin.key) && reachedWires.some(w => w.points.slice(1).some((p, i) => distance(pin, project(pin, w.points[i], p)) < 1e-6))) {
          keys.add(pin.key);
          more = true;
        }
    }
    return members;
  };
}
export function electricalMembers(
  pcb: VisualPcb,
  seeds: string[],
): NetMember[] {
  return createElectricalConnectivity(pcb)(seeds);
}
/** Drop every reference to the removed components: trace pad anchors,
 * schematic units, anchored labels, and wires anchored to their terminals
 * (mid-wire `connections` anchors are filtered out). Mirrors the single
 * component removal flow so multi-selection deletes leave the document
 * exportable. */
export function pruneComponentReferences(pcb: VisualPcb, ids: string[]): void {
  const removed = new Set(ids);
  if (!removed.size) return;
  for (const t of pcb.traces ?? [])
    for (const key of ["startPad", "endPad"] as const)
      if (t[key] && removed.has(t[key]!.componentId)) delete t[key];
  if (pcb.schematic) {
    pcb.schematic.units = pcb.schematic.units.filter(
      (u) => !removed.has(u.componentId),
    );
    pruneSchematicAnchors(pcb.schematic, (a) => !removed.has(a.componentId));
  }
}
export function assignTerminalNet(
  pcb: VisualPcb,
  anchors: WireAnchor[],
  netId: string,
) {
  const members = createElectricalConnectivity(pcb);
  const groups = anchors.flatMap((a) =>
    members([a.componentId + ":" + a.terminal]),
  );
  const ids = [
    ...new Set(
      [
        ...groups.map((c) => c.netId),
        ...anchors.map(
          (a) =>
            pcb.components
              ?.find((c) => c.id === a.componentId)
              ?.terminals.find((t) => t.number === a.terminal)?.netId,
        ),
        netId,
      ].filter((n): n is string => Boolean(n)),
    ),
  ];
  return {
    conflicts: ids,
    hasNc: groups.some((g) => g.nc === true),
    apply: (survivor: string) => {
      mergeNets(pcb, ids, survivor);
      for (const g of groups) {
        g.netId = survivor;
        if (g.nc) g.nc = false;
      }
      for (const a of anchors) {
        const t = pcb.components
          ?.find((c) => c.id === a.componentId)
          ?.terminals.find((t) => t.number === a.terminal);
        if (t) {
          t.netId = survivor;
          t.nc = false;
        }
      }
    },
  };
}
