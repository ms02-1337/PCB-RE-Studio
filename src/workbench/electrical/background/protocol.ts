import type { VisualPcb } from "../../visual/model";
import type { NetAssignmentTargets } from "../../visual/netAssignment";
import type { ProjectIssue } from "../../issues";
import type { CopperTree, openTraceEnds } from "../../visual/copper";
import type { Change } from "./patch";
import type { ComponentDefinition } from "../../../bridge/kicad";

export interface Stamp {
  session: number;
  revision: number;
  operation: number;
  pcbId: string;
}
export type BoardEdit =
  | { kind: "replace"; componentId: string; definition: ComponentDefinition }
  | {
      kind: "geometry";
      changes: Change[];
      seeds: string[];
      component: boolean;
      adopt: boolean;
      auto: boolean;
      added?: string;
      targets?: string[];
      schematic?: { wireIds: string[]; labelIds: string[]; netId?: string };
    }
  | {
      kind: "assign";
      targets: NetAssignmentTargets;
      netId?: string;
      name?: string;
    };
export type Edit =
  BoardEdit | { kind: "batch"; edits: { pcbId: string; edit: BoardEdit }[] };
export interface Approval {
  choice?: string;
  name?: string;
}
export const copperPose = (
  c:
    | NonNullable<VisualPcb["traces"]>[number]
    | NonNullable<VisualPcb["vias"]>[number],
) =>
  JSON.stringify(
    "points" in c
      ? [c.points, c.width, c.layerId]
      : [c.x, c.y, c.diameter, c.drill],
  );
export interface Confirmation {
  title: string;
  description: string;
  choices?: { id: string; name: string }[];
}
export interface Diagnostics {
  issues: ProjectIssue[];
  openEnds: ReturnType<typeof openTraceEnds>;
  spatial?: CopperTree;
  copperPoses: Record<string, string>;
  overlaps: [string, string][];
  componentPoses: Record<string, string>;
  componentDefinitions: Record<string, ComponentDefinition>;
}
export type Request = Stamp &
  (
    | { kind: "sync"; changes: Change[] }
    | { kind: "edit"; edit: Edit; approvals: Approval[] }
    | { kind: "diagnostics" }
  );
export const componentPose = (
  c: NonNullable<VisualPcb["components"]>[number],
  px: number | undefined,
) =>
  JSON.stringify([
    c.x,
    c.y,
    c.rotation,
    c.scale,
    c.flip,
    c.layerId,
    px,
    c.terminals.map((t) => [t.number, t.nc]),
  ]);
export type Response = Stamp &
  (
    | { kind: "ready" }
    | { kind: "patch"; changes: Change[]; boards?: Record<string, Change[]> }
    | { kind: "confirm"; confirmation: Confirmation }
    | { kind: "diagnostics"; data: Diagnostics }
    | { kind: "error"; message: string }
  );
export const electricalPcb = (p: VisualPcb): VisualPcb => ({
  id: p.id,
  name: p.name,
  layers: p.layers,
  images: p.images,
  pxPerMm: p.pxPerMm,
  components: p.components ?? [],
  traces: p.traces ?? [],
  vias: p.vias ?? [],
  zones: p.zones ?? [],
  nets: p.nets ?? [],
  schematic: p.schematic ?? { units: [], wires: [], labels: [] },
});
