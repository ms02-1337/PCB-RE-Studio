import type { ComponentDefinition } from "../../bridge/kicad";
import { visualId, type VisualPcb } from "../visual/model";
import type { WireAnchor } from "./model";
import { replacementBoards, terminalNumbers, padPoint } from "./domain";
import { electricalMembers } from "./actions";
import { distance, project, ncContacts } from "../visual/copper";
import {
  orthogonal,
  resolveAnchorPoint,
  resolveWireGeometry,
  reconcileSchematicGeometry,
} from "./schematicGeometry";

/** Prepares one instance edit; the caller owns confirmations and one atomic commit. */
export function prepareComponentReplacement(
  previous: VisualPcb,
  id: string,
  definition: ComponentDefinition,
) {
  const before = previous.components?.find((c) => c.id === id);
  if (!before || before.locked)
    throw new Error("The component is missing or locked.");
  if (
    !definition.name.trim() ||
    definition.footprint.diagnostics.length ||
    definition.symbol?.diagnostics.length
  )
    throw new Error(
      "Resolve the component name and unsupported geometry before applying.",
    );
  const allowed = new Set(terminalNumbers(definition));
  const pins = new Set(
    definition.symbol?.units.flatMap((unit) =>
      unit.pins.map((pin) => pin.number),
    ),
  );
  const clean = structuredClone(definition);
  clean.pinMap = Object.fromEntries(
    Object.entries(clean.pinMap).filter(([, pin]) => Boolean(pin)),
  );
  if (
    Object.entries(clean.pinMap).some(
      ([pad, pin]) => !allowed.has(pad) || (clean.symbol && !pins.has(pin)),
    )
  )
    throw new Error("Resolve invalid pin assignments before applying.");
  const detached = new Set<string>();
  const check = (anchor?: WireAnchor) => {
    if (anchor?.componentId === id && !allowed.has(anchor.terminal))
      detached.add(`${before.reference}.${anchor.terminal}`);
  };
  for (const terminal of before.terminals) {
    if (
      terminal.netId &&
      (!allowed.has(terminal.number) || clean.ncPins?.includes(terminal.number))
    )
      detached.add(`${before.reference}.${terminal.number}`);
  }
  for (const trace of previous.traces ?? []) {
    check(trace.startPad);
    check(trace.endPad);
  }
  for (const wire of previous.schematic?.wires ?? []) {
    check(wire.start);
    check(wire.end);
    wire.connections?.forEach(check);
  }
  previous.schematic?.labels.forEach((label) => check(label.anchor));
  const next = replacementBoards([previous], [id], clean).boards[0];
  const component = next.components!.find((c) => c.id === id)!;
  component.value = clean.value;
  component.partName = clean.partName;
  for (const terminal of component.terminals)
    terminal.nc = clean.ncPins?.includes(terminal.number) ?? false;
  for (const trace of next.traces ?? []) {
    for (const [key, index] of [
      ["startPad", 0],
      ["endPad", trace.points.length - 1],
    ] as const) {
      const anchor = trace[key];
      if (anchor?.componentId !== id) continue;
      const pad = clean.footprint.pads.find(
        (pad) => pad.number === anchor.terminal,
      );
      if (pad)
        trace.points[index] = padPoint(component, pad, next.pxPerMm ?? 1);
    }
  }
  const units =
    next.schematic?.units.filter((unit) => unit.componentId === id) ?? [];
  const oldUnits =
    previous.schematic?.units.filter((unit) => unit.componentId === id) ?? [];
  const spare = oldUnits.filter(
    (old) => !units.some((unit) => unit.unit === old.unit),
  );
  for (const unit of units)
    if (!oldUnits.some((old) => old.unit === unit.unit)) {
      const slot = spare.shift();
      if (slot)
        Object.assign(unit, {
          id: slot.id,
          x: slot.x,
          y: slot.y,
          rotation: slot.rotation,
          flip: slot.flip,
        });
    }
  for (const unit of units) {
    const styles = clean.symbol?.units
      .filter((s) => s.unit === unit.unit)
      .map((s) => s.bodyStyle)
      .filter((s) => s > 0) ?? [1];
    if (!styles.includes(unit.bodyStyle ?? 1))
      unit.bodyStyle = styles.includes(1) ? 1 : (styles[0] ?? 1);
  }
  const retarget = (anchor?: WireAnchor) => {
    if (anchor?.componentId !== id) return;
    const pin = clean.pinMap[anchor.terminal];
    const candidates = units.filter((unit) =>
      !clean.symbol
        ? unit.unit === 1
        : pin
          ? clean.symbol.units.some(
              (symbol) =>
                (symbol.unit === 0 || symbol.unit === unit.unit) &&
                symbol.pins.some((p) => p.number === pin),
            )
          : unit.unit === 1,
    );
    const target =
      candidates.find((unit) => unit.unit === anchor.unit) ??
      candidates[0] ??
      units[0];
    if (target) anchor.unit = target.unit;
  };
  for (const wire of next.schematic?.wires ?? []) {
    retarget(wire.start);
    retarget(wire.end);
    wire.connections?.forEach(retarget);
  }
  for (const label of next.schematic?.labels ?? []) retarget(label.anchor);
  for (const wire of next.schematic?.wires ?? [])
    if ([wire.start, wire.end].some((anchor) => anchor?.componentId === id))
      wire.points = resolveWireGeometry(next, wire);
  // A moved mid-wire pin gets its own orthogonal branch, preserving the main
  // wire and its other contacts instead of leaving a hidden logical anchor.
  for (const wire of [...(next.schematic?.wires ?? [])]) {
    const keep: WireAnchor[] = [];
    for (const anchor of wire.connections ?? []) {
      const oldAnchor = previous.schematic?.wires
        .find((w) => w.id === wire.id)
        ?.connections?.find(
          (a) =>
            a.componentId === anchor.componentId &&
            a.terminal === anchor.terminal,
        );
      const from = resolveAnchorPoint(previous, oldAnchor),
        to = resolveAnchorPoint(next, anchor);
      if (
        anchor.componentId !== id ||
        !from ||
        !to ||
        distance(from, to) < 1e-6 ||
        wire.points.length < 2 ||
        wire.points
          .slice(1)
          .some(
            (point, i) =>
              distance(to, project(to, wire.points[i], point)) < 1e-6,
          )
      ) {
        keep.push(anchor);
        continue;
      }
      const candidates = wire.points
        .slice(1)
        .map((point, i) => project(from, wire.points[i], point));
      const join = candidates.reduce((best, point) =>
        distance(point, from) < distance(best, from) ? point : best,
      );
      next.schematic!.wires.push({
        id: visualId(),
        points: orthogonal(join, to),
        end: structuredClone(anchor),
        ...(wire.netId ? { netId: wire.netId } : {}),
      });
    }
    if (wire.connections) wire.connections = keep;
  }
  for (const label of next.schematic?.labels ?? [])
    if (label.anchor?.componentId === id) {
      const point = resolveAnchorPoint(next, label.anchor);
      if (point) Object.assign(label, point);
    }
  reconcileSchematicGeometry(previous, next);
  const oldNc = new Set(ncContacts(previous));
  const wiredNc = component.terminals
    .filter(
      (t) =>
        t.nc &&
        !before.terminals.find((old) => old.number === t.number)?.nc &&
        (next.schematic?.wires.some((w) =>
          [w.start, w.end, ...(w.connections ?? [])].some(
            (a) => a?.componentId === id && a.terminal === t.number,
          ),
        ) ||
          next.schematic?.labels.some(
            (l) =>
              l.anchor?.componentId === id && l.anchor.terminal === t.number,
          )),
    )
    .map((t) => `${id}:${t.number}`);
  return {
    previous,
    next,
    id,
    detached: [...detached],
    newNcContacts: [
      ...new Set([
        ...ncContacts(next).filter((key) => !oldNc.has(key)),
        ...wiredNc,
      ]),
    ],
  };
}

export function replacementNetConflict(
  next: VisualPcb,
  componentId: string,
): string[] {
  for (const terminal of next.components?.find((c) => c.id === componentId)
    ?.terminals ?? []) {
    const group = electricalMembers(next, [
      `${componentId}:${terminal.number}`,
    ]);
    const nets = [
      ...new Set(
        group
          .map((member) => member.netId)
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    if (nets.length > 1) return nets;
    if (nets[0]) for (const member of group) member.netId = nets[0];
  }
  return [];
}
