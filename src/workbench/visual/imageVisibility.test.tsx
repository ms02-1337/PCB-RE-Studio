import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import type { CopperEditor } from "./CopperEditor";
import { createPlacementStore } from "../placement/store";
import { SEED_TYPES, type ProjectDoc } from "../placement/projectDoc";
import { assetRead } from "../../bridge/project";
import { prepareImage } from "../../bridge/imageTiles";
import { VisualPanel } from "./VisualPanel";
import { VisualCanvas } from "./VisualCanvas";
import { initialVisualCamera } from "../../test-visual-camera";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false }));
vi.mock("../../bridge/project", async original => ({ ...await original<object>(), assetRead: vi.fn() }));
vi.mock("../../bridge/imageTiles", async original => ({ ...await original<object>(), prepareImage: vi.fn() }));
let store: ReturnType<typeof createPlacementStore>;
let frames: Map<number, FrameRequestCallback>, frameId: number;
let drawImage: ReturnType<typeof vi.fn>;
const asset = (hash: string) => ({ hash: hash.repeat(64), size: 8, name: "photo.png" });
const bitmap = () => ({ width: 100, height: 80, close: vi.fn() }) as unknown as ImageBitmap;
function deferred<T>() { let resolve!: (value: T) => void, reject!: (error: Error) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
const flush = () => { const batch = [...frames.values()]; frames.clear(); for (const cb of batch) cb(0); };
const photo = (name: string, hash: string, size = 100) => {
  store.visual.addImage(store.visual.activePcb()!.id, asset(hash), name, size, size === 100 ? 80 : size);
  return store.visual.activePcb()!.images.at(-1)!;
};
const canvas = () => render(() => <VisualCanvas store={store} selected={null} select={() => {}} active opacityDraft={null} tool={null} flipX={false} flipY={false} onToolEnd={() => {}} onPrompt={() => {}} />);
function photographPointer(element: Element, type: string, x = 400, y = 300, shiftKey = false) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: x, clientY: y, shiftKey });
  Object.defineProperty(event, "pointerId", { value: 7 }); fireEvent(element, event);
}
function photographCanvas() {
  const element = screen.getByLabelText("Visual editor photographs") as HTMLCanvasElement;
  Object.defineProperties(element, { setPointerCapture: { value: vi.fn() }, hasPointerCapture: { value: () => false }, releasePointerCapture: { value: vi.fn() } });
  return { element, click: () => { photographPointer(element, "pointerdown"); photographPointer(element, "pointerup"); } };
}
beforeEach(async () => {
  localStorage.clear(); frames = new Map(); frameId = 0; drawImage = vi.fn();
  vi.mocked(assetRead).mockReset().mockResolvedValue(new ArrayBuffer(8));
  vi.mocked(prepareImage).mockReset().mockImplementation(() => new Promise(() => {}));
  vi.stubGlobal("createImageBitmap", vi.fn(async () => bitmap()));
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { const id = ++frameId; frames.set(id, cb); return id; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
  const ctx = new Proxy({}, { get: (_, key) => key === "drawImage" ? drawImage : () => key === "measureText" ? { width: 100 } : undefined, set: () => true }) as CanvasRenderingContext2D;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx);
  const doc: ProjectDoc = { schemaVersion: 1, name: "Visibility", createdAt: "t", updatedAt: "t", types: SEED_TYPES, boards: [], components: [], assets: {} };
  store = createPlacementStore({ openProject: async () => ({ doc, assets: {}, path: "C:\\visibility.pcbre" }), save: vi.fn() });
  await store.openProject("C:\\visibility.pcbre"); store.configureAutosave({ enabled: false, delayMs: 2000 });
});
afterEach(() => { cleanup(); store.dispose(); vi.restoreAllMocks(); vi.unstubAllGlobals(); delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint; });

it("keeps the two Back photographs visible when both Front eyes are hidden", async () => {
  const layers = store.visual.activePcb()!.layers;
  const assignments: Array<[string, string, string]> = [["Back 1", "a", layers[1]], ["Back 2", "b", layers[1]], ["Front 1", "c", layers[0]], ["Front 2", "d", layers[0]]];
  for (const [name, hash, layerId] of assignments) {
    const image = photo(name, hash); store.visual.updateImage(image.id, { layerId });
  }
  render(() => <VisualPanel store={store} active />);
  await waitFor(() => expect(screen.queryByText("Loading images...")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Hide Front 2" }));
  fireEvent.click(screen.getByRole("button", { name: "Hide Front 1" }));
  expect(screen.getByRole("button", { name: "Hide Back 1" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByText("Add photographs to compare PCB layers.")).toBeNull();
  await waitFor(() => expect(assetRead).toHaveBeenCalledTimes(4));
  await waitFor(() => expect(screen.queryByText("Loading images...")).toBeNull());
  drawImage.mockClear(); flush(); expect(drawImage).toHaveBeenCalledTimes(2);
  const selector = screen.getByRole("combobox", { name: "Shown copper layer" }) as HTMLSelectElement;
  expect(selector.value).toBe(layers[0]);
  fireEvent.change(selector, { target: { value: layers[1] } });
  drawImage.mockClear(); flush(); expect(drawImage).toHaveBeenCalledTimes(2);
  expect(assetRead).toHaveBeenCalledTimes(4); // drawing-layer switches retain photo resources
});

it("reorders without selecting the dragged card or changing the drawing layer on its generated click", () => {
  const pcb = store.visual.activePcb()!, back = photo("Back", "a"), front = photo("Front", "b");
  store.visual.updateImage(back.id, { layerId: pcb.layers[1] }); store.visual.updateImage(front.id, { layerId: pcb.layers[0] });
  render(() => <VisualPanel store={store} active />);
  fireEvent.click(screen.getByRole("button", { name: "Front" }));
  const handle = screen.getByRole("button", { name: "Reorder Back" }), target = screen.getByRole("button", { name: "Front" }).closest("article")!;
  Object.defineProperties(handle, { setPointerCapture: { value: vi.fn() }, hasPointerCapture: { value: () => false }, releasePointerCapture: { value: vi.fn() } });
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => target });
  const pointer = (type: string, y: number) => { const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: 10, clientY: y }); Object.defineProperty(event, "pointerId", { value: 3 }); fireEvent(handle, event); };
  pointer("pointerdown", 10); pointer("pointermove", 100); pointer("pointerup", 100); fireEvent.click(handle);
  expect(store.visual.activePcb()!.images.map(i => i.id)).toEqual([front.id, back.id]);
  expect((screen.getByRole("combobox", { name: "Shown copper layer" }) as HTMLSelectElement).value).toBe(pcb.layers[0]);
  expect(target.classList.contains("selected")).toBe(true);
  expect(store.visual.activePcb()!.images.every(i => i.visible)).toBe(true);
});

it("switches the drawing layer when clicking a visible Back photograph after hiding the Front pair, including repeated clicks", async () => {
  const [front, back] = store.visual.activePcb()!.layers;
  store.visual.calibratePcb(10);
  for (const [name, hash, layerId] of [["Back 1", "a", back], ["Back 2", "b", back], ["Front 1", "c", front], ["Front 2", "d", front]]) {
    const image = photo(name, hash); store.visual.updateImage(image.id, { layerId });
  }
  render(() => <VisualPanel store={store} active />);
  await waitFor(() => expect(screen.queryByText("Loading images...")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Hide Front 2" })); fireEvent.click(screen.getByRole("button", { name: "Hide Front 1" }));
  const selector = screen.getByRole("combobox", { name: "Shown copper layer" }) as HTMLSelectElement;
  const { element, click } = photographCanvas(); const before = JSON.stringify(store.doc());
  expect(selector.value).toBe(front); click();
  expect(selector.value).toBe(back); expect(screen.getByRole("button", { name: "Back 2" }).closest("article")!.classList.contains("selected")).toBe(true);
  expect(JSON.stringify(store.doc())).toBe(before);
  fireEvent.change(selector, { target: { value: front } }); click(); expect(selector.value).toBe(back);
  expect(JSON.stringify(store.doc())).toBe(before);
  drawImage.mockClear(); flush(); expect(drawImage).toHaveBeenCalledTimes(2); expect(assetRead).toHaveBeenCalledTimes(4);
  fireEvent.click(screen.getByRole("button", { name: "Place trace" }));
  photographPointer(element, "pointerdown", 350, 300); photographPointer(element, "pointerup", 350, 300);
  photographPointer(element, "pointerdown", 470, 340); photographPointer(element, "pointerup", 470, 340);
  fireEvent.keyDown(element, { key: "Enter" });
  expect(store.visual.activePcb()!.traces![0].layerId).toBe(back);
});

it.each(["assigned", "locked", "unassigned"])("activates a clicked photograph's layer without document changes (%s)", async mode => {
  store.visual.resizeLayers(3);
  const [, inner, back] = store.visual.activePcb()!.layers;
  const bottom = photo("Bottom", "a"), top = photo("Top", "b");
  store.visual.updateImage(bottom.id, { layerId: back });
  store.visual.updateImage(top.id, { ...(mode === "unassigned" ? {} : { layerId: inner }), locked: mode === "locked" });
  render(() => <VisualPanel store={store} active />);
  await waitFor(() => expect(screen.queryByText("Loading images...")).toBeNull());
  const selector = screen.getByRole("combobox", { name: "Shown copper layer" }) as HTMLSelectElement;
  const before = JSON.stringify(store.doc()); photographCanvas().click();
  // Unassigned photos have no layer to activate, so the shown layer keeps
  // the load default: the first layer with a visible photo (Bottom on back).
  expect(selector.value).toBe(mode === "unassigned" ? back : inner);
  expect(screen.getByRole("button", { name: "Top" }).closest("article")!.classList.contains("selected")).toBe(true);
  expect(JSON.stringify(store.doc())).toBe(before);
});

it("matches PCB-RevEng by keeping eye and lock controls separate from explicit photograph activation", () => {
  const [front, back] = store.visual.activePcb()!.layers;
  const backPhoto = photo("Back", "a"), frontPhoto = photo("Front", "b");
  store.visual.updateImage(backPhoto.id, { layerId: back }); store.visual.updateImage(frontPhoto.id, { layerId: front });
  render(() => <VisualPanel store={store} active />);
  fireEvent.click(screen.getByRole("button", { name: "Front" }));
  const selector = screen.getByRole("combobox", { name: "Shown copper layer" }) as HTMLSelectElement;
  const selectedFront = screen.getByRole("button", { name: "Front" }).closest("article")!;
  fireEvent.click(screen.getByRole("button", { name: "Hide Back" }));
  expect(selector.value).toBe(front); expect(selectedFront.classList.contains("selected")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Lock Back" }));
  expect(selector.value).toBe(front); expect(selectedFront.classList.contains("selected")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Show Back" }));
  expect(selector.value).toBe(front); expect(selectedFront.classList.contains("selected")).toBe(true);
  const before = JSON.stringify(store.doc()); fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(selector.value).toBe(back); expect(JSON.stringify(store.doc())).toBe(before);
});

it("activates a selected group member's drawing layer without collapsing the photo group", async () => {
  const [front, back] = store.visual.activePcb()!.layers;
  const backPhoto = photo("Back", "a"), frontPhoto = photo("Front", "b");
  store.visual.updateImage(backPhoto.id, { layerId: back }); store.visual.updateImage(frontPhoto.id, { layerId: front, x: 150 });
  render(() => <VisualPanel store={store} active />);
  await waitFor(() => expect(screen.queryByText("Loading images...")).toBeNull());
  const { element } = photographCanvas(), screenPoint = initialVisualCamera(store.visual.activePcb()!.images, 800, 600);
  const pointer = (type: string, x: number, y: number, shift = false) => { const [sx, sy] = screenPoint(x + 30, y + 30); photographPointer(element, type, sx, sy, shift); };
  pointer("pointerdown", 200, 40); pointer("pointerup", 200, 40);
  pointer("pointerdown", -10, -10, true); pointer("pointermove", 260, 90, true); pointer("pointerup", 260, 90, true);
  const before = JSON.stringify(store.doc());
  pointer("pointerdown", 50, 40); pointer("pointermove", 60, 50); expect(JSON.stringify(store.doc())).toBe(before);
  pointer("pointerup", 60, 50);
  expect((screen.getByRole("combobox", { name: "Shown copper layer" }) as HTMLSelectElement).value).toBe(back);
  const images = store.visual.activePcb()!.images;
  expect(images[0].x).toBeCloseTo(10, 8); expect(images[0].y).toBeCloseTo(10, 8);
  expect(images[1].x).toBeCloseTo(160, 8); expect(images[1].y).toBeCloseTo(10, 8);
  store.undo(); expect(JSON.stringify(store.doc())).toBe(before);
  // An explicit card selection still replaces the group, even for its primary photo.
  fireEvent.click(screen.getByRole("button", { name: "Front" }));
  pointer("pointerdown", 200, 40); pointer("pointermove", 210, 50); pointer("pointerup", 210, 50);
  expect(store.visual.activePcb()!.images[0].x).toBeCloseTo(0, 8);
  expect(store.visual.activePcb()!.images[1].x).toBeCloseTo(160, 8);
});

it("repaints copper on drawing-layer changes without hiding or rereading photographs", async () => {
  photo("Front", "a"); photo("Back", "b");
  const layers = store.visual.activePcb()!.layers, [layer, setLayer] = createSignal(layers[0]);
  const paintedLayers: string[] = [];
  const copper = { layer, selected: () => null, highlightedNet: () => "", drawing: () => false,
    draw: () => paintedLayers.push(layer()), setSelected: () => {}, cancel: () => {},
  } as unknown as CopperEditor;
  render(() => <VisualCanvas store={store} selected={null} select={() => {}} active opacityDraft={null} tool={null} flipX={false} flipY={false} onToolEnd={() => {}} onPrompt={() => {}} copper={copper} />);
  await waitFor(() => expect(screen.queryByText("Loading images...")).toBeNull());
  flush(); paintedLayers.length = 0; drawImage.mockClear();
  setLayer(layers[1]); flush();
  expect(paintedLayers).toEqual([layers[1]]); expect(drawImage).toHaveBeenCalledTimes(2);
  expect(assetRead).toHaveBeenCalledTimes(2);
});

it.each(["hidden", "transparent"])("prepares a visible large-photo alias even when its first instance is %s", async mode => {
  const first = photo("First", "a", 10000), second = photo("Second", "a", 10000);
  store.visual.updateImage(first.id, mode === "hidden" ? { visible: false } : { opacity: 0 });
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null);
  canvas();
  await waitFor(() => expect(prepareImage).toHaveBeenCalledTimes(1));
  store.visual.reorder(second.id, first.id);
  expect(prepareImage).toHaveBeenCalledTimes(1);
  expect(vi.mocked(prepareImage).mock.calls[0][2].aborted).toBe(false);
});

it("resumes loading without eye toggles when returning between stale bitmap completion and cleanup", async () => {
  photo("First PCB photo", "a"); const firstPcb = store.visual.activePcb()!.id;
  store.visual.addPcb(); const otherPcb = store.visual.activePcb()!.id; store.visual.activate(firstPcb);
  const first = deferred<ImageBitmap>(), firstBitmap = bitmap(), nextBitmap = bitmap();
  vi.stubGlobal("createImageBitmap", vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue(nextBitmap));
  canvas(); await waitFor(() => expect(createImageBitmap).toHaveBeenCalledTimes(1));
  store.visual.activate(otherPcb);
  vi.mocked(firstBitmap.close).mockImplementation(() => queueMicrotask(() => store.visual.activate(firstPcb)));
  first.resolve(firstBitmap);
  await waitFor(() => expect(assetRead).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.queryByText("Loading image...")).toBeNull());
  flush(); expect(drawImage.mock.calls.some(call => call[0] === nextBitmap)).toBe(true);
  expect(firstBitmap.close).toHaveBeenCalledOnce();
  expect(store.visual.activePcb()!.images[0].visible).toBe(true);
});

it("ignores a previous PCB's failed read and loads the current PCB's same-hash photograph", async () => {
  photo("Old", "a"); const firstPcb = store.visual.activePcb()!.id;
  store.visual.addPcb(); photo("Current", "a"); const currentPcb = store.visual.activePcb()!.id; store.visual.activate(firstPcb);
  const oldRead = deferred<ArrayBuffer>(); vi.mocked(assetRead).mockReturnValueOnce(oldRead.promise);
  canvas(); await waitFor(() => expect(assetRead).toHaveBeenCalledTimes(1));
  store.visual.activate(currentPcb); oldRead.reject(new Error("old PCB read failed"));
  await waitFor(() => expect(assetRead).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.queryByText("Loading image...")).toBeNull());
  expect(screen.queryByText("Some photographs could not be loaded.")).toBeNull();
  flush(); expect(drawImage).toHaveBeenCalled();
});

it("retains Retry for a current read failure instead of looping automatically", async () => {
  photo("Current", "a"); vi.mocked(assetRead).mockRejectedValueOnce(new Error("current read failed"));
  canvas(); await screen.findByText("Some photographs could not be loaded.");
  expect(assetRead).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(assetRead).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.queryByText("Loading image...")).toBeNull());
  flush(); expect(drawImage).toHaveBeenCalled();
});

it("does not let a deleted photograph's late failure poison a later same-hash import", async () => {
  const removed = photo("Removed", "a"), oldRead = deferred<ArrayBuffer>();
  vi.mocked(assetRead).mockReturnValueOnce(oldRead.promise);
  canvas(); await waitFor(() => expect(assetRead).toHaveBeenCalledTimes(1));
  store.visual.deleteImage(removed.id); oldRead.reject(new Error("removed photo read failed"));
  await waitFor(() => expect(screen.queryByText("Loading image...")).toBeNull());
  expect(screen.queryByText("Some photographs could not be loaded.")).toBeNull();
  photo("Imported again", "a");
  await waitFor(() => expect(assetRead).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.queryByText("Loading image...")).toBeNull());
  flush(); expect(drawImage).toHaveBeenCalled();
});
