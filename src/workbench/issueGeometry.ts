import {
  copperIndex,
  ncContacts,
  openTraceEnds,
  padConductors,
  touches,
  type Conductor,
} from "./visual/copper";
import type { VisualPcb } from "./visual/model";

/** Geometry only: net values on retained conductors must never be consumed. */
export interface IssueGeometry {
  ends: () => ReturnType<typeof openTraceEnds>;
  nc: () => ReturnType<typeof ncContacts>;
  contacts: () => [Conductor, Conductor][];
  signatures: () => Map<string, number> | undefined;
  endKeys: () => Map<string, string>;
  conductors: () => Map<string, Conductor>;
  maxRevision: () => number;
}
export function createIssueGeometry(
  pcb: VisualPcb,
  previous?: IssueGeometry,
): IssueGeometry {
  let ends: ReturnType<typeof openTraceEnds> | undefined;
  let nc: ReturnType<typeof ncContacts> | undefined;
  let pairs: [Conductor, Conductor][] | undefined;
  let signatures: Map<string, number> | undefined;
  let revision = 0;
  const endKeys = new Map<string, string>();
  let snapshot:
    | { conductors: Conductor[]; index: ReturnType<typeof copperIndex> }
    | undefined;
  const prepare = () => {
    if (snapshot) return snapshot;
    const conductors = [
      ...(pcb.traces ?? []),
      ...(pcb.vias ?? []),
      ...padConductors(pcb),
    ];
    const old = previous?.conductors(),
      oldSignatures = previous?.signatures();
    revision = previous?.maxRevision() ?? 0;
    const samePoints = (
      a: { x: number; y: number }[] | undefined,
      b: typeof a,
    ) =>
      a === b ||
      Boolean(
        a &&
        b &&
        a.length === b.length &&
        a.every((p, i) => p.x === b[i].x && p.y === b[i].y),
      );
    const sameShape = (a: Conductor, b: Conductor | undefined): boolean =>
      Boolean(
        b &&
        ("points" in a && "points" in b
          ? a.width === b.width &&
            a.layerId === b.layerId &&
            samePoints(a.points, b.points) &&
            ("padTerminal" in a ? a.padTerminal : undefined) ===
              ("padTerminal" in b ? b.padTerminal : undefined) &&
            samePoints(
              "hole" in a ? a.hole : undefined,
              "hole" in b ? b.hole : undefined,
            )
          : !("points" in a) &&
            !("points" in b) &&
            a.x === b.x &&
            a.y === b.y &&
            a.diameter === b.diameter &&
            a.drill === b.drill),
      );
    signatures = new Map(
      conductors.map((c) => [
        c.id,
        sameShape(c, old?.get(c.id)) ? oldSignatures!.get(c.id)! : ++revision,
      ]),
    );
    snapshot = { conductors, index: copperIndex(pcb, conductors) };
    return snapshot;
  };
  return {
    ends: () => {
      if (ends) return ends;
      const { index } = prepare();
      const oldEnds = previous?.ends() ?? [];
      const oldKeys = previous?.endKeys();
      const changed = new Set<string>();
      for (const trace of pcb.traces ?? []) {
        const neighbors =
          trace.points.length < 2
            ? []
            : [trace.points[0], trace.points.at(-1)!].map((point) => {
                const r = trace.width / 2;
                return index
                  .query({
                    left: point.x - r,
                    right: point.x + r,
                    top: point.y - r,
                    bottom: point.y + r,
                  })
                  .map((c) => [c.id, signatures!.get(c.id)]);
              });
        const key = JSON.stringify([
          signatures!.get(trace.id),
          trace.startPad,
          trace.endPad,
          neighbors,
        ]);
        endKeys.set(trace.id, key);
        if (oldKeys?.get(trace.id) !== key) changed.add(trace.id);
      }
      ends = oldEnds.filter(
        (end) => endKeys.has(end.traceId) && !changed.has(end.traceId),
      );
      if (changed.size) ends.push(...openTraceEnds(pcb, changed, index));
      return ends;
    },
    nc: () => (nc ??= ncContacts(pcb)),
    contacts: () => {
      if (pairs) return pairs;
      pairs = [];
      const { conductors, index } = prepare();
      const rank = new Map(conductors.map((c, i) => [c.id, i]));
      const byId = new Map(conductors.map((c) => [c.id, c]));
      // Exact geometry values also survive a caller's deep snapshot clone.
      // Net values are deliberately excluded; diagnostics bind them live.
      const oldPairs = previous?.contacts();
      const oldSignatures = previous?.signatures();
      previous = undefined; // Do not retain a chain of historical PCB snapshots.
      const changed = new Set(
        conductors
          .filter((c) => oldSignatures?.get(c.id) !== signatures!.get(c.id))
          .map((c) => c.id),
      );
      for (const [a, b] of oldPairs ?? [])
        if (
          byId.has(a.id) &&
          byId.has(b.id) &&
          !changed.has(a.id) &&
          !changed.has(b.id)
        )
          pairs.push(
            rank.get(a.id)! < rank.get(b.id)!
              ? [byId.get(a.id)!, byId.get(b.id)!]
              : [byId.get(b.id)!, byId.get(a.id)!],
          );
      for (const a of conductors) {
        if (!changed.has(a.id)) continue;
        const points = "points" in a ? a.points : [a];
        const r = "points" in a ? a.width / 2 : a.diameter / 2;
        const box = {
          left: Math.min(...points.map((p) => p.x)) - r,
          right: Math.max(...points.map((p) => p.x)) + r,
          top: Math.min(...points.map((p) => p.y)) - r,
          bottom: Math.max(...points.map((p) => p.y)) + r,
        };
        for (const b of index.query(box))
          if (
            a.id !== b.id &&
            (!changed.has(b.id) || rank.get(a.id)! < rank.get(b.id)!) &&
            touches(a, b)
          )
            pairs.push(rank.get(a.id)! < rank.get(b.id)! ? [a, b] : [b, a]);
      }
      return pairs;
    },
    signatures: () => signatures,
    endKeys: () => endKeys,
    conductors: () => new Map(prepare().conductors.map((c) => [c.id, c])),
    maxRevision: () => {
      prepare();
      return revision;
    },
  };
}
