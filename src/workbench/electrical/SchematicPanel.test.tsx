import { fixtureComponent } from "./testFixtures";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { createPlacementStore, type CrossProbe } from "../placement/store";
import { SEED_TYPES, type ProjectDoc } from "../placement/projectDoc";
import { SchematicPanel } from "./SchematicPanel";
import {
  initialUnits,
  orthogonal,
  schematicPoint,
  resolveWireGeometry,
  symbolPins,
  wireGroup,
  wiresJoined,
  segmentMidpoints,
} from "./SchematicPanel";
import { groupBom, bomCsv } from "./BomPanel";
import type { SchematicWire } from "./model";
afterEach(cleanup);
it("opens the project component list from the toolbar and restores focus on Escape",async()=>{
  const component=fixtureComponent();
  const pcb={id:"p",name:"PCB",images:[],layers:["front","back"],components:[component],nets:[{id:"signal",name:"SIG",color:"#aaaaaa"},{id:"ground",name:"GND",color:"#bbbbbb"}],schematic:{units:initialUnits([component]),wires:[],labels:[]}};
  const doc:ProjectDoc={schemaVersion:1,name:"Project",createdAt:"t",updatedAt:"t",types:structuredClone(SEED_TYPES),boards:[],components:[],assets:{},visualEditor:{pcbs:[pcb],activePcbId:"p"}};
  const store=createPlacementStore({openProject:async()=>({doc,assets:{},path:"C:\\project.pcbrew"})});store.configureAutosave({enabled:false});await store.openProject("C:\\project.pcbrew");
  render(()=><SchematicPanel store={store} active />);
  const button=screen.getByRole("button",{name:"Components…"});fireEvent.click(button);
  await waitFor(()=>expect(document.activeElement).toBe(screen.getByLabelText("Search schematic components")));
  fireEvent.keyDown(screen.getByRole("dialog",{name:"Schematic components"}),{key:"Escape"});
  await waitFor(()=>expect(document.activeElement).toBe(button));expect(screen.queryByRole("dialog",{name:"Schematic components"})).toBeNull();store.dispose();
});
it("materializes all units exactly once and retains existing positions", () => {
  const c = fixtureComponent();
  c.definition.symbol!.units.push({
    unit: 2,
    bodyStyle: 1,
    graphics: [],
    pins: [],
  });
  const first = initialUnits([c]);
  expect(first.map((u) => u.unit)).toEqual([1, 2]);
  first[0].x = 999;
  expect(initialUnits([c], first)).toEqual(first);
  expect(initialUnits([], first)).toEqual([]);
});
it("maps symbol terminals by number, keeps unmapped pads and selected alternate body", () => {
  const c = fixtureComponent();
  c.definition.pinMap = { "1": "2" };
  expect(symbolPins(c, 1).map((p) => [p.number, p.terminal])).toEqual([
    ["1", ""],
    ["2", "1"],
    ["2", "2"],
  ]);
  c.definition.symbol!.units.push({
    unit: 1,
    bodyStyle: 2,
    graphics: [],
    pins: [
      {
        ...c.definition.symbol!.units[0].pins[0],
        name: "Alternate",
        number: "2",
      },
    ],
  });
  expect(symbolPins(c, 1, 2)[0].name).toBe("Alternate");
});
it("rotates and mirrors points independently of PCB placement", () => {
  expect(
    schematicPoint(
      { id: "u", componentId: "c", unit: 1, x: 20, y: 30, rotation: 90 },
      { x: 2, y: 3 },
    ),
  ).toEqual({ x: 23, y: 32 });
  expect(
    schematicPoint(
      {
        id: "u",
        componentId: "c",
        unit: 1,
        x: 0,
        y: 0,
        rotation: 0,
        flip: true,
      },
      { x: 2, y: 3 },
    ),
  ).toEqual({ x: -2, y: -3 });
});
it("crossings stay separate while endpoint branches form connected wire groups", () => {
  const a: SchematicWire = {
      id: "a",
      points: [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
      ],
    },
    b: SchematicWire = {
      id: "b",
      points: [
        { x: 5, y: -5 },
        { x: 5, y: 5 },
      ],
    },
    branch: SchematicWire = {
      id: "c",
      points: [
        { x: 5, y: 0 },
        { x: 5, y: 4 },
      ],
    };
  expect(wiresJoined(a, b)).toBe(false);
  expect(wireGroup([a, b], "a")).toEqual([a]);
  expect(wireGroup([a, branch], "a")).toEqual([a, branch]);
  expect(orthogonal({ x: 0, y: 0 }, { x: 5, y: 3 })).toEqual([
    { x: 0, y: 0 },
    { x: 5, y: 0 },
    { x: 5, y: 3 },
  ]);
});
it("groups exact part fields, naturally sorts references and escapes CSV", () => {
  const a = fixtureComponent("a", "R10"),
    b = fixtureComponent("b", "R2"),
    c = fixtureComponent("c", "R1");
  c.value = '1k, "precision"';
  const rows = groupBom(
    [a, b, c].map((component) => ({ pcbId: "pcb", pcbName: "PCB", component })),
  );
  expect(rows).toHaveLength(2);
  expect(rows[0].members.map((m) => m.component.reference)).toEqual([
    "R2",
    "R10",
  ]);
  expect(bomCsv(rows)).toContain('"1k, ""precision"""');
  expect(bomCsv(rows, true)).toContain("PCB:R2, PCB:R10");
});
it("cancels conflicting wires unchanged and commits accepted joins as one undo entry", async () => {
  const a = fixtureComponent("a", "R1"),
    b = fixtureComponent("b", "R2");
  b.x = 100;
  const doc: ProjectDoc = {
    schemaVersion: 1,
    name: "Schematic",
    createdAt: "t",
    updatedAt: "t",
    types: [],
    boards: [],
    components: [],
    assets: {},
    visualEditor: {
      activePcbId: "pcb",
      pcbs: [
        {
          id: "pcb",
          name: "PCB",
          layers: ["front", "back"],
          pxPerMm: 10,
          images: [],
          components: [a, b],
          nets: [
            { id: "signal", name: "SIGNAL", color: "#ffcd11" },
            { id: "ground", name: "GROUND", color: "#e5484d" },
          ],
          schematic: {
            units: [
              {
                id: "ua",
                componentId: "a",
                unit: 1,
                x: 30,
                y: 30,
                rotation: 0,
              },
              {
                id: "ub",
                componentId: "b",
                unit: 1,
                x: 70,
                y: 30,
                rotation: 0,
              },
            ],
            wires: [],
            labels: [],
          },
        },
      ],
    },
  };
  const store = createPlacementStore({
    openProject: async () => ({ doc, assets: {}, path: "schematic.pcbre" }),
    save: vi.fn(),
  });
  await store.openProject("schematic.pcbre");
  store.configureAutosave({ enabled: false, delayMs: 2000 });
  render(() => <SchematicPanel store={store} active />);
  expect(screen.getByRole("heading", { name: "Schematic" })).toBeTruthy();
  expect(document.querySelector(".electrical-separator")).toBeTruthy();
  const svg = screen.getByLabelText("Schematic canvas");
  vi.spyOn(svg, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 240,
    bottom: 160,
    width: 240,
    height: 160,
    toJSON() {},
  });
  fireEvent.click(screen.getByRole("button", { name: "Wire" }));
  const connect = () => {
    fireEvent.pointerDown(svg, { clientX: 25, clientY: 30, button: 0 });
    fireEvent.pointerDown(svg, { clientX: 75, clientY: 30, button: 0 });
  };
  const before = JSON.stringify(store.visual.activePcb());
  connect();
  expect(
    screen.getByRole("dialog", { name: "Join schematic nets" }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(JSON.stringify(store.visual.activePcb())).toBe(before);
  connect();
  fireEvent.click(screen.getByRole("button", { name: "Join nets" }));
  expect(store.visual.activePcb()?.schematic?.wires).toHaveLength(1);
  expect(
    store.visual.activePcb()?.schematic?.wires[0].connections,
  ).toHaveLength(4);
  expect(store.visual.activePcb()?.nets).toHaveLength(1);
  store.undo();
  expect(JSON.stringify(store.visual.activePcb())).toBe(before);
  store.dispose();
});
it("persists moved and rotated terminal anchors with orthogonal wire geometry", () => {
  const c = fixtureComponent();
  const wire: SchematicWire = {
    id: "wire",
    points: [
      { x: 0, y: 0 },
      { x: 30, y: 0 },
    ],
    start: { componentId: c.id, terminal: "1", unit: 1 },
  };
  const p = {
    id: "pcb",
    name: "PCB",
    layers: ["front"],
    images: [],
    components: [c],
    schematic: {
      units: [
        { id: "u", componentId: c.id, unit: 1, x: 40, y: 40, rotation: 90 },
      ],
      wires: [wire],
      labels: [],
    },
  };
  const points = resolveWireGeometry(p, wire);
  expect(points[0]).toEqual({ x: 40, y: 35 });
  expect(
    points
      .slice(1)
      .every((point, i) => point.x === points[i].x || point.y === points[i].y),
  ).toBe(true);
});
it("lists addable joint midpoints per segment and skips zero-length segments", () => {
  expect(
    segmentMidpoints([
      { x: 0, y: 0 },
      { x: 20, y: 0 },
      { x: 20, y: 0 },
      { x: 20, y: 10 },
    ]),
  ).toEqual([
    { x: 10, y: 0, seg: 0 },
    { x: 20, y: 5, seg: 2 },
  ]);
});
it("adds and removes mid-wire joints with one undo entry each", async () => {
  const doc: ProjectDoc = {
    schemaVersion: 1,
    name: "Schematic",
    createdAt: "t",
    updatedAt: "t",
    types: [],
    boards: [],
    components: [],
    assets: {},
    visualEditor: {
      activePcbId: "pcb",
      pcbs: [
        {
          id: "pcb",
          name: "PCB",
          layers: ["front", "back"],
          pxPerMm: 10,
          images: [],
          components: [],
          nets: [],
          schematic: {
            units: [],
            wires: [
              {
                id: "wire",
                points: [
                  { x: 0, y: 0 },
                  { x: 0, y: 20 },
                  { x: 30, y: 20 },
                ],
              },
            ],
            labels: [],
          },
        },
      ],
    },
  };
  const store = createPlacementStore({
    openProject: async () => ({ doc, assets: {}, path: "joints.pcbre" }),
    save: vi.fn(),
  });
  await store.openProject("joints.pcbre");
  store.configureAutosave({ enabled: false, delayMs: 2000 });
  render(() => <SchematicPanel store={store} active />);
  expect(screen.getByRole("heading", { name: "Schematic" })).toBeTruthy();
  expect(document.querySelector(".electrical-separator")).toBeTruthy();
  const svg = screen.getByLabelText("Schematic canvas");
  vi.spyOn(svg, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 240,
    bottom: 160,
    width: 240,
    height: 160,
    toJSON() {},
  });
  const polyline = svg.querySelector("polyline");
  expect(polyline).toBeTruthy();
  fireEvent.pointerDown(polyline as SVGPolylineElement, { button: 0 });
  const points = () => store.visual.activePcb()?.schematic?.wires[0].points;
  const before = JSON.stringify(store.visual.activePcb());
  expect(screen.getByRole("button", { name: "Wire bend 1" })).toBeTruthy();
  // Midpoint + buttons are removed; right-click menu on the wire provides "Add joint".
  expect(screen.queryAllByRole("button", { name: /^Add joint on segment/ })).toHaveLength(0);
  fireEvent.contextMenu(polyline as SVGPolylineElement, {
    clientX: 0,
    clientY: 10,
  });
  const addJointItem = screen.getByRole("menuitem", { name: "Add joint" });
  expect(addJointItem).toBeTruthy();
  expect(screen.getByRole("menuitem", { name: "Delete wire" })).toBeTruthy();
  fireEvent.click(addJointItem);
  expect(points()).toEqual([
    { x: 0, y: 0 },
    { x: 0, y: 10 },
    { x: 0, y: 20 },
    { x: 30, y: 20 },
  ]);
  expect(screen.getByRole("button", { name: "Wire bend 2" })).toBeTruthy();
  store.undo();
  expect(JSON.stringify(store.visual.activePcb())).toBe(before);
  fireEvent.dblClick(screen.getByRole("button", { name: "Wire bend 1" }));
  expect(points()).toEqual([
    { x: 0, y: 0 },
    { x: 30, y: 0 },
    { x: 30, y: 20 },
  ]);
  store.undo();
  expect(JSON.stringify(store.visual.activePcb())).toBe(before);
  fireEvent.keyDown(screen.getByRole("button", { name: "Wire bend 1" }), {
    key: "Delete",
  });
  expect(points()).toHaveLength(3);
  store.undo();
  expect(JSON.stringify(store.visual.activePcb())).toBe(before);
  // Right-click on a bend shows a menu with "Delete joint".
  fireEvent.contextMenu(screen.getByRole("button", { name: "Wire bend 1" }));
  const deleteJointItem = screen.getByRole("menuitem", { name: "Delete joint" });
  expect(deleteJointItem).toBeTruthy();
  fireEvent.click(deleteJointItem);
  expect(points()).toEqual([
    { x: 0, y: 0 },
    { x: 30, y: 0 },
    { x: 30, y: 20 },
  ]);
  store.undo();
  expect(JSON.stringify(store.visual.activePcb())).toBe(before);
  // ContextMenu key on a bend opens the context menu as well.
  fireEvent.keyDown(screen.getByRole("button", { name: "Wire bend 1" }), {
    key: "ContextMenu",
  });
  expect(screen.getByRole("menuitem", { name: "Delete joint" })).toBeTruthy();
  fireEvent.click(screen.getByRole("menuitem", { name: "Delete joint" }));
  expect(points()).toHaveLength(3);
  store.undo();
  expect(JSON.stringify(store.visual.activePcb())).toBe(before);
  // Context menu "Delete wire" removes the whole wire.
  fireEvent.contextMenu(svg.querySelector("polyline")!, {
    clientX: 0,
    clientY: 10,
  });
  fireEvent.click(screen.getByRole("menuitem", { name: "Delete wire" }));
  expect(store.visual.activePcb()?.schematic?.wires).toHaveLength(0);
  store.undo();
  expect(JSON.stringify(store.visual.activePcb())).toBe(before);
  // A right-drag pan does not edit wires through the trailing contextmenu.
  fireEvent.pointerDown(svg, { button: 2, clientX: 5, clientY: 5 });
  fireEvent.pointerMove(svg, { clientX: 105, clientY: 105 });
  fireEvent.pointerUp(svg, { button: 2, clientX: 105, clientY: 105 });
  fireEvent.contextMenu(svg.querySelector("polyline")!, {
    clientX: 0,
    clientY: 10,
  });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(points()).toEqual([
    { x: 0, y: 0 },
    { x: 0, y: 20 },
    { x: 30, y: 20 },
  ]);
  store.dispose();
});
it("renders joint handles only for the selected wire", async () => {
  const doc: ProjectDoc = {
    schemaVersion: 1,
    name: "Schematic",
    createdAt: "t",
    updatedAt: "t",
    types: [],
    boards: [],
    components: [],
    assets: {},
    visualEditor: {
      activePcbId: "pcb",
      pcbs: [
        {
          id: "pcb",
          name: "PCB",
          layers: ["front", "back"],
          pxPerMm: 10,
          images: [],
          components: [],
          nets: [],
          schematic: {
            units: [],
            wires: [
              {
                id: "bent",
                points: [
                  { x: 0, y: 0 },
                  { x: 0, y: 20 },
                  { x: 30, y: 20 },
                ],
              },
              {
                id: "straight",
                points: [
                  { x: 100, y: 0 },
                  { x: 140, y: 0 },
                ],
              },
            ],
            labels: [],
          },
        },
      ],
    },
  };
  const store = createPlacementStore({
    openProject: async () => ({ doc, assets: {}, path: "joints.pcbre" }),
    save: vi.fn(),
  });
  await store.openProject("joints.pcbre");
  store.configureAutosave({ enabled: false, delayMs: 2000 });
  render(() => <SchematicPanel store={store} active />);
  expect(screen.getByRole("heading", { name: "Schematic" })).toBeTruthy();
  expect(document.querySelector(".electrical-separator")).toBeTruthy();
  const svg = screen.getByLabelText("Schematic canvas");
  vi.spyOn(svg, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 240,
    bottom: 160,
    width: 240,
    height: 160,
    toJSON() {},
  });
  fireEvent.pointerDown(svg.querySelector("polyline")!, { button: 0 });
  expect(screen.queryAllByRole("button", { name: /^Add joint/ })).toHaveLength(0);
  expect(screen.getAllByRole("button", { name: /^Wire bend/ })).toHaveLength(1);
  expect(
    screen
      .getByRole("button", { name: "Wire bend 1" })
      .getAttribute("width"),
  ).toBe("0.6");
  expect(
    screen
      .getByRole("button", { name: "Wire bend 1" })
      .getAttribute("height"),
  ).toBe("0.6");
  store.dispose();
});

describe("cross-probe between the Schematic and the Visual Editor", () => {
  /** A project with R1's unit at (30, 30) — inside the initial 240×160 view —
   * and R2's at (`bx`, 30), off it once `bx` passes ~220. A second board
   * holds R3 at (50, 50). */
  async function schematic(bx = 70, shown?: () => boolean) {
    const a = fixtureComponent("a", "R1"),
      b = fixtureComponent("b", "R2"),
      c = fixtureComponent("c", "R3");
    b.x = 100;
    c.x = 100;
    const unit = (id: string, componentId: string, x: number, y: number) => ({
      id, componentId, unit: 1, x, y, rotation: 0,
    });
    const doc: ProjectDoc = {
      schemaVersion: 1, name: "Schematic", createdAt: "t", updatedAt: "t",
      types: [], boards: [], components: [], assets: {},
      visualEditor: {
        activePcbId: "pcb",
        pcbs: [
          {
            id: "pcb", name: "PCB", layers: ["front", "back"], pxPerMm: 10,
            images: [], components: [a, b], nets: [],
            schematic: { units: [unit("ua", "a", 30, 30), unit("ub", "b", bx, 30)], wires: [], labels: [] },
          },
          {
            id: "pcb2", name: "PCB 2", layers: ["front", "back"], pxPerMm: 10,
            images: [], components: [c], nets: [],
            schematic: { units: [unit("uc", "c", 50, 50)], wires: [], labels: [] },
          },
        ],
      },
    };
    const store = createPlacementStore({
      openProject: async () => ({ doc, assets: {}, path: "schematic.pcbre" }),
      save: vi.fn(),
    });
    await store.openProject("schematic.pcbre");
    store.configureAutosave({ enabled: false, delayMs: 2000 });
    const onNavigate = vi.fn();
    render(() => (
      <SchematicPanel store={store} active={shown ? shown() : true} onNavigate={onNavigate} />
    ));
    const svg = screen.getByLabelText("Schematic canvas");
    vi.spyOn(svg, "getBoundingClientRect").mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 240, bottom: 160, width: 240, height: 160,
      toJSON() {},
    });
    const symbol = (name: string) => screen.getByRole("button", { name });
    /** How many selection frames the unit wears (0 or 1). */
    const framed = (name: string) => symbol(name).querySelectorAll(".symbol-selection").length;
    /** What the Visual Editor reports: a probe of the active session and
     * board, unless overridden. */
    const fromVisual = (
      componentIds: string[],
      intent: CrossProbe["intent"] = "select",
      over: Partial<CrossProbe> = {},
    ) => {
      const probe: CrossProbe = {
        session: store.projectSession(),
        pcbId: store.visual.activePcb()!.id,
        componentIds,
        source: "visual",
        intent,
        ...over,
      };
      store.setCrossProbe(probe);
      return probe;
    };
    return { store, svg, symbol, framed, fromVisual, onNavigate };
  }
  it("reports the component behind a clicked symbol, and an emptied selection, to the Visual Editor", async () => {
    const { store, svg, symbol, framed } = await schematic();
    expect(store.crossProbe()).toBeNull();
    fireEvent.pointerDown(symbol("R1 unit 1"), { button: 0 });
    fireEvent.pointerUp(svg);
    expect(store.crossProbe()).toEqual({
      session: store.projectSession(), pcbId: "pcb", componentIds: ["a"],
      source: "schematic", intent: "select",
    });
    expect(framed("R1 unit 1")).toBe(1);
    expect(framed("R2 unit 1")).toBe(0);
    // A shift-click extends the selection, and so the probe.
    fireEvent.pointerDown(symbol("R2 unit 1"), { button: 0, shiftKey: true });
    expect(store.crossProbe()).toMatchObject({ componentIds: ["a", "b"], intent: "select" });
    expect(framed("R2 unit 1")).toBe(1);
    // The background, and Escape, both report that nothing is selected.
    fireEvent.pointerDown(svg, { button: 0, clientX: 5, clientY: 5 });
    expect(store.crossProbe()).toMatchObject({ componentIds: [] });
    expect(framed("R1 unit 1")).toBe(0);
    fireEvent.pointerDown(symbol("R1 unit 1"), { button: 0 });
    fireEvent.pointerUp(svg);
    expect(framed("R1 unit 1")).toBe(1);
    fireEvent.keyDown(svg, { key: "Escape" });
    expect(store.crossProbe()).toMatchObject({ componentIds: [] });
    expect(framed("R1 unit 1")).toBe(0);
    store.dispose();
  });
  it("selects the units of what the Visual Editor selected, moving the view only for what is out of it, and never answers", async () => {
    const { store, svg, framed, fromVisual } = await schematic(400);
    const view = () => svg.getAttribute("viewBox");
    // In view: selected, and the view stays where it is.
    fromVisual(["a"]);
    expect(framed("R1 unit 1")).toBe(1);
    expect(framed("R2 unit 1")).toBe(0);
    expect(view()).toBe("0 0 240 160");
    // Out of view: centered on it, same zoom.
    fromVisual(["b"]);
    expect(framed("R2 unit 1")).toBe(1);
    expect(framed("R1 unit 1")).toBe(0);
    expect(view()).toBe("280 -50 240 160");
    // An explicit jump frames its target.
    fromVisual(["a"], "locate");
    expect(framed("R1 unit 1")).toBe(1);
    expect(view()).toBe("-5 5 100 70");
    // Nothing here stands for an unknown component.
    const last = fromVisual(["nope"]);
    expect(framed("R1 unit 1")).toBe(0);
    expect(framed("R2 unit 1")).toBe(0);
    // Applying a probe is not a gesture: it is never answered.
    expect(store.crossProbe()).toBe(last);
    store.dispose();
  });
  it("ignores probes of another project session or board", async () => {
    const { store, svg, framed, fromVisual } = await schematic(400);
    fromVisual(["b"], "select", { session: store.projectSession() + 1 });
    fromVisual(["b"], "locate", { pcbId: "pcb2" });
    expect(framed("R2 unit 1")).toBe(0);
    expect(svg.getAttribute("viewBox")).toBe("0 0 240 160");
    store.dispose();
  });
  it("applies a probe that arrived while hidden once shown", async () => {
    const [shown, setShown] = createSignal(false);
    const { store, svg, framed, fromVisual } = await schematic(400, shown);
    // Never shown yet: there is no board to apply it to, so it waits.
    fromVisual(["b"]);
    expect(document.querySelector(".symbol-selection")).toBeNull();
    setShown(true);
    expect(framed("R2 unit 1")).toBe(1);
    expect(svg.getAttribute("viewBox")).toBe("280 -50 240 160");
    // Hidden again while another board becomes active and is probed there.
    setShown(false);
    store.visual.activate("pcb2");
    fromVisual(["c"]);
    expect(svg.getAttribute("viewBox")).toBe("280 -50 240 160");
    setShown(true);
    expect(framed("R3 unit 1")).toBe(1);
    expect(document.querySelectorAll(".symbol-selection")).toHaveLength(1);
    expect(svg.getAttribute("viewBox")).toBe("-70 -30 240 160");
    store.dispose();
  });
  it("asks the Visual Editor to frame the component behind a double-clicked symbol", async () => {
    const { store, svg, framed, symbol, onNavigate } = await schematic();
    fireEvent.dblClick(symbol("R2 unit 1"));
    expect(onNavigate).toHaveBeenCalledWith("b");
    expect(store.crossProbe()).toEqual({
      session: store.projectSession(), pcbId: "pcb", componentIds: ["b"],
      source: "schematic", intent: "locate",
    });
    // Selected here; the view stays, as the symbol is under the cursor.
    expect(framed("R2 unit 1")).toBe(1);
    expect(svg.getAttribute("viewBox")).toBe("0 0 240 160");
    store.dispose();
  });
  it("renders a transparent hit area inside symbol body bounds so unfilled symbols select when clicked in the center", async () => {
    const { store, svg, symbol, framed } = await schematic();
    const hitArea = symbol("R1 unit 1").querySelector<SVGRectElement>(".symbol-hit-area")!;
    expect(hitArea).toBeTruthy();
    expect(hitArea.getAttribute("fill")).toBe("transparent");
    expect(hitArea.getAttribute("pointer-events")).toBe("all");
    fireEvent.pointerDown(hitArea, { button: 0 });
    fireEvent.pointerUp(svg);
    expect(framed("R1 unit 1")).toBe(1);
    store.dispose();
  });
});
