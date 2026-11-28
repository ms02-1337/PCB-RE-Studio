import { expect, it, vi } from "vitest";
import { collectPcbIssues, createPcbIssueCollector } from "./issues";
import { fixtureComponent } from "./electrical/testFixtures";
import { netEditDraft } from "./visual/netEdits";
import * as copper from "./visual/copper";
import type { VisualPcb } from "./visual/model";

function fixture(): VisualPcb {
  return {id:"p",name:"PCB",images:[],layers:["front","back"],pxPerMm:1,
    components:[fixtureComponent()],
    nets:["signal","ground"].map(id=>({id,name:id,color:"#ffffff"})),
    traces:[{id:"t",layerId:"front",width:1,netId:"signal",points:[{x:-5,y:0},{x:5,y:0}]}],
    vias:[{id:"v",x:0,y:0,diameter:2,drill:1,netId:"ground"}],
    zones:[{id:"z",layerId:"front",points:[{x:0,y:0},{x:5,y:0},{x:0,y:5}]}]};
}

it("reuses contacts but reads current nets for pads, traces, vias, zones, merges and history", () => {
  const original=fixture(), collect=createPcbIssueCollector();
  collect([original]);
  const ends=vi.spyOn(copper,"openTraceEnds");
  try {
    const next=netEditDraft(original);
    next.components![0].terminals[0].netId="ground";
    next.vias![0].netId="signal";
    next.traces![0].netId=undefined;
    next.zones![0].netId="ground";
    next.nets![0].name="RENAMED";
    next.name="Renamed PCB";
    const actual=collect([next]);
    expect(ends).not.toHaveBeenCalled();
    expect(actual).toEqual(collectPcbIssues(next));
    expect(collect([original])).toEqual(collectPcbIssues(original));
    expect(collect([next])).toEqual(collectPcbIssues(next));
    const merged=netEditDraft(next);
    copper.mergeNets(merged,["ground","signal"],"ground");
    expect(collect([merged])).toEqual(collectPcbIssues(merged));
  } finally {vi.restoreAllMocks();}
});

it("invalidates on physical edits, NC, calibration, trace anchors and layer changes", () => {
  const collect=createPcbIssueCollector();
  let previous=fixture();
  collect([previous]);
  const edits: ((p:VisualPcb)=>void)[] = [
    p=>{p.components![0].x+=30;},
    p=>{p.components![0].terminals[0].nc=true;},
    p=>{p.pxPerMm=2;},
    p=>{p.traces![0].startPad={componentId:p.components![0].id,terminal:"1"};},
    p=>{p.layers=["front"];},
    p=>{p.vias![0].diameter=50;},
    p=>{p.traces![0].points=[{x:100,y:100},{x:200,y:200}];},
  ];
  for (const edit of edits) {
    const next=netEditDraft(previous);edit(next);
    const actual=collect([next]);
    expect(actual).toEqual(collectPcbIssues(next));
    previous=next;
  }
});

it("reuses unchanged contacts during placement and refreshes on move, removal and undo", () => {
  const collect=createPcbIssueCollector(), p=fixture();
  collect([p]);
  const placed=structuredClone(p);
  const added=fixtureComponent("added","R2");added.x=1000;added.y=1000;
  placed.components!.push(added);
  const touches=vi.spyOn(copper,"touches"), ends=vi.spyOn(copper,"openTraceEnds");
  try {
    const actual=collect([placed]);
    expect(touches).not.toHaveBeenCalled();
    expect(ends).not.toHaveBeenCalled();
    expect(actual).toEqual(collectPcbIssues(placed));
  } finally {vi.restoreAllMocks();}
  const moved=structuredClone(placed);moved.components!.at(-1)!.x=0;moved.components!.at(-1)!.y=0;
  expect(collect([moved])).toEqual(collectPcbIssues(moved));
  const removed=structuredClone(moved);removed.components!.shift();removed.vias=[];removed.traces=[];
  expect(collect([removed])).toEqual(collectPcbIssues(removed));
  expect(collect([p])).toEqual(collectPcbIssues(p));
});

it("drops removed PCB contexts", () => {
  const collect=createPcbIssueCollector(), p=fixture();
  collect([p]);collect([]);
  const ends=vi.spyOn(copper,"openTraceEnds");
  try {collect([p]);expect(ends).toHaveBeenCalledTimes(1);}
  finally {ends.mockRestore();}
});
