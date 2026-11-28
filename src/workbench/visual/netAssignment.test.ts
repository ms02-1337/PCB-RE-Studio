import { expect, it } from "vitest";
import { fixtureComponent } from "../electrical/testFixtures";
import type { VisualPcb } from "./model";
import { prepareNetAssignment } from "./netAssignment";

function fixture(): VisualPcb {
  const c = fixtureComponent();
  c.terminals[0].netId = "n26";
  delete c.terminals[1].netId;
  return {
    id: "p",
    name: "PCB",
    images: [],
    layers: ["front", "back"],
    pxPerMm: 1,
    components: [c],
    nets: ["gnd", "n23", "n24", "n25", "n26", "unrelated"].map((id) => ({
      id,
      name: id === "gnd" ? "GND" : id.toUpperCase(),
      color: "#aaaaaa",
    })),
    vias: [
      { id: "v23", x: 200, y: 200, diameter: 3, drill: 1, netId: "n23" },
      { id: "remote23", x: 900, y: 900, diameter: 3, drill: 1, netId: "n23" },
      { id: "free", x: 500, y: 500, diameter: 3, drill: 1 },
    ],
    traces: [
      {
        id: "t24",
        layerId: "front",
        width: 1,
        netId: "n24",
        points: [
          { x: 490, y: 500 },
          { x: 510, y: 500 },
        ],
      },
    ],
    zones: [
      {
        id: "z25",
        layerId: "front",
        netId: "n25",
        points: [
          { x: 700, y: 700 },
          { x: 710, y: 700 },
          { x: 710, y: 710 },
        ],
      },
    ],
    schematic: {
      units: [],
      wires: [
        {
          id: "w",
          points: [
            { x: 0, y: 0 },
            { x: 1, y: 0 },
          ],
          netId: "n23",
        },
      ],
      labels: [{ id: "l", x: 20, y: 20, netId: "n24" }],
    },
  };
}
it("plans one authorization per distinct source net, including physical contacts and remote net members", () => {
  const p = fixture(),
    before = structuredClone(p),
    plan = prepareNetAssignment(
      p,
      {
        copperIds: ["v23", "free", "z25", "v23"],
        componentIds: ["r1"],
        padIds: ["r1:1"],
      },
      "gnd",
    )!;
  const approved: string[] = [];
  while (plan.conflict()) {
    const [destination, source] = plan.conflict()!;
    expect(destination).toBe("gnd");
    approved.push(source);
    plan.accept(destination);
  }
  expect(approved.sort()).toEqual(["n23", "n24", "n25", "n26"]);
  expect(p).toEqual(before);
  expect(plan.next.vias!.every((v) => v.netId === "gnd")).toBe(true);
  expect(plan.next.traces![0].netId).toBe("gnd");
  expect(plan.next.zones![0].netId).toBe("gnd");
  expect(plan.next.components![0].terminals[0].netId).toBe("gnd");
  expect(plan.next.schematic!.wires[0].netId).toBe("gnd");
  expect(plan.next.schematic!.labels[0].netId).toBe("gnd");
  expect(plan.next.nets!.map((n) => n.id).sort()).toEqual(["gnd", "unrelated"]);
});
it("preserves original nets while authorization is incomplete and follows an alternate survivor", () => {
  const p = fixture(),
    before = structuredClone(p),
    plan = prepareNetAssignment(p, { copperIds: ["v23", "z25"] }, "gnd")!;
  expect(plan.conflict()).toEqual(["gnd", "n23"]);
  plan.accept("n23", "RENAMED");
  expect(plan.conflict()).toEqual(["n23", "n25"]);
  expect(plan.next.nets!.find((n) => n.id === "n23")!.name).toBe("RENAMED");
  expect(plan.validate("n25", "UNRELATED")).toMatch(/already exists/);
  expect(() => plan.accept("n25", "UNRELATED")).toThrow(/already exists/);
  expect(p).toEqual(before);
  plan.accept("n23");
  expect(plan.next.vias!.find((v) => v.id === "remote23")!.netId).toBe("n23");
});
it("creates a new net only in the draft, handles zones without conductivity and clears only selected assignments", () => {
  const p = fixture(),
    plan = prepareNetAssignment(
      p,
      { copperIds: ["z25"] },
      undefined,
      "NEW_GND",
    )!;
  expect(p.nets!.some((n) => n.name === "NEW_GND")).toBe(false);
  expect(plan.conflict()![1]).toBe("n25");
  plan.accept(plan.conflict()![0]);
  expect(plan.next.zones![0].netId).toBe(
    plan.next.nets!.find((n) => n.name === "NEW_GND")!.id,
  );
  const cleared = prepareNetAssignment(p, { copperIds: ["v23"] }, undefined)!;
  expect(cleared.conflict()).toBeUndefined();
  expect(cleared.next.vias![0].netId).toBeUndefined();
  expect(cleared.next.vias![1].netId).toBe("n23");
  expect(
    prepareNetAssignment(p, { copperIds: ["missing"] }, undefined, "EMPTY"),
  ).toBeUndefined();
  expect(() =>
    prepareNetAssignment(p, { copperIds: ["v23"] }, "missing"),
  ).toThrow(/no longer exists/);
});
it("resolves topology after clearing selected NC and reports the required NC authorization", () => {
  const p = fixture();
  p.components![0].terminals[0].nc = true;
  delete p.components![0].terminals[0].netId;
  p.traces![0].points = [
    { x: -5, y: 0 },
    { x: 0, y: 0 },
  ];
  const plan = prepareNetAssignment(p, { padIds: ["r1:1"] }, "gnd")!;
  expect(plan.clearedNc).toBe(1);
  expect(plan.conflict()).toEqual(["gnd", "n24"]);
  expect(plan.next.components![0].terminals[0].nc).toBe(false);
  expect(p.components![0].terminals[0].nc).toBe(true);
});
