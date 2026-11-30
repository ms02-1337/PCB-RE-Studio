// Board Mapping tab content while the panel lives in its own window
// (docs/decisions/0017-detached-board-mapping-window.md). The tab stays so
// the tab order keeps its meaning; the notice says where the panel went and
// offers the two ways back.

import { Show } from "solid-js";
import { ActionIcon } from "./ActionIcon";

export function DetachedPanelNotice(props: {
  /** The panel's error banner: window actions fail here, where they are. */
  error: () => string;
  onShow: () => void;
  onReturn: () => void;
}) {
  return (
    <div class="pl-detached" role="status">
      <h2>Board Mapping is open in a separate window</h2>
      <p>
        Edits made in either window are kept in sync and saved together. Close that
        window to show Board Mapping here again.
      </p>
      <div class="pl-empty-actions">
        <button onClick={props.onShow} title="Bring the Board Mapping window to the front">
          <ActionIcon name="Show window" />
          Show window
        </button>
        <button onClick={props.onReturn} title="Close the separate window and show Board Mapping here">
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
