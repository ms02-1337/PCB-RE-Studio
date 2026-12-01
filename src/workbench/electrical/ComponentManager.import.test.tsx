import { afterEach, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@solidjs/testing-library";
import { ComponentManager } from "./ComponentManager";
import { kicad, type ComponentDefinition } from "../../bridge/kicad";
import { pickKiCadLibraryFiles } from "../../bridge/dialog";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("../../bridge/dialog", () => ({ pickKiCadLibraryFiles: vi.fn(), pickDirectory: vi.fn() }));

const footprintPreview = (pads: number) => ({
  footprint: {
    id: "p", name: "R_0603", source: "preview", raw: "",
    pads: Array.from({ length: pads }, (_, i) => ({ number: String(i + 1), x: 0, y: 0, width: 1, height: 1, rotation: 0, shape: "rect" as const, plated: true, layers: [] })),
    graphics: [], diagnostics: [],
  },
  symbolCount: 0,
});
const symbolPreview = (count: number) => ({
  symbol: { id: "s", name: "R", source: "preview", raw: "", reference: "R", units: [], diagnostics: [] },
  symbolCount: count,
});

afterEach(() => { vi.restoreAllMocks(); });

function setup(initial?: ComponentDefinition) {
  vi.spyOn(kicad, "sources").mockResolvedValue([]);
  vi.spyOn(kicad, "definitions").mockResolvedValue([]);
  vi.spyOn(kicad, "search").mockResolvedValue({ entries: [], total: 0 });
  vi.spyOn(kicad, "importFiles").mockResolvedValue([]);
  vi.spyOn(kicad, "previewImportFile").mockResolvedValue(footprintPreview(2));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  render(() => <ComponentManager initial={initial} onClose={vi.fn()} onPlace={vi.fn()} />);
}
async function openFootprintBrowser() {
  fireEvent.click(screen.getByRole("button", { name: "Create new component" }));
  const button = await screen.findByRole("button", { name: "Import…" });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  return button;
}
async function pickFiles(paths: string[]) {
  const button = await openFootprintBrowser();
  vi.mocked(pickKiCadLibraryFiles).mockResolvedValue(paths);
  fireEvent.click(button);
  return screen.findByRole("dialog", { name: "Import into local library" });
}

it("previews picked files, lets the user rename, and imports under the chosen names", async () => {
  setup();
  await pickFiles(["C:/Downloads/R_0603.kicad_mod"]);
  expect(kicad.previewImportFile).toHaveBeenCalledWith("C:/Downloads/R_0603.kicad_mod");
  const input = screen.getByRole("textbox", { name: "Import name for R_0603.kicad_mod" }) as HTMLInputElement;
  expect(input.value).toBe("R_0603");
  expect(await screen.findByText("2 pads")).toBeTruthy();
  fireEvent.input(input, { target: { value: "Resistor_0603" } });
  vi.mocked(kicad.importFiles).mockResolvedValue([
    { file: "R_0603.kicad_mod", library: "Imported", entries: [{ id: "e1", name: "Imported:Resistor_0603", sourceId: "pcbre-local-imports", kind: "footprint" }] },
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Import" }));
  await waitFor(() => expect(kicad.importFiles).toHaveBeenCalledWith(["C:/Downloads/R_0603.kicad_mod"], ["Resistor_0603"]));
  expect(await screen.findByText("Imported 1 entry into the local library.")).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Import into local library" })).toBeNull());
  await waitFor(() => expect(kicad.search).toHaveBeenCalledTimes(2));
  // ComponentManager mount + hidden LibrarySettings mount + post-import refresh.
  expect(kicad.sources).toHaveBeenCalledTimes(3);
});

it("prefills one editable name per picked file", async () => {
  setup();
  await pickFiles(["C:/Downloads/R_0603.kicad_mod", "C:/Downloads/Device.kicad_sym"]);
  const footprint = screen.getByRole("textbox", { name: "Import name for R_0603.kicad_mod" }) as HTMLInputElement;
  const symbol = screen.getByRole("textbox", { name: "Import name for Device.kicad_sym" }) as HTMLInputElement;
  expect(footprint.value).toBe("R_0603");
  expect(symbol.value).toBe("Device");
  expect(kicad.previewImportFile).toHaveBeenCalledTimes(2);
});

it("keeps the name input focused while typing", async () => {
  setup();
  await pickFiles(["C:/Downloads/R_0603.kicad_mod"]);
  const input = screen.getByRole("textbox", { name: "Import name for R_0603.kicad_mod" }) as HTMLInputElement;
  input.focus();
  expect(document.activeElement).toBe(input);
  // Renaming replaces the row's data; the row DOM (and its input) must
  // survive the update so the keystroke never drops focus.
  fireEvent.input(input, { target: { value: "Resistor_0603" } });
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("Resistor_0603");
});

it("labels symbol libraries with the symbol count", async () => {
  setup();
  vi.mocked(kicad.previewImportFile).mockResolvedValue(symbolPreview(3));
  await pickFiles(["C:/Downloads/Device.kicad_sym"]);
  expect(await screen.findByText("3 symbols — previewing the first")).toBeTruthy();
});

it("disables Import while any name is blank", async () => {
  setup();
  await pickFiles(["C:/Downloads/R_0603.kicad_mod"]);
  expect((screen.getByRole("button", { name: "Import" }) as HTMLButtonElement).disabled).toBe(false);
  fireEvent.input(screen.getByRole("textbox", { name: "Import name for R_0603.kicad_mod" }), { target: { value: "   " } });
  expect((screen.getByRole("button", { name: "Import" }) as HTMLButtonElement).disabled).toBe(true);
  expect(kicad.importFiles).not.toHaveBeenCalled();
});

it("cancel closes the dialog without importing", async () => {
  setup();
  await pickFiles(["C:/Downloads/R_0603.kicad_mod"]);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Import into local library" })).toBeNull());
  expect(kicad.importFiles).not.toHaveBeenCalled();
});

it("shows preview failures inline and still allows importing", async () => {
  setup();
  vi.mocked(kicad.previewImportFile).mockRejectedValue(new Error("Unsupported electrical pad shape."));
  await pickFiles(["C:/Downloads/bad.kicad_mod"]);
  expect(await screen.findByText("Unsupported electrical pad shape.")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Import" }) as HTMLButtonElement).disabled).toBe(false);
});

it("reports per-file import failures without refreshing the browser", async () => {
  setup();
  await pickFiles(["C:/Downloads/bad.kicad_mod"]);
  vi.mocked(kicad.importFiles).mockResolvedValue([
    { file: "bad.kicad_mod", library: "", entries: [], error: "Unsupported electrical pad shape." },
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Import" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("bad.kicad_mod"));
  expect(screen.getByRole("alert").textContent).toContain("Unsupported electrical pad shape.");
  expect(screen.queryByRole("status", { name: "Import result" })).toBeNull();
  expect(kicad.search).toHaveBeenCalledTimes(1);
});

it("does nothing when the picker is cancelled", async () => {
  setup();
  const button = await openFootprintBrowser();
  vi.mocked(pickKiCadLibraryFiles).mockResolvedValue(null);
  fireEvent.click(button);
  await waitFor(() => expect(pickKiCadLibraryFiles).toHaveBeenCalled());
  expect(kicad.importFiles).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog", { name: "Import into local library" })).toBeNull();
});

it("keeps Import available in the saved footprint/symbol step and refreshes both selectors", async () => {
  setup({ id: "d", name: "Saved resistor", partName: "R", value: "10k", referencePrefix: "R", pinMap: { "1": "1", "2": "2" }, footprint: footprintPreview(2).footprint });
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  await waitFor(() => expect(kicad.search).toHaveBeenCalledTimes(2));
  vi.mocked(pickKiCadLibraryFiles).mockResolvedValue(["C:/Downloads/R_0603.kicad_mod"]);
  vi.mocked(kicad.importFiles).mockResolvedValue([{ file: "R_0603.kicad_mod", library: "Imported", entries: [{ id: "new-fp", name: "R_0603", sourceId: "local", kind: "footprint" }] }]);
  fireEvent.click(screen.getByRole("button", { name: "Import…" }));
  await screen.findByRole("dialog", { name: "Import into local library" });
  fireEvent.click(screen.getByRole("button", { name: "Import" }));
  await waitFor(() => expect(screen.getByRole("status", { name: "Import result" }).textContent).toContain("Imported 1 entry"));
  await waitFor(() => expect(kicad.search).toHaveBeenCalledTimes(4));
  expect(vi.mocked(kicad.search).mock.calls.slice(-2).map(call => call[0]).sort()).toEqual(["footprint", "symbol"]);
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  expect(screen.getByLabelText("Component name")).toHaveProperty("value", "Saved resistor");
});
