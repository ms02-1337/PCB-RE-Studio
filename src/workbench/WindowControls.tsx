// Caption buttons of the frameless main window and of a detached panel
// window: minimize, maximize/restore, close. Disabled with an explanatory
// tooltip in the browser preview, which has no native window.

import { Show } from "solid-js";
import type { WindowAction } from "../bridge/window";

const UNAVAILABLE = "Window controls are available in the desktop app";

export function WindowControls(props: {
  native: boolean;
  maximized: boolean;
  onAction: (action: WindowAction) => void;
}) {
  return (
    <div class="window-controls">
      <button
        disabled={!props.native}
        aria-label="Minimize"
        title={props.native ? "Minimize" : UNAVAILABLE}
        onClick={() => props.onAction("minimize")}
      >
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <path d="M1 6h10" />
        </svg>
      </button>
      <button
        disabled={!props.native}
        aria-label={props.maximized ? "Restore" : "Maximize"}
        title={props.native ? (props.maximized ? "Restore" : "Maximize") : UNAVAILABLE}
        onClick={() => props.onAction("toggleMaximize")}
      >
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <Show
            when={props.maximized}
            fallback={<rect x="1.5" y="1.5" width="9" height="9" />}
          >
            <path d="M4 3V1.5h6.5V8H9" />
            <rect x="1.5" y="4" width="6.5" height="6.5" />
          </Show>
        </svg>
      </button>
      <button
        class="window-close"
        disabled={!props.native}
        aria-label="Close window"
        title={props.native ? "Close" : UNAVAILABLE}
        onClick={() => props.onAction("close")}
      >
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <path d="m1.5 1.5 9 9m0-9-9 9" />
        </svg>
      </button>
    </div>
  );
}
