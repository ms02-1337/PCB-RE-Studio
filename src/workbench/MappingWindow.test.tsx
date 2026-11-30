import { render, screen, fireEvent, waitFor } from "@solidjs/testing-library";
import { beforeEach, expect, it, vi } from "vitest";
import type { FrameMessage } from "./placement/panelLinkProtocol";
import { SEED_TYPES, type ProjectDoc } from "./placement/projectDoc";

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
  MAPPING_PANEL: "mapping",
  MAIN_WINDOW_TARGET: "main",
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

import { MappingWindow } from "./MappingWindow";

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

const canvas = () => screen.queryByRole("application", { name: /board canvas/i });
const sent = (kind: string) => mocks.send.mock.calls.filter(([, message]) => message.kind === kind);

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

async function connected() {
  render(() => <MappingWindow />);
  await waitFor(() => expect(sent("hello")).toHaveLength(1));
  expect(mocks.send.mock.calls[0][0]).toBe("main");
}

it("asks for its first frame, then shows Board Mapping with the authority's theme and title", async () => {
  await connected();
  // Honest about the state until the answer arrives: no panel yet.
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(document.querySelector(".mapping-connection")?.textContent).toContain("Connecting");
  expect(canvas()).toBeNull();
  relay!(frame({ theme: "light", canUndo: true, saveState: "dirty", status: "Unsaved changes" }));
  await waitFor(() => expect(canvas()).toBeTruthy());
  expect(document.querySelector(".mapping-connection")).toBeNull();
  expect(document.querySelector(".mapping-window")?.getAttribute("data-theme")).toBe("light");
  await waitFor(() =>
    expect(mocks.setWindowTitle).toHaveBeenCalledWith("Board Mapping - Demo board"),
  );
  // The mirrored save state and history drive the same badge and menus as in main.
  expect(document.querySelector(".tab-save-badge")?.textContent).toContain("Unsaved");
  expect(screen.getByRole("tabpanel", { name: "Board Mapping" })).toBeTruthy();
  // Its lone tab is a label, not a control.
  expect(screen.queryByRole("tab")).toBeNull();
  expect(document.querySelector(".mapping-tab-label")?.textContent).toBe("Board Mapping");
  // Browser preview: the native caption buttons are present but unavailable.
  expect((screen.getByRole("button", { name: "Minimize" }) as HTMLButtonElement).disabled).toBe(true);
}, 15000);

it("reports a main window that does not answer, and retries on request", async () => {
  render(() => <MappingWindow helloTimeoutMs={30} />);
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
  render(() => <MappingWindow helloTimeoutMs={30} />);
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

it("moves back by closing its own window, which makes main re-attach the panel", async () => {
  await connected();
  const button = screen.getByRole("button", { name: "Move back" });
  expect(button.getAttribute("title")).toContain("main window");
  fireEvent.click(button);
  expect(mocks.closePanel).toHaveBeenCalledWith("mapping");
  // A failure is reported rather than swallowed.
  mocks.closePanel.mockRejectedValueOnce(new Error("The window could not be closed."));
  fireEvent.click(button);
  await waitFor(() =>
    expect(document.querySelector("footer")?.textContent).toContain("could not be closed"),
  );
});

it("hands project actions to the main window: its Projects tab and its window controls", async () => {
  mocks.native = true;
  await connected();
  relay!(frame({ doc: null, path: null }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Open the Projects tab" })).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "Open the Projects tab" }));
  expect(mocks.focusMain).toHaveBeenCalledTimes(1);
  expect(mocks.send).toHaveBeenLastCalledWith("main", { kind: "show", tab: 0 });
  // Native caption controls act on this window only.
  fireEvent.click(screen.getByRole("button", { name: "Minimize" }));
  expect(mocks.runWindowAction).toHaveBeenCalledWith("minimize");
  maximized!(true);
  await waitFor(() => expect(screen.getByRole("button", { name: "Restore" })).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "Restore" }));
  expect(mocks.runWindowAction).toHaveBeenLastCalledWith("toggleMaximize");
}, 15000);
