import { describe, it, expect, vi } from "vitest";
import * as padGeometry from "../electrical/padGeometry";
import {
  openTraceEnds,
  layerResizePlan,
  connected,
  inside,
  mergeNets,
  ncContacts,
  newNet,
  touches,
  validPolygon,
  mirrorZonePoints,
} from "./copper";
import { newVisualPcb, type CopperTrace, type CopperVia } from "./model";
import { fixtureComponent } from "../electrical/testFixtures";
const trace = (id: string, layerId = "front", y = 0): CopperTrace => ({
  id,
  layerId,
  width: 2,
  points: [
    { x: 0, y },
    { x: 20, y },
  ],
});
const via = (id: string, x = 10, y = 0): CopperVia => ({
  id,
  x,
  y,
  diameter: 4,
  drill: 2,
});
describe("copper geometry", () => {
  it("retains NC edge contacts within the existing geometry tolerance", () => {
    const p=newVisualPcb(),c=fixtureComponent();p.components=[c];
    c.terminals[0].nc=true;delete c.terminals[0].netId;
    p.traces=[{id:"edge",layerId:c.layerId,width:1,points:[{x:5e-9,y:-5},{x:5e-9,y:5}]}];
    expect(ncContacts(p)).toEqual(["r1:1"]);
    p.traces[0].points.forEach(point=>point.x=1e-4);
    expect(ncContacts(p)).toEqual([]);
  });
  it("avoids NC geometry work when unused and builds it once for multiple NC terminals", () => {
    const p=newVisualPcb();p.components=[fixtureComponent(),fixtureComponent("r2","R2")];
    const contours=vi.spyOn(padGeometry,"padContours");
    try {
      expect(ncContacts(p)).toEqual([]);expect(contours).not.toHaveBeenCalled();
      p.components[0].terminals.forEach(t=>{t.nc=true;delete t.netId;});
      expect(ncContacts(p).sort()).toEqual(["r1:1","r1:2"]);
      expect(contours).toHaveBeenCalledTimes(4);
      p.components[1].x=1000;
      expect(ncContacts(p)).toEqual([]);
    } finally {contours.mockRestore();}
  });
  it("requires a destination and reports nets joined by layer removal", () => {
    const p = newVisualPcb();
    p.layers = ["front", "inner", "back"];
    const a = newNet(p),
      b = newNet(p);
    p.traces = [
      { ...trace("a", "front"), netId: a.id },
      { ...trace("b", "inner"), netId: b.id },
    ];
    expect(layerResizePlan(p, 2)).toBeNull();
    const plan = layerResizePlan(p, 2, "front")!;
    expect(plan.conflicts.sort()).toEqual([a.id, b.id].sort());
    expect(plan.next.traces![1].layerId).toBe("front");
    expect(p.traces[1].layerId).toBe("inner");
  });
  it("moves components off removed layers onto the surviving front layer", () => {
    const p = newVisualPcb();
    const [front, back] = p.layers;
    p.components = [
      {
        id: "c1",
        definition: {
          id: "d",
          name: "D",
          partName: "",
          value: "",
          referencePrefix: "U",
          footprint: {
            id: "f",
            name: "F",
            source: "",
            raw: "",
            pads: [],
            graphics: [],
            diagnostics: [],
          },
          pinMap: {},
        },
        reference: "U1",
        value: "",
        partName: "",
        x: 0,
        y: 0,
        layerId: back,
        rotation: 0,
        scale: 1,
        terminals: [],
      },
    ];
    const plan = layerResizePlan(p, 1)!;
    // Collapsing to one layer keeps the former front; the back-placed part
    // joins it so its layerId never dangles (native save rejects that).
    expect(plan.next.layers).toEqual([front]);
    expect(plan.next.components![0].layerId).toBe(front);
    expect(p.components[0].layerId).toBe(back); // original pcb untouched
  });
  it("joins parallel overlap and tangency, but separates layers", () => {
    expect(touches(trace("a"), trace("b", "front", 2))).toBe(true);
    expect(touches(trace("a"), trace("b", "front", 2.01))).toBe(false);
    expect(touches(trace("a"), trace("b", "back"))).toBe(false);
  });
  it("joins through vias across layers, ignoring zones", () => {
    const p = newVisualPcb();
    p.traces = [trace("a"), trace("b", "back")];
    p.vias = [via("v")];
    p.zones = [
      {
        id: "zone",
        layerId: "front",
        points: [
          { x: -10, y: -10 },
          { x: 30, y: -10 },
          { x: 30, y: 30 },
        ],
      },
    ];
    expect(
      connected(p, ["a"])
        .map((e) => e.id)
        .sort(),
    ).toEqual(["a", "b", "v"]);
  });
  it("does not count copper entirely inside a drill as contact", () => {
    const tiny = {
      ...trace("tiny"),
      width: 0.1,
      points: [
        { x: 9.9, y: 0 },
        { x: 10.1, y: 0 },
      ],
    };
    expect(touches(tiny, via("v"))).toBe(false);
    expect(touches(trace("a"), via("v"))).toBe(true);
  });
  it("flags NC pads that touch other NC pads but not their own contours", () => {
    const p = newVisualPcb();
    const a = fixtureComponent("r1", "R1"),
      b = fixtureComponent("r2", "R2");
    b.x = 1.2; // r2 pad 1 (local -1±0.5 → 0.7..-0.3+1.2) overlaps r1 pad 2 (0.5..1.5)
    for (const c of [a, b])
      c.terminals = [
        { number: "1", nc: true },
        { number: "2", nc: true },
      ];
    p.components = [a, b];
    // Both sides of the NC↔NC contact are reported; untouched NC pads and
    // same-terminal contour siblings stay silent.
    expect(ncContacts(p).sort()).toEqual(["r1:2", "r2:1"]);
  });
  it("validates concave polygons and rejects crossing/degenerate ones", () => {
    expect(
      validPolygon([
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 5, y: 5 },
        { x: 10, y: 10 },
        { x: 0, y: 10 },
      ]),
    ).toBe(true);
    expect(
      validPolygon([
        { x: 0, y: 0 },
        { x: 10, y: 10 },
        { x: 0, y: 10 },
        { x: 10, y: 0 },
      ]),
    ).toBe(false);
    expect(
      validPolygon([
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 2, y: 0 },
      ]),
    ).toBe(false);
    expect(
      inside({ x: 1, y: 1 }, [
        { x: 0, y: 0 },
        { x: 5, y: 0 },
        { x: 0, y: 5 },
      ]),
    ).toBe(true);
  });
  it("merges all references retaining survivor identity/color", () => {
    const p = newVisualPcb();
    const a = newNet(p),
      b = newNet(p);
    p.traces = [{ ...trace("t"), netId: a.id }];
    p.zones = [{ id: "z", layerId: "front", netId: a.id, points: [] }];
    mergeNets(p, [a.id, b.id], b.id);
    expect(p.nets).toEqual([b]);
    expect(p.traces[0].netId).toBe(b.id);
    expect(p.zones[0].netId).toBe(b.id);
  });
  it("auto-numbers nets case-insensitively around user-chosen names", () => {
    const p = newVisualPcb();
    newNet(p, "net1"); // user's lowercase name must block auto NET1
    newNet(p, "Net3");
    expect(newNet(p).name).toBe("NET2");
    expect(newNet(p).name).toBe("NET4");
  });
});

it("marks open ends of segmented traces and clears a physically reconnected end", () => {
  const pcb = newVisualPcb();
  const layer = pcb.layers[0];
  pcb.traces = [{id:"a",layerId:layer,width:2,points:[{x:0,y:0},{x:10,y:0},{x:10,y:10}]}];
  expect(openTraceEnds(pcb)).toHaveLength(2);
  pcb.vias = [via("v",10,10)];
  expect(openTraceEnds(pcb).map(e=>e.point)).toEqual([{x:0,y:0}]);
  pcb.vias[0].x = 100;
  expect(openTraceEnds(pcb)).toHaveLength(2);
  pcb.traces.push({id:"b",layerId:pcb.layers[1],width:2,points:[{x:0,y:0},{x:-10,y:0}]});
  expect(openTraceEnds(pcb).filter(e=>e.traceId==="a")).toHaveLength(2);
  pcb.traces[1].layerId = layer;
  expect(openTraceEnds(pcb).filter(e=>e.traceId==="a")).toHaveLength(1);
});

it("shows a loose endpoint after a component pad moves away and clears it on reconnection", () => {
  const pcb = newVisualPcb();
  const layerId = pcb.layers[0];
  pcb.pxPerMm = 1;
  pcb.components = [{id:"c",reference:"J1",value:"",partName:"",x:0,y:0,rotation:0,scale:1,layerId,
    terminals:[{number:"1"}],definition:{id:"d",name:"Connector",partName:"",value:"",referencePrefix:"J",pinMap:{"1":"1"},
      footprint:{id:"f",name:"Pad",source:"",raw:"",diagnostics:[],graphics:[],pads:[{number:"1",x:0,y:0,width:4,height:4,shape:"rect",rotation:0,plated:false,layers:["F.Cu"]}]}}}];
  pcb.traces = [{id:"trace",layerId,width:1,points:[{x:0,y:0},{x:10,y:0},{x:10,y:20}]}];
  expect(openTraceEnds(pcb).map(e=>e.point)).toEqual([{x:10,y:20}]);
  pcb.components[0].x = 20;
  expect(openTraceEnds(pcb)).toHaveLength(2);
  pcb.components[0].x = 0;
  expect(openTraceEnds(pcb)).toHaveLength(1);
});

describe("mirrorZonePoints", () => {
  it("mirrors polygon points horizontally across its center and reverses to preserve winding", () => {
    const points = [
      { x: 10, y: 20 },
      { x: 40, y: 20 },
      { x: 40, y: 50 },
      { x: 10, y: 50 },
    ];
    const mirrored = mirrorZonePoints(points);
    expect(mirrored).toEqual([
      { x: 40, y: 50 },
      { x: 10, y: 50 },
      { x: 10, y: 20 },
      { x: 40, y: 20 },
    ]);
    expect(mirrorZonePoints(mirrored)).toEqual(points);
  });

  it("handles empty or single point arrays safely", () => {
    expect(mirrorZonePoints([])).toEqual([]);
    expect(mirrorZonePoints([{ x: 5, y: 5 }])).toEqual([{ x: 5, y: 5 }]);
  });
});
