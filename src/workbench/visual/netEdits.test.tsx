import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@solidjs/testing-library";
import { createPlacementStore } from "../placement/store";
import { SEED_TYPES, type ProjectDoc } from "../placement/projectDoc";
import { fixtureComponent } from "../electrical/testFixtures";
import { createComponentEditor } from "../electrical/ComponentEditor";
import { createCopperEditor } from "./CopperEditor";
import { netEditDraft } from "./netEdits";
import { makeVisualImage, type VisualPcb } from "./model";
import * as copper from "./copper";
import * as issues from "../issues";
import * as padGeometry from "../electrical/padGeometry";
import { sameCopperGeometry } from "./copperGeometry";

let store: ReturnType<typeof createPlacementStore>;
afterEach(() => {
  store?.dispose();
  vi.restoreAllMocks();
});
async function setup() {
  const c = fixtureComponent();
  c.terminals.forEach((t) => delete t.netId);
  const pcb: VisualPcb = {
    id: "p",
    name: "PCB",
    images: [],
    layers: ["front", "back"],
    pxPerMm: 10,
    components: [c],
    nets: [
      { id: "signal", name: "SIG", color: "#aa0000" },
      { id: "ground", name: "GND", color: "#00aa00" },
    ],
    vias: [{ id: "v", x: 200, y: 200, diameter: 3, drill: 1 }],
    zones: [
      {
        id: "z",
        layerId: "front",
        points: [
          { x: 300, y: 300 },
          { x: 310, y: 300 },
          { x: 310, y: 310 },
        ],
      },
    ],
  };
  const other = { ...structuredClone(pcb), id: "other", name: "Other PCB" };
  const doc: ProjectDoc = {
    schemaVersion: 1,
    name: "Project",
    createdAt: "t",
    updatedAt: "t",
    boards: [],
    components: [],
    assets: {},
    types: structuredClone(SEED_TYPES),
    visualEditor: { activePcbId: "p", pcbs: [pcb, other] },
  };
  const save = vi.fn().mockResolvedValue({
    path: "memory.pcbrew",
    bytes: 1,
    blobCount: 0,
    savedAt: "t",
  });
  store = createPlacementStore({
    openProject: async () => ({ doc, assets: {}, path: "memory.pcbrew" }),
    save,
  });
  store.configureAutosave({ enabled: false });
  await store.openProject("memory.pcbrew");
  let editor!: ReturnType<typeof createCopperEditor>,
    component!: ReturnType<typeof createComponentEditor>;
  render(() => {
    editor = createCopperEditor(
      store,
      () => true,
      () => {},
    );
    component = createComponentEditor(
      store,
      editor.layer,
      () => true,
      () => {},
    );
    return (
      <>
        <editor.Inspector />
        <editor.Dialog />
        <component.Inspector />
        <component.Manager />
      </>
    );
  });
  return { editor, component, save };
}
const assign = (field: HTMLElement, name = "SIG") => {
  fireEvent.input(field, { target: { value: name } });
  fireEvent.keyDown(field, { key: "Enter" });
};
it("assigns via, zone and pad nets without rebuilding unchanged geometry, and rebinds hits through undo", async () => {
  const { editor, component, save } = await setup();
  const before = store.doc()!,
    pcb = store.visual.activePcb()!,
    snapshot = structuredClone(before);
  const spatial = vi.spyOn(copper, "copperIndex"),
    ends = vi.spyOn(copper, "openTraceEnds"),
    diagnostics = vi.spyOn(issues, "collectPcbIssues");
  editor.setSelected("v");
  assign(screen.getByRole("combobox", { name: "Net" }));
  expect(store.visual.activePcb()!.vias![0].netId).toBe("signal");
  const assignedVia = store.doc();
  assign(screen.getByRole("combobox", { name: "Net" }));
  expect(store.doc()).toBe(assignedVia);
  editor.setSelected("z");
  assign(screen.getByRole("combobox", { name: "Net" }));
  expect(store.visual.activePcb()!.zones![0].netId).toBe("signal");
  editor.setSelected(null);
  component.setSelected("r1");
  assign(screen.getByLabelText("Net for R1 pad 1"));
  const next = store.visual.activePcb()!;
  expect(editor.hitPad({ x: -10, y: 0 }, 10)?.netId).toBe("signal");
  expect(next.components![0].definition).toBe(pcb.components![0].definition);
  expect(next.images).toBe(pcb.images);
  expect(store.doc()!.visualEditor!.pcbs[1]).toBe(before.visualEditor!.pcbs[1]);
  expect(spatial).not.toHaveBeenCalled();
  expect(ends).not.toHaveBeenCalled();
  expect(diagnostics).not.toHaveBeenCalled();
  expect(before).toEqual(snapshot);
  await store.saveNow();
  expect(
    save.mock.calls[0][0].visualEditor.pcbs[0].components[0].terminals[0].netId,
  ).toBe("signal");
  store.undo();
  expect(editor.hitPad({ x: -10, y: 0 }, 10)?.netId).toBeUndefined();
  store.undo();
  store.undo();
  expect(store.doc()).toBe(before);
  store.redo();
  expect(store.visual.activePcb()!.vias![0].netId).toBe("signal");
});
it("keeps conflicting assignments isolated until confirmation and restores the prior snapshot with undo", async () => {
  const { editor } = await setup();
  const changed = structuredClone(store.visual.activePcb()!);
  changed.traces = [
    {
      id: "t",
      layerId: "front",
      width: 1,
      netId: "ground",
      points: [
        { x: 195, y: 200 },
        { x: 205, y: 200 },
      ],
    },
  ];
  store.visual.replacePcb(changed);
  const before = store.doc()!,
    snapshot = structuredClone(before);
  editor.setSelected("v");
  assign(screen.getByRole("combobox", { name: "Net" }));
  const dialog = screen.getByRole("dialog", { name: "Join connected nets" });
  expect(store.doc()).toBe(before);
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(before).toEqual(snapshot);
  assign(screen.getByRole("combobox", { name: "Net" }));
  fireEvent.click(
    within(
      screen.getByRole("dialog", { name: "Join connected nets" }),
    ).getByRole("button", { name: "Confirm" }),
  );
  expect(store.visual.activePcb()!.vias![0].netId).toBe(
    store.visual.activePcb()!.traces![0].netId,
  );
  expect(before).toEqual(snapshot);
  store.undo();
  expect(store.doc()).toBe(before);
});
it("rebuilds conductive pad geometry when assigning a net clears NC", async () => {
  const { editor, component } = await setup();
  const p = netEditDraft(store.visual.activePcb()!);
  p.components![0].terminals[0].nc = true;
  store.visual.replacePcb(p);
  expect(editor.hitPad({ x: -10, y: 0 }, 10)).toBeUndefined();
  component.setSelected("r1");
  vi.spyOn(globalThis, "confirm").mockReturnValue(true);
  assign(screen.getByLabelText("Net for R1 pad 1"));
  expect(editor.hitPad({ x: -10, y: 0 }, 10)?.netId).toBe("signal");
  store.undo();
  expect(editor.hitPad({ x: -10, y: 0 }, 10)).toBeUndefined();
});
it("keeps geometry shared for bulk assignment and creation of a net", async () => {
  const { editor } = await setup();
  const before = store.doc()!,
    p = store.visual.activePcb()!;
  const spatial = vi.spyOn(copper, "copperIndex"),
    ends = vi.spyOn(copper, "openTraceEnds");
  const targets = { copperIds: ["v", "z"], padIds: ["r1:1"] };
  editor.assignNet(targets, "signal");
  expect(sameCopperGeometry(p, store.visual.activePcb())).toBe(true);
  expect(before.visualEditor!.pcbs[0].vias![0].netId).toBeUndefined();
  editor.addAndAssignNet(targets, "NEW_BUS");
  fireEvent.click(within(screen.getByRole("dialog",{name:"Join connected nets"})).getByRole("button",{name:"Confirm"}));
  const next = store.visual.activePcb()!,
    net = next.nets!.find((n) => n.name === "NEW_BUS")!;
  expect(next.vias![0].netId).toBe(net.id);
  expect(next.zones![0].netId).toBe(net.id);
  expect(next.components![0].terminals[0].netId).toBe(net.id);
  expect(spatial).not.toHaveBeenCalled();
  expect(ends).not.toHaveBeenCalled();
  store.undo();
  store.undo();
  expect(store.doc()).toBe(before);
});
it("skips no-op snapshots, synchronizes markings, prunes dead links and clears history at image boundaries", async () => {
  await setup();
  const before = store.doc()!;
  store.visual.replacePcb(netEditDraft(store.visual.activePcb()!));
  expect(store.doc()).toBe(before);
  const doc = structuredClone(before);
  doc.components = [
    {
      id: "mark",
      boardId: "",
      refdes: "R1",
      typeId: doc.types[0].id,
      shape: { rect: { x: 0, y: 0, w: 10, h: 10 } },
      status: "unknown",
      locked: false,
      coordinateSpace: "scene",
    },
  ];
  store.dispose();
  store = createPlacementStore({
    openProject: async () => ({ doc, assets: {}, path: "memory.pcbrew" }),
  });
  store.configureAutosave({ enabled: false });
  await store.openProject("memory.pcbrew");
  const original = store.doc()!;
  const p = netEditDraft(store.visual.activePcb()!);
  p.components![0].markingId = "mark";
  p.components![0].reference = "R10";
  p.components![0].value = "22k";
  store.visual.replacePcb(p);
  expect(store.doc()!.components[0]).toMatchObject({
    refdes: "R10",
    value: "22k",
  });
  expect(original.components[0].refdes).toBe("R1");
  const missing = netEditDraft(store.visual.activePcb()!);
  missing.components![0].markingId = "missing";
  store.visual.replacePcb(missing);
  expect(store.visual.activePcb()!.components![0].markingId).toBeUndefined();
  const image = makeVisualImage(
    "Photo",
    { hash: "a".repeat(64), name: "photo.png", size: 1 },
    10,
    10,
  );
  const photo = { ...store.visual.activePcb()!, images: [image] };
  store.visual.replacePcb(photo);
  expect(store.canUndo()).toBe(false);
});
it("distinguishes geometry from net metadata and merges nets without constructing pad contours", async () => {
  await setup();
  const p = store.visual.activePcb()!,
    next = netEditDraft(p);
  next.components![0].terminals[0].netId = "signal";
  expect(sameCopperGeometry(p, next)).toBe(true);
  next.components![0].terminals[0].nc = true;
  expect(sameCopperGeometry(p, next)).toBe(false);
  const pads = vi.spyOn(padGeometry, "padContours");
  copper.mergeNets(next, ["signal", "ground"], "signal");
  expect(pads).not.toHaveBeenCalled();
  expect(p.components![0].terminals[0].netId).toBeUndefined();
});
