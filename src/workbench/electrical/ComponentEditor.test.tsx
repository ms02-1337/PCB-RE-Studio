import { VisualPanel } from "../visual/VisualPanel";
import { VisualCanvas } from "../visual/VisualCanvas";
import { kicad } from "../../bridge/kicad";
import * as domain from "./domain";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@solidjs/testing-library";
import { createPlacementStore } from "../placement/store";
import { SEED_TYPES, type ProjectDoc } from "../placement/projectDoc";
import { createComponentEditor } from "./ComponentEditor";
import type { ComponentDefinition } from "../../bridge/kicad";
let store: ReturnType<typeof createPlacementStore>,
  editor: ReturnType<typeof createComponentEditor>;
const definition: ComponentDefinition = {
  id: "d",
  name: "D",
  partName: "",
  value: "",
  referencePrefix: "U",
  pinMap: { "1": "1", "2": "2" },
  footprint: {
    id: "f",
    name: "F",
    source: "",
    raw: "",
    graphics: [],
    diagnostics: [],
    pads: [
      {
        number: "1",
        x: 0,
        y: 0,
        width: 2,
        height: 2,
        shape: "rect",
        rotation: 0,
        plated: false,
        layers: ["F.Cu"],
      },
      {
        number: "2",
        x: 10,
        y: 0,
        width: 2,
        height: 2,
        shape: "rect",
        rotation: 0,
        plated: false,
        layers: ["F.Cu"],
      },
    ],
  },
};
beforeEach(async () => {
  const doc: ProjectDoc = {
    schemaVersion: 1,
    name: "test",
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
  store.visual.calibratePcb(1);
  render(() => {
    editor = createComponentEditor(
      store,
      () => store.visual.activePcb()!.layers[0],
      () => true,
      () => {},
    );
    return (
      <>
        <editor.Inspector />
        <editor.Manager />
      </>
    );
  });
});
afterEach(() => store.dispose());
it("places without modifying existing definitions or schematic undo snapshots", () => {
  editor.arm(definition);editor.down({x:0,y:0});
  const before=store.visual.activePcb()!, snapshot=structuredClone(before);
  editor.down({x:100,y:100});
  const after=store.visual.activePcb()!;
  expect(before).toEqual(snapshot);
  expect(after.components![0].definition).toBe(before.components![0].definition);
  expect(after.schematic!.units).toHaveLength(before.schematic!.units.length+1);
  store.undo();expect(store.visual.activePcb()).toEqual(before);
  store.redo();expect(store.visual.activePcb()).toEqual(after);
});

it("confirms NC contacts before committing a newly placed part", () => {
  editor.arm(definition);editor.down({x:0,y:0});
  const next=structuredClone(store.visual.activePcb()!);
  next.components![0].terminals[0].nc=true;
  store.visual.replacePcb(next);
  const before=store.visual.activePcb()!, snapshot=structuredClone(before);
  const confirm=vi.spyOn(window,"confirm").mockReturnValue(false);
  try {
    editor.down({x:0,y:0});
    expect(confirm).toHaveBeenCalled();
    expect(store.visual.activePcb()).toEqual(snapshot);
    confirm.mockReturnValue(true);
    editor.down({x:0,y:0});
    expect(store.visual.activePcb()!.components).toHaveLength(2);
    expect(store.visual.activePcb()!.components![0].terminals[0].nc).toBe(false);
    expect(before).toEqual(snapshot);
  } finally {confirm.mockRestore();}
});
it("selects without committing an unchanged click and retains inspector controls through edits", () => {
  editor.arm(definition);
  editor.down({x:0,y:0});editor.key("Escape");
  const before = store.visual.activePcb();
  editor.down({x:0,y:0});editor.up({x:0,y:0});
  expect(store.visual.activePcb()).toBe(before);
  const net = screen.getByLabelText("Net for U1 pad 1");
  const row = net.closest("tr");
  fireEvent.input(net,{target:{value:"POWER"}});
  fireEvent.keyDown(net,{key:"Enter"});
  expect(screen.getByLabelText("Net for U1 pad 1")).toBe(net);
  expect(net.closest("tr")).toBe(row);
  expect((net as HTMLInputElement).value).toBe("POWER");
  const assigned = store.visual.activePcb();
  editor.down({x:0,y:0});editor.up({x:3,y:2});
  expect(screen.getByLabelText("Net for U1 pad 1")).toBe(net);
  expect(store.visual.activePcb()!.components![0].x).toBe(3);
  store.undo();expect(store.visual.activePcb()).toEqual(assigned);
  store.undo();expect(store.visual.activePcb()).toEqual(before);
  editor.setSelected("");expect(screen.queryByLabelText("Component reference")).toBeNull();
});
it("places independent terminals and updates only physically connected group", () => {
  editor.arm(definition);
  editor.down({ x: 0, y: 0 });
  editor.key("Escape");
  editor.down({ x: 0, y: 0 });
  fireEvent.input(screen.getByLabelText("Net for U1 pad 1"), {
    target: { value: "POWER" },
  });
  fireEvent.keyDown(screen.getByLabelText("Net for U1 pad 1"), {
    key: "Enter",
  });
  const c = store.visual.activePcb()!.components![0];
  expect(c.terminals[0].netId).toBeTruthy();
  expect(
    store.visual.activePcb()!.nets!.find((n) => n.name === "POWER"),
  ).toBeDefined();
  expect(c.terminals[1].netId).toBeUndefined();
  expect(store.visual.activePcb()!.schematic!.units).toHaveLength(1);
});
it("does not commit a stale component drag after undo removes it", () => {
  editor.arm(definition);
  editor.down({ x: 0, y: 0 });
  editor.key("Escape");
  editor.down({ x: 0, y: 0 });
  store.undo();
  expect(() => editor.up({ x: 20, y: 0 })).not.toThrow();
  expect(store.visual.activePcb()!.components ?? []).toHaveLength(0);
});
it("cancels all placement geometry and net changes when conflicting contact is declined", () => {
  const p = structuredClone(store.visual.activePcb()!);
  p.nets = [
    { id: "a", name: "A", color: "#ff0000" },
    { id: "b", name: "B", color: "#00ff00" },
  ];
  p.traces = [
    {
      id: "a",
      layerId: p.layers[0],
      width: 1,
      netId: "a",
      points: [
        { x: -2, y: 0 },
        { x: 2, y: 0 },
      ],
    },
    {
      id: "b",
      layerId: p.layers[0],
      width: 1,
      netId: "b",
      points: [
        { x: 0, y: -2 },
        { x: 0, y: 2 },
      ],
    },
  ];
  store.visual.replacePcb(p);
  const before = JSON.stringify(store.doc());
  editor.arm(definition);
  editor.down({ x: 0, y: 0 });
  expect(
    screen.getByRole("dialog", { name: "Join component nets" }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(JSON.stringify(store.doc())).toBe(before);
});
it("moves explicitly anchored endpoints without moving coincident opposite-layer traces", () => {
  editor.arm(definition);
  editor.down({ x: 0, y: 0 });
  editor.key("Escape");
  const p = structuredClone(store.visual.activePcb()!),
    c = p.components![0];
  p.traces = [
    {
      id: "attached",
      layerId: p.layers[0],
      points: [
        { x: 0, y: 0 },
        { x: -20, y: 0 },
      ],
      width: 0.3,
      startPad: { componentId: c.id, terminal: "1" },
    },
    {
      id: "opposite",
      layerId: p.layers[1],
      points: [
        { x: 0, y: 0 },
        { x: -20, y: 0 },
      ],
      width: 0.3,
    },
  ];
  store.visual.replacePcb(p);
  editor.down({ x: 0, y: 0 });
  editor.move({ x: 5, y: 0 });
  editor.up({ x: 5, y: 0 });
  const next = store.visual.activePcb()!;
  expect(next.traces![0].points[0]).toEqual({ x: 5, y: 0 });
  expect(next.traces![1].points[0]).toEqual({ x: 0, y: 0 });
  store.undo();
  expect(store.visual.activePcb()!.components![0].x).toBe(0);
});
it("rejects a blank reference without changing the document", () => {
  editor.arm(definition);
  editor.down({ x: 0, y: 0 });
  editor.key("Escape");
  editor.down({ x: 0, y: 0 });
  const before = JSON.stringify(store.doc());
  fireEvent.change(screen.getByLabelText("Component reference"), {
    target: { value: "   " },
  });
  expect(JSON.stringify(store.doc())).toBe(before);
  expect(screen.getByRole("alert").textContent).toMatch(/References/);
});
it("reconciles schematic connected pins when assigning a terminal to another net", () => {
  editor.arm(definition);
  editor.down({ x: 0, y: 0 });
  editor.key("Escape");
  const p = structuredClone(store.visual.activePcb()!),
    c = p.components![0],
    other = structuredClone(c);
  other.id = "second";
  other.reference = "U2";
  other.x = 100;
  p.components!.push(other);
  p.nets = [
    { id: "a", name: "A", color: "#ff0000" },
    { id: "b", name: "B", color: "#00ff00" },
  ];
  c.terminals[0].netId = "a";
  other.terminals[0].netId = "a";
  p.schematic!.wires = [
    {
      id: "wire",
      netId: "a",
      points: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
      start: { componentId: c.id, terminal: "1" },
      end: { componentId: other.id, terminal: "1" },
    },
  ];
  store.visual.replacePcb(p);
  editor.down({ x: 0, y: 0 });
  fireEvent.input(screen.getByLabelText("Net for U1 pad 1"), {
    target: { value: "b" },
  });
  fireEvent.keyDown(screen.getByLabelText("Net for U1 pad 1"), {
    key: "Enter",
  });
  expect(
    screen.getByRole("dialog", { name: "Join component nets" }),
  ).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Surviving net"), {
    target: { value: "b" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Merge and apply" }));
  expect(
    store.visual.activePcb()!.components!.map((c) => c.terminals[0].netId),
  ).toEqual(["b", "b"]);
  expect(store.visual.activePcb()!.schematic!.wires[0].netId).toBe("b");
});
it("assigns pad nets with a filterable input and dropdown like vias", () => {
  editor.arm(definition);
  editor.down({ x: 0, y: 0 });
  editor.key("Escape");
  editor.down({ x: 0, y: 0 });
  const p = structuredClone(store.visual.activePcb()!);
  p.nets = [
    { id: "a", name: "GND", color: "#ff0000" },
    { id: "b", name: "VCC", color: "#00ff00" },
  ];
  store.visual.replacePcb(p);
  editor.down({ x: 0, y: 0 });

  const input = screen.getByRole("combobox", {
    name: "Net for U1 pad 1",
  }) as HTMLInputElement;
  fireEvent.click(input);
  const list = screen.getByRole("listbox", { name: "Nets list" });
  expect(list.textContent).toContain("Unassigned");
  expect(list.textContent).toContain("GND");
  expect(list.textContent).toContain("VCC");

  // Typing filters the nets listed below the input
  fireEvent.input(input, { target: { value: "VC" } });
  expect(list.textContent).toContain("VCC");
  expect(list.textContent).not.toContain("GND");

  // Clicking a filtered net assigns it to the pad
  fireEvent.click(screen.getByRole("button", { name: "VCC" }));
  expect(store.visual.activePcb()!.components![0].terminals[0].netId).toBe("b");
  expect(screen.queryByRole("listbox")).toBeNull();

  // Enter with an unknown name creates and assigns a new net
  const create = screen.getByRole("combobox", { name: "Net for U1 pad 1" });
  fireEvent.input(create, { target: { value: "CAN_H" } });
  fireEvent.keyDown(create, { key: "Enter" });
  fireEvent.click(within(screen.getByRole("dialog",{name:"Join component nets"})).getByRole("button",{name:"Merge and apply"}));
  const next = store.visual.activePcb()!;
  const created = next.nets!.find((n) => n.name === "CAN_H");
  expect(created).toBeDefined();
  expect(next.components![0].terminals[0].netId).toBe(created!.id);
});
it("never lets a typed filter override the dropdown pick on blur", () => {
  editor.arm(definition);
  editor.down({ x: 0, y: 0 });
  editor.key("Escape");
  editor.down({ x: 0, y: 0 });
  const p = structuredClone(store.visual.activePcb()!);
  p.nets = [
    { id: "v", name: "VOUT", color: "#ff0000" },
    { id: "v1", name: "VOUT1", color: "#0000ff" },
  ];
  store.visual.replacePcb(p);
  editor.down({ x: 0, y: 0 });

  const input = screen.getByRole("combobox", { name: "Net for U1 pad 1" });
  fireEvent.click(input);
  // Filter matching both nets, then pick VOUT1 from the list below.
  fireEvent.input(input, { target: { value: "VOUT" } });
  const list = screen.getByRole("listbox", { name: "Nets list" });
  expect(list.textContent).toContain("VOUT");
  expect(list.textContent).toContain("VOUT1");
  // Browsers fire a change event carrying the typed filter when the input
  // loses focus (blur races the click on webview/touch/scroll paths). It
  // must be inert: blur never commits, so it cannot assign VOUT and cannot
  // steal the pick from VOUT1.
  fireEvent.blur(input);
  fireEvent.change(input, { target: { value: "VOUT" } });
  fireEvent.blur(input);
  expect(
    store.visual.activePcb()!.components![0].terminals[0].netId,
  ).toBeUndefined();
  fireEvent.click(screen.getByRole("button", { name: "VOUT1" }));
  expect(store.visual.activePcb()!.components![0].terminals[0].netId).toBe("v1");
});
it("confirms before clearing NC on a pad net assignment and keeps NC when declined", () => {
  editor.arm(definition);
  editor.down({ x: 0, y: 0 });
  editor.key("Escape");
  editor.down({ x: 0, y: 0 });
  const p = structuredClone(store.visual.activePcb()!);
  p.nets = [{ id: "a", name: "GND", color: "#ff0000" }];
  p.components![0].terminals[0].nc = true;
  store.visual.replacePcb(p);
  editor.down({ x: 0, y: 0 });

  const input = screen.getByRole("combobox", { name: "Net for U1 pad 1" });
  const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
  fireEvent.input(input, { target: { value: "a" } });
  fireEvent.keyDown(input, { key: "Enter" });
  const kept = store.visual.activePcb()!.components![0].terminals[0];
  expect(kept.nc).toBe(true);
  expect(kept.netId).toBeUndefined();

  confirmSpy.mockReturnValue(true);
  fireEvent.input(input, { target: { value: "a" } });
  fireEvent.keyDown(input, { key: "Enter" });
  const cleared = store.visual.activePcb()!.components![0].terminals[0];
  expect(cleared.nc).toBe(false);
  expect(cleared.netId).toBe("a");
  expect(confirmSpy).toHaveBeenCalledWith("Clear NC on 1 terminal(s) and assign their connected nets?");
  confirmSpy.mockRestore();
});
it("rotates an armed footprint with R and selects its empty body", () => {
  editor.arm(definition);
  editor.key("r");
  editor.down({ x: 0, y: 0 });
  expect(store.visual.activePcb()!.components![0].rotation).toBe(90);
  editor.key("Escape");
  expect(editor.down({ x: 0, y: 5 })).toBe(true);
  expect(editor.current()?.reference).toBe("U1");
});
it("rotates a selected placed component with R and skips locked ones", () => {
  editor.arm(definition);
  editor.down({ x: 0, y: 0 }); // place
  editor.key("Escape"); // disarm and clear the selection
  editor.down({ x: 0, y: 0 }); // click the placed part: selects it
  expect(editor.current()?.reference).toBe("U1");
  // R turns the placed component 90° clockwise per press.
  expect(editor.key("r")).toBe(true);
  expect(store.visual.activePcb()!.components![0].rotation).toBe(90);
  editor.key("r");
  expect(store.visual.activePcb()!.components![0].rotation).toBe(180);
  // A locked part is read-only: R is not consumed and rotates nothing.
  const p = structuredClone(store.visual.activePcb()!);
  p.components![0].locked = true;
  store.visual.replacePcb(p);
  expect(editor.key("r")).toBe(false);
  expect(store.visual.activePcb()!.components![0].rotation).toBe(180);
});
it("rotating with R moves anchored trace endpoints with the component", () => {
  editor.arm(definition);
  editor.down({ x: 0, y: 0 }); // place at origin: pad 1 at (0,0), pad 2 at (10,0)
  editor.key("Escape");
  const p = structuredClone(store.visual.activePcb()!),
    c = p.components![0];
  p.traces = [
    {
      id: "attached",
      layerId: p.layers[0],
      points: [
        { x: 10, y: 0 },
        { x: 20, y: 0 },
      ],
      width: 0.3,
      startPad: { componentId: c.id, terminal: "2" },
    },
  ];
  store.visual.replacePcb(p);
  editor.down({ x: 0, y: 0 }); // click the placed part: selects it
  expect(editor.key("r")).toBe(true);
  const next = store.visual.activePcb()!;
  expect(next.components![0].rotation).toBe(90);
  // Pad 2 (local (10,0)) rotated 90° lands at (0,10); the anchored endpoint
  // follows the pad in the same mutation instead of detaching at the old
  // position and leaving a phantom open end. (padPoint keeps trig residue
  // ~1e-16 at quarter turns, same as the numeric rotation path.)
  expect(next.traces![0].points[0].x).toBeCloseTo(0, 9);
  expect(next.traces![0].points[0].y).toBeCloseTo(10, 9);
});
it("renders a transient component drag without writing the document", () => {
  editor.arm(definition);
  editor.down({ x: 0, y: 0 });
  editor.key("Escape");
  editor.down({ x: 5, y: 0 });
  const before = JSON.stringify(store.doc());
  editor.move({ x: 15, y: 0 });
  const draw = vi.spyOn(domain, "drawFootprint").mockImplementation(() => {});
  try {
    editor.draw({} as CanvasRenderingContext2D);
    expect(draw.mock.calls[0][1].x).toBe(10);
    expect(JSON.stringify(store.doc())).toBe(before);
  } finally {
    draw.mockRestore();
  }
});

it("notifies about overlapping and near components until they separate", () => {
  editor.arm(definition);
  editor.down({ x: 0, y: 0 });
  editor.down({ x: 0, y: 0 });
  editor.key("Escape");
  editor.down({ x: 0, y: 0 });
  const issueBtn = screen.getByRole("button", { name: /component issues/i });
  expect(issueBtn).toBeTruthy();
  fireEvent.click(issueBtn);
  expect(screen.queryByLabelText("Close issues dialog")).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("U1 overlaps U2");
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("status")).toBeNull();

  const near = structuredClone(store.visual.activePcb()!);
  near.components![1].x = 12.9;
  store.visual.replacePcb(near);
  fireEvent.click(screen.getByRole("button", { name: /component issues/i }));
  expect(screen.getByRole("status").textContent).toBe("U1 near U2 (0.07 mm)");
  fireEvent.click(screen.getByRole("button", { name: "Close" }));

  const apart = structuredClone(store.visual.activePcb()!);
  apart.components![1].x = 100;
  store.visual.replacePcb(apart);
  expect(screen.queryByRole("button", { name: /component issues/i })).toBeNull();
  expect(screen.queryByRole("status")).toBeNull();
});

it("outlines colliding components and flags them while placing", () => {
  const state: Record<string, unknown> = { globalAlpha: 1, strokeRect: vi.fn() };
  const ctx = new Proxy(state, { get: (t, k) => t[k as string] ?? (() => {}) }) as unknown as CanvasRenderingContext2D;
  const draw = vi.spyOn(domain, "drawFootprint").mockImplementation(() => {});
  try {
    editor.arm(definition);
    editor.down({ x: 0, y: 0 });
    editor.key("Escape");
    editor.draw(ctx, 2);
    expect(state.strokeRect).not.toHaveBeenCalled();
    editor.arm(definition);
    editor.down({ x: 0, y: 0 });
    editor.key("Escape");
    state.strokeRect = vi.fn();
    editor.draw(ctx, 2);
    expect(state.strokeRect).toHaveBeenCalledTimes(2);
    expect(state.lineWidth).toBe(0.75);
    editor.arm(definition);
    editor.move({ x: 0, y: 0 });
    state.strokeRect = vi.fn();
    editor.draw(ctx, 2);
    expect(state.strokeRect).toHaveBeenCalledTimes(3);
  } finally {
    draw.mockRestore();
  }
});

it("blocks uncalibrated arming with a visible error even without a selection", () => {
  const pcb = structuredClone(store.visual.activePcb()!);
  delete pcb.pxPerMm;
  store.visual.replacePcb(pcb);
  editor.arm(definition);
  expect(editor.placementActive()).toBe(false);
  expect(screen.getByRole("alert").textContent).toContain("Calibrate");
  expect(store.visual.activePcb()!.components ?? []).toHaveLength(0);
});
it("keeps armed preview transient and supports repeated placement until Escape", () => {
  const before = JSON.stringify(store.doc());
  editor.arm(definition);
  expect(editor.placementActive()).toBe(true);
  expect(editor.placementGeneration()).toBe(1);
  editor.move({ x: 45, y: 32 });
  editor.key("r");
  const draw = vi.spyOn(domain, "drawFootprint").mockImplementation(() => {});
  const ctx = { save: vi.fn(), restore: vi.fn(), globalAlpha: 1 };
  try {
    editor.draw(ctx as unknown as CanvasRenderingContext2D);
    expect(draw.mock.calls[0][1]).toMatchObject({ x: 45, y: 32, rotation: 90 });
    expect(ctx.globalAlpha).toBe(0.5);
    expect(JSON.stringify(store.doc())).toBe(before);
    editor.down({ x: 45, y: 32 });
    editor.down({ x: 145, y: 32 });
    expect(store.visual.activePcb()!.components).toHaveLength(2);
    expect(editor.placementActive()).toBe(true);
    editor.key("Escape");
    expect(editor.placementActive()).toBe(false);
  } finally { draw.mockRestore(); }
});

it("passes net colors for connected terminals to drawFootprint", () => {
  const pcb = structuredClone(store.visual.activePcb()!);
  pcb.nets = [{ id: "net1", name: "GND", color: "#00e5ff" }];
  store.visual.replacePcb(pcb);
  editor.arm(definition);
  editor.down({ x: 0, y: 0 });
  editor.key("Escape");
  const comp = store.visual.activePcb()!.components![0];
  comp.terminals[0].netId = "net1";
  store.visual.replacePcb(structuredClone(store.visual.activePcb()!));
  const draw = vi.spyOn(domain, "drawFootprint").mockImplementation(() => {});
  try {
    editor.draw({} as CanvasRenderingContext2D);
    expect(draw).toHaveBeenCalled();
    const padColorsFn = draw.mock.calls[0][6] as ((padNumber: string) => string | undefined);
    expect(typeof padColorsFn).toBe("function");
    expect(padColorsFn("1")).toBe("#00e5ff");
    expect(padColorsFn("2")).toBeUndefined();
  } finally {
    draw.mockRestore();
  }
});

it("hands an actual library selection to armed canvas placement", async () => {
  const mocks = [
    vi.spyOn(kicad, "definitions").mockResolvedValue([definition]),
    vi.spyOn(kicad, "sources").mockResolvedValue([]),
    vi.spyOn(kicad, "search").mockResolvedValue({ entries: [], total: 0 }),
    vi.spyOn(kicad, "saveDefinition").mockResolvedValue(undefined),
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null),
  ];
  try {
    render(() => <VisualCanvas store={store} components={editor} selected={null} select={() => {}} active opacityDraft={null} tool={null} flipX flipY onToolEnd={() => {}} onPrompt={() => {}} />);
    editor.open();
    fireEvent.click(screen.getByRole("button", { name: "Use saved component" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Load" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    fireEvent.click(screen.getByRole("button", { name: /^Place$/ }));
    await waitFor(() => expect(editor.placementActive()).toBe(true));
    expect(screen.queryByRole("dialog", { name: "Component library" })).toBeNull();
    const canvas = screen.getByLabelText("Visual editor photographs");
    await waitFor(() => expect(document.activeElement).toBe(canvas));
    expect(screen.getByText("Click to place | R rotate | Esc cancel")).toBeTruthy();
    expect(screen.queryByText("Add photographs to compare PCB layers.")).toBeNull();
    Object.assign(canvas, { setPointerCapture: vi.fn(), hasPointerCapture: () => false });
    const pointer = (type: string) => {
      const event = new MouseEvent(type, { bubbles: true, button: 0, clientX: 23, clientY: 45 });
      Object.defineProperty(event, "pointerId", { value: 1 });
      canvas.dispatchEvent(event);
    };
    pointer("pointermove");
    pointer("pointerdown");
    expect(store.visual.activePcb()!.components).toHaveLength(1);
    expect(store.visual.activePcb()!.components![0].layerId).toBe(store.visual.activePcb()!.layers[0]);
  } finally { mocks.forEach(mock => mock.mockRestore()); }
});

it("places through the integrated VisualPanel toolbar and library lifecycle", async () => {
  const state: Record<string, unknown> = { globalAlpha: 1 };
  const ctx = new Proxy(state, { get: (target, key) => target[key as string] ?? (() => {}) }) as unknown as CanvasRenderingContext2D;
  const drawnAlphas: number[] = [];
  const mocks = [
    vi.spyOn(kicad, "definitions").mockResolvedValue([definition]),
    vi.spyOn(kicad, "sources").mockResolvedValue([]),
    vi.spyOn(kicad, "search").mockResolvedValue({ entries: [], total: 0 }),
    vi.spyOn(kicad, "saveDefinition").mockResolvedValue(undefined),
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx),
    vi.spyOn(domain, "drawFootprint").mockImplementation(context => { drawnAlphas.push(context.globalAlpha); }),
  ];
  try {
    render(() => <VisualPanel store={store} active />);
    fireEvent.click(screen.getByRole("button", { name: "Place component" }));
    fireEvent.click(screen.getByRole("button", { name: "Use saved component" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Load" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    fireEvent.click(screen.getByRole("button", { name: /^Place$/ }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Component library" })).toBeNull());
    expect(screen.getByText("Click to place | R rotate | Esc cancel")).toBeTruthy();
    const canvas = screen.getByLabelText("Visual editor photographs");
    await waitFor(() => expect(document.activeElement).toBe(canvas));
    await waitFor(() => expect(drawnAlphas).toContain(0.5));
    expect(store.visual.activePcb()!.components ?? []).toHaveLength(0);
    Object.assign(canvas, { setPointerCapture: vi.fn(), hasPointerCapture: () => false });
    for (const type of ["pointermove", "pointerdown", "pointerup"]) {
      const event = new MouseEvent(type, { bubbles: true, button: 0, clientX: 23, clientY: 45 });
      Object.defineProperty(event, "pointerId", { value: 1 });
      canvas.dispatchEvent(event);
    }
    expect(store.visual.activePcb()!.components).toHaveLength(1);
  } finally { mocks.forEach(mock => mock.mockRestore()); }
});

it("quits component placement on Escape key or clicking Select button", async () => {
  const mocks = [
    vi.spyOn(kicad, "definitions").mockResolvedValue([definition]),
    vi.spyOn(kicad, "sources").mockResolvedValue([]),
    vi.spyOn(kicad, "search").mockResolvedValue({ entries: [], total: 0 }),
    vi.spyOn(kicad, "saveDefinition").mockResolvedValue(undefined),
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null),
  ];
  try {
    render(() => <VisualPanel store={store} active />);
    fireEvent.click(screen.getByRole("button", { name: "Place component" }));
    fireEvent.click(screen.getByRole("button", { name: "Use saved component" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Load" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    fireEvent.click(screen.getByRole("button", { name: /^Place$/ }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Component library" })).toBeNull());
    expect(screen.getByText("Click to place | R rotate | Esc cancel")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Select" }));
    expect(screen.queryByText("Click to place | R rotate | Esc cancel")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Place component" }));
    fireEvent.click(screen.getByRole("button", { name: "Use saved component" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Load" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    fireEvent.click(screen.getByRole("button", { name: /^Place$/ }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Component library" })).toBeNull());
    expect(screen.getByText("Click to place | R rotate | Esc cancel")).toBeTruthy();

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(screen.queryByText("Click to place | R rotate | Esc cancel")).toBeNull();
  } finally {
    mocks.forEach(mock => mock.mockRestore());
  }
});

it("drags copper over a large component without moving the component", () => {
  const large = structuredClone(definition); large.footprint.pads[0].width=200; large.footprint.pads[0].height=200;
  editor.arm(large); editor.down({x:0,y:0}); editor.key("Escape");
  const pcb = structuredClone(store.visual.activePcb()!);
  pcb.traces = [{id:"t",layerId:pcb.layers[0],width:2,points:[{x:0,y:0},{x:100,y:0}]}];
  store.visual.replacePcb(pcb);
  const mock = vi.spyOn(HTMLCanvasElement.prototype,"getContext").mockReturnValue(null);
  try {
    render(()=><VisualPanel store={store} active />);
    const canvas=screen.getByLabelText("Visual editor photographs");
    Object.assign(canvas,{setPointerCapture:vi.fn(),hasPointerCapture:()=>false});
    for(const [type,x,y] of [["pointerdown",80,30],["pointermove",90,40],["pointerup",90,40]] as const){
      const event=new MouseEvent(type,{bubbles:true,button:0,clientX:x,clientY:y});
      Object.defineProperty(event,"pointerId",{value:1});canvas.dispatchEvent(event);
    }
    expect(store.visual.activePcb()!.components![0]).toMatchObject({x:0,y:0});
    expect(store.visual.activePcb()!.traces![0].points).toEqual([{x:10,y:10},{x:110,y:10}]);
  } finally {mock.mockRestore();}
});

it("moving a component over a via or zone does not assign its net", () => {
  const board = store.visual.activePcb()!;
  board.nets = [{ id: "n1", name: "GND", color: "#00ff00" }];
  board.vias = [{ id: "v1", netId: "n1", x: 30, y: 0, diameter: 2, drill: 1 }];
  board.zones = [
    {
      id: "z1",
      netId: "n1",
      layerId: board.layers[0],
      points: [
        { x: 40, y: -5 },
        { x: 60, y: -5 },
        { x: 60, y: 5 },
        { x: 40, y: 5 },
      ],
    },
  ];
  editor.arm(definition);
  editor.down({ x: 0, y: 0 });
  editor.key("Escape");
  editor.down({ x: 0, y: 0 });
  expect(store.visual.activePcb()!.components![0].terminals.every((t) => t.netId === undefined)).toBe(true);

  // Drag so pad 1 lands on the via and pad 2 inside the zone.
  editor.down({ x: 0, y: 0 });
  editor.move({ x: 30, y: 0 });
  editor.up({ x: 30, y: 0 });
  const moved = store.visual.activePcb()!.components![0];
  expect(moved.x).toBe(30);
  expect(moved.terminals.every((t) => t.netId === undefined)).toBe(true);
  // The copper keeps its own net untouched.
  expect(store.visual.activePcb()!.vias![0].netId).toBe("n1");
});

it("placing a component onto netted copper does not adopt the net", () => {
  const board = store.visual.activePcb()!;
  board.nets = [{ id: "n1", name: "GND", color: "#00ff00" }];
  board.vias = [{ id: "v1", netId: "n1", x: 0, y: 0, diameter: 2, drill: 1 }];
  editor.arm(definition);
  editor.down({ x: 0, y: 0 });
  editor.key("Escape");
  editor.down({ x: 0, y: 0 });
  expect(store.visual.activePcb()!.components![0].terminals.every((t) => t.netId === undefined)).toBe(true);
});

it("explicit net assignment still labels copper touching the pad", () => {
  const board = store.visual.activePcb()!;
  board.vias = [{ id: "v1", x: 0, y: 0, diameter: 2, drill: 1 }];
  editor.arm(definition);
  editor.down({ x: 0, y: 0 });
  editor.key("Escape");
  editor.down({ x: 0, y: 0 });
  fireEvent.input(screen.getByLabelText("Net for U1 pad 1"), {
    target: { value: "POWER" },
  });
  fireEvent.keyDown(screen.getByLabelText("Net for U1 pad 1"), {
    key: "Enter",
  });
  const pcbNow = store.visual.activePcb()!;
  const power = pcbNow.nets!.find((n) => n.name === "POWER")!;
  expect(pcbNow.components![0].terminals[0].netId).toBe(power.id);
  // The physically connected via inherits the assigned net.
  expect(pcbNow.vias![0].netId).toBe(power.id);
});

it("shows the pin function next to the pad number and focuses the row on pad click", () => {
  const withSymbol: ComponentDefinition = {
    ...definition,
    symbol: {
      id: "s",
      name: "SYM",
      source: "",
      raw: "",
      reference: "U",
      units: [
        {
          unit: 1,
          bodyStyle: 1,
          pins: [
            { number: "1", name: "VCC", x: 0, y: 0, rotation: 0, length: 2.54, electricalType: "power", hidden: false },
            { number: "2", name: "GND", x: 5, y: 0, rotation: 0, length: 2.54, electricalType: "power", hidden: false },
          ],
          graphics: [],
        },
      ],
      diagnostics: [],
    },
  };
  editor.arm(withSymbol);
  editor.down({ x: 0, y: 0 });
  editor.key("Escape");
  editor.down({ x: 0, y: 0 });

  // Pad number only — no "1 / 1" — with the pin's function beside it.
  expect(screen.getByText("VCC")).toBeTruthy();
  expect(screen.getByText("GND")).toBeTruthy();
  expect(screen.queryByText(/^1 \/ /)).toBeNull();
  expect(screen.getByText("1").closest("td")!.className).toContain("component-pad-number-cell");

  // Focusing a pad (canvas pad click) highlights and focuses its table row.
  const c = store.visual.activePcb()!.components![0];
  editor.focusPad(c.id, "2");
  const gndRow = screen.getByText("GND").closest("tr")!;
  expect(gndRow.classList.contains("component-pad-focus")).toBe(true);
  expect(document.activeElement).toBe(gndRow);

  // Moving to another pad moves the highlight and the focus.
  editor.focusPad(c.id, "1");
  expect(screen.getByText("VCC").closest("tr")!.classList.contains("component-pad-focus")).toBe(true);
  expect(gndRow.classList.contains("component-pad-focus")).toBe(false);
  expect(document.activeElement).toBe(screen.getByText("VCC").closest("tr"));
});

it("marks unmapped pads in the functionality column", () => {
  editor.arm({ ...definition, pinMap: { "1": "1" } });
  editor.down({ x: 0, y: 0 });
  editor.key("Escape");
  editor.down({ x: 0, y: 0 });

  // Pad 1 is mapped (symbolless definition: em dash); pad 2 is unmapped.
  expect(screen.getByText("—")).toBeTruthy();
  expect(screen.getByText("Unmapped")).toBeTruthy();
});

it("renders standardized component inspector details: capitalized labels, step 0.1, lock button, trash delete, and board mapping combobox", async () => {
  const compId = store.addComponent({
    boardId: "",
    refdes: "R10",
    typeId: SEED_TYPES[0].id,
    shape: { rect: { x: 0, y: 0, w: 10, h: 10 } },
  });
  store.updateComponent(compId, { partNumber: "RES-10K", value: "10k" });

  editor.arm(definition);
  editor.down({ x: 0, y: 0 });
  editor.key("Escape");
  editor.down({ x: 0, y: 0 });

  expect(screen.getByText("Reference")).toBeTruthy();
  expect(screen.getByText("Value")).toBeTruthy();
  expect(screen.getByText("Part Name")).toBeTruthy();
  expect(screen.getByText("Rotation (°)")).toBeTruthy();
  expect(screen.getByText("Scale")).toBeTruthy();

  const rotInput = screen.getByLabelText("Component rotation") as HTMLInputElement;
  expect(rotInput.step).toBe("0.1");
  const scaleInput = screen.getByLabelText("Component scale") as HTMLInputElement;
  expect(scaleInput.step).toBe("0.1");

  expect(screen.getByText("Pad")).toBeTruthy();
  expect(screen.getByText("Func")).toBeTruthy();

  expect(screen.getByRole("button", { name: "Show in schematic" })).toBeTruthy();

  const lockBtn = screen.getByRole("button", { name: "Lock" });
  expect(lockBtn.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(lockBtn);
  expect(store.visual.activePcb()!.components![0].locked).toBe(true);
  expect(screen.getByRole("button", { name: "Locked" }).getAttribute("aria-pressed")).toBe("true");

  expect((screen.getByLabelText("Component layer") as HTMLSelectElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "Change footprint / symbol" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "Decrease component rotation" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "Increase component rotation" }) as HTMLButtonElement).disabled).toBe(true);

  const delBtn = screen.getByRole("button", { name: "Delete component" }) as HTMLButtonElement;
  expect(delBtn.disabled).toBe(true);
  expect(delBtn.title).toBe("Component is locked");

  fireEvent.click(screen.getByRole("button", { name: "Locked" }));
  expect(store.visual.activePcb()!.components![0].locked).toBe(false);

  expect((screen.getByLabelText("Component layer") as HTMLSelectElement).disabled).toBe(false);
  expect((screen.getByRole("button", { name: "Change footprint / symbol" }) as HTMLButtonElement).disabled).toBe(false);

  const changeFpBtn = screen.getByRole("button", { name: "Change footprint / symbol" });
  expect(changeFpBtn).toBeTruthy();
  expect(changeFpBtn.classList.contains("component-action-icon-btn")).toBe(true);
  expect(changeFpBtn.querySelector(".action-icon")).toBeTruthy();

  const bmInput = screen.getByRole("combobox", { name: "Board mapping link" });
  fireEvent.click(bmInput);
  const listbox = screen.getByRole("listbox", { name: "Board mapping components list" });
  expect(listbox).toBeTruthy();
  expect(listbox.style.maxHeight).toBe("160px");
  const option = screen.getByRole("button", { name: /R10 \(RES-10K\)/ });
  fireEvent.click(option);

  const comp = store.visual.activePcb()!.components![0];
  expect(comp.markingId).toBe(compId);
  expect(comp.reference).toBe("R10");
  expect(comp.value).toBe("10k");
  expect(comp.partName).toBe("RES-10K");
});

it("steps rotation and scale with + and - buttons beside the input", async () => {
  editor.arm(definition);
  editor.down({ x: 0, y: 0 });
  editor.key("Escape");
  editor.down({ x: 0, y: 0 });

  const rotInput = screen.getByLabelText("Component rotation") as HTMLInputElement;
  expect(rotInput.value).toBe("0");

  const decRotBtn = screen.getByRole("button", { name: "Decrease component rotation" });
  const incRotBtn = screen.getByRole("button", { name: "Increase component rotation" });
  expect(decRotBtn).toBeTruthy();
  expect(incRotBtn).toBeTruthy();

  // Click increase: 0° -> 1°
  fireEvent.click(incRotBtn);
  expect(store.visual.activePcb()!.components![0].rotation).toBe(1);

  // Click decrease twice: 1° -> 0° -> 359°
  fireEvent.click(screen.getByRole("button", { name: "Decrease component rotation" }));
  expect(store.visual.activePcb()!.components![0].rotation).toBe(0);
  fireEvent.click(screen.getByRole("button", { name: "Decrease component rotation" }));
  expect(store.visual.activePcb()!.components![0].rotation).toBe(359);

  // Scale buttons
  const scaleInput = screen.getByLabelText("Component scale") as HTMLInputElement;
  expect(scaleInput.value).toBe("1");

  const incScaleBtn = screen.getByRole("button", { name: "Increase component scale" });
  expect(screen.getByRole("button", { name: "Decrease component scale" })).toBeTruthy();
  expect(incScaleBtn).toBeTruthy();

  // Click increase: 1 -> 1.1
  fireEvent.click(incScaleBtn);
  expect(store.visual.activePcb()!.components![0].scale).toBe(1.1);

  // Click decrease: 1.1 -> 1.0 -> 0.9
  fireEvent.click(screen.getByRole("button", { name: "Decrease component scale" }));
  expect(store.visual.activePcb()!.components![0].scale).toBe(1);
  fireEvent.click(screen.getByRole("button", { name: "Decrease component scale" }));
  expect(store.visual.activePcb()!.components![0].scale).toBe(0.9);
});

it("notifies errors with a small red badge button on the right and opens issues modal on click", async () => {
  editor.arm(definition);
  editor.down({ x: 0, y: 0 });
  editor.key("Escape");
  editor.down({ x: 0, y: 0 });

  // Initially no issue button
  expect(screen.queryByRole("button", { name: /Component issues/ })).toBeNull();

  // Set an issue by adding a duplicate reference to trigger the error
  const refInput = screen.getByLabelText("Component reference") as HTMLInputElement;
  // Add another component with reference "R2"
  const pcb = structuredClone(store.visual.activePcb()!);
  pcb.components = [
    ...pcb.components!,
    { ...pcb.components![0], id: "c2", reference: "R2" },
  ];
  store.visual.replacePcb(pcb);
  fireEvent.change(refInput, { target: { value: "R2" } });

  // The error notification button is now visible with component-issue-btn class
  const issueBtn = screen.getByRole("button", { name: /Component issues/ });
  expect(issueBtn).toBeTruthy();
  expect(issueBtn.classList.contains("component-issue-btn")).toBe(true);

  // Click to open issues modal
  fireEvent.click(issueBtn);
  const dialog = screen.getByRole("dialog", { name: "Component Issues" });
  expect(dialog).toBeTruthy();
  expect(within(dialog).getByText("Reference already exists.")).toBeTruthy();

  // Close modal
  const closeBtn = screen.getByRole("button", { name: "Close" });
  fireEvent.click(closeBtn);
  expect(screen.queryByRole("dialog", { name: "Component Issues" })).toBeNull();
});

it("renders component layer dropdown with front and back layers only and updates component layer", async () => {
  const pcb = structuredClone(store.visual.activePcb()!);
  const l1 = "layer-front-id";
  const l2 = "layer-inner1-id";
  const l3 = "layer-inner2-id";
  const l4 = "layer-back-id";
  pcb.layers = [l1, l2, l3, l4];
  store.visual.replacePcb(pcb);

  editor.arm(definition);
  editor.down({ x: 0, y: 0 });
  editor.key("Escape");
  editor.down({ x: 0, y: 0 });

  const layerSelect = screen.getByLabelText("Component layer") as HTMLSelectElement;
  expect(layerSelect).toBeTruthy();

  // Must only show 2 options: Front and Back (inner layers excluded)
  const options = Array.from(layerSelect.options);
  expect(options).toHaveLength(2);
  expect(options[0].value).toBe(l1);
  expect(options[0].textContent).toBe("L1 — Front");
  expect(options[1].value).toBe(l4);
  expect(options[1].textContent).toBe("L4 — Back");

  // Initial placement layer is L1 (Front)
  expect(layerSelect.value).toBe(l1);
  expect(store.visual.activePcb()!.components![0].layerId).toBe(l1);

  // Switch to Back layer (L4)
  fireEvent.change(layerSelect, { target: { value: l4 } });
  expect(store.visual.activePcb()!.components![0].layerId).toBe(l4);
  expect(layerSelect.value).toBe(l4);

  // Switch back to Front layer (L1)
  fireEvent.change(layerSelect, { target: { value: l1 } });
  expect(store.visual.activePcb()!.components![0].layerId).toBe(l1);
  expect(layerSelect.value).toBe(l1);
});

describe("component clipboard (Ctrl+C / Ctrl+V)", () => {
  const place = () => {
    editor.arm(definition);
    editor.down({ x: 0, y: 0 });
    editor.key("Escape");
    editor.down({ x: 0, y: 0 });
  };

  it("pastes a copied component with fresh reference, offset, terminals and no links", () => {
    place();
    // Give the source a pad net and a marking link to prove paste strips
    // both instead of duplicating them.
    fireEvent.input(screen.getByRole("combobox", { name: "Net for U1 pad 1" }), {
      target: { value: "POWER" },
    });
    fireEvent.keyDown(
      screen.getByRole("combobox", { name: "Net for U1 pad 1" }),
      { key: "Enter" },
    );
    const markingId = store.addComponent({
      boardId: "scene",
      typeId: "resistor",
      refdes: "R1",
      shape: { rect: { x: 0, y: 0, w: 5, h: 5 } },
    });
    const linked = structuredClone(store.visual.activePcb()!);
    linked.components![0].markingId = markingId;
    store.visual.replacePcb(linked);
    const source = store.visual.activePcb()!.components![0];
    expect(editor.copySelected()).toBe(true);
    expect(editor.pasteClipboard()).toBe(true);
    const pcb = store.visual.activePcb()!;
    expect(pcb.components).toHaveLength(2);
    const clone = pcb.components![1];
    expect(clone.id).not.toBe(source.id);
    expect(clone.reference).toBe("U2");
    expect(clone.x).toBe(source.x + 12);
    expect(clone.y).toBe(source.y + 12);
    expect(clone.rotation).toBe(source.rotation);
    expect(clone.layerId).toBe(source.layerId);
    expect(clone.locked).toBe(false);
    expect(clone.markingId).toBeUndefined();
    // Terminals are regenerated fresh: same numbers, no net, no NC.
    expect(clone.terminals.map((t) => t.number)).toEqual(["1", "2"]);
    expect(clone.terminals.every((t) => !t.netId && !t.nc)).toBe(true);
    expect(editor.selected()).toBe(clone.id);
    // The source keeps its net and marking; one undo removes only the copy.
    expect(source.terminals[0].netId).toBeTruthy();
    expect(source.markingId).toBe(markingId);
    store.undo();
    expect(store.visual.activePcb()!.components).toHaveLength(1);
    expect(editor.selected()).toBe("");
  });

  it("keeps the clipboard usable after the copied component is removed", () => {
    place();
    expect(editor.copySelected()).toBe(true);
    editor.remove();
    expect(store.visual.activePcb()!.components ?? []).toHaveLength(0);
    expect(editor.pasteClipboard()).toBe(true);
    const pcb = store.visual.activePcb()!;
    expect(pcb.components).toHaveLength(1);
    // The reference sequence restarts from the now-empty PCB.
    expect(pcb.components![0].reference).toBe("U1");
  });

  it("refuses element copy without a selection and paste without a clipboard", () => {
    expect(editor.copySelected()).toBe(false);
    expect(editor.pasteClipboard()).toBe(false);
  });
});

describe("single-component deletion", () => {
  it("prunes mid-wire connection anchors so the document stays saveable", () => {
    editor.arm(definition);
    editor.down({ x: 0, y: 0 });
    editor.down({ x: 40, y: 0 });
    editor.key("Escape");
    const pcb = store.visual.activePcb()!;
    const [u1, u2] = pcb.components!;
    const wired = structuredClone(pcb);
    wired.schematic ??= { units: [], wires: [], labels: [] };
    wired.schematic.wires.push({
      id: "w-conn",
      points: [
        { x: 0, y: 0 },
        { x: 30, y: 0 },
      ],
      start: { componentId: u2.id, terminal: "1" },
      connections: [{ componentId: u1.id, terminal: "1" }],
    });
    store.visual.replacePcb(wired);
    editor.setSelected(u1.id);
    editor.remove();
    const after = store.visual.activePcb()!;
    // The wire survives; its mid-wire anchor to the deleted component is
    // filtered out instead of dangling (native save rejects it otherwise).
    const wire = after.schematic!.wires.find((w) => w.id === "w-conn");
    expect(wire).toBeDefined();
    expect(wire!.connections ?? []).toEqual([]);
    expect(after.components!.map((c) => c.id)).toEqual([u2.id]);
  });
});

describe("back-side mirroring (flip)", () => {
  const placeAndSelect = () => {
    editor.arm(definition);
    editor.down({ x: 0, y: 0 });
    editor.key("Escape");
    editor.down({ x: 0, y: 0 });
  };
  const anchorTraceToPad2 = () => {
    const pcb = structuredClone(store.visual.activePcb()!),
      c = pcb.components![0];
    pcb.traces = [
      {
        id: "t",
        layerId: pcb.layers[0],
        width: 0.3,
        points: [
          { x: 10, y: 0 },
          { x: 20, y: 0 },
        ],
        startPad: { componentId: c.id, terminal: "2" },
      },
    ];
    store.visual.replacePcb(pcb);
    editor.down({ x: 0, y: 0 }); // reselect after the document swap
  };
  it("F mirrors the placement ghost and places a flipped instance", () => {
    editor.arm(definition);
    expect(editor.key("f")).toBe(true);
    editor.down({ x: 0, y: 0 });
    expect(store.visual.activePcb()!.components![0].flip).toBe(true);
    editor.key("Escape");
  });
  it("auto-flips on front↔back layer changes and carries anchored traces", () => {
    placeAndSelect();
    anchorTraceToPad2();
    const pcb = store.visual.activePcb()!;
    fireEvent.change(screen.getByLabelText("Component layer"), {
      target: { value: pcb.layers[pcb.layers.length - 1] },
    });
    let after = store.visual.activePcb()!;
    expect(after.components![0].flip).toBe(true);
    // Pad 2 (local x=10) mirrors to world x=-10; the anchored endpoint
    // follows in the same commit instead of detaching.
    expect(after.traces![0].points[0].x).toBeCloseTo(-10, 9);
    fireEvent.change(screen.getByLabelText("Component layer"), {
      target: { value: pcb.layers[0] },
    });
    after = store.visual.activePcb()!;
    expect(after.components![0].flip).toBeUndefined();
    expect(after.traces![0].points[0].x).toBeCloseTo(10, 9);
  });
  it("exposes a Mirror toggle that flips the placed component", () => {
    placeAndSelect();
    anchorTraceToPad2();
    const btn = screen.getByRole("button", { name: "Mirror" });
    expect(btn.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(btn);
    const after = store.visual.activePcb()!;
    expect(after.components![0].flip).toBe(true);
    expect(after.traces![0].points[0].x).toBeCloseTo(-10, 9);
    expect(
      screen.getByRole("button", { name: "Mirrored" }).getAttribute("aria-pressed"),
    ).toBe("true");
  });
  it("preserves the flip flag through copy and paste", () => {
    placeAndSelect();
    fireEvent.click(screen.getByRole("button", { name: "Mirror" }));
    expect(editor.copySelected()).toBe(true);
    expect(editor.pasteClipboard()).toBe(true);
    const comps = store.visual.activePcb()!.components!;
    expect(comps).toHaveLength(2);
    expect(comps[1].flip).toBe(true);
  });
});
