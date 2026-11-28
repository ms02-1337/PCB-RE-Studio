import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createPlacementStore } from "../placement/store";
import { SEED_TYPES, type ProjectDoc } from "../placement/projectDoc";
import { VisualCanvas } from "./VisualCanvas";
import type { CopperEditor } from "./CopperEditor";
import type { VisualPcb } from "./model";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("recognizes copper-only scenes and cancels drags without discarding click routes", async () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const doc: ProjectDoc = {
    schemaVersion: 1, name: "Copper", createdAt: "t", updatedAt: "t",
    types: SEED_TYPES, boards: [], components: [], assets: {},
    visualEditor: { activePcbId: "pcb", pcbs: [{ id: "pcb", name: "PCB", layers: ["front", "back"], images: [], vias: [{ id: "via", x: 500, y: 500, diameter: 10, drill: 5 }] }] },
  };
  const store = createPlacementStore({ openProject: async () => ({ doc, assets: {}, path: "C:\\test.pcbre" }), save: vi.fn() });
  await store.openProject("C:\\test.pcbre");
  store.configureAutosave({ enabled: false, delayMs: 2000 });
  const cancel = vi.fn(), cancelDrag = vi.fn();
  const copper = { layer: () => "front", cancel, cancelDrag } as unknown as CopperEditor;
  try {
    render(() => <VisualCanvas store={store} copper={copper} selected={null} select={() => {}} active opacityDraft={null} tool={null} flipX={false} flipY={false} onToolEnd={() => {}} onPrompt={() => {}} />);
    expect(screen.queryByText("Add photographs to compare PCB layers.")).toBeNull();
    const canvas = screen.getByLabelText("Visual editor photographs");
    fireEvent.pointerCancel(canvas);
    fireEvent.lostPointerCapture(canvas);
    expect(cancelDrag).toHaveBeenCalledTimes(2);
    expect(cancel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Fit" }));
  } finally { cleanup(); store.dispose(); }
});

it("selects region with left drag and multi-moves elements together while ignoring locked images", async () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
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
  const doc: ProjectDoc = {
    schemaVersion: 1,
    name: "MultiMove",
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
          layers: ["front"],
          images: [
            {
              id: "img1",
              name: "Unlocked",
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
            {
              id: "imgLocked",
              name: "Locked",
              assetHash: "h2",
              width: 20,
              height: 20,
              x: 60,
              y: 60,
              flipH: false,
              flipV: false,
              visible: true,
              opacity: 1,
              locked: true,
              layerId: "front",
            },
          ],
          vias: [{ id: "via1", x: 70, y: 70, diameter: 10, drill: 5 }],
          traces: [
            {
              id: "trace1",
              points: [
                { x: 40, y: 40 },
                { x: 80, y: 80 },
              ],
              width: 2,
              layerId: "front",
            },
          ],
        },
      ],
    },
  };
  const store = createPlacementStore({
    openProject: async () => ({ doc, assets: {}, path: "C:\\test.pcbre" }),
    save: vi.fn(),
  });
  await store.openProject("C:\\test.pcbre");
  store.configureAutosave({ enabled: false, delayMs: 2000 });

  const copper = {
    layer: () => "front",
    hit: (p: { x: number; y: number }) => {
      if (Math.hypot(p.x - 70, p.y - 70) <= 10) {
        return { id: "via1", x: 70, y: 70, diameter: 10, drill: 5 };
      }
      return undefined;
    },
    setSelected: vi.fn(),
    cancelDrag: vi.fn(),
    draw: vi.fn(),
    move: vi.fn(),
    up: vi.fn(),
    down: vi.fn(),
    drawing: () => false,
    // Multi-selection moves now route through the copper commit pipeline
    // (CopperEditor.commitMoved); this scene has no components or nets, so
    // the reconciled commit reduces to replaceCopper.
    commitMoved: (next: VisualPcb) => store.visual.replaceCopper(next.id, next),
  } as unknown as CopperEditor;

  try {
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

    // Fit includes the 2px-wide trace: world bounds (39,39)..(81,81).
    const point = (x: number, y: number) => ({ clientX: x * (560 / 42) - 400, clientY: y * (560 / 42) - 500, pointerId: 1 });
    // 1. Box-select all elements from just outside the fitted content.
    fireEvent.pointerDown(canvas, { ...point(38, 38), button: 0 });
    fireEvent.pointerMove(canvas, point(82, 82));
    fireEvent.pointerUp(canvas, point(82, 82));

    // 2. Drag the selected via from world (70,70) by (+20,+30).
    fireEvent.pointerDown(canvas, { ...point(70, 70), button: 0 });
    fireEvent.pointerMove(canvas, point(90, 100));
    fireEvent.pointerUp(canvas, point(90, 100));

    const pcb = store.visual.activePcb()!;
    const via = pcb.vias!.find((v) => v.id === "via1")!;
    const img1 = pcb.images.find((i) => i.id === "img1")!;
    const imgLocked = pcb.images.find((i) => i.id === "imgLocked")!;
    const trace = pcb.traces!.find((t) => t.id === "trace1")!;

    // Moved elements
    expect(via.x).toBeCloseTo(90, 8);
    expect(via.y).toBeCloseTo(100, 8);
    expect(img1.x).toBeCloseTo(70, 8);
    expect(img1.y).toBeCloseTo(80, 8);
    expect(trace.points[0].x).toBeCloseTo(60, 8);
    expect(trace.points[0].y).toBeCloseTo(70, 8);
    expect(trace.points[1].x).toBeCloseTo(100, 8);
    expect(trace.points[1].y).toBeCloseTo(110, 8);

    // Locked image did not move!
    expect(imgLocked.x).toBe(60);
    expect(imgLocked.y).toBe(60);

    // 3. Middle click (button 1) pans the canvas without moving elements
    fireEvent.pointerDown(canvas, { clientX: 100, clientY: 100, button: 1, pointerId: 1 });
    fireEvent.pointerMove(canvas, { clientX: 200, clientY: 200, pointerId: 1 });
    fireEvent.pointerUp(canvas, { clientX: 200, clientY: 200, pointerId: 1 });

    const pcbAfterPan = store.visual.activePcb()!;
    expect(pcbAfterPan.vias!.find((v) => v.id === "via1")!.x).toBe(90);
  } finally {
    cleanup();
    store.dispose();
  }
});

it("prioritizes vias/traces over components, and components over zones on click", async () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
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
  const doc: ProjectDoc = {
    schemaVersion: 1,
    name: "Priority",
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
          zones: [{ id: "zone1", layerId: "front", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }] }],
        },
      ],
    },
  };
  const store = createPlacementStore({ openProject: async () => ({ doc, assets: {}, path: "C:\\test.pcbre" }), save: vi.fn() });
  await store.openProject("C:\\test.pcbre");
  store.configureAutosave({ enabled: false, delayMs: 2000 });

  const selectedCopperCalls: (string | null)[] = [];
  const selectedCompCalls: string[] = [];

  const copper = {
    layer: () => "front",
    hitHandle: () => undefined,
    hitViaOrTrace: (p: { x: number; y: number }) => {
      // Via located at (50, 50) with radius 1
      if (Math.hypot(p.x - 50, p.y - 50) <= 1) return { id: "via1" };
      return undefined;
    },
    hitZone: (p: { x: number; y: number }) => {
      // Zone covers (0, 0) to (100, 100)
      if (p.x >= 0 && p.x <= 100 && p.y >= 0 && p.y <= 100) return { id: "zone1" };
      return undefined;
    },
    setSelected: (id: string | null) => selectedCopperCalls.push(id),
    draw: vi.fn(),
    down: vi.fn(),
    move: vi.fn(),
    cancelDrag: vi.fn(),
    drawing: () => false,
  } as unknown as CopperEditor;

  const components = {
    hit: (p: { x: number; y: number }) => {
      // Component covers (40, 40) to (60, 60)
      if (p.x >= 40 && p.x <= 60 && p.y >= 40 && p.y <= 60) return { id: "comp1", locked: false };
      return undefined;
    },
    setSelected: (id: string) => selectedCompCalls.push(id),
    placementActive: () => false,
    placementGeneration: () => 0,
    draw: vi.fn(),
    move: vi.fn(),
    cancelDrag: vi.fn(),
  } as unknown as NonNullable<Parameters<typeof VisualCanvas>[0]["components"]>;

  try {
    render(() => (
      <VisualCanvas
        store={store}
        copper={copper}
        components={components}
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

    // Click 1: At world (50, 50) -> canvas center (400, 300). All three coincide: via1, comp1, zone1.
    // Via takes top priority!
    fireEvent.pointerDown(canvas, { clientX: 400, clientY: 300, button: 0, pointerId: 1 });
    expect(selectedCopperCalls).toContain("via1");

    selectedCopperCalls.length = 0;
    selectedCompCalls.length = 0;

    // Click 2: At world (52, 50) -> screen (410, 300). Inside comp1 and zone1, but outside via1.
    // Component takes priority over zone!
    fireEvent.pointerDown(canvas, { clientX: 410, clientY: 300, button: 0, pointerId: 1 });
    expect(selectedCompCalls).toContain("comp1");
    expect(selectedCopperCalls).toContain(null); // clears copper selection

    selectedCopperCalls.length = 0;
    selectedCompCalls.length = 0;

    // Click 3: At world (10, 10) -> screen (200, 100). Inside zone1, but outside comp1 and via1.
    // Zone is selected!
    fireEvent.pointerDown(canvas, { clientX: 200, clientY: 100, button: 0, pointerId: 1 });
    expect(selectedCopperCalls).toContain("zone1");
    expect(selectedCompCalls).toContain(""); // clears component selection
  } finally {
    cleanup();
    store.dispose();
  }
});

it("reports multi-selection changes when Shift-clicking copper elements", async () => {
  const doc: ProjectDoc = {
    schemaVersion: 1,
    name: "Test",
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
          images: [],
          vias: [
            { id: "via1", x: 50, y: 50, diameter: 2, drill: 1 },
            { id: "via2", x: 60, y: 60, diameter: 2, drill: 1 },
          ],
          zones: [{ id: "zone1", layerId: "front", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }] }],
        },
      ],
    },
  };
  const store = createPlacementStore({ openProject: async () => ({ doc, assets: {}, path: "C:\\test.pcbre" }), save: vi.fn() });
  await store.openProject("C:\\test.pcbre");
  store.configureAutosave({ enabled: false, delayMs: 2000 });

  let latestSelection: { copperIds: string[]; componentIds: string[]; padIds: string[] } | undefined;

  const copper = {
    layer: () => "front",
    hitHandle: () => undefined,
    hitViaOrTrace: (p: { x: number; y: number }) => {
      if (Math.hypot(p.x - 50, p.y - 50) <= 2) return { id: "via1" };
      if (Math.hypot(p.x - 60, p.y - 60) <= 2) return { id: "via2" };
      return undefined;
    },
    hitZone: (p: { x: number; y: number }) => {
      if (p.x >= 0 && p.x <= 100 && p.y >= 0 && p.y <= 100) return { id: "zone1" };
      return undefined;
    },
    setSelected: vi.fn(),
    draw: vi.fn(),
    down: vi.fn(),
    move: vi.fn(),
    cancelDrag: vi.fn(),
    drawing: () => false,
  } as unknown as CopperEditor;

  try {
    render(() => (
      <VisualCanvas
        store={store}
        copper={copper}
        selected={null}
        select={() => {}}
        onSelectionChange={(sel) => { latestSelection = sel; }}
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

    // Click 1: Click via1 at world (50, 50) -> screen (50 + 30, 50 + 30) = (80, 80)
    fireEvent.pointerDown(canvas, { clientX: 80, clientY: 80, button: 0, pointerId: 1 });
    expect(latestSelection?.copperIds).toEqual(["via1"]);

    // Click 2: Shift-click via2 at world (60, 60) -> screen (60 + 30, 60 + 30) = (90, 90)
    fireEvent.pointerDown(canvas, { clientX: 90, clientY: 90, button: 0, shiftKey: true, pointerId: 1 });
    expect(latestSelection?.copperIds).toContain("via1");
    expect(latestSelection?.copperIds).toContain("via2");
    expect(latestSelection?.copperIds.length).toBe(2);

    // Click 3: Shift-click zone1 at world (10, 10) -> screen (10 + 30, 10 + 30) = (40, 40)
    fireEvent.pointerDown(canvas, { clientX: 40, clientY: 40, button: 0, shiftKey: true, pointerId: 1 });
    expect(latestSelection?.copperIds).toContain("via1");
    expect(latestSelection?.copperIds).toContain("via2");
    expect(latestSelection?.copperIds).toContain("zone1");
    expect(latestSelection?.copperIds.length).toBe(3);

    // Click 4: Shift-click via1 again at world (50, 50) -> screen (80, 80):
    // clicking an already-selected element toggles it back out instead of
    // being swallowed by the drag-intent path.
    fireEvent.pointerDown(canvas, { clientX: 80, clientY: 80, button: 0, shiftKey: true, pointerId: 1 });
    expect(latestSelection?.copperIds).toContain("via2");
    expect(latestSelection?.copperIds).toContain("zone1");
    expect(latestSelection?.copperIds).not.toContain("via1");
    expect(latestSelection?.copperIds.length).toBe(2);
  } finally {
    cleanup();
    store.dispose();
  }
});
