// Detached panel windows (docs/decisions/0017-detached-board-mapping-window.md,
// docs/decisions/0018-detached-schematic-window-and-cross-probe.md).
// Rust creates, shows and closes the guest windows and relays the JSON
// messages through which the main window stays the single document
// authority; this bridge only names those commands. Browser preview throws
// honest errors instead of faking windows.

import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { bridgeError, ProjectBridgeError } from "./project";

/** The panels that can live in their own window; each is its window label. */
export const PANEL_IDS = ["mapping", "schematic"] as const;
export type PanelId = (typeof PANEL_IDS)[number];
/** Relay addressees: the authoritative main window or a known guest. */
export type PanelTarget = "main" | PanelId;
export const MAPPING_PANEL: PanelId = "mapping";
export const SCHEMATIC_PANEL: PanelId = "schematic";
export const MAIN_WINDOW_TARGET = "main" as const;
/** Prefix of the event every window listens on; Rust completes it with the
 * recipient's label, so a window only receives what was addressed to it. */
export const LINK_EVENT_PREFIX = "panel-link:";

/** Type guard for untrusted input (a relayed message's `from`). */
export function isPanelId(value: unknown): value is PanelId {
  return typeof value === "string" && (PANEL_IDS as readonly string[]).includes(value);
}

/** A relayed message as received: a JSON object with a string `kind`. The
 * workbench layer owns the concrete shapes and validates them on receipt
 * (see placement/panelLinkProtocol.ts). */
export interface PanelMessage {
  kind: string;
  [key: string]: unknown;
}

const PREVIEW_MESSAGE = "Separate windows are available in the desktop app.";

function preview(): ProjectBridgeError {
  return new ProjectBridgeError("preview_unavailable", PREVIEW_MESSAGE);
}

async function call<T>(command: string, payload: Record<string, unknown>, fallback: string): Promise<T> {
  if (!isTauri()) throw preview();
  try {
    return await invoke<T>(command, payload);
  } catch (error) {
    throw bridgeError(error, fallback);
  }
}

/** Opens the guest window for `panel`, or shows it when it already exists. */
export function openPanelWindow(panel: PanelId): Promise<void> {
  return call("panel_window_open", { panel }, "The window could not be opened.");
}

/** Closes the guest window; main then re-attaches the panel. */
export function closePanelWindow(panel: PanelId): Promise<void> {
  return call("panel_window_close", { panel }, "The window could not be closed.");
}

/** Brings the main window forward (a guest cannot focus it by itself). */
export function focusMainWindow(): Promise<void> {
  return call("main_window_focus", {}, "The main window could not be shown.");
}

/** Relays one message to `target`; delivery is in send order. */
export function sendPanelMessage(target: PanelTarget, message: object): Promise<void> {
  return call("panel_link_send", { target, message }, "The message could not be delivered.");
}

async function subscribe<T>(
  event: string,
  handler: (payload: T) => void,
  failure: string,
): Promise<UnlistenFn> {
  if (!isTauri()) return () => {};
  try {
    return await listen<T>(event, (event) => handler(event.payload));
  } catch {
    throw new Error(failure);
  }
}

/** Receives relayed messages addressed to this window: the event is named
 * after the window's own label, read synchronously before any IPC. */
export function listenPanelMessages(handler: (message: PanelMessage) => void): Promise<UnlistenFn> {
  const address = isTauri() ? getCurrentWindow().label : MAIN_WINDOW_TARGET;
  return subscribe<PanelMessage>(`${LINK_EVENT_PREFIX}${address}`, handler, "The panel link could not be started.");
}

/** Receives the label of each guest window that was destroyed. */
export function listenPanelWindowClosed(handler: (label: string) => void): Promise<UnlistenFn> {
  return subscribe<string>("panel-window-closed", handler, "The panel link could not be started.");
}
