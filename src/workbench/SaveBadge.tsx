// Inline save-status badge for the workspace tab row: a colored state dot
// plus the store's status message ("Unsaved changes" / "Saving…" /
// "Saved HH:MM:SS" / "Save failed: …" / "Save blocked: …"). Hidden while no
// project is open; colors come from theme tokens via data-state. A status
// may carry a clickable action (e.g. "Show in folder" after an HTML
// export) that lives exactly as long as the message does.

import { Show } from "solid-js";
import type { PlacementStore } from "./placement/store";

export function SaveBadge(props: { store: PlacementStore }) {
  return (
    <Show when={props.store.doc()}>
      <span
        class="tab-save-badge"
        aria-live="polite"
        title={props.store.projectPath() ?? undefined}
      >
        <span class="tab-save-dot" data-state={props.store.electrical?.queue().length ? "dirty" : props.store.saveState()} aria-hidden="true" />
        {props.store.electrical?.queue().length
          ? `${props.store.electrical.queue().length} electrical edits pending`
          : props.store.statusMessage()}
        <Show when={props.store.statusAction()} keyed>
          {(action) => (
            <button
              type="button"
              class="tab-save-action"
              title={action.title ?? action.label}
              onClick={() => void action.run()}
            >
              {action.label}
            </button>
          )}
        </Show>
      </span>
    </Show>
  );
}
