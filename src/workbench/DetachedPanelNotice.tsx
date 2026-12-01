// A tab's content while the panel lives in its own window
// (docs/decisions/0017-detached-board-mapping-window.md,
// docs/decisions/0018-detached-schematic-window-and-cross-probe.md). The tab
// stays so the tab order keeps its meaning; the notice says where the panel
// went and offers the two ways back.

import { Show } from "solid-js";
import { ActionIcon } from "./ActionIcon";
import type { PanelId } from "../bridge/panelLink";
import type { TabName } from "./shortcuts";

/** The panels that can live in a detached window, by window label, with the
 * name the main window shows for them (a tab of its own). */
export const DETACHABLE_PANELS: Record<PanelId, TabName> = {
  mapping: "Board Mapping",
  schematic: "Schematic",
};

export function panelTitle(panel: PanelId): TabName {
  return DETACHABLE_PANELS[panel];
}

export function DetachedPanelNotice(props: {
  /** The panel living elsewhere; names the tab it belongs to. */
  panel: PanelId;
  /** The panel's error banner: window actions fail here, where they are. */
  error: () => string;
  onShow: () => void;
  onReturn: () => void;
}) {
  const name = () => panelTitle(props.panel);
  return (
    <div class="pl-detached" role="status">
      <h2>{name()} is open in a separate window</h2>
      <p>
        Edits made in either window are kept in sync and saved together. Close that
        window to show {name()} here again.
      </p>
      <div class="pl-empty-actions">
        <button onClick={props.onShow} title={`Bring the ${name()} window to the front`}>
          <ActionIcon name="Show window" />
          Show window
        </button>
        <button onClick={props.onReturn} title={`Close the separate window and show ${name()} here`}>
          <ActionIcon name="Move back" />
          Move back
        </button>
      </div>
      <Show when={props.error()}>
        <p class="pl-error pl-panel-error" role="alert">
          {props.error()}
        </p>
      </Show>
    </div>
  );
}
