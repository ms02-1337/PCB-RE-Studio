import type { VisualPcb } from "./model";

/** Owned net/NC metadata with shared immutable geometry and library snapshots. */
export function netEditDraft(pcb: VisualPcb): VisualPcb {
  return {
    ...pcb,
    nets: pcb.nets?.map((net) => ({ ...net })),
    traces: pcb.traces?.map((trace) => ({ ...trace })),
    vias: pcb.vias?.map((via) => ({ ...via })),
    zones: pcb.zones?.map((zone) => ({ ...zone })),
    components: pcb.components?.map((component) => ({
      ...component,
      terminals: component.terminals.map((t) => ({ ...t })),
    })),
    ...(pcb.schematic
      ? {
          schematic: {
            ...pcb.schematic,
            wires: pcb.schematic.wires.map((w) => ({ ...w })),
            labels: pcb.schematic.labels.map((l) => ({ ...l })),
          },
        }
      : {}),
  };
}

/** Editable coordinates, with immutable library definitions and photos shared. */
export function geometryEditDraft(pcb: VisualPcb): VisualPcb {
  const next=netEditDraft(pcb);
  next.traces=next.traces?.map(t=>({...t,points:t.points.map(p=>({...p}))}));
  next.zones=next.zones?.map(z=>({...z,points:z.points.map(p=>({...p}))}));
  if(next.schematic)next.schematic=structuredClone(next.schematic);
  return next;
}
