import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@solidjs/testing-library";
import { createPlacementStore } from "../placement/store";
import { SEED_TYPES, type ProjectDoc } from "../placement/projectDoc";
import { createCopperEditor, type CopperEditor } from "./CopperEditor";
import { MultiSelectionInspector, type VisualSelection } from "./MultiSelectionInspector";
import { createRoot, createSignal } from "solid-js";

let store: ReturnType<typeof createPlacementStore>;
let editor: CopperEditor;
let disposeRoot: () => void;

beforeEach(async () => {
  localStorage.clear();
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
  createRoot((dispose) => {
    disposeRoot = dispose;
    editor = createCopperEditor(
      store,
      () => true,
      () => {},
    );
  });
});

afterEach(() => {
  cleanup();
  disposeRoot?.();
  store.dispose();
});

it("displays element count and breakdown for multiple selected elements", () => {
  const pcb = store.visual.activePcb()!;
  pcb.vias = [
    { id: "via1", x: 10, y: 10, diameter: 2, drill: 1 },
    { id: "via2", x: 20, y: 20, diameter: 2, drill: 1 },
    { id: "via3", x: 30, y: 30, diameter: 2, drill: 1 },
  ];
  pcb.zones = [
    {
      id: "zone1",
      layerId: "F.Cu",
      points: [
        { x: 0, y: 0 },
        { x: 50, y: 0 },
        { x: 50, y: 50 },
        { x: 0, y: 50 },
      ],
    },
  ];
  pcb.traces = [
    {
      id: "trace1",
      layerId: "F.Cu",
      width: 0.5,
      points: [
        { x: 5, y: 5 },
        { x: 15, y: 5 },
      ],
    },
  ];

  const selection: VisualSelection = {
    copperIds: ["via1", "via2", "via3", "zone1", "trace1"],
    componentIds: [],
    padIds: ["comp1:1", "comp1:2"],
  };

  render(() => (
    <MultiSelectionInspector
      store={store}
      copper={editor}
      selection={() => selection}
    />
  ));

  expect(screen.getByText("7 elements selected")).toBeTruthy();
  expect(screen.getByText("3 Vias")).toBeTruthy();
  expect(screen.getByText("1 Zone")).toBeTruthy();
  expect(screen.getByText("1 Trace")).toBeTruthy();
  expect(screen.getByText("2 Pads / Pins")).toBeTruthy();
});

it("assigns an existing net to all selected elements (zone + multiple vias)", () => {
  const pcb = store.visual.activePcb()!;
  pcb.nets = [
    { id: "net_gnd", name: "GND", color: "#00ff00" },
    { id: "net_vcc", name: "VCC", color: "#ff0000" },
  ];
  pcb.vias = [
    { id: "via1", x: 10, y: 10, diameter: 2, drill: 1 },
    { id: "via2", x: 20, y: 20, diameter: 2, drill: 1 },
  ];
  pcb.zones = [
    {
      id: "zone1",
      layerId: "F.Cu",
      points: [
        { x: 0, y: 0 },
        { x: 50, y: 0 },
        { x: 50, y: 50 },
        { x: 0, y: 50 },
      ],
    },
  ];

  const [selection] = createSignal<VisualSelection>({
    copperIds: ["via1", "via2", "zone1"],
    componentIds: [],
    padIds: [],
  });

  render(() => (
    <MultiSelectionInspector
      store={store}
      copper={editor}
      selection={selection}
    />
  ));

  // Open NetSelector and pick GND
  const input = screen.getByRole("combobox", { name: "Assign net to all selected elements" });
  fireEvent.click(input);

  const gndOption = screen.getByRole("button", { name: "GND" });
  fireEvent.click(gndOption);

  // Check that all 3 elements now have net_gnd
  const updatedPcb = store.visual.activePcb()!;
  expect(updatedPcb.vias?.find((v) => v.id === "via1")?.netId).toBe("net_gnd");
  expect(updatedPcb.vias?.find((v) => v.id === "via2")?.netId).toBe("net_gnd");
  expect(updatedPcb.zones?.find((z) => z.id === "zone1")?.netId).toBe("net_gnd");
});

it("creates a new net and assigns it to all selected elements", () => {
  const pcb = store.visual.activePcb()!;
  pcb.nets = [];
  pcb.vias = [
    { id: "via1", x: 10, y: 10, diameter: 2, drill: 1 },
    { id: "via2", x: 20, y: 20, diameter: 2, drill: 1 },
  ];
  pcb.zones = [
    {
      id: "zone1",
      layerId: "F.Cu",
      points: [
        { x: 0, y: 0 },
        { x: 50, y: 0 },
        { x: 50, y: 50 },
        { x: 0, y: 50 },
      ],
    },
  ];

  const [selection] = createSignal<VisualSelection>({
    copperIds: ["via1", "via2", "zone1"],
    componentIds: [],
    padIds: [],
  });

  render(() => (
    <MultiSelectionInspector
      store={store}
      copper={editor}
      selection={selection}
    />
  ));

  const input = screen.getByRole("combobox", { name: "Assign net to all selected elements" });
  fireEvent.focus(input);
  fireEvent.input(input, { target: { value: "+3.3V" } });

  const addBtn = screen.getByRole("button", { name: "Add net" });
  fireEvent.click(addBtn);

  const updatedPcb = store.visual.activePcb()!;
  const newNet = updatedPcb.nets?.find((n) => n.name === "+3.3V");
  expect(newNet).toBeTruthy();
  expect(updatedPcb.vias?.find((v) => v.id === "via1")?.netId).toBe(newNet!.id);
  expect(updatedPcb.vias?.find((v) => v.id === "via2")?.netId).toBe(newNet!.id);
  expect(updatedPcb.zones?.find((z) => z.id === "zone1")?.netId).toBe(newNet!.id);
});

it("unassigns net on all selected elements when Unassigned is selected", () => {
  const pcb = store.visual.activePcb()!;
  pcb.nets = [{ id: "net_gnd", name: "GND", color: "#00ff00" }];
  pcb.vias = [
    { id: "via1", x: 10, y: 10, diameter: 2, drill: 1, netId: "net_gnd" },
    { id: "via2", x: 20, y: 20, diameter: 2, drill: 1, netId: "net_gnd" },
  ];
  pcb.zones = [
    {
      id: "zone1",
      layerId: "F.Cu",
      points: [
        { x: 0, y: 0 },
        { x: 50, y: 0 },
        { x: 50, y: 50 },
        { x: 0, y: 50 },
      ],
      netId: "net_gnd",
    },
  ];

  const [selection] = createSignal<VisualSelection>({
    copperIds: ["via1", "via2", "zone1"],
    componentIds: [],
    padIds: [],
  });

  render(() => (
    <MultiSelectionInspector
      store={store}
      copper={editor}
      selection={selection}
    />
  ));

  const input = screen.getByRole("combobox", { name: "Assign net to all selected elements" });
  fireEvent.click(input);

  const unassignedOption = screen.getByRole("button", { name: "Unassigned" });
  fireEvent.click(unassignedOption);

  const updatedPcb = store.visual.activePcb()!;
  expect(updatedPcb.vias?.find((v) => v.id === "via1")?.netId).toBeUndefined();
  expect(updatedPcb.vias?.find((v) => v.id === "via2")?.netId).toBeUndefined();
  expect(updatedPcb.zones?.find((z) => z.id === "zone1")?.netId).toBeUndefined();
});

it("assigns net to selected component pads as well as copper elements", () => {
  const pcb = store.visual.activePcb()!;
  pcb.nets = [{ id: "net_gnd", name: "GND", color: "#00ff00" }];
  pcb.vias = [{ id: "via1", x: 10, y: 10, diameter: 2, drill: 1 }];
  pcb.components = [
    {
      id: "comp1",
      reference: "R1",
      value: "10k",
      partName: "RES",
      x: 0,
      y: 0,
      layerId: "F.Cu",
      rotation: 0,
      scale: 1,
      definition: {
        id: "cd",
        name: "RES",
        partName: "RES",
        value: "10k",
        referencePrefix: "R",
        symbol: { id: "s", name: "R", source: "", raw: "", reference: "R", units: [], diagnostics: [] },
        footprint: {
          id: "fp",
          source: "",
          raw: "",
          diagnostics: [],
          name: "R_0805",
          pads: [
            { number: "1", type: "smd", shape: "rect", width: 1, height: 1, x: -1, y: 0, rotation: 0, plated: true, layers: ["F.Cu"] },
            { number: "2", type: "smd", shape: "rect", width: 1, height: 1, x: 1, y: 0, rotation: 0, plated: true, layers: ["F.Cu"] },
          ],
          graphics: [],
        },
        pinMap: { "1": "1", "2": "2" },
      },
      terminals: [
        { number: "1", netId: undefined },
        { number: "2", netId: undefined },
      ],
    },
  ];

  const [selection] = createSignal<VisualSelection>({
    copperIds: ["via1"],
    componentIds: [],
    padIds: ["comp1:1"],
  });

  render(() => (
    <MultiSelectionInspector
      store={store}
      copper={editor}
      selection={selection}
    />
  ));

  const input = screen.getByRole("combobox", { name: "Assign net to all selected elements" });
  fireEvent.click(input);

  const gndOption = screen.getByRole("button", { name: "GND" });
  fireEvent.click(gndOption);

  const updatedPcb = store.visual.activePcb()!;
  expect(updatedPcb.vias?.find((v) => v.id === "via1")?.netId).toBe("net_gnd");
  const comp = (updatedPcb.components ?? []).find((c) => c.id === "comp1")!;
  expect(comp.terminals.find((t) => t.number === "1")?.netId).toBe("net_gnd");
  expect(comp.terminals.find((t) => t.number === "2")?.netId).toBeUndefined(); // untouched!
});

it("prefills shared via sizes, flags mixed values, and resizes every selected via in one undo entry", () => {
  const pcb = store.visual.activePcb()!;
  pcb.vias = [
    { id: "via1", x: 10, y: 10, diameter: 2, drill: 1 },
    { id: "via2", x: 20, y: 20, diameter: 2, drill: 1 },
    { id: "via3", x: 30, y: 30, diameter: 4, drill: 1 },
  ];

  const [selection] = createSignal<VisualSelection>({
    copperIds: ["via1", "via2", "via3"],
    componentIds: [],
    padIds: [],
  });

  render(() => (
    <MultiSelectionInspector
      store={store}
      copper={editor}
      selection={selection}
    />
  ));

  // pxPerMm is 10: drills agree (1 px = 0.1 mm), diameters differ -> Mixed.
  const diameter = screen.getByLabelText("Via diameter (mm)") as HTMLInputElement;
  const drill = screen.getByLabelText("Drill (mm)") as HTMLInputElement;
  expect(diameter.value).toBe("");
  expect(diameter.placeholder).toBe("Mixed");
  expect(drill.value).toBe("0.1");

  fireEvent.change(diameter, { target: { value: "0.4" } });

  const updated = store.visual.activePcb()!;
  for (const id of ["via1", "via2", "via3"]) {
    expect(updated.vias?.find((v) => v.id === id)?.diameter).toBeCloseTo(4);
  }
  // The committed common value now prefill the field.
  expect((screen.getByLabelText("Via diameter (mm)") as HTMLInputElement).value).toBe("0.4");

  // ONE undo entry restores every size at once.
  store.undo();
  const restored = store.visual.activePcb()!;
  expect(restored.vias?.map((v) => v.diameter)).toEqual([2, 2, 4]);
});

it("rejects bulk via sizes that break the drill < diameter rule per element", () => {
  const pcb = store.visual.activePcb()!;
  pcb.vias = [
    { id: "via1", x: 10, y: 10, diameter: 2, drill: 1 },
    { id: "via2", x: 20, y: 20, diameter: 3, drill: 1 },
  ];

  const [selection] = createSignal<VisualSelection>({
    copperIds: ["via1", "via2"],
    componentIds: [],
    padIds: [],
  });

  render(() => (
    <MultiSelectionInspector
      store={store}
      copper={editor}
      selection={selection}
    />
  ));

  // 0.05 mm = 0.5 px, below every via's 1 px drill: nothing commits.
  fireEvent.change(screen.getByLabelText("Via diameter (mm)"), {
    target: { value: "0.05" },
  });
  const updated = store.visual.activePcb()!;
  expect(updated.vias?.map((v) => v.diameter)).toEqual([2, 3]);
});

it("skips locked vias on bulk size edits and notes them", () => {
  const pcb = store.visual.activePcb()!;
  pcb.vias = [
    { id: "via1", x: 10, y: 10, diameter: 2, drill: 1 },
    { id: "via2", x: 20, y: 20, diameter: 2, drill: 1, locked: true },
  ];

  const [selection] = createSignal<VisualSelection>({
    copperIds: ["via1", "via2"],
    componentIds: [],
    padIds: [],
  });

  render(() => (
    <MultiSelectionInspector
      store={store}
      copper={editor}
      selection={selection}
    />
  ));

  fireEvent.change(screen.getByLabelText("Drill (mm)"), {
    target: { value: "0.15" },
  });

  const updated = store.visual.activePcb()!;
  expect(updated.vias?.find((v) => v.id === "via1")?.drill).toBeCloseTo(1.5);
  expect(updated.vias?.find((v) => v.id === "via2")?.drill).toBe(1);
  expect(screen.getByText(/1 locked via keeps/i)).toBeTruthy();
});

it("sets width on all selected traces", () => {
  const pcb = store.visual.activePcb()!;
  pcb.traces = [
    {
      id: "trace1",
      layerId: "F.Cu",
      width: 5,
      points: [
        { x: 5, y: 5 },
        { x: 15, y: 5 },
      ],
    },
    {
      id: "trace2",
      layerId: "F.Cu",
      width: 5,
      points: [
        { x: 25, y: 5 },
        { x: 35, y: 5 },
      ],
    },
  ];

  const [selection] = createSignal<VisualSelection>({
    copperIds: ["trace1", "trace2"],
    componentIds: [],
    padIds: [],
  });

  render(() => (
    <MultiSelectionInspector
      store={store}
      copper={editor}
      selection={selection}
    />
  ));

  const width = screen.getByLabelText("Trace width (mm)") as HTMLInputElement;
  expect(width.value).toBe("0.5");
  expect(screen.queryByLabelText("Via diameter (mm)")).toBeNull();

  fireEvent.change(width, { target: { value: "0.8" } });

  const updated = store.visual.activePcb()!;
  expect(updated.traces?.every((t) => Math.abs(t.width - 8) < 1e-9)).toBe(true);
});

it("hides the size section when the selection holds no vias or traces", () => {
  const pcb = store.visual.activePcb()!;
  pcb.zones = [
    {
      id: "zone1",
      layerId: "F.Cu",
      points: [
        { x: 0, y: 0 },
        { x: 50, y: 0 },
        { x: 50, y: 50 },
        { x: 0, y: 50 },
      ],
    },
  ];

  const [selection] = createSignal<VisualSelection>({
    copperIds: ["zone1"],
    componentIds: [],
    padIds: ["comp1:1"],
  });

  render(() => (
    <MultiSelectionInspector
      store={store}
      copper={editor}
      selection={selection}
    />
  ));

  expect(screen.queryByLabelText("Via diameter (mm)")).toBeNull();
  expect(screen.queryByLabelText("Drill (mm)")).toBeNull();
  expect(screen.queryByLabelText("Trace width (mm)")).toBeNull();
});
