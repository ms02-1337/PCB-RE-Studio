import { afterEach, expect, it, vi } from "vitest";
import {
  render,
  screen,
  fireEvent,
  within,
  waitFor,
} from "@solidjs/testing-library";
import { createPlacementStore } from "../placement/store";
import { SEED_TYPES, type ProjectDoc } from "../placement/projectDoc";
import { fixtureComponent } from "../electrical/testFixtures";
import { createComponentEditor } from "../electrical/ComponentEditor";
import { createCopperEditor } from "./CopperEditor";
import { MultiSelectionInspector } from "./MultiSelectionInspector";
import type { VisualPcb } from "./model";
import { netEditDraft } from "./netEdits";
import * as copperGeometry from "./copper";

let store: ReturnType<typeof createPlacementStore>;
afterEach(() => {
  store?.dispose();
  vi.restoreAllMocks();
});
async function setup() {
  const c = fixtureComponent();
  c.x = -100;
  c.terminals[0].netId = "n23";
  c.terminals[1].netId = "n25";
  const pcb: VisualPcb = {
    id: "p",
    name: "PCB",
    images: [],
    layers: ["front", "back"],
    pxPerMm: 1,
    components: [c],
    nets: [
      { id: "gnd", name: "GND", color: "#aaaaaa" },
      ...[23, 24, 25].map((n) => ({
        id: `n${n}`,
        name: `NET${n}`,
        color: "#bbbbbb",
      })),
    ],
    vias: [
      { id: "a", x: 0, y: 0, diameter: 3, drill: 1, netId: "n23" },
      {
        id: "b",
        x: 100,
        y: 0,
        diameter: 3,
        drill: 1,
        netId: "n24",
        locked: true,
      },
      { id: "remote", x: 1000, y: 1000, diameter: 3, drill: 1, netId: "n23" },
    ],
    traces: [
      {
        id: "attached",
        layerId: "front",
        width: 1,
        netId: "n24",
        points: [
          { x: 95, y: 0 },
          { x: 105, y: 0 },
        ],
      },
    ],
    zones: [
      {
        id: "z",
        layerId: "front",
        netId: "n25",
        points: [
          { x: 200, y: 200 },
          { x: 210, y: 200 },
          { x: 210, y: 210 },
        ],
      },
    ],
    schematic: {
      units: [],
      wires: [
        {
          id: "w",
          points: [
            { x: 300, y: 300 },
            { x: 310, y: 300 },
          ],
          netId: "n23",
        },
      ],
      labels: [{ id: "l", x: 400, y: 400, netId: "n24" }],
    },
  };
  const doc: ProjectDoc = {
    schemaVersion: 1,
    name: "Test",
    createdAt: "t",
    updatedAt: "t",
    boards: [],
    components: [],
    assets: {},
    types: structuredClone(SEED_TYPES),
    visualEditor: {
      activePcbId: "p",
      pcbs: [pcb, { ...structuredClone(pcb), id: "other" }],
    },
  };
  store = createPlacementStore({
    openProject: async () => ({ doc, assets: {}, path: "memory.pcbrew" }),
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
        <MultiSelectionInspector
          store={store}
          copper={editor}
          selection={() => ({
            copperIds: ["a", "b", "z"],
            componentIds: ["r1"],
            padIds: ["r1:1"],
          })}
        />
        <editor.Inspector />
        <editor.Dialog />
        <component.Inspector />
        <component.Manager />
      </>
    );
  });
  return { editor, component };
}
function bulk(name = "GND") {
  const input = screen.getByLabelText("Assign net to all selected elements");
  input.focus();
  fireEvent.input(input, { target: { value: name } });
  fireEvent.keyDown(input, { key: "Enter" });
  return input;
}
function dialog() {
  return screen.getByRole("dialog", { name: "Join connected nets" });
}
function preferred() {
  return within(dialog())
    .getAllByRole("button")
    .find((button) => button.classList.contains("ve-join-net-btn"))!;
}

it("keeps zone census across net edits and refreshes after geometry changes", async () => {
  const {editor}=await setup();
  const census=vi.spyOn(copperGeometry,"zoneCensus");
  editor.setSelected("z");
  expect(census).toHaveBeenCalledTimes(1);
  editor.assignNet({copperIds:["z"]},"gnd");
  fireEvent.click(preferred());
  expect(census).toHaveBeenCalledTimes(1);
  const next=netEditDraft(store.visual.activePcb()!);
  next.zones![0].points=[...next.zones![0].points, {x:700,y:710}];
  store.visual.replacePcb(next);
  expect(census).toHaveBeenCalledTimes(2);
  const moved=netEditDraft(store.visual.activePcb()!);
  moved.vias![0].x+=10;
  store.visual.replacePcb(moved);
  expect(census).toHaveBeenCalledTimes(3);
});

it("confirms each distinct substitution, prefers the requested destination and applies the entire batch as one undo", async () => {
  await setup();
  const before = store.doc()!,
    snapshot = structuredClone(before);
  const input = bulk();
  for (const source of ["NET23", "NET24", "NET25"]) {
    expect(preferred().textContent).toContain(`${source} → GND`);
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(store.doc()).toBe(before);
    await waitFor(() => expect(document.activeElement).toBe(preferred()));
    fireEvent.click(preferred());
  }
  expect(screen.queryByRole("dialog")).toBeNull();
  const next = store.visual.activePcb()!;
  expect(next.vias!.every((v) => v.netId === "gnd")).toBe(true);
  expect(next.traces![0].netId).toBe("gnd");
  expect(next.zones![0].netId).toBe("gnd");
  expect(next.components![0].terminals.every((t) => t.netId === "gnd")).toBe(
    true,
  );
  expect(next.schematic!.wires[0].netId).toBe("gnd");
  expect(next.schematic!.labels[0].netId).toBe("gnd");
  expect(next.nets!.map((n) => n.id)).toEqual(["gnd"]);
  expect(before).toEqual(snapshot);
  expect(store.doc()!.visualEditor!.pcbs[1]).toBe(before.visualEditor!.pcbs[1]);
  await waitFor(() => expect(document.activeElement).toBe(input));
  store.undo();
  expect(store.doc()).toBe(before);
  store.redo();
  expect(store.visual.activePcb()).toEqual(next);
});
it("cancels the entire batch after an approval, including a newly created destination", async () => {
  await setup();
  const before = store.doc()!,
    snapshot = structuredClone(before);
  const input = bulk("NEW_GND");
  expect(preferred().textContent).toContain("NET23 → NEW_GND");
  fireEvent.click(preferred());
  expect(preferred().textContent).toContain("NET24 → NEW_GND");
  fireEvent.keyDown(dialog(), { key: "Escape" });
  expect(store.doc()).toBe(before);
  expect(before).toEqual(snapshot);
  expect(store.canUndo()).toBe(false);
  expect(
    store.visual.activePcb()!.nets!.some((n) => n.name === "NEW_GND"),
  ).toBe(false);
  await waitFor(() => expect(document.activeElement).toBe(input));
});
it("retains the old net for a single isolated via so its remote members are also substituted", async () => {
  const { editor } = await setup();
  const before = store.doc()!;
  editor.setSelected("a");
  const input = screen.getByRole("combobox", { name: "Net" });
  input.focus();
  fireEvent.input(input, { target: { value: "GND" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(preferred().textContent).toContain("NET23 → GND");
  expect(store.doc()).toBe(before);
  fireEvent.click(preferred());
  expect(
    store.visual.activePcb()!.vias!.find((v) => v.id === "remote")!.netId,
  ).toBe("gnd");
  expect(store.visual.activePcb()!.schematic!.wires[0].netId).toBe("gnd");
  expect(store.visual.activePcb()!.vias!.find((v) => v.id === "b")!.netId).toBe(
    "n24",
  );
  store.undo();
  expect(store.doc()).toBe(before);
});
it("defaults a component pad substitution to the requested net and includes disconnected net members", async () => {
  const { component } = await setup();
  const before = store.doc()!;
  component.setSelected("r1");
  const input = screen.getByLabelText("Net for R1 pad 1");
  input.focus();
  fireEvent.input(input, { target: { value: "GND" } });
  fireEvent.keyDown(input, { key: "Enter" });
  const modal = screen.getByRole("dialog", { name: "Join component nets" });
  expect(
    (within(modal).getByLabelText("Surviving net") as HTMLSelectElement).value,
  ).toBe("gnd");
  expect(within(modal).getAllByRole("option")[0].textContent).toBe("GND");
  fireEvent.click(
    within(modal).getByRole("button", { name: "Merge and apply" }),
  );
  expect(
    store.visual.activePcb()!.vias!.find((v) => v.id === "remote")!.netId,
  ).toBe("gnd");
  expect(store.visual.activePcb()!.components![0].terminals[1].netId).toBe(
    "n25",
  );
  store.undo();
  expect(store.doc()).toBe(before);
});
it("abandons staged approvals when committed data changes", async () => {
  await setup();
  const before = store.doc()!;
  bulk();
  fireEvent.click(preferred());
  const changed = netEditDraft(store.visual.activePcb()!);
  changed.vias![0].comment = "External edit";
  store.visual.replacePcb(changed);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(store.visual.activePcb()!.vias![0].netId).toBe("n23");
  store.undo();
  expect(store.doc()).toBe(before);
});
it("validates custom names against the staged batch and keeps the renamed destination first", async () => {
  await setup();
  const before = store.doc()!;
  bulk();
  const custom = within(dialog()).getByPlaceholderText("e.g. CUSTOM_NET");
  fireEvent.input(custom, { target: { value: "NET24" } });
  fireEvent.keyDown(custom, { key: "Enter" });
  expect(within(dialog()).getByRole("alert").textContent).toContain(
    "already exists",
  );
  expect(store.doc()).toBe(before);
  fireEvent.input(custom, { target: { value: "MY_GND" } });
  fireEvent.keyDown(custom, { key: "Enter" });
  expect(preferred().textContent).toContain("NET24 → MY_GND");
  expect(within(dialog()).queryByRole("alert")).toBeNull();
  fireEvent.click(preferred());
  expect(preferred().textContent).toContain("NET25 → MY_GND");
  fireEvent.click(preferred());
  expect(store.visual.activePcb()!.nets).toEqual([
    { id: "gnd", name: "MY_GND", color: "#aaaaaa" },
  ]);
  store.undo();
  expect(store.doc()).toBe(before);
});
