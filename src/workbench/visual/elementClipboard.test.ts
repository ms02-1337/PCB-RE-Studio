// Element clipboard (Visual Editor): Ctrl+C snapshots the selected electrical
// elements as one group; Ctrl+V rides the group's bounding-box centre on the
// cursor; a click instantiates fresh copies against the live board and the
// component editor commits them. Photographs are never copied, pads bring
// their component, copies carry no nets, and anchors follow copied pads.

import { describe, expect, it, vi } from "vitest";
import { createSignal } from "solid-js";
import { fixtureComponent } from "../electrical/testFixtures";
import { padPoint } from "../electrical/domain";
import type { ElectricalComponent } from "../electrical/model";
import type { Point } from "../placement/projectDoc";
import {
  boardWith,
  copyElements,
  createElementClipboard,
  DUPLICATE_OFFSET,
  elementCount,
  groupCentre,
  instantiate,
  seedsOf,
  type ElementSelection,
} from "./elementClipboard";
import type { VisualPcb } from "./model";

const at = (id: string, reference: string, x: number, y: number): ElectricalComponent => ({
  ...fixtureComponent(id, reference),
  x,
  y,
});

/** r1 at (100, 100) with a trace anchored to its pad 2 (110, 100), `other`
 * at (300, 100) with a valid and a stale anchored trace, a via and a
 * mirrored zone. Footprint extents use the pads' circumscribed radius
 * (√2/2 mm ≈ 7.07 px at 10 px/mm): r1 spans [82.93, 117.07]×[92.93, 107.07],
 * other [282.93, 317.07]×[95±7.07]; the whole group spans [82.93, 500]×
 * [92.93, 450], so its centre is (291.46, 271.46). */
function board(): VisualPcb {
  const r1 = at("r1", "R1", 100, 100);
  r1.markingId = "marking";
  r1.definition = { ...r1.definition, ncPins: ["2"] };
  const other = at("other", "R9", 300, 100);
  other.locked = true;
  return {
    id: "pcb",
    name: "PCB",
    layers: ["front", "back"],
    images: [],
    pxPerMm: 10,
    components: [r1, other],
    nets: [{ id: "signal", name: "SIG", color: "#f00" }, { id: "ground", name: "GND", color: "#0f0" }],
    traces: [
      { id: "t1", layerId: "front", width: 4, points: [{ x: 110, y: 100 }, { x: 200, y: 100 }], netId: "signal", startPad: { componentId: "r1", terminal: "2" } },
      // Ends nowhere near other's pad 1 (290, 100): stale.
      { id: "t2", layerId: "back", width: 4, points: [{ x: 300, y: 100 }, { x: 350, y: 100 }], netId: "signal", endPad: { componentId: "other", terminal: "1" } },
      // A valid anchor to a component a copy may leave out.
      { id: "t3", layerId: "front", width: 4, points: [{ x: 290, y: 100 }, { x: 400, y: 100 }], startPad: { componentId: "other", terminal: "1" }, comment: "note" },
    ],
    vias: [{ id: "v1", x: 250, y: 150, diameter: 8, drill: 4, netId: "ground" }],
    zones: [{ id: "z1", layerId: "front", points: [{ x: 400, y: 400 }, { x: 500, y: 400 }, { x: 500, y: 450 }], netId: "ground", flip: true }],
  };
}
const everything: ElementSelection = {
  componentIds: ["r1", "other"],
  copperIds: ["t1", "t2", "t3", "v1", "z1"],
  padIds: [],
};
/** r1 and its trace: the group spans [82.93, 202]×[92.93, 107.07], centre
 * (142.46, 100). */
const resistorAndTrace: ElementSelection = { componentIds: ["r1"], copperIds: ["t1"], padIds: [] };
/** A pad's world extent from its component's origin: half its own size is
 * the circumscribed radius; pads offset ±1 mm add that much on their axis. */
const PAD_R = Math.SQRT1_2 * 10; // 7.07 px at 10 px/mm
const PAD_X = 10 + PAD_R;
const ANCHOR = { x: (100 - PAD_X + 202) / 2, y: 100 }; // (142.46, 100)
const EVERYTHING_ANCHOR = { x: (100 - PAD_X + 500) / 2, y: (100 - PAD_R + 450) / 2 };
const layers = { active: "front", placement: "front" };
const near = (p: Point, q: Point, precision = 6) => {
  expect(p.x).toBeCloseTo(q.x, precision);
  expect(p.y).toBeCloseTo(q.y, precision);
};
/** A quarter turn clockwise about `anchor`, landed at `at`: the ghost's
 * mapping, (dx, dy) → (−dy, dx), in y-down screen space. */
const turn = (p: Point, at: Point, anchor: Point): Point => ({
  x: at.x - (p.y - anchor.y),
  y: at.y + (p.x - anchor.x),
});

describe("copying a selection", () => {
  it("snapshots the selected elements with the group's bounding-box centre as anchor", () => {
    const pcb = board();
    const clipboard = copyElements(pcb, everything)!;
    expect(elementCount(clipboard)).toBe(7);
    near(clipboard.anchor, EVERYTHING_ANCHOR);
    // Snapshots: later edits to the sources do not reach the copy.
    pcb.components![0].x = 999;
    pcb.traces![0].points[1].x = 999;
    expect(clipboard.components[0].x).toBe(100);
    expect(clipboard.traces[0].points[1].x).toBe(200);
    // The library definition stays the shared snapshot.
    expect(clipboard.components[0].definition).toBe(pcb.components![0].definition);
  });
  it("lets a picked pad bring its component and ignores stale ids", () => {
    const pcb = board();
    const one = copyElements(pcb, { componentIds: [], copperIds: ["gone"], padIds: ["other:2"] })!;
    expect(one.components.map((c) => c.id)).toEqual(["other"]);
    expect(one.traces).toEqual([]);
    near(one.anchor, { x: 300, y: 100 });
    expect(copyElements(pcb, { componentIds: [], copperIds: [], padIds: [] })).toBeNull();
  });
  it("measures a group's centre from its own elements", () => {
    const { components, traces, vias, zones } = copyElements(board(), everything)!;
    const centre = groupCentre(components, traces, vias, zones, 10);
    near(centre, EVERYTHING_ANCHOR, 9);
    expect(groupCentre([], [], [{ id: "v", x: 3, y: -4, diameter: 10, drill: 2 }], [], 1)).toEqual({ x: 3, y: -4 });
  });
});

describe("instantiating copies", () => {
  const source = () => copyElements(board(), everything)!;
  it("makes fresh elements: new ids, free references, unlocked, no marking link, no nets", () => {
    const pcb = board();
    const placed = instantiate(source(), pcb, source().anchor, 0, layers);
    const [r1, other] = placed.components;
    expect(placed.components.map((c) => c.id).some((id) => id === "r1" || id === "other")).toBe(false);
    expect([r1.reference, other.reference]).toEqual(["R2", "R3"]);
    expect(other.locked).toBeUndefined();
    expect(r1.markingId).toBeUndefined();
    // Pose survives; terminals regenerate from the definition, NC pins kept.
    expect(r1).toMatchObject({ x: 100, y: 100, rotation: 0, scale: 1, layerId: "front" });
    expect(r1.flip).toBeUndefined();
    expect(r1.terminals).toEqual([{ number: "1" }, { number: "2", nc: true }]);
    expect(other.terminals).toEqual([{ number: "1" }, { number: "2" }]);
    // Copper copies carry no net and keep their shape, layer and notes.
    const [t1, t2, t3] = placed.traces;
    expect([t1, t2, t3].map((t) => t.netId)).toEqual([undefined, undefined, undefined]);
    expect(t1).toMatchObject({ layerId: "front", width: 4, points: [{ x: 110, y: 100 }, { x: 200, y: 100 }] });
    expect(t2.layerId).toBe("back");
    expect(t3.comment).toBe("note");
    expect(placed.vias).toEqual([{ id: expect.any(String), x: 250, y: 150, diameter: 8, drill: 4 }]);
    expect(placed.zones).toEqual([{ id: expect.any(String), layerId: "front", points: [{ x: 400, y: 400 }, { x: 500, y: 400 }, { x: 500, y: 450 }], flip: true }]);
  });
  it("re-anchors a copied trace to the copy's pad and drops every other anchor", () => {
    const pcb = board();
    const placed = instantiate(source(), pcb, source().anchor, 0, layers);
    const [r1, other] = placed.components;
    const [t1, t2, t3] = placed.traces;
    expect(t1.startPad).toEqual({ componentId: r1.id, terminal: "2" });
    expect(t1.points[0]).toEqual(padPoint(r1, r1.definition.footprint.pads[1], 10));
    expect(t2.endPad).toBeUndefined(); // stale on the source
    expect(t2.points).toEqual([{ x: 300, y: 100 }, { x: 350, y: 100 }]);
    // t3's anchor is valid on the source and its component was copied too.
    expect(t3.startPad).toEqual({ componentId: other.id, terminal: "1" });
    expect(t3.points[0]).toEqual({ x: 290, y: 100 });
    // The same trace copied without its component loses the anchor.
    const lone = instantiate(copyElements(pcb, { componentIds: [], copperIds: ["t3"], padIds: [] })!, pcb, { x: 345, y: 100 }, 0, layers);
    expect(lone.traces[0].startPad).toBeUndefined();
    expect(lone.traces[0].points).toEqual([{ x: 290, y: 100 }, { x: 400, y: 100 }]);
  });
  it("moves the whole group so its anchor lands on the cursor", () => {
    const clipboard = source();
    const placed = instantiate(clipboard, board(), { x: 600, y: 500 }, 0, layers);
    const dx = 600 - clipboard.anchor.x, dy = 500 - clipboard.anchor.y;
    expect(placed.components[0]).toMatchObject({ x: 100 + dx, y: 100 + dy });
    expect(placed.traces[0].points).toEqual([{ x: 110 + dx, y: 100 + dy }, { x: 200 + dx, y: 100 + dy }]);
    expect(placed.vias[0]).toMatchObject({ x: 250 + dx, y: 150 + dy });
    expect(placed.zones[0].points[0]).toEqual({ x: 400 + dx, y: 400 + dy });
    const centre = groupCentre(placed.components, placed.traces, placed.vias, placed.zones, 10);
    near(centre, { x: 600, y: 500 }, 9);
  });
  it("turns a quarter clockwise about the anchor, pads and anchors following", () => {
    const clipboard = source();
    const pcb = board();
    const landed: Point = { x: 600, y: 500 };
    const placed = instantiate(clipboard, pcb, landed, 1, layers);
    const [r1, other] = placed.components;
    const rot = (p: Point) => turn(p, landed, clipboard.anchor);
    // Each component keeps its own pose rotated a quarter: its rotation
    // advances and its pads land where its traces were anchored.
    expect(r1).toMatchObject({ ...rot({ x: 100, y: 100 }), rotation: 90 });
    expect(other).toMatchObject({ ...rot({ x: 300, y: 100 }), rotation: 90 });
    const pad2 = padPoint(r1, r1.definition.footprint.pads[1], 10);
    near(pad2, rot({ x: 110, y: 100 }), 9);
    expect(placed.traces[0].points[0]).toEqual(pad2);
    near(placed.traces[0].points[1], rot({ x: 200, y: 100 }), 9);
    expect(placed.traces[0].startPad).toEqual({ componentId: r1.id, terminal: "2" });
    expect(placed.vias[0]).toMatchObject(rot({ x: 250, y: 150 }));
    expect(placed.zones[0].points[0]).toEqual(rot({ x: 400, y: 400 }));
    expect(placed.zones[0].points[1]).toEqual(rot({ x: 500, y: 400 }));
    expect(placed.zones[0].points[2]).toEqual(rot({ x: 500, y: 450 }));
    const centre = groupCentre(placed.components, placed.traces, placed.vias, placed.zones, 10);
    near(centre, landed, 9);
    // Four turns bring everything home.
    const home = instantiate(clipboard, pcb, clipboard.anchor, 4, layers);
    expect(home.components[0]).toMatchObject({ x: 100, y: 100, rotation: 0 });
    expect(home.traces[0].points).toEqual([{ x: 110, y: 100 }, { x: 200, y: 100 }]);
  });
  it("keeps a flipped pose, its anchored trace following the mirrored pad", () => {
    const pcb = board();
    pcb.components![0].flip = true;
    // Pad 2 mirrors to (90, 100): re-anchor the source trace there first.
    pcb.traces![0].points[0] = { x: 90, y: 100 };
    const clipboard = copyElements(pcb, resistorAndTrace)!;
    const placed = instantiate(clipboard, pcb, clipboard.anchor, 0, layers);
    const [r1] = placed.components;
    expect(r1.flip).toBe(true);
    expect(placed.traces[0].startPad).toEqual({ componentId: r1.id, terminal: "2" });
    expect(placed.traces[0].points[0]).toEqual({ x: 90, y: 100 });
  });
  it("keeps layers the board has and falls back for the others", () => {
    const pcb = board();
    pcb.layers = ["inner"];
    const placed = instantiate(source(), pcb, source().anchor, 0, { active: "inner", placement: "inner" });
    expect(placed.components.every((c) => c.layerId === "inner")).toBe(true);
    expect(placed.traces.every((t) => t.layerId === "inner")).toBe(true);
    expect(placed.zones[0].layerId).toBe("inner");
  });
  it("numbers references past the board's, case-insensitively", () => {
    const pcb = board();
    pcb.components!.push(at("r2", "r2", 0, 0));
    const clipboard = copyElements(pcb, { componentIds: ["r1"], copperIds: [], padIds: [] })!;
    const placed = instantiate(clipboard, pcb, clipboard.anchor, 0, layers);
    expect(placed.components[0].reference).toBe("R3");
    // A lone part's centre is its origin: placed at the anchor, it stays put.
    expect(placed.components[0]).toMatchObject({ x: 100, y: 100 });
  });
});

describe("the board the copies go into", () => {
  it("appends the copies to an edit draft and gives every new component a schematic unit", () => {
    const pcb = board();
    pcb.schematic = { units: [{ id: "u1", componentId: "r1", unit: 1, x: 0, y: 0, rotation: 0 }], wires: [], labels: [] };
    const before = structuredClone(pcb);
    const placed = instantiate(copyElements(pcb, everything)!, pcb, { x: 0, y: 0 }, 0, layers);
    const next = boardWith(pcb, placed);
    expect(next.components).toHaveLength(4);
    expect(next.traces).toHaveLength(6);
    expect(next.schematic!.units.map((u) => u.componentId)).toEqual(["r1", "other", ...placed.components.map((c) => c.id)]);
    expect(next.components![0].definition).toBe(pcb.components![0].definition); // shared snapshot
    expect(next.components!.slice(2)).toEqual(placed.components);
    expect(pcb).toEqual(before);
    expect(seedsOf(placed)).toEqual([
      ...placed.components.flatMap((c) => c.terminals.map((t) => `${c.id}:${t.number}`)),
      ...placed.traces.map((t) => t.id),
      ...placed.vias.map((v) => v.id),
      ...placed.zones.map((z) => z.id),
    ]);
  });
});

function harness() {
  const [pcb, setPcb] = createSignal<VisualPcb | undefined>(board());
  const [session, setSession] = createSignal(1);
  const commit = vi.fn();
  const changed = vi.fn();
  const clipboard = createElementClipboard({
    pcb,
    session,
    activeLayer: () => "front",
    placementLayer: () => "front",
    commit,
    changed,
  });
  return { clipboard, commit, changed, setPcb, setSession };
}

describe("the clipboard controller", () => {
  it("copies nothing without a selection and refuses to arm without a copy", () => {
    const { clipboard, changed, commit } = harness();
    expect(clipboard.copy({ componentIds: [], copperIds: [], padIds: [] })).toBe(0);
    expect(clipboard.canPaste()).toBe(false);
    expect(clipboard.arm({ x: 1, y: 1 })).toBe(false);
    expect(clipboard.active()).toBe(false);
    expect(changed).not.toHaveBeenCalled();
    expect(clipboard.place()).toBeNull();
    expect(commit).not.toHaveBeenCalled();
  });
  it("rides the cursor, turns, and places against the live board as one commit", () => {
    const { clipboard, commit, changed } = harness();
    expect(clipboard.copy(resistorAndTrace)).toBe(2);
    expect(clipboard.canPaste()).toBe(true);
    expect(clipboard.arm({ x: 300, y: 300 })).toBe(true);
    expect(clipboard.active()).toBe(true);
    clipboard.move({ x: 310, y: 300 });
    expect(clipboard.rotate()).toBe(true);
    const placed = clipboard.place()!;
    expect(clipboard.active()).toBe(false);
    expect(placed.components[0].reference).toBe("R2");
    // r1 sat (−42.46, 0) from the group's centre: the quarter turn maps that
    // to (0, −42.46) about the cursor.
    expect(placed.components[0].x).toBeCloseTo(310, 9);
    expect(placed.components[0].y).toBeCloseTo(300 - (ANCHOR.x - 100), 9);
    expect(placed.components[0].rotation).toBe(90);
    expect(commit).toHaveBeenCalledTimes(1);
    const [next, seeds] = commit.mock.calls[0] as [VisualPcb, string[]];
    expect(next.components).toHaveLength(3);
    expect(next.components!.slice(2)).toEqual(placed.components);
    expect(seeds).toEqual(seedsOf(placed));
    expect(changed).toHaveBeenCalled();
    // The ghost is gone: a second place does nothing.
    expect(clipboard.place()).toBeNull();
    expect(commit).toHaveBeenCalledTimes(1);
  });
  it("places against the board as it is now, not as it was when armed", () => {
    const { clipboard, commit, setPcb } = harness();
    clipboard.copy({ componentIds: ["r1"], copperIds: [], padIds: [] });
    clipboard.arm({ x: 300, y: 300 });
    const live = board();
    live.components!.push(at("late", "R2", 0, 0));
    setPcb(live); // same board id: the ghost survives a same-board update
    expect(clipboard.active()).toBe(true);
    expect(clipboard.place()!.components[0].reference).toBe("R3");
    const [next] = commit.mock.calls[0] as [VisualPcb, string[]];
    expect(next.components!.map((c) => c.reference)).toEqual(["R1", "R9", "R2", "R3"]);
  });
  it("cancels without committing, and a board or project change ends the ghost", () => {
    const { clipboard, commit, setPcb, setSession } = harness();
    clipboard.copy(everything);
    clipboard.arm({ x: 0, y: 0 });
    clipboard.cancel();
    expect(clipboard.active()).toBe(false);
    expect(commit).not.toHaveBeenCalled();
    expect(clipboard.canPaste()).toBe(true); // the copy itself survives
    clipboard.arm({ x: 0, y: 0 });
    setPcb({ ...board(), id: "another" });
    expect(clipboard.active()).toBe(false);
    expect(clipboard.canPaste()).toBe(true);
    clipboard.arm({ x: 0, y: 0 });
    setSession(2);
    expect(clipboard.active()).toBe(false);
    expect(clipboard.canPaste()).toBe(false); // a copy never crosses projects
    expect(clipboard.arm({ x: 0, y: 0 })).toBe(false);
  });
  it("arms over the source when the cursor was never seen, else at the last cursor", () => {
    const { clipboard } = harness();
    clipboard.copy({ componentIds: ["r1"], copperIds: [], padIds: [] });
    clipboard.arm();
    expect(clipboard.place()!.components[0]).toMatchObject({ x: 100, y: 100 }); // r1's own centre
    clipboard.arm({ x: 400, y: 400 });
    clipboard.cancel();
    clipboard.arm();
    expect(clipboard.place()!.components[0]).toMatchObject({ x: 400, y: 400 });
  });
  it("duplicates at once, offset from where the group was copied", () => {
    const { clipboard, commit } = harness();
    const placed = clipboard.duplicate(resistorAndTrace)!;
    expect(commit).toHaveBeenCalledTimes(1);
    expect(placed.components[0]).toMatchObject({ reference: "R2", x: 100 + DUPLICATE_OFFSET.x, y: 100 + DUPLICATE_OFFSET.y });
    expect(placed.traces[0].points).toEqual([{ x: 110 + 12, y: 100 + 12 }, { x: 200 + 12, y: 100 + 12 }]);
    // The duplicate is the clipboard now, and a custom offset applies.
    expect(clipboard.canPaste()).toBe(true);
    expect(clipboard.duplicate({ componentIds: ["v1"], copperIds: [], padIds: [] })).toBeNull(); // a via is copper
    const via = clipboard.duplicate({ componentIds: [], copperIds: ["v1"], padIds: [] }, { x: -5, y: 0 })!;
    expect(via.vias[0]).toMatchObject({ x: 245, y: 150 });
    expect(via.vias[0].netId).toBeUndefined();
    expect(clipboard.duplicate({ componentIds: [], copperIds: [], padIds: [] })).toBeNull();
  });
});
