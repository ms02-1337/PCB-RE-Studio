import { expect, it } from "vitest";
import type { ComponentDefinition } from "../../bridge/kicad";
import { drawPadNumbers, drawSymbolPins, fitLibraryPreview, libraryPreviewBounds, previewPoint } from "./libraryPreview";
const definition:ComponentDefinition={id:"d",name:"D",partName:"",value:"",referencePrefix:"J",pinMap:{},footprint:{id:"f",name:"F",source:"",raw:"",diagnostics:[],graphics:[{kind:"circle",points:[{x:900,y:500},{x:1100,y:500}],width:2,fill:false},{kind:"text",points:[{x:1200,y:700}],width:0,fill:false,text:"off-origin label"}],pads:[{number:"1",type:"thru_hole",x:1400,y:600,width:200,height:70,rotation:45,shape:"rect",plated:true,layers:["*.Cu"],drill:{width:80,height:30,x:20,y:0}}]}};
it("fits large off-origin graphics, rotated pads, drills and labels into multiple aspect ratios",()=>{const b=libraryPreviewBounds(definition,false);expect(b.left).toBeLessThanOrEqual(699);expect(b.right).toBeGreaterThan(1490);for(const [w,h] of [[800,500],[300,700]]){const v=fitLibraryPreview(b,w,h);for(const p of [{x:b.left,y:b.top},{x:b.right,y:b.bottom}]){const x=p.x*v.scale+v.x,y=p.y*v.scale+v.y;expect(x).toBeGreaterThanOrEqual(23.99);expect(x).toBeLessThanOrEqual(w-23.99);expect(y).toBeGreaterThanOrEqual(23.99);expect(y).toBeLessThanOrEqual(h-23.99);expect(previewPoint(v,{x,y}).x).toBeCloseTo(p.x);}}});
it("includes symbol pin endpoints and labels while defaulting to normal unit one",()=>{const d=structuredClone(definition);d.symbol={id:"s",name:"S",source:"",raw:"",reference:"J",diagnostics:[],units:[{unit:1,bodyStyle:1,graphics:[],pins:[{number:"2",name:"Long signal label",x:100,y:200,rotation:90,length:50,electricalType:"input",hidden:false}]},{unit:2,bodyStyle:1,graphics:[{kind:"rect",points:[{x:1e6,y:1e6}],width:1,fill:false}],pins:[]}]};const b=libraryPreviewBounds(d,true);expect(b.top).toBeLessThanOrEqual(-250);expect(b.right).toBeGreaterThan(115);expect(b.right).toBeLessThan(200);});
it("handles missing definitions and tiny empty viewports without nonfinite transforms",()=>{for(const symbol of [false,true]){const b=libraryPreviewBounds(undefined,symbol),v=fitLibraryPreview(b,0,0);expect(Object.values(v).every(Number.isFinite)).toBe(true);expect(v.scale).toBeGreaterThan(0);}});

/** Recording 2D context: method calls AND property assignments land in
 * `calls` so tests can assert text colors, casing order and geometry. */
function recordingCtx() {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const ctx = new Proxy(
    {},
    {
      get: (_, key) =>
        key === "measureText"
          ? () => ({ width: 1 })
          : (...args: unknown[]) => { calls.push({ method: String(key), args }); },
      set: (_, key, value) => { calls.push({ method: String(key), args: [value] }); return true; },
    },
  ) as unknown as CanvasRenderingContext2D;
  return { ctx, calls };
}

it("draws symbol pin labels as an accent fill over a black casing, with Y inverted", () => {
  const { ctx, calls } = recordingCtx();
  drawSymbolPins(ctx, [
    { number: "1", name: "VCC", x: 10, y: -20, rotation: 0, length: 5, electricalType: "input", hidden: false },
  ]);
  // Symbol space is Y-flipped (the body draws under ctx.scale(1,-1)), so
  // the label lands at -pin.y.
  expect(calls).toContainEqual({ method: "strokeText", args: ["1 VCC", 10, 20] });
  expect(calls).toContainEqual({ method: "fillText", args: ["1 VCC", 10, 20] });
  // Casing under the accent fill: black is set before yellow.
  const casing = calls.findIndex((c) => c.method === "strokeStyle" && c.args[0] === "#000000");
  const fill = calls.findIndex((c) => c.method === "fillStyle" && c.args[0] === "#ffcd11");
  expect(casing).toBeGreaterThanOrEqual(0);
  expect(casing).toBeLessThan(fill);
  // Lead line from the pin origin outward.
  expect(calls).toContainEqual({ method: "lineTo", args: [15, 20] });
});

it("draws each pad's number centered on the pad with the same casing treatment", () => {
  const { ctx, calls } = recordingCtx();
  drawPadNumbers(ctx, { id: "preview", definition, reference: "", value: "", partName: "", x: 0, y: 0, layerId: "", rotation: 0, scale: 1, terminals: [] }, 1);
  expect(calls).toContainEqual({ method: "textAlign", args: ["center"] });
  expect(calls).toContainEqual({ method: "textBaseline", args: ["middle"] });
  // The fixture's pad 1 sits at (1400, 600) in local footprint space.
  expect(calls).toContainEqual({ method: "strokeText", args: ["1", 1400, 600] });
  expect(calls).toContainEqual({ method: "fillText", args: ["1", 1400, 600] });
  expect(calls.some((c) => c.method === "strokeStyle" && c.args[0] === "#000000")).toBe(true);
  expect(calls.some((c) => c.method === "fillStyle" && c.args[0] === "#ffcd11")).toBe(true);
});
