import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { createPlacementStore } from "../placement/store";
import { SEED_TYPES, type ProjectDoc } from "../placement/projectDoc";
import { createCopperEditor, type CopperEditor } from "./CopperEditor";
import { createComponentEditor } from "../electrical/ComponentEditor";
import type { ComponentDefinition } from "../../bridge/kicad";
import type { OverlayVisibility } from "./model";
import { VisualPanel } from "./VisualPanel";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false }));
vi.mock("../../bridge/project", async (original) => ({ ...await original<object>(), assetRead: vi.fn(async () => new ArrayBuffer(0)) }));

/** Recording 2D context: every method call lands in `calls` (setters accept). */
function recordingContext() {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const ctx = new Proxy(
    {},
    {
      get: (_, key) =>
        key === "measureText"
          ? () => ({ width: 100 })
          : (...args: unknown[]) => {
              calls.push({ method: String(key), args });
            },
      set: () => true,
    },
  ) as CanvasRenderingContext2D;
  return { ctx, calls };
}
const called = (calls: Array<{ method: string; args: unknown[] }>, method: string, ...args: unknown[]) =>
  calls.some((call) => call.method === method && args.every((arg, index) => call.args[index] === arg));

let store: ReturnType<typeof createPlacementStore>;
/** Store with one calibrated PCB carrying a trace and a via in world px. */
async function copperStore() {
  const doc: ProjectDoc = {
    schemaVersion: 1,
    name: "Overlay",
    createdAt: "t",
    updatedAt: "t",
    types: SEED_TYPES,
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
          images: [],
          pxPerMm: 10,
          traces: [{ id: "trace1", points: [{ x: 100, y: 100 }, { x: 300, y: 100 }], width: 4, layerId: "front" }],
          vias: [{ id: "via1", x: 200, y: 300, diameter: 12, drill: 6 }],
        },
      ],
    },
  };
  store = createPlacementStore({ openProject: async () => ({ doc, assets: {}, path: "C:\\overlay.pcbre" }), save: vi.fn() });
  await store.openProject("C:\\overlay.pcbre");
  store.configureAutosave({ enabled: false, delayMs: 2000 });
}
/** Box-selection drag over the canvas (no images → camera stays 1,30,30). */
function boxSelect(from: { x: number; y: number }, to: { x: number; y: number }) {
  const element = screen.getByLabelText("Visual editor photographs");
  for (const [type, at] of [["pointerdown", from], ["pointermove", to], ["pointerup", to]] as const) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: at.x, clientY: at.y });
    Object.defineProperty(event, "pointerId", { value: 9 });
    fireEvent(element, event);
  }
}
beforeEach(async () => {
  // A zero layout keeps the canvas from running its initial fit, so the
  // camera stays at the default identity (scale 1, +30/+30) and world
  // coordinates map predictably for box-selection drags. The canvas element
  // itself gets a real rect after render (tests override it) so pointer
  // clientX/Y convert without offsets.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 0, 0));
  localStorage.clear(); // isolate the persisted copper placement defaults
});
afterEach(() => { cleanup(); store.dispose(); vi.restoreAllMocks(); });

it("toggles each overlay family without touching the document or history", async () => {
  await copperStore();
  render(() => <VisualPanel store={store} active />);
  fireEvent.click(screen.getByRole("button", { name: "Overlays and transparency" }));
  const before = JSON.stringify(store.doc());
  for (const name of ["components", "traces", "vias", "zones"]) {
    const hide = screen.getByRole("button", { name: `Hide ${name}` });
    expect(hide.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(hide);
    const show = screen.getByRole("button", { name: `Show ${name}` });
    expect(show.getAttribute("aria-pressed")).toBe("true");
    expect(show).toBe(hide);
    fireEvent.click(show);
    expect(screen.getByRole("button", { name: `Hide ${name}` }).getAttribute("aria-pressed")).toBe("false");
  }
  fireEvent.click(screen.getByRole("button", { name: "Hide traces" }));
  store.undo(); // view toggles never create history entries
  expect(JSON.stringify(store.doc())).toBe(before);
  expect(screen.getByRole("button", { name: "Show traces" }).getAttribute("aria-pressed")).toBe("true");
});

it("resets overlay visibility for a new scene like the view mirrors", async () => {
  await copperStore();
  render(() => <VisualPanel store={store} active />);
  fireEvent.click(screen.getByRole("button", { name: "Overlays and transparency" }));
  for (const name of ["components", "traces", "vias", "zones"])
    fireEvent.click(screen.getByRole("button", { name: `Hide ${name}` }));
  fireEvent.click(screen.getByRole("button", { name: "Add visual PCB" }));
  expect(store.visual.editor()!.pcbs).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Overlays and transparency" }));
  for (const name of ["components", "traces", "vias", "zones"])
    expect(screen.getByRole("button", { name: `Hide ${name}` }).getAttribute("aria-pressed")).toBe("false");
});

it("keeps hidden copper out of box selection and clears its live selection", async () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  await copperStore();
  render(() => <VisualPanel store={store} active />);
  // Identity camera: world = screen − 30 (see beforeEach).
  vi.spyOn(screen.getByLabelText("Visual editor photographs"), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
  const details = screen.getByRole("complementary", { name: "Selection details" });
  // Traces visible: a rubber band over the trace selects it.
  boxSelect({ x: 120, y: 110 }, { x: 340, y: 150 });
  await waitFor(() => expect(within(details).getByText("Trace")).toBeTruthy());
  // Hiding traces drops the selection (fully hidden = not selectable).
  fireEvent.click(screen.getByRole("button", { name: "Overlays and transparency" }));
  fireEvent.click(screen.getByRole("button", { name: "Hide traces" }));
  await waitFor(() => expect(within(details).queryByText("Trace")).toBeNull());
  // The rubber band no longer catches the hidden trace...
  boxSelect({ x: 120, y: 110 }, { x: 340, y: 150 });
  expect(within(details).queryByText("Trace")).toBeNull();
  // ...while vias on the same canvas stay selectable.
  boxSelect({ x: 210, y: 310 }, { x: 250, y: 350 });
  await waitFor(() => expect(within(details).getByText("Through via")).toBeTruthy());
});

describe("copper editor filtering", () => {
  let editor: CopperEditor;
  let overlay: { traces: boolean; vias: boolean; zones: boolean; components: boolean };
  let reveal: ReturnType<typeof vi.fn<(kind: keyof typeof overlay) => void>>;
  let visibility: OverlayVisibility;
  beforeEach(async () => {
    const doc: ProjectDoc = { schemaVersion: 1, name: "Copper", createdAt: "t", updatedAt: "t", types: SEED_TYPES, boards: [], components: [], assets: {} };
    store = createPlacementStore({ openProject: async () => ({ doc, assets: {}, path: "test.pcbre" }), save: vi.fn() });
    await store.openProject("test.pcbre");
    store.configureAutosave({ enabled: false, delayMs: 2000 });
    store.visual.calibratePcb(10);
    overlay = { traces: true, vias: true, zones: true, components: true };
    reveal = vi.fn((kind: keyof typeof overlay) => {
      overlay[kind] = true;
    });
    visibility = {
      isVisible: (kind) => overlay[kind],
      reveal: (kind) => reveal(kind),
    };
    render(() => {
      editor = createCopperEditor(store, () => true, () => {}, () => {}, () => {}, visibility);
      return <editor.Toolbar />;
    });
    // A trace (0,0)→(100,0) with both ends physically open, plus one via.
    fireEvent.click(screen.getByRole("button", { name: "Place trace" }));
    editor.down({ x: 0, y: 0 }, 1, true, 0);
    editor.down({ x: 100, y: 0 }, 1, true, 0);
    editor.finish();
    fireEvent.click(screen.getByRole("button", { name: "Place via" }));
    editor.down({ x: 50, y: 50 }, 1, true, 0);
    fireEvent.click(screen.getByRole("button", { name: "Select" }));
  });

  it("hides traces completely: no ink, no open-end rings, no hit, no net hover", () => {
    const visible = recordingContext();
    editor.draw(visible.ctx, 1);
    expect(called(visible.calls, "lineTo", 100, 0)).toBe(true);
    expect(called(visible.calls, "arc", 0, 0, 4, 0, Math.PI * 2)).toBe(true); // open-end ring
    expect(editor.hit({ x: 50, y: 0 }, 1)).toMatchObject({ id: store.visual.activePcb()!.traces![0].id });
    editor.move({ x: 50, y: 0 }, 1, true);
    expect(editor.highlightedNet()).toBeTruthy();

    overlay.traces = false;
    const hidden = recordingContext();
    editor.draw(hidden.ctx, 1);
    expect(called(hidden.calls, "lineTo", 100, 0)).toBe(false);
    expect(called(hidden.calls, "arc", 0, 0, 4, 0, Math.PI * 2)).toBe(false);
    expect(editor.hit({ x: 50, y: 0 }, 1)).toBeUndefined();
    editor.move({ x: 50, y: 0 }, 1, true);
    expect(editor.highlightedNet()).toBe("");
    // The via is untouched by the trace toggle.
    expect(called(hidden.calls, "arc", 50, 50)).toBe(true);
    expect(editor.hit({ x: 50, y: 50 }, 1)).toMatchObject({ id: store.visual.activePcb()!.vias![0].id });
  });

  it("does not snap new geometry onto hidden traces or vias", () => {
    overlay.traces = false;
    overlay.vias = false;
    fireEvent.click(screen.getByRole("button", { name: "Place trace" }));
    overlay.traces = false; // arming re-shows the family; hide again for the gesture
    editor.down({ x: 50, y: 6 }, 1, false, 0);
    editor.down({ x: 200, y: 6 }, 1, false, 0);
    editor.finish();
    expect(store.visual.activePcb()!.traces!.at(-1)!.points[0]).toEqual({ x: 50, y: 6 });
  });

  it("reveals the family when arming its placement mode or locating an element", () => {
    overlay.traces = false;
    fireEvent.click(screen.getByRole("button", { name: "Place trace" }));
    expect(reveal).toHaveBeenCalledWith("traces");
    overlay.zones = false;
    fireEvent.click(screen.getByRole("button", { name: "Place zone" }));
    expect(reveal).toHaveBeenCalledWith("zones");
    overlay.vias = false;
    fireEvent.click(screen.getByRole("button", { name: "Place via" }));
    expect(reveal).toHaveBeenCalledWith("vias");
    overlay.traces = false;
    reveal.mockClear();
    editor.locate(store.visual.activePcb()!.traces![0].id, "net");
    expect(reveal).toHaveBeenCalledWith("traces");
  });
});

describe("component editor filtering", () => {
  const definition: ComponentDefinition = {
    id: "d", name: "D", partName: "", value: "", referencePrefix: "U", pinMap: { "1": "1", "2": "2" },
    footprint: {
      id: "f", name: "F", source: "", raw: "", graphics: [], diagnostics: [],
      pads: [
        { number: "1", x: 0, y: 0, width: 2, height: 2, shape: "rect", rotation: 0, plated: false, layers: ["F.Cu"] },
        { number: "2", x: 10, y: 0, width: 2, height: 2, shape: "rect", rotation: 0, plated: false, layers: ["F.Cu"] },
      ],
    },
  };
  it("hides placed components from hit tests and reveals them on placement", async () => {
    const doc: ProjectDoc = { schemaVersion: 1, name: "Parts", createdAt: "t", updatedAt: "t", types: SEED_TYPES, boards: [], components: [], assets: {} };
    store = createPlacementStore({ openProject: async () => ({ doc, assets: {}, path: "test.pcbre" }), save: vi.fn() });
    await store.openProject("test.pcbre");
    store.configureAutosave({ enabled: false, delayMs: 2000 });
    store.visual.calibratePcb(1);
    let shown = true;
    const reveal = vi.fn(() => {
      shown = true;
    });
    const editor = createComponentEditor(
      store,
      () => store.visual.activePcb()!.layers[0],
      () => true,
      () => {},
      () => {},
      { isVisible: () => shown, reveal: (kind) => {
        if (kind === "components") reveal();
      } },
    );
    editor.arm(definition);
    editor.down({ x: 0, y: 0 });
    editor.key("Escape");
    const placed = store.visual.activePcb()!.components![0]!;
    expect(store.visual.activePcb()!.components).toHaveLength(1);
    shown = false;
    expect(editor.hit({ x: 0, y: 0 })).toBeUndefined();
    expect(editor.hit({ x: 10, y: 0 })).toBeUndefined();
    shown = true;
    expect(editor.hit({ x: 0, y: 0 })).toMatchObject({ id: placed.id });
    // Arming placement while hidden re-shows the family so the drop lands visible.
    shown = false;
    editor.arm(definition);
    expect(reveal).toHaveBeenCalled();
    expect(editor.hit({ x: 0, y: 0 })).toMatchObject({ id: placed.id });
  });
});
