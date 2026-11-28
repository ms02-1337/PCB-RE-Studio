import {expect,it} from "vitest";
import {copperIndex,type Conductor} from "./copper";
import {newVisualPcb} from "./model";

it("matches a complete bounds scan with stable ordering for mixed geometry and edge contacts",()=>{
 const conductors:Conductor[]=Array.from({length:320},(_,i)=>i%3 ?
  {id:`v${i}`,x:(i*97)%400-200,y:(i*53)%400-200,diameter:2+i%17,drill:1} :
  {id:`t${i}`,layerId:"front",width:1+i%7,points:[{x:(i*19)%500-250,y:(i*13)%500-250},{x:(i*23)%500-250,y:(i*29)%500-250}]});
 const boxes=conductors.map(element=>{
  const points="points" in element ? element.points : [element],r="points" in element ? element.width/2 : element.diameter/2;
  return {element,left:Math.min(...points.map(p=>p.x))-r,right:Math.max(...points.map(p=>p.x))+r,top:Math.min(...points.map(p=>p.y))-r,bottom:Math.max(...points.map(p=>p.y))+r};
 }).sort((a,b)=>a.left-b.left);
 const index=copperIndex(newVisualPcb(),conductors);
 const queries=[...boxes.map(b=>({left:b.right,right:b.right,top:b.bottom,bottom:b.bottom})),
  ...Array.from({length:100},(_,i)=>({left:i*7-300,right:i*7-280,top:i*3-180,bottom:i*3-155})),
  {left:-10000,right:10000,top:-10000,bottom:10000}];
 for(const q of queries)expect(index.query(q)).toEqual(boxes.filter(b=>b.left<=q.right&&b.right>=q.left&&b.top<=q.bottom&&b.bottom>=q.top).map(b=>b.element));
 expect(copperIndex(newVisualPcb(),[]).query(queries[0])).toEqual([]);
});
