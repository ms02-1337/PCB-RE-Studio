// Family select-all: Ctrl+A and the canvas context menu fill the selection
// with the electrical content of the active PCB using the rubber-band rules
// (overlay visibility, active layer filter, through-vias and through-hole
// components cross-layer), never photographs, and report the payload through
// onSelectionChange like a finished rubber band.

import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createPlacementStore } from "../placement/store";
import { SEED_TYPES, type ProjectDoc } from "../placement/projectDoc";
import { VisualCanvas } from "./VisualCanvas";
import type { CopperEditor } from "./CopperEditor";
import type { OverlayVisibility } from "./model";
import type { KPad } from "../../bridge/kicad";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** SMD or through-hole component fixture: numbered pads 1 and 2. */
function component(id: string, layerId: string, throughHole: boolean) {
  const pad = (n: string): KPad =>
    throughHole
      ? { number: n, type: "thru_hole", shape: "circle", width: 1, height: 1, x: n === "1" ? -1 : 1, y: 0, rotation: 0, plated: true, drill: { width: 0.4, height: 0.4, x: 0, y: 0 }, layers: ["*.Cu"] }
      : { number: n, type: "smd", shape: "rect", width: 1, height: 1, x: n === "1" ? -1 : 1, y: 0, rotation: 0, plated: true, layers: [layerId] };
  return {
    id,
    reference: id.toUpperCase(),
    value: "",
    partName: "PART",
    x: 0,
    y: 0,
    layerId,
    rotation: 0,
    scale: 1,
    definition: {
      id: `def-${id}`,
      name: "PART",
      partName: "PART",
      value: "",
      referencePrefix: "U",
      symbol: { id: "s", name: "U", source: "", raw: "", reference: "U", units: [], diagnostics: [] },
      footprint: {
        id: `fp-${id}`,
        source: "",
        raw: "",
        diagnostics: [],
        name: "PART",
        pads: [pad("1"), pad("2")],
        graphics: [],
      },
      pinMap: { "1": "1", "2": "2" },
    },
    terminals: [{ number: "1" }, { number: "2" }],
  };
}

function makeDoc(): ProjectDoc {
  return {
    schemaVersion: 1,
    name: "SelectAll",
    createdAt: "t",
    updatedAt: "t",
    types: SEED_TYPES,
    boards: [],
    components: [],
    assets: {},
    visualEditor: {
      activePcbId: "pcb1",
      pcbs: [
        {
          id: "pcb1",
          name: "PCB",
          layers: ["front", "back"],
          images: [
            {
              id: "img1",
              name: "Photo",
              assetHash: "h1",
              width: 20,
              height: 20,
              x: 50,
              y: 50,
              flipH: false,
              flipV: false,
              visible: true,
              opacity: 1,
              locked: false,
              layerId: "front",
            },
          ],
          vias: [{ id: "via1", x: 70, y: 70, diameter: 10, drill: 5 }],
          traces: [
            { id: "trace-front", points: [{ x: 40, y: 40 }, { x: 80, y: 80 }], width: 2, layerId: "front" },
            { id: "trace-back", points: [{ x: 10, y: 10 }, { x: 30, y: 30 }], width: 2, layerId: "back" },
          ],
          zones: [
            { id: "zone-front", layerId: "front", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }] },
            { id: "zone-back", layerId: "back", points: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }] },
          ],
          components: [
            component("smdfront", "front", false),
            component("smdback", "back", false),
            component("thruhole", "back", true),
          ],
        },
      ],
    },
  };
}

type Selection = { copperIds: string[]; componentIds: string[]; padIds: string[] };

async function setup(overlay?: OverlayVisibility) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    right: 800,
    bottom: 600,
    width: 800,
    height: 600,
    x: 0,
    y: 0,
    toJSON: () => {},
  });
  const store = createPlacementStore({
    openProject: async () => ({ doc: makeDoc(), assets: {}, path: "C:\\test.pcbre" }),
    save: vi.fn(),
  });
  await store.openProject("C:\\test.pcbre");
  store.configureAutosave({ enabled: false, delayMs: 2000 });
  let latest: Selection | undefined;
  const select = vi.fn();
  const copper = {
    layer: () => "front",
    hitHandle: () => undefined,
    setSelected: vi.fn(),
    draw: vi.fn(),
    down: vi.fn(),
    move: vi.fn(),
    cancelDrag: vi.fn(),
    drawing: () => false,
    key: () => false,
  } as unknown as CopperEditor;
  render(() => (
    <VisualCanvas
      store={store}
      copper={copper}
      selected={null}
      select={select}
      onSelectionChange={(sel) => { latest = sel; }}
      overlay={overlay}
      active
      opacityDraft={null}
      tool={null}
      flipX={false}
      flipY={false}
      onToolEnd={() => {}}
      onPrompt={() => {}}
    />
  ));
  return {
    store,
    copper,
    select,
    canvas: screen.getByLabelText("Visual editor photographs"),
    selection: () => latest,
  };
}

it("Ctrl+A selects the electrical content, never photographs, and clears with Escape", async () => {
  const { canvas, selection, select, copper } = await setup();
  fireEvent.keyDown(canvas, { key: "a", ctrlKey: true });

  const sel = selection()!;
  // Traces/zones on the active layer, through-vias on every layer — the
  // rubber-band layer rules.
  expect(sel.copperIds).toEqual(["trace-front", "via1", "zone-front"]);
  // Through-hole parts join cross-layer; same-layer SMD parts too.
  expect(sel.componentIds).toEqual(["smdfront", "thruhole"]);
  expect(sel.padIds).toEqual([
    "smdfront:1",
    "smdfront:2",
    "thruhole:1",
    "thruhole:2",
  ]);
  // The photograph never joins the selection.
  expect(select).toHaveBeenCalledWith(null);
  expect(copper.setSelected).toHaveBeenCalledWith(null);

  fireEvent.keyDown(canvas, { key: "Escape" });
  expect(selection()).toEqual({ copperIds: [], componentIds: [], padIds: [] });
});

it("Ctrl+A honors overlay-hidden families", async () => {
  const overlay: OverlayVisibility = {
    isVisible: (kind) => kind !== "vias" && kind !== "zones",
    reveal: () => {},
  };
  const { canvas, selection } = await setup(overlay);
  fireEvent.keyDown(canvas, { key: "a", ctrlKey: true });

  const sel = selection()!;
  expect(sel.copperIds).toEqual(["trace-front"]);
  expect(sel.componentIds).toEqual(["smdfront", "thruhole"]);
});

it("the context menu selects a single family", async () => {
  const { canvas, selection } = await setup();
  fireEvent.contextMenu(canvas, { clientX: 300, clientY: 200 });

  const menu = screen.getByRole("menu");
  expect(menu).toBeTruthy();
  fireEvent.click(screen.getByRole("menuitem", { name: "Vias" }));

  expect(selection()!.copperIds).toEqual(["via1"]);
  expect(selection()!.componentIds).toEqual([]);
  expect(selection()!.padIds).toEqual([]);
  // Activating an item closes the menu.
  expect(screen.queryByRole("menu")).toBeNull();
});

it("the context menu selects all pads without clicking them one by one", async () => {
  const { canvas, selection } = await setup();
  fireEvent.contextMenu(canvas, { clientX: 300, clientY: 200 });
  fireEvent.click(screen.getByRole("menuitem", { name: "Pads / pins" }));

  expect(selection()!.padIds).toEqual([
    "smdfront:1",
    "smdfront:2",
    "thruhole:1",
    "thruhole:2",
  ]);
  expect(selection()!.componentIds).toEqual([]);
  expect(selection()!.copperIds).toEqual([]);
});

it("context-menu entries disable with a reason when a family yields nothing", async () => {
  const overlay: OverlayVisibility = {
    isVisible: (kind) => kind !== "vias",
    reveal: () => {},
  };
  const { canvas } = await setup(overlay);
  fireEvent.contextMenu(canvas, { clientX: 300, clientY: 200 });

  const vias = screen.getByRole("menuitem", { name: "Vias" }) as HTMLButtonElement;
  expect(vias.disabled).toBe(true);
  expect(vias.title).toBe("Vias are hidden");
  const zones = screen.getByRole("menuitem", { name: "Zones" }) as HTMLButtonElement;
  expect(zones.disabled).toBe(false);
  const all = screen.getByRole("menuitem", { name: /Select all/i }) as HTMLButtonElement;
  expect(all.disabled).toBe(false);
});

it("a single-member family selection syncs the copper editor's single selection", async () => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    right: 800,
    bottom: 600,
    width: 800,
    height: 600,
    x: 0,
    y: 0,
    toJSON: () => {},
  });
  const doc = makeDoc();
  const pcb = doc.visualEditor!.pcbs[0];
  pcb.traces = [];
  pcb.zones = [];
  pcb.components = [];
  pcb.images = [];
  const store = createPlacementStore({
    openProject: async () => ({ doc, assets: {}, path: "C:\\test.pcbre" }),
    save: vi.fn(),
  });
  await store.openProject("C:\\test.pcbre");
  store.configureAutosave({ enabled: false, delayMs: 2000 });
  const copper = {
    layer: () => "front",
    setSelected: vi.fn(),
    draw: vi.fn(),
    cancelDrag: vi.fn(),
    drawing: () => false,
    key: () => false,
  } as unknown as CopperEditor;
  render(() => (
    <VisualCanvas
      store={store}
      copper={copper}
      selected={null}
      select={() => {}}
      active
      opacityDraft={null}
      tool={null}
      flipX={false}
      flipY={false}
      onToolEnd={() => {}}
      onPrompt={() => {}}
    />
  ));
  const canvas = screen.getByLabelText("Visual editor photographs");
  fireEvent.keyDown(canvas, { key: "a", ctrlKey: true });
  expect(copper.setSelected).toHaveBeenCalledWith("via1");
});
