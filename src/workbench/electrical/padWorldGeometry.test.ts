import { expect, it, vi } from "vitest";
import { fixtureComponent } from "./testFixtures";
import { padWorldGeometry } from "./padWorldGeometry";
import { padLocalGeometry } from "./padLocalGeometry";
import { padConductors } from "../visual/copper";
import { netEditDraft } from "../visual/netEdits";
import { padPoint } from "./domain";
import * as geometry from "./padGeometry";
import type { VisualPcb } from "../visual/model";

it("shares only pad geometry across net edits, with current terminal bindings and NC/layer rules", () => {
  const c = fixtureComponent(),
    p: VisualPcb = {
      id: "p",
      name: "P",
      images: [],
      layers: ["front", "back"],
      components: [c],
      pxPerMm: 2,
    };
  const before = padConductors(p),
    draft = netEditDraft(p);
  draft.components![0].terminals[0].netId = "new";
  const after = padConductors(draft);
  expect(after[0].points).toBe(before[0].points);
  expect(after[0].netId).toBe("new");
  expect(before[0].netId).toBe("signal");
  after[0].netId = "changed";
  expect(draft.components![0].terminals[0].netId).toBe("changed");
  expect(c.terminals[0].netId).toBe("signal");
  draft.components![0].terminals[0].nc = true;
  expect(padConductors(draft)).toHaveLength(1);
  expect(padConductors(draft, true)).toHaveLength(2);
  draft.components![0].definition.footprint.pads[0].plated = true;
  draft.components![0].definition.footprint.pads[0].drill = {
    width: 0.5,
    height: 0.5,
    x: 0,
    y: 0,
  };
  expect(
    padConductors(draft, true).filter((pad) => pad.padTerminal.endsWith(":1")),
  ).toHaveLength(2);
});

it("invalidates on every pose, scale and pad-definition edit while matching uncached geometry", () => {
  const c = fixtureComponent(),
    pad = c.definition.footprint.pads[0];
  let px = 2;
  const edits = [
    () => {
      c.x += 3;
    },
    () => {
      c.y -= 7;
    },
    () => {
      c.rotation = 37;
    },
    () => {
      c.flip = true;
    },
    () => {
      c.scale = 1.5;
    },
    () => {
      px = 4;
    },
    () => {
      pad.width = 3;
    },
    () => {
      pad.rotation = 22;
    },
    () => {
      pad.shape = "roundrect";
    },
    () => {
      pad.roundrectRatio = 0.2;
    },
  ];
  let prior = padWorldGeometry(pad, c, px);
  for (const edit of edits) {
    edit();
    const next = padWorldGeometry(pad, c, px);
    expect(next).not.toBe(prior);
    const points = geometry.padContours(pad)[0].map((p) => padPoint(c, p, px));
    expect(next.contours[0]).toEqual([...points, points[0]]);
    expect(next.center).toEqual(padPoint(c, pad, px));
    prior = next;
  }
});

it("builds outlines once for stable geometry and bounds retained poses", () => {
  const c = fixtureComponent(),
    pad = c.definition.footprint.pads[0];
  const contours = vi.spyOn(geometry, "padContours");
  try {
    const first = padWorldGeometry(pad, c, 1);
    for (let i = 0; i < 20; i++) {
      padWorldGeometry(pad, c, 1);
      padLocalGeometry(pad);
    }
    expect(contours).toHaveBeenCalledTimes(1);
    for (let i = 1; i <= 9; i++) {
      c.x = i;
      padWorldGeometry(pad, c, 1);
    }
    c.x = 0;
    expect(padWorldGeometry(pad, c, 1)).not.toBe(first);
  } finally {
    contours.mockRestore();
  }
});

it("invalidates nested drill and custom primitive edits without changing cached source snapshots", () => {
  const c=fixtureComponent(),pad=c.definition.footprint.pads[0];
  pad.shape="custom";
  pad.primitives=[{kind:"polyline",points:[{x:0,y:0},{x:3,y:0},{x:0,y:3}],width:0,fill:true}];
  pad.drill={width:0.4,height:0.6,x:0.1,y:0};
  const first=padWorldGeometry(pad,c,2),snapshot=structuredClone(first);
  pad.primitives[0].points[1].x=7;
  pad.drill.x=0.5;
  const second=padWorldGeometry(pad,c,2);
  expect(second).not.toBe(first);
  expect(second.contours[1]).not.toEqual(first.contours[1]);
  expect(second.hole).toEqual(geometry.padHole(pad).map(p=>padPoint(c,p,2)));
  expect(first).toEqual(snapshot);
});
