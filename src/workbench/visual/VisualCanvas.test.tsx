import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { createPlacementStore } from "../placement/store";
import { SEED_TYPES, type ProjectDoc } from "../placement/projectDoc";
import { VisualCanvas } from "./VisualCanvas";
import type { CopperEditor } from "./CopperEditor";
import { initialVisualCamera } from "../../test-visual-camera";

vi.mock("../../bridge/project", async (original) => ({
  ...await original<object>(),
  assetRead: vi.fn(async () => new ArrayBuffer(8)),
}));

// Resize anti-flicker: the ResizeObserver callback must repaint synchronously
// (before the browser paints), and a no-op tick must neither clear the bitmap
// nor repaint at all.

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
      return (...args: unknown[]) => {
        ops.push({ op: property, args });
        // Banner text measurement needs a metric back; jsdom has no font engine.
        return property === "measureText" ? { width: 6.6 * String(args[0] ?? "").length } : undefined;
      };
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

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("paints synchronously on a changed resize tick and stays silent on an unchanged one", async () => {
  observerStubs.length = 0;
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  // Frames are requested but the callback NEVER runs: any paint recorded
  // below must have happened synchronously inside the resize callback.
  const raf = vi.fn(() => 1);
  vi.stubGlobal("requestAnimationFrame", raf);
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  const { ctx, ops } = recordingContext();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx);
  const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(domRect(500, 400));
  const doc: ProjectDoc = {
    schemaVersion: 1, name: "Resize", createdAt: "t", updatedAt: "t",
    types: SEED_TYPES, boards: [], components: [], assets: {},
  };
  const store = createPlacementStore({ openProject: async () => ({ doc, assets: {}, path: "C:\\test.pcbre" }), save: vi.fn() });
  await store.openProject("C:\\test.pcbre");
  store.configureAutosave({ enabled: false, delayMs: 2000 });
  try {
    render(() => <VisualCanvas store={store} selected={null} select={() => {}} active opacityDraft={null} tool={null} flipX={false} flipY={false} onToolEnd={() => {}} onPrompt={() => {}} />);
    const canvas = screen.getByLabelText("Visual editor photographs") as HTMLCanvasElement;
    const observer = observerStubs[observerStubs.length - 1]!;
    expect(observer.observed[0]).toBe(canvas.parentElement);
    expect(canvas.width).toBe(500);
    expect(canvas.height).toBe(400);
    // Unchanged tick: nothing is written, cleared, or repainted.
    ops.length = 0;
    observer.callback([roEntry(500, 400)]);
    expect(ops).toEqual([]);
    expect(canvas.width).toBe(500);
    // Changed tick: the whole backing store is cleared and repainted inside
    // the callback, even though requestAnimationFrame never fired one.
    rect.mockReturnValue(domRect(700, 450));
    observer.callback([roEntry(700, 450)]);
    expect(raf).toHaveBeenCalled();
    expect(canvas.width).toBe(700);
    expect(canvas.height).toBe(450);
    const cleared = ops.filter((op) => op.op === "clearRect");
    expect(cleared).toHaveLength(1);
    expect(cleared[0].args).toEqual([0, 0, 700, 450]);
    expect(ops.length).toBeGreaterThan(1);
  } finally { cleanup(); store.dispose(); }
});

/** AC19: a deskewed photograph renders through the per-triangle affine mesh
 * (clipped, transformed, overdrawn); a plain photograph keeps the single
 * drawImage fast path; both balance their save/restore pairs. */
it("renders perspective images via the triangle mesh and plain images with one drawImage", async () => {
  observerStubs.length = 0;
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  // jsdom has no image decoder: hand the cache a fake bitmap.
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 100, height: 80, close: vi.fn() })));
  const { ctx, ops } = recordingContext();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx);
  const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(domRect(500, 400));
  const doc: ProjectDoc = {
    schemaVersion: 1, name: "Deskew render", createdAt: "t", updatedAt: "t",
    types: SEED_TYPES, boards: [], components: [], assets: {},
  };
  const store = createPlacementStore({ openProject: async () => ({ doc, assets: {}, path: "C:\\test.pcbre" }), save: vi.fn() });
  await store.openProject("C:\\test.pcbre");
  store.configureAutosave({ enabled: false, delayMs: 2000 });
  const asset = { hash: "a".repeat(64), size: 8, name: "photo.png" };
  store.visual.addImage(store.visual.activePcb()!.id, asset, "Front", 100, 80);
  try {
    render(() => <VisualCanvas store={store} selected={null} select={() => {}} active opacityDraft={null} tool={null} flipX={false} flipY={false} onToolEnd={() => {}} onPrompt={() => {}} />);
    screen.getByLabelText("Visual editor photographs") as HTMLCanvasElement;
    const observer = observerStubs[observerStubs.length - 1]!;
    // plain image: let the bitmap promise settle, then paint via a resize tick
    await new Promise((resolve) => setTimeout(resolve, 0));
    rect.mockReturnValue(domRect(600, 400));
    observer.callback([roEntry(600, 400)]);
    let draws = ops.filter((op) => op.op === "drawImage");
    expect(draws).toHaveLength(1);
    expect(draws[0].args).toHaveLength(9); // bitmap + 9-arg crop draw
    expect(ops.filter((op) => op.op === "clip")).toHaveLength(0);
    const saves = ops.filter((op) => op.op === "save").length;
    const restores = ops.filter((op) => op.op === "restore").length;
    expect(saves).toBe(restores);
    expect(saves).toBeGreaterThanOrEqual(3);
    // deskewed image: 12x12 cells × 2 triangles = 288 clipped affine draws
    const image = store.visual.activePcb()!.images[0];
    store.visual.updateImageTransform(image.id, {
      perspective: { a: 1.02, b: 0.001, c: 0.5, d: -0.001, e: 1.01, f: -0.25, g: 0.000001, h: 0.000002 },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    ops.length = 0;
    rect.mockReturnValue(domRect(700, 450));
    observer.callback([roEntry(700, 450)]);
    draws = ops.filter((op) => op.op === "drawImage");
    expect(draws).toHaveLength(12 * 12 * 2);
    // full bitmap at (0,0) in source-px space: the triangle affine is on ctx
    expect(draws.every((op) => op.args.length === 3 && op.args[1] === 0 && op.args[2] === 0)).toBe(true);
    expect(ops.filter((op) => op.op === "clip")).toHaveLength(12 * 12 * 2);
    expect(ops.filter((op) => op.op === "transform")).toHaveLength(12 * 12 * 2);
    const savesAfter = ops.filter((op) => op.op === "save").length;
    const restoresAfter = ops.filter((op) => op.op === "restore").length;
    expect(savesAfter).toBe(restoresAfter);
    expect(savesAfter).toBe(12 * 12 * 2 + 3);
  } finally { cleanup(); store.dispose(); }
});

/** Crop tool: while it runs the canvas renders the photograph through the
 * live frame (widening reveals recoverable pixels before ENTER commits), one
 * ENTER is exactly one undo entry, and the draft drops when the record's
 * crop changes mid-tool so a stale commit is refused. */
async function cropFrameFixture() {
  observerStubs.length = 0;
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  let frame: FrameRequestCallback | undefined;
  vi.stubGlobal("requestAnimationFrame", vi.fn((cb: FrameRequestCallback) => { frame = cb; return 1; }));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  const bitmap = vi.fn(async () => ({ width: 100, height: 80, close: vi.fn() }));
  vi.stubGlobal("createImageBitmap", bitmap);
  const { ctx, ops } = recordingContext();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(domRect(500, 400));
  const doc: ProjectDoc = {
    schemaVersion: 1, name: "Crop frame", createdAt: "t", updatedAt: "t",
    types: SEED_TYPES, boards: [], components: [], assets: {},
  };
  const store = createPlacementStore({ openProject: async () => ({ doc, assets: {}, path: "C:\\test.pcbre" }), save: vi.fn() });
  await store.openProject("C:\\test.pcbre");
  store.configureAutosave({ enabled: false, delayMs: 2000 });
  // Keep two photographs to exercise crop gestures in a fitted scene.
  const pcbId = store.visual.activePcb()!.id;
  store.visual.addImage(pcbId, { hash: "a".repeat(64), size: 8, name: "photo.png" }, "Front", 100, 80);
  store.visual.addImage(pcbId, { hash: "b".repeat(64), size: 8, name: "other.png" }, "Back", 40, 30);
  const target = store.visual.activePcb()!.images[0];
  store.visual.updateImageTransform(target.id, { crop: { x: 20, y: 16, w: 60, h: 48 } });
  return { store, target, bitmap, ops, screenPoint: initialVisualCamera(store.visual.activePcb()!.images, 500, 400), flush: () => { const cb = frame; frame = undefined; cb?.(0); } };
}

/** 9-arg drawImage source rects seen this frame: the renderer's crop window. */
const drawnCrops = (ops: { op: string; args: unknown[] }[]) =>
  ops.filter((op) => op.op === "drawImage" && op.args.length === 9).map((op) => op.args.slice(1, 5));

it("renders the photo through the live crop frame and commits one edit on ENTER", async () => {
  const { store, target, bitmap, ops, screenPoint, flush } = await cropFrameFixture();
  const onToolEnd = vi.fn();
  try {
    render(() => <VisualCanvas store={store} selected={target.id} select={() => {}} active opacityDraft={null} tool="crop" flipX={false} flipY={false} onToolEnd={onToolEnd} onPrompt={() => {}} />);
    const canvas = screen.getByLabelText("Visual editor photographs") as HTMLCanvasElement;
    Object.defineProperties(canvas, {
      setPointerCapture: { value: vi.fn() },
      hasPointerCapture: { value: () => false },
      releasePointerCapture: { value: vi.fn() },
    });
    const pointer = (type: string, x: number, y: number) => {
      const [sx, sy] = screenPoint(x, y);
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: sx, clientY: sy });
      Object.defineProperty(event, "pointerId", { value: 3 });
      Object.defineProperty(event, "buttons", { value: type === "pointerup" ? 0 : 1 });
      fireEvent(canvas, event);
    };
    await waitFor(() => expect(bitmap).toHaveBeenCalled());
    await Promise.resolve();
    await Promise.resolve();
    flush();
    // The frame opens on the committed crop and the renderer draws the photo
    // through it immediately (draft == record at begin).
    expect(drawnCrops(ops)).toContainEqual([20, 16, 60, 48]);
    // TL handle sits at source (20, 16) → screen (50, 46); drag to source (0, 0).
    ops.length = 0;
    pointer("pointerdown", 50, 46);
    pointer("pointermove", 30, 30);
    flush();
    expect(drawnCrops(ops)).toContainEqual([0, 0, 80, 64]); // widened: recoverable pixels revealed live
    pointer("pointerup", 30, 30);
    expect(store.visual.activePcb()!.images[0].crop).toEqual({ x: 20, y: 16, w: 60, h: 48 }); // draft only
    fireEvent.keyDown(canvas, { key: "Enter" });
    const committed = store.visual.activePcb()!.images[0];
    expect(committed.crop).toEqual({ x: 0, y: 0, w: 80, h: 64 });
    expect(committed.x).toBe(0); // identity transform: pinning keeps x/y
    expect(onToolEnd).toHaveBeenCalled(); // apply exits the tool
    expect(screen.getByText("Cropped")).toBeDefined();
    ops.length = 0;
    flush();
    expect(drawnCrops(ops)).toContainEqual([0, 0, 80, 64]); // committed record renders identically
    store.undo(); // exactly one undo entry per applied crop
    expect(store.visual.activePcb()!.images[0].crop).toEqual({ x: 20, y: 16, w: 60, h: 48 });
  } finally { cleanup(); store.dispose(); }
});

it("refuses a stale crop commit when the photograph changed mid-tool", async () => {
  const { store, target, bitmap, ops, screenPoint, flush } = await cropFrameFixture();
  const onToolEnd = vi.fn();
  try {
    render(() => <VisualCanvas store={store} selected={target.id} select={() => {}} active opacityDraft={null} tool="crop" flipX={false} flipY={false} onToolEnd={onToolEnd} onPrompt={() => {}} />);
    const canvas = screen.getByLabelText("Visual editor photographs") as HTMLCanvasElement;
    Object.defineProperties(canvas, {
      setPointerCapture: { value: vi.fn() },
      hasPointerCapture: { value: () => false },
      releasePointerCapture: { value: vi.fn() },
    });
    const pointer = (type: string, x: number, y: number) => {
      const [sx, sy] = screenPoint(x, y);
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: sx, clientY: sy });
      Object.defineProperty(event, "pointerId", { value: 3 });
      Object.defineProperty(event, "buttons", { value: type === "pointerup" ? 0 : 1 });
      fireEvent(canvas, event);
    };
    await waitFor(() => expect(bitmap).toHaveBeenCalled());
    await Promise.resolve();
    await Promise.resolve();
    flush();
    // Adjust the frame (TL handle source (20,16) → (15,10)) so ENTER would
    // commit, then change the record underneath (panel edit / undo).
    pointer("pointerdown", 50, 46);
    pointer("pointermove", 45, 40);
    pointer("pointerup", 45, 40);
    store.visual.updateImageTransform(target.id, { crop: { x: 10, y: 10, w: 30, h: 20 } });
    ops.length = 0;
    flush();
    expect(drawnCrops(ops)).toContainEqual([10, 10, 30, 20]); // live record
    expect(drawnCrops(ops)).not.toContainEqual([15, 10, 65, 54]); // stale draft dropped
    fireEvent.keyDown(canvas, { key: "Enter" });
    expect(store.visual.activePcb()!.images[0].crop).toEqual({ x: 10, y: 10, w: 30, h: 20 }); // refused
    expect(screen.getByText("The photograph changed. Start the crop again.")).toBeDefined();
    expect(onToolEnd).toHaveBeenCalled(); // the guard cancels the tool
  } finally { cleanup(); store.dispose(); }
});

/** Shared align-at-the-canvas harness: one photograph on the first copper
 * layer, a mutable copper-layer stub, capture stubs and a pointer helper. */
async function alignFixture() {
  observerStubs.length = 0;
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 100, height: 80, close: vi.fn() })));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(recordingContext().ctx);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(domRect(500, 400));
  const doc: ProjectDoc = {
    schemaVersion: 1, name: "Align guard", createdAt: "t", updatedAt: "t",
    types: SEED_TYPES, boards: [], components: [], assets: {},
  };
  const store = createPlacementStore({ openProject: async () => ({ doc, assets: {}, path: "C:\\test.pcbre" }), save: vi.fn() });
  await store.openProject("C:\\test.pcbre");
  store.configureAutosave({ enabled: false, delayMs: 2000 });
  const asset = { hash: "a".repeat(64), size: 8, name: "photo.png" };
  store.visual.addImage(store.visual.activePcb()!.id, asset, "Front", 100, 80);
  const imageId = store.visual.activePcb()!.images[0].id;
  const layers = store.visual.activePcb()!.layers;
  store.visual.updateImage(imageId, { layerId: layers[0] });
  const [layer, setLayer] = createSignal(layers[0]);
  const copper = {
    layer, selected: () => null, highlightedNet: () => "", drawing: () => false,
    down: () => false, move: () => {}, up: () => {}, key: () => false,
    hit: () => null, draw: () => {}, setSelected: () => {}, cancel: () => {},
    cancelDrag: () => {}, clearHover: () => {}, finish: () => {},
  } as unknown as CopperEditor;
  return { store, imageId, setLayer, layer, copper };
}

/** AC15 guidance guard: an in-progress align must survive switching the shown
 * copper layer (the target photograph stays in the document; only the view
 * filters), and still commit — the old layer-filtered disappearance check
 * cancelled the tool instead, silently discarding the placed points. */
it("keeps align alive across a copper-layer switch, forwards progress and commits", async () => {
  const { store, imageId, setLayer, layer, copper } = await alignFixture();
  store.visual.addImage(store.visual.activePcb()!.id, { hash: "b".repeat(64), size: 8, name: "back.png" }, "Back", 100, 120);
  const movingId = store.visual.activePcb()!.images[1].id;
  store.visual.updateImage(movingId, { x: 170, y: 0 });
  const fixed = structuredClone(store.visual.activePcb()!.images[0]);
  const [selected, select] = createSignal<string | null>(imageId);
  const screenPoint = initialVisualCamera(store.visual.activePcb()!.images, 500, 400);
  const onToolEnd = vi.fn();
  const progress: Array<{ placed: number; total: number } | null> = [];
  try {
    render(() => <VisualCanvas store={store} selected={selected()} select={select} active opacityDraft={null} tool="align" flipX={false} flipY={false} onToolEnd={onToolEnd} onToolProgress={(p) => progress.push(p)} onPrompt={() => {}} copper={copper} />);
    const canvas = screen.getByLabelText("Visual editor photographs") as HTMLCanvasElement;
    Object.defineProperties(canvas, {
      setPointerCapture: { value: vi.fn() },
      hasPointerCapture: { value: () => false },
      releasePointerCapture: { value: vi.fn() },
    });
    const click = (x: number, y: number) => {
      const [sx, sy] = screenPoint(x, y);
      for (const type of ["pointerdown", "pointerup"]) {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: sx, clientY: sy });
        Object.defineProperty(event, "pointerId", { value: 3 });
        Object.defineProperty(event, "buttons", { value: type === "pointerup" ? 0 : 1 });
        fireEvent(canvas, event);
      }
    };
    expect(progress[0]).toEqual({ placed: 0, total: 8 }); // begin reported
    expect(onToolEnd).not.toHaveBeenCalled();
    for (const [x, y] of [[40, 40], [120, 40], [120, 100], [40, 100]]) click(x, y);
    expect(progress).toContainEqual({ placed: 4, total: 8 }); // half done
    // Switching the copper layer preserves all photographs and placed points.
    setLayer(layer() === store.visual.activePcb()!.layers[0]
      ? store.visual.activePcb()!.layers[1]
      : store.visual.activePcb()!.layers[0]);
    expect(onToolEnd).not.toHaveBeenCalled();
    select(movingId);
    for (const [x, y] of [[210, 50], [290, 50], [290, 130], [210, 130]]) click(x, y);
    expect(store.visual.activePcb()!.images[0]).toEqual(fixed);
    expect(store.visual.activePcb()!.images[1].warp).toBeDefined();
    expect(onToolEnd).toHaveBeenCalled(); // commit-and-exit unpressed the tool
    expect(progress.at(-1)).toBeNull(); // idle again
  } finally { cleanup(); store.dispose(); }
});

/** Delete must be inert while a photograph tool runs: pressing it against a
 * misplaced align marker must never delete the selected photograph. Once no
 * tool runs, the same key confirms before deleting — photograph deletion
 * always asks (like the sidebar trash); declining keeps everything. */
it("gates Delete on having no active tool, then confirms before deleting photographs", async () => {
  const { store, imageId } = await alignFixture();
  const onToolEnd = vi.fn();
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  try {
    render(() => <VisualCanvas store={store} selected={imageId} select={() => {}} active opacityDraft={null} tool="align" flipX={false} flipY={false} onToolEnd={onToolEnd} onPrompt={() => {}} />);
    const canvas = screen.getByLabelText("Visual editor photographs") as HTMLCanvasElement;
    fireEvent.keyDown(canvas, { key: "Delete" });
    expect(store.visual.activePcb()!.images).toHaveLength(1); // gated
    expect(confirm).not.toHaveBeenCalled(); // the gate asks nothing
    expect(onToolEnd).not.toHaveBeenCalled();
    fireEvent.keyDown(canvas, { key: "Escape" }); // the normal exit path
    expect(onToolEnd).toHaveBeenCalled();
    // Declined: the photograph stays, no history entry, selection intact.
    fireEvent.keyDown(canvas, { key: "Delete" });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenLastCalledWith("Delete image 'Front'?");
    expect(store.visual.activePcb()!.images).toHaveLength(1);
    // Accepted: the same key deletes as before.
    confirm.mockReturnValue(true);
    fireEvent.keyDown(canvas, { key: "Delete" });
    expect(store.visual.activePcb()!.images).toHaveLength(0); // regular path
  } finally { cleanup(); store.dispose(); }
});

it("renders a loading banner when visual loading message is present", async () => {
  const { store } = await alignFixture();
  try {
    render(() => (
      <VisualCanvas
        store={store}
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
    // Initial fixture image finishes loading into canvas cache
    await vi.waitFor(() => expect(screen.queryByRole("status")).toBeNull());

    const flowPromise = store.addVisualImageFlow(["C:\\large.png"]);
    expect(screen.getByRole("status").textContent).toContain("Loading image: large...");
    await flowPromise;
    await vi.waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  } finally {
    cleanup();
    store.dispose();
  }
});

/** Per-PCB view memory: zoom/pan must survive switching between PCBs, the
 * same way Board Mapping keeps each mapping tab's view. */
it("restores each PCB's zoom when switching between PCBs", async () => {
  observerStubs.length = 0;
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 100, height: 80, close: vi.fn() })));
  const { ctx, ops } = recordingContext();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx);
  const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(domRect(500, 400));
  const doc: ProjectDoc = {
    schemaVersion: 1, name: "Per-pcb view", createdAt: "t", updatedAt: "t",
    types: SEED_TYPES, boards: [], components: [], assets: {},
  };
  const store = createPlacementStore({ openProject: async () => ({ doc, assets: {}, path: "C:\\test.pcbre" }), save: vi.fn() });
  await store.openProject("C:\\test.pcbre");
  store.configureAutosave({ enabled: false, delayMs: 2000 });
  const pcb1 = store.visual.activePcb()!.id;
  store.visual.addImage(pcb1, { hash: "a".repeat(64), size: 8, name: "photo.png" }, "Front", 100, 80);
  try {
    render(() => <VisualCanvas store={store} selected={null} select={() => {}} active opacityDraft={null} tool={null} flipX={false} flipY={false} onToolEnd={() => {}} onPrompt={() => {}} />);
    const canvas = screen.getByLabelText("Visual editor photographs") as HTMLCanvasElement;
    const observer = observerStubs[observerStubs.length - 1]!;
    await new Promise((resolve) => setTimeout(resolve, 0)); // let the bitmap settle
    // Frames never run (rAF stub): each observation forces a synchronous
    // repaint through a CHANGED-size resize tick.
    let size = 500;
    const paint = () => {
      size += 1;
      rect.mockReturnValue(domRect(size, 400));
      observer.callback([roEntry(size, 400)]);
    };
    // The scene's ctx.scale(scale, scale) call records the live view scale.
    const sceneScale = () => {
      const scales = ops.filter((op) => op.op === "scale" && op.args.length === 2 && op.args[0] === op.args[1]).map((op) => op.args[0] as number);
      return scales[scales.length - 1];
    };
    paint(); // settle the initial view paint
    ops.length = 0;
    fireEvent.wheel(canvas, { deltaY: -1000, clientX: 250, clientY: 200 }); // zoom pcb 1
    paint();
    const zoomed = sceneScale();
    expect(zoomed).toBeGreaterThan(1);
    // A new PCB starts at the plain default view.
    store.visual.addPcb();
    ops.length = 0;
    paint();
    expect(sceneScale()).toBe(1);
    // Returning to pcb 1 restores its zoomed view instead of resetting.
    store.visual.activate(pcb1);
    ops.length = 0;
    paint();
    expect(sceneScale()).toBeCloseTo(zoomed, 6);
  } finally { cleanup(); store.dispose(); }
});
