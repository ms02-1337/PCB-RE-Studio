import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, within, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { createPlacementStore, type CrossProbe } from "../placement/store";
import { fixtureComponent } from "../electrical/testFixtures";
import { SEED_TYPES, type ProjectDoc } from "../placement/projectDoc";
import { VisualPanel } from "./VisualPanel";
import { centerBoxOn } from "./VisualCanvas";
import { ValuePromptModal } from "./ValuePromptModal";
import userEvent from "@testing-library/user-event";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false }));
vi.mock("../../bridge/project", async (original) => ({ ...await original<object>(), assetRead: vi.fn(async () => new ArrayBuffer(0)) }));
// The full parallel suite can starve workers on slower machines (userEvent
// awaits setTimeout(0) between events), which falsely trips the 5s default.
vi.setConfig({ testTimeout: 20000 });
const asset = { hash: "a".repeat(64), size: 42, name: "photo.png" };
let store: ReturnType<typeof createPlacementStore>;
beforeEach(async () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  localStorage.clear(); // isolate the persisted copper placement defaults
  const doc: ProjectDoc = { schemaVersion: 1, name: "Test", createdAt: "t", updatedAt: "t", types: SEED_TYPES, boards: [], components: [], assets: {} };
  store = createPlacementStore({ openProject: async () => ({ doc, assets: {}, path: "C:\\test.pcbre" }), save: vi.fn() });
  await store.openProject("C:\\test.pcbre");
  store.configureAutosave({ enabled: false, delayMs: 2000 });
});
afterEach(() => { store.dispose(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
it("flips both axes through focused controls and supports undo", async () => {
  const user = userEvent.setup();
  const ctx = new Proxy({}, { get: (_, key) => () => key === "measureText" ? { width: 100 } : undefined, set: () => true }) as CanvasRenderingContext2D;
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(ctx);
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 100, height: 80, close: vi.fn() })));
  store.visual.addImage(store.visual.activePcb()!.id, asset, "Front", 100, 80);
  render(() => <VisualPanel store={store} active />);
  await user.click(screen.getByText("Flip"));
  const horizontal = screen.getByRole("checkbox", { name: "Horizontal" });
  const vertical = screen.getByRole("checkbox", { name: "Vertical" });
  await waitFor(() => expect(horizontal.hasAttribute("disabled")).toBe(false));
  await user.click(horizontal);
  expect(store.visual.activePcb()!.images[0].flipH).toBe(true);
  expect(screen.getByRole("checkbox", { name: "Horizontal" })).toBe(horizontal);
  expect(document.activeElement).toBe(horizontal);
  expect(screen.getByText("Flip").closest("details")!.open).toBe(true);
  await user.click(vertical);
  expect(screen.getByRole("checkbox", { name: "Vertical" })).toBe(vertical);
  expect(document.activeElement).toBe(vertical);
  expect(store.visual.activePcb()!.images[0]).toMatchObject({ flipH: true, flipV: true });
  store.undo(); expect(store.visual.activePcb()!.images[0]).toMatchObject({ flipH: true, flipV: false });
  await user.click(screen.getByRole("checkbox", { name: "Horizontal" }));
  expect(store.visual.activePcb()!.images[0].flipH).toBe(false);
  await user.click(screen.getByRole("button", { name: "Lock Front" }));
  await user.click(screen.getByText("Flip"));
  const lockedHorizontal = screen.getByRole("checkbox", { name: "Horizontal" });
  expect(lockedHorizontal.hasAttribute("disabled")).toBe(true);
  await user.click(lockedHorizontal);
  expect(store.visual.activePcb()!.images[0].flipH).toBe(false);
});
it("dismisses the flip menu when focus leaves for a non-DOM target", () => {
  store.visual.addImage(store.visual.activePcb()!.id, asset, "Front", 100, 80);
  render(() => <VisualPanel store={store} active />);
  const details = screen.getByText("Flip").closest("details")!;
  details.open = true;
  const errors: unknown[] = [];
  const capture = (event: ErrorEvent) => { errors.push(event.error); event.preventDefault(); };
  window.addEventListener("error", capture);
  try {
    fireEvent.focusOut(screen.getByRole("checkbox", { name: "Horizontal" }), { relatedTarget: new document.defaultView!.EventTarget() });
    expect(errors).toEqual([]);
    expect(details.open).toBe(false);
  } finally { window.removeEventListener("error", capture); }
});
it("shows the tool toolbar with gated enablement and independent PCB tabs", () => {
  render(() => <VisualPanel store={store} active />);
  const tools = screen.getByRole("toolbar", { name: "Visual editor tools" });
  expect(within(tools).getByRole("heading", { name: "Visual Editor" })).toBeTruthy();
  const buttons = within(tools).getAllByRole("button");
  // The copper placement tools are icon-only (aria-labels carry their names).
  expect(buttons.map((button) => button.textContent)).toEqual([
    "", "", "", "", "",
    "Measure", "Calibrate", "Rotate", "Align", "Crop", "Resize", "Deskew",
    "", "", "", "▾", "",
  ]);
  expect(within(tools).getAllByRole("button").slice(0, 5).map((button) => button.getAttribute("aria-label"))).toEqual(["Select", "Place trace", "Place zone", "Place via", "Place component"]);
  // Measure is always enabled; the photograph tools stay gated.
  expect(buttons[5].hasAttribute("disabled")).toBe(false);
  expect(buttons.slice(6, 12).every((button) => button.hasAttribute("disabled"))).toBe(true);
  // Add image moved out of the toolbar into the Images heading; browser
  // preview (isTauri false) keeps it disabled.
  const addImage = screen.getByRole("button", { name: "Add image" });
  expect(tools.contains(addImage)).toBe(false);
  expect(addImage.closest(".ve-heading")).toBeTruthy();
  expect(addImage.hasAttribute("disabled")).toBe(true);
  expect(within(tools).getByRole("button", { name: "Flip view horizontally" }).hasAttribute("disabled")).toBe(false);
  expect(within(tools).getByRole("button", { name: "Flip view vertically" }).hasAttribute("disabled")).toBe(false);
  expect(within(tools).getByRole("button", { name: "Flip board view" }).hasAttribute("disabled")).toBe(false);

  // Overlay visibility and transparency dropdown button in the toolbar.
  const overlaysBtn = within(tools).getByRole("button", { name: "Overlays and transparency" });
  expect(overlaysBtn.hasAttribute("disabled")).toBe(false);
  expect(overlaysBtn.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(overlaysBtn);
  expect(overlaysBtn.getAttribute("aria-expanded")).toBe("true");

  // Overlay visibility toggles sit inside the dropdown, unpressed by default.
  for (const name of ["components", "traces", "vias", "zones"]) {
    const toggle = screen.getByRole("button", { name: `Hide ${name}` });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(toggle.hasAttribute("disabled")).toBe(false);
  }
  // The references toggle hides references/footprint text: view-only, unpressed
  // by default, and flips its accessible name like the overlay family.
  const labels = screen.getByRole("button", { name: "Hide references" });
  expect(labels.hasAttribute("disabled")).toBe(false);
  fireEvent.click(labels);
  expect(labels.getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("button", { name: "Show references" })).toBe(labels);
  fireEvent.click(screen.getByRole("button", { name: "Show references" }));
  expect(labels.getAttribute("aria-pressed")).toBe("false");

  // Opacity sliders exist for all overlays and master "All elements".
  const masterSlider = screen.getByRole("slider", { name: "All overlays opacity" });
  expect(masterSlider).toBeTruthy();
  fireEvent.input(masterSlider, { target: { value: "50" } });
  expect(screen.getByRole("slider", { name: "traces opacity" })).toHaveProperty("value", "50");

  expect(screen.getByRole("complementary", { name: "Selection details" }).textContent).toContain("Calibrate the PCB");
  // Collapsing the Images sidebar hides the heading Add image button.
  fireEvent.click(screen.getByRole("button", { name: "Hide images" }));
  expect(screen.queryByRole("button", { name: "Add image" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show images" }));
  expect(screen.getByRole("button", { name: "Add image" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Add visual PCB" }));
  expect(store.visual.editor()!.pcbs).toHaveLength(2); expect(store.mappingTabs()).toHaveLength(1);
});
it("enables tools only for a selection, gates transforms on lock and toggles aria-pressed", () => {
  store.visual.addImage(store.visual.activePcb()!.id, asset, "Front", 100, 80);
  render(() => <VisualPanel store={store} active />);
  const toolButtons = ["Measure", "Calibrate", "Rotate", "Align", "Crop", "Resize", "Deskew"].map((name) => screen.getByRole("button", { name }));
  // Measure is always available, even with nothing selected.
  expect(toolButtons[0].hasAttribute("disabled")).toBe(false);
  for (const button of toolButtons.slice(1)) expect(button.hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Front" }));
  for (const button of toolButtons) expect(button.hasAttribute("disabled")).toBe(false);
  const measure = screen.getByRole("button", { name: "Measure" });
  fireEvent.click(measure);
  expect(measure.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(measure);
  expect(measure.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: "Lock Front" }));
  for (const name of ["Rotate", "Crop", "Resize", "Deskew"]) expect(screen.getByRole("button", { name }).hasAttribute("disabled")).toBe(true);
  for (const name of ["Measure", "Calibrate", "Align"]) expect(screen.getByRole("button", { name }).hasAttribute("disabled")).toBe(false);
  expect(screen.getByRole("button", { name: "Deskew" }).title).toBe("Deskew: unlock the photograph first");
});
it("flips the view without marking the project dirty and resets on scene change", () => {
  store.visual.addImage(store.visual.activePcb()!.id, asset, "Front", 100, 80);
  render(() => <VisualPanel store={store} active />);
  const before = JSON.stringify(store.doc());
  const saveBefore = store.saveState();
  const flipH = screen.getByRole("button", { name: "Flip view horizontally" });
  const flipV = screen.getByRole("button", { name: "Flip view vertically" });
  expect(flipH.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(flipH);
  expect(flipH.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(flipV);
  expect(flipV.getAttribute("aria-pressed")).toBe("true");
  expect(store.saveState()).toBe(saveBefore);
  expect(JSON.stringify(store.doc())).toBe(before);
  store.visual.addPcb();
  expect(flipH.getAttribute("aria-pressed")).toBe("false");
  expect(flipV.getAttribute("aria-pressed")).toBe("false");
});
it("edits independent card settings and leaves details empty", () => {
  store.visual.addImage(store.visual.activePcb()!.id, asset, "Front", 100, 80);
  render(() => <VisualPanel store={store} active />);
  fireEvent.click(screen.getByRole("button", { name: "Hide Front" }));
  expect(store.visual.activePcb()!.images[0].visible).toBe(false);
  const slider = screen.getByRole("slider", { name: "Opacity for Front" });
  fireEvent.input(slider, { target: { value: "35" } }); fireEvent.change(slider, { target: { value: "35" } });
  expect(store.visual.activePcb()!.images[0].opacity).toBe(0.35);
  fireEvent.click(screen.getByRole("button", { name: "Lock Front" }));
  expect(store.visual.activePcb()!.images[0].locked).toBe(true);
  expect(screen.getByRole("checkbox", { name: "Horizontal", hidden: true }).hasAttribute("disabled")).toBe(true);
  fireEvent.dblClick(screen.getByRole("button", { name: "Front" }));
  fireEvent.input(screen.getByRole("textbox", { name: "Image name" }), { target: { value: "New name" } });
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Image name" }), { key: "Enter" });
  expect(store.visual.activePcb()!.images[0].name).toBe("New name");
});
it("switches the shown copper layer from a card's Layer dropdown", () => {
  store.visual.addImage(store.visual.activePcb()!.id, asset, "Front", 100, 80);
  render(() => <VisualPanel store={store} active />);
  const layers = store.visual.activePcb()!.layers;
  const card = screen.getByRole("combobox", { name: "Layer for Front" }) as HTMLSelectElement;
  const toolbar = screen.getByRole("combobox", { name: "Shown copper layer" }) as HTMLSelectElement;
  expect(toolbar.value).toBe(layers[0]);
  fireEvent.change(card, { target: { value: layers[1] } });
  expect(store.visual.activePcb()!.images[0].layerId).toBe(layers[1]);
  expect(toolbar.value).toBe(layers[1]);
  // Unassigned clears the image's layer but never switches the drawing layer.
  fireEvent.change(card, { target: { value: "" } });
  expect(store.visual.activePcb()!.images[0].layerId).toBeUndefined();
  expect(toolbar.value).toBe(layers[1]);
});
it("flips the shown board side between the front and back outer layers", () => {
  store.visual.resizeLayers(3);
  const [front, inner, back] = store.visual.activePcb()!.layers;
  store.visual.addImage(store.visual.activePcb()!.id, asset, "Front photo", 100, 80);
  store.visual.addImage(store.visual.activePcb()!.id, asset, "Back photo", 100, 80);
  store.visual.updateImage(store.visual.activePcb()!.images[0].id, { layerId: front });
  store.visual.updateImage(store.visual.activePcb()!.images[1].id, { layerId: back });
  render(() => <VisualPanel store={store} active />);
  const before = JSON.stringify(store.doc());
  const saveBefore = store.saveState();
  const flip = screen.getByRole("button", { name: "Flip board view" });
  const toolbar = screen.getByRole("combobox", { name: "Shown copper layer" }) as HTMLSelectElement;
  expect(toolbar.value).toBe(front);
  expect(flip.getAttribute("aria-pressed")).toBe("false");
  expect(flip.title).toContain("showing front");
  fireEvent.click(flip);
  expect(toolbar.value).toBe(back);
  expect(flip.getAttribute("aria-pressed")).toBe("true");
  expect(flip.title).toContain("showing back");
  fireEvent.click(flip);
  expect(toolbar.value).toBe(front);
  expect(flip.getAttribute("aria-pressed")).toBe("false");
  // Inner-layer views count as the back side; a flip lands on the front.
  fireEvent.change(toolbar, { target: { value: inner } });
  expect(flip.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(flip);
  expect(toolbar.value).toBe(front);
  // Side switching is view-only: no document or save-state change.
  expect(store.saveState()).toBe(saveBefore);
  expect(JSON.stringify(store.doc())).toBe(before);
  // A single-layer PCB has no back side to flip to.
  store.visual.resizeLayers(1);
  expect(flip.hasAttribute("disabled")).toBe(true);
});
it("confirms assigned inner-layer removal and can cancel it", () => {
  store.visual.resizeLayers(8); store.visual.addImage(store.visual.activePcb()!.id, asset, "Inner", 100, 80);
  store.visual.updateImage(store.visual.activePcb()!.images[0].id, { layerId: store.visual.activePcb()!.layers[5] });
  render(() => <VisualPanel store={store} active />);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  fireEvent.click(screen.getByRole("button", { name: "Visual editor settings" }));
  fireEvent.change(screen.getByRole("spinbutton", { name: "Copper layers" }), { target: { value: "4" } });
  expect(confirm).toHaveBeenCalled(); expect(store.visual.activePcb()!.layers).toHaveLength(8);
  confirm.mockReturnValue(true); fireEvent.change(screen.getByRole("spinbutton", { name: "Copper layers" }), { target: { value: "4" } });
  expect(store.visual.activePcb()!.images[0].layerId).toBeUndefined();
});
it("groups opacity gestures in one undo entry and preserves image settings across save/reopen", async () => {
  store.visual.addImage(store.visual.activePcb()!.id, asset, "Front", 100, 80);
  render(() => <VisualPanel store={store} active />);
  const slider = screen.getByRole("slider", { name: "Opacity for Front" });
  fireEvent.input(slider, { target: { value: "80" } }); fireEvent.input(slider, { target: { value: "40" } }); fireEvent.change(slider, { target: { value: "40" } });
  expect(store.visual.activePcb()!.images[0].opacity).toBe(0.4); store.undo(); expect(store.visual.activePcb()!.images[0].opacity).toBe(1); store.redo();
  const snapshot = JSON.parse(JSON.stringify(store.doc())) as ProjectDoc;
  const reopened = createPlacementStore({ openProject: async () => ({ doc: snapshot, assets: snapshot.assets, path: "C:\\test.pcbre" }) });
  await reopened.openProject("C:\\test.pcbre"); expect(reopened.visual.activePcb()!.images[0].opacity).toBe(0.4); reopened.dispose();
});
it("opens settings only in a modal and contains/restores keyboard focus", () => {
  render(() => <VisualPanel store={store} active />);
  expect(screen.queryByRole("spinbutton")).toBeNull();
  const settings = screen.getByRole("button", { name: "Visual editor settings" });
  fireEvent.click(settings);
  const dialog = screen.getByRole("dialog", { name: "Visual editor settings" });
  const field = within(dialog).getByRole("spinbutton", { name: "Copper layers" });
  expect(document.activeElement).toBe(field);
  fireEvent.keyDown(field, { key: "Tab", shiftKey: true });
  const close = within(dialog).getByRole("button", { name: "Close" });
  expect(document.activeElement).toBe(close);
  fireEvent.keyDown(close, { key: "Tab" }); expect(document.activeElement).toBe(field);
  fireEvent.change(field, { target: { value: "8" } }); expect(store.visual.activePcb()!.layers).toHaveLength(8);
  fireEvent.change(field, { target: { value: "1025" } }); expect((field as HTMLInputElement).value).toBe("8");
  fireEvent.keyDown(field, { key: "Escape" }); expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(settings);
  fireEvent.click(settings); fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(settings); fireEvent.click(screen.getByRole("dialog").parentElement!);
  expect(screen.queryByRole("dialog")).toBeNull(); expect(document.activeElement).toBe(settings);
});
it("edits copper placement defaults from the settings modal and live-syncs them", () => {
  store.visual.calibratePcb(10);
  render(() => <VisualPanel store={store} active />);
  fireEvent.click(screen.getByRole("button", { name: "Visual editor settings" }));
  const dialog = screen.getByRole("dialog", { name: "Visual editor settings" });
  const width = within(dialog).getByRole("spinbutton", { name: "Default trace width (mm)" });
  fireEvent.change(width, { target: { value: "0.8" } });
  expect(JSON.parse(localStorage.getItem("pcb-re-studio.copper-defaults")!)).toMatchObject({ traceWidthMm: 0.8 });
  // Invalid entries revert instead of persisting: drill above diameter.
  const drill = within(dialog).getByRole("spinbutton", { name: "Default via drill (mm)" });
  fireEvent.change(drill, { target: { value: "5" } });
  expect((drill as HTMLInputElement).value).toBe("0.5");
  fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
  // The placement parameters pick the new default up without a remount.
  fireEvent.click(screen.getByRole("button", { name: "Place trace" }));
  expect((screen.getByRole("spinbutton", { name: "Trace width (mm)" }) as HTMLInputElement).value).toBe("0.8");
});
it("closes stale settings on PCB, workspace and project changes", async () => {  const { createSignal } = await import("solid-js");
  const [active, setActive] = createSignal(true);
  render(() => <VisualPanel store={store} active={active()} />);
  const settings = screen.getByRole("button", { name: "Visual editor settings" });
  fireEvent.click(settings); store.visual.addPcb(); expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(settings); setActive(false); expect(screen.queryByRole("dialog")).toBeNull();
  setActive(true); fireEvent.click(settings); await store.openProject("C:\\test.pcbre");
  expect(screen.queryByRole("dialog")).toBeNull();
});
it("warns before transforming a warped photograph and honors declining", () => {
  store.visual.addImage(store.visual.activePcb()!.id, asset, "Front", 100, 80);
  const image = store.visual.activePcb()!.images[0];
  store.visual.updateImageTransform(image.id, { warp: { a: 1.04, b: 0.01, c: 0, d: 1 } });
  render(() => <VisualPanel store={store} active />);
  fireEvent.click(screen.getByRole("button", { name: "Front" }));
  const rotate = screen.getByRole("button", { name: "Rotate" });
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  fireEvent.click(rotate);
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(confirm.mock.calls[0][0]).toContain("Front");
  expect(confirm.mock.calls[0][0]).toContain("alignments");
  expect(rotate.getAttribute("aria-pressed")).toBe("false");
  confirm.mockReturnValue(true);
  fireEvent.click(rotate);
  expect(rotate.getAttribute("aria-pressed")).toBe("true");
  // Measure needs no rewarp confirmation even while warps exist.
  fireEvent.click(screen.getByRole("button", { name: "Measure" }));
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("button", { name: "Measure" }).getAttribute("aria-pressed")).toBe("true");
  expect(rotate.getAttribute("aria-pressed")).toBe("false");
});
it("warns when any sibling photograph carries a warp", () => {
  store.visual.addImage(store.visual.activePcb()!.id, asset, "Front", 100, 80);
  store.visual.addImage(store.visual.activePcb()!.id, asset, "Back", 100, 80);
  store.visual.updateImageTransform(store.visual.activePcb()!.images[1].id, { warp: { a: 1, b: 0.05, c: 0, d: 1 } });
  render(() => <VisualPanel store={store} active />);
  fireEvent.click(screen.getByRole("button", { name: "Front" }));
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const crop = screen.getByRole("button", { name: "Crop" });
  fireEvent.click(crop);
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(crop.getAttribute("aria-pressed")).toBe("false");
});

/** AC18: Deskew behaves like the other transform tools — gated on an
 * unlocked photograph selection, toggled via aria-pressed, and guarded by
 * the rewarp confirmation when the selected photograph or any sibling
 * carries a warp or perspective. */
it("gates Deskew on an unlocked photograph and warns before re-warping", () => {
  store.visual.addImage(store.visual.activePcb()!.id, asset, "Front", 100, 80);
  store.visual.addImage(store.visual.activePcb()!.id, asset, "Back", 100, 80);
  render(() => <VisualPanel store={store} active />);
  const deskew = screen.getByRole("button", { name: "Deskew" });
  // No photograph selected: disabled with a select-first hint.
  expect(deskew.hasAttribute("disabled")).toBe(true);
  expect(deskew.title).toBe("Deskew: select a photograph first");
  fireEvent.click(screen.getByRole("button", { name: "Front" }));
  expect(deskew.hasAttribute("disabled")).toBe(false);
  expect(deskew.title).toBe("Straighten the photograph by dragging its 4 corner handles");
  // Tool activation toggles aria-pressed like the other photograph tools.
  fireEvent.click(deskew);
  expect(deskew.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(deskew);
  expect(deskew.getAttribute("aria-pressed")).toBe("false");
  // A locked selection disables the tool with an unlock hint.
  store.visual.updateImage(store.visual.activePcb()!.images[0].id, { locked: true });
  expect(deskew.hasAttribute("disabled")).toBe(true);
  expect(deskew.title).toBe("Deskew: unlock the photograph first");
  store.visual.updateImage(store.visual.activePcb()!.images[0].id, { locked: false });
  // A perspective on the selected photograph itself prompts; declining keeps
  // the tool off, accepting activates it.
  store.visual.updateImageTransform(store.visual.activePcb()!.images[0].id, {
    perspective: { a: 1.02, b: 0.001, c: 0.5, d: -0.001, e: 1.01, f: -0.25, g: 0.000001, h: 0.000002 },
  });
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  fireEvent.click(deskew);
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(confirm.mock.calls[0][0]).toContain("Front");
  expect(deskew.getAttribute("aria-pressed")).toBe("false");
  confirm.mockReturnValue(true);
  fireEvent.click(deskew);
  expect(deskew.getAttribute("aria-pressed")).toBe("true");
  // Toggling off again is free (no new confirmation); a clean selection with
  // only a SIBLING perspective still warns before starting.
  fireEvent.click(deskew);
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(deskew.getAttribute("aria-pressed")).toBe("false");
  store.visual.updateImageTransform(store.visual.activePcb()!.images[0].id, { perspective: null });
  // Only the sibling carries a perspective now: the warning still applies.
  store.visual.updateImageTransform(store.visual.activePcb()!.images[1].id, {
    perspective: { a: 1.02, b: 0.001, c: 0.5, d: -0.001, e: 1.01, f: -0.25, g: 0.000001, h: 0.000002 },
  });
  confirm.mockReturnValue(false);
  fireEvent.click(deskew);
  expect(confirm).toHaveBeenCalledTimes(3);
  expect(deskew.getAttribute("aria-pressed")).toBe("false");
});

describe("ValuePromptModal contract", () => {
  const mount = (confirm: () => void, cancel: () => void, skipLabel?: string) => {
    const opener = document.createElement("button");
    opener.textContent = "Opener"; document.body.append(opener); opener.focus();
    const view = render(() => <ValuePromptModal title="Calibrate PCB scale" message="Measured 50.0 px. Enter the real length in mm:" unit="mm" skipLabel={skipLabel} onConfirm={confirm} onCancel={cancel} restoreFocusTo={opener} />);
    return { opener, view, input: screen.getByRole("textbox", { name: "Value in mm" }) as HTMLInputElement };
  };
  it("autofocuses, rejects invalid input inline and confirms on Enter", () => {
    const onConfirm = vi.fn(), onCancel = vi.fn();
    const { opener, input } = mount(onConfirm, onCancel);
    expect(document.activeElement).toBe(input);
    fireEvent.input(input, { target: { value: "junk" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("positive");
    fireEvent.input(input, { target: { value: "-3" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeNull();
    fireEvent.input(input, { target: { value: "25" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onConfirm).toHaveBeenCalledWith(25);
    expect(document.activeElement).toBe(opener);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onCancel).toHaveBeenCalled();
    expect(document.activeElement).toBe(opener);
  });
  it("closes on Escape, Cancel and backdrop and traps Tab focus", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn(), onCancel = vi.fn();
    const { opener, view, input } = mount(onConfirm, onCancel, "Skip this axis");
    const dialog = screen.getByRole("dialog", { name: "Calibrate PCB scale" });
    const buttons = within(dialog).getAllByRole("button");
    expect(buttons.map((button) => button.textContent)).toEqual(["Cancel", "Skip this axis", "Confirm"]);
    await user.tab({ shift: true });
    expect(document.activeElement?.textContent).toBe("Confirm");
    await user.tab();
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(2);
    fireEvent.click(view.container.querySelector(".overlay")!);
    expect(onCancel).toHaveBeenCalledTimes(3);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(opener);
  });
  it("sends the skip reply as zero", () => {
    const onConfirm = vi.fn();
    const { input } = mount(onConfirm, vi.fn(), "Skip this axis");
    fireEvent.click(screen.getByRole("button", { name: "Skip this axis" }));
    expect(onConfirm).toHaveBeenCalledWith(0);
    expect(input.value).toBe("");
  });
});

/** Canvas pointer helper: MouseEvent + pointer fields (jsdom has no
 * PointerEvent constructor), with capture stubs like the reorder fixture. */
function canvasFixture() {
  store.visual.addImage(store.visual.activePcb()!.id, asset, "Front", 100, 80);
  const view = render(() => <VisualPanel store={store} active />);
  fireEvent.click(screen.getByRole("button", { name: "Front" }));
  const canvas = view.container.querySelector("canvas")!;
  vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
  Object.defineProperties(canvas, {
    setPointerCapture: { value: vi.fn() },
    hasPointerCapture: { value: () => false },
    releasePointerCapture: { value: vi.fn() },
  });
  const pointer = (type: string, x: number, y: number) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y });
    Object.defineProperty(event, "pointerId", { value: 3 });
    Object.defineProperty(event, "buttons", { value: type === "pointerup" ? 0 : 1 });
    fireEvent(canvas, event);
  };
  return { canvas, pointer, view };
}

// The two flows below exercise the full canvas → controller → modal → store
// path. They depend on the real toolController implementation (sibling-owned);
// with the placeholder controller they fail at the first dialog lookup.
it("calibrates the PCB through the canvas calibrate flow and the value modal", async () => {
  const { pointer } = canvasFixture();
  fireEvent.click(screen.getByRole("button", { name: "Calibrate" }));
  expect(screen.getByRole("button", { name: "Calibrate" }).getAttribute("aria-pressed")).toBe("true");
  pointer("pointerdown", 100, 100);
  pointer("pointermove", 150, 100);
  pointer("pointerup", 150, 100);
  const dialog = await screen.findByRole("dialog", { name: "Calibrate PCB scale" });
  expect(within(dialog).getByText("Measured 50.0 px. Enter the real length in mm:")).toBeTruthy();
  fireEvent.input(within(dialog).getByRole("textbox", { name: "Value in mm" }), { target: { value: "5" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
  expect(store.visual.activePcb()!.pxPerMm).toBeCloseTo(10, 6);
});
it("keeps the tool alive when the modal is dismissed with Escape", async () => {
  const { pointer } = canvasFixture();
  fireEvent.click(screen.getByRole("button", { name: "Calibrate" }));
  pointer("pointerdown", 100, 100);
  pointer("pointerup", 150, 100);
  const dialog = await screen.findByRole("dialog", { name: "Calibrate PCB scale" });
  fireEvent.keyDown(within(dialog).getByRole("textbox", { name: "Value in mm" }), { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("button", { name: "Calibrate" }).getAttribute("aria-pressed")).toBe("true");
});

/** Align guidance: any exit that would discard placed align points (toolbar
 * toggle-off, switching tools, the copper Select button) confirms first, and
 * declining keeps the procedure alive. A clean toggle-off stays free. */
it("confirms before discarding placed align points and keeps the tool on decline", () => {
  const { pointer } = canvasFixture();
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const align = () => screen.getByRole("button", { name: "Align" });
  fireEvent.click(align());
  expect(align().getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(align()); // clean toggle-off: nothing placed yet
  expect(align().getAttribute("aria-pressed")).toBe("false");
  expect(confirm).not.toHaveBeenCalled();
  fireEvent.click(align());
  for (const [x, y] of [[40, 40], [90, 40], [90, 70], [40, 70]]) {
    pointer("pointerdown", x, y);
    pointer("pointerup", x, y);
  }
  fireEvent.click(align()); // toggle-off with half the procedure placed
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(confirm.mock.calls[0][0]).toContain("4 of 8");
  expect(align().getAttribute("aria-pressed")).toBe("true"); // decline kept it
  fireEvent.click(screen.getByRole("button", { name: "Rotate" })); // switch tools
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(align().getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Select" })); // copper row
  expect(confirm).toHaveBeenCalledTimes(3);
  expect(align().getAttribute("aria-pressed")).toBe("true");
  confirm.mockReturnValue(true);
  fireEvent.click(align()); // accepting proceeds with the discard
  expect(align().getAttribute("aria-pressed")).toBe("false");
});
it("skips a resize axis with zero and commits nothing yet", async () => {
  const { pointer } = canvasFixture();
  fireEvent.click(screen.getByRole("button", { name: "Resize" }));
  pointer("pointerdown", 100, 100);
  pointer("pointerup", 150, 100);
  const dialog = await screen.findByRole("dialog", { name: "Set real width" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Skip this axis" }));
  expect(store.visual.activePcb()!.images[0].warp).toBeUndefined();
  pointer("pointerdown", 100, 100);
  pointer("pointerup", 100, 150);
  const second = await screen.findByRole("dialog", { name: "Set real height" });
  fireEvent.keyDown(within(second).getByRole("textbox", { name: "Value in mm" }), { key: "Escape" });
  expect(store.visual.activePcb()!.images[0].warp).toBeUndefined();
});

function pointer(target: HTMLElement, type: string, x: number, y: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y });
  Object.defineProperty(event, "pointerId", { value: 1 });
  fireEvent(target, event);
}
function reorderFixture() {
  store.visual.addImage(store.visual.activePcb()!.id, asset, "First", 100, 80);
  store.visual.addImage(store.visual.activePcb()!.id, asset, "Second", 100, 80);
  const view = render(() => <VisualPanel store={store} active />);
  const handle = screen.getByRole("button", { name: "Reorder First" });
  const source = handle.closest<HTMLElement>("article")!;
  const target = screen.getByRole("button", { name: "Second" }).closest<HTMLElement>("article")!;
  Object.defineProperties(handle, {
    setPointerCapture: { value: vi.fn() }, hasPointerCapture: { value: () => true }, releasePointerCapture: { value: vi.fn() },
  });
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: vi.fn(() => target) });
  return { ...view, handle, source, target };
}
it("previews pointer reorder without changing order, commits once and supports undo", () => {
  const { handle, source, target } = reorderFixture();
  const original = store.visual.activePcb()!.images.map((image) => image.id);
  pointer(handle, "pointerdown", 10, 10);
  pointer(handle, "pointermove", 11, 11);
  expect(source.classList.contains("is-dragging")).toBe(false);
  pointer(handle, "pointermove", 10, 100);
  expect(source.classList.contains("is-dragging")).toBe(true);
  expect(target.classList.contains("is-drop-target")).toBe(true);
  expect(store.visual.activePcb()!.images.map((image) => image.id)).toEqual(original);
  pointer(handle, "pointerup", 10, 100);
  expect(store.visual.activePcb()!.images.map((image) => image.id)).toEqual([...original].reverse());
  store.undo(); expect(store.visual.activePcb()!.images.map((image) => image.id)).toEqual(original);
});
it.each(["pointercancel", "lostpointercapture", "escape", "outside"])("cancels reorder for %s", (reason) => {
  const { handle, target } = reorderFixture();
  const original = store.visual.activePcb()!.images.map((image) => image.id);
  pointer(handle, "pointerdown", 10, 10); pointer(handle, "pointermove", 10, 100);
  if (reason === "escape") fireEvent.keyDown(handle, { key: "Escape" });
  else if (reason === "outside") Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => null });
  else pointer(handle, reason, 10, 100);
  pointer(handle, "pointerup", 10, 100);
  expect(store.visual.activePcb()!.images.map((image) => image.id)).toEqual(original);
  expect(target.classList.contains("is-drop-target")).toBe(false);
});
it("keeps keyboard reorder and visibly marks a closed locked icon", async () => {
  const { handle } = reorderFixture();
  const unlockedPath = screen.getByRole("button", { name: "Lock First" }).querySelector("path")!.getAttribute("d");
  fireEvent.click(screen.getByRole("button", { name: "Lock First" }));
  const locked = screen.getByRole("button", { name: "Unlock First" });
  expect(locked.classList.contains("is-locked")).toBe(true);
  expect(locked.getAttribute("aria-pressed")).toBe("true");
  expect(locked.querySelector("path")!.getAttribute("d")).not.toBe(unlockedPath);
  const original = store.visual.activePcb()!.images.map((image) => image.id);
  fireEvent.keyDown(screen.getByRole("button", { name: "Reorder First" }), { key: "ArrowUp" });
  expect(store.visual.activePcb()!.images.map((image) => image.id)).toEqual([...original].reverse());
  expect(handle.hasAttribute("draggable")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Unlock First" }));
  expect(screen.getByRole("button", { name: "Lock First" }).classList.contains("is-locked")).toBe(false);
});

it("mirrors all photos, blocks locks, and cancels the existing-work warning", () => {
  store.visual.addImage(store.visual.activePcb()!.id, asset, "Front", 100, 80);
  store.visual.addImage(store.visual.activePcb()!.id, asset, "Back", 200, 120);
  render(() => <VisualPanel store={store} active />);
  const button = screen.getByRole("button", { name: "Mirror all photographs horizontally" });
  expect(button.querySelector("svg.action-icon")).toBeTruthy();
  expect(button.textContent).toBe("");
  fireEvent.click(screen.getByRole("button", { name: "Measure" }));
  fireEvent.click(button);
  expect(screen.getByRole("button", { name: "Measure" }).getAttribute("aria-pressed")).toBe("false");
  expect(store.visual.activePcb()!.images.every(image => image.warp?.a === -1)).toBe(true);
  const second = store.visual.activePcb()!.images[1];
  store.visual.updateImage(second.id, { locked: true, visible: false });
  expect(button.hasAttribute("disabled")).toBe(true);
  expect(button.title).toContain("Unlock all");
  store.visual.updateImage(second.id, { locked: false });
  const pcb = structuredClone(JSON.parse(JSON.stringify(store.visual.activePcb()!)));
  pcb.vias = [{ id: "via", x: 10, y: 10, diameter: 10, drill: 4 }];
  store.visual.replacePcb(pcb);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const before = JSON.stringify(store.doc());
  fireEvent.click(button);
  expect(confirm).toHaveBeenCalled();
  expect(JSON.stringify(store.doc())).toBe(before);
});

it("centers a world box in view with the zoom clamped", () => {
  // Comfortable margin, centered on both axes
  const centered = centerBoxOn({ left: 0, right: 10, top: 0, bottom: 10 }, 200, 200);
  expect(centered.scale).toBe(8);
  expect(centered.offsetX + 5 * centered.scale).toBe(100);
  expect(centered.offsetY + 5 * centered.scale).toBe(100);

  // Tiny elements never zoom in unbounded
  expect(centerBoxOn({ left: 0, right: 1, top: 0, bottom: 1 }, 2000, 2000).scale).toBe(8);

  // Large elements zoom out to fit and stay centered
  const wide = centerBoxOn({ left: 0, right: 1000, top: 0, bottom: 1000 }, 200, 200);
  expect(wide.scale).toBeCloseTo(120 / 1000, 6);
  expect(wide.offsetX + 500 * wide.scale).toBeCloseTo(100, 4);
});

describe("cross-probe between the Visual Editor and the Schematic", () => {
  /** The harness board with four resistors at 10 px/mm: R1 at world
   * (100, 100) and R2 30 px below it, both on screen at the default camera
   * (scale 1, +30/+30); R3 at (2000, 2000) and R4 30 px below it, far off
   * it. The canvas is 800×600. The camera is observed through where a
   * neighbour sits on screen afterwards: a click there selects it, and that
   * is reported. */
  function probeFixture(shown?: () => boolean) {
    const pcb = store.visual.activePcb()!;
    const front = pcb.layers[0];
    const at = (id: string, reference: string, x: number, y: number) => ({ ...fixtureComponent(id, reference), x, y, layerId: front });
    store.visual.replacePcb({ ...pcb, pxPerMm: 10, components: [
      at("a", "R1", 100, 100), at("b", "R2", 100, 130), at("c", "R3", 2000, 2000), at("d", "R4", 2000, 2030),
    ] });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
    const view = render(() => <VisualPanel store={store} active={shown ? shown() : true} />);
    const canvas = view.container.querySelector("canvas")!;
    Object.defineProperties(canvas, {
      setPointerCapture: { value: vi.fn() }, hasPointerCapture: { value: () => false }, releasePointerCapture: { value: vi.fn() },
    });
    const click = (x: number, y: number, shiftKey = false) => {
      for (const type of ["pointerdown", "pointerup"]) {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y, shiftKey });
        Object.defineProperty(event, "pointerId", { value: 1 });
        fireEvent(canvas, event);
      }
    };
    /** What the Schematic reports: a probe of the active session and board,
     * unless overridden. */
    const fromSchematic = (componentIds: string[], intent: CrossProbe["intent"] = "select", over: Partial<CrossProbe> = {}) => {
      const probe: CrossProbe = { session: store.projectSession(), pcbId: store.visual.activePcb()!.id, componentIds, source: "schematic", intent, ...over };
      store.setCrossProbe(probe);
      return probe;
    };
    /** The reference of the one selected component, or null. */
    const inspected = () =>
      (screen.queryByLabelText("Component reference") as HTMLInputElement | null)?.value ?? null;
    return { click, fromSchematic, inspected };
  }
  it("reports what the canvas selects to the Schematic, and an emptied selection", () => {
    const { click, inspected } = probeFixture();
    click(130, 130); // R1
    expect(inspected()).toBe("R1");
    expect(store.crossProbe()).toEqual({ session: store.projectSession(), pcbId: store.visual.activePcb()!.id, componentIds: ["a"], source: "visual", intent: "select" });
    click(130, 160, true); // + R2
    expect(store.crossProbe()).toMatchObject({ componentIds: ["a", "b"], intent: "select" });
    click(400, 400); // empty canvas
    expect(inspected()).toBeNull();
    expect(store.crossProbe()).toMatchObject({ componentIds: [], source: "visual" });
  });
  it("selects what the Schematic selected without answering, moving the camera only for what is out of view", () => {
    const { click, fromSchematic, inspected } = probeFixture();
    // On screen: selected, and the camera stays (R2 is where it was).
    const near = fromSchematic(["a"]);
    expect(inspected()).toBe("R1");
    expect(store.crossProbe()).toBe(near);
    click(130, 160);
    expect(store.crossProbe()).toMatchObject({ componentIds: ["b"], source: "visual" });
    // Off screen: centered at the same zoom (R4 stays 30 px under R3).
    const far = fromSchematic(["c"]);
    expect(inspected()).toBe("R3");
    expect(store.crossProbe()).toBe(far);
    click(400, 330);
    expect(store.crossProbe()).toMatchObject({ componentIds: ["d"], source: "visual" });
    // An explicit jump frames its target: "go to element" zooms to 8×.
    const jump = fromSchematic(["a"], "locate");
    expect(inspected()).toBe("R1");
    expect(store.crossProbe()).toBe(jump);
    click(400, 540); // R2, 30 × 8 px under the centered R1
    expect(store.crossProbe()).toMatchObject({ componentIds: ["b"], source: "visual" });
  });
  it("ignores probes of another project session or board", () => {
    const { click, fromSchematic, inspected } = probeFixture();
    click(130, 130); // R1, selected here
    fromSchematic(["c"], "select", { session: store.projectSession() + 1 });
    const elsewhere = fromSchematic(["c"], "locate", { pcbId: "another-board" });
    expect(inspected()).toBe("R1"); // untouched
    expect(store.crossProbe()).toBe(elsewhere);
    // The camera never moved for it: R2 is still at its default position.
    click(130, 160);
    expect(inspected()).toBe("R2");
    expect(store.crossProbe()).toMatchObject({ componentIds: ["b"], source: "visual" });
  });
  it("frames a probe that arrived while hidden once shown", () => {
    const [shown, setShown] = createSignal(false);
    const { click, fromSchematic, inspected } = probeFixture(shown);
    const jump = fromSchematic(["c"], "locate");
    expect(inspected()).toBe("R3"); // selected at once; framed only once shown
    expect(store.crossProbe()).toBe(jump);
    setShown(true);
    click(400, 540); // R4, 30 × 8 px under the centered R3
    expect(inspected()).toBe("R4");
    expect(store.crossProbe()).toMatchObject({ componentIds: ["d"], source: "visual" });
  });
});

describe("element clipboard (copy, ghost paste, duplicate)", () => {
  /** The harness board with R1 at world (100, 100) and R2 30 px below it at
   * the default camera (scale 1, +30/+30): R1 on screen at (130, 130), R2 at
   * (130, 160). The canvas is 800×600, so an armed ghost with no pointer
   * history arms at its centre, world (370, 270). */
  function pasteFixture() {
    const pcb = store.visual.activePcb()!;
    const front = pcb.layers[0];
    const at = (id: string, reference: string, x: number, y: number) => ({ ...fixtureComponent(id, reference), x, y, layerId: front });
    store.visual.replacePcb({ ...pcb, pxPerMm: 10, components: [at("a", "R1", 100, 100), at("b", "R2", 100, 130)] });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
    const view = render(() => <VisualPanel store={store} active={true} />);
    const canvas = view.container.querySelector("canvas")!;
    Object.defineProperties(canvas, {
      setPointerCapture: { value: vi.fn() }, hasPointerCapture: { value: () => false }, releasePointerCapture: { value: vi.fn() },
    });
    const click = (x: number, y: number) => {
      for (const type of ["pointerdown", "pointerup"]) {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y });
        Object.defineProperty(event, "pointerId", { value: 1 });
        fireEvent(canvas, event);
      }
    };
    const move = (x: number, y: number) => fireEvent.pointerMove(canvas, { clientX: x, clientY: y, pointerId: 1 });
    const key = (key: string, mods: Record<string, unknown> = {}) =>
      fireEvent.keyDown(canvas, { key, bubbles: true, cancelable: true, ...mods });
    const menu = (x: number, y: number) => fireEvent.contextMenu(canvas, { clientX: x, clientY: y });
    /** The hint banners and toasts share role="status"; the paste banner is
     * the one that says what a click will do. */
    const banner = () => screen.queryAllByRole("status").map((el) => el.textContent).join(" ");
    const inspected = () => (screen.queryByLabelText("Component reference") as HTMLInputElement | null)?.value ?? null;
    const refs = () => store.visual.activePcb()!.components!.map((c) => c.reference);
    return { click, move, key, menu, banner, inspected, refs };
  }

  it("pastes the copied selection where clicked, turned, through one undo entry", () => {
    const { click, move, key, banner, inspected, refs } = pasteFixture();
    click(130, 130); // select R1
    key("c", { ctrlKey: true });
    key("v", { ctrlKey: true });
    expect(banner()).toContain("Click to paste");
    move(430, 330); // the ghost rides to world (400, 300)
    key("r"); // the ghost turns a quarter
    click(430, 330); // place it there
    expect(banner()).not.toContain("Click to paste");
    // A lone part's centre rides the cursor: it lands exactly there, turned.
    const copy = store.visual.activePcb()!.components!.find((c) => c.reference === "R3")!;
    expect(copy).toMatchObject({ x: 400, y: 300, rotation: 90 });
    expect(inspected()).toBe("R3"); // the copies are the selection
    store.undo();
    expect(refs()).toEqual(["R1", "R2"]); // one undo entry removed the paste
  });

  it("an empty clipboard refuses Ctrl+V, and Escape keeps the board untouched", () => {
    const { click, key, banner, refs } = pasteFixture();
    key("v", { ctrlKey: true }); // nothing copied yet
    expect(banner()).not.toContain("Click to paste");
    expect(refs()).toEqual(["R1", "R2"]);
    click(130, 130); // select R1
    key("c", { ctrlKey: true });
    key("v", { ctrlKey: true });
    expect(banner()).toContain("Click to paste");
    key("Escape");
    expect(banner()).not.toContain("Click to paste");
    expect(refs()).toEqual(["R1", "R2"]); // nothing placed
    key("v", { ctrlKey: true }); // the copy survives the cancel
    expect(banner()).toContain("Click to paste");
    key("Escape");
  });

  it("duplicate lands an offset copy at once, selected, from key and menu", () => {
    const { click, key, menu, inspected, refs } = pasteFixture();
    click(130, 130); // select R1
    key("d", { ctrlKey: true });
    expect(store.visual.activePcb()!.components!.find((c) => c.reference === "R3")).toMatchObject({ x: 112, y: 112 });
    expect(inspected()).toBe("R3");
    store.undo();
    expect(refs()).toEqual(["R1", "R2"]);
    // The menu command duplicates what a right-click selected just the same.
    menu(130, 160); // on R2: selects it before showing the menu
    expect(inspected()).toBe("R2");
    fireEvent.click(screen.getByRole("menuitem", { name: /^Duplicate/ }));
    expect(store.visual.activePcb()!.components!.find((c) => c.reference === "R3")).toMatchObject({ x: 112, y: 142 });
    expect(inspected()).toBe("R3");
  });

  it("the menu copies and pastes, with Paste disabled while nothing is copied", () => {
    const { click, menu, banner, inspected } = pasteFixture();
    menu(130, 160); // right-click R2 unselected: it joins the selection first
    expect(inspected()).toBe("R2");
    const pasteItem = () => screen.getByRole("menuitem", { name: /^Paste/ }) as HTMLButtonElement;
    expect(pasteItem().disabled).toBe(true); // nothing copied yet
    fireEvent.click(screen.getByRole("menuitem", { name: /^Copy/ }));
    expect(inspected()).toBe("R2"); // the menu closed, the selection stayed
    menu(400, 300); // empty space this time
    expect(pasteItem().disabled).toBe(false);
    fireEvent.click(pasteItem()); // arms the ghost where the menu opened
    expect(banner()).toContain("Click to paste");
    click(530, 530); // world (500, 500)
    const copy = store.visual.activePcb()!.components!.find((c) => c.reference === "R3")!;
    expect(copy).toMatchObject({ x: 500, y: 500 });
    expect(inspected()).toBe("R3");
  });
});
