// "Open recent" row of the File menu plus its flyout. Moving the pointer
// over the row opens the recent projects in a second menu level to its right
// and keeps them open long enough to cross a neighbouring item diagonally;
// leaving the row or the flyout closes them. ArrowRight/Enter/Space open the
// flyout for keyboards and focus its first project, ArrowLeft/Escape close
// one level and return focus to the row. The host owns `open`, so closing
// the File menu closes the flyout with it.

import { For, Show, createSignal, onCleanup, onMount } from "solid-js";
import { ActionIcon } from "./ActionIcon";
import type { RecentProject } from "./projects/recent";

/** Grace period before a pointer that left the row closes the flyout. */
export const RECENT_CLOSE_DELAY_MS = 250;

export function OpenRecentMenu(props: {
  entries: RecentProject[];
  /** True while projects cannot be opened (browser preview, empty list). */
  disabled: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (path: string) => void;
}) {
  let row: HTMLButtonElement | undefined;
  let list: HTMLDivElement | undefined;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  const [focusOnOpen, setFocusOnOpen] = createSignal(false);

  const cancelClose = () => {
    clearTimeout(closeTimer);
    closeTimer = undefined;
  };
  onCleanup(cancelClose);

  const firstProject = () =>
    list?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)');

  const show = (focusProjects: boolean) => {
    if (props.disabled) return;
    cancelClose();
    if (props.open) {
      // Already open (pointer is on the row): re-enter from the keyboard.
      if (focusProjects) firstProject()?.focus();
      return;
    }
    setFocusOnOpen(focusProjects);
    props.onOpenChange(true);
  };

  const hide = (delay = 0) => {
    cancelClose();
    if (delay) closeTimer = setTimeout(() => props.onOpenChange(false), delay);
    else props.onOpenChange(false);
  };

  return (
    <div
      class="menu-submenu"
      onMouseEnter={() => show(false)}
      onMouseLeave={() => hide(RECENT_CLOSE_DELAY_MS)}
    >
      <button
        ref={row}
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={props.open}
        disabled={props.disabled}
        onClick={() => show(false)}
        onKeyDown={(event) => {
          if (props.disabled) return;
          if (
            event.key !== "ArrowRight" &&
            event.key !== "Enter" &&
            event.key !== " "
          ) {
            return;
          }
          event.preventDefault();
          show(true);
        }}
      >
        <ActionIcon name="Open recent" />
        Open recent
        <span class="menu-more" aria-hidden="true">
          ▸
        </span>
      </button>
      <Show when={props.open}>
        <RecentFlyout
          entries={props.entries}
          focusFirst={focusOnOpen()}
          onList={(element) => (list = element)}
          onPick={props.onPick}
          onCloseLevel={() => {
            hide();
            row?.focus();
          }}
          onFocusReturn={() => row?.focus()}
        />
      </Show>
    </div>
  );
}

/** The flyout: one menu level listing the recent projects. */
function RecentFlyout(props: {
  entries: RecentProject[];
  /** Focus the first project once mounted (keyboard-opened). */
  focusFirst: boolean;
  onList: (element: HTMLDivElement) => void;
  onPick: (path: string) => void;
  /** Closes this level and returns focus to the row. */
  onCloseLevel: () => void;
  /** Refocuses the row when the flyout disappears while holding focus. */
  onFocusReturn: () => void;
}) {
  let list: HTMLDivElement | undefined;

  onMount(() => {
    if (props.focusFirst) {
      list
        ?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')
        ?.focus();
    }
  });
  // Hover-away can close the flyout while keyboard focus sits inside it; the
  // focused item is about to be removed, so park focus on the parent row.
  onCleanup(() => {
    if (
      list &&
      document.activeElement &&
      list.contains(document.activeElement)
    ) {
      props.onFocusReturn();
    }
  });

  return (
    <div
      ref={(element) => {
        list = element;
        props.onList(element);
      }}
      role="menu"
      aria-label="Recent projects"
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation(); // one level: the File menu stays open
        props.onCloseLevel();
      }}
    >
      <For each={props.entries}>
        {(entry) => (
          <button
            role="menuitem"
            title={entry.path}
            onClick={() => props.onPick(entry.path)}
          >
            <ActionIcon name="Open" />
            <span class="menu-item-label">{entry.name}</span>
            <span class="menu-item-detail">{entry.path}</span>
          </button>
        )}
      </For>
    </div>
  );
}
