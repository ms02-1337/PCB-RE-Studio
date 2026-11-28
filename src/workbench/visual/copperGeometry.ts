import type { ElectricalComponent } from "../electrical/model";
import type { VisualPcb } from "./model";

function sameItems<T>(
  a: readonly T[] | undefined,
  b: readonly T[] | undefined,
  equal: (a: T, b: T) => boolean,
): boolean {
  return (
    a === b ||
    ((a?.length ?? 0) === (b?.length ?? 0) &&
      (a ?? []).every((value, i) => equal(value, b![i])))
  );
}
function samePose(a: ElectricalComponent, b: ElectricalComponent): boolean {
  return (
    a.id === b.id &&
    a.x === b.x &&
    a.y === b.y &&
    a.rotation === b.rotation &&
    a.scale === b.scale &&
    a.flip === b.flip &&
    a.layerId === b.layerId &&
    a.definition.footprint === b.definition.footprint
  );
}
/** Net metadata cannot change hit geometry or physical open trace ends. */
export function sameCopperGeometry(
  a: VisualPcb | undefined,
  b: VisualPcb | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.id !== b.id || a.pxPerMm !== b.pxPerMm) return false;
  return (
    sameItems(a.layers, b.layers, (x, y) => x === y) &&
    sameItems(
      a.traces,
      b.traces,
      (x, y) =>
        x.id === y.id &&
        x.points === y.points &&
        x.startPad?.componentId === y.startPad?.componentId &&
        x.startPad?.terminal === y.startPad?.terminal &&
        x.endPad?.componentId === y.endPad?.componentId &&
        x.endPad?.terminal === y.endPad?.terminal &&
        x.width === y.width &&
        x.layerId === y.layerId,
    ) &&
    sameItems(
      a.vias,
      b.vias,
      (x, y) =>
        x.id === y.id &&
        x.x === y.x &&
        x.y === y.y &&
        x.diameter === y.diameter &&
        x.drill === y.drill,
    ) &&
    sameItems(
      a.components,
      b.components,
      (x, y) =>
        samePose(x, y) &&
        sameItems(
          x.terminals,
          y.terminals,
          (t, u) => t.number === u.number && Boolean(t.nc) === Boolean(u.nc),
        ),
    )
  );
}
/** Component diagnostics shown in the inspector do not use net assignments. */
export function sameComponentIssueInputs(
  a: VisualPcb | undefined,
  b: VisualPcb | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.id !== b.id || a.name !== b.name || a.pxPerMm !== b.pxPerMm)
    return false;
  return (
    sameItems(a.layers, b.layers, (x, y) => x === y) &&
    sameItems(
      a.components,
      b.components,
      (x, y) =>
        samePose(x, y) &&
        x.reference === y.reference &&
        x.definition === y.definition &&
        sameItems(x.terminals, y.terminals, (t, u) => t.number === u.number),
    )
  );
}
