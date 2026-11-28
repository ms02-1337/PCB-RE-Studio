import { describe, expect, it, vi } from "vitest";
import * as copper from "./visual/copper";
import { collectAssetIssues, collectAssetUsages, collectMappingIssues, collectPcbIssues } from "./issues";
import { fixtureComponent } from "./electrical/testFixtures";
import type { VisualPcb } from "./visual/model";
import type { Component, ProjectDoc } from "./placement/projectDoc";

const pcb = (): VisualPcb => ({
  id: "board",
  name: "Main",
  layers: ["front", "back"],
  images: [],
  pxPerMm: 10,
});
describe("project issues", () => {
  it("collects the inspector's component issues without running board-wide copper diagnostics", () => {
    const p=pcb();p.components=[fixtureComponent(),fixtureComponent("r2","R2")];
    const expected=collectPcbIssues(p).filter(issue=>issue.category==="Component issues");
    const nc=vi.spyOn(copper,"ncContacts"),ends=vi.spyOn(copper,"openTraceEnds"),index=vi.spyOn(copper,"copperIndex");
    try {
      expect(collectPcbIssues(p,["Component issues"])).toEqual(expected);
      expect(nc).not.toHaveBeenCalled();expect(ends).not.toHaveBeenCalled();expect(index).not.toHaveBeenCalled();
    } finally {nc.mockRestore();ends.mockRestore();index.mockRestore();}
  });
  it("keeps healthy components clear and does not mutate source data", () => {
    const p = pcb();
    p.components = [fixtureComponent()];
    const before = JSON.stringify(p);
    expect(collectPcbIssues(p)).toEqual([]);
    expect(JSON.stringify(p)).toBe(before);
  });
  it("separates invalid library data, assignments and unfinished identification", () => {
    const p = pcb(),
      c = fixtureComponent();
    p.components = [c];
    c.definition.footprint.diagnostics = ["Unsupported arc"];
    c.definition.pinMap["1"] = "missing";
    c.terminals[0] = { number: "1", nc: true, netId: "signal" };
    c.terminals[1] = { number: "2" };
    const rows = collectPcbIssues(p);
    expect(
      rows.some(
        (r) =>
          r.category === "Component issues" &&
          r.severity === "Error" &&
          r.message.includes("missing pad"),
      ),
    ).toBe(true);
    expect(
      rows.some(
        (r) =>
          r.category === "Electrical conflicts" && r.target?.terminal === "1",
      ),
    ).toBe(true);
    expect(
      rows.some(
        (r) => r.severity === "Unfinished" && r.message.includes("unassigned"),
      ),
    ).toBe(true);
    c.definition.symbol = undefined;
    expect(
      collectPcbIssues(p).some((r) => r.message.includes("generic symbol")),
    ).toBe(true);
  });
  it("counts proximity pairs once on the same layer only", () => {
    const p = pcb();
    p.components = [fixtureComponent(), fixtureComponent("r2", "R2")];
    expect(
      collectPcbIssues(p).filter((r) => r.message.includes("overlaps")),
    ).toHaveLength(1);
    p.components[1].layerId = "back";
    expect(collectPcbIssues(p)).toHaveLength(0);
  });
  it("flags a component whose layer no longer exists (save is blocked)", () => {
    const p = pcb();
    p.components = [fixtureComponent()];
    p.components[0].layerId = "ghost";
    expect(
      collectPcbIssues(p).some(
        (r) =>
          r.category === "Component issues" &&
          r.severity === "Error" &&
          r.message.includes("layer no longer exists"),
      ),
    ).toBe(true);
  });
  it("flags touching conductors that carry different nets", () => {
    const p = pcb();
    p.nets = [
      { id: "a", name: "A", color: "#ff0000" },
      { id: "b", name: "B", color: "#00ff00" },
    ];
    p.traces = [
      {
        id: "t1",
        layerId: "front",
        width: 2,
        netId: "a",
        points: [
          { x: 0, y: 0 },
          { x: 20, y: 0 },
        ],
      },
      {
        id: "t2",
        layerId: "front",
        width: 2,
        netId: "b",
        points: [
          { x: 19, y: 0 },
          { x: 40, y: 0 },
        ],
      },
      // Same geometry on the other layer: no contact, no issue.
      {
        id: "t3",
        layerId: "back",
        width: 2,
        netId: "b",
        points: [
          { x: 0, y: 0 },
          { x: 20, y: 0 },
        ],
      },
      // Unassigned copper touching a net is unfinished work, not a short.
      {
        id: "t4",
        layerId: "front",
        width: 2,
        points: [
          { x: -10, y: 0 },
          { x: 1, y: 0 },
        ],
      },
    ];
    const shorts = collectPcbIssues(p).filter((r) =>
      r.id.includes("short"),
    );
    expect(shorts).toHaveLength(1);
    expect(shorts[0].category).toBe("Electrical conflicts");
    expect(shorts[0].severity).toBe("Error");
    expect(shorts[0].message).toContain("A (trace t1)");
    expect(shorts[0].message).toContain("B (trace t2)");
  });
  it("counts endpoints separately, keeps identities stable, and ignores logical membership and zones", () => {
    const p = pcb();
    p.traces = [
      {
        id: "t",
        layerId: "front",
        width: 1,
        netId: "n",
        points: [
          { x: 0, y: 0 },
          { x: 100, y: 0 },
        ],
      },
    ];
    p.zones = [
      {
        id: "z",
        layerId: "front",
        netId: "n",
        points: [
          { x: -10, y: -10 },
          { x: 110, y: -10 },
          { x: 110, y: 10 },
          { x: -10, y: 10 },
        ],
      },
    ];
    const rows = collectPcbIssues(p);
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.id)).size).toBe(2);
    p.traces[0].points[1].x = 200;
    expect(collectPcbIssues(p).map((r) => r.id)).toEqual(rows.map((r) => r.id));
    p.traces[0].points[1] = { x: 0, y: 0 };
    expect(collectPcbIssues(p)).toHaveLength(0);
  });
  it("closes an endpoint against a via and identifies NC pad contact", () => {
    const p = pcb();
    p.components = [fixtureComponent()];
    p.components[0].terminals[0] = { number: "1", nc: true };
    p.traces = [
      {
        id: "t",
        layerId: "front",
        width: 1,
        points: [
          { x: -10, y: 0 },
          { x: 100, y: 0 },
        ],
      },
    ];
    p.vias = [{ id: "v", x: 100, y: 0, diameter: 4, drill: 1 }];
    // NC pads deliberately do not close physical endpoint indicators.
    expect(
      collectPcbIssues(p).filter((r) => r.category === "Trace issues"),
    ).toHaveLength(1);
    expect(
      collectPcbIssues(p).some((r) => r.message.includes("NC copper contact")),
    ).toBe(true);
  });
});

describe("board mapping issues", () => {
  const component = (id: string, refdes: string, mappingTabId = "tab") => ({
    id,
    boardId: "b",
    refdes,
    typeId: "ic",
    shape: { rect: { x: 0, y: 0, w: 10, h: 10 } },
    status: "identified" as const,
    locked: false,
    mappingTabId,
  });
  const doc = (...components: ReturnType<typeof component>[]): ProjectDoc => ({
    schemaVersion: 1,
    name: "Project",
    createdAt: "2026-11-15T00:00:00Z",
    updatedAt: "2026-11-15T00:00:00Z",
    types: [{ id: "ic", name: "IC", color: "#111111", prefix: "U" }],
    boards: [],
    components,
    assets: {},
    mappingTabs: [{ id: "tab", name: "Board 1", boardIds: ["b"] }, { id: "tab2", name: "Board 2", boardIds: [] }],
  });

  it("reports each duplicated refdes once as a blocking error naming all members", () => {
    const rows = collectMappingIssues(doc(component("c1", "U1"), component("c2", "U1"), component("c3", "R1")));
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row.category).toBe("Component issues");
    expect(row.severity).toBe("Error");
    expect(row.pcbId).toBe("board-mapping");
    expect(row.message).toContain("U1");
    expect(row.message).toContain("2 markings");
    expect(row.message).toContain("Board 1");
    expect(row.message).toContain("saving is blocked");
    expect(row.mapping).toEqual({ tabId: "tab", componentIds: ["c1", "c2"] });
    // Stable identity across scans (expandable rows key on it).
    expect(collectMappingIssues(doc(component("c1", "U1"), component("c2", "U1")))).toEqual(rows);
  });

  it("stays silent while refdes values are unique", () => {
    expect(collectMappingIssues(doc(component("c1", "U1"), component("c2", "U2")))).toEqual([]);
    expect(collectMappingIssues(doc())).toEqual([]);
  });

  it("reports blank component IDs as one blocking error each, never as duplicates", () => {
    const rows = collectMappingIssues(doc(component("c1", ""), component("c2", "  ")));
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.category === "Component issues" && row.severity === "Error")).toBe(true);
    expect(rows[0].message).toBe("IC marking on Board 1 has no component ID - saving is blocked");
    expect(rows[0].mapping).toEqual({ tabId: "tab", componentIds: ["c1"] });
    expect(rows[1].mapping).toEqual({ tabId: "tab", componentIds: ["c2"] });
    // Distinct rows key on the component, and blanks never masquerade as
    // duplicate refdes rows (the backend counts duplicates among non-empty
    // refdes only).
    expect(new Set(rows.map((row) => row.id)).size).toBe(2);
    expect(rows.every((row) => !row.message.includes("used by"))).toBe(true);
    // Unknown type falls back to the generic phrasing.
    const untyped = doc(component("c1", ""));
    untyped.types = [];
    expect(collectMappingIssues(untyped)[0].message).toBe(
      "A marking on Board 1 has no component ID - saving is blocked",
    );
  });

  it("flags duplicates only within a tab: the same ID on two tabs is legal", () => {
    // One part photographed on two tabs is not a conflict.
    expect(
      collectMappingIssues(doc(component("c1", "U1", "tab"), component("c2", "U1", "tab2"))),
    ).toEqual([]);
    // Duplicated on two tabs separately: two independent in-tab issues.
    const rows = collectMappingIssues(doc(
      component("c1", "U1", "tab"),
      component("c2", "U1", "tab"),
      component("c3", "U1", "tab2"),
      component("c4", "U1", "tab2"),
    ));
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.mapping)).toEqual([
      { tabId: "tab", componentIds: ["c1", "c2"] },
      { tabId: "tab2", componentIds: ["c3", "c4"] },
    ]);
    expect(rows.every((row) => row.message.includes("2 markings"))).toBe(true);
    expect(rows.every((row) => row.message.includes("saving is blocked"))).toBe(true);
  });
});

describe("dangling asset issues", () => {
  const assetComponent = (
    id: string,
    refdes: string,
    hashes: { datasheetHash?: string; imageHash?: string; imageHashes?: string[] } = {},
  ): Component => ({
    id,
    boardId: "b",
    refdes,
    typeId: "t",
    shape: { rect: { x: 0, y: 0, w: 10, h: 10 } },
    status: "identified",
    locked: false,
    mappingTabId: "tab",
    ...hashes,
  });
  const doc = (): ProjectDoc => ({
    schemaVersion: 1,
    name: "Project",
    createdAt: "2026-11-15T00:00:00Z",
    updatedAt: "2026-11-15T00:00:00Z",
    types: [],
    boards: [
      { id: "b", name: "Board b", assetHash: "boardhash", width: 100, height: 60 },
    ],
    components: [
      assetComponent("c1", "U1", { datasheetHash: "sheet", imageHash: "shared" }),
      assetComponent("c2", "U2", { imageHashes: ["shared"] }),
    ],
    assets: {},
    mappingTabs: [{ id: "tab", name: "Board 1", boardIds: ["b"] }],
    visualEditor: {
      activePcbId: "p",
      pcbs: [
        {
          id: "p",
          name: "Main PCB",
          layers: ["front"],
          images: [
            {
              id: "i",
              name: "photo.png",
              assetHash: "pcbimg",
              width: 100,
              height: 60,
              x: 0,
              y: 0,
              flipH: false,
              flipV: false,
              visible: true,
              opacity: 1,
              locked: false,
            },
          ],
        },
      ],
    },
  });

  it("groups references per hash across boards, pcb images and components", () => {
    const usages = collectAssetUsages(doc());
    expect(usages.map((usage) => usage.hash)).toEqual([
      "boardhash",
      "pcbimg",
      "sheet",
      "shared",
    ]);
    const shared = usages.find((usage) => usage.hash === "shared");
    expect(shared?.components.map((c) => c.id)).toEqual(["c1", "c2"]);
    expect(shared?.boards).toEqual([]);
    expect(shared?.pcbs).toEqual([]);
    const boardHash = usages.find((usage) => usage.hash === "boardhash");
    expect(boardHash?.boards.map((b) => b.id)).toEqual(["b"]);
    expect(boardHash?.components).toEqual([]);
    const pcbImg = usages.find((usage) => usage.hash === "pcbimg");
    expect(pcbImg?.pcbs.map((p) => p.id)).toEqual(["p"]);
  });

  it("flags a dangling component asset as a blocking Data issues error with a mapping reveal", () => {
    const rows = collectAssetIssues(doc(), [
      {
        hash: "shared",
        components: [
          { id: "c1", refdes: "U1" },
          { id: "c2", refdes: "U2" },
        ],
        boards: [],
        pcbs: [],
      },
    ]);
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row.category).toBe("Data issues");
    expect(row.severity).toBe("Error");
    expect(row.pcbId).toBe("board-mapping");
    expect(row.pcbName).toBe("Board Mapping");
    expect(row.message).toContain("shared");
    expect(row.message).toContain("U1, U2");
    expect(row.message).toContain("saving is blocked");
    expect(row.mapping).toEqual({ tabId: "tab", componentIds: ["c1", "c2"] });
    expect(collectAssetIssues(doc(), [])).toEqual([]);
  });

  it("routes board-photo dangles to their mapping tab and pcb-image dangles to their pcb", () => {
    const rows = collectAssetIssues(doc(), [
      { hash: "boardhash", components: [], boards: [{ id: "b", name: "Board b" }], pcbs: [] },
      { hash: "pcbimg", components: [], boards: [], pcbs: [{ id: "p", name: "Main PCB" }] },
    ]);
    const boardRow = rows.find((row) => row.id.includes("boardhash"));
    expect(boardRow?.pcbId).toBe("board-mapping");
    expect(boardRow?.mapping).toEqual({ tabId: "tab", componentIds: [] });
    const pcbRow = rows.find((row) => row.id.includes("pcbimg"));
    expect(pcbRow?.pcbId).toBe("p");
    expect(pcbRow?.pcbName).toBe("Main PCB");
    expect(pcbRow?.mapping).toBeUndefined();
    expect(pcbRow?.target).toBeUndefined();
  });
});
