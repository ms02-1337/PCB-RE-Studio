import { expect, it, vi } from "vitest";
import { netElements, netElementsByNet } from "./copper";
import { fixtureComponent } from "../electrical/testFixtures";
import type { VisualPcb } from "./model";

it("groups membership once with the same details, ordering and fresh net assignments", () => {
  const pcb: VisualPcb = {
    id: "p", name: "PCB", images: [], layers: ["front", "back"], pxPerMm: 2,
    nets: ["signal", "ground", "empty"].map(id => ({id, name:id, color:"#ffffff"})),
    components: [fixtureComponent()],
    vias: [{id:"v", x:20, y:30, diameter:3, drill:1, netId:"ground"}],
    traces: [{id:"t", layerId:"front", width:2, points:[{x:0,y:0},{x:10,y:0}], netId:"signal"}],
    zones: [{id:"z", layerId:"back", points:[{x:0,y:0},{x:10,y:0},{x:0,y:10}], netId:"ground"}],
  };
  const check = () => {
    const grouped = netElementsByNet(pcb);
    for (const net of pcb.nets!) expect(grouped.get(net.id) ?? []).toEqual(netElements(pcb, net.id));
    return grouped;
  };
  const before = check();
  pcb.components![0].terminals[0].netId = "ground";
  pcb.vias![0].netId = undefined;
  const after = check();
  expect(before.get("signal")!.map(e=>e.kind)).toEqual(["pad", "trace"]);
  expect(after.get("signal")!.map(e=>e.kind)).toEqual(["trace"]);
  expect(after.get("ground")!.map(e=>e.kind)).toEqual(["pad", "pad", "zone"]);
});

it("reads assignments a bounded number of times regardless of net count", () => {
  const pcb: VisualPcb = {id:"p",name:"P",images:[],layers:["front"],
    nets:Array.from({length:2000},(_,i)=>({id:`n${i}`,name:`N${i}`,color:"#ffffff"})),
    vias:Array.from({length:20000},(_,i)=>({id:`v${i}`,x:i,y:0,diameter:2,drill:1,netId:`n${i%2000}`}))};
  const readNet = vi.fn(() => "n0");
  for (const via of pcb.vias!) Object.defineProperty(via, "netId", {get: readNet});
  const grouped = netElementsByNet(pcb);
  expect(grouped.get("n0")).toHaveLength(20000);
  expect(readNet.mock.calls.length).toBeLessThanOrEqual(3 * pcb.vias!.length);
});
