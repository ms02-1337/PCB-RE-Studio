import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { createPlacementStore } from "../placement/store";
import { SEED_TYPES, type ProjectDoc } from "../placement/projectDoc";
import { VisualCanvas, type VisualToolPrompt } from "./VisualCanvas";
import { VisualPanel } from "./VisualPanel";
import type { VisualToolId } from "./toolController";
import type { VisualToolResult } from "./rotation";
import { initialVisualCamera } from "../../test-visual-camera";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false }));
vi.mock("../../bridge/project", async original => ({ ...await original<object>(), assetRead: vi.fn(async () => new ArrayBuffer(8)) }));
let store: ReturnType<typeof createPlacementStore>;
const asset = { hash: "a".repeat(64), size: 42, name: "photo.png" };
beforeEach(async () => {
  localStorage.clear();
  const doc: ProjectDoc = { schemaVersion: 1, name: "Rotate", createdAt: "t", updatedAt: "t", types: SEED_TYPES, boards: [], components: [], assets: {} };
  store = createPlacementStore({ openProject: async () => ({ doc, assets: {}, path: "C:\\rotate.pcbre" }), save: vi.fn() });
  await store.openProject("C:\\rotate.pcbre"); store.configureAutosave({ enabled: false, delayMs: 2000 });
  store.visual.addImage(store.visual.activePcb()!.id, asset, "Front", 400, 300);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
});
afterEach(() => { cleanup(); store.dispose(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function pointer(canvas: HTMLElement, type: string, x: number, y: number, buttons = type === "pointerup" ? 0 : 1, button = 0) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button, buttons });
  Object.defineProperty(event, "pointerId", { value: 7 }); fireEvent(canvas, event);
}
function canvasControls() {
  const canvas = screen.getByLabelText("Visual editor photographs") as HTMLCanvasElement;
  Object.defineProperties(canvas, { setPointerCapture: { value: vi.fn() }, hasPointerCapture: { value: () => false }, releasePointerCapture: { value: vi.fn() } });
  return { canvas, click: (x: number, y: number) => { pointer(canvas, "pointerdown", x, y); pointer(canvas, "pointerup", x, y); } };
}

it("opens the axis modal only after two clicks, commits one edit, and supports undo/redo on a crop", () => {
  const image = store.visual.activePcb()!.images[0];
  store.visual.updateImageTransform(image.id, { crop: { x: 10, y: 10, w: 300, h: 200 } });
  const before = structuredClone(store.visual.activePcb()!.images[0]);
  render(() => <VisualPanel store={store} active />);
  fireEvent.click(screen.getByRole("button", { name: "Front" }));
  fireEvent.click(screen.getByRole("button", { name: "Rotate" }));
  const { canvas, click } = canvasControls();
  click(60, 70);
  pointer(canvas, "pointermove", 190, 120, 0);
  expect(screen.queryByRole("dialog")).toBeNull(); expect(store.visual.activePcb()!.images[0]).toEqual(before);
  click(190, 120);
  const modal = screen.getByRole("dialog", { name: "Straighten photograph" });
  fireEvent.click(within(modal).getByRole("radio", { name: "Vertical" }));
  fireEvent.click(within(modal).getByRole("button", { name: "Apply rotation" }));
  expect(store.visual.activePcb()!.images[0].rotation).toBeCloseTo(90 - Math.atan2(50, 130) * 180 / Math.PI, 8);
  expect(store.visual.activePcb()!.images[0].crop).toEqual(before.crop);
  store.undo(); expect(store.visual.activePcb()!.images[0]).toEqual(before);
  store.redo(); expect(store.visual.activePcb()!.images[0].rotation).toBeGreaterThan(60);
});

it("cancels the modal without edits and rejects confirmation after the target pose changes", () => {
  render(() => <VisualPanel store={store} active />);
  fireEvent.click(screen.getByRole("button", { name: "Front" })); fireEvent.click(screen.getByRole("button", { name: "Rotate" }));
  const { click } = canvasControls(), before = structuredClone(store.visual.activePcb()!.images[0]);
  click(60, 70); click(190, 120);
  fireEvent.keyDown(screen.getByRole("radio", { name: "Horizontal" }), { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull(); expect(store.visual.activePcb()!.images[0]).toEqual(before);
  click(60, 70); click(190, 120);
  store.visual.updateImageTransform(before.id, { rotation: 10 });
  fireEvent.click(screen.getByRole("button", { name: "Apply rotation" }));
  expect(store.visual.activePcb()!.images[0].rotation).toBe(10); expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("button", { name: "Rotate" }).getAttribute("aria-pressed")).toBe("false");
});

it("ignores an old modal reply after a new rotate procedure begins", () => {
  const prompts: Array<{ request: VisualToolPrompt; reply: (value: VisualToolResult) => void }> = [];
  const [tool, setTool] = createSignal<VisualToolId | null>("rotate");
  render(() => <VisualCanvas store={store} selected={store.visual.activePcb()!.images[0].id} select={() => {}} active opacityDraft={null} tool={tool()} flipX={false} flipY={false} onToolEnd={() => setTool(null)} onPrompt={(request, reply) => prompts.push({ request, reply })} />);
  const { click } = canvasControls(); click(60, 70); click(190, 120);
  setTool(null); setTool("rotate"); click(60, 70); click(190, 120);
  expect(prompts).toHaveLength(2);
  prompts[0].reply("vertical"); expect(store.visual.activePcb()!.images[0].rotation).toBeUndefined(); expect(tool()).toBe("rotate");
  prompts[1].reply("horizontal"); expect(store.visual.activePcb()!.images[0].rotation).toBeGreaterThan(330);
});

it.each(["release", "Escape", "pointercancel", "lostpointercapture"])("renders the real image during knob movement and handles %s without intermediate document edits", async finish => {
  // Two photos avoid the asynchronous single-photo auto-fit: initial view is scale=1, offset=30.
  store.visual.addImage(store.visual.activePcb()!.id, asset, "Back", 400, 300);
  let frame: FrameRequestCallback | undefined;
  vi.stubGlobal("requestAnimationFrame", vi.fn((cb: FrameRequestCallback) => { frame = cb; return 1; }));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  const bitmap = vi.fn(async () => ({ width: 400, height: 300, close: vi.fn() })); vi.stubGlobal("createImageBitmap", bitmap);
  const transforms: number[][] = [];
  const context = new Proxy({}, { get: (_, property) => (...args: unknown[]) => {
    if (property === "transform") transforms.push(args as number[]);
    if (property === "measureText") return { width: 100 };
  }, set: () => true }) as CanvasRenderingContext2D;
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(context);
  const [tool, setTool] = createSignal<VisualToolId | null>("rotate");
  const target = store.visual.activePcb()!.images[0];
  const screenPoint = initialVisualCamera(store.visual.activePcb()!.images, 800, 600);
  render(() => <VisualCanvas store={store} selected={target.id} select={() => {}} active opacityDraft={null} tool={tool()} flipX={false} flipY={false} onToolEnd={() => setTool(null)} onPrompt={() => {}} />);
  await waitFor(() => expect(bitmap).toHaveBeenCalled()); await Promise.resolve(); await Promise.resolve();
  const flush = () => { const cb = frame; frame = undefined; cb?.(0); };
  flush(); const { canvas } = canvasControls();
  const pointerAt = (type: string, x: number, y: number) => pointer(canvas, type, ...screenPoint(x, y));
  const before = JSON.stringify(store.doc()); transforms.length = 0;
  pointerAt("pointerdown", 305, 180); pointerAt("pointermove", 230, 255); flush();
  expect(transforms[0][0]).toBeCloseTo(0, 8); expect(transforms[0][1]).toBeCloseTo(1, 8);
  expect(transforms[0][2]).toBeCloseTo(-1, 8); expect(transforms[0][3]).toBeCloseTo(0, 8);
  expect(JSON.stringify(store.doc())).toBe(before);
  expect(bitmap).toHaveBeenCalledTimes(1); // pointer frames reuse decoded pixels
  if (finish === "release") {
    pointerAt("pointerup", 230, 255); expect(store.visual.activePcb()!.images[0].rotation).toBeCloseTo(90, 8);
    store.undo(); expect(JSON.stringify(store.doc())).toBe(before);
    store.redo(); expect(store.visual.activePcb()!.images[0].rotation).toBeCloseTo(90, 8);
    store.undo();
    pointerAt("pointerdown", 305, 180); pointerAt("pointerup", 230, 255);
    expect(store.visual.activePcb()!.images[0].rotation).toBeCloseTo(90, 8);
  } else {
    if (finish === "Escape") fireEvent.keyDown(canvas, { key: "Escape" });
    else pointerAt(finish, 230, 255);
    transforms.length = 0; flush(); expect(transforms[0].slice(0, 4)).toEqual([1, 0, 0, 1]);
    expect(JSON.stringify(store.doc())).toBe(before); expect(tool()).toBeNull();
  }
});
