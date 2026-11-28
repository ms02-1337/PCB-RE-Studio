// Tab-row help affordance: a "?" button at the far right of the workspace tab
// row. Hovering (or keyboard-focusing) the button reveals a card with the
// ACTIVE tab's keyboard shortcuts plus the global combinations; it closes on
// mouse-leave, focus loss, or Escape. The card is a DOM child of the hover
// wrapper and sits flush under it, so moving the pointer onto the card keeps
// it open and scrollable.

import { Show, createSignal } from "solid-js";
import { ActionIcon } from "./ActionIcon";
import { shortcutGroups, tabHasShortcuts, type TabName } from "./shortcuts";

export function ShortcutsHelp(props: { activeTab: TabName }) {
  const [open, setOpen] = createSignal(false);
  return (
    <span
      class="shortcuts-help"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        class="shortcuts-help-button"
        aria-label="Keyboard shortcuts"
        title="Keyboard shortcuts"
        aria-describedby={open() ? "shortcuts-help-card" : undefined}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            setOpen(false);
          }
        }}
      >
        <ActionIcon name="Shortcuts" />
      </button>
      <Show when={open()}>
        <div
          class="shortcuts-card"
          id="shortcuts-help-card"
          role="group"
          aria-label={`${props.activeTab} keyboard shortcuts`}
        >
          <header>{props.activeTab} shortcuts</header>
          {/* A pointer wheel over the card scrolls long lists instead of the
              canvas underneath; the wrapper's hover keeps it open. */}
          <div class="shortcuts-card-scroll">
            <Show when={!tabHasShortcuts(props.activeTab)}>
              <p class="shortcuts-empty">No shortcuts specific to this tab.</p>
            </Show>
            {shortcutGroups(props.activeTab).map((group) => (
              <section class="shortcuts-group">
                <h3>{group.title}</h3>
                <ul>
                  {group.items.map((item) => (
                    <li class="shortcuts-row">
                      <span class="shortcuts-label">{item.label}</span>
                      <span class="shortcuts-keys">
                        {item.keys.split("+").map((part) => (
                          <kbd>{part.trim()}</kbd>
                        ))}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </div>
      </Show>
    </span>
  );
}
