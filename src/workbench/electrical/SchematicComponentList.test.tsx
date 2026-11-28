import { afterEach, expect, it, vi } from "vitest";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@solidjs/testing-library";
import { kicad } from "../../bridge/kicad";
import { createPlacementStore } from "../placement/store";
import { SEED_TYPES, type ProjectDoc } from "../placement/projectDoc";
import { fixtureComponent } from "./testFixtures";
import { ensureSchematic } from "./domain";
import type { VisualPcb } from "../visual/model";
import { SchematicComponentList } from "./SchematicComponentList";
import { ComponentManager } from "./ComponentManager";
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false }));
afterEach(() => vi.restoreAllMocks());
function libraries() {
  const d = fixtureComponent().definition;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(kicad, "sources").mockResolvedValue([]);
  vi.spyOn(kicad, "definitions").mockResolvedValue([d]);
  vi.spyOn(kicad, "saveDefinition").mockResolvedValue();
  vi.spyOn(kicad, "search").mockImplementation(async (kind) => ({
    total: 1,
    entries: [
      {
        id: `new-${kind}`,
        name: `New ${kind}`,
        sourceId: "s",
        kind,
        pinCount: 2,
      },
    ],
  }));
  const footprint = structuredClone(d.footprint);
  footprint.id = "new-footprint";
  footprint.name = "New footprint";
  footprint.pads[0].x = -2;
  vi.spyOn(kicad, "footprint").mockResolvedValue(footprint);
  const symbol = structuredClone(d.symbol!);
  symbol.id = "new-symbol";
  symbol.name = "New symbol";
  vi.spyOn(kicad, "symbol").mockResolvedValue(symbol);
  return { d, footprint, symbol };
}
async function setup(secondPcb = false) {
  const first = fixtureComponent(),
    sibling = fixtureComponent("r2", "R2");
  sibling.x = 1000;
  const pcb: VisualPcb = {
    id: "a",
    name: "Board A",
    images: [],
    layers: ["front", "back"],
    pxPerMm: 10,
    components: [first, sibling],
    nets: [
      { id: "signal", name: "SIG", color: "#aaaaaa" },
      { id: "ground", name: "GND", color: "#bbbbbb" },
    ],
  };
  ensureSchematic(pcb);
  const other = {
    ...structuredClone(pcb),
    id: "b",
    name: "Board B",
    components: [fixtureComponent("b1", "R1")],
  };
  ensureSchematic(other);
  const doc: ProjectDoc = {
    schemaVersion: 1,
    name: "Project",
    createdAt: "t",
    updatedAt: "t",
    boards: [],
    components: [],
    types: structuredClone(SEED_TYPES),
    assets: {},
    visualEditor: { pcbs: secondPcb ? [pcb, other] : [pcb], activePcbId: "a" },
  };
  const store = createPlacementStore({
    openProject: async () => ({ doc, assets: {}, path: "C:\\project.pcbrew" }),
  });
  store.configureAutosave({ enabled: false });
  await store.openProject("C:\\project.pcbrew");
  const current = () => store.visual.editor()!.pcbs[0];
  return { store, current };
}
it("edits a loaded library definition without touching placed snapshots", async () => {
  libraries();
  const { store } = await setup();
  const before = structuredClone(store.doc());
  render(() => <ComponentManager onClose={() => {}} onPlace={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Use saved component" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Load" })).toBeTruthy(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Load" }));
  expect(screen.getAllByRole("button", { name: "Main screen" })).toHaveLength(
    1,
  );
  fireEvent.click(screen.getByRole("button", { name: "Change footprint…" }));
  await waitFor(() =>
    expect(screen.getByRole("cell", { name: "New footprint" })).toBeTruthy(),
  );
  fireEvent.click(screen.getByRole("cell", { name: "New footprint" }));
  await waitFor(() =>
    expect(screen.getByRole("heading", { name: "New footprint" })).toBeTruthy(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Back to review" }));
  expect(screen.getByRole("heading", { name: "R" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Change symbol…" }));
  await waitFor(() =>
    expect(screen.getByRole("cell", { name: "New symbol" })).toBeTruthy(),
  );
  fireEvent.click(screen.getByRole("cell", { name: "New symbol" }));
  await waitFor(() =>
    expect(screen.getByRole("heading", { name: "New symbol" })).toBeTruthy(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Back to review" }));
  fireEvent.change(screen.getByLabelText("Map pad 1"), {
    target: { value: "2" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save to library" }));
  await waitFor(() => expect(kicad.saveDefinition).toHaveBeenCalledOnce());
  expect(vi.mocked(kicad.saveDefinition).mock.calls[0][0]).toMatchObject({
    id: "resistor",
    footprint: { id: "new-footprint" },
    symbol: { id: "new-symbol" },
    pinMap: { "1": "2" },
  });
  expect(store.doc()).toEqual(before);
  store.dispose();
});
it("lists project-wide data, filters it and respects locked instances", async () => {
  libraries();
  const { store, current } = await setup(true);
  const next = structuredClone(current());
  next.components![1].locked = true;
  store.visual.replacePcb(next);
  render(() => <SchematicComponentList store={store} onClose={() => {}} />);
  expect(
    screen.getByRole("button", { name: "Edit Board A R2" }),
  ).toHaveProperty("disabled", true);
  expect(screen.getByRole("button", { name: "Edit Board B R1" })).toBeTruthy();
  expect(screen.getAllByText("R_0603")).toHaveLength(3);
  fireEvent.change(screen.getByLabelText("Filter component PCB"), {
    target: { value: "b" },
  });
  expect(screen.queryByRole("button", { name: "Edit Board A R1" })).toBeNull();
  fireEvent.input(screen.getByLabelText("Search schematic components"), {
    target: { value: "no-match" },
  });
  expect(screen.getByText("No matching components.")).toBeTruthy();
  store.dispose();
});
it("applies a single placed edit with undo and leaves the library and sibling unchanged", async () => {
  libraries();
  const { store, current } = await setup();
  const before = structuredClone(current());
  render(() => <SchematicComponentList store={store} onClose={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Edit Board A R1" }));
  const panel = screen.getByRole("region", { name: "Replacement footprints" });
  await waitFor(() =>
    expect(
      within(panel).getByRole("cell", { name: "New footprint" }),
    ).toBeTruthy(),
  );
  fireEvent.click(within(panel).getByRole("cell", { name: "New footprint" }));
  await waitFor(() =>
    expect(screen.getByRole("heading", { name: "New footprint" })).toBeTruthy(),
  );
  fireEvent.input(screen.getByLabelText("Component value"), {
    target: { value: "100k" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Apply replacement" }));
  await waitFor(() =>
    expect(
      screen.getByRole("dialog", { name: "Schematic components" }),
    ).toBeTruthy(),
  );
  expect(current().components![0]).toMatchObject({
    value: "100k",
    definition: { footprint: { id: "new-footprint" } },
  });
  expect(current().components![1]).toEqual(before.components![1]);
  expect(kicad.saveDefinition).not.toHaveBeenCalled();
  store.undo();
  expect(current()).toEqual(before);
  store.dispose();
});
it("cancels edited drafts and rejects stale commits", async () => {
  libraries();
  const { store, current } = await setup();
  const before = structuredClone(current());
  render(() => <SchematicComponentList store={store} onClose={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Edit Board A R1" }));
  fireEvent.input(screen.getByLabelText("Component value"), {
    target: { value: "draft" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  fireEvent.click(screen.getByRole("button", { name: "Discard and close" }));
  expect(current()).toEqual(before);
  fireEvent.click(screen.getByRole("button", { name: "Edit Board A R1" }));
  const changed = structuredClone(current());
  changed.components![1].value = "external";
  store.visual.replacePcb(changed);
  fireEvent.click(screen.getByRole("button", { name: "Apply replacement" }));
  expect(screen.getByRole("alert").textContent).toMatch(/project changed/i);
  expect(current().components![1].value).toBe("external");
  store.dispose();
});
it("confirms net joins before atomically applying a footprint change", async () => {
  const { footprint } = libraries();
  const { store, current } = await setup();
  const initial = structuredClone(current());
  initial.components![1].x = 40;
  store.visual.replacePcb(initial);
  footprint.pads[1].x = 3;
  vi.mocked(kicad.footprint).mockResolvedValue(footprint);
  const before = structuredClone(current());
  render(() => <SchematicComponentList store={store} onClose={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Edit Board A R1" }));
  const panel = screen.getByRole("region", { name: "Replacement footprints" });
  await waitFor(() =>
    expect(
      within(panel).getByRole("cell", { name: "New footprint" }),
    ).toBeTruthy(),
  );
  fireEvent.click(within(panel).getByRole("cell", { name: "New footprint" }));
  await waitFor(() =>
    expect(screen.getByRole("heading", { name: "New footprint" })).toBeTruthy(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Apply replacement" }));
  expect(
    screen.getByRole("dialog", { name: "Join component nets" }),
  ).toBeTruthy();
  expect(current()).toEqual(before);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(current()).toEqual(before);
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Apply replacement" }),
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "Apply replacement" }));
  fireEvent.change(screen.getByLabelText("Surviving component net"), {
    target: { value: "ground" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Merge and apply" }));
  expect(current().nets!.map((net) => net.id)).toEqual(["ground"]);
  expect(current().components![1].definition).toEqual(
    before.components![1].definition,
  );
  store.undo();
  expect(current()).toEqual(before);
  store.dispose();
});
it("keeps a removed-pin edit uncommitted until the user accepts the disconnection", async () => {
  const { footprint } = libraries();
  const { store, current } = await setup();
  const before = structuredClone(current());
  footprint.pads = footprint.pads.slice(0, 1);
  const confirm = vi.spyOn(globalThis, "confirm").mockReturnValue(false);
  render(() => <SchematicComponentList store={store} onClose={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Edit Board A R1" }));
  const panel = screen.getByRole("region", { name: "Replacement footprints" });
  await waitFor(() =>
    expect(
      within(panel).getByRole("cell", { name: "New footprint" }),
    ).toBeTruthy(),
  );
  fireEvent.click(within(panel).getByRole("cell", { name: "New footprint" }));
  await waitFor(() => expect(screen.queryByLabelText("Map pad 2")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Apply replacement" }));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("R1.2"));
  expect(current()).toEqual(before);
  confirm.mockReturnValue(true);
  fireEvent.click(screen.getByRole("button", { name: "Apply replacement" }));
  expect(current().components![0].terminals.map((t) => t.number)).toEqual([
    "1",
  ]);
  expect(kicad.saveDefinition).not.toHaveBeenCalled();
  store.undo();
  expect(current()).toEqual(before);
  store.dispose();
});
