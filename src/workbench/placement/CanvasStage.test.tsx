import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@solidjs/testing-library";
import { CanvasStage } from "./CanvasStage";
import { hoverSummary } from "./hoverInfo";
import { createPlacementStore } from "./store";
import { SEED_TYPES, type ProjectDoc } from "./projectDoc";
import { bbox } from "./geometry";
import { boardToScreen, fitBounds, screenToBoard } from "./view";
import { UPRIGHT } from "./viewOrientation";

vi.mock("../../bridge/project", async (original) => ({
  ...await original<typeof import("../../bridge/project")>(),
  assetRead: vi.fn(async () => new ArrayBuffer(0)),
}));

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function setup() {
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 600, bottom: 400, width: 600, height: 400, toJSON: () => ({}) });
  const doc: ProjectDoc = {
    schemaVersion: 1, name: "Scene", createdAt: "2026-11-15T00:00:00Z", updatedAt: "2026-11-15T00:00:00Z", assets: {}, types: [...SEED_TYPES],
    boards: [
      { id: "a", name: "First", assetHash: "a".repeat(64), width: 100, height: 80 },
      { id: "b", name: "Second", assetHash: "b".repeat(64), width: 100, height: 80, sceneX: 200, sceneY: 0 },
    ],
    components: [{ id: "r1", boardId: "b", refdes: "R1", typeId: "resistor", status: "unknown", locked: false, shape: { rect: { x: 5, y: 5, w: 20, h: 20 } } }],
    mappingTabs: [{ id: "tab", name: "Board 1", boardIds: ["a", "b"] }], activeMappingTabId: "tab", activeBoardId: "a",
  };
  const store = createPlacementStore({ openProject: vi.fn(async () => ({ doc, assets: {}, path: "C:\\scene.pcbre" })) });
  store.configureAutosave({ enabled: false, delayMs: 2000 });
  await store.openProject("C:\\scene.pcbre");
  render(() => <CanvasStage store={store} onAddBoard={vi.fn()} />);
  const canvas = screen.getByRole("application");
  Object.defineProperty(canvas, "setPointerCapture", { configurable: true, value: vi.fn() });
  const pointer = (type: string, x: number, y: number) => fireEvent(canvas, new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 }));
  return { store, canvas, pointer };
}

it("moves an image once while markings remain selectable at their original scene position", async () => {
  const { store, pointer } = await setup();
  const update = vi.spyOn(store, "updateBoard");
  const shape = structuredClone(store.doc()!.components[0].shape);
  pointer("pointerdown", 520, 200);
  expect(store.activeBoard()?.id).toBe("b");
  expect(store.boardSelected()).toBe(true);
  pointer("pointermove", 560, 220);
  expect(update).not.toHaveBeenCalled();
  pointer("pointerup", 560, 220);
  expect(update).toHaveBeenCalledExactlyOnceWith("b", { sceneX: 220, sceneY: 10 });
  expect(store.doc()!.components[0].shape).toEqual(shape);
  expect(shape).toEqual({ rect: { x: 205, y: 5, w: 20, h: 20 } });
  store.updateBoard("b", { sceneX: 1000, sceneY: 1000 });
  pointer("pointerdown", 425, 145);
  expect(store.selectedId()).toBe("r1");
  pointer("pointerup", 425, 145);
});

it("cancels an image drag without committing a placement", async () => {
  const { store, pointer } = await setup();
  const update = vi.spyOn(store, "updateBoard");
  pointer("pointerdown", 520, 200);
  pointer("pointermove", 560, 220);
  pointer("pointercancel", 560, 220);
  expect(update).not.toHaveBeenCalled();
  expect(store.activeBoard()?.sceneX).toBe(200);
});

it("selects a component on another scene image without dragging that image", async () => {
  const { store, pointer } = await setup();
  const update = vi.spyOn(store, "updateBoard");
  pointer("pointerdown", 425, 145);
  expect(store.selectedId()).toBe("r1");
  pointer("pointerup", 425, 145);
  expect(update).not.toHaveBeenCalled();
});

it("shows hover cursors and publishes the hover summary to the status bar", async () => {
  const { canvas, pointer } = await setup();
  // The fitted view maps scene px 1:2 with offset (0,120): component r1
  // (scene 205..225 × 5..25) lands at screen (410..450 × 130..170).
  pointer("pointermove", 430, 150);
  expect(canvas.style.cursor).toBe("move");
  expect(hoverSummary()).toBe("R1 · Resistor");
  // An empty area of the first picture: unlocked picture → move + its name.
  pointer("pointermove", 100, 200);
  expect(canvas.style.cursor).toBe("move");
  expect(hoverSummary()).toBe("First");
  // Select the rect, then hover its east handle (scene 225,15 → 450,150).
  pointer("pointerdown", 425, 145);
  pointer("pointerup", 425, 145);
  pointer("pointermove", 450, 150);
  expect(canvas.getAttribute("style")).toContain("ew-resize");
  // Leaving the canvas resets the cursor and clears the summary.
  fireEvent.pointerLeave(canvas);
  expect(canvas.style.cursor).toBe("default");
  expect(hoverSummary()).toBeNull();
});

it("keeps a normal cursor over a locked backdrop image and the baseline off-target", async () => {
  const { store, canvas, pointer } = await setup();
  // Lock the picture under the empty area: hovering it keeps the default
  // cursor (a locked backdrop is passive, not forbidden), while its name
  // still surfaces as the summary.
  store.updateBoard("a", { locked: true });
  pointer("pointermove", 100, 200);
  expect(canvas.style.cursor).toBe("default");
  expect(hoverSummary()).toBe("First");
  // Off every target the Select baseline cursor returns.
  pointer("pointermove", 300, 30);
  expect(canvas.style.cursor).toBe("default");
  expect(hoverSummary()).toBeNull();
});

it("adds the ohm unit to a resistor's value in the hover summary and tooltip", async () => {
  const { store, pointer } = await setup();
  store.updateComponent("r1", { value: "4.7k" });
  pointer("pointermove", 430, 150);
  expect(hoverSummary()).toBe("R1 · Resistor · 4.7kΩ");
  expect(screen.getByRole("tooltip").textContent).toContain("4.7kΩ");
});

it("restores each mapping tab's zoom/pan when switching tabs back and forth", async () => {
  const { store } = await setup();
  const zoomed = { scale: 2.5, offsetX: -40, offsetY: -20, orientation: UPRIGHT };
  store.setView(zoomed); // the user zooms the fitted first tab
  store.addMappingTab(); // switch to a fresh (empty) tab
  const freshTab = store.activeMappingTab()!.id;
  // Returning must restore the zoomed view instead of refitting the scene.
  store.activateMappingTab("tab");
  expect(store.view()).toEqual(zoomed);
  // Another round trip through the empty tab leaves both views alone.
  store.activateMappingTab(freshTab);
  store.activateMappingTab("tab");
  expect(store.view()).toEqual(zoomed);
});

/** Two content-bearing tabs: visiting the other tab fits its scene and
 * writes a view (unlike an empty tab, whose fit early-returns), which is
 * exactly the switch that used to clobber the first tab's saved view. */
async function setupTwoTabs() {
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 600, bottom: 400, width: 600, height: 400, toJSON: () => ({}) });
  const doc: ProjectDoc = {
    schemaVersion: 1, name: "Two", createdAt: "2026-11-15T00:00:00Z", updatedAt: "2026-11-15T00:00:00Z", assets: {}, types: [...SEED_TYPES],
    boards: [
      { id: "a", name: "A board", assetHash: "a".repeat(64), width: 100, height: 80 },
      { id: "b", name: "B board", assetHash: "b".repeat(64), width: 100, height: 80, sceneX: 500, sceneY: 400 },
    ],
    components: [
      { id: "x1", boardId: "b", mappingTabId: "tB", coordinateSpace: "scene", refdes: "X1", typeId: "resistor", status: "unknown", locked: false, shape: { rect: { x: 900, y: 800, w: 20, h: 20 } } },
    ],
    mappingTabs: [
      { id: "tA", name: "Tab A", boardIds: ["a"] },
      { id: "tB", name: "Tab B", boardIds: ["b"] },
    ],
    activeMappingTabId: "tA", activeBoardId: "a",
  };
  const store = createPlacementStore({ openProject: vi.fn(async () => ({ doc, assets: {}, path: "C:\\two.pcbre" })) });
  store.configureAutosave({ enabled: false, delayMs: 2000 });
  await store.openProject("C:\\two.pcbre");
  render(() => <CanvasStage store={store} onAddBoard={vi.fn()} />);
  return { store };
}

it("keeps each tab's view across switches through a tab that fits fresh", async () => {
  const { store } = await setupTwoTabs();
  // The user zooms tab A, visits tab B (whose arrival fit writes a view)
  // and returns: A's zoom must survive the round trip.
  const zoomedA = { scale: 2, offsetX: -30, offsetY: -10, orientation: UPRIGHT };
  store.setView(zoomedA);
  store.activateMappingTab("tB");
  const viewOnB = store.view();
  expect(viewOnB).not.toEqual(zoomedA);
  store.activateMappingTab("tA");
  expect(store.view()).toEqual(zoomedA);
  // Tab B resumes its own view on the way back through.
  store.activateMappingTab("tB");
  expect(store.view()).toEqual(viewOnB);
});

it("keeps the zoomed tab's view through a cross-tab reveal that frames the component", async () => {
  const { store } = await setupTwoTabs();
  const zoomedA = { scale: 2, offsetX: -30, offsetY: -10, orientation: UPRIGHT };
  store.setView(zoomedA);
  // The Component list reveal: activate the component's tab, select it,
  // then frame it once the canvas reports a viewport (the rAF step).
  store.activateMappingTab("tB");
  store.setSelectedId("x1");
  const viewport = store.viewport();
  expect(viewport.width).toBeGreaterThan(0);
  store.setView(fitBounds(viewport, bbox(store.doc()!.components[0].shape), UPRIGHT, 4));
  // Copy the revealed component, then go back to the first tab: its zoomed
  // view must be exactly where the user left it.
  expect(store.copyComponent("x1")).toBe(true);
  store.activateMappingTab("tA");
  expect(store.view()).toEqual(zoomedA);
});

it("places a pasted copy as a ghost that commits on click and cancels on Escape", async () => {
  const { store, canvas, pointer } = await setup();
  expect(store.copyComponent("r1")).toBe(true);
  expect(store.armComponentPaste()).toBe(true);
  expect(store.pendingPlacement()).not.toBeNull();
  expect(store.doc()!.components).toHaveLength(1);
  // Clicking commits the ghost centered on the click point: screen (500,200)
  // is scene (250,40) in the fitted view, and r1's copy (center 215,15) is
  // translated by (35,25).
  pointer("pointermove", 500, 200);
  pointer("pointerdown", 500, 200);
  pointer("pointerup", 500, 200);
  expect(store.doc()!.components).toHaveLength(2);
  expect(store.pendingPlacement()).toBeNull();
  expect(store.selectedId()).toBe(store.doc()!.components[1].id);
  expect(store.doc()!.components[1].shape).toEqual({ rect: { x: 240, y: 30, w: 20, h: 20 } });
  // Escape drops a second armed ghost without committing anything.
  expect(store.copyComponent("r1")).toBe(true);
  expect(store.armComponentPaste()).toBe(true);
  fireEvent.keyDown(canvas, { key: "Escape" });
  expect(store.pendingPlacement()).toBeNull();
  expect(store.doc()!.components).toHaveLength(2);
});

it("undoes and redoes a committed image crop with canvas shortcuts", async () => {
  const { store, canvas, pointer } = await setup();
  store.setTool("crop");
  pointer("pointerdown", 20, 140);
  pointer("pointermove", 160, 240);
  pointer("pointerup", 160, 240);
  expect(store.cropDraft()).toEqual({ x: 10, y: 10, w: 70, h: 50 });
  store.applyCrop();
  expect(store.doc()!.boards[0].crop).toEqual({ x: 10, y: 10, w: 70, h: 50 });
  fireEvent.keyDown(canvas, { key: "z", ctrlKey: true });
  expect(store.doc()!.boards[0].crop).toBeUndefined();
  fireEvent.keyDown(canvas, { key: "Z", ctrlKey: true, shiftKey: true });
  expect(store.doc()!.boards[0].crop).toEqual({ x: 10, y: 10, w: 70, h: 50 });
});

it("keeps the crop chips on the pending crop while the view turns or zooms", async () => {
  const { store, canvas, pointer } = await setup();
  store.setTool("crop");
  pointer("pointerdown", 20, 140);
  pointer("pointermove", 160, 240);
  pointer("pointerup", 160, 240);
  expect(store.cropDraft()).toEqual({ x: 10, y: 10, w: 70, h: 50 });
  const chipsAt = () => {
    const chips = screen.getByTestId("crop-chips") as HTMLElement;
    return { left: parseFloat(chips.style.left), top: parseFloat(chips.style.top) };
  };
  // Upright, the pending rect (image 10,10 to 80,60) ends at screen (160,240).
  expect(chipsAt().left).toBeCloseTo(152);
  expect(chipsAt().top).toBeCloseTo(246);
  // A quarter turn clockwise: the whole scene was on screen, so it is re-fitted
  // to 4/3 with the pictures on their right edge. The rect's bottom-right as
  // seen on screen is now near (340, 106.7) - the chips follow.
  fireEvent.keyDown(canvas, { key: "R", shiftKey: true });
  expect(store.view().orientation).toEqual(TURNED);
  expect(store.view().scale).toBeCloseTo(4 / 3);
  expect(chipsAt().left).toBeCloseTo(332);
  expect(chipsAt().top).toBeCloseTo(112 + 2 / 3, 5);
  // So they do on zoom about the canvas centre (110%): the rect now spans
  // screen x 272.67..344 and ends at y 97.33.
  fireEvent.wheel(canvas, { deltaY: -100, clientX: 300, clientY: 200 });
  expect(store.view().scale).toBeCloseTo((4 / 3) * 1.1);
  expect(chipsAt().left).toBeCloseTo(336);
  expect(chipsAt().top).toBeCloseTo(103 + 1 / 3, 5);
});

it("draws and selects scene markings in an empty mapping tab", async () => {
  const { store, pointer } = await setup();
  store.addMappingTab();
  store.setView({ scale: 1, offsetX: 0, offsetY: 0, orientation: UPRIGHT });
  store.setTool("rect");
  pointer("pointerdown", 50, 60);
  pointer("pointermove", 120, 100);
  pointer("pointerup", 120, 100);
  const selected = store.selectedComponent();
  expect(selected?.shape).toEqual({ rect: { x: 50, y: 60, w: 70, h: 40 } });
  expect(selected?.coordinateSpace).toBe("scene");
  store.setSelectedId(null);
  pointer("pointerdown", 80, 80);
  expect(store.selectedId()).toBe(selected?.id);
});

it("draws a polygon across plain clicks: release keeps the draft, double-click commits", async () => {
  const { store, canvas, pointer } = await setup();
  store.addMappingTab();
  store.setView({ scale: 1, offsetX: 0, offsetY: 0, orientation: UPRIGHT });
  store.setTool("polygon");
  // The first click places the origin point; releasing the button must NOT
  // clear it (the rubber line stays until the polygon is closed).
  pointer("pointerdown", 50, 60);
  pointer("pointerup", 50, 60);
  // Later clicks keep extending the outline without holding the button.
  pointer("pointerdown", 120, 60);
  pointer("pointerup", 120, 60);
  pointer("pointerdown", 90, 120);
  pointer("pointerup", 90, 120);
  // Double-click closes and commits; the tool returns to Select.
  fireEvent.dblClick(canvas);
  const selected = store.selectedComponent();
  expect(selected?.shape).toEqual({
    polygon: { points: [{ x: 50, y: 60 }, { x: 120, y: 60 }, { x: 90, y: 120 }] },
  });
  expect(store.tool()).toBe("select");
});

it("closes a polygon by clicking back on its first vertex, zone-style", async () => {
  const { store, pointer } = await setup();
  store.addMappingTab();
  store.setView({ scale: 1, offsetX: 0, offsetY: 0, orientation: UPRIGHT });
  store.setTool("polygon");
  pointer("pointerdown", 50, 60);
  pointer("pointerup", 50, 60);
  pointer("pointerdown", 120, 60);
  pointer("pointerup", 120, 60);
  pointer("pointerdown", 90, 120);
  pointer("pointerup", 90, 120);
  // Clicking back onto the start point (within the screen-px tolerance)
  // commits the ring without a double-click or Enter.
  pointer("pointerdown", 52, 58);
  pointer("pointerup", 52, 58);
  const selected = store.selectedComponent();
  expect(selected?.shape).toEqual({
    polygon: { points: [{ x: 50, y: 60 }, { x: 120, y: 60 }, { x: 90, y: 120 }] },
  });
  expect(store.tool()).toBe("select");
});

it("rotates a selected marking with R and the paste ghost before placing", async () => {
  const { store, canvas, pointer } = await setup();
  const plate = store.addComponent({ boardId: "b", typeId: "ic", shape: { rect: { x: 200, y: 0, w: 20, h: 10 } }, refdes: "P1" });
  // With a selection, R rotates it 90° clockwise about its own center.
  store.setSelectedId(plate);
  fireEvent.keyDown(canvas, { key: "r" });
  expect(store.doc()!.components.find((component) => component.id === plate)!.shape).toEqual({
    rect: { x: 205, y: -5, w: 10, h: 20 },
  });
  // Without a selection R keeps its rect-tool shortcut.
  store.setSelectedId(null);
  fireEvent.keyDown(canvas, { key: "r" });
  expect(store.tool()).toBe("rect");
  store.setTool("select");
  // The pending paste ghost rotates with R and commits the turned shape.
  const plate2 = store.addComponent({ boardId: "b", typeId: "ic", shape: { rect: { x: 300, y: 0, w: 20, h: 10 } }, refdes: "P2" });
  expect(store.copyComponent(plate2)).toBe(true);
  expect(store.armComponentPaste()).toBe(true);
  fireEvent.keyDown(canvas, { key: "r" });
  expect(store.pendingPlacement()!.shape).toEqual({ rect: { x: 305, y: -5, w: 10, h: 20 } });
  pointer("pointerdown", 500, 200);
  pointer("pointerup", 500, 200);
  const copy = store.doc()!.components.at(-1)!;
  // The rotated center (310,5) lands on the click point, scene (250,40).
  expect(copy.shape).toEqual({ rect: { x: 245, y: 30, w: 10, h: 20 } });
});

// ---------------------------------------------------------------------------
// Escape discards whatever is in progress and lands on the Select tool
// (mirroring the commit path, which also returns to Select after adding).
// ---------------------------------------------------------------------------

it("Escape discards an in-progress shape and returns to the Select tool", async () => {
  const { store, canvas, pointer } = await setup();
  store.setTool("rect");
  pointer("pointerdown", 50, 60);
  pointer("pointermove", 120, 100);
  fireEvent.keyDown(canvas, { key: "Escape" });
  expect(store.tool()).toBe("select");
  // Releasing the abandoned gesture commits nothing.
  pointer("pointerup", 120, 100);
  expect(store.doc()!.components).toHaveLength(1);
  expect(store.selectedId()).toBeNull();
});

it("Escape discards a polygon draft and returns to the Select tool", async () => {
  const { store, canvas, pointer } = await setup();
  store.addMappingTab();
  store.setView({ scale: 1, offsetX: 0, offsetY: 0, orientation: UPRIGHT });
  store.setTool("polygon");
  pointer("pointerdown", 50, 60);
  pointer("pointerup", 50, 60);
  pointer("pointerdown", 120, 60);
  pointer("pointerup", 120, 60);
  fireEvent.keyDown(canvas, { key: "Escape" });
  expect(store.tool()).toBe("select");
  // The dead draft takes no further points or commits.
  pointer("pointerdown", 90, 120);
  pointer("pointerup", 90, 120);
  expect(store.doc()!.components).toHaveLength(1);
});

it("Escape cancels a crop draft and returns to the Select tool", async () => {
  const { store, canvas, pointer } = await setup();
  store.setTool("crop");
  pointer("pointerdown", 20, 140);
  pointer("pointermove", 160, 240);
  pointer("pointerup", 160, 240);
  expect(store.cropDraft()).toEqual({ x: 10, y: 10, w: 70, h: 50 });
  fireEvent.keyDown(canvas, { key: "Escape" });
  expect(store.cropDraft()).toBeNull();
  expect(store.tool()).toBe("select");
});

it("Escape cancels the paste ghost and returns to the Select tool", async () => {
  const { store, canvas } = await setup();
  store.setTool("rect");
  expect(store.copyComponent("r1")).toBe(true);
  expect(store.armComponentPaste()).toBe(true);
  fireEvent.keyDown(canvas, { key: "Escape" });
  expect(store.pendingPlacement()).toBeNull();
  expect(store.tool()).toBe("select");
});

it("Escape with a tool and no gesture returns to Select; Select only clears the selection", async () => {
  const { store, canvas } = await setup();
  store.setTool("ellipse");
  fireEvent.keyDown(canvas, { key: "Escape" });
  expect(store.tool()).toBe("select");
  // The select tool keeps its own Escape: clear the selection, tool stays.
  store.setSelectedId("r1");
  fireEvent.keyDown(canvas, { key: "Escape" });
  expect(store.selectedId()).toBeNull();
  expect(store.tool()).toBe("select");
});

// ---------------------------------------------------------------------------
// Resize anti-flicker: the ResizeObserver callback must repaint synchronously
// (before the browser paints), and a no-op tick must neither clear the bitmap
// nor touch any signal.
// ---------------------------------------------------------------------------

/** Minimal ResizeObserver double: keeps the callback and the observed targets
 * so a test can fire resize ticks manually with synthetic entries. */
class ResizeObserverStub {
  readonly observed: Element[] = [];
  constructor(readonly callback: (entries: ResizeObserverEntry[]) => void) {
    observerStubs.push(this);
  }
  observe(target: Element): void { this.observed.push(target); }
  unobserve(): void {}
  disconnect(): void {}
}
const observerStubs: ResizeObserverStub[] = [];

/** Records every 2D-context call and property write: jsdom has no canvas
 * rasterizer, so "was it painted?" becomes "were ops recorded?". */
function recordingContext(): { ctx: CanvasRenderingContext2D; ops: { op: string; args: unknown[] }[] } {
  const ops: { op: string; args: unknown[] }[] = [];
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (_target, property) => {
      if (typeof property !== "string") return undefined;
      return (...args: unknown[]) => { ops.push({ op: property, args }); };
    },
    set: (target, property, value) => {
      target[property as string] = value;
      ops.push({ op: property as string, args: [value] });
      return true;
    },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, ops };
}

/** A spec-shaped observer entry; device defaults to an EMPTY device-pixel box
 * (allowed per spec) so the css × dpr fallback path is exercised. */
const roEntry = (
  width: number,
  height: number,
  device: ReadonlyArray<{ inlineSize: number; blockSize: number }> = [],
): ResizeObserverEntry => ({
  target: document.createElement("div"),
  contentRect: new DOMRect(0, 0, width, height),
  borderBoxSize: [],
  contentBoxSize: [],
  devicePixelContentBoxSize: device,
});

const domRect = (width: number, height: number) =>
  ({ x: 0, y: 0, left: 0, top: 0, right: width, bottom: height, width, height, toJSON: () => ({}) });

/** The shared setup() stays untouched; this variant layers a controllable
 * ResizeObserver, a never-firing rAF, and a recording context on top of it. */
async function setupResize() {
  observerStubs.length = 0;
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  const base = await setup();
  const { ctx, ops } = recordingContext();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx);
  const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
  rect.mockReturnValue(domRect(600, 400));
  return {
    ...base,
    canvas: base.canvas as HTMLCanvasElement,
    observer: observerStubs[observerStubs.length - 1]!,
    ops,
    hostSize: (width: number, height: number) => rect.mockReturnValue(domRect(width, height)),
  };
}

it("repaints synchronously inside the ResizeObserver callback without waiting for a frame", async () => {
  const { canvas, observer, ops, hostSize } = await setupResize();
  expect(canvas.width).toBe(600);
  expect(canvas.height).toBe(400);
  ops.length = 0;
  hostSize(800, 500);
  observer.callback([roEntry(800, 500)]);
  // The backing store moved and the full scene was repainted during the
  // callback itself - rAF never fires in this test, so nothing else could
  // have painted these ops.
  expect(canvas.width).toBe(800);
  expect(canvas.height).toBe(500);
  const cleared = ops.findIndex((op) => op.op === "clearRect");
  expect(cleared).toBeGreaterThanOrEqual(0);
  expect(ops[cleared].args).toEqual([0, 0, 800, 500]);
  expect(ops.length).toBeGreaterThan(cleared + 1);
});

it("skips every write, signal, and repaint on an unchanged resize tick", async () => {
  const { store, canvas, observer, ops } = await setupResize();
  const setViewport = vi.spyOn(store, "setViewport");
  // Instance-level setter spy: reassigning canvas.width (even to the same
  // value) clears the bitmap, so an unchanged tick must not write at all.
  let widthWrites = 0;
  let backingWidth = canvas.width;
  Object.defineProperty(canvas, "width", {
    configurable: true,
    get: () => backingWidth,
    set: (value: number) => { widthWrites++; backingWidth = value; },
  });
  ops.length = 0;
  observer.callback([roEntry(600, 400)]);
  expect(widthWrites).toBe(0);
  expect(canvas.width).toBe(600);
  expect(ops).toEqual([]);
  expect(setViewport).not.toHaveBeenCalled();
});

it("prefers the device-pixel content box and falls back to css × dpr on an empty one", async () => {
  const { canvas, observer } = await setupResize();
  observer.callback([roEntry(600, 400, [{ inlineSize: 1200, blockSize: 800 }])]);
  expect(canvas.width).toBe(1200);
  expect(canvas.height).toBe(800);
  // An empty device box (per-spec) falls back to the CSS size × dpr.
  observer.callback([roEntry(600, 400)]);
  expect(canvas.width).toBe(600);
  expect(canvas.height).toBe(400);
});

it("ignores component clicks and hover when components are hidden", async () => {
  const { store, pointer } = await setup();
  // With components visible, clicking on R1 selects it
  pointer("pointerdown", 425, 145);
  pointer("pointerup", 425, 145);
  expect(store.selectedId()).toBe("r1");

  // Hide components
  store.setShowComponents(false);
  expect(store.selectedId()).toBeNull();

  // Clicking same location now hits board, not the hidden component
  pointer("pointerdown", 425, 145);
  pointer("pointerup", 425, 145);
  expect(store.selectedId()).toBeNull();
  expect(store.boardSelected()).toBe(true);
});

it("rotates a marking 90 degrees from the context menu and undoes it", async () => {
  const { store, canvas } = await setup();
  // Make the marking non-square so the turn is observable: scene rect
  // 205..235 x 5..15 (center 220,10), screen x 410..470, y 130..150.
  store.updateComponent("r1", { shape: { rect: { x: 205, y: 5, w: 30, h: 10 } } });
  fireEvent.contextMenu(canvas, { clientX: 430, clientY: 140 });
  const cw = screen.getByRole("menuitem", { name: "Rotate 90° CW" }) as HTMLButtonElement;
  const ccw = screen.getByRole("menuitem", { name: "Rotate 90° CCW" }) as HTMLButtonElement;
  expect(cw.disabled).toBe(false);
  expect(ccw.disabled).toBe(false);
  fireEvent.click(cw);
  // Center preserved, extents swapped.
  expect(store.doc()!.components[0].shape).toEqual({ rect: { x: 215, y: -5, w: 10, h: 30 } });
  expect(store.doc()!.components[0].refdes).toBe("R1");
  // One undo entry restores the pre-rotation shape.
  fireEvent.keyDown(canvas, { key: "z", ctrlKey: true });
  expect(store.doc()!.components[0].shape).toEqual({ rect: { x: 205, y: 5, w: 30, h: 10 } });
});

it("disables rotation for a locked marking with a reason", async () => {
  const { store, canvas } = await setup();
  store.updateComponent("r1", { locked: true });
  const shape = structuredClone(store.doc()!.components[0].shape);
  fireEvent.contextMenu(canvas, { clientX: 430, clientY: 140 });
  const cw = screen.getByRole("menuitem", { name: "Rotate 90° CW" }) as HTMLButtonElement;
  const ccw = screen.getByRole("menuitem", { name: "Rotate 90° CCW" }) as HTMLButtonElement;
  expect(cw.disabled).toBe(true);
  expect(cw.title).toBe("Component is locked");
  expect(ccw.disabled).toBe(true);
  expect(ccw.title).toBe("Component is locked");
  fireEvent.click(cw);
  expect(store.doc()!.components[0].shape).toEqual(shape);
});

// ---------------------------------------------------------------------------
// Multi-selection (shift-click / shift-drag rubber band) and the Align menu.
// ---------------------------------------------------------------------------

/** Shift-held pointer helpers on top of setup()'s plain MouseEvent factory. */
function shiftPointerFactory(canvas: HTMLElement) {
  return (type: string, x: number, y: number) =>
    fireEvent(canvas, new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0, shiftKey: true }));
}

it("builds an ordered multi-selection with shift-click and moves the group", async () => {
  const { store, canvas, pointer } = await setup();
  const shiftPointer = shiftPointerFactory(canvas);
  // A second marking at scene (240..260 x 5..25) ? screen (480..520 x 130..170).
  const r2 = store.addComponent({ boardId: "b", typeId: "ic", shape: { rect: { x: 240, y: 5, w: 20, h: 20 } }, refdes: "R2" });
  // Plain click selects the reference; shift-click appends in click order.
  pointer("pointerdown", 430, 150);
  pointer("pointerup", 430, 150);
  expect(store.selectedIds()).toEqual(["r1"]);
  shiftPointer("pointerdown", 500, 150);
  shiftPointer("pointerup", 500, 150);
  expect(store.selectedIds()).toEqual(["r1", r2]);
  // Dragging a member (plain press) moves the WHOLE group as one gesture.
  pointer("pointerdown", 500, 150);
  pointer("pointermove", 520, 170);
  pointer("pointerup", 520, 170);
  expect(store.doc()!.components.find((component) => component.id === "r1")!.shape).toEqual({
    rect: { x: 215, y: 15, w: 20, h: 20 },
  });
  expect(store.doc()!.components.find((component) => component.id === r2)!.shape).toEqual({
    rect: { x: 250, y: 15, w: 20, h: 20 },
  });
  store.undo();
  expect(store.doc()!.components.find((component) => component.id === r2)!.shape).toEqual({
    rect: { x: 240, y: 5, w: 20, h: 20 },
  });
});

it("rubber-band adds every intersecting marking to the selection", async () => {
  const { store, canvas } = await setup();
  const shiftPointer = shiftPointerFactory(canvas);
  const r2 = store.addComponent({ boardId: "b", typeId: "ic", shape: { rect: { x: 240, y: 5, w: 20, h: 20 } }, refdes: "R2" });
  // Shift-drag over the picture (never the markings): band scene (175..260 x 10..40)
  // catches r1 (205..225 x 5..25) and r2 (240..260 x 5..25).
  shiftPointer("pointerdown", 350, 140);
  shiftPointer("pointermove", 520, 200);
  shiftPointer("pointerup", 520, 200);
  expect(store.selectedIds()).toEqual(["r1", r2]);
  // Shift over pictures/empty space never selects the board picture.
  expect(store.boardSelected()).toBe(false);
});

it("right-clicking a member of the multi-selection offers Align ? Vertical ? Left", async () => {
  const { store, canvas } = await setup();
  const r2 = store.addComponent({ boardId: "b", typeId: "ic", shape: { rect: { x: 240, y: 5, w: 20, h: 20 } }, refdes: "R2" });
  store.setSelectedId("r1");
  store.toggleSelected(r2);
  // Right-click ON r1 (a selected member): selection menu with Align.
  fireEvent.contextMenu(canvas, { clientX: 430, clientY: 140 });
  const align = screen.getByRole("menuitem", { name: "Align" }) as HTMLButtonElement;
  expect(align.disabled).toBe(false);
  fireEvent.click(align);
  fireEvent.click(screen.getByRole("menuitem", { name: "Vertical" }) as HTMLButtonElement);
  // U2 lands with its left edge on the reference's left edge (scene x=205).
  fireEvent.click(screen.getByRole("menuitem", { name: "Left" }));
  expect(store.doc()!.components.find((component) => component.id === r2)!.shape).toEqual({
    rect: { x: 205, y: 5, w: 20, h: 20 },
  });
  expect(store.doc()!.components.find((component) => component.id === "r1")!.shape).toEqual({
    rect: { x: 205, y: 5, w: 20, h: 20 },
  });
  // The menu closes after the leaf action.
  expect(screen.queryByRole("menu", { name: "Canvas actions" })).toBeNull();
  // One undo step restores the aligned shapes.
  fireEvent.keyDown(canvas, { key: "z", ctrlKey: true });
  expect(store.doc()!.components.find((component) => component.id === r2)!.shape).toEqual({
    rect: { x: 240, y: 5, w: 20, h: 20 },
  });
});

it("right-clicking a member of the multi-selection offers Match size ? Both", async () => {
  const { store, canvas } = await setup();
  // A smaller rect beside r1: scene (240..252 x 5..13).
  const r2 = store.addComponent({ boardId: "b", typeId: "ic", shape: { rect: { x: 240, y: 5, w: 12, h: 8 } }, refdes: "R2" });
  store.setSelectedId("r1");
  store.toggleSelected(r2);
  fireEvent.contextMenu(canvas, { clientX: 430, clientY: 140 });
  const match = screen.getByRole("menuitem", { name: "Match size" }) as HTMLButtonElement;
  expect(match.disabled).toBe(false);
  fireEvent.click(match);
  // Both: R2 takes r1's 20x20 around its own center (246, 9).
  fireEvent.click(screen.getByRole("menuitem", { name: "Both" }));
  expect(store.doc()!.components.find((component) => component.id === r2)!.shape).toEqual({
    rect: { x: 236, y: -1, w: 20, h: 20 },
  });
  // The reference never resizes.
  expect(store.doc()!.components.find((component) => component.id === "r1")!.shape).toEqual({
    rect: { x: 205, y: 5, w: 20, h: 20 },
  });
  // The menu closes after the leaf action; one undo restores R2's size.
  expect(screen.queryByRole("menu", { name: "Canvas actions" })).toBeNull();
  fireEvent.keyDown(canvas, { key: "z", ctrlKey: true });
  expect(store.doc()!.components.find((component) => component.id === r2)!.shape).toEqual({
    rect: { x: 240, y: 5, w: 12, h: 8 },
  });
});

it("Match size can copy a single extent: Width keeps each member's height", async () => {
  const { store, canvas } = await setup();
  const r2 = store.addComponent({ boardId: "b", typeId: "ic", shape: { rect: { x: 240, y: 5, w: 12, h: 8 } }, refdes: "R2" });
  store.setSelectedId("r1");
  store.toggleSelected(r2);
  fireEvent.contextMenu(canvas, { clientX: 430, clientY: 140 });
  fireEvent.click(screen.getByRole("menuitem", { name: "Match size" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Width" }));
  // R2 takes r1's width 20 but keeps its height 8 and center y=9.
  expect(store.doc()!.components.find((component) => component.id === r2)!.shape).toEqual({
    rect: { x: 236, y: 5, w: 20, h: 8 },
  });
});

it("disables Match size for polygons, mixed shape kinds, and all-locked selections", async () => {
  const { store, canvas } = await setup();
  const poly = store.addComponent({ boardId: "b", typeId: "ic", shape: { polygon: { points: [{ x: 240, y: 5 }, { x: 260, y: 5 }, { x: 250, y: 25 }] } }, refdes: "P1" });
  const ellipse = store.addComponent({ boardId: "b", typeId: "ic", shape: { ellipse: { cx: 280, cy: 15, rx: 8, ry: 8 } }, refdes: "E1" });
  const rect = store.addComponent({ boardId: "b", typeId: "ic", shape: { rect: { x: 240, y: 5, w: 12, h: 8 } }, refdes: "R2" });
  const openMatch = (title: string) => {
    const item = screen.getByRole("menuitem", { name: "Match size" }) as HTMLButtonElement;
    expect(item.disabled).toBe(true);
    expect(item.title).toBe(title);
    // Clicking the disabled item never mutates the document.
    const snapshot = store.doc();
    fireEvent.click(item);
    expect(store.doc()).toBe(snapshot);
  };
  // A polygon anywhere in the selection blocks matching.
  store.setSelectedId("r1");
  store.toggleSelected(poly);
  fireEvent.contextMenu(canvas, { clientX: 430, clientY: 140 });
  openMatch("Polygons cannot match sizes");
  // Rects and ellipses never mix.
  store.setSelectedId("r1");
  store.toggleSelected(ellipse);
  fireEvent.contextMenu(canvas, { clientX: 430, clientY: 140 });
  openMatch("Selection mixes rectangles and ellipses");
  // Two rects, but the only other member is locked.
  store.updateComponent(rect, { locked: true });
  store.setSelectedId("r1");
  store.toggleSelected(rect);
  fireEvent.contextMenu(canvas, { clientX: 430, clientY: 140 });
  openMatch("No unlocked elements to resize");
});

it("Delete removes every unlocked selected marking in one undo step", async () => {
  const { store, canvas, pointer } = await setup();
  const shiftPointer = shiftPointerFactory(canvas);
  const r2 = store.addComponent({ boardId: "b", typeId: "ic", shape: { rect: { x: 240, y: 5, w: 20, h: 20 } }, refdes: "R2" });
  pointer("pointerdown", 430, 150);
  pointer("pointerup", 430, 150);
  shiftPointer("pointerdown", 500, 150);
  shiftPointer("pointerup", 500, 150);
  expect(store.selectedIds()).toEqual(["r1", r2]);
  fireEvent.keyDown(canvas, { key: "Delete" });
  expect(store.doc()!.components).toHaveLength(0);
  expect(store.selectedIds()).toEqual([]);
  store.undo();
  expect(store.doc()!.components).toHaveLength(2);
});

// ---------------------------------------------------------------------------
// View orientation (docs/decisions/0016-board-mapping-view-orientation.md):
// the whole tab turns or flips for viewing. Pictures, markings and the
// pointer all share the scene, so only the view changes.
// ---------------------------------------------------------------------------

/** One quarter turn clockwise, not mirrored: screen = (−y, x)·scale + offset. */
const TURNED = { turns: 1, mirrored: false } as const;

it("turns the view with Shift+R/L/H/V without touching the document, the undo history or saving", async () => {
  const { store, canvas } = await setup();
  const before = structuredClone(store.doc());
  const turn = (key: string) => fireEvent.keyDown(canvas, { key, shiftKey: true });
  turn("R");
  expect(store.view().orientation).toEqual({ turns: 1, mirrored: false });
  turn("R");
  expect(store.view().orientation).toEqual({ turns: 2, mirrored: false });
  turn("L");
  expect(store.view().orientation).toEqual({ turns: 1, mirrored: false });
  turn("H");
  expect(store.view().orientation).toEqual({ turns: 1, mirrored: true });
  // A vertical flip is a mirror plus a half turn.
  turn("V");
  expect(store.view().orientation).toEqual({ turns: 3, mirrored: false });
  turn("R");
  expect(store.view().orientation).toEqual(UPRIGHT);
  // Plain keys keep their tool shortcuts.
  fireEvent.keyDown(canvas, { key: "h" });
  expect(store.tool()).toBe("pan");
  expect(store.view().orientation).toEqual(UPRIGHT);
  expect(store.doc()).toEqual(before);
  expect(store.canUndo()).toBe(false);
  expect(store.saveState()).toBe("idle");
});

it("ignores the view keys while a drag, a pan, a crop or a picture move is in progress", async () => {
  const { store, canvas, pointer } = await setup();
  const update = vi.spyOn(store, "updateBoard");
  const hold = (key: string) => fireEvent.keyDown(canvas, { key, shiftKey: true });
  // A rectangle drag in progress.
  store.setTool("rect");
  pointer("pointerdown", 100, 100);
  pointer("pointermove", 200, 150);
  hold("R");
  expect(store.view().orientation).toEqual(UPRIGHT);
  fireEvent.keyDown(canvas, { key: "Escape" });
  pointer("pointerup", 200, 150);
  expect(store.doc()!.components).toHaveLength(1);
  // A picture move in progress (the pointer is held on an unlocked picture).
  store.setTool("select");
  pointer("pointerdown", 520, 200);
  pointer("pointermove", 540, 200);
  hold("H");
  expect(store.view().orientation).toEqual(UPRIGHT);
  pointer("pointerup", 540, 200);
  expect(update).toHaveBeenCalledExactlyOnceWith("b", { sceneX: 210, sceneY: 0 });
  // A crop drag in progress.
  store.setTool("crop");
  pointer("pointerdown", 100, 200);
  pointer("pointermove", 160, 240);
  hold("L");
  expect(store.view().orientation).toEqual(UPRIGHT);
  pointer("pointerup", 160, 240);
  expect(store.cropDraft()).toEqual({ x: 50, y: 40, w: 30, h: 20 });
  // A pan drag in progress (Space held): its draft keeps the view it started
  // in. Shift+V is the view's alone, so it never switches to the Select tool.
  const before = store.view();
  fireEvent.keyDown(canvas, { key: " " });
  pointer("pointerdown", 300, 30);
  pointer("pointermove", 320, 40);
  hold("V");
  expect(store.view().orientation).toEqual(UPRIGHT);
  expect(store.tool()).toBe("crop");
  pointer("pointerup", 320, 40);
  fireEvent.keyUp(canvas, { key: " " });
  expect(store.view()).toEqual({ ...before, offsetX: before.offsetX + 20, offsetY: before.offsetY + 10 });
  // With no gesture in progress the same key turns the view.
  hold("V");
  expect(store.view().orientation).toEqual({ turns: 2, mirrored: true });
});

it("lets the view turn between the clicks of a polygon draft", async () => {
  const { store, canvas, pointer } = await setup();
  store.addMappingTab();
  store.setView({ scale: 1, offsetX: 0, offsetY: 0, orientation: UPRIGHT });
  store.setTool("polygon");
  pointer("pointerdown", 50, 60);
  pointer("pointerup", 50, 60);
  fireEvent.keyDown(canvas, { key: "R", shiftKey: true });
  expect(store.view().orientation).toEqual(TURNED);
  // The view also pivots about the canvas centre (300,200), to offset
  // (500,−100): the next clicks land where the pointer is, not where they
  // would upright.
  const second = screenToBoard(store.view(), { x: 200, y: 100 });
  const third = screenToBoard(store.view(), { x: 240, y: 150 });
  expect(second).toEqual({ x: 200, y: 300 });
  expect(third).toEqual({ x: 250, y: 260 });
  pointer("pointerdown", 200, 100);
  pointer("pointerup", 200, 100);
  pointer("pointerdown", 240, 150);
  pointer("pointerup", 240, 150);
  fireEvent.dblClick(canvas);
  expect(store.selectedComponent()?.shape).toEqual({
    polygon: { points: [{ x: 50, y: 60 }, second, third] },
  });
});

it("draws a marking where the pointer is in a turned view", async () => {
  const { store, pointer } = await setup();
  store.addMappingTab();
  store.setView({ scale: 1, offsetX: 0, offsetY: 0, orientation: TURNED });
  store.setTool("rect");
  // Screen (300,100) is scene (100,−300); screen (400,160) is scene (160,−400).
  pointer("pointerdown", 300, 100);
  pointer("pointermove", 400, 160);
  pointer("pointerup", 400, 160);
  expect(store.selectedComponent()?.shape).toEqual({ rect: { x: 100, y: -400, w: 60, h: 100 } });
});

it("markings follow the pointer when dragged in a mirrored view", async () => {
  const { store, pointer } = await setup();
  store.addMappingTab();
  // Mirrored left/right: screen x = 400 − scene x.
  store.setView({ scale: 1, offsetX: 400, offsetY: 0, orientation: { turns: 0, mirrored: true } });
  store.setTool("rect");
  pointer("pointerdown", 250, 100);
  pointer("pointermove", 200, 60);
  pointer("pointerup", 200, 60);
  expect(store.selectedComponent()?.shape).toEqual({ rect: { x: 150, y: 60, w: 50, h: 40 } });
  // Drag the selected marking 30 px right and 20 px down ON SCREEN…
  pointer("pointerdown", 225, 80);
  pointer("pointermove", 255, 100);
  pointer("pointerup", 255, 100);
  // …which is 30 px LEFT and 20 px down in the scene.
  expect(store.selectedComponent()?.shape).toEqual({ rect: { x: 120, y: 80, w: 50, h: 40 } });
});

it("pictures follow the pointer when dragged in a turned view", async () => {
  const { store, pointer } = await setup();
  const update = vi.spyOn(store, "updateBoard");
  // The second picture (scene 200..300 × 0..80) is drawn at screen 220..380 × 100..300.
  store.setView({ scale: 2, offsetX: 380, offsetY: -300, orientation: TURNED });
  // Its middle, scene (250,40), away from the marking r1.
  pointer("pointerdown", 300, 200);
  expect(store.boardSelected()).toBe(true);
  // 30 px right and 10 px up on screen is (at 2×) 15 px up and 5 px left in
  // the scene: the picture follows the pointer.
  pointer("pointermove", 330, 190);
  pointer("pointerup", 330, 190);
  expect(update).toHaveBeenCalledExactlyOnceWith("b", { sceneX: 195, sceneY: -15 });
});

it("arrow keys move the selection in the on-screen arrow direction", async () => {
  const { store, canvas, pointer } = await setup();
  // Turned: screen right is scene up, screen down is scene right.
  store.setView({ scale: 2, offsetX: 380, offsetY: -300, orientation: TURNED });
  // r1 (scene 205..225 × 5..25) is drawn at screen 330..370 × 110..150.
  pointer("pointerdown", 350, 130);
  pointer("pointerup", 350, 130);
  expect(store.selectedId()).toBe("r1");
  fireEvent.keyDown(canvas, { key: "ArrowRight" });
  expect(store.selectedComponent()?.shape).toEqual({ rect: { x: 205, y: 4, w: 20, h: 20 } });
  fireEvent.keyDown(canvas, { key: "ArrowDown" });
  expect(store.selectedComponent()?.shape).toEqual({ rect: { x: 206, y: 4, w: 20, h: 20 } });
  fireEvent.keyDown(canvas, { key: "ArrowUp", shiftKey: true });
  expect(store.selectedComponent()?.shape).toEqual({ rect: { x: 196, y: 4, w: 20, h: 20 } });
});

it("shows each resize handle's direction as it appears on screen", async () => {
  const { store, canvas, pointer } = await setup();
  const TURNED_VIEW = { scale: 2, offsetX: 380, offsetY: -300, orientation: TURNED };
  store.setView(TURNED_VIEW);
  pointer("pointerdown", 350, 130);
  pointer("pointerup", 350, 130);
  const hover = (point: { x: number; y: number }) => {
    const onScreen = boardToScreen(store.view(), point);
    pointer("pointermove", onScreen.x, onScreen.y);
    return canvas.getAttribute("style") ?? "";
  };
  // r1's east handle lies along the BOTTOM of the marking in this view…
  expect(hover({ x: 225, y: 15 })).toContain("ns-resize");
  // …its north handle along the RIGHT…
  expect(hover({ x: 215, y: 5 })).toContain("ew-resize");
  // …and its north-east corner at the bottom-right (nw-se diagonal).
  expect(hover({ x: 225, y: 5 })).toContain("nwse-resize");
  // Mirroring swaps the diagonals: the same corner is now at the bottom-left.
  store.turnView("flipHorizontal");
  expect(store.view().scale).toBe(TURNED_VIEW.scale);
  expect(hover({ x: 225, y: 15 })).toContain("ns-resize");
  expect(hover({ x: 225, y: 5 })).toContain("nesw-resize");
});

it("rubber-bands the markings enclosed on screen in a turned view", async () => {
  const { store, canvas } = await setup();
  const shiftPointer = shiftPointerFactory(canvas);
  const r2 = store.addComponent({ boardId: "b", typeId: "ic", shape: { rect: { x: 240, y: 5, w: 20, h: 20 } }, refdes: "R2" });
  store.setView({ scale: 2, offsetX: 380, offsetY: -300, orientation: TURNED });
  // r1 is drawn at screen 330..370 × 110..150 and r2 at 330..370 × 180..220.
  // A Shift-drag band on screen from (320,100) to (380,230) takes in both…
  shiftPointer("pointerdown", 320, 100);
  shiftPointer("pointermove", 380, 230);
  shiftPointer("pointerup", 380, 230);
  // …as the user sees them, wherever the band's corners land in the scene.
  expect([...store.selectedIds()].sort()).toEqual([r2, "r1"].sort());
  expect(store.boardSelected()).toBe(false);
});

it("places a pasted copy where the pointer is in a turned view", async () => {
  const { store, pointer } = await setup();
  store.setView({ scale: 2, offsetX: 380, offsetY: -300, orientation: TURNED });
  expect(store.copyComponent("r1")).toBe(true);
  expect(store.armComponentPaste()).toBe(true);
  // Screen (300,200) is scene (250,40): r1's copy (center 215,15) moves by (35,25).
  pointer("pointermove", 300, 200);
  pointer("pointerdown", 300, 200);
  pointer("pointerup", 300, 200);
  expect(store.pendingPlacement()).toBeNull();
  expect(store.doc()!.components.at(-1)!.shape).toEqual({ rect: { x: 240, y: 30, w: 20, h: 20 } });
});

it("follows the turning rule: same zoom about the centre, zooming out only to keep a whole scene whole", async () => {
  const { store, canvas } = await setup();
  const viewport = store.viewport();
  const middle = { x: viewport.width / 2, y: viewport.height / 2 };
  // Fitted: the 300×80 scene is wholly on screen. Turned 90° it would be
  // 80 wide and 300 tall, so the view zooms out just enough to keep it whole.
  fireEvent.keyDown(canvas, { key: "0" });
  const fitted = store.view();
  expect(fitted.orientation).toEqual(UPRIGHT);
  fireEvent.keyDown(canvas, { key: "R", shiftKey: true });
  expect(store.view().orientation).toEqual(TURNED);
  expect(store.view().scale).toBeLessThan(fitted.scale);
  // A half turn fits as well as upright did at this zoom: the zoom is kept
  // and the scene point at the viewport centre stays there.
  const turned = store.view();
  const centre = screenToBoard(turned, middle);
  fireEvent.keyDown(canvas, { key: "R", shiftKey: true });
  expect(store.view().orientation).toEqual({ turns: 2, mirrored: false });
  expect(store.view().scale).toBeCloseTo(turned.scale);
  const after = screenToBoard(store.view(), middle);
  expect(after.x).toBeCloseTo(centre.x);
  expect(after.y).toBeCloseTo(centre.y);
  // Fit keeps the orientation; Reset never zooms in.
  fireEvent.keyDown(canvas, { key: "0" });
  expect(store.view().orientation).toEqual({ turns: 2, mirrored: false });
  const halfTurnedFit = store.view().scale;
  store.resetViewOrientation();
  expect(store.view().orientation).toEqual(UPRIGHT);
  expect(store.view().scale).toBeLessThanOrEqual(halfTurnedFit);
});

it("remembers the orientation per tab; a new empty tab opens upright", async () => {
  const { store, canvas } = await setup();
  fireEvent.keyDown(canvas, { key: "R", shiftKey: true });
  expect(store.view().orientation).toEqual(TURNED);
  // A new, empty tab does not inherit the orientation of the tab being left…
  store.addMappingTab();
  const emptyTab = store.activeMappingTab()!.id;
  expect(store.view().orientation).toEqual(UPRIGHT);
  // …but keeps whatever it is turned to itself (a vertical flip is a mirror
  // plus a half turn).
  fireEvent.keyDown(canvas, { key: "V", shiftKey: true });
  expect(store.view().orientation).toEqual({ turns: 2, mirrored: true });
  store.activateMappingTab("tab");
  expect(store.view().orientation).toEqual(TURNED);
  // Zoom and pan still carry over from the tab being left, as they always
  // did for a tab without pictures…
  store.setView({ ...store.view(), scale: 3, offsetX: -10, offsetY: 5 });
  store.activateMappingTab(emptyTab);
  expect(store.view()).toMatchObject({ scale: 3, offsetX: -10, offsetY: 5 });
  // …while the tab itself comes back in its own orientation.
  expect(store.view().orientation).toEqual({ turns: 2, mirrored: true });
  // A round trip later both tabs are exactly as they were left.
  store.activateMappingTab("tab");
  expect(store.view()).toEqual({ scale: 3, offsetX: -10, offsetY: 5, orientation: TURNED });
  store.activateMappingTab(emptyTab);
  expect(store.view()).toMatchObject({ scale: 3, offsetX: -10, offsetY: 5, orientation: { turns: 2, mirrored: true } });
});

it("a tab with pictures that was never visited opens upright, then remembers", async () => {
  const { store } = await setupTwoTabs();
  store.turnView("rotateRight");
  expect(store.view().orientation).toEqual(TURNED);
  store.activateMappingTab("tB");
  expect(store.view().orientation).toEqual(UPRIGHT);
  store.activateMappingTab("tA");
  expect(store.view().orientation).toEqual(TURNED);
});

const newPicture = (hash: string, name: string) => ({
  name, asset: { hash: hash.repeat(64), size: 5, name: `${name}.png` }, width: 100, height: 80,
});

it("fits the first picture of a tab that was visited while empty", async () => {
  const { store } = await setup();
  store.addMappingTab();
  const tab = store.activeMappingTab()!.id;
  // The zoom/pan an empty tab carries over (or the default view of a new
  // project) is no answer for a picture that lands at the scene origin…
  store.setView({ scale: 1, offsetX: 7, offsetY: 9, orientation: UPRIGHT });
  store.addBoard(newPicture("c", "Third"));
  // …the 100×80 picture is fitted in the 600×400 viewport, capped at 200%.
  expect(store.view()).toEqual({ scale: 2, offsetX: 200, offsetY: 120, orientation: UPRIGHT });
  // From then on the tab is a scene like any other: its view survives a
  // round trip through another tab…
  store.setView({ ...store.view(), scale: 3, offsetX: -10, offsetY: 5 });
  store.activateMappingTab("tab");
  store.activateMappingTab(tab);
  expect(store.view()).toMatchObject({ scale: 3, offsetX: -10, offsetY: 5 });
  // …and adding a second picture never disturbs the user's zoom.
  store.addBoard(newPicture("d", "Fourth"));
  expect(store.view()).toMatchObject({ scale: 3, offsetX: -10, offsetY: 5 });
});

it("fits that first picture in the tab's own orientation when the tab was turned while empty", async () => {
  const { store, canvas } = await setup();
  store.addMappingTab();
  fireEvent.keyDown(canvas, { key: "R", shiftKey: true });
  expect(store.view().orientation).toEqual(TURNED);
  store.addBoard(newPicture("c", "Third"));
  // A quarter turn clockwise shows the 100×80 picture 80 wide and 100 tall:
  // still capped at 200%, centred in the 600×400 viewport.
  expect(store.view().scale).toBeCloseTo(2);
  expect(store.view().offsetX).toBeCloseTo(380);
  expect(store.view().offsetY).toBeCloseTo(100);
  expect(store.view().orientation).toEqual(TURNED);
});

it("fits afresh when a tab loses its last picture and gains a new one", async () => {
  const { store } = await setup();
  store.addMappingTab();
  store.addBoard(newPicture("c", "Third"));
  store.setView({ ...store.view(), scale: 3, offsetX: -10, offsetY: 5 });
  store.deleteBoard(store.activeBoard()!.id);
  // Without pictures nothing jumps: the tab keeps the view it had…
  expect(store.view()).toMatchObject({ scale: 3, offsetX: -10, offsetY: 5 });
  store.addBoard(newPicture("d", "Fourth"));
  // …but that view was never made for a picture: the new one is fitted.
  expect(store.view()).toMatchObject({ scale: 2, offsetX: 200, offsetY: 120 });
});

it("resumes the view when Undo brings back the last picture of a tab", async () => {
  const { store } = await setup();
  // The same photo (asset hash "a") stays on the first tab, so deleting this
  // copy crosses no asset boundary and Undo can bring it back.
  store.addMappingTab();
  store.addBoard(newPicture("a", "Copy of First"));
  const id = store.activeBoard()!.id;
  store.setView({ ...store.view(), scale: 3, offsetX: -10, offsetY: 5, orientation: TURNED });
  store.deleteBoard(id);
  // Nothing jumps while the tab is empty…
  expect(store.view()).toMatchObject({ scale: 3, offsetX: -10, offsetY: 5, orientation: TURNED });
  expect(store.canUndo()).toBe(true);
  store.undo();
  expect(store.doc()!.boards.some((board) => board.id === id)).toBe(true);
  // …and the same picture returning takes the view it was seen in, not a fit.
  expect(store.view()).toMatchObject({ scale: 3, offsetX: -10, offsetY: 5, orientation: TURNED });
});

it("offers the view orientation in the canvas context menu", async () => {
  const { store, canvas } = await setup();
  // Empty canvas above the pictures.
  fireEvent.contextMenu(canvas, { clientX: 300, clientY: 30 });
  const parent = screen.getByRole("menuitem", { name: "View orientation" }) as HTMLButtonElement;
  expect(parent.getAttribute("aria-haspopup")).toBe("menu");
  expect(parent.disabled).toBe(false);
  fireEvent.click(parent);
  const submenu = screen.getByRole("menu", { name: "View orientation" });
  const items = within(submenu).getAllByRole("menuitem") as HTMLButtonElement[];
  expect(items.map((item) => item.getAttribute("data-label"))).toEqual([
    "Rotate view right",
    "Rotate view left",
    "Flip view horizontally",
    "Flip view vertically",
    "Reset view orientation",
  ]);
  expect(items[4].disabled).toBe(true);
  fireEvent.click(items[3]);
  expect(store.view().orientation).toEqual({ turns: 2, mirrored: true });
  // The leaf action closes the whole menu.
  expect(screen.queryByRole("menu", { name: "Canvas actions" })).toBeNull();
});

it("starts another project upright, never in the orientation of the one being left", async () => {
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 600, bottom: 400, width: 600, height: 400, toJSON: () => ({}) });
  const doc: ProjectDoc = {
    schemaVersion: 1, name: "Scene", createdAt: "2026-11-15T00:00:00Z", updatedAt: "2026-11-15T00:00:00Z", assets: {}, types: [...SEED_TYPES],
    boards: [{ id: "a", name: "First", assetHash: "a".repeat(64), width: 100, height: 80 }],
    components: [],
    mappingTabs: [{ id: "tab", name: "Board 1", boardIds: ["a"] }], activeMappingTabId: "tab", activeBoardId: "a",
  };
  const empty: ProjectDoc = { ...structuredClone(doc), name: "Empty", boards: [], mappingTabs: [{ id: "solo", name: "Board 1", boardIds: [] }], activeMappingTabId: "solo", activeBoardId: "" };
  let current = doc;
  const store = createPlacementStore({ openProject: vi.fn(async () => ({ doc: current, assets: {}, path: "C:\\scene.pcbre" })) });
  store.configureAutosave({ enabled: false, delayMs: 2000 });
  await store.openProject("C:\\scene.pcbre");
  render(() => <CanvasStage store={store} onAddBoard={vi.fn()} />);
  const canvas = screen.getByRole("application");
  fireEvent.keyDown(canvas, { key: "R", shiftKey: true });
  expect(store.view().orientation).toEqual(TURNED);
  // An empty project has nothing to fit, yet it still starts upright…
  current = empty;
  await store.openProject("C:\\scene.pcbre");
  expect(store.view().orientation).toEqual(UPRIGHT);
  fireEvent.keyDown(canvas, { key: "H", shiftKey: true });
  expect(store.view().orientation).toEqual({ turns: 0, mirrored: true });
  // …and so does one with pictures.
  current = doc;
  await store.openProject("C:\\scene.pcbre");
  expect(store.view().orientation).toEqual(UPRIGHT);
});
