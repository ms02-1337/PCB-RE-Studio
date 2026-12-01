import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  native: false,
  label: "main",
  invoke: vi.fn(),
  listen: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => mocks.native, invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));
// The window label is read synchronously (no IPC); each test picks the role.
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: mocks.label }) }));
import { ProjectBridgeError } from "./project";
import {
  closePanelWindow,
  focusMainWindow,
  isPanelId,
  listenPanelMessages,
  listenPanelWindowClosed,
  MAPPING_PANEL,
  openPanelWindow,
  PANEL_IDS,
  SCHEMATIC_PANEL,
  sendPanelMessage,
} from "./panelLink";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.native = false;
  mocks.label = "main";
});

it("keeps browser preview free of native calls and honest about it", async () => {
  for (const call of [
    () => openPanelWindow(MAPPING_PANEL),
    () => openPanelWindow(SCHEMATIC_PANEL),
    () => closePanelWindow(SCHEMATIC_PANEL),
    () => focusMainWindow(),
    () => sendPanelMessage("mapping", { kind: "frame" }),
    () => sendPanelMessage("schematic", { kind: "frame" }),
  ]) {
    await expect(call()).rejects.toMatchObject({
      name: "ProjectBridgeError",
      code: "preview_unavailable",
      message: "Separate windows are available in the desktop app.",
    });
  }
  // Listeners still resolve, so a caller never has to branch on the host.
  const stop = await listenPanelMessages(vi.fn());
  expect(typeof stop).toBe("function");
  expect(await listenPanelWindowClosed(vi.fn())).toBeTypeOf("function");
  expect(mocks.invoke).not.toHaveBeenCalled();
  expect(mocks.listen).not.toHaveBeenCalled();
});

it("names the commands and payloads Rust owns", async () => {
  mocks.native = true;
  mocks.invoke.mockResolvedValue(null);
  await openPanelWindow(MAPPING_PANEL);
  await openPanelWindow(SCHEMATIC_PANEL);
  await closePanelWindow(MAPPING_PANEL);
  await focusMainWindow();
  await sendPanelMessage("mapping", { kind: "frame", session: 1, seq: 1 });
  await sendPanelMessage("schematic", { kind: "frame", session: 1, seq: 1 });
  await sendPanelMessage("main", { kind: "op", session: 1, method: "undo", args: [], ids: [] });
  expect(mocks.invoke.mock.calls).toEqual([
    ["panel_window_open", { panel: "mapping" }],
    ["panel_window_open", { panel: "schematic" }],
    ["panel_window_close", { panel: "mapping" }],
    ["main_window_focus", {}],
    ["panel_link_send", { target: "mapping", message: { kind: "frame", session: 1, seq: 1 } }],
    ["panel_link_send", { target: "schematic", message: { kind: "frame", session: 1, seq: 1 } }],
    ["panel_link_send", { target: "main", message: { kind: "op", session: 1, method: "undo", args: [], ids: [] } }],
  ]);
});

it("recognizes the panel ids, which are exactly the guest window labels", () => {
  expect([...PANEL_IDS]).toEqual(["mapping", "schematic"]);
  expect(isPanelId("mapping")).toBe(true);
  expect(isPanelId("schematic")).toBe(true);
  for (const other of ["main", "", "Mapping", "bom"]) expect(isPanelId(other)).toBe(false);
});

it("normalizes native failures to typed errors with the caller's fallback", async () => {
  mocks.native = true;
  // A structured Rust error keeps its code and message.
  mocks.invoke.mockRejectedValueOnce({ code: "window_failed", message: "The window could not be opened.", detail: "os error 5" });
  await expect(openPanelWindow(MAPPING_PANEL)).rejects.toMatchObject({
    name: "ProjectBridgeError",
    code: "window_failed",
    message: "The window could not be opened.",
    detail: "os error 5",
  });
  // Anything else falls back to the bridge's own sentence.
  mocks.invoke.mockRejectedValueOnce("raw");
  await expect(sendPanelMessage("main", { kind: "hello" })).rejects.toMatchObject({
    code: "unknown",
    message: "The message could not be delivered.",
  });
  mocks.invoke.mockRejectedValueOnce(undefined);
  await expect(closePanelWindow(MAPPING_PANEL)).rejects.toMatchObject({
    name: "ProjectBridgeError",
    code: "unknown",
    message: "The window could not be closed.",
  });
  mocks.invoke.mockRejectedValueOnce(undefined);
  await expect(openPanelWindow(MAPPING_PANEL)).rejects.toBeInstanceOf(ProjectBridgeError);
  expect(mocks.invoke).toHaveBeenCalledTimes(4);
});

it("delivers relayed payloads to the handler and unlistens on demand", async () => {
  mocks.native = true;
  const unlisten = vi.fn();
  let relay: ((event: { payload: unknown }) => void) | undefined;
  let closed: ((event: { payload: unknown }) => void) | undefined;
  mocks.listen.mockImplementation(async (event: string, handler: (event: { payload: unknown }) => void) => {
    if (event === "panel-link:main") relay = handler;
    else closed = handler;
    return unlisten;
  });
  const received = vi.fn();
  const destroyed = vi.fn();
  const stop = await listenPanelMessages(received);
  const stopClosed = await listenPanelWindowClosed(destroyed);
  relay!({ payload: { kind: "frame", session: 1, seq: 1 } });
  closed!({ payload: "mapping" });
  expect(received).toHaveBeenCalledWith({ kind: "frame", session: 1, seq: 1 });
  expect(destroyed).toHaveBeenCalledWith("mapping");
  stop();
  stopClosed();
  expect(unlisten).toHaveBeenCalledTimes(2);
});

it("listens on the event named after its own window, so guests never see each other's traffic", async () => {
  mocks.native = true;
  mocks.listen.mockResolvedValue(vi.fn());
  const names: string[] = [];
  mocks.listen.mockImplementation(async (event: string) => {
    names.push(event);
    return vi.fn();
  });
  for (const label of ["main", "mapping", "schematic"]) {
    mocks.label = label;
    await listenPanelMessages(vi.fn());
  }
  expect(names).toEqual(["panel-link:main", "panel-link:mapping", "panel-link:schematic"]);
});

it("reports a listener that could not be installed", async () => {
  mocks.native = true;
  mocks.listen.mockRejectedValue("native detail");
  await expect(listenPanelMessages(vi.fn())).rejects.toThrow("The panel link could not be started.");
  await expect(listenPanelWindowClosed(vi.fn())).rejects.toThrow("The panel link could not be started.");
});
