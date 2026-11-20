import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createPlacementStore } from "../placement/store";
import { SEED_TYPES, type ProjectDoc } from "../placement/projectDoc";
import { VisualPanel } from "./VisualPanel";
import { sourceToWorld, worldToSource } from "./transform";
import type { VisualImage } from "./model";
import { initialVisualCamera } from "../../test-visual-camera";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false }));
vi.mock("../../bridge/project", async original => ({ ...await original<object>(), assetRead: vi.fn(async () => new ArrayBuffer(8)) }));
let store: ReturnType<typeof createPlacementStore>;
let reference: VisualImage, moving: VisualImage;
const refs = [[20, 20], [150, 20], [150, 120], [20, 120]] as const;
const other = refs.map(([x, y]) => [x + 300, y] as const);
beforeEach(async () => {
  localStorage.clear();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
  vi.spyOn(window, "confirm").mockReturnValue(true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 200, height: 160, close: vi.fn() })));
  const doc: ProjectDoc = { schemaVersion: 1, name: "Align", createdAt: "t", updatedAt: "t", types: SEED_TYPES, boards: [], components: [], assets: {} };
  store = createPlacementStore({ openProject: async () => ({ doc, assets: {}, path: "C:\\align.pcbre" }), save: vi.fn() });
  await store.openProject("C:\\align.pcbre"); store.configureAutosave({ enabled: false, delayMs: 2000 });
  const pcb = store.visual.activePcb()!;
  store.visual.addImage(pcb.id, { hash: "a".repeat(64), size: 8, name: "base.png" }, "Fixed reference", 200, 160);
  store.visual.addImage(pcb.id, { hash: "b".repeat(64), size: 8, name: "moving.png" }, "Moving photo", 200, 160);
  const [a, b] = store.visual.activePcb()!.images;
  store.visual.updateImage(a.id, { x: 0, y: 0, layerId: pcb.layers[0] });
  store.visual.updateImage(b.id, { x: 300, y: 0, layerId: pcb.layers[1] });
  [reference, moving] = structuredClone(store.visual.activePcb()!.images);
});
afterEach(() => { cleanup(); store.dispose(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function start() {
  const screenPoint = initialVisualCamera(store.visual.activePcb()!.images, 800, 600);
  render(() => <VisualPanel store={store} active />);
  fireEvent.click(screen.getByRole("button", { name: reference.name }));
  fireEvent.click(screen.getByRole("button", { name: "Align" }));
  const canvas = screen.getByLabelText("Visual editor photographs");
  Object.defineProperties(canvas, { setPointerCapture: { value: vi.fn() }, hasPointerCapture: { value: () => false }, releasePointerCapture: { value: vi.fn() } });
  return { canvas, click: (x: number, y: number, flipped = false) => {
    const [sx, sy] = screenPoint(x + 30, y + 30);
    for (const type of ["pointerdown", "pointerup"]) {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: flipped ? 800 - sx : sx, clientY: sy, button: 0, buttons: type === "pointerup" ? 0 : 1 });
      Object.defineProperty(event, "pointerId", { value: 7 }); fireEvent(canvas, event);
    }
  } };
}
const selectMoving = () => fireEvent.click(screen.getByRole("button", { name: moving.name }));
const images = () => store.visual.activePcb()!.images;

it.each(["sidebar", "canvas", "mirrored"])("keeps the first photo fixed and aligns the selected second photo through %s selection in one undo edit", mode => {
  // A locked reference is allowed because only the second photograph changes.
  store.visual.updateImage(reference.id, { locked: true }); reference = structuredClone(images()[0]);
  const { click } = start(); const before = JSON.stringify(store.doc());
  const flipped = mode === "mirrored";
  if (flipped) fireEvent.click(screen.getByRole("button", { name: "Flip view horizontally" }));
  for (const [x, y] of refs) click(x, y, flipped);
  if (mode === "canvas") click(330, 60); else selectMoving();
  expect(JSON.stringify(store.doc())).toBe(before);
  // Selecting a Back photo switches copper layers but keeps the reference points.
  if (mode !== "canvas") expect((screen.getByRole("combobox", { name: "Shown copper layer" }) as HTMLSelectElement).value).toBe(moving.layerId);
  for (const [x, y] of other.slice(0, 3)) click(x, y, flipped);
  expect(JSON.stringify(store.doc())).toBe(before);
  click(other[3][0], other[3][1], flipped);
  expect(images()[0]).toEqual(reference);
  const aligned = images()[1];
  for (let i = 0; i < 4; i++) {
    const landed = sourceToWorld(aligned, worldToSource(moving, { x: other[i][0], y: other[i][1] }));
    expect(landed.x).toBeCloseTo(refs[i][0], 7); expect(landed.y).toBeCloseTo(refs[i][1], 7);
  }
  expect(screen.getByRole("button", { name: "Align" }).getAttribute("aria-pressed")).toBe("false");
  store.undo(); expect(JSON.stringify(store.doc())).toBe(before);
  store.redo(); expect(images()[1]).toEqual(aligned); expect(images()[0]).toEqual(reference);
});

it("rejects off-photo points, the same photo and a locked moving photo without edits", () => {
  const { click, canvas } = start(); const before = JSON.stringify(store.doc());
  click(250, 220); // not on the reference
  for (const [x, y] of refs.slice(0, 3)) click(x, y);
  selectMoving(); // too early: no moving target is captured
  click(refs[3][0], refs[3][1]);
  fireEvent.click(screen.getByRole("button", { name: reference.name }));
  click(40, 40); expect(screen.getByText("Select a different photograph; the first photograph stays fixed")).toBeTruthy();
  store.visual.updateImage(moving.id, { locked: true });
  const locked = JSON.stringify(store.doc()); selectMoving();
  expect(screen.getByText("Unlock the photograph to align it to the reference")).toBeTruthy();
  for (const [x, y] of other) click(x, y);
  expect(JSON.stringify(store.doc())).toBe(locked);
  fireEvent.keyDown(canvas, { key: "Escape" });
  store.undo(); expect(JSON.stringify(store.doc())).toBe(before);
});

it("reselects an already-selected moving card after Backspace corrects a reference point", () => {
  const { click, canvas } = start();
  for (const [x, y] of refs) click(x, y);
  selectMoving(); fireEvent.keyDown(canvas, { key: "Backspace" });
  click(refs[3][0], refs[3][1]); selectMoving();
  for (const [x, y] of other) click(x, y);
  expect(images()[0]).toEqual(reference); expect(images()[1].x).toBeCloseTo(0, 7);
});

it.each(["reference pose", "moving pose", "moving lock", "reference deletion", "moving deletion"])("cancels stale alignment after %s changes", change => {
  const { click } = start();
  for (const [x, y] of refs) click(x, y);
  selectMoving(); click(other[0][0], other[0][1]);
  if (change === "reference pose") store.visual.updateImageTransform(reference.id, { rotation: 10 });
  else if (change === "moving pose") store.visual.updateImageTransform(moving.id, { rotation: 10 });
  else if (change === "moving lock") store.visual.updateImage(moving.id, { locked: true });
  else store.visual.deleteImage(change === "reference deletion" ? reference.id : moving.id);
  const before = JSON.stringify(store.doc());
  expect(screen.getByRole("button", { name: "Align" }).getAttribute("aria-pressed")).toBe("false");
  for (const [x, y] of other.slice(1)) click(x, y);
  expect(JSON.stringify(store.doc())).toBe(before);
});
