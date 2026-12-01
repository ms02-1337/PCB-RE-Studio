import { render, screen, fireEvent, waitFor, within } from "@solidjs/testing-library";
import { beforeEach, expect, it, vi } from "vitest";
import { fixtureComponent } from "./electrical/testFixtures";
import type { ElectricalMirror, FrameMessage } from "./placement/panelLinkProtocol";
import { SEED_TYPES, type ProjectDoc } from "./placement/projectDoc";
import type { VisualPcb } from "./visual/model";

const mocks = vi.hoisted(() => ({
  native: false,
  send: vi.fn(),
  listen: vi.fn(),
  closePanel: vi.fn(),
  focusMain: vi.fn(),
  runWindowAction: vi.fn(),
  setWindowTitle: vi.fn(),
  watchMaximized: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false }));
vi.mock("../bridge/panelLink", () => ({
  PANEL_IDS: ["mapping", "schematic"],
  MAPPING_PANEL: "mapping",
  SCHEMATIC_PANEL: "schematic",
  MAIN_WINDOW_TARGET: "main",
  isPanelId: (value: unknown) => value === "mapping" || value === "schematic",
  sendPanelMessage: mocks.send,
  listenPanelMessages: mocks.listen,
  listenPanelWindowClosed: vi.fn(),
  closePanelWindow: mocks.closePanel,
  focusMainWindow: mocks.focusMain,
  openPanelWindow: vi.fn(),
}));
vi.mock("../bridge/window", () => ({
  hasNativeWindow: () => mocks.native,
  runWindowAction: mocks.runWindowAction,
  setWindowTitle: mocks.setWindowTitle,
  watchMaximized: mocks.watchMaximized,
}));
vi.mock("../bridge/dialog", () => ({
  pickProjectSave: vi.fn(),
  pickProjectOpen: vi.fn(),
  pickProjectImportSource: vi.fn(),
  pickImageImport: vi.fn(),
  pickImagesImport: vi.fn(),
  pickHtmlExportPath: vi.fn(),
}));

import { PanelWindow } from "./PanelWindow";

/** What the main window delivers to the guest; tests drive it by hand. */
let relay: ((raw: unknown) => void) | undefined;
let maximized: ((value: boolean) => void) | undefined;

function frame(overrides: Partial<FrameMessage> = {}): FrameMessage {
  return {
    kind: "frame",
    session: 1,
    seq: 1,
    doc: docFixture(),
    path: "C:\\proj\\demo.pcbre",
    saveState: "idle",
    status: "Ready",
    canUndo: false,
    canRedo: false,
    theme: "dark",
    ...overrides,
  };
}

function docFixture(): ProjectDoc {
  return {
    schemaVersion: 1,
    name: "Demo board",
    createdAt: "2026-11-30T00:00:00Z",
    updatedAt: "2026-11-30T00:00:00Z",
    types: SEED_TYPES.map((type) => ({ ...type })),
    boards: [{ id: "b1", name: "Front", assetHash: "a".repeat(64), width: 800, height: 600 }],
    components: [],
    assets: {},
  };
}

/** A project with two placed resistors whose schematic units exist already,
 * so the guest's panel has nothing to self-heal on its first frame. */
function schematicDocFixture(): ProjectDoc {
  const r1 = fixtureComponent("r1", "R1");
  const r2 = fixtureComponent("r2", "R2");
  r2.x = 100;
  const nets = [
    { id: "signal", name: "SIG", color: "#ffcd11" },
    { id: "ground", name: "GND", color: "#e5484d" },
  ];
  const pcb: VisualPcb = {
    id: "p",
    name: "Main",
    layers: ["front", "back"],
    pxPerMm: 10,
    images: [],
    components: [r1, r2],
    nets,
    schematic: {
      units: [
        { id: "ua", componentId: "r1", unit: 1, x: 30, y: 30, rotation: 0 },
        { id: "ub", componentId: "r2", unit: 1, x: 70, y: 30, rotation: 0 },
      ],
      wires: [],
      labels: [],
    },
  };
  const second: VisualPcb = {
    ...pcb,
    id: "q",
    name: "Second",
    components: [],
    schematic: { units: [], wires: [], labels: [] },
  };
  return { ...docFixture(), visualEditor: { activePcbId: "p", pcbs: [pcb, second] } };
}

/** The authority's electrical state with nothing pending. */
const IDLE_ELECTRICAL: ElectricalMirror = {
  enabled: true,
  ack: 0,
  queue: [],
  confirmation: null,
  failure: "",
  waiting: false,
};

const canvas = () => screen.queryByRole("application", { name: /board canvas/i });
const sent = (kind: string) => mocks.send.mock.calls.filter(([, message]) => message.kind === kind);
/** A frame that changes mirrored state only: no document, as the authority
 * sends it for a queue, prompt or save-state change. */
const delta = (overrides: Omit<Partial<FrameMessage>, "seq" | "kind" | "session"> & { seq: number }): FrameMessage => ({
  kind: "frame",
  session: 1,
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.native = false;
  mocks.send.mockResolvedValue(undefined);
  mocks.closePanel.mockResolvedValue(undefined);
  mocks.focusMain.mockResolvedValue(undefined);
  mocks.setWindowTitle.mockResolvedValue(undefined);
  mocks.runWindowAction.mockResolvedValue(undefined);
  mocks.listen.mockImplementation(async (handler: (raw: unknown) => void) => {
    relay = handler;
    return vi.fn();
  });
  mocks.watchMaximized.mockImplementation(async (handler: (value: boolean) => void) => {
    maximized = handler;
    return vi.fn();
  });
});

async function connected(panel: "mapping" | "schematic" = "mapping") {
  render(() => <PanelWindow panel={panel} />);
  await waitFor(() => expect(sent("hello")).toHaveLength(1));
  // Every message names its sender, and goes to the authority.
  expect(mocks.send.mock.calls[0]).toEqual(["main", { kind: "hello", from: panel }]);
}

it("asks for its first frame, then shows Board Mapping with the authority's theme and title", async () => {
  await connected();
  // Honest about the state until the answer arrives: no panel yet.
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(document.querySelector(".panel-connection")?.textContent).toContain("Connecting");
  expect(canvas()).toBeNull();
  relay!(frame({ theme: "light", canUndo: true, saveState: "dirty", status: "Unsaved changes" }));
  await waitFor(() => expect(canvas()).toBeTruthy());
  expect(document.querySelector(".panel-connection")).toBeNull();
  expect(document.querySelector(".panel-window")?.getAttribute("data-theme")).toBe("light");
  await waitFor(() =>
    expect(mocks.setWindowTitle).toHaveBeenCalledWith("Board Mapping - Demo board"),
  );
  // The mirrored save state and history drive the same badge and menus as in main.
  expect(document.querySelector(".tab-save-badge")?.textContent).toContain("Unsaved");
  expect(screen.getByRole("tabpanel", { name: "Board Mapping" })).toBeTruthy();
  // Its lone tab is a label, not a control.
  expect(screen.queryByRole("tab")).toBeNull();
  expect(document.querySelector(".panel-tab-label")?.textContent).toBe("Board Mapping");
  // Browser preview: the native caption buttons are present but unavailable.
  expect((screen.getByRole("button", { name: "Minimize" }) as HTMLButtonElement).disabled).toBe(true);
}, 15000);

it("shows the Schematic with the authority's title, and the prompts of its queue", async () => {
  await connected("schematic");
  relay!(frame({ doc: schematicDocFixture(), electrical: IDLE_ELECTRICAL }));
  await screen.findByRole("button", { name: "R1 unit 1" });
  expect(screen.getByRole("button", { name: "R2 unit 1" })).toBeTruthy();
  expect(screen.getByRole("tabpanel", { name: "Schematic" })).toBeTruthy();
  expect(document.querySelector(".electrical-host .electrical-panel")).toBeTruthy();
  await waitFor(() => expect(mocks.setWindowTitle).toHaveBeenCalledWith("Schematic - Demo board"));
  expect(document.querySelector(".panel-tab-label")?.textContent).toBe("Schematic");
  // Board Mapping is not this window's, and neither is a way to detach again.
  expect(canvas()).toBeNull();
  expect(screen.queryByRole("button", { name: "Open Schematic in a new window" })).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();

  // The authority's worker waits for a net choice, wherever the edit was made:
  // its prompt is this window's to answer, on the authority's queue.
  const choice = {
    id: 3,
    pcbId: "p",
    label: "Copper edit",
  };
  relay!(
    delta({
      seq: 2,
      electrical: {
        ...IDLE_ELECTRICAL,
        queue: [choice],
        confirmation: {
          id: 3,
          pcbId: "p",
          prompt: {
            title: "Join connected nets",
            description: "SIG and GND are connected.",
            choices: [
              { id: "ground", name: "GND" },
              { id: "signal", name: "SIG" },
            ],
          },
        },
      },
    }),
  );
  const dialog = await screen.findByRole("dialog", { name: "Join connected nets" });
  expect(dialog.textContent).toContain("Main: SIG and GND are connected.");
  fireEvent.click(within(dialog).getByRole("button", { name: /Keep SIG/ }));
  expect(mocks.send).toHaveBeenLastCalledWith("main", {
    kind: "op",
    from: "schematic",
    session: 1,
    method: "electrical.answer",
    args: [{ choice: "signal", name: "" }],
    ids: [],
  });
  // Cancel is the authority's to do as well, by operation id.
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(mocks.send).toHaveBeenLastCalledWith("main", {
    kind: "op",
    from: "schematic",
    session: 1,
    method: "electrical.cancel",
    args: [3],
    ids: [],
  });
}, 15000);

it("keeps the electrical prompts out of Board Mapping, which never raised one", async () => {
  await connected();
  relay!(frame({ electrical: { ...IDLE_ELECTRICAL, failure: "The checks stopped." } }));
  await waitFor(() => expect(canvas()).toBeTruthy());
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
}, 15000);

it("hands the Visual Editor to the main window for a locate or a footprint change, and names the selection", async () => {
  await connected("schematic");
  relay!(frame({ doc: schematicDocFixture(), electrical: IDLE_ELECTRICAL }));
  const r1 = await screen.findByRole("button", { name: "R1 unit 1" });
  // A symbol clicked here is a selection of its component there too
  // (docs/decisions/0018): the cross-probe is view-state of the authority.
  fireEvent.pointerDown(r1, { button: 0 });
  expect(mocks.send).toHaveBeenLastCalledWith(
    "main",
    expect.objectContaining({
      kind: "op",
      from: "schematic",
      session: 1,
      method: "setCrossProbe",
      args: [{ session: 1, pcbId: "p", componentIds: ["r1"], source: "schematic", intent: "select" }],
      ids: [],
    }),
  );
  // "Locate on PCB" is an explicit jump: the main window shows its Visual
  // Editor, and the probe it reads first says "frame it".
  fireEvent.click(screen.getByRole("button", { name: "Locate on PCB" }));
  const calls = mocks.send.mock.calls.slice(-2);
  expect(calls[0][1]).toMatchObject({
    kind: "op",
    from: "schematic",
    method: "setCrossProbe",
    args: [{ componentIds: ["r1"], source: "schematic", intent: "locate" }],
  });
  expect(calls[1]).toEqual(["main", { kind: "show", from: "schematic", tab: 2 }]);
  expect(mocks.focusMain).toHaveBeenCalledTimes(1);
  // The footprint/symbol flow lives in the Visual Editor as well.
  fireEvent.click(screen.getByRole("button", { name: "Change footprint / symbol…" }));
  expect(mocks.send).toHaveBeenLastCalledWith("main", {
    kind: "show",
    from: "schematic",
    tab: 2,
    replace: ["r1"],
  });
  expect(mocks.focusMain).toHaveBeenCalledTimes(2);
  // A double-click on a symbol is the same explicit jump.
  fireEvent.dblClick(screen.getByRole("button", { name: "R2 unit 1" }));
  expect(mocks.send).toHaveBeenLastCalledWith("main", { kind: "show", from: "schematic", tab: 2 });
  expect(mocks.focusMain).toHaveBeenCalledTimes(3);

  // The PCB switch is a document mutation like any other: replayed there.
  fireEvent.change(screen.getByRole("combobox", { name: "PCB" }), { target: { value: "q" } });
  expect(mocks.send).toHaveBeenLastCalledWith(
    "main",
    expect.objectContaining({
      kind: "op",
      from: "schematic",
      session: 1,
      method: "visual.activate",
      args: ["q"],
      ids: [],
    }),
  );
}, 15000);

it("reports a main window that does not answer, and retries on request", async () => {
  render(() => <PanelWindow panel="mapping" helloTimeoutMs={30} />);
  await waitFor(() => expect(sent("hello")).toHaveLength(1));
  await waitFor(() =>
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("did not answer"),
  );
  expect(canvas()).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(sent("hello")).toHaveLength(2));
  relay!(frame());
  await waitFor(() => expect(canvas()).toBeTruthy());
  expect(document.querySelector('[role="alert"]')).toBeNull();
}, 15000);

it("reports a listener that cannot be installed, and retries it and not just the hello", async () => {
  mocks.listen.mockRejectedValueOnce(new Error("event.listen not allowed"));
  render(() => <PanelWindow panel="mapping" helloTimeoutMs={30} />);
  await waitFor(() =>
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("cannot receive updates"),
  );
  // Nothing is asked for before its answer could be heard.
  expect(sent("hello")).toHaveLength(0);
  expect(canvas()).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(sent("hello")).toHaveLength(1));
  expect(mocks.listen).toHaveBeenCalledTimes(2);
  relay!(frame());
  await waitFor(() => expect(canvas()).toBeTruthy());
  expect(document.querySelector('[role="alert"]')).toBeNull();
}, 15000);

it("forwards undo, redo and save to the main window, but not while typing", async () => {
  await connected();
  relay!(frame({ seq: 1 }));
  await waitFor(() => expect(canvas()).toBeTruthy());
  const op = (method: string) => ({
    kind: "op",
    from: "mapping",
    session: 1,
    method,
    args: [],
    ids: [],
  });
  fireEvent.keyDown(window, { key: "z", ctrlKey: true });
  expect(mocks.send).toHaveBeenLastCalledWith("main", op("undo"));
  fireEvent.keyDown(window, { key: "y", ctrlKey: true });
  expect(mocks.send).toHaveBeenLastCalledWith("main", op("redo"));
  fireEvent.keyDown(window, { key: "s", ctrlKey: true });
  expect(mocks.send).toHaveBeenLastCalledWith("main", op("requestSave"));
  fireEvent.keyDown(window, { key: "z", ctrlKey: true, shiftKey: true });
  expect(mocks.send).toHaveBeenLastCalledWith("main", op("redo"));
  const before = mocks.send.mock.calls.length;
  // A handled event (the canvas owns Ctrl+Z/Y over a marking) is left alone.
  const handled = new KeyboardEvent("keydown", { key: "z", ctrlKey: true, cancelable: true });
  handled.preventDefault();
  window.dispatchEvent(handled);
  // Undo typed into a field is no shortcut, and save works from anywhere -
  // exactly the main window's rule.
  const field = document.createElement("input");
  document.body.appendChild(field);
  try {
    fireEvent.keyDown(field, { key: "z", ctrlKey: true });
    expect(mocks.send.mock.calls.length).toBe(before);
    fireEvent.keyDown(field, { key: "s", ctrlKey: true });
    expect(mocks.send.mock.calls[before]).toEqual(["main", op("requestSave")]);
    expect(mocks.send.mock.calls.length).toBe(before + 1);
  } finally {
    field.remove();
  }
}, 15000);

it("forwards undo and redo from the Schematic window too", async () => {
  await connected("schematic");
  relay!(frame({ doc: schematicDocFixture(), electrical: IDLE_ELECTRICAL }));
  await screen.findByRole("button", { name: "R1 unit 1" });
  fireEvent.keyDown(window, { key: "z", ctrlKey: true });
  expect(mocks.send).toHaveBeenLastCalledWith("main", {
    kind: "op",
    from: "schematic",
    session: 1,
    method: "undo",
    args: [],
    ids: [],
  });
  fireEvent.keyDown(window, { key: "y", ctrlKey: true });
  expect(mocks.send).toHaveBeenLastCalledWith(
    "main",
    expect.objectContaining({ kind: "op", from: "schematic", method: "redo" }),
  );
}, 15000);

it("moves back by closing its own window, which makes main re-attach the panel", async () => {
  for (const panel of ["mapping", "schematic"] as const) {
    const hellos = sent("hello").length;
    const view = render(() => <PanelWindow panel={panel} />);
    await waitFor(() => expect(sent("hello")).toHaveLength(hellos + 1));
    const button = screen.getByRole("button", { name: "Move back" });
    expect(button.getAttribute("title")).toBe(
      `Close this window and show ${panel === "mapping" ? "Board Mapping" : "Schematic"} in the main window`,
    );
    fireEvent.click(button);
    expect(mocks.closePanel).toHaveBeenLastCalledWith(panel);
    // A failure is reported rather than swallowed.
    mocks.closePanel.mockRejectedValueOnce(new Error("The window could not be closed."));
    fireEvent.click(button);
    await waitFor(() =>
      expect(view.container.querySelector("footer")?.textContent).toContain("could not be closed"),
    );
    mocks.closePanel.mockResolvedValue(undefined);
    view.unmount();
  }
});

it("hands project actions to the main window: its Projects tab and its window controls", async () => {
  mocks.native = true;
  await connected();
  relay!(frame({ doc: null, path: null }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Open the Projects tab" })).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "Open the Projects tab" }));
  expect(mocks.focusMain).toHaveBeenCalledTimes(1);
  expect(mocks.send).toHaveBeenLastCalledWith("main", { kind: "show", from: "mapping", tab: 0 });
  // Native caption controls act on this window only.
  fireEvent.click(screen.getByRole("button", { name: "Minimize" }));
  expect(mocks.runWindowAction).toHaveBeenCalledWith("minimize");
  maximized!(true);
  await waitFor(() => expect(screen.getByRole("button", { name: "Restore" })).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "Restore" }));
  expect(mocks.runWindowAction).toHaveBeenLastCalledWith("toggleMaximize");
}, 15000);
