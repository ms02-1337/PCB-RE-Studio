import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render, screen, fireEvent, cleanup, within } from "@solidjs/testing-library";
import { createPlacementStore } from "../placement/store";
import { SEED_TYPES, type ProjectDoc } from "../placement/projectDoc";
import { createCopperEditor, type CopperEditor } from "./CopperEditor";
import { saveCopperDefaults } from "./defaults";
import {fixtureComponent} from "../electrical/testFixtures";
let store: ReturnType<typeof createPlacementStore>;
let editor: CopperEditor;
beforeEach(async () => {
  localStorage.clear(); // isolate the persisted copper placement defaults
  const doc: ProjectDoc = {
    schemaVersion: 1,
    name: "Test",
    createdAt: "t",
    updatedAt: "t",
    types: SEED_TYPES,
    boards: [],
    components: [],
    assets: {},
  };
  store = createPlacementStore({
    openProject: async () => ({ doc, assets: {}, path: "test.pcbre" }),
    save: vi.fn(),
  });
  await store.openProject("test.pcbre");
  store.configureAutosave({ enabled: false, delayMs: 2000 });
  store.visual.calibratePcb(10);
  render(() => {
    editor = createCopperEditor(
      store,
      () => true,
      () => {},
    );
    return (
      <>
        <editor.Toolbar />
        <editor.Inspector />
        <editor.Dialog />
      </>
    );
  });
});
afterEach(() => store.dispose());
function trace(a: { x: number; y: number }, b: { x: number; y: number }) {
  fireEvent.click(screen.getByRole("button", { name: "Place trace" }));
  editor.down(a, 1, true, 0);
  editor.down(b, 1, true, 0);
  editor.finish();
}

it("finishes a pad-to-pad trace without cloning definitions or mutating history",()=>{
 const next=structuredClone(store.visual.activePcb()!);
 const a=fixtureComponent("a","R1"),b=fixtureComponent("b","R2");
 a.layerId=b.layerId=next.layers[0];a.x=0;b.x=100;
 for(const c of [a,b])for(const t of c.terminals)t.netId="signal";
 next.components=[a,b];next.nets=[{id:"signal",name:"SIG",color:"#abcdef"}];
 store.visual.replacePcb(next);
 const before=store.visual.activePcb()!,snapshot=structuredClone(before);
 fireEvent.click(screen.getByRole("button",{name:"Place trace"}));
 editor.down({x:-10,y:0},1,false,0);editor.down({x:90,y:0},1,false,0);
 const after=store.visual.activePcb()!;
 expect(after.traces!.at(-1)).toMatchObject({startPad:{componentId:"a",terminal:"1"},endPad:{componentId:"b",terminal:"1"},netId:"signal"});
 expect(after.components![0].definition).toBe(before.components![0].definition);
 expect(before).toEqual(snapshot);
 store.undo();expect(store.visual.activePcb()).toEqual(before);
 store.redo();expect(store.visual.activePcb()).toEqual(after);
});

it("requires NC authorization for a new trace and cancels without changing its source snapshot",()=>{
 const next=structuredClone(store.visual.activePcb()!),c=fixtureComponent();c.layerId=next.layers[0];
 c.terminals.forEach(t=>{delete t.netId;t.nc=true;});next.components=[c];store.visual.replacePcb(next);
 const before=store.visual.activePcb()!,snapshot=structuredClone(before);
 const confirm=vi.spyOn(window,"confirm").mockReturnValue(false);
 try{
  trace({x:-30,y:0},{x:30,y:0});expect(confirm).toHaveBeenCalled();expect(store.visual.activePcb()).toEqual(snapshot);
  confirm.mockReturnValue(true);trace({x:-30,y:0},{x:30,y:0});
  expect(store.visual.activePcb()!.components![0].terminals.every(t=>!t.nc)).toBe(true);
  expect(before).toEqual(snapshot);
 }finally{confirm.mockRestore();}
});
it("creates isolated copper with persisted net/color and undo", () => {
  trace({ x: 0, y: 0 }, { x: 100, y: 0 });
  const p = store.visual.activePcb()!;
  expect(p.traces).toHaveLength(1);
  expect(p.traces![0].width).toBe(5);
  expect(p.nets![0].color).toMatch(/^#[0-9a-f]{6}$/i);
  store.undo();
  expect(store.visual.activePcb()!.traces ?? []).toHaveLength(0);
});
it("seeds the placement parameters from the stored defaults", () => {
  cleanup(); // drop the beforeEach editor so a fresh one reads storage
  saveCopperDefaults({ traceWidthMm: 0.25, viaDiameterMm: 1.2, viaDrillMm: 0.4 });
  render(() => {
    editor = createCopperEditor(
      store,
      () => true,
      () => {},
    );
    return (
      <>
        <editor.Toolbar />
        <editor.Inspector />
        <editor.Dialog />
      </>
    );
  });
  trace({ x: 0, y: 0 }, { x: 100, y: 0 });
  // 0.25 mm × 10 px/mm calibration; the selected trace's Width field shows mm.
  expect(store.visual.activePcb()!.traces![0].width).toBe(2.5);
  expect((screen.getByRole("spinbutton", { name: "Width (mm)" }) as HTMLInputElement).value).toBe("0.25");
});
it("applies new defaults mid-session to subsequent placements", () => {
  editor.applyDefaults({ traceWidthMm: 0.2, viaDiameterMm: 1.5, viaDrillMm: 0.7 });
  trace({ x: 0, y: 0 }, { x: 100, y: 0 });
  expect(store.visual.activePcb()!.traces![0].width).toBe(2);
});
const photoAsset = { hash: "a".repeat(64), size: 42, name: "photo.png" };
/** Remounts the copper editor so its mount-time layer reset (the project
 * load path) runs against the current scene. */
function freshEditor() {
  cleanup();
  render(() => {
    editor = createCopperEditor(store, () => true, () => {});
    return (
      <>
        <editor.Toolbar />
        <editor.Inspector />
      </>
    );
  });
}
it("opens on the first layer that still shows a photograph", () => {
  const pcbId = store.visual.activePcb()!.id;
  store.visual.resizeLayers(8);
  const layers = store.visual.activePcb()!.layers;
  store.visual.addImage(pcbId, photoAsset, "Front", 100, 80);
  store.visual.addImage(pcbId, photoAsset, "Inner", 100, 80);
  const [front, inner] = store.visual.activePcb()!.images;
  // Front photo hidden, layer-4 photo visible: the scene must open on L4.
  store.visual.updateImage(front.id, { layerId: layers[0], visible: false });
  store.visual.updateImage(inner.id, { layerId: layers[3] });
  freshEditor();
  expect(editor.layer()).toBe(layers[3]);
});
it("opens on the back layer when every other photograph is hidden", () => {
  const pcbId = store.visual.activePcb()!.id;
  store.visual.addImage(pcbId, photoAsset, "Front", 100, 80);
  store.visual.addImage(pcbId, photoAsset, "Back", 100, 80);
  const [front, back] = store.visual.activePcb()!.layers;
  const images = store.visual.activePcb()!.images;
  store.visual.updateImage(images[0].id, { layerId: front, visible: false });
  store.visual.updateImage(images[1].id, { layerId: back });
  freshEditor();
  expect(editor.layer()).toBe(back);
});
it("locks elements: selectable but immovable, structure frozen, net editable", () => {
  trace({ x: 0, y: 0 }, { x: 100, y: 0 });
  fireEvent.click(screen.getByRole("button", { name: "Select" }));
  editor.down({ x: 50, y: 0 }, 1, true, 0); // selects (drag starts, no move yet)
  editor.up({ x: 50, y: 0 });
  fireEvent.click(screen.getByRole("button", { name: "Lock element" }));
  expect(store.visual.activePcb()!.traces![0].locked).toBe(true);
  expect(screen.getByRole("button", { name: "Unlock element" })).toBeTruthy();
  expect(screen.getByRole("spinbutton", { name: "Width (mm)" }).hasAttribute("disabled")).toBe(true);
  expect(screen.getByRole("combobox", { name: "Net" }).hasAttribute("disabled")).toBe(false);
  expect(screen.getByRole("button", { name: "Delete element" }).hasAttribute("disabled")).toBe(true);
  // Body drags are refused for locked elements.
  editor.down({ x: 50, y: 0 }, 1, true, 0);
  editor.move({ x: 60, y: 10 }, 1, true);
  editor.up({ x: 60, y: 10 });
  expect(store.visual.activePcb()!.traces![0].points).toEqual([{ x: 0, y: 0 }, { x: 100, y: 0 }]);
  // Keyboard delete is refused with a message instead of mutating.
  editor.key("Delete");
  expect(store.visual.activePcb()!.traces).toHaveLength(1);
  expect(screen.getByRole("alert").textContent).toContain("locked");
  // Net assignment stays available while locked.
  const net = screen.getByRole("combobox", { name: "Net" });
  fireEvent.input(net, { target: { value: "" } });
  fireEvent.keyDown(net, { key: "Enter" });
  expect(store.visual.activePcb()!.traces![0].netId).toBeUndefined();
});
it("locked vias still accept trace attachment", () => {
  fireEvent.click(screen.getByRole("button", { name: "Place via" }));
  editor.down({ x: 50, y: 50 }, 1, true, 0);
  fireEvent.click(screen.getByRole("button", { name: "Select" }));
  editor.down({ x: 50, y: 50 }, 1, true, 0); // selects the via
  editor.up({ x: 50, y: 50 });
  fireEvent.click(screen.getByRole("button", { name: "Lock element" }));
  expect(store.visual.activePcb()!.vias![0].locked).toBe(true);
  // A trace drawn at the via snaps onto its center and finishes there
  // (shift=false keeps snapping enabled).
  fireEvent.click(screen.getByRole("button", { name: "Place trace" }));
  editor.down({ x: 0, y: 0 }, 1, false, 0);
  editor.down({ x: 52, y: 50 }, 1, false, 0);
  expect(store.visual.activePcb()!.traces![0].points[1]).toEqual({ x: 50, y: 50 });
  expect(store.visual.activePcb()!.vias![0]).toMatchObject({ x: 50, y: 50, locked: true });
});
it("prompts before joining nets and cancels without document mutation", () => {
  trace({ x: 0, y: 0 }, { x: 100, y: 0 });
  trace({ x: 0, y: 100 }, { x: 100, y: 100 });
  const before = JSON.stringify(store.doc());
  trace({ x: 50, y: 0 }, { x: 50, y: 100 });
  expect(
    screen.getByRole("dialog", { name: "Join connected nets" }),
  ).toBeTruthy();
  expect(JSON.stringify(store.doc())).toBe(before);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(JSON.stringify(store.doc())).toBe(before);
});
it("joins atomically and undo restores separate nets", () => {
  trace({ x: 0, y: 0 }, { x: 100, y: 0 });
  trace({ x: 0, y: 100 }, { x: 100, y: 100 });
  trace({ x: 50, y: 0 }, { x: 50, y: 100 });
  fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
  expect(store.visual.activePcb()!.nets).toHaveLength(1);
  expect(store.visual.activePcb()!.traces).toHaveLength(3);
  store.undo();
  expect(store.visual.activePcb()!.nets).toHaveLength(2);
  expect(store.visual.activePcb()!.traces).toHaveLength(2);
});
it("destroys a zone whose net prompt is cancelled", () => {
  trace({ x: 0, y: 0 }, { x: 100, y: 0 });
  fireEvent.click(screen.getByRole("button", { name: "Place zone" }));
  editor.down({ x: -20, y: -20 }, 1, false, 0);
  editor.down({ x: 120, y: -20 }, 1, false, 0);
  editor.down({ x: 120, y: 120 }, 1, false, 0);
  editor.finish();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(store.visual.activePcb()!.zones ?? []).toHaveLength(0);
  expect(store.visual.activePcb()!.nets).toHaveLength(1);
  // Cancelling the prompt also returns the copper mode to Select.
  expect(editor.mode()).toBe("select");
});
it("reuses an existing net for a zone typed with different letter case", () => {
  trace({ x: 0, y: 0 }, { x: 100, y: 0 }); // auto-creates "NET1"
  fireEvent.click(screen.getByRole("button", { name: "Place zone" }));
  editor.down({ x: -20, y: -20 }, 1, false, 0);
  editor.down({ x: 120, y: -20 }, 1, false, 0);
  editor.down({ x: 120, y: 120 }, 1, false, 0);
  editor.finish();
  // "net1" must land on the existing NET1 (NetSelector semantics) instead of
  // forking a duplicate net that differs only by case.
  fireEvent.input(screen.getByLabelText("New name (optional)"), {
    target: { value: "net1" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
  const pcb = store.visual.activePcb()!;
  expect(pcb.nets).toHaveLength(1);
  expect(pcb.nets![0].name).toBe("NET1");
  expect(pcb.zones![0].netId).toBe(pcb.nets![0].id);
});
it("commits an unassigned zone when Unassigned is confirmed in the net prompt", () => {
  trace({ x: 0, y: 0 }, { x: 100, y: 0 }); // auto-creates "NET1"
  fireEvent.click(screen.getByRole("button", { name: "Place zone" }));
  editor.down({ x: -20, y: -20 }, 1, false, 0);
  editor.down({ x: 120, y: -20 }, 1, false, 0);
  editor.down({ x: 120, y: 120 }, 1, false, 0);
  editor.finish();
  const dialog = screen.getByRole("dialog", { name: "Zone net" });
  // Select "Unassigned" from the dropdown in the modal dialog
  const zoneNetInput = within(dialog).getByRole("combobox", { name: "Net" });
  fireEvent.input(zoneNetInput, { target: { value: "" } });
  fireEvent.keyDown(zoneNetInput, { key: "Enter" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
  const pcb = store.visual.activePcb()!;
  expect(pcb.zones).toHaveLength(1);
  expect(pcb.zones![0].netId).toBeUndefined();
});
it("defaults to Unassigned in the net prompt when no placement net was active", () => {
  trace({ x: 0, y: 0 }, { x: 100, y: 0 }); // auto-creates "NET1"
  fireEvent.click(screen.getByRole("button", { name: "Place zone" }));
  editor.down({ x: -20, y: -20 }, 1, false, 0);
  editor.down({ x: 120, y: -20 }, 1, false, 0);
  editor.down({ x: 120, y: 120 }, 1, false, 0);
  editor.finish();
  const dialog = screen.getByRole("dialog", { name: "Zone net" });
  const select = within(dialog).getByRole("combobox", { name: "Net" }) as HTMLSelectElement;
  expect(select.value).toBe("");
  fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
  const pcb = store.visual.activePcb()!;
  expect(pcb.zones).toHaveLength(1);
  expect(pcb.zones![0].netId).toBeUndefined();
});
it("does not commit stale copper drags after a PCB change", () => {
  trace({ x: 0, y: 0 }, { x: 100, y: 0 });
  fireEvent.click(screen.getByRole("button", { name: "Select" }));
  editor.down({ x: 0, y: 0 }, 1, false, 0);
  store.visual.addPcb();
  expect(() => editor.up({ x: 10, y: 10 })).not.toThrow();
  expect(store.visual.activePcb()!.traces ?? []).toHaveLength(0);
});
it("clears a deleted placement net before placing new isolated copper", () => {
  trace({ x: 0, y: 0 }, { x: 100, y: 0 });
  fireEvent.click(screen.getByRole("button", { name: "Place via" }));
  const p = store.visual.activePcb()!;
  fireEvent.input(screen.getByRole("combobox", { name: "Net" }), {
    target: { value: p.nets![0].id },
  });
  fireEvent.keyDown(screen.getByRole("combobox", { name: "Net" }), {
    key: "Enter",
  });
  store.visual.replaceCopper(p.id, {
    nets: [],
    traces: p.traces!.map((t) => ({ ...t, netId: undefined })),
    zones: [],
    vias: [],
  });
  editor.down({ x: 200, y: 200 }, 1, true, 0);
  const next = store.visual.activePcb()!;
  expect(next.nets).toHaveLength(0);
  expect(next.vias![0].netId).toBeUndefined();
});
it("places isolated vias without creating a default net", () => {
  fireEvent.click(screen.getByRole("button", { name: "Place via" }));
  editor.down({ x: 200, y: 200 }, 1, true, 0);
  const p = store.visual.activePcb()!;
  expect(p.vias).toHaveLength(1);
  expect(p.vias![0].netId).toBeUndefined();
  expect(p.nets ?? []).toHaveLength(0);
});
it("filters the nets list and assigns net on click or add button", () => {
  trace({ x: 0, y: 0 }, { x: 100, y: 0 }); // creates net NET1
  fireEvent.click(screen.getByRole("button", { name: "Select" }));
  editor.down({ x: 50, y: 0 }, 1, true, 0);
  editor.up({ x: 50, y: 0 });

  const input = screen.getByRole("combobox", { name: "Net" });
  fireEvent.click(input);
  const list = screen.getByRole("listbox", { name: "Nets list" });
  expect(list.textContent).toContain("NET1");

  // Filter with no match
  fireEvent.input(input, { target: { value: "CUSTOM_BUS" } });
  expect(list.textContent).toContain("No matching nets");

  // Add new net with + button
  fireEvent.click(screen.getByRole("button", { name: "Add net" }));
  fireEvent.click(within(screen.getByRole("dialog",{name:"Join connected nets"})).getByRole("button",{name:"Confirm"}));
  const pcb = store.visual.activePcb()!;
  const newNet = pcb.nets!.find((n) => n.name === "CUSTOM_BUS");
  expect(newNet).toBeDefined();
  expect(pcb.traces![0].netId).toBe(newNet!.id);

  // Filter matches new net in updated inspector
  const updatedInput = screen.getByRole("combobox", { name: "Net" });
  fireEvent.click(updatedInput);
  fireEvent.input(updatedInput, { target: { value: "CUSTOM" } });
  expect(screen.getByRole("listbox", { name: "Nets list" }).textContent).toContain("CUSTOM_BUS");

  // Clicking Unassigned clears the net assignment
  fireEvent.click(screen.getByText("Unassigned"));
  expect(store.visual.activePcb()!.traces![0].netId).toBeUndefined();
  expect(screen.queryByRole("listbox")).toBeNull();

  // Clicking an existing net in the list re-assigns it
  fireEvent.click(screen.getByRole("combobox", { name: "Net" }));
  fireEvent.click(screen.getByText("CUSTOM_BUS"));
  expect(store.visual.activePcb()!.traces![0].netId).toBe(newNet!.id);
  expect(screen.queryByRole("listbox")).toBeNull();

  // Pressing Enter in the input with a new net name adds and assigns it
  const enterInput = screen.getByRole("combobox", { name: "Net" });
  fireEvent.input(enterInput, { target: { value: "POWER_5V" } });
  fireEvent.keyDown(enterInput, { key: "Enter" });
  fireEvent.click(within(screen.getByRole("dialog",{name:"Join connected nets"})).getByRole("button",{name:"Confirm"}));
  const pcb2 = store.visual.activePcb()!;
  const powerNet = pcb2.nets!.find((n) => n.name === "POWER_5V");
  expect(powerNet).toBeDefined();
  expect(pcb2.traces![0].netId).toBe(powerNet!.id);
});

it("snaps edited trace vertices to vias and other traces, with Shift bypass", () => {
  const pcb = structuredClone(store.visual.activePcb()!);
  const layerId = pcb.layers[0];
  pcb.traces = [{id:"a",layerId,width:2,points:[{x:0,y:0},{x:30,y:0},{x:30,y:30}]},
    {id:"b",layerId,width:2,points:[{x:80,y:0},{x:80,y:100}]}];
  pcb.vias = [{id:"via",x:50,y:50,diameter:4,drill:2}];
  store.visual.replacePcb(pcb);
  editor.down({x:30,y:30},1,false,0);
  editor.move({x:48,y:49},1,false);
  editor.up({x:48,y:49},1,false);
  expect(store.visual.activePcb()!.traces![0].points[2]).toEqual({x:50,y:50});
  const next = structuredClone(store.visual.activePcb()!); next.vias = []; store.visual.replacePcb(next);
  editor.down({x:50,y:50},1,false,0);
  editor.up({x:77,y:60},1,false);
  expect(store.visual.activePcb()!.traces![0].points[2]).toEqual({x:80,y:60});
  editor.down({x:80,y:60},1,true,0);
  editor.up({x:77,y:70},1,true);
  expect(store.visual.activePcb()!.traces![0].points[2]).toEqual({x:77,y:70});
});

it("records a pad anchor when an edited endpoint snaps to a component pin", () => {
  const pcb=structuredClone(store.visual.activePcb()!); const layerId=pcb.layers[0]; pcb.pxPerMm=1;
  pcb.components=[{id:"c",reference:"J1",value:"",partName:"",x:50,y:50,rotation:0,scale:1,layerId,terminals:[{number:"1"}],
    definition:{id:"d",name:"Pad",partName:"",value:"",referencePrefix:"J",pinMap:{"1":"1"},footprint:{id:"f",name:"Pad",source:"",raw:"",diagnostics:[],graphics:[],pads:[{number:"1",x:0,y:0,width:4,height:4,shape:"rect",rotation:0,plated:false,layers:["F.Cu"]}]}}}];
  pcb.traces=[{id:"t",layerId,width:2,points:[{x:0,y:0},{x:30,y:0},{x:30,y:30}]}];store.visual.replacePcb(pcb);
  editor.down({x:30,y:30},1,false,0);editor.up({x:48,y:49},1,false);
  expect(store.visual.activePcb()!.traces![0]).toMatchObject({endPad:{componentId:"c",terminal:"1"}});
  expect(store.visual.activePcb()!.traces![0].points[2]).toEqual({x:50,y:50});
  editor.down({x:50,y:50},1,true,0);editor.up({x:80,y:80},1,true);
  expect(store.visual.activePcb()!.traces![0].endPad).toBeUndefined();
});

it("highlights everything in a net when hovering over a trace and clears on move away", () => {
  trace({ x: 0, y: 0 }, { x: 100, y: 0 });
  const pcb = store.visual.activePcb()!;
  const netId = pcb.traces![0].netId!;
  expect(netId).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Select" }));
  expect(editor.drawing()).toBe(false);

  // Mousing over the trace sets hoverNet to the trace's net
  editor.move({ x: 50, y: 0 }, 1, false);
  expect(editor.highlightedNet()).toBe(netId);

  // Drawing while highlighted draws halo stroke with white outline
  const strokes: string[] = [];
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    stroke: vi.fn(() => {
      strokes.push(String(ctx.strokeStyle));
    }),
    fill: vi.fn(),
    arc: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    setLineDash: vi.fn(),
    globalAlpha: 1,
    strokeStyle: "",
    fillStyle: "",
    lineWidth: 1,
    lineCap: "",
    lineJoin: "",
  } as unknown as CanvasRenderingContext2D;

  editor.draw(ctx, 1);
  expect(strokes).toContain("#ffffff");

  // Mousing away from the trace clears the net highlight
  editor.move({ x: 50, y: 250 }, 1, false);
  expect(editor.highlightedNet()).toBe("");

  // Re-hovering and clearHover() resets the highlight
  editor.move({ x: 50, y: 0 }, 1, false);
  expect(editor.highlightedNet()).toBe(netId);
  editor.clearHover();
  expect(editor.highlightedNet()).toBe("");
});

it("locate() selects the element, lights its net and switches layer", () => {
  trace({ x: 0, y: 0 }, { x: 100, y: 0 });
  const pcb = store.visual.activePcb()!;
  const traceId = pcb.traces![0].id;
  const netId = pcb.traces![0].netId!;
  const backLayer = pcb.layers[1];

  editor.locate(traceId, netId, backLayer);
  expect(editor.mode()).toBe("select");
  expect(editor.selected()).toBe(traceId);
  expect(editor.layer()).toBe(backLayer);
  expect(editor.highlightedNet()).toBe(netId);
  // The inspector reflects the selection (lock action available).
  expect(screen.getByRole("button", { name: "Lock element" })).toBeTruthy();
});

it("renders black hatching lines with a white dashed border for an unassigned zone", () => {
  const pcb = structuredClone(store.visual.activePcb()!);
  pcb.zones = [
    {
      id: "zone-unassigned",
      layerId: editor.layer(),
      points: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
        { x: 0, y: 100 },
      ],
    },
  ];
  store.visual.replaceCopper(pcb.id, pcb);

  const strokes: Array<{
    strokeStyle: string;
    lineWidth: number;
    globalAlpha: number;
    dash: number[];
    path: Array<{ x: number; y: number }>;
  }> = [];
  let clipCalled = false;
  let currentPath: Array<{ x: number; y: number }> = [];
  let currentDash: number[] = [];
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(() => {
      currentPath = [];
    }),
    closePath: vi.fn(),
    moveTo: vi.fn((x: number, y: number) => {
      currentPath.push({ x, y });
    }),
    lineTo: vi.fn((x: number, y: number) => {
      currentPath.push({ x, y });
    }),
    arc: vi.fn(),
    clip: vi.fn(() => {
      clipCalled = true;
    }),
    fill: vi.fn(),
    stroke: vi.fn(() => {
      strokes.push({
        strokeStyle: String(ctx.strokeStyle),
        lineWidth: ctx.lineWidth,
        globalAlpha: ctx.globalAlpha,
        dash: [...currentDash],
        path: [...currentPath],
      });
    }),
    setLineDash: vi.fn((d: number[]) => {
      currentDash = [...d];
    }),
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    globalAlpha: 1,
    lineCap: "",
    lineJoin: "",
  } as unknown as CanvasRenderingContext2D;

  editor.draw(ctx, 1);
  expect(clipCalled).toBe(true);
  // Hatching stroke is drawn inside the clip with solid dash
  const hatching = strokes.find(
    (s) => s.strokeStyle === "#000000" && s.globalAlpha === 0.6,
  );
  expect(hatching).toBeTruthy();
  expect(hatching?.dash).toEqual([]);

  // Boundary stroke is drawn with dashed pattern and contains ONLY the zone vertices
  const boundary = strokes.find(
    (s) => s.strokeStyle === "#ffffff" && s.globalAlpha === 1,
  );
  expect(boundary).toBeTruthy();
  expect(boundary?.dash).toEqual([5, 4]);
  expect(boundary?.path).toEqual([
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 100 },
    { x: 0, y: 100 },
  ]);
});

it("renders unassigned traces and vias as a black core with a white casing", () => {
  const pcb = structuredClone(store.visual.activePcb()!);
  pcb.traces = [
    {
      id: "trace-free",
      layerId: editor.layer(),
      points: [
        { x: 0, y: 0 },
        { x: 40, y: 0 },
      ],
      width: 6,
    },
  ];
  pcb.vias = [{ id: "via-free", x: 20, y: 20, diameter: 8, drill: 4 }];
  store.visual.replaceCopper(pcb.id, pcb);

  const strokes: Array<{ strokeStyle: string; lineWidth: number; globalAlpha: number }> = [];
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(() => {
      strokes.push({
        strokeStyle: String(ctx.strokeStyle),
        lineWidth: ctx.lineWidth,
        globalAlpha: ctx.globalAlpha,
      });
    }),
    setLineDash: vi.fn(),
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    globalAlpha: 1,
    lineCap: "",
    lineJoin: "",
  } as unknown as CanvasRenderingContext2D;

  editor.draw(ctx, 1);
  // Trace: white casing under the black core of the physical width.
  expect(strokes).toContainEqual({ strokeStyle: "#ffffff", lineWidth: 9, globalAlpha: 1 });
  expect(strokes).toContainEqual({ strokeStyle: "#000000", lineWidth: 6, globalAlpha: 1 });
  // Via: black annulus inside a white halo (the drill stays open).
  expect(strokes).toContainEqual({ strokeStyle: "#ffffff", lineWidth: 5, globalAlpha: 1 });
  expect(strokes).toContainEqual({ strokeStyle: "#000000", lineWidth: 2, globalAlpha: 1 });
});

it("keeps the via drill open where a trace runs into the via", () => {
  const pcb = structuredClone(store.visual.activePcb()!);
  pcb.nets = [{ id: "net1", name: "SIG", color: "#123456" }];
  pcb.traces = [
    { id: "trace-on-via", netId: "net1", layerId: editor.layer(), points: [{ x: 0, y: 20 }, { x: 20, y: 20 }], width: 6 },
    { id: "trace-clear", netId: "net1", layerId: editor.layer(), points: [{ x: 200, y: 200 }, { x: 240, y: 200 }], width: 6 },
  ];
  pcb.vias = [{ id: "via-hit", netId: "net1", x: 20, y: 20, diameter: 8, drill: 4 }];
  store.visual.replaceCopper(pcb.id, pcb);

  // Paint order plus every clip's path, so the test can see where the trace
  // is cut out and that the cut precedes the trace's own paint.
  const calls: string[] = [];
  const clips: Array<{ rule: string; path: unknown[][] }> = [];
  let path: unknown[][] = [];
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    beginPath: vi.fn(() => {
      path = [];
    }),
    moveTo: vi.fn((...args: number[]) => {
      path.push(["moveTo", ...args]);
    }),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    rect: vi.fn((...args: number[]) => {
      path.push(["rect", ...args]);
    }),
    arc: vi.fn((...args: number[]) => {
      path.push(["arc", ...args]);
    }),
    clip: vi.fn((rule: string) => {
      clips.push({ rule, path: [...path] });
      calls.push("clip");
    }),
    fill: vi.fn(),
    stroke: vi.fn(() => {
      calls.push(`stroke ${ctx.strokeStyle} ${ctx.lineWidth}`);
    }),
    setLineDash: vi.fn(),
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    globalAlpha: 1,
    lineCap: "",
    lineJoin: "",
  } as unknown as CanvasRenderingContext2D;
  const drillAt = (x: number, y: number) => [
    // The 6 px trace's band, including the casing margin.
    ["rect", -6, 14, 32, 12],
    ["moveTo", x + 2, y],
    ["arc", x, y, 2, 0, Math.PI * 2],
  ];

  editor.draw(ctx, 1);
  // Only the trace meeting the via is clipped: its band minus the Ø 4 drill.
  expect(clips).toEqual([{ rule: "evenodd", path: drillAt(20, 20) }]);
  // The cut precedes the trace's paint; the via annulus is stroked after it as before.
  expect(calls.indexOf("clip")).toBeLessThan(calls.indexOf("stroke #123456 6"));
  expect(calls.indexOf("stroke #123456 6")).toBeLessThan(calls.indexOf("stroke #123456 2"));

  // A via dragged along the trace carries its drill with it.
  editor.down({ x: 20, y: 20 }, 1, false, 0);
  editor.move({ x: 10, y: 20 }, 1, false);
  clips.length = 0;
  editor.draw(ctx, 1);
  expect(clips).toEqual([{ rule: "evenodd", path: drillAt(10, 20) }]);

  // A group draft moves trace and via together: the drill stays put relative to the trace.
  editor.cancelDrag();
  clips.length = 0;
  editor.draw(ctx, 1, { ids: new Set(["via-hit", "trace-on-via"]), dx: 30, dy: 5 });
  expect(clips).toEqual([{ rule: "evenodd", path: drillAt(20, 20) }]);

  // Hidden vias cut nothing; the traces are still painted in full.
  cleanup();
  render(() => {
    editor = createCopperEditor(store, () => true, () => {}, () => {}, () => {}, {
      isVisible: (kind) => kind !== "vias",
      reveal: () => {},
    });
    return <editor.Toolbar />;
  });
  clips.length = 0;
  calls.length = 0;
  editor.draw(ctx, 1);
  expect(clips).toEqual([]);
  expect(calls.filter((call) => call === "stroke #123456 6")).toHaveLength(2);
  expect(calls).not.toContain("stroke #123456 2");
});

it("renders coloured diagonal hatching lines for a net-assigned zone", () => {
  const pcb = structuredClone(store.visual.activePcb()!);
  const netColor = "#e6194b";
  pcb.nets = [{ id: "net1", name: "VCC", color: netColor }];
  pcb.zones = [
    {
      id: "zone-net",
      layerId: editor.layer(),
      netId: "net1",
      points: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
        { x: 0, y: 100 },
      ],
    },
  ];
  store.visual.replaceCopper(pcb.id, pcb);

  const strokes: Array<{
    strokeStyle: string;
    lineWidth: number;
    globalAlpha: number;
    dash: number[];
    path: Array<{ x: number; y: number }>;
  }> = [];
  let clipCalled = false;
  let currentPath: Array<{ x: number; y: number }> = [];
  let currentDash: number[] = [];
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(() => {
      currentPath = [];
    }),
    closePath: vi.fn(),
    moveTo: vi.fn((x: number, y: number) => {
      currentPath.push({ x, y });
    }),
    lineTo: vi.fn((x: number, y: number) => {
      currentPath.push({ x, y });
    }),
    arc: vi.fn(),
    clip: vi.fn(() => {
      clipCalled = true;
    }),
    fill: vi.fn(),
    stroke: vi.fn(() => {
      strokes.push({
        strokeStyle: String(ctx.strokeStyle),
        lineWidth: ctx.lineWidth,
        globalAlpha: ctx.globalAlpha,
        dash: [...currentDash],
        path: [...currentPath],
      });
    }),
    setLineDash: vi.fn((d: number[]) => {
      currentDash = [...d];
    }),
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    globalAlpha: 1,
    lineCap: "",
    lineJoin: "",
  } as unknown as CanvasRenderingContext2D;

  editor.draw(ctx, 1);
  expect(clipCalled).toBe(true);
  // Hatching stroke is drawn with net color and solid dash
  const hatching = strokes.find(
    (s) => s.strokeStyle === netColor && s.globalAlpha === 0.6,
  );
  expect(hatching).toBeTruthy();
  expect(hatching?.dash).toEqual([]);

  // Boundary stroke is drawn with solid line (dash empty) and contains ONLY the zone vertices
  const boundary = strokes.find(
    (s) => s.strokeStyle === netColor && s.globalAlpha === 1,
  );
  expect(boundary).toBeTruthy();
  expect(boundary?.dash).toEqual([]);
  expect(boundary?.path).toEqual([
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 100 },
    { x: 0, y: 100 },
  ]);
});

it("allows a zone to be mirrored and toggles between Mirror and Mirrored", () => {
  fireEvent.click(screen.getByRole("button", { name: "Place zone" }));
  editor.down({ x: 10, y: 20 }, 1, false, 0);
  editor.down({ x: 40, y: 20 }, 1, false, 0);
  editor.down({ x: 40, y: 50 }, 1, false, 0);
  editor.down({ x: 10, y: 50 }, 1, false, 0);
  editor.finish();
  fireEvent.click(
    within(screen.getByRole("dialog", { name: "Zone net" })).getByRole(
      "button",
      { name: "Confirm" },
    ),
  );

  fireEvent.click(screen.getByRole("button", { name: "Select" }));
  editor.down({ x: 25, y: 35 }, 1, true, 0);
  editor.up({ x: 25, y: 35 });

  const mirrorBtn = screen.getByRole("button", { name: "Mirror" });
  expect(mirrorBtn).toBeTruthy();
  expect(mirrorBtn.getAttribute("aria-pressed")).toBe("false");
  expect(mirrorBtn.closest(".component-layer-row")).toBeTruthy();

  fireEvent.click(mirrorBtn);

  const mirroredBtn = screen.getByRole("button", { name: "Mirrored" });
  expect(mirroredBtn).toBeTruthy();
  expect(mirroredBtn.getAttribute("aria-pressed")).toBe("true");

  const updatedZone = store.visual.activePcb()!.zones![0];
  expect(updatedZone.flip).toBe(true);
  expect(updatedZone.points).toEqual([
    { x: 40, y: 50 },
    { x: 10, y: 50 },
    { x: 10, y: 20 },
    { x: 40, y: 20 },
  ]);

  fireEvent.click(mirroredBtn);
  const unmirroredBtn = screen.getByRole("button", { name: "Mirror" });
  expect(unmirroredBtn.getAttribute("aria-pressed")).toBe("false");
  const restoredZone = store.visual.activePcb()!.zones![0];
  expect(restoredZone.flip).toBeUndefined();
  expect(restoredZone.points).toEqual([
    { x: 10, y: 20 },
    { x: 40, y: 20 },
    { x: 40, y: 50 },
    { x: 10, y: 50 },
  ]);
});

it("renders lock and delete buttons at the bottom in actions container for vias and traces", () => {
  // Test via selection
  fireEvent.click(screen.getByRole("button", { name: "Place via" }));
  editor.down({ x: 50, y: 50 }, 1, true, 0);

  fireEvent.click(screen.getByRole("button", { name: "Select" }));
  editor.down({ x: 50, y: 50 }, 1, true, 0);
  editor.up({ x: 50, y: 50 });

  expect(screen.getByText("Through via")).toBeTruthy();
  const viaTitle = screen.getByText("Through via");
  expect(viaTitle.className).toContain("ve-copper-title");

  const viaLockBtn = screen.getByRole("button", { name: "Lock element" });
  const viaDeleteBtn = screen.getByRole("button", { name: "Delete element" });
  expect(viaLockBtn.className).toContain("component-lock-btn");
  expect(viaDeleteBtn.className).toContain("component-action-icon-btn danger");

  const viaActions = viaLockBtn.closest(".copper-inspector-actions");
  expect(viaActions).toBeTruthy();
  expect(viaDeleteBtn.closest(".copper-inspector-actions")).toBe(viaActions);

  // Test trace selection
  trace({ x: 0, y: 0 }, { x: 100, y: 0 });
  fireEvent.click(screen.getByRole("button", { name: "Select" }));
  editor.down({ x: 50, y: 0 }, 1, true, 0);
  editor.up({ x: 50, y: 0 });

  expect(screen.getByText("Trace")).toBeTruthy();
  const traceTitle = screen.getByText("Trace");
  expect(traceTitle.className).toContain("ve-copper-title");

  const traceLockBtn = screen.getByRole("button", { name: "Lock element" });
  const traceDeleteBtn = screen.getByRole("button", { name: "Delete element" });
  expect(traceLockBtn.className).toContain("component-lock-btn");
  expect(traceDeleteBtn.className).toContain("component-action-icon-btn danger");

  const traceActions = traceLockBtn.closest(".copper-inspector-actions");
  expect(traceActions).toBeTruthy();
  expect(traceDeleteBtn.closest(".copper-inspector-actions")).toBe(traceActions);
});

