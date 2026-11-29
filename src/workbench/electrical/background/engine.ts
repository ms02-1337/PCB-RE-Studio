import type { VisualPcb } from "../../visual/model";
import { netEditDraft } from "../../visual/netEdits";
import { prepareNetAssignment } from "../../visual/netAssignment";
import { createElectricalConnectivity } from "../actions";
import { prepareComponentReplacement } from "../componentReplacement";
import { componentProximities, padPoint } from "../domain";
import {
  distance,
  mergeNets,
  ncContacts,
  newNet,
  openTraceEnds,
  copperIndex,
} from "../../visual/copper";
import { createPcbIssueCollector } from "../../issues";
import { sameCopperGeometry } from "../../visual/copperGeometry";
import { apply, diff } from "./patch";
import type {
  Approval,
  Confirmation,
  BoardEdit,
  Request,
  Response,
} from "./protocol";
import { componentPose, copperPose } from "./protocol";

type Validation = Generator<Confirmation, VisualPcb, Approval>;
function* validate(previous: VisualPcb, edit: BoardEdit): Validation {
  if (edit.kind === "replace") {
    const plan = prepareComponentReplacement(
      previous,
      edit.componentId,
      edit.definition,
    );
    const component = plan.next.components!.find(
      (c) => c.id === edit.componentId,
    )!;
    component.definition = edit.definition;
    if (plan.detached.length)
      yield {
        title: "Disconnect terminals",
        description: `This edit disconnects ${plan.detached.join(", ")}. Attached wires or labels may be removed. Apply this component edit?`,
      };
    if (plan.newNcContacts.length) {
      yield {
        title: "Clear NC terminals",
        description: `Clear NC on ${plan.newNcContacts.length} contacted terminal(s) and connect?`,
      };
      const contacts = new Set(plan.newNcContacts);
      for (const c of plan.next.components ?? [])
        for (const t of c.terminals)
          if (contacts.has(`${c.id}:${t.number}`)) t.nc = false;
    }
    return yield* validate(previous, {
      kind: "geometry",
      changes: diff(previous, plan.next),
      seeds: component.terminals.map((t) => `${component.id}:${t.number}`),
      component: true,
      adopt: true,
      auto: false,
    });
  }
  if (edit.kind === "assign") {
    const plan = prepareNetAssignment(
      previous,
      edit.targets,
      edit.netId,
      edit.name,
    );
    if (!plan) return previous;
    if (plan.clearedNc)
      yield {
        title: "Clear NC terminals",
        description: `Clear NC on ${plan.clearedNc} terminal(s) and connect?`,
      };
    while (plan.conflict()) {
      const pair = plan.conflict()!;
      let description =
        "Authorize this net substitution. Cancelling leaves the whole assignment unchanged.";
      for (;;) {
        const answer = yield {
          title: "Join connected nets",
          description,
          choices: pair.map((id) => plan.next.nets!.find((n) => n.id === id)!),
        };
        const error = plan.validate(answer.choice ?? pair[0], answer.name);
        if (error) {
          description = error;
          continue;
        }
        plan.accept(answer.choice ?? pair[0], answer.name);
        break;
      }
    }
    return plan.next;
  }
  if (edit.targets?.length) {
    const ids = new Set(
      [
        ...(previous.components ?? []),
        ...(previous.traces ?? []),
        ...(previous.vias ?? []),
      ].map((element) => element.id),
    );
    if (edit.targets.some((id) => !ids.has(id)))
      throw new Error(
        "A snapped endpoint no longer exists. Redraw this connection.",
      );
  }
  const next = netEditDraft(apply(previous, edit.changes, true));
  const validNets = new Set(next.nets?.map((net) => net.id));
  for (const element of [
    ...(next.traces ?? []),
    ...(next.vias ?? []),
    ...(next.zones ?? []),
  ]) {
    if (element.netId && !validNets.has(element.netId)) delete element.netId;
  }
  const previousComponents = new Map(
    previous.components?.map((c) => [c.id, c]),
  );
  const components = new Map(next.components?.map((c) => [c.id, c]));
  const references = new Set<string>();
  for (const c of next.components ?? []) {
    const reference = c.reference.trim().toLowerCase();
    if (!reference || c.reference.length > 200 || references.has(reference))
      throw new Error(
        "Component references must be nonempty and unique within the PCB.",
      );
    references.add(reference);
    if (previousComponents.get(c.id)?.definition === c.definition) continue;
    if (
      c.definition.footprint.diagnostics.length ||
      c.definition.symbol?.diagnostics.length
    )
      throw new Error(
        "Resolve unsupported component geometry before applying.",
      );
    const pins = new Set(
      c.definition.symbol?.units.flatMap((u) => u.pins.map((p) => p.number)),
    );
    if (
      c.definition.symbol &&
      Object.entries(c.definition.pinMap).some(
        ([key, value]) =>
          value &&
          (!c.terminals.some((t) => t.number === key) || !pins.has(value)),
      )
    )
      throw new Error("Resolve invalid pin mappings before applying.");
  }
  for (const trace of next.traces ?? [])
    for (const [key, index] of [
      ["startPad", 0],
      ["endPad", trace.points.length - 1],
    ] as const) {
      const anchor = trace[key];
      if (!anchor) continue;
      const c = components.get(anchor.componentId),
        pad = c?.definition.footprint.pads.find(
          (p) => p.number === anchor.terminal,
        );
      if (
        !c ||
        !pad ||
        distance(trace.points[index], padPoint(c, pad, next.pxPerMm ?? 1)) >
          1e-5
      )
        delete trace[key];
    }
  const contacts = sameCopperGeometry(previous, next)
    ? []
    : ncContacts(
        next,
        edit.component && edit.added ? new Set([edit.added]) : undefined,
        !edit.component && edit.added ? new Set([edit.added]) : undefined,
      );
  const oldNc = new Set(contacts.length ? ncContacts(previous) : []),
    newNc = contacts.filter((id) => !oldNc.has(id));
  if (newNc.length) {
    yield {
      title: "Clear NC terminals",
      description: `This edit contacts ${newNc.length} NC terminal(s). Clear NC and connect?`,
    };
    for (const c of next.components ?? [])
      for (const t of c.terminals)
        if (newNc.includes(c.id + ":" + t.number)) t.nc = false;
  }
  if (edit.schematic) {
    const selected = new Set(edit.seeds);
    const nc = (next.components ?? []).flatMap((c) =>
      c.terminals.filter((t) => t.nc && selected.has(`${c.id}:${t.number}`)),
    );
    if (nc.length) {
      yield {
        title: "Clear NC terminals",
        description: `Clear NC on ${nc.length} terminal(s) and connect the schematic?`,
      };
      for (const terminal of nc) terminal.nc = false;
    }
  }
  if (!edit.seeds.length && !edit.schematic) return next;
  const geometricPins = edit.changes.some(change => change.path[0] === "schematic");
  let resolve = createElectricalConnectivity(next, geometricPins);
  const groups = edit.component
    ? edit.seeds.map((seed) => [seed])
    : [edit.seeds];
  const collect = (seeds: string[]) => [
      ...new Set([
        ...resolve(seeds),
        ...(next.schematic?.wires.filter((w) =>
          edit.schematic?.wireIds.includes(w.id),
        ) ?? []),
        ...(next.schematic?.labels.filter((l) =>
          edit.schematic?.labelIds.includes(l.id),
        ) ?? []),
      ]),
    ];
  for (const seeds of groups) {
    let members = collect(seeds);
    for (;;) {
      const ncMembers = members.filter(m => "nc" in m && m.nc);
      if (!ncMembers.length || !members.some(m => "points" in m && !("width" in m))) break;
      yield { title: "Clear NC terminals", description: `Clear NC on ${ncMembers.length} schematic contacts and connect?` };
      for (const member of ncMembers) if ("nc" in member) member.nc = false;
      resolve = createElectricalConnectivity(next, geometricPins);
      members = collect(seeds);
    }
    let ids = [
      ...new Set(
        [edit.schematic?.netId, ...members.map((m) => m.netId)].filter(
          (id): id is string => Boolean(id) && validNets.has(id!),
        ),
      ),
    ];
    let chosen: string | undefined = ids[0];
    // One approval per substitution, with the requested/first destination first.
    while (ids.length > 1) {
      const pair = ids.slice(0, 2);
      let description = "Choose the surviving net for this connection.";
      for (;;) {
        const answer = yield {
          title: "Join connected nets",
          description,
          choices: pair.map((id) => next.nets!.find((n) => n.id === id)!),
        };
        const survivor = answer.choice ?? pair[0],
          name = answer.name?.trim();
        if (!pair.includes(survivor)) {
          description = "Select one of the offered nets.";
          continue;
        }
        if (
          name &&
          next.nets?.some(
            (n) =>
              !pair.includes(n.id) &&
              n.name.toLowerCase() === name.toLowerCase(),
          )
        ) {
          description = "Net name already exists.";
          continue;
        }
        if (name) next.nets!.find((n) => n.id === survivor)!.name = name;
        mergeNets(next, pair, survivor);
        chosen = survivor;
        ids = [survivor, ...ids.slice(2)];
        break;
      }
    }
    chosen ??= edit.auto ? newNet(next).id : undefined;
    if (chosen && (edit.adopt || !edit.component))
      for (const member of members) member.netId = chosen;
  }
  return next;
}

/** The UI owns commits. Sync is the acknowledgement; proposed edits never mutate this mirror. */
export function createEngine() {
  const collectIssues = createPcbIssueCollector();
  let boards: Record<string, VisualPcb> = {};
  let session = -1,
    revision = -1;
  type BatchValidation = Generator<
    Confirmation,
    Record<string, VisualPcb>,
    Approval
  >;
  let pending:
    | {
        operation: number;
        generator: BatchValidation;
        count: number;
        result: IteratorResult<Confirmation, Record<string, VisualPcb>>;
      }
    | undefined;
  return (request: Request): Response => {
    const stamp = {
      session: request.session,
      revision: request.revision,
      operation: request.operation,
      pcbId: request.pcbId,
    };
    try {
      if (request.kind === "sync") {
        if (session !== request.session) {
          boards = {};
          session = request.session;
        }
        boards = apply(boards, request.changes);
        revision = request.revision;
        pending = undefined;
        return { ...stamp, kind: "ready" };
      }
      if (session !== request.session || revision !== request.revision)
        throw new Error("Worker revision is stale.");
      const pcb = boards[request.pcbId];
      if (!pcb) throw new Error("The PCB no longer exists.");
      if (request.kind === "diagnostics")
        return {
          ...stamp,
          kind: "diagnostics",
          data: {
            issues: collectIssues([pcb]),
            openEnds: openTraceEnds(pcb),
            spatial: copperIndex(pcb).tree,
            copperPoses: Object.fromEntries(
              [...(pcb.traces ?? []), ...(pcb.vias ?? [])].map((c) => [
                c.id,
                copperPose(c),
              ]),
            ),
            overlaps: componentProximities(
              pcb.components ?? [],
              pcb.pxPerMm ?? 1,
            ).map((pair) => [pair.a.id, pair.b.id]),
            componentPoses: Object.fromEntries(
              (pcb.components ?? []).map((c) => [
                c.id,
                componentPose(c, pcb.pxPerMm),
              ]),
            ),
            componentDefinitions: Object.fromEntries(
              (pcb.components ?? []).map((c) => [c.id, c.definition]),
            ),
          },
        };
      if (!pending || pending.operation !== request.operation) {
        const edits =
          request.edit.kind === "batch"
            ? request.edit.edits
            : [{ pcbId: request.pcbId, edit: request.edit }];
        const generator = (function* (): BatchValidation {
          const result: Record<string, VisualPcb> = {};
          for (const entry of edits) {
            const before = result[entry.pcbId] ?? boards[entry.pcbId];
            if (!before) throw new Error("A target PCB no longer exists.");
            result[entry.pcbId] = yield* validate(before, entry.edit);
          }
          const marks = new Set<string>();
          for (const board of Object.values({ ...boards, ...result }))
            for (const c of board.components ?? [])
              if (c.markingId) {
                if (marks.has(c.markingId))
                  throw new Error(
                    "A marking can be linked to only one electrical component.",
                  );
                marks.add(c.markingId);
              }
          return result;
        })();
        pending = {
          operation: request.operation,
          generator,
          count: 0,
          result: generator.next(),
        };
      }
      while (!pending.result.done && pending.count < request.approvals.length)
        pending.result = pending.generator.next(
          request.approvals[pending.count++],
        );
      return pending.result.done
        ? {
            ...stamp,
            kind: "patch",
            changes: diff(pcb, pending.result.value[request.pcbId] ?? pcb),
            boards:
              request.edit.kind === "batch"
                ? Object.fromEntries(
                    Object.entries(pending.result.value).map(([id, next]) => [
                      id,
                      diff(boards[id], next),
                    ]),
                  )
                : undefined,
          }
        : { ...stamp, kind: "confirm", confirmation: pending.result.value };
    } catch (error) {
      pending = undefined;
      return {
        ...stamp,
        kind: "error",
        message: error instanceof Error ? error.message : String(error),
      };
    }
  };
}
