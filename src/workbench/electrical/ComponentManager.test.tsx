import { afterEach, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@solidjs/testing-library";
import { ComponentManager } from "./ComponentManager";
import { kicad, type ComponentDefinition } from "../../bridge/kicad";
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false }));
const definition: ComponentDefinition = { id:"d", name:"Connector", partName:"P", value:"V", referencePrefix:"J", pinMap:{"1":"1"}, footprint:{id:"fp",name:"Connector footprint",source:"",raw:"",graphics:[],diagnostics:[],pads:[{number:"1",x:0,y:0,width:1,height:1,rotation:0,shape:"rect",plated:false,layers:["F.Cu"]}]} };
afterEach(() => {vi.restoreAllMocks();vi.unstubAllGlobals();});
function setup(reason?: string, initial: ComponentDefinition | null = definition, isInUse?: (d: ComponentDefinition) => boolean, onClose = vi.fn(), definitions = [definition]) {
 vi.spyOn(kicad,"sources").mockResolvedValue([]); vi.spyOn(kicad,"definitions").mockResolvedValue(definitions); vi.spyOn(kicad,"search").mockImplementation(async kind => ({entries:[{id:kind,name:kind,sourceId:"s",kind}],total:1})); vi.spyOn(kicad,"footprint").mockResolvedValue(definition.footprint); vi.spyOn(kicad,"symbol").mockResolvedValue({id:"sym",name:"Library symbol",source:"",raw:"",reference:"J",diagnostics:[],units:[{unit:1,bodyStyle:1,graphics:[],pins:[]}]}); vi.spyOn(HTMLCanvasElement.prototype,"getContext").mockReturnValue(null);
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
it("loads saved components through a table and saves before placement", async () => { const place=setup(undefined, null); vi.spyOn(kicad,"saveDefinition").mockResolvedValue(); fireEvent.click(screen.getByRole("button",{name:"Use saved component"})); await waitFor(() => expect(screen.getByRole("cell",{name:"Connector"})).toBeTruthy()); fireEvent.click(screen.getByRole("cell",{name:"Connector"})); fireEvent.click(screen.getByRole("button",{name:"Place"})); await waitFor(() => expect(place).toHaveBeenCalledWith(definition)); });
it("shows the library spinner while saved components load for the first time", async () => {
  let resolveDefs!: (list: ComponentDefinition[]) => void;
  vi.spyOn(kicad,"sources").mockResolvedValue([]);
  vi.spyOn(kicad,"definitions").mockImplementation(() => new Promise(r => { resolveDefs = r; }));
  vi.spyOn(kicad,"search").mockImplementation(async kind => ({entries:[{id:kind,name:kind,sourceId:"s",kind}],total:1}));
  vi.spyOn(kicad,"footprint").mockResolvedValue(definition.footprint);
  vi.spyOn(HTMLCanvasElement.prototype,"getContext").mockReturnValue(null);
  const place=vi.fn(); render(() => <ComponentManager onClose={vi.fn()} onPlace={place} />);
  fireEvent.click(screen.getByRole("button",{name:"Use saved component"}));
  const spinner=document.querySelector(".component-library-loading");
  expect(spinner?.textContent).toContain("Loading saved components");
  expect(screen.queryByRole("table")).toBeNull();
  expect(document.querySelector(".library-results")?.getAttribute("aria-busy")).toBe("true");
  resolveDefs([definition]);
  await waitFor(() => expect(screen.getByRole("cell",{name:"Connector"})).toBeTruthy());
  expect(document.querySelector(".component-library-loading")).toBeNull();
  expect(screen.getByRole("table")).toBeTruthy();
  expect(document.querySelector(".library-results")?.getAttribute("aria-busy")).toBe("false");
});
async function newFootprint() { fireEvent.click(screen.getByRole("button",{name:"Create new component"})); expect((screen.getByRole("button",{name:"Next"}) as HTMLButtonElement).disabled).toBe(true); await waitFor(() => expect(screen.getByRole("cell",{name:"footprint"})).toBeTruthy()); fireEvent.click(screen.getByRole("cell",{name:"footprint"})); await waitFor(() => expect((screen.getByRole("button",{name:"Next"}) as HTMLButtonElement).disabled).toBe(false)); fireEvent.click(screen.getByRole("button",{name:"Next"})); }
it("guides a new generic-symbol component to mapping and save-only",async()=>{ setup(undefined, null); expect(kicad.search).not.toHaveBeenCalled(); vi.spyOn(kicad,"saveDefinition").mockResolvedValue(); await newFootprint(); expect(screen.getByRole("heading",{name:"Generic symbol"})).toBeTruthy(); fireEvent.click(screen.getByRole("button",{name:"Next"})); expect(screen.getByLabelText("Map pad 1")).toBeTruthy(); fireEvent.click(screen.getByRole("button",{name:"Save to library"})); await waitFor(()=>expect(screen.getByText("Component saved to library.")).toBeTruthy()); });
it("resets mappings on library symbol selection and clears it after a footprint change",async()=>{setup(undefined, null);await newFootprint();await waitFor(()=>expect(screen.getByRole("cell",{name:"symbol"})).toBeTruthy());fireEvent.click(screen.getByRole("cell",{name:"symbol"}));await waitFor(()=>expect(screen.getByRole("heading",{name:"Library symbol"})).toBeTruthy());fireEvent.click(screen.getByRole("button",{name:"Next"}));expect((screen.getByLabelText("Map pad 1") as HTMLSelectElement).value).toBe("");fireEvent.click(screen.getByRole("button",{name:"Back"}));fireEvent.click(screen.getByRole("button",{name:"Back"}));await waitFor(()=>expect(screen.getByRole("cell",{name:"footprint"})).toBeTruthy());fireEvent.click(screen.getByRole("cell",{name:"footprint"}));await waitFor(()=>expect(screen.getByRole("heading",{name:"Generic symbol"})).toBeTruthy());});

it("keeps the footprint step blocked after a failed library load",async()=>{setup(undefined,null);vi.mocked(kicad.footprint).mockRejectedValue(new Error("Cannot read footprint"));fireEvent.click(screen.getByRole("button",{name:"Create new component"}));await waitFor(()=>expect(screen.getByRole("cell",{name:"footprint"})).toBeTruthy());fireEvent.click(screen.getByRole("cell",{name:"footprint"}));await waitFor(()=>expect(screen.getByRole("alert").textContent).toBe("Cannot read footprint"));expect((screen.getByRole("button",{name:"Next"}) as HTMLButtonElement).disabled).toBe(true);expect(screen.queryByRole("button",{name:"Place"})).toBeNull();});
it("prevents duplicate saves and stays in review after save failure",async()=>{setup();let reject!: (e:Error)=>void;vi.spyOn(kicad,"saveDefinition").mockImplementation(()=>new Promise((_,r)=>{reject=r;}));const save=screen.getByRole("button",{name:"Save to library"});fireEvent.click(save);fireEvent.click(save);expect(kicad.saveDefinition).toHaveBeenCalledTimes(1);expect((save as HTMLButtonElement).disabled).toBe(true);reject(new Error("Save failed"));await waitFor(()=>expect(screen.getByRole("alert").textContent).toBe("Save failed"));expect((screen.getByRole("button",{name:"Save to library"}) as HTMLButtonElement).disabled).toBe(false);expect(screen.getByLabelText("Component name")).toBeTruthy();});

it("uses responsive backing sizes and disconnects preview observers",()=>{
 let width=600,height=350;const callbacks:(()=>void)[]=[],disconnect=vi.fn();vi.stubGlobal("ResizeObserver",class{constructor(cb:()=>void){callbacks.push(cb);}observe(){}disconnect=disconnect;});
 vi.spyOn(HTMLElement.prototype,"getBoundingClientRect").mockImplementation(()=>({x:0,y:0,left:0,top:0,right:width,bottom:height,width,height,toJSON(){}}));
 setup();const canvas=screen.getByLabelText("Footprint preview") as HTMLCanvasElement;expect(canvas.width).toBe(600);expect(canvas.height).toBe(350);width=820;height=430;callbacks.forEach(cb=>cb());expect(canvas.width).toBe(820);expect(canvas.height).toBe(430);
 fireEvent.click(screen.getByRole("button",{name:"Back"}));fireEvent.click(screen.getByRole("button",{name:"Back"}));expect(disconnect).toHaveBeenCalledTimes(2);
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

it("renders footprint and symbol library browser with col-name and centered col-source, rows keyboard-selectable", async () => {
  setup(undefined, null);
  fireEvent.click(screen.getByRole("button", { name: "Create new component" }));
  await waitFor(() => expect(screen.getByRole("cell", { name: "footprint" })).toBeTruthy());
  const table = screen.getByRole("table");
  const headers = within(table).getAllByRole("columnheader");
  expect(headers.map((h) => h.textContent)).toEqual(["Name ↑", "Source", "Pins"]);
  expect(headers[0].classList.contains("col-name")).toBe(true);
  expect(headers[1].classList.contains("col-source")).toBe(true);
  expect(headers[2].classList.contains("col-pin-count")).toBe(true);
  const row = screen.getByRole("cell", { name: "footprint" }).closest("tr")!;
  expect(row.tabIndex).toBe(0);
  const cells = within(row).getAllByRole("cell");
  expect(cells).toHaveLength(3);
  expect(cells[0].classList.contains("col-name")).toBe(true);
  expect(cells[1].classList.contains("col-source")).toBe(true);
  expect(cells[2].classList.contains("col-pin-count")).toBe(true);
});

it("previews and selects a footprint or symbol when clicking its row or pressing Enter", async () => {
  setup(undefined, null);
  vi.spyOn(kicad, "footprint").mockResolvedValue({ ...definition.footprint, id: "footprint" });
  vi.spyOn(kicad, "symbol").mockResolvedValue({ id: "symbol", name: "Library symbol", source: "", raw: "", reference: "J", diagnostics: [], units: [{ unit: 1, bodyStyle: 1, graphics: [], pins: [] }] });
  fireEvent.click(screen.getByRole("button", { name: "Create new component" }));
  const next = screen.getByRole("button", { name: "Next" }) as HTMLButtonElement;
  expect(next.disabled).toBe(true);
  await waitFor(() => expect(screen.getByRole("cell", { name: "footprint" })).toBeTruthy());
  const row = screen.getByRole("cell", { name: "footprint" }).closest("tr")!;
  expect(row.classList.contains("selected")).toBe(false);
  const nameCell = within(row).getByText("footprint");
  fireEvent.click(nameCell);
  await waitFor(() => expect(next.disabled).toBe(false));
  expect(row.classList.contains("selected")).toBe(true);
  expect(kicad.footprint).toHaveBeenCalledWith("footprint");

  fireEvent.click(next);
  await waitFor(() => expect(screen.getByRole("cell", { name: "symbol" })).toBeTruthy());
  const symbolRow = screen.getByRole("cell", { name: "symbol" }).closest("tr")!;
  expect(symbolRow.classList.contains("selected")).toBe(false);
  fireEvent.keyDown(symbolRow, { key: "Enter" });
  await waitFor(() => expect(symbolRow.classList.contains("selected")).toBe(true));
  expect(kicad.symbol).toHaveBeenCalledWith("symbol");
});

it("renders saved components with Name, Footprint, Symbol, Pins, Added, Actions and prevents deleting in-use components",async()=>{setup(undefined,null,(d)=>d.id==="d");fireEvent.click(screen.getByRole("button",{name:"Use saved component"}));await waitFor(()=>expect(screen.getByRole("cell",{name:"Connector"})).toBeTruthy());const table=screen.getByRole("table");expect(within(table).getAllByRole("columnheader").map(h=>h.textContent)).toEqual(["Name ↑","Footprint","Symbol","Pins","Added","Actions"]);const headers=within(table).getAllByRole("columnheader");expect(headers[0].classList.contains("col-name")).toBe(true);expect(headers[1].classList.contains("col-footprint")).toBe(true);expect(headers[2].classList.contains("col-symbol")).toBe(true);expect(headers[4].classList.contains("col-added")).toBe(true);expect(headers[5].classList.contains("col-actions")).toBe(true);const row=screen.getByRole("cell",{name:"Connector"}).closest("tr")!;const cells=within(row).getAllByRole("cell");expect(cells[0].textContent).toBe("Connector");expect(cells[0].classList.contains("col-name")).toBe(true);expect(cells[1].textContent).toBe("Connector footprint");expect(cells[1].classList.contains("col-footprint")).toBe(true);expect(cells[2].textContent).toBe("Generic");expect(cells[2].classList.contains("col-symbol")).toBe(true);expect(cells[4].textContent).toBe("\u2014");expect(cells[4].classList.contains("col-added")).toBe(true);expect(cells[5].classList.contains("col-actions")).toBe(true);expect(within(cells[5]).getAllByRole("button")).toHaveLength(3);const deleteBtn=screen.getByRole("button",{name:"Delete Connector"}) as HTMLButtonElement;expect(deleteBtn.disabled).toBe(true);expect(deleteBtn.getAttribute("title")).toBe("Cannot delete: component is in use on the board");expect(screen.queryByRole("separator")).toBeNull();});
it("sorts saved components by added date and searches footprint and symbol names",async()=>{
  const saved=(id:string,name:string,footprintName:string,symbolName:string|undefined,createdAt?:number):ComponentDefinition=>({
    id,name,partName:"P",value:"V",referencePrefix:"U",pinMap:{"1":"1"},createdAt,
    footprint:{id:`fp-${id}`,name:footprintName,source:"",raw:"",graphics:[],diagnostics:[],pads:[{number:"1",x:0,y:0,width:1,height:1,rotation:0,shape:"rect",plated:false,layers:["F.Cu"]}]},
    ...(symbolName?{symbol:{id:`sym-${id}`,name:symbolName,source:"",raw:"",reference:"U",units:[],diagnostics:[]}}:{})});
  const older=saved("zeta","Zeta","SOIC-8","LM358",1_700_000_000_000);
  const newer=saved("alpha","Alpha","R_0603","NMOS",1_730_000_000_000);
  setup(undefined,null,undefined,vi.fn(),[newer,older]);
  fireEvent.click(screen.getByRole("button",{name:"Use saved component"}));
  await waitFor(()=>expect(screen.getAllByRole("button",{name:/^Duplicate /})).toHaveLength(2));
  const order=()=>screen.getAllByRole("button",{name:/^Duplicate /}).map(b=>b.closest("tr")!.querySelector("td.col-name")!.textContent);
  expect(order()).toEqual(["Alpha","Zeta"]);
  fireEvent.click(screen.getByRole("button",{name:"Added"}));
  expect(order()).toEqual(["Zeta","Alpha"]);
  expect(screen.getByText("2023-11-14")).toBeTruthy();
  expect(screen.getByText("2024-10-27")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Sort library"),{target:{value:"added-desc"}});
  expect(order()).toEqual(["Alpha","Zeta"]);
  fireEvent.input(screen.getByLabelText("Search library"),{target:{value:"soic"}});
  expect(order()).toEqual(["Zeta"]);
  fireEvent.input(screen.getByLabelText("Search library"),{target:{value:"nmos"}});
  expect(order()).toEqual(["Alpha"]);
  fireEvent.input(screen.getByLabelText("Search library"),{target:{value:"alpha"}});
  expect(order()).toEqual(["Alpha"]);
  expect(kicad.search).not.toHaveBeenCalled();
});
it("resizes creation panels by keyboard and captured pointer, restores cancellation and retains ratio",async()=>{
 vi.stubGlobal("PointerEvent",class extends MouseEvent{pointerId:number;constructor(type:string,init:PointerEventInit){super(type,init);this.pointerId=init.pointerId??1;}});
 setup(undefined,null);fireEvent.click(screen.getByRole("button",{name:"Create new component"}));const splitter=screen.getByRole("separator",{name:"Resize library list and previews"});const capture=vi.fn(),release=vi.fn();Object.assign(splitter,{setPointerCapture:capture,hasPointerCapture:()=>true,releasePointerCapture:release});
 fireEvent.keyDown(splitter,{key:"Home"});const min=splitter.getAttribute("aria-valuenow");fireEvent.keyDown(splitter,{key:"ArrowDown"});expect(Number(splitter.getAttribute("aria-valuenow"))).toBeGreaterThan(Number(min));fireEvent.keyDown(splitter,{key:"Home"});
 fireEvent.pointerDown(splitter,{button:0,pointerId:7,clientY:200});fireEvent.pointerMove(splitter,{pointerId:7,clientY:1000});expect(splitter.getAttribute("aria-valuenow")).toBe(splitter.getAttribute("aria-valuemax"));fireEvent.pointerCancel(splitter,{pointerId:7});expect(splitter.getAttribute("aria-valuenow")).toBe(min);expect(capture).toHaveBeenCalledWith(7);expect(release).toHaveBeenCalledWith(7);
 fireEvent.keyDown(splitter,{key:"End"});const max=splitter.getAttribute("aria-valuenow");fireEvent.click(screen.getByRole("button",{name:"Configuration"}));fireEvent.click(screen.getByRole("button",{name:"Back to component"}));expect(splitter.getAttribute("aria-valuenow")).toBe(max);
 await waitFor(()=>expect(screen.getByRole("cell",{name:"footprint"})).toBeTruthy());fireEvent.click(screen.getByRole("cell",{name:"footprint"}));await waitFor(()=>expect((screen.getByRole("button",{name:"Next"}) as HTMLButtonElement).disabled).toBe(false));fireEvent.click(screen.getByRole("button",{name:"Next"}));expect(screen.getByRole("separator").getAttribute("aria-valuenow")).toBe(max);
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

it("filters and sorts the whole library and resets pagination when controls change", async () => {
  setup(undefined,null);
  const search=vi.mocked(kicad.search);
  search.mockResolvedValue({entries:[{id:"fp",name:"Result",sourceId:"s",kind:"footprint",pinCount:24}],total:120});
  fireEvent.click(screen.getByRole("button",{name:"Create new component"}));
  await waitFor(()=>expect(screen.getByText("Result")).toBeTruthy());
  fireEvent.click(screen.getByRole("button",{name:"Next page"}));
  await waitFor(()=>expect(search).toHaveBeenLastCalledWith("footprint","",50,50,{sortBy:"name",sortDirection:"asc",pinCount:undefined}));
  await waitFor(()=>expect(screen.getByText("Result")).toBeTruthy());
  fireEvent.input(screen.getByLabelText("Filter by pin count"),{target:{value:"24"}});
  await waitFor(()=>expect(search).toHaveBeenLastCalledWith("footprint","",0,50,{sortBy:"name",sortDirection:"asc",pinCount:24}));
  await waitFor(()=>expect(screen.getByText("Result")).toBeTruthy());
  fireEvent.click(screen.getByRole("button",{name:"Pins"}));
  await waitFor(()=>expect(search).toHaveBeenLastCalledWith("footprint","",0,50,{sortBy:"pins",sortDirection:"asc",pinCount:24}));
  await waitFor(()=>expect(screen.getByRole("columnheader",{name:"Pins"}).getAttribute("aria-sort")).toBe("ascending"));
  fireEvent.change(screen.getByLabelText("Sort library"),{target:{value:"pins-desc"}});
  await waitFor(()=>expect(search).toHaveBeenLastCalledWith("footprint","",0,50,{sortBy:"pins",sortDirection:"desc",pinCount:24}));
  expect(kicad.footprint).not.toHaveBeenCalled(); expect(kicad.symbol).not.toHaveBeenCalled();
});

it("ignores an older result after changing pin count and rejects fractional counts",async()=>{
  setup(undefined,null);
  let release!: (page: Awaited<ReturnType<typeof kicad.search>>) => void;
  const search=vi.mocked(kicad.search);
  search.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
  fireEvent.click(screen.getByRole("button",{name:"Create new component"}));
  await waitFor(()=>expect(release).toBeDefined());
  search.mockResolvedValue({entries:[{id:"new",name:"New filtered result",sourceId:"s",kind:"footprint",pinCount:2}],total:1});
  fireEvent.input(screen.getByLabelText("Filter by pin count"),{target:{value:"2"}});
  await waitFor(()=>expect(screen.getByText("New filtered result")).toBeTruthy());
  release({entries:[{id:"old",name:"Old result",sourceId:"s",kind:"footprint"}],total:200});
  await Promise.resolve(); expect(screen.queryByText("Old result")).toBeNull();
  const calls=search.mock.calls.length;
  fireEvent.input(screen.getByLabelText("Filter by pin count"),{target:{value:"2.5"}});
  expect(screen.getByLabelText("Filter by pin count").getAttribute("aria-invalid")).toBe("true");
  expect(search).toHaveBeenCalledTimes(calls);
  fireEvent.input(screen.getByLabelText("Filter by pin count"),{target:{value:"0"}});
  await waitFor(()=>expect(search.mock.calls.at(-1)?.[4]?.pinCount).toBe(0));
});

it("returns to the first page when the indexed result set shrinks",async()=>{
  setup(undefined,null);
  const row={id:"fp",name:"Available entry",sourceId:"s",kind:"footprint" as const,pinCount:2};
  const search=vi.mocked(kicad.search);
  search.mockResolvedValueOnce({entries:[row],total:120}).mockResolvedValueOnce({entries:[],total:3}).mockResolvedValue({entries:[row],total:3});
  fireEvent.click(screen.getByRole("button",{name:"Create new component"}));
  await waitFor(()=>expect(screen.getByText("Available entry")).toBeTruthy());
  fireEvent.click(screen.getByRole("button",{name:"Next page"}));
  await waitFor(()=>expect(search).toHaveBeenCalledTimes(3));
  expect(search.mock.calls.map(call=>call[2])).toEqual([0,50,0]);
  await waitFor(()=>expect(screen.getByText("1-3 / 3")).toBeTruthy());
});

it("filters saved definitions using distinct electrical terminals",async()=>{
  const second=structuredClone(definition);second.id="two";second.name="Two pins";
  second.footprint.pads.push({...second.footprint.pads[0],number:"2"},{...second.footprint.pads[0],number:"2"},{...second.footprint.pads[0],number:"3",type:"np_thru_hole"});
  setup(undefined,null,undefined,vi.fn(),[definition,second]);
  fireEvent.click(screen.getByRole("button",{name:"Use saved component"}));
  await waitFor(()=>expect(screen.getByText("Two pins")).toBeTruthy());
  fireEvent.input(screen.getByLabelText("Filter by pin count"),{target:{value:"2"}});
  expect(screen.getByText("Two pins")).toBeTruthy();expect(screen.queryByText("Connector",{selector:"td.col-name"})).toBeNull();
  expect(within(screen.getByText("Two pins").closest("tr")!).getByText("2")).toBeTruthy();
  expect(kicad.search).not.toHaveBeenCalled();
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
  await waitFor(()=>expect(search).toHaveBeenCalledWith("footprint","connector",0,50,{pinCount:undefined,sortBy:"name",sortDirection:"asc"}));
  await waitFor(()=>expect(search).toHaveBeenCalledWith("symbol","header",0,50,{pinCount:undefined,sortBy:"name",sortDirection:"asc"}));
  fireEvent.input(within(fp).getByLabelText("Filter replacement footprint by pin count"),{target:{value:"8"}});
  await waitFor(()=>expect(search).toHaveBeenLastCalledWith("footprint","connector",0,50,{pinCount:8,sortBy:"name",sortDirection:"asc"}));
  fireEvent.click(within(sym).getByRole("button",{name:"Pins"}));
  await waitFor(()=>expect(search).toHaveBeenLastCalledWith("symbol","header",0,50,{pinCount:undefined,sortBy:"pins",sortDirection:"asc"}));
  expect((within(fp).getByLabelText("Filter replacement footprint by pin count") as HTMLInputElement).value).toBe("8");
  await waitFor(()=>expect(within(fp).getByRole("cell",{name:"New footprint"})).toBeTruthy());
  fireEvent.click(within(fp).getByRole("cell",{name:"New footprint"}));
  await waitFor(()=>expect(screen.getByRole("heading",{name:"New footprint"})).toBeTruthy());
  expect(screen.getByLabelText("Map pad 1")).toHaveProperty("value","A");
  expect(screen.getByText("Original symbol")).toBeTruthy();
  await waitFor(()=>expect(within(sym).getByRole("cell",{name:"New symbol"})).toBeTruthy());
  fireEvent.click(within(sym).getByRole("cell",{name:"New symbol"}));
  await waitFor(()=>expect(screen.getByRole("heading",{name:"New symbol"})).toBeTruthy());
  fireEvent.input(screen.getByLabelText("Component name"),{target:{value:"Revised connector"}});
  fireEvent.click(screen.getByRole("button",{name:"Apply replacement"}));
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({name:"Revised connector",footprint:expect.objectContaining({id:"new-fp"}),symbol:expect.objectContaining({id:"new-symbol"}),pinMap:{"1":"A"}}));
  expect(place).not.toHaveBeenCalled();expect(save).not.toHaveBeenCalled();
  expect(original.footprint.id).toBe("fp");
});

it("loads saved component when clicking the footprint cell or using keyboard on the name cell", async () => {
  setup(undefined, null);
  fireEvent.click(screen.getByRole("button", { name: "Use saved component" }));
  await waitFor(() => expect(screen.getByRole("cell", { name: "Connector footprint" })).toBeTruthy());

  // Click footprint cell goes directly to review & pin assignments
  fireEvent.click(screen.getByRole("cell", { name: "Connector footprint" }));
  expect(screen.getByRole("button", { name: "Place" })).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Replacement footprints" })).toBeNull();

  // Return to saved tab via Back -> Back (review -> geometry -> saved) or Main screen; clicking Edit goes to footprint & symbol
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByRole("region", { name: "Replacement footprints" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  await waitFor(() => expect(screen.getByRole("cell", { name: "Connector" })).toBeTruthy());

  // Enter key on name cell goes directly to review & pin assignments
  fireEvent.keyDown(screen.getByRole("cell", { name: "Connector" }), { key: "Enter" });
  expect(screen.getByRole("button", { name: "Place" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Edit Connector" })).toBeTruthy());

  // Clicking Edit goes to footprint & symbol
  fireEvent.click(screen.getByRole("button", { name: "Edit Connector" }));
  expect(screen.getByRole("region", { name: "Replacement footprints" })).toBeTruthy();
});

const footerButtons = () => within(document.querySelector<HTMLElement>(".component-manager > footer")!)
  .getAllByRole("button").map(button => button.textContent?.trim());

it("uses the requested navigation order throughout new component creation", async () => {
  setup(undefined, null);
  expect(footerButtons()).toEqual(["Close"]);
  fireEvent.click(screen.getByRole("button", { name: "Create new component" }));
  expect(footerButtons()).toEqual(["Back", "Next", "Close"]);
  await waitFor(() => expect(screen.getByRole("cell", { name: "footprint" })).toBeTruthy());
  fireEvent.click(screen.getByRole("cell", { name: "footprint" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Next" })).toHaveProperty("disabled", false));
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  expect(footerButtons()).toEqual(["Main screen", "Back", "Next", "Close"]);
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  expect(footerButtons()).toEqual(["Main screen", "Back", "Save to library", "Place", "Close"]);
  expect(screen.queryByRole("button", { name: /Change footprint|Change symbol/ })).toBeNull();
  const close = screen.getByRole("button", { name: "Close" });
  close.focus();
  fireEvent.keyDown(close, { key: "Tab" });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Configuration" }));
  fireEvent.keyDown(document.activeElement!, { key: "Tab", shiftKey: true });
  expect(document.activeElement).toBe(close);
});

it("opens Edit in the footprint/symbol step and keeps saved navigation and draft fields intact", async () => {
  const original = structuredClone(definition);
  const pin = { number: "A", name: "Signal", x: 0, y: 0, rotation: 0, length: 1, electricalType: "passive", hidden: false };
  original.symbol = { id: "original-symbol", name: "Original symbol", source: "", raw: "", reference: "U", diagnostics: [],
    units: [{ unit: 1, bodyStyle: 1, graphics: [], pins: [pin, { ...pin, number: "B" }] }] };
  original.pinMap = { "1": "B" };
  original.ncPins = ["1"];
  const before = structuredClone(original);
  setup(undefined, null, undefined, vi.fn(), [original]);
  const save = vi.spyOn(kicad, "saveDefinition").mockResolvedValue();
  const footprint = { ...original.footprint, id: "new-fp", name: "New footprint", pads: [...original.footprint.pads, { ...original.footprint.pads[0], number: "2" }] };
  const symbol = { ...original.symbol, id: "new-symbol", name: "New symbol", units: [{ unit: 1, bodyStyle: 1, graphics: [], pins: [{ ...pin, number: "B" }, { ...pin, number: "C" }] }] };
  vi.mocked(kicad.footprint).mockResolvedValue(footprint);
  vi.mocked(kicad.symbol).mockResolvedValue(symbol);
  fireEvent.click(screen.getByRole("button", { name: "Use saved component" }));
  expect(footerButtons()).toEqual(["Back", "Close"]);
  await waitFor(() => expect(screen.getByRole("button", { name: "Edit Connector" })).toBeTruthy());
  expect(screen.queryByRole("button", { name: "Load" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Edit Connector" }));
  expect(footerButtons()).toEqual(["Main screen", "Back", "Next", "Close"]);
  expect(screen.getByRole("navigation").querySelector('[aria-current="step"]')?.textContent).toBe("Footprint and symbol");
  expect(screen.queryByRole("button", { name: "Save to library" })).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Search replacement footprint")));
  await waitFor(() => expect(screen.getByRole("cell", { name: "footprint" })).toBeTruthy());
  fireEvent.click(screen.getByRole("cell", { name: "footprint" }));
  await waitFor(() => expect(screen.getByRole("heading", { name: "New footprint" })).toBeTruthy());
  fireEvent.click(screen.getByRole("cell", { name: "symbol" }));
  await waitFor(() => expect(screen.getByRole("heading", { name: "New symbol" })).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  expect(footerButtons()).toEqual(["Main screen", "Back", "Save to library", "Place", "Close"]);
  expect(screen.getByLabelText("Map pad 1")).toHaveProperty("value", "B");
  expect(screen.getByLabelText("Map pad 2")).toHaveProperty("value", "");
  expect(screen.getByLabelText("NC pad 1")).toHaveProperty("checked", true);
  fireEvent.change(screen.getByLabelText("Map pad 2"), { target: { value: "C" } });
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByRole("region", { name: "Replacement footprints" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "Replacement symbols" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Configuration" }));
  fireEvent.click(screen.getByRole("button", { name: "Back to component" }));
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  expect(screen.getByLabelText("Map pad 2")).toHaveProperty("value", "C");
  fireEvent.click(screen.getByRole("button", { name: "Save to library" }));
  await waitFor(() => expect(save).toHaveBeenCalledWith({ ...before, footprint, symbol, pinMap: { "1": "B", "2": "C" } }));
  expect(original).toEqual(before);
});

it("supports generic symbols and blocks Next while saved geometry loads or is unsupported", async () => {
  setup();
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  const next = screen.getByRole("button", { name: "Next" });
  let resolve!: (value: ComponentDefinition["footprint"]) => void;
  vi.mocked(kicad.footprint).mockImplementation(() => new Promise(r => { resolve = r; }));
  await waitFor(() => expect(screen.getByRole("cell", { name: "footprint" })).toBeTruthy());
  fireEvent.click(screen.getByRole("cell", { name: "footprint" }));
  expect(next).toHaveProperty("disabled", true);
  expect(screen.getByRole("button", { name: "Back" })).toHaveProperty("disabled", true);
  resolve({ ...definition.footprint, diagnostics: ["Unsupported pad"] });
  await waitFor(() => expect(screen.getByRole("button", { name: "Back" })).toHaveProperty("disabled", false));
  expect(next).toHaveProperty("disabled", true);
  vi.mocked(kicad.footprint).mockResolvedValue(definition.footprint);
  fireEvent.click(screen.getByRole("cell", { name: "footprint" }));
  await waitFor(() => expect(next).toHaveProperty("disabled", false));
  fireEvent.click(screen.getByRole("button", { name: "Use generic symbol" }));
  fireEvent.click(next);
  expect(screen.getByLabelText("Map pad 1")).toHaveProperty("value", "1");
  expect(screen.queryByRole("button", { name: /Change footprint|Change symbol/ })).toBeNull();
});
