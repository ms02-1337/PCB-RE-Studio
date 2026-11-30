import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

export const hasNativeWindow = () => isTauri();
/** Native titlebar, Alt+F4 and programmatic close share the pending-edit barrier. */
export async function watchPendingClose(
  pending: () => boolean,
  finish: () => Promise<boolean>,
  release: () => void,
): Promise<() => void> {
  if (!isTauri()) return () => {};
  const window = getCurrentWindow();
  let accepted = false, running = false, active = true;
  const unlisten = await window.onCloseRequested(event => {
    if (accepted || (!running && !pending())) return;
    event.preventDefault();
    if (running) return;
    running = true;
    void finish().then(async ok => {
      if (ok && active) { accepted = true; await window.close(); }
    }).catch(() => { accepted = false; }).finally(() => { running = false; release(); });
  });
  return () => { active = false; unlisten(); };
}
export type WindowAction =
  "minimize" | "toggleMaximize" | "close" | "startDragging";
export async function runWindowAction(action: WindowAction): Promise<void> {
  if (!isTauri()) return;
  try {
    await getCurrentWindow()[action]();
  } catch {
    throw new Error("The window action could not be completed.");
  }
}
export async function watchMaximized(
  onChange: (value: boolean) => void,
): Promise<() => void> {
  if (!isTauri()) return () => {};
  try {
    const appWindow = getCurrentWindow();
    let active = true;
    const update = async () => {
      const value = await appWindow.isMaximized();
      if (active) onChange(value);
    };
    const unlisten = await appWindow.onResized(() => {
      void update().catch(() => {});
    });
    try {
      await update();
    } catch {
      unlisten();
      throw new Error();
    }
    return () => {
      active = false;
      unlisten();
    };
  } catch {
    throw new Error("Window state could not be loaded.");
  }
}
/** Sets the OS window title (taskbar, Alt+Tab); a failure keeps the current title. */
export async function setWindowTitle(title: string): Promise<void> {
  if (!isTauri()) return;
  try {
    await getCurrentWindow().setTitle(title);
  } catch {
    /* The title is cosmetic; the in-app title bar still shows it. */
  }
}
