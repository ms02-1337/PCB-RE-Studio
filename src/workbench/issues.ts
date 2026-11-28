import {
  componentProximities,
  componentWorldBounds,
  padPoint,
} from "./electrical/domain";
import {
  type Conductor,
} from "./visual/copper";
import { createIssueGeometry, type IssueGeometry } from "./issueGeometry";
import { sameCopperGeometry } from "./visual/copperGeometry";
import type { CopperTrace } from "./visual/model";
import type { VisualPcb } from "./visual/model";
import { duplicateRefdes } from "./placement/refdes";
import type { Component, Point, ProjectDoc } from "./placement/projectDoc";

export const issueCategories = [
  "Component issues",
  "Trace issues",
  "Electrical conflicts",
  "Unfinished work",
  "Data issues",
] as const;
export type IssueCategory = (typeof issueCategories)[number];
export type IssueSeverity = "Error" | "Warning" | "Unfinished";
const issueMessageOrder = new Intl.Collator(undefined, {numeric:true});
export interface IssueTarget {
  componentIds?: string[];
  traceId?: string;
  terminal?: string;
  layerId: string;
  point?: Point;
  bounds: { left: number; right: number; top: number; bottom: number };
}
export interface ProjectIssue {
  id: string;
  pcbId: string;
  pcbName: string;
  category: IssueCategory;
  severity: IssueSeverity;
  message: string;
  target?: IssueTarget;
  /** Board Mapping reveal: the scene tab plus every duplicated marking id.
   * Mapping issues carry no visual-canvas `target`. */
  mapping?: { tabId: string; componentIds: string[] };
}
export interface IssueReveal {
  issue: ProjectIssue;
  session: number;
  token: number;
}

/** Owned by the mounted browser; removed PCBs release their geometry. */
export function createPcbIssueCollector() {
  const contexts = new Map<string, {pcb: VisualPcb; geometry: IssueGeometry}>();
  return (pcbs: VisualPcb[]) => {
    const ids = new Set(pcbs.map(p=>p.id));
    for (const id of contexts.keys()) if (!ids.has(id)) contexts.delete(id);
    return pcbs.flatMap(pcb => {
      let entry = contexts.get(pcb.id);
      if (!entry || !sameCopperGeometry(entry.pcb, pcb)) {
        entry = {pcb, geometry:createIssueGeometry(pcb, entry?.geometry)};
        contexts.set(pcb.id, entry);
      }
      return collectPcbIssues(pcb, issueCategories, entry.geometry);
    });
  };
}

export function collectPcbIssues(pcb: VisualPcb, categories: readonly IssueCategory[] = issueCategories, geometry = createIssueGeometry(pcb)): ProjectIssue[] {
  const result: ProjectIssue[] = [];
  const components = pcb.components ?? [];
  const included = new Set(categories);
  const byId = new Map(components.map(c => [c.id,c]));
  const references = new Map<string,number>();
  for (const c of components) references.set(c.reference,(references.get(c.reference) ?? 0)+1);
  const boxesById = new Map<string,ReturnType<typeof componentWorldBounds>>();
  const target = (ids: string[], terminal?: string): IssueTarget => {
    const c = byId.get(ids[0])!;
    const boxes = ids
      .map(id => {
        if (!boxesById.has(id)) boxesById.set(id,componentWorldBounds(byId.get(id)!, pcb.pxPerMm ?? 1));
        return boxesById.get(id);
      })
      .filter((b) => !!b);
    const pad = terminal
      ? c.definition.footprint.pads.find((p) => p.number === terminal)
      : undefined;
    const point = pad ? padPoint(c, pad, pcb.pxPerMm ?? 1) : undefined;
    return {
      componentIds: ids,
      terminal,
      layerId: c.layerId,
      point,
      bounds: point
        ? {
            left: point.x - 10,
            right: point.x + 10,
            top: point.y - 10,
            bottom: point.y + 10,
          }
        : boxes.length
          ? {
              left: Math.min(...boxes.map((b) => b.minX)),
              right: Math.max(...boxes.map((b) => b.maxX)),
              top: Math.min(...boxes.map((b) => b.minY)),
              bottom: Math.max(...boxes.map((b) => b.maxY)),
            }
          : {
              left: c.x - 10,
              right: c.x + 10,
              top: c.y - 10,
              bottom: c.y + 10,
            },
    };
  };
  const add = (
    key: string,
    category: IssueCategory,
    severity: IssueSeverity,
    message: string,
    location?: IssueTarget,
  ) => {
    if (!included.has(category)) return;
    result.push({
      id: JSON.stringify([pcb.id, key]),
      pcbId: pcb.id,
      pcbName: pcb.name,
      category,
      severity,
      message,
      target: location,
    });
  };
  for (const c of components) {
    const loc = target([c.id]);
    const addComponent = (
      key: string,
      message: string,
      severity: IssueSeverity = "Unfinished",
      terminal?: string,
    ) =>
      add(
        `${c.id}/${key}`,
        severity === "Unfinished" ? "Unfinished work" : "Component issues",
        severity,
        `${c.reference || "Unnamed component"}${terminal ? `.${terminal}` : ""}: ${message}`,
        terminal ? target([c.id], terminal) : loc,
      );
    if (
      !c.reference.trim() ||
      (references.get(c.reference) ?? 0) > 1
    )
      addComponent("reference", "empty or duplicate reference", "Error");
    if (!pcb.layers.includes(c.layerId))
      addComponent(
        "layer",
        "layer no longer exists on this PCB (save is blocked)",
        "Error",
      );
    for (const [kind, diagnostics] of [
      ["Footprint", c.definition.footprint.diagnostics],
      ["Symbol", c.definition.symbol?.diagnostics ?? []],
    ] as const)
      diagnostics.forEach((d, i) =>
        addComponent(`${kind}/${i}`, `${kind}: ${d}`, "Error"),
      );
    const pins = new Set(
      c.definition.symbol?.units.flatMap((u) => u.pins.map((p) => p.number)) ??
        [],
    );
    if (
      c.definition.symbol &&
      Object.entries(c.definition.pinMap).some(
        ([pad, pin]) =>
          !c.terminals.some((t) => t.number === pad) || !pins.has(pin),
      )
    )
      addComponent(
        "invalid-map",
        "pin mapping references a missing pad or symbol pin",
        "Error",
      );
    if (included.has("Unfinished work") && !c.definition.symbol)
      addComponent("generic", "generic symbol needs identification");
    else if (
      included.has("Unfinished work") && [...pins].some((pin) => !Object.values(c.definition.pinMap).includes(pin))
    )
      addComponent("symbol-map", "symbol pins remain unmapped to PCB pads");
    for (const t of c.terminals) {
      if (!included.has("Unfinished work") && !included.has("Electrical conflicts")) break;
      if (c.definition.symbol && !c.definition.pinMap[t.number])
        addComponent(
          `unmapped/${t.number}`,
          "unmapped terminal",
          "Unfinished",
          t.number,
        );
      if (!t.netId && !t.nc)
        addComponent(
          `unassigned/${t.number}`,
          "unassigned terminal",
          "Unfinished",
          t.number,
        );
      if (t.netId && t.nc)
        add(
          `${c.id}/nc-net/${t.number}`,
          "Electrical conflicts",
          "Error",
          `${c.reference}.${t.number}: both NC and assigned to a net`,
          target([c.id], t.number),
        );
    }
  }
  for (const pair of included.has("Component issues") ? componentProximities(components, pcb.pxPerMm ?? 1) : [])
    add(
      `pair/${[pair.a.id, pair.b.id].sort().join("/")}`,
      "Component issues",
      "Warning",
      `${pair.a.reference} ${pair.overlapping ? "overlaps" : "near"} ${pair.b.reference}${pair.overlapping ? "" : ` (${pair.gapMm.toFixed(2)} ${pcb.pxPerMm ? "mm" : "px"})`}`,
      target([pair.a.id, pair.b.id]),
    );
  for (const end of included.has("Trace issues") ? geometry.ends() : []) {
    const trace = pcb.traces!.find((t) => t.id === end.traceId)!;
    const start = trace.points[0];
    const side =
      start.x === end.point.x && start.y === end.point.y ? "start" : "end";
    add(
      `${end.traceId}/${side}`,
      "Trace issues",
      "Warning",
      `Trace ${end.traceId}: ${side} is not connected`,
      {
        traceId: end.traceId,
        layerId: end.layerId,
        point: end.point,
        bounds: {
          left: end.point.x - 10,
          right: end.point.x + 10,
          top: end.point.y - 10,
          bottom: end.point.y + 10,
        },
      },
    );
  }
  const nc = new Set(included.has("Electrical conflicts") ? geometry.nc() : []);
  for (const c of components)
    for (const t of c.terminals)
      if (nc.has(`${c.id}:${t.number}`))
        add(
          `${c.id}/nc-contact/${t.number}`,
          "Electrical conflicts",
          "Error",
          `${c.reference}.${t.number}: NC copper contact`,
          target([c.id], t.number),
        );
  // Definite shorts: conductors that physically touch while carrying two
  // different named nets (unassigned copper is "unfinished", not a short).
  // Same geometry primitives as the copper editor, via copperIndex+touches.
  if (included.has("Electrical conflicts")) {
    // Cached contacts describe geometry only. Bind nets from THIS revision,
    // including after merges, clearing assignments, undo and redo.
    const netsByElement = new Map([
      ...(pcb.traces ?? []).map(c=>[c.id,c.netId] as const),
      ...(pcb.vias ?? []).map(c=>[c.id,c.netId] as const),
      ...components.flatMap(c=>c.terminals.map(t=>[`${c.id}:${t.number}`,t.netId] as const)),
    ]);
    const netOf = (c: Conductor) => netsByElement.get("padTerminal" in c ? c.padTerminal : c.id);
    const netName = (id: string) =>
      pcb.nets?.find((n) => n.id === id)?.name ?? id;
    const describe = (c: Conductor) =>
      "padTerminal" in c
        ? `${components.find((x) => x.id === c.attachment.componentId)?.reference ?? "?"}.${c.attachment.terminal}`
        : "points" in c
          ? `trace ${(c as CopperTrace).id}`
          : `via ${(c as { id: string }).id}`;
    const focus = (c: Conductor): Point => {
      const point = "padTerminal" in c ? c.padCenter : "points" in c ? c.points[0] : c;
      return {x:point.x, y:point.y};
    };
    for (const [a,b] of geometry.contacts()) {
        const aNet = netOf(a), bNet = netOf(b);
        if (!aNet || !bNet || aNet === bNet) continue;
        const at = focus(a);
        // Vias carry no layerId (they span all layers); reveal through the
        // touching layered conductor, or the board's first layer.
        const layerId =
          "points" in a ? a.layerId : "points" in b ? b.layerId : pcb.layers[0];
        add(
          `short/${[a.id, b.id].sort().join("~")}`,
          "Electrical conflicts",
          "Error",
          `${netName(aNet)} (${describe(a)}) touches ${netName(bNet)} (${describe(b)})`,
          {
            layerId,
            point: at,
            bounds: {
              left: at.x - 10,
              right: at.x + 10,
              top: at.y - 10,
              bottom: at.y + 10,
            },
          },
        );
    }
  }
  return result.sort(
    (a, b) =>
      issueMessageOrder.compare(a.message,b.message) ||
      a.id.localeCompare(b.id),
  );
}

/** Board Mapping issues from the committed doc: one Component issues Error
 * per refdes shared by two or more markings on the SAME mapping tab, and one
 * per marking whose refdes is empty or whitespace — exactly the refdes rules
 * the backend validator (and therefore Save) enforces; the same ID on two
 * different tabs is one part seen in two photographs, not a conflict. Reveal
 * switches to the duplicated markings' mapping tab and selects them all. */
export function collectMappingIssues(doc: ProjectDoc): ProjectIssue[] {
  const tabName = (tabId: string | undefined) =>
    doc.mappingTabs?.find((tab) => tab.id === tabId)?.name ?? "unassigned tab";
  const typeName = (typeId: string) =>
    doc.types.find((type) => type.id === typeId)?.name ?? "";
  const result: ProjectIssue[] = [];
  for (const component of doc.components) {
    if (component.refdes.trim()) continue;
    const name = typeName(component.typeId);
    result.push({
      id: JSON.stringify(["mapping", "blank-refdes", component.id]),
      pcbId: "board-mapping",
      pcbName: "Board Mapping",
      category: "Component issues",
      severity: "Error",
      message: `${name ? `${name} m` : "A m"}arking on ${tabName(component.mappingTabId)} has no component ID - saving is blocked`,
      mapping: { tabId: component.mappingTabId ?? "", componentIds: [component.id] },
    });
  }
  for (const refdes of duplicateRefdes(doc.components)) {
    // Tab-scoped duplicates: group members per mapping tab, so one ID
    // duplicated on two tabs yields two independent in-tab issues.
    const byTab = new Map<string, Component[]>();
    for (const member of doc.components) {
      if (member.refdes !== refdes) continue;
      const key = member.mappingTabId ?? "";
      const group = byTab.get(key);
      if (group) group.push(member);
      else byTab.set(key, [member]);
    }
    for (const members of byTab.values()) {
      if (members.length < 2) continue;
      result.push({
        id: JSON.stringify(["mapping", members[0].mappingTabId ?? "", refdes]),
        pcbId: "board-mapping",
        pcbName: "Board Mapping",
        category: "Component issues",
        severity: "Error",
        message: `Refdes ${refdes} is used by ${members.length} markings on ${tabName(members[0].mappingTabId)} - saving is blocked`,
        mapping: { tabId: members[0].mappingTabId ?? "", componentIds: members.map((member) => member.id) },
      });
    }
  }
  return result.sort(
    (a, b) =>
      a.message.localeCompare(b.message, undefined, { numeric: true }) ||
      a.id.localeCompare(b.id),
  );
}

/** Every committed document location that references an asset hash, grouped
 * per hash. Mirrors the backend's referenced_hashes exactly: board photos,
 * visual PCB images, and component datasheets/photos (imageNames keys are
 * display metadata only and never create references). */
export interface AssetUsage {
  hash: string;
  components: { id: string; refdes: string }[];
  boards: { id: string; name: string }[];
  pcbs: { id: string; name: string }[];
}

export function collectAssetUsages(doc: ProjectDoc): AssetUsage[] {
  const usages = new Map<string, AssetUsage>();
  const usage = (hash: string): AssetUsage => {
    let entry = usages.get(hash);
    if (!entry) {
      entry = { hash, components: [], boards: [], pcbs: [] };
      usages.set(hash, entry);
    }
    return entry;
  };
  for (const board of doc.boards) {
    usage(board.assetHash).boards.push({ id: board.id, name: board.name });
  }
  for (const pcb of doc.visualEditor?.pcbs ?? []) {
    for (const image of pcb.images) {
      const entry = usage(image.assetHash);
      if (!entry.pcbs.some((existing) => existing.id === pcb.id)) {
        entry.pcbs.push({ id: pcb.id, name: pcb.name });
      }
    }
  }
  for (const component of doc.components) {
    for (const hash of [component.datasheetHash, component.imageHash, ...(component.imageHashes ?? [])]) {
      if (!hash) continue;
      const entry = usage(hash);
      if (!entry.components.some((existing) => existing.id === component.id)) {
        entry.components.push({ id: component.id, refdes: component.refdes });
      }
    }
  }
  return [...usages.values()];
}

/** Converts probed-missing asset usages into Data issues Errors. The probe
 * uses the same staging-then-container blob lookup a save performs, so every
 * row here predicts exactly what the next save would refuse. Component and
 * board dangles reveal through Board Mapping (the scene tab that owns them);
 * PCB-image dangles carry no canvas target and only name their PCB. */
export function collectAssetIssues(doc: ProjectDoc, dangling: AssetUsage[]): ProjectIssue[] {
  const result = dangling.map((usage) => {
    const owners = [
      ...usage.components.map((component) => component.refdes),
      ...usage.boards.map((board) => board.name),
      ...usage.pcbs.map((pcb) => pcb.name),
    ].join(", ");
    const onMapping = usage.components.length > 0 || usage.boards.length > 0;
    const issue: ProjectIssue = {
      id: JSON.stringify(["asset", usage.hash]),
      pcbId: onMapping ? "board-mapping" : (usage.pcbs[0]?.id ?? "board-mapping"),
      pcbName: onMapping ? "Board Mapping" : (usage.pcbs[0]?.name ?? "Board Mapping"),
      category: "Data issues",
      severity: "Error",
      message: `Missing asset ${usage.hash.slice(0, 12)}… referenced by ${owners} - saving is blocked until the source file is re-attached`,
    };
    if (usage.components.length) {
      const tabId =
        doc.components.find((component) => component.id === usage.components[0].id)?.mappingTabId ?? "";
      issue.mapping = { tabId, componentIds: usage.components.map((component) => component.id) };
    } else if (usage.boards.length) {
      const tabId =
        doc.mappingTabs?.find((tab) => tab.boardIds.includes(usage.boards[0].id))?.id ?? "";
      issue.mapping = { tabId, componentIds: [] };
    }
    return issue;
  });
  return result.sort(
    (a, b) =>
      a.message.localeCompare(b.message, undefined, { numeric: true }) ||
      a.id.localeCompare(b.id),
  );
}
