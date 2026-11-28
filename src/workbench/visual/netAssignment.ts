import { createElectricalConnectivity } from "../electrical/actions";
import { mergeNets, newNet } from "./copper";
import type { VisualPcb } from "./model";
import { netEditDraft } from "./netEdits";

export interface NetAssignmentTargets {
  copperIds?: string[];
  componentIds?: string[];
  padIds?: string[];
}
type Member = { netId?: string; nc?: boolean };

/** An owned, uncommitted batch. Each pair requires separate authorization. */
export function prepareNetAssignment(
  previous: VisualPcb,
  targets: NetAssignmentTargets,
  requested?: string,
  name?: string,
) {
  const next = netEditDraft(previous),
    selected = new Set<Member>(),
    seeds = new Set<string>();
  const copper = new Set(targets.copperIds),
    components = new Set(targets.componentIds),
    pads = new Set(targets.padIds);
  for (const element of [
    ...(next.traces ?? []),
    ...(next.vias ?? []),
    ...(next.zones ?? []),
  ])
    if (copper.has(element.id)) {
      selected.add(element);
      if (!("points" in element) || "width" in element) seeds.add(element.id);
    }
  for (const component of next.components ?? [])
    for (const terminal of component.terminals) {
      const key = `${component.id}:${terminal.number}`;
      if (components.has(component.id) || pads.has(key)) {
        selected.add(terminal);
        seeds.add(key);
      }
    }
  if (!selected.size) return;
  let destination = requested || undefined;
  if (name !== undefined) {
    const trimmed = name.trim();
    if (!trimmed) return;
    destination =
      next.nets?.find((net) => net.name.toLowerCase() === trimmed.toLowerCase())
        ?.id ?? newNet(next, trimmed).id;
  }
  if (destination && !next.nets?.some((net) => net.id === destination))
    throw new Error("The selected net no longer exists.");
  const sources = new Set<string>(),
    clearedNc = new Set<Member>(),
    members = new Set(selected);
  for (const member of selected) {
    if (member.netId) sources.add(member.netId);
    // NC pads must participate in topology AFTER the explicit assignment clears NC.
    if (destination && member.nc) {
      clearedNc.add(member);
      member.nc = false;
    }
  }
  if (destination && seeds.size) {
    const resolve = createElectricalConnectivity(next);
    for (const member of resolve([...seeds])) {
      members.add(member);
      if (member.netId) sources.add(member.netId);
      if (member.nc) clearedNc.add(member);
    }
  }
  // Clearing an assignment is local; named-net substitutions merge whole PCB nets.
  for (const member of destination ? members : selected) {
    member.netId = destination;
    if (destination && member.nc) member.nc = false;
  }
  const sourceIds = [...sources];
  const conflict = (): [string, string] | undefined => {
    if (!destination) return;
    const source = sourceIds.find(
      (id) => id !== destination && next.nets?.some((net) => net.id === id),
    );
    return source ? [destination, source] : undefined;
  };
  const validate = (survivor: string, customName = ""): string | undefined => {
    const pair = conflict();
    if (!pair?.includes(survivor))
      return "This substitution is no longer available.";
    const trimmed = customName.trim();
    if (
      trimmed &&
      next.nets?.some(
        (net) =>
          !pair.includes(net.id) &&
          net.name.toLowerCase() === trimmed.toLowerCase(),
      )
    )
      return "Net name already exists.";
  };
  const accept = (survivor: string, customName = "") => {
    const error = validate(survivor, customName);
    if (error) throw new Error(error);
    const pair = conflict()!;
    if (customName.trim())
      next.nets!.find((net) => net.id === survivor)!.name = customName.trim();
    mergeNets(next, pair, survivor);
    destination = survivor;
    for (const member of members) member.netId = destination;
  };
  return {
    previous,
    next,
    conflict,
    validate,
    accept,
    clearedNc: clearedNc.size,
  };
}
export type NetAssignment = NonNullable<
  ReturnType<typeof prepareNetAssignment>
>;
