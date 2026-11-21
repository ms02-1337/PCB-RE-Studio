import { afterEach, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@solidjs/testing-library";
import { ComponentManager } from "./ComponentManager";
import { kicad, type ComponentDefinition } from "../../bridge/kicad";
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false }));
const definition: ComponentDefinition = { id:"d", name:"Connector", partName:"P", value:"V", referencePrefix:"J", pinMap:{"1":"1"}, footprint:{id:"fp",name:"Connector footprint",source:"",raw:"",graphics:[],diagnostics:[],pads:[{number:"1",x:0,y:0,width:1,height:1,rotation:0,shape:"rect",plated:false,layers:["F.Cu"]}]} };
afterEach(() => {vi.restoreAllMocks();vi.unstubAllGlobals();});
function setup(reason?: string, initial: ComponentDefinition | null = definition, isInUse?: (d: ComponentDefinition) => boolean, onClose = vi.fn()) {
 vi.spyOn(kicad,"sources").mockResolvedValue([]); vi.spyOn(kicad,"definitions").mockResolvedValue([definition]); vi.spyOn(kicad,"search").mockImplementation(async kind => ({entries:[{id:kind,name:kind,sourceId:"s",kind}],total:1})); vi.spyOn(kicad,"footprint").mockResolvedValue(definition.footprint); vi.spyOn(kicad,"symbol").mockResolvedValue({id:"sym",name:"Library symbol",source:"",raw:"",reference:"J",diagnostics:[],units:[{unit:1,bodyStyle:1,graphics:[],pins:[]}]}); vi.spyOn(HTMLCanvasElement.prototype,"getContext").mockReturnValue(null);
 const place=vi.fn(); render(() => <ComponentManager initial={initial ?? undefined} onClose={onClose} onPlace={place} placementUnavailableReason={reason} isInUse={isInUse} />); return Object.assign(place, { onClose });
}
it("retains draft across configuration and shows previews together", () => {
 setup(); fireEvent.input(screen.getByLabelText("Component name"),{target:{value:"Edited"}});
 fireEvent.click(screen.getByRole("button",{name:"Configuration"})); expect(screen.getByRole("heading",{name:"KiCad libraries"})).toBeTruthy();
 fireEvent.click(screen.getByRole("button",{name:"Back to component"}));
 expect((screen.getByLabelText("Component name") as HTMLInputElement).value).toBe("Edited");
 expect(screen.getByLabelText("Footprint preview").closest(".component-previews")).toBe(screen.getByLabelText("Symbol preview").closest(".component-previews"));
});
it("blocks Place with a visible calibration reason", () => { const place=setup("Calibrate the PCB before placement."); const button=screen.getByRole("button",{name:"Place"}) as HTMLButtonElement; expect(button.disabled).toBe(true); fireEvent.click(button); expect(place).not.toHaveBeenCalled(); expect(screen.getByText("Calibrate the PCB before placement.")).toBeTruthy(); });
it("loads saved components through a table and saves before placement", async () => { const place=setup(undefined, null); vi.spyOn(kicad,"saveDefinition").mockResolvedValue(); fireEvent.click(screen.getByRole("button",{name:"Use saved component"})); await waitFor(() => expect(screen.getByRole("button",{name:"Load"})).toBeTruthy()); fireEvent.click(screen.getByRole("button",{name:"Load"})); fireEvent.click(screen.getByRole("button",{name:"Place"})); await waitFor(() => expect(place).toHaveBeenCalledWith(definition)); });
async function newFootprint() { fireEvent.click(screen.getByRole("button",{name:"Create new component"})); expect((screen.getByRole("button",{name:"Next"}) as HTMLButtonElement).disabled).toBe(true); await waitFor(() => expect(screen.getByRole("button",{name:"Use footprint"})).toBeTruthy()); fireEvent.click(screen.getByRole("button",{name:"Use footprint"})); await waitFor(() => expect((screen.getByRole("button",{name:"Next"}) as HTMLButtonElement).disabled).toBe(false)); fireEvent.click(screen.getByRole("button",{name:"Next"})); }
it("guides a new generic-symbol component to mapping and save-only",async()=>{ setup(undefined, null); expect(kicad.search).not.toHaveBeenCalled(); vi.spyOn(kicad,"saveDefinition").mockResolvedValue(); await newFootprint(); expect(screen.getByRole("heading",{name:"Generic symbol"})).toBeTruthy(); fireEvent.click(screen.getByRole("button",{name:"Next"})); expect(screen.getByLabelText("Map pad 1")).toBeTruthy(); fireEvent.click(screen.getByRole("button",{name:"Save to library"})); await waitFor(()=>expect(screen.getByText("Component saved to library.")).toBeTruthy()); });
it("resets mappings on library symbol selection and clears it after a footprint change",async()=>{setup(undefined, null);await newFootprint();await waitFor(()=>expect(screen.getByRole("button",{name:"Use symbol"})).toBeTruthy());fireEvent.click(screen.getByRole("button",{name:"Use symbol"}));await waitFor(()=>expect(screen.getByRole("heading",{name:"Library symbol"})).toBeTruthy());fireEvent.click(screen.getByRole("button",{name:"Next"}));expect((screen.getByLabelText("Map pad 1") as HTMLSelectElement).value).toBe("");fireEvent.click(screen.getByRole("button",{name:"Back"}));fireEvent.click(screen.getByRole("button",{name:"Back"}));await waitFor(()=>expect(screen.getByRole("button",{name:"Use footprint"})).toBeTruthy());fireEvent.click(screen.getByRole("button",{name:"Use footprint"}));await waitFor(()=>expect(screen.getByRole("heading",{name:"Generic symbol"})).toBeTruthy());});

it("keeps the footprint step blocked after a failed library load",async()=>{setup(undefined,null);vi.mocked(kicad.footprint).mockRejectedValue(new Error("Cannot read footprint"));fireEvent.click(screen.getByRole("button",{name:"Create new component"}));await waitFor(()=>expect(screen.getByRole("button",{name:"Use footprint"})).toBeTruthy());fireEvent.click(screen.getByRole("button",{name:"Use footprint"}));await waitFor(()=>expect(screen.getByRole("alert").textContent).toBe("Cannot read footprint"));expect((screen.getByRole("button",{name:"Next"}) as HTMLButtonElement).disabled).toBe(true);expect(screen.queryByRole("button",{name:"Place"})).toBeNull();});
it("prevents duplicate saves and stays in review after save failure",async()=>{setup();let reject!: (e:Error)=>void;vi.spyOn(kicad,"saveDefinition").mockImplementation(()=>new Promise((_,r)=>{reject=r;}));const save=screen.getByRole("button",{name:"Save to library"});fireEvent.click(save);fireEvent.click(save);expect(kicad.saveDefinition).toHaveBeenCalledTimes(1);expect((save as HTMLButtonElement).disabled).toBe(true);reject(new Error("Save failed"));await waitFor(()=>expect(screen.getByRole("alert").textContent).toBe("Save failed"));expect((screen.getByRole("button",{name:"Save to library"}) as HTMLButtonElement).disabled).toBe(false);expect(screen.getByLabelText("Component name")).toBeTruthy();});

it("uses responsive backing sizes and disconnects preview observers",()=>{
 let width=600,height=350;const callbacks:(()=>void)[]=[],disconnect=vi.fn();vi.stubGlobal("ResizeObserver",class{constructor(cb:()=>void){callbacks.push(cb);}observe(){}disconnect=disconnect;});
 vi.spyOn(HTMLElement.prototype,"getBoundingClientRect").mockImplementation(()=>({x:0,y:0,left:0,top:0,right:width,bottom:height,width,height,toJSON(){}}));
 setup();const canvas=screen.getByLabelText("Footprint preview") as HTMLCanvasElement;expect(canvas.width).toBe(600);expect(canvas.height).toBe(350);width=820;height=430;callbacks.forEach(cb=>cb());expect(canvas.width).toBe(820);expect(canvas.height).toBe(430);
 fireEvent.click(screen.getByRole("button",{name:"Back"}));expect(disconnect).toHaveBeenCalledTimes(2);
});
it("zooms and middle-drags each preview independently, and Fit resets its view",()=>{
 vi.stubGlobal("PointerEvent",MouseEvent);
 vi.spyOn(HTMLElement.prototype,"getBoundingClientRect").mockReturnValue({x:0,y:0,left:0,top:0,right:400,bottom:260,width:400,height:260,toJSON(){}});
 setup();const methods:Record<string,ReturnType<typeof vi.fn>>={};const ctx=new Proxy({} as CanvasRenderingContext2D,{get:(_,key)=>methods[String(key)]??=vi.fn(),set:()=>true});vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(ctx);
 const canvas=screen.getByLabelText("Footprint preview");fireEvent.wheel(canvas,{deltaY:-500,clientX:200,clientY:130});const zoomed=methods.scale.mock.calls[0][0],originalX=methods.translate.mock.calls[0][0];methods.scale.mockClear();methods.translate.mockClear();
 fireEvent.pointerDown(canvas,{button:1,clientX:200,clientY:130});fireEvent.pointerMove(canvas,{clientX:230,clientY:150});expect(methods.translate.mock.calls[0][0]).toBeCloseTo(originalX+30);fireEvent.pointerUp(canvas);methods.translate.mockClear();fireEvent.pointerMove(canvas,{clientX:300,clientY:180});expect(methods.translate).not.toHaveBeenCalled();
 fireEvent.pointerDown(canvas,{button:0,clientX:230,clientY:150});fireEvent.pointerMove(canvas,{clientX:240,clientY:160});expect(methods.translate.mock.calls[0][0]).toBeCloseTo(originalX+30+10);fireEvent.pointerUp(canvas);methods.translate.mockClear();methods.scale.mockClear();
 fireEvent.click(screen.getByRole("button",{name:"Fit footprint preview"}));expect(methods.scale.mock.calls[0][0]).toBeLessThan(zoomed);expect(screen.queryByLabelText("Preview symbol unit")).toBeNull();expect(screen.queryByLabelText("Preview body style")).toBeNull();
});

it("pans preview with left-drag and suppresses click selection on drag release", () => {
 vi.stubGlobal("PointerEvent", MouseEvent);
 vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 400, bottom: 260, width: 400, height: 260, toJSON() {} });
 setup();
 const methods: Record<string, ReturnType<typeof vi.fn>> = {};
 const ctx = new Proxy({} as CanvasRenderingContext2D, { get: (_, key) => methods[String(key)] ??= vi.fn(), set: () => true });
 vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(ctx);
 const canvas = screen.getByLabelText("Footprint preview");
 const padRow = screen.getByRole("row", { name: /1.*1/ });
 expect(padRow.classList.contains("selected")).toBe(false);

 // Left-drag starts at pad (200, 130) and pans to (240, 170), releasing over the pad's new position
 fireEvent.pointerDown(canvas, { button: 0, clientX: 200, clientY: 130 });
 fireEvent.pointerMove(canvas, { clientX: 240, clientY: 170 });
 fireEvent.pointerUp(canvas);
 fireEvent.click(canvas, { clientX: 240, clientY: 170 });
 expect(padRow.classList.contains("selected")).toBe(false);

 // Reset view so pad is back at center (200, 130)
 fireEvent.click(screen.getByRole("button", { name: "Fit footprint preview" }));

 // Plain left-click without drag selects the pad
 fireEvent.pointerDown(canvas, { button: 0, clientX: 200, clientY: 130 });
 fireEvent.pointerUp(canvas);
 fireEvent.click(canvas, { clientX: 200, clientY: 130 });
 expect(padRow.classList.contains("selected")).toBe(true);
});

it("renders 3 columns in the pin table: Pad, Symbol pin, and NC checkbox which toggles ncPins", async () => {
  const place = setup();
  vi.spyOn(kicad, "saveDefinition").mockResolvedValue();
  const table = screen.getByRole("table");
  const headers = within(table).getAllByRole("columnheader");
  expect(headers.map((h) => h.textContent)).toEqual(["Pad", "Symbol pin", "NC"]);
  expect(headers[0].classList.contains("col-pad")).toBe(true);
  expect(headers[1].classList.contains("col-symbol-pin")).toBe(true);
  expect(headers[2].classList.contains("col-nc")).toBe(true);
  expect(headers[2].getAttribute("title")).toContain("Not connected");

  const ncCheckbox = screen.getByRole("checkbox", { name: "NC pad 1" }) as HTMLInputElement;
  expect(ncCheckbox).toBeTruthy();
  expect(ncCheckbox.checked).toBe(false);

  fireEvent.click(ncCheckbox);
  expect(ncCheckbox.checked).toBe(true);

  const saveBtn = screen.getByRole("button", { name: "Place" });
  fireEvent.click(saveBtn);
  await waitFor(() => expect(place).toHaveBeenCalled());
  const placedDef: ComponentDefinition = place.mock.calls[0][0];
  expect(placedDef.ncPins).toEqual(["1"]);

  fireEvent.click(ncCheckbox);
  expect(ncCheckbox.checked).toBe(false);
});

it("renders review step with information on the left and pin assignments on the right", () => {
  setup();
  const bottom = document.querySelector(".component-review-bottom") as HTMLElement;
  expect(bottom).toBeTruthy();
  const info = bottom.querySelector(".component-review-info") as HTMLElement;
  const pins = bottom.querySelector(".component-review-pins") as HTMLElement;
  expect(info).toBeTruthy();
  expect(pins).toBeTruthy();
  expect(within(info).getByLabelText("Component name")).toBeTruthy();
  expect(within(info).getByLabelText("Component partName")).toBeTruthy();
  expect(within(info).getByLabelText("Component value")).toBeTruthy();
  expect(within(info).getByLabelText("Component referencePrefix")).toBeTruthy();
  expect(within(pins).getByRole("table")).toBeTruthy();
  expect(within(pins).getByRole("heading", { name: "Pin assignments" })).toBeTruthy();
});

it("renders footprint and symbol library browser with col-name, centered col-source and centered col-actions", async () => {
  setup(undefined, null);
  fireEvent.click(screen.getByRole("button", { name: "Create new component" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Use footprint" })).toBeTruthy());
  const table = screen.getByRole("table");
  const headers = within(table).getAllByRole("columnheader");
  expect(headers.map((h) => h.textContent)).toEqual(["Name", "Source", "Pins", "Actions"]);
  expect(headers[0].classList.contains("col-name")).toBe(true);
  expect(headers[1].classList.contains("col-source")).toBe(true);
  expect(headers[2].classList.contains("col-pin-count")).toBe(true);
  expect(headers[3].classList.contains("col-actions")).toBe(true);
  const row = screen.getByRole("button", { name: "Use footprint" }).closest("tr")!;
  const cells = within(row).getAllByRole("cell");
  expect(cells[0].classList.contains("col-name")).toBe(true);
  expect(cells[1].classList.contains("col-source")).toBe(true);
  expect(cells[2].classList.contains("col-pin-count")).toBe(true);
  expect(cells[3].classList.contains("col-actions")).toBe(true);
});

it("previews and selects a footprint or symbol when clicking its table row directly", async () => {
  setup(undefined, null);
  vi.spyOn(kicad, "footprint").mockResolvedValue({ ...definition.footprint, id: "footprint" });
  vi.spyOn(kicad, "symbol").mockResolvedValue({ id: "symbol", name: "Library symbol", source: "", raw: "", reference: "J", diagnostics: [], units: [{ unit: 1, bodyStyle: 1, graphics: [], pins: [] }] });
  fireEvent.click(screen.getByRole("button", { name: "Create new component" }));
  const next = screen.getByRole("button", { name: "Next" }) as HTMLButtonElement;
  expect(next.disabled).toBe(true);
  await waitFor(() => expect(screen.getByRole("button", { name: "Use footprint" })).toBeTruthy());
  const row = screen.getByRole("button", { name: "Use footprint" }).closest("tr")!;
  expect(row.classList.contains("selected")).toBe(false);
  const nameCell = within(row).getByText("footprint");
  fireEvent.click(nameCell);
  await waitFor(() => expect(next.disabled).toBe(false));
  expect(row.classList.contains("selected")).toBe(true);
  expect(kicad.footprint).toHaveBeenCalledWith("footprint");

  fireEvent.click(next);
  await waitFor(() => expect(screen.getByRole("button", { name: "Use symbol" })).toBeTruthy());
  const symbolRow = screen.getByRole("button", { name: "Use symbol" }).closest("tr")!;
  expect(symbolRow.classList.contains("selected")).toBe(false);
  const symbolNameCell = within(symbolRow).getByText("symbol");
  fireEvent.click(symbolNameCell);
  await waitFor(() => expect(symbolRow.classList.contains("selected")).toBe(true));
  expect(kicad.symbol).toHaveBeenCalledWith("symbol");
});

it("renders saved components with Name, Footprint, Symbol, Actions and prevents deleting in-use components",async()=>{setup(undefined,null,(d)=>d.id==="d");fireEvent.click(screen.getByRole("button",{name:"Use saved component"}));await waitFor(()=>expect(screen.getByRole("button",{name:"Load"})).toBeTruthy());const table=screen.getByRole("table");expect(within(table).getAllByRole("columnheader").map(h=>h.textContent)).toEqual(["Name","Footprint","Symbol","Actions"]);const headers=within(table).getAllByRole("columnheader");expect(headers[0].classList.contains("col-name")).toBe(true);expect(headers[1].classList.contains("col-footprint")).toBe(true);expect(headers[2].classList.contains("col-symbol")).toBe(true);expect(headers[3].classList.contains("col-actions")).toBe(true);const row=screen.getByRole("button",{name:"Load"}).closest("tr")!;const cells=within(row).getAllByRole("cell");expect(cells[0].textContent).toBe("Connector");expect(cells[0].classList.contains("col-name")).toBe(true);expect(cells[1].textContent).toBe("Connector footprint");expect(cells[1].classList.contains("col-footprint")).toBe(true);expect(cells[2].textContent).toBe("Generic");expect(cells[2].classList.contains("col-symbol")).toBe(true);expect(cells[3].classList.contains("col-actions")).toBe(true);expect(within(cells[3]).getAllByRole("button")).toHaveLength(3);const deleteBtn=screen.getByRole("button",{name:"Delete Connector"}) as HTMLButtonElement;expect(deleteBtn.disabled).toBe(true);expect(deleteBtn.getAttribute("title")).toBe("Cannot delete: component is in use on the board");expect(screen.queryByRole("separator")).toBeNull();});
it("resizes creation panels by keyboard and captured pointer, restores cancellation and retains ratio",async()=>{
 vi.stubGlobal("PointerEvent",class extends MouseEvent{pointerId:number;constructor(type:string,init:PointerEventInit){super(type,init);this.pointerId=init.pointerId??1;}});
 setup(undefined,null);fireEvent.click(screen.getByRole("button",{name:"Create new component"}));const splitter=screen.getByRole("separator",{name:"Resize library list and previews"});const capture=vi.fn(),release=vi.fn();Object.assign(splitter,{setPointerCapture:capture,hasPointerCapture:()=>true,releasePointerCapture:release});
 fireEvent.keyDown(splitter,{key:"Home"});const min=splitter.getAttribute("aria-valuenow");fireEvent.keyDown(splitter,{key:"ArrowDown"});expect(Number(splitter.getAttribute("aria-valuenow"))).toBeGreaterThan(Number(min));fireEvent.keyDown(splitter,{key:"Home"});
 fireEvent.pointerDown(splitter,{button:0,pointerId:7,clientY:200});fireEvent.pointerMove(splitter,{pointerId:7,clientY:1000});expect(splitter.getAttribute("aria-valuenow")).toBe(splitter.getAttribute("aria-valuemax"));fireEvent.pointerCancel(splitter,{pointerId:7});expect(splitter.getAttribute("aria-valuenow")).toBe(min);expect(capture).toHaveBeenCalledWith(7);expect(release).toHaveBeenCalledWith(7);
 fireEvent.keyDown(splitter,{key:"End"});const max=splitter.getAttribute("aria-valuenow");fireEvent.click(screen.getByRole("button",{name:"Configuration"}));fireEvent.click(screen.getByRole("button",{name:"Back to component"}));expect(splitter.getAttribute("aria-valuenow")).toBe(max);
 await waitFor(()=>expect(screen.getByRole("button",{name:"Use footprint"})).toBeTruthy());fireEvent.click(screen.getByRole("button",{name:"Use footprint"}));await waitFor(()=>expect((screen.getByRole("button",{name:"Next"}) as HTMLButtonElement).disabled).toBe(false));fireEvent.click(screen.getByRole("button",{name:"Next"}));expect(screen.getByRole("separator").getAttribute("aria-valuenow")).toBe(max);
});

it("closes directly without confirmation if no footprint has been selected", () => {
 const onClose = vi.fn();
 setup(undefined, null, undefined, onClose);
 fireEvent.click(screen.getByRole("button", { name: "Close" }));
 expect(onClose).toHaveBeenCalledTimes(1);
});

it("shows discard confirmation when footprint is selected and keeps editing or discards", async () => {
 const onClose = vi.fn();
 setup(undefined, null, undefined, onClose);
 await newFootprint();
 const closeBtn = screen.getByRole("button", { name: "Close" });
 fireEvent.click(closeBtn);
 expect(onClose).not.toHaveBeenCalled();
 expect(screen.getByRole("dialog", { name: "Discard component draft" })).toBeTruthy();
 fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
 expect(screen.queryByRole("dialog", { name: "Discard component draft" })).toBeNull();
 expect(onClose).not.toHaveBeenCalled();
 fireEvent.keyDown(screen.getByRole("dialog", { name: "Component library" }), { key: "Escape" });
 expect(screen.getByRole("dialog", { name: "Discard component draft" })).toBeTruthy();
 fireEvent.click(screen.getByRole("button", { name: "Discard and close" }));
 expect(onClose).toHaveBeenCalledTimes(1);
});

it("shows cached pin counts without loading library geometry and distinguishes unknown from zero", async () => {
  setup(undefined, null);
  vi.mocked(kicad.search).mockResolvedValue({entries:[
    {id:"pins",name:"Connector",sourceId:"s",kind:"footprint",pinCount:24},
    {id:"zero",name:"Mechanical",sourceId:"s",kind:"footprint",pinCount:0},
    {id:"old",name:"Legacy",sourceId:"s",kind:"footprint"}],total:3});
  const load=vi.spyOn(kicad,"footprint");
  fireEvent.click(screen.getByRole("button",{name:"Create new component"}));
  await waitFor(()=>expect(screen.getByRole("columnheader",{name:"Pins"})).toBeTruthy());
  await waitFor(()=>expect(screen.getByText("24")).toBeTruthy());
  expect(screen.getByText("0")).toBeTruthy();
  expect(screen.getByTitle("Rescan this library source to index pin counts.").textContent).toBe("\u2014");
  expect(load).not.toHaveBeenCalled();
});

it("provides a dedicated replacement workspace with independent searches and only replacement actions", async () => {
  const symbol = {id:"s",name:"Original symbol",source:"",raw:"",reference:"U",diagnostics:[],units:[{unit:1,bodyStyle:1,graphics:[],pins:[{number:"A",name:"Pin",x:0,y:0,rotation:0,length:1,electricalType:"passive",hidden:false}]}]};
  const original={...structuredClone(definition),symbol,pinMap:{"1":"A"}};
  vi.spyOn(kicad,"sources").mockResolvedValue([]); vi.spyOn(kicad,"definitions").mockResolvedValue([]);
  const search=vi.spyOn(kicad,"search").mockImplementation(async kind=>({entries:[{id:kind==="footprint"?"new-fp":"new-symbol",name:kind==="footprint"?"New footprint":"New symbol",sourceId:"source",kind,pinCount:1}],total:1}));
  vi.spyOn(HTMLCanvasElement.prototype,"getContext").mockReturnValue(null);
  vi.spyOn(kicad,"footprint").mockResolvedValue({...original.footprint,id:"new-fp",name:"New footprint"});
  vi.spyOn(kicad,"symbol").mockResolvedValue({...symbol,id:"new-symbol",name:"New symbol"});
  const apply=vi.fn(),place=vi.fn();const save=vi.spyOn(kicad,"saveDefinition");
  render(()=><ComponentManager initial={original} onClose={()=>{}} onPlace={place} onApply={apply} />);
  expect(screen.queryByRole("button",{name:"Place"})).toBeNull();
  expect(screen.queryByRole("button",{name:"Save to library"})).toBeNull();
  expect(screen.queryByRole("button",{name:"Main screen"})).toBeNull();
  expect(screen.queryByRole("button",{name:"Back"})).toBeNull();
  expect(screen.queryByRole("navigation",{name:"Component setup steps"})).toBeNull();
  const bottom=document.querySelector(".component-replacement-mode .component-review-bottom") as HTMLElement;
  expect(bottom).toBeTruthy();
  const info=bottom.querySelector(".component-review-info") as HTMLElement;
  const pins=bottom.querySelector(".component-review-pins") as HTMLElement;
  expect(info).toBeTruthy();
  expect(pins).toBeTruthy();
  expect(within(info).getByLabelText("Component name")).toBeTruthy();
  expect(within(info).getByLabelText("Component referencePrefix")).toBeTruthy();
  expect(within(pins).getByRole("heading",{name:"Pin assignments"})).toBeTruthy();
  expect(document.querySelector(".component-replacement-mode > .component-review-info")).toBeNull();
  const fp=screen.getByRole("region",{name:"Replacement footprints"});
  const sym=screen.getByRole("region",{name:"Replacement symbols"});
  fireEvent.input(screen.getByLabelText("Search replacement footprint"),{target:{value:"connector"}});
  fireEvent.input(screen.getByLabelText("Search replacement symbol"),{target:{value:"header"}});
  await waitFor(()=>expect(search).toHaveBeenCalledWith("footprint","connector",0,50));
  await waitFor(()=>expect(search).toHaveBeenCalledWith("symbol","header",0,50));
  await waitFor(()=>expect(within(fp).getByRole("button",{name:"Use footprint"})).toBeTruthy());
  fireEvent.click(within(fp).getByRole("button",{name:"Use footprint"}));
  await waitFor(()=>expect(screen.getByRole("heading",{name:"New footprint"})).toBeTruthy());
  await waitFor(()=>expect(within(sym).getByRole("button",{name:"Use symbol"})).toHaveProperty("disabled",false));
  expect(screen.getByLabelText("Map pad 1")).toHaveProperty("value","A");
  expect(screen.getByText("Original symbol")).toBeTruthy();
  fireEvent.click(within(sym).getByRole("button",{name:"Use symbol"}));
  await waitFor(()=>expect(screen.getByRole("heading",{name:"New symbol"})).toBeTruthy());
  fireEvent.input(screen.getByLabelText("Component name"),{target:{value:"Revised connector"}});
  fireEvent.click(screen.getByRole("button",{name:"Apply replacement"}));
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({name:"Revised connector",footprint:expect.objectContaining({id:"new-fp"}),symbol:expect.objectContaining({id:"new-symbol"}),pinMap:{"1":"A"}}));
  expect(place).not.toHaveBeenCalled();expect(save).not.toHaveBeenCalled();
  expect(original.footprint.id).toBe("fp");
});
