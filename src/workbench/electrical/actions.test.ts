import { describe, expect, it, vi } from "vitest";
import { createElectricalConnectivity, pruneComponentReferences } from "./actions";
import * as padGeometry from "./padGeometry";
import { fixtureComponent } from "./testFixtures";
import type { VisualPcb } from "../visual/model";

function fixture(): VisualPcb {
  return {
    id: "pcb",
    name: "PCB",
    layers: ["front", "back"],
    images: [],
    nets: [{ id: "n1", name: "SIG", color: "#e5484d" }],
    components: [fixtureComponent("r1", "R1"), fixtureComponent("r2", "R2")],
    traces: [
      {
        id: "t1",
        layerId: "front",
        width: 2,
        points: [
          { x: 0, y: 0 },
          { x: 9, y: 0 },
        ],
        startPad: { componentId: "r1", terminal: "1" },
        endPad: { componentId: "r2", terminal: "2" },
      },
    ],
    schematic: {
      units: [{ id: "u1", componentId: "r1", unit: 1, x: 0, y: 0, rotation: 0 }],
      wires: [
        {
          id: "w1",
          points: [
            { x: 0, y: 0 },
            { x: 10, y: 0 },
          ],
          start: { componentId: "r1", terminal: "1" },
        },
        {
          id: "w2",
          points: [
            { x: 0, y: 0 },
            { x: 0, y: 10 },
          ],
          connections: [
            { componentId: "r1", terminal: "2" },
            { componentId: "r2", terminal: "1" },
          ],
        },
      ],
      labels: [
        { id: "l1", x: 0, y: 0, netId: "n1", anchor: { componentId: "r1", terminal: "1" } },
        { id: "l2", x: 5, y: 0, netId: "n1" },
      ],
    },
  };
}

it("checks many unconnected placement pins without traversing unrelated wires", () => {
  const pcb = fixture();
  pcb.traces = [];
  pcb.components![1].x = 100;
  pcb.schematic!.labels = [];
  pcb.schematic!.wires = Array.from({length: 2000}, (_, i) => ({
    id: `unrelated-${i}`,
    points: [{x: 1000 + i * 10, y: 1000}, {x: 1005 + i * 10, y: 1000}],
  }));
  const points = pcb.schematic!.wires[0].points;
  const readPoints = vi.fn(() => points);
  Object.defineProperty(pcb.schematic!.wires[0], "points", {get: readPoints});
  const members = createElectricalConnectivity(pcb);
  for (let i = 0; i < 64; i++)
    expect(members(["r1:1"])).toEqual([expect.anything(), pcb.components![0].terminals[0]]);
  expect(readPoints).not.toHaveBeenCalled();
});

it("follows reversed wire chains, mid-wire anchors and free labels with live nets", () => {
  const pcb = fixture();
  pcb.traces = [];
  pcb.components![1].x = 100;
  pcb.schematic!.wires = [
    {id: "tail", points: [{x: 20, y: 0}, {x: 30, y: 0}], connections: [{componentId: "r2", terminal: "2"}]},
    {id: "middle", points: [{x: 10, y: 0}, {x: 20, y: 0}]},
    {id: "root", points: [{x: 0, y: 0}, {x: 10, y: 0}], start: {componentId: "r1", terminal: "1"}},
  ];
  pcb.schematic!.labels = [{id: "free", x: 25, y: 0, netId: "n1"}];
  const members = createElectricalConnectivity(pcb);
  const group = members(["r1:1"]);
  for (const wire of pcb.schematic!.wires) expect(group).toContain(wire);
  expect(group).toContain(pcb.components![1].terminals[1]);
  expect(group).toContain(pcb.schematic!.labels[0]);
  pcb.schematic!.wires[0].netId = "changed";
  expect(members(["r1:1"]).some(member => member.netId === "changed")).toBe(true);
});

it("builds pad geometry once for many pin checks and keeps net updates live", () => {
  const pcb=fixture();pcb.components![1].x=100;
  const contours=vi.spyOn(padGeometry,"padContours");
  try {
    const members=createElectricalConnectivity(pcb);
    for (const c of pcb.components!) for (const t of c.terminals) members([`${c.id}:${t.number}`]);
    expect(contours).toHaveBeenCalledTimes(4);
    pcb.components![0].terminals[0].netId="updated";
    const group=members(["r1:1"]);
    expect(group).toContain(pcb.components![0].terminals[0]);
    expect(group).toContain(pcb.schematic!.wires[0]);
    expect(group).toContain(pcb.schematic!.labels[0]);
    expect(group.some(member=>member.netId==="updated")).toBe(true);
    expect(contours).toHaveBeenCalledTimes(4);
    pcb.components![0].x=1000;pcb.schematic=undefined;
    expect(createElectricalConnectivity(pcb)(["r1:1"])).not.toContain(pcb.traces![0]);
  } finally {contours.mockRestore();}
});

it("resolves overlapping bulk seeds as the same union without duplicate members", () => {
  const pcb = fixture();
  const resolve = createElectricalConnectivity(pcb);
  const seeds = ["r1:1", "r1:2", "r2:1", "r2:2", "t1"];
  const expected = new Set(seeds.flatMap(seed => resolve([seed])));
  const bulk = resolve([...seeds, ...seeds]);
  expect(new Set(bulk)).toEqual(expected);
  expect(bulk).toHaveLength(expected.size);
});

describe("pruneComponentReferences", () => {
  it("strips every reference to the removed components but nothing else", () => {
    const pcb = fixture();
    pruneComponentReferences(pcb, ["r1"]);
    // Trace pad anchors pointing at r1 drop; r2's anchor survives
    expect(pcb.traces![0].startPad).toBeUndefined();
    expect(pcb.traces![0].endPad).toEqual({ componentId: "r2", terminal: "2" });
    // Schematic unit and anchored label for r1 are gone; the free label stays
    expect(pcb.schematic!.units).toEqual([]);
    expect(pcb.schematic!.labels.map((l) => l.id)).toEqual(["l2"]);
    // A wire anchored to a removed terminal is removed entirely, while a
    // mid-wire connection anchor is only filtered out
    expect(pcb.schematic!.wires.map((w) => w.id)).toEqual(["w2"]);
    expect(pcb.schematic!.wires[0].connections).toEqual([
      { componentId: "r2", terminal: "1" },
    ]);
  });

  it("is a no-op for an empty id list", () => {
    const pcb = fixture();
    const before = JSON.parse(JSON.stringify(pcb));
    pruneComponentReferences(pcb, []);
    expect(pcb).toEqual(before);
  });
});
