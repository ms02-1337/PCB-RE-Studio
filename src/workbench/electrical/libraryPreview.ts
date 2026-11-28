import type { ComponentDefinition, KGraphic, KPin, KPoint } from "../../bridge/kicad";
import type { ElectricalComponent } from "./model";
import { footprintBounds, isPlaceholderText, padPoint, terminalNumbers } from "./domain";
import { padContours, padHole } from "./padGeometry";

export interface PreviewBounds { left: number; top: number; right: number; bottom: number }
export interface PreviewView { scale: number; x: number; y: number }

/** Bounds of the geometry actually drawn, including label and stroke margins. */
export function libraryPreviewBounds(d: ComponentDefinition | undefined, symbol: boolean): PreviewBounds {
  const points: KPoint[] = [];
  const text = (value: string, x: number, y: number) => {
    points.push({x:x-0.25,y:y-1.25},{x:x+Math.max(1,value.length)+0.25,y:y+0.5});
  };
  const graphics = (values: KGraphic[], flipY: boolean) => {
    for (const g of values) {
      const a=g.points[0], b=g.points[1];
      if (!a) continue;
      const convert=(p:KPoint)=>({x:p.x,y:flipY?-p.y:p.y});
      if(g.kind === "text") { if(isPlaceholderText(g)) continue; const p=convert(a); text(g.text??"",p.x,p.y); continue; }
      const pad=Math.max(0.15,g.width)/2;
      const pts=g.kind === "circle" && b ? (()=>{const r=Math.hypot(b.x-a.x,b.y-a.y);return [{x:a.x-r,y:a.y-r},{x:a.x+r,y:a.y+r}];})() : g.points;
      for(const p of pts) {const q=convert(p);points.push({x:q.x-pad,y:q.y-pad},{x:q.x+pad,y:q.y+pad});}
    }
  };
  if(d) {
    if(!symbol) {
      graphics(d.footprint.graphics,false);
      for(const p of d.footprint.pads) {
        for(const contour of padContours(p)) points.push(...contour);
        points.push(...padHole(p));
      }
      const b=footprintBounds(d.footprint);
      if(b) text(d.referencePrefix,(b.minX+b.maxX)/2,b.minY-0.25); else text(d.referencePrefix,0,-2);
    } else if(d.symbol) {
      const units=d.symbol.units.filter(u=>(u.unit===1||u.unit===0)&&(u.bodyStyle===1||u.bodyStyle===0));
      graphics(units.flatMap(u=>u.graphics),true);
      for(const p of units.flatMap(u=>u.pins)) {
        const a=p.rotation*Math.PI/180;
        points.push({x:p.x,y:-p.y},{x:p.x+Math.cos(a)*p.length,y:-p.y-Math.sin(a)*p.length});
        text(`${p.number} ${p.name}`,p.x,-p.y);
      }
    } else {
      points.push({x:-10,y:-8},{x:10,y:8});
      terminalNumbers(d).forEach((n,i)=>text(n,-12,-6+i*2));
    }
  }
  const finite=points.filter(p=>Number.isFinite(p.x)&&Number.isFinite(p.y));
  if(!finite.length) return {left:-10,top:-10,right:10,bottom:10};
  return finite.reduce((r,p)=>({left:Math.min(r.left,p.x),top:Math.min(r.top,p.y),right:Math.max(r.right,p.x),bottom:Math.max(r.bottom,p.y)}),{left:Infinity,top:Infinity,right:-Infinity,bottom:-Infinity});
}

export function fitLibraryPreview(bounds:PreviewBounds,width:number,height:number):PreviewView {
  const scale=Math.max(1e-9,Math.min(Math.max(1,width-48)/Math.max(1,bounds.right-bounds.left),Math.max(1,height-48)/Math.max(1,bounds.bottom-bounds.top)));
  return {scale,x:width/2-(bounds.left/2+bounds.right/2)*scale,y:height/2-(bounds.top/2+bounds.bottom/2)*scale};
}

export function previewPoint(view:PreviewView,p:KPoint):KPoint {return {x:(p.x-view.x)/view.scale,y:(p.y-view.y)/view.scale};}

/** Pin and pad numbers in the library and import previews: an accent fill
 * with a thin black casing stays readable over filled (light) symbol bodies
 * and the dark pane alike — the same two-color technique the canvas
 * overlays use, so numbers never share a color with the drawing. */
const NUMBER_FILL = "#ffcd11";
const NUMBER_CASING = "#000000";

/** Symbol pin labels and lead lines. Pin space is Y-flipped (the body is
 * drawn under ctx.scale(1, -1)); labels invert Y themselves so they render
 * upright. Lead lines keep the caller's stroke color. */
export function drawSymbolPins(ctx: CanvasRenderingContext2D, pins: KPin[]): void {
  ctx.font = "1px sans-serif";
  for (const pin of pins) {
    ctx.beginPath();
    ctx.moveTo(pin.x, -pin.y);
    ctx.lineTo(
      pin.x + Math.cos((pin.rotation * Math.PI) / 180) * pin.length,
      -pin.y - Math.sin((pin.rotation * Math.PI) / 180) * pin.length,
    );
    ctx.stroke();
    ctx.save();
    ctx.lineWidth = 0.15;
    ctx.lineJoin = "round";
    ctx.strokeStyle = NUMBER_CASING;
    ctx.strokeText(`${pin.number} ${pin.name}`, pin.x, -pin.y);
    ctx.fillStyle = NUMBER_FILL;
    ctx.fillText(`${pin.number} ${pin.name}`, pin.x, -pin.y);
    ctx.restore();
  }
}

/** Pad numbers centered on each pad, so terminal numbers can be matched to
 * physical pads when assigning. Same accent-with-casing treatment. */
export function drawPadNumbers(ctx: CanvasRenderingContext2D, c: ElectricalComponent, px: number): void {
  ctx.save();
  ctx.font = "1px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const p of c.definition.footprint.pads) {
    const at = padPoint(c, p, px);
    ctx.lineWidth = 0.15;
    ctx.lineJoin = "round";
    ctx.strokeStyle = NUMBER_CASING;
    ctx.strokeText(p.number, at.x, at.y);
    ctx.fillStyle = NUMBER_FILL;
    ctx.fillText(p.number, at.x, at.y);
  }
  ctx.restore();
}
