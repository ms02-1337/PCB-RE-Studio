import { it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@solidjs/testing-library";
import type { ProjectDoc } from "./projectDoc";
import { SEED_TYPES } from "./projectDoc";
import { createPlacementStore, type PlacementStore } from "./store";
import { ComponentList } from "./ComponentList";

// Only assetRead crosses the bridge in this modal (first-photo thumbnails).
const mocks = vi.hoisted(() => ({
  assetRead: vi.fn(),
}));

vi.mock("../../bridge/project", () => ({
  projectNew: vi.fn(),
  projectOpen: vi.fn(),
  projectImportCopy: vi.fn(),
  projectSave: vi.fn(),
  projectSaveAs: vi.fn(),
  projectClose: vi.fn(async () => null),
  projectExportCopy: vi.fn(),
  projectExportHtml: vi.fn(),
  projectRevealPath: vi.fn(),
  projectDelete: vi.fn(),
  assetImport: vi.fn(),
  assetImportClipboardImage: vi.fn(),
  assetRead: mocks.assetRead,
  assetExport: vi.fn(),
  ProjectBridgeError: class ProjectBridgeError extends Error {},
}));

const H1 = "1".repeat(64);
const H2 = "2".repeat(64);
const H3 = "3".repeat(64);

function fixtureDoc(): ProjectDoc {
  return {
    schemaVersion: 1,
    name: "Fixtures",
    createdAt: "2026-11-15T00:00:00Z",
    updatedAt: "2026-11-15T00:00:00Z",
    types: SEED_TYPES.map((type) => ({ ...type })),
    boards: [
      { id: "b1", name: "Front", assetHash: "a".repeat(64), width: 100, height: 100 },
      { id: "b2", name: "Back", assetHash: "b".repeat(64), width: 100, height: 100 },
    ],
    mappingTabs: [
      { id: "t1", name: "Front", boardIds: ["b1"] },
      { id: "t2", name: "Back", boardIds: ["b2"] },
    ],
    activeMappingTabId: "t1",
    activeBoardId: "b1",
    components: [
      {
        id: "c1",
        boardId: "b1",
        mappingTabId: "t1",
        coordinateSpace: "scene",
        refdes: "R10",
        typeId: "ic",
        typeDescription: "Op-amp",
        partNumber: "LM358",
        value: "2x",
        marking: "LM358A",
        pkg: "SOIC-8",
        manufacturer: "TI",
        status: "identified",
        locked: false,
        shape: { rect: { x: 0, y: 0, w: 10, h: 10 } },
        notes: "A note",
        description: "Dual op-amp",
        datasheetUrl: "https://example.com/lm358",
        imageHashes: [H1, H2, H3],
      },
      {
        id: "c2",
        boardId: "b1",
        mappingTabId: "t1",
        coordinateSpace: "scene",
        refdes: "R2",
        typeId: "resistor",
        status: "verified",
        locked: false,
        shape: { rect: { x: 20, y: 0, w: 10, h: 10 } },
        imageHashes: [H2],
      },
      {
        id: "c3",
        boardId: "b2",
        mappingTabId: "t2",
        coordinateSpace: "scene",
        refdes: "U3",
        typeId: "connector",
        status: "unknown",
        locked: false,
        shape: { rect: { x: 0, y: 20, w: 10, h: 10 } },
        datasheetUrl: "not-a-url",
      },
      {
        id: "c4",
        boardId: "b2",
        mappingTabId: "t2",
        coordinateSpace: "scene",
        refdes: "C1",
        typeId: "capacitor",
        partNumber: "C0G",
        status: "identified",
        locked: false,
        shape: { rect: { x: 20, y: 20, w: 10, h: 10 } },
        notes: "Bulk cap",
      },
    ],
    assets: {},
  };
}

async function makeStore(doc = fixtureDoc()): Promise<PlacementStore> {
  const store = createPlacementStore({
    openProject: vi.fn(async () => ({ doc, assets: {}, path: "C:\\p.pcbre" })),
    save: vi.fn(async () => ({ path: "C:\\p.pcbre", bytes: 1, blobCount: 0, savedAt: "2026-11-15T10:00:00Z" })),
    saveAs: vi.fn(),
    newProject: vi.fn(),
    close: vi.fn(async () => null),
  });
  await store.openProject("C:\\p.pcbre");
  return store;
}

/** First-cell text of every body row: the Refdes column order on screen. */
function refdesOrder(): string[] {
  return Array.from(document.querySelectorAll<HTMLTableRowElement>("tbody tr")).map(
    (row) => row.cells[0]?.textContent ?? "",
  );
}

beforeEach(() => {
  mocks.assetRead.mockReset();
  mocks.assetRead.mockResolvedValue(new ArrayBuffer(8));
});

afterEach(() => {
  vi.clearAllMocks();
});

it("lists the components of every mapping tab with core fields", async () => {
  const store = await makeStore();
  render(() => <ComponentList store={store} onClose={vi.fn()} />);
  expect(screen.getByRole("dialog", { name: "Component list" })).toBeTruthy();
  expect(screen.getByText("Component list (4)")).toBeTruthy();
  // Core fields from both tabs render.
  expect(screen.getByText("LM358")).toBeTruthy();
  expect(screen.getByText("Op-amp")).toBeTruthy();
  expect(screen.getByText("SOIC-8")).toBeTruthy();
  // Optional columns stay hidden by default.
  expect(screen.queryByRole("columnheader", { name: "Notes" })).toBeNull();
  expect(screen.queryByRole("columnheader", { name: "Description" })).toBeNull();
  expect(screen.queryByRole("columnheader", { name: "Datasheet URL" })).toBeNull();
  expect(screen.queryByText("A note")).toBeNull();
});

it("sorts refdes naturally through ascending, descending and back to document order", async () => {
  const store = await makeStore();
  render(() => <ComponentList store={store} onClose={vi.fn()} />);
  const refdesHeader = screen.getByRole("columnheader", { name: "Refdes" });
  expect(refdesOrder()).toEqual(["R10", "R2", "U3", "C1"]);
  fireEvent.click(within(refdesHeader).getByRole("button"));
  // Natural order: R2 before R10.
  expect(refdesHeader.getAttribute("aria-sort")).toBe("ascending");
  expect(refdesOrder()).toEqual(["C1", "R2", "R10", "U3"]);
  fireEvent.click(within(refdesHeader).getByRole("button"));
  expect(refdesHeader.getAttribute("aria-sort")).toBe("descending");
  expect(refdesOrder()).toEqual(["U3", "R10", "R2", "C1"]);
  // Third click restores the document order (no sorting).
  fireEvent.click(within(refdesHeader).getByRole("button"));
  expect(refdesHeader.getAttribute("aria-sort")).toBe("none");
  expect(refdesOrder()).toEqual(["R10", "R2", "U3", "C1"]);
});

it("keeps empty cells last when sorting text columns in both directions", async () => {
  const store = await makeStore();
  render(() => <ComponentList store={store} onClose={vi.fn()} />);
  const partHeader = screen.getByRole("columnheader", { name: "Part number" });
  // Ascending: filled values first (C0G < LM358), empties sink in doc order.
  fireEvent.click(within(partHeader).getByRole("button"));
  expect(refdesOrder()).toEqual(["C1", "R10", "R2", "U3"]);
  // Descending reverses the filled values, but empties still sink.
  fireEvent.click(within(partHeader).getByRole("button"));
  expect(refdesOrder()).toEqual(["R10", "C1", "R2", "U3"]);
});

it("adds optional columns through the Columns popover", async () => {
  const store = await makeStore();
  render(() => <ComponentList store={store} onClose={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Columns" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Notes" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Datasheet URL" }));
  expect(screen.getByRole("columnheader", { name: "Notes" })).toBeTruthy();
  expect(screen.getByText("A note")).toBeTruthy();
  expect(screen.getByText("Bulk cap")).toBeTruthy();
  // http(s) URLs link; anything else renders as plain text.
  expect(screen.getByRole("link", { name: "https://example.com/lm358" }).getAttribute("href")).toBe(
    "https://example.com/lm358",
  );
  expect(screen.getByText("not-a-url").tagName).toBe("SPAN");
});

it("filters rows to any combination of mapping tabs", async () => {
  const store = await makeStore();
  render(() => <ComponentList store={store} onClose={vi.fn()} />);
  expect(screen.getByText("Component list (4)")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Tabs: all (2)" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Front" }));
  expect(screen.getByText("Component list (2)")).toBeTruthy();
  expect(screen.queryByText("LM358")).toBeNull();
  expect(screen.getByText("U3")).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: "Front" }));
  expect(screen.getByText("Component list (4)")).toBeTruthy();
});

it("filters rows per column with case-insensitive substring matches", async () => {
  const store = await makeStore();
  render(() => <ComponentList store={store} onClose={vi.fn()} />);
  // The filter strip starts hidden behind the Filters toggle.
  expect(screen.queryByRole("textbox", { name: "Filter Refdes" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Filters" }));
  // Refdes "r" matches R10 and R2 regardless of case.
  fireEvent.input(screen.getByRole("textbox", { name: "Filter Refdes" }), {
    target: { value: "r" },
  });
  expect(screen.getByText("Component list (2)")).toBeTruthy();
  expect(refdesOrder()).toEqual(["R10", "R2"]);
  // Status matches the displayed label; filters combine (AND).
  fireEvent.input(screen.getByRole("textbox", { name: "Filter Status" }), {
    target: { value: "identified" },
  });
  expect(refdesOrder()).toEqual(["R10"]);
  // Clearing the refdes filter releases the other status matches.
  fireEvent.input(screen.getByRole("textbox", { name: "Filter Refdes" }), {
    target: { value: "" },
  });
  expect(refdesOrder()).toEqual(["R10", "C1"]);
  // Non-text columns filter too: photo count and type name.
  fireEvent.input(screen.getByRole("textbox", { name: "Filter Status" }), {
    target: { value: "" },
  });
  fireEvent.input(screen.getByRole("textbox", { name: "Filter Images" }), {
    target: { value: "1" },
  });
  expect(refdesOrder()).toEqual(["R2"]);
  fireEvent.input(screen.getByRole("textbox", { name: "Filter Images" }), {
    target: { value: "" },
  });
  fireEvent.input(screen.getByRole("textbox", { name: "Filter Type" }), {
    target: { value: "Resistor" },
  });
  expect(refdesOrder()).toEqual(["R2"]);
  // Matching nothing: the message appears INSIDE the table and the filter
  // strip stays mounted, so the state is corrected where it was typed.
  fireEvent.input(screen.getByRole("textbox", { name: "Filter Type" }), {
    target: { value: "zzz" },
  });
  expect(screen.getByText("No components match the column filters.")).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "Filter Type" })).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "Filter Refdes" })).toBeTruthy();
  fireEvent.input(screen.getByRole("textbox", { name: "Filter Type" }), {
    target: { value: "Resistor" },
  });
  expect(refdesOrder()).toEqual(["R2"]);
});

it("keeps column filters active while the strip is hidden, and Escape clears one filter", async () => {
  const store = await makeStore();
  const onClose = vi.fn();
  render(() => <ComponentList store={store} onClose={onClose} />);
  fireEvent.click(screen.getByRole("button", { name: "Filters" }));
  const refdes = screen.getByRole("textbox", { name: "Filter Refdes" }) as HTMLInputElement;
  fireEvent.input(refdes, { target: { value: "u3" } });
  expect(refdesOrder()).toEqual(["U3"]);
  // Escape inside a filled filter clears just that filter; the modal stays.
  fireEvent.keyDown(refdes, { key: "Escape" });
  expect(refdes.value).toBe("");
  expect(refdesOrder()).toEqual(["R10", "R2", "U3", "C1"]);
  expect(onClose).not.toHaveBeenCalled();
  // Hiding the strip keeps the filter applying; the toggle advertises it.
  fireEvent.input(refdes, { target: { value: "c" } });
  expect(refdesOrder()).toEqual(["C1"]);
  fireEvent.click(screen.getByRole("button", { name: "Filters (1)" }));
  expect(screen.queryByRole("textbox", { name: "Filter Refdes" })).toBeNull();
  expect(refdesOrder()).toEqual(["C1"]);
  // Re-showing the strip restores the typed value.
  fireEvent.click(screen.getByRole("button", { name: "Filters (1)" }));
  expect((screen.getByRole("textbox", { name: "Filter Refdes" }) as HTMLInputElement).value).toBe("c");
});

it("reveals photos with the Show images toggle and pages through them with the steppers", async () => {
  let seq = 0;
  Object.assign(URL, {
    createObjectURL: vi.fn(() => `blob:${++seq}`),
    revokeObjectURL: vi.fn(),
  });
  const store = await makeStore();
  render(() => <ComponentList store={store} onClose={vi.fn()} />);
  // Collapsed: photo counts instead of thumbnails.
  expect(screen.getByTitle("3 photos").textContent).toBe("3");
  expect(screen.getByTitle("1 photo").textContent).toBe("1");
  const toggle = screen.getByRole("button", { name: "Show images" });
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(toggle);
  await waitFor(() => expect(screen.getAllByRole("button", { name: /Open image for / })).toHaveLength(2));
  // Steppers and the position badge exist only for multi-photo components.
  expect(screen.getByRole("button", { name: "Previous image for R10" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Next image for R10" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Previous image for R2" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Next image for R2" })).toBeNull();
  expect(screen.getByTitle("Image 1 of 3").textContent).toBe("1/3");
  // Only the paged-to photo loads: first photos here, extras on demand.
  expect(mocks.assetRead.mock.calls.map((call) => call[0])).toEqual([H1, H2]);
  // Rows with photos grow a bit (the is-expanded row class).
  const expanded = Array.from(document.querySelectorAll<HTMLTableRowElement>("tbody tr.is-expanded"));
  expect(expanded.map((row) => row.cells[0].textContent)).toEqual(["R10", "R2"]);
  // Stepping wraps through the remaining photos, loading each once paged to.
  fireEvent.click(screen.getByRole("button", { name: "Next image for R10" }));
  expect(screen.getByTitle("Image 2 of 3").textContent).toBe("2/3");
  fireEvent.click(screen.getByRole("button", { name: "Next image for R10" }));
  await waitFor(() => expect(mocks.assetRead).toHaveBeenCalledWith(H3));
  expect(screen.getByTitle("Image 3 of 3").textContent).toBe("3/3");
  fireEvent.click(screen.getByRole("button", { name: "Previous image for R10" }));
  expect(screen.getByTitle("Image 2 of 3").textContent).toBe("2/3");
});

it("opens the zoomable viewer for a revealed thumbnail", async () => {
  let seq = 0;
  Object.assign(URL, {
    createObjectURL: vi.fn(() => `blob:${++seq}`),
    revokeObjectURL: vi.fn(),
  });
  const store = await makeStore();
  render(() => <ComponentList store={store} onClose={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Show images" }));
  const thumb = await screen.findByRole("button", { name: "Open image for R10" });
  fireEvent.click(thumb);
  expect(screen.getByRole("dialog", { name: "Image viewer" })).toBeTruthy();
});

it("closes popovers on Escape before closing the modal, and closes on the second Escape", async () => {
  const store = await makeStore();
  const onClose = vi.fn();
  render(() => <ComponentList store={store} onClose={onClose} />);
  const dialog = screen.getByRole("dialog", { name: "Component list" });
  fireEvent.click(screen.getByRole("button", { name: "Columns" }));
  fireEvent.keyDown(dialog, { key: "Escape" });
  // The popover swallowed the first Escape.
  expect(screen.queryByRole("checkbox", { name: "Notes" })).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("shows an honest empty state", async () => {
  const doc = fixtureDoc();
  doc.components = [];
  const store = await makeStore(doc);
  render(() => <ComponentList store={store} onClose={vi.fn()} />);
  expect(screen.getByText("No components placed in the selected tabs yet.")).toBeTruthy();
  expect(screen.queryByRole("table")).toBeNull();
});

it("resizes columns from the header separators with arrow keys", async () => {
  const store = await makeStore();
  render(() => <ComponentList store={store} onClose={vi.fn()} />);
  const separator = screen.getByRole("separator", { name: "Resize Refdes column" });
  const firstCol = document.querySelector("colgroup col") as HTMLElement;
  expect(firstCol.style.width).toBe("96px");
  expect(separator.getAttribute("aria-valuenow")).toBe("96");
  fireEvent.keyDown(separator, { key: "ArrowRight" });
  expect(firstCol.style.width).toBe("112px");
  fireEvent.keyDown(separator, { key: "ArrowLeft" });
  expect(firstCol.style.width).toBe("96px");
  // The last visible column stays auto-sized: it carries no separator.
  expect(screen.queryByRole("separator", { name: "Resize Tab column" })).toBeNull();
});

it("clicking a refdes closes the modal, switches to the component's tab and selects it", async () => {
  const store = await makeStore();
  store.activateMappingTab("t2");
  const onClose = vi.fn();
  render(() => <ComponentList store={store} onClose={onClose} />);
  fireEvent.click(screen.getByRole("button", { name: "R2" }));
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(store.activeMappingTab()?.id).toBe("t1");
  expect(store.selectedId()).toBe("c2");
});
