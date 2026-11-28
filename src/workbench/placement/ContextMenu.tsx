// Keyboard-operable context menu (role="menu") with recursive submenus, used
// by the placement canvas. One MenuList per level owns roving focus over its
// DIRECT items (never the descendants of an open submenu); ArrowRight opens a
// child submenu and focuses its first enabled item, ArrowLeft/Escape close one
// level (the whole menu only at the top), hover opens without stealing focus,
// and a submenu that unmounts while focused returns focus to its parent item.

import { For, Show, createSignal, onCleanup, onMount } from "solid-js";
import { ActionIcon } from "../ActionIcon";

export interface MenuItem {
  label: string;
  shortcut?: string;
  disabled?: boolean;
  /** Explanation shown when disabled (e.g. locked components). */
  reason?: string;
  run?: () => void;
  /** Nested submenu; present items open children instead of running. */
  children?: MenuItem[];
}

export function ContextMenu(props: {
  x: number;
  y: number;
  items: MenuItem[];
  onClose: () => void;
  restoreFocus?: HTMLElement | null;
  /** Accessible name of the menu; the canvas context menu keeps the default. */
  ariaLabel?: string;
  /** The control that opened the menu (the header's View button, Board
   * Mapping). Presses on it are left to the control, which toggles the menu
   * on click - an outside press would otherwise close the menu right before
   * that click reopened it. */
  trigger?: HTMLElement;
  /** A modal menu (the default: the canvas context menu) blocks the page
   * behind its backdrop. A button's dropdown is not modal: the backdrop lets
   * presses through (see .ctx-backdrop-passive), so the trigger under it
   * stays pressable to toggle the menu, and a press elsewhere closes the
   * menu and still reaches what it pressed. */
  modal?: boolean;
}) {
  let menu: HTMLDivElement | undefined;
  const [position, setPosition] = createSignal({ x: props.x, y: props.y });
  /** The root level's key handler, registered on mount. Real keyboards
   * dispatch on the focused item (which bubbles through the list), but
   * container-dispatched synthetic keys only reach the menu div itself. */
  let rootHandler: ((event: KeyboardEvent) => void) | undefined;

  onMount(() => {
    if (menu) {
      const rect = menu.getBoundingClientRect();
      setPosition({
        x: Math.min(props.x, window.innerWidth - rect.width - 8),
        y: Math.min(props.y, window.innerHeight - rect.height - 8),
      });
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (props.trigger?.contains(target)) return;
      if (menu && !menu.contains(target)) close();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    onCleanup(() => window.removeEventListener("pointerdown", onPointerDown, true));
  });

  const close = () => {
    props.onClose();
    props.restoreFocus?.focus?.();
  };

  return (
    <div
      class="ctx-backdrop"
      classList={{ "ctx-backdrop-passive": props.modal === false }}
      onPointerDown={(event) => event.preventDefault()}
    >
      <div
        ref={menu}
        class="ctx-menu"
        role="menu"
        aria-label={props.ariaLabel ?? "Canvas actions"}
        style={{ left: `${position().x}px`, top: `${position().y}px` }}
        onKeyDown={(event) => { if (event.target === menu) rootHandler?.(event); }}
      >
        <MenuList items={props.items} close={close} focusOnMount onHandlerReady={(handler) => { rootHandler = handler; }} />
      </div>
    </div>
  );
}

/** One menu level: roving focus and submenu index for its DIRECT items. */
function MenuList(props: {
  items: MenuItem[];
  /** Closes the whole menu (leaf activation, top-level Escape). */
  close: () => void;
  /** Closes THIS submenu and returns focus to its parent item. */
  closeLevel?: () => void;
  /** Focus the first enabled item once mounted (root + keyboard-opened). */
  focusOnMount?: boolean;
  /** Refocus the parent item when this list unmounts while focused. */
  onFocusReturn?: () => void;
  /** Hands the level's key handler to the host (container-dispatched keys). */
  onHandlerReady?: (handler: (event: KeyboardEvent) => void) => void;
}) {
  const [openIndex, setOpenIndex] = createSignal<number | null>(null);
  const [focusOnOpen, setFocusOnOpen] = createSignal(false);
  let list: HTMLDivElement | undefined;

  /** Only the level's own items: entry divs are direct children, so open
   * submenu buttons (deeper descendants) never join the roving focus. */
  const itemButtons = (): HTMLButtonElement[] => {
    if (!list) return [];
    return Array.from(list.children)
      .filter((child) => child.classList.contains("ctx-entry"))
      .map((child) => child.querySelector<HTMLButtonElement>('button[role="menuitem"]'))
      .filter((button): button is HTMLButtonElement => Boolean(button && !button.disabled));
  };

  onMount(() => {
    if (props.onHandlerReady) props.onHandlerReady(handleKeyDown);
    if (props.focusOnMount) itemButtons()[0]?.focus();
  });
  // Hover-away can close this list while keyboard focus sits inside it; the
  // focused element is about to be removed, so park focus on the parent item.
  onCleanup(() => {
    if (props.onFocusReturn && list && document.activeElement && list.contains(document.activeElement)) {
      props.onFocusReturn();
    }
  });

  const handleKeyDown = (event: KeyboardEvent) => {
    const items = itemButtons();
    const current = items.findIndex((item) => item === document.activeElement);
    // Every key this level acts on stops here: ancestors must not rove focus
    // for keys an open submenu already consumed.
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation(); // one level at a time, never the ancestors too
      if (props.closeLevel) props.closeLevel();
      else props.close();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      if (!items.length) return;
      const delta = event.key === "ArrowDown" ? 1 : -1;
      const next = (Math.max(current, 0) + delta + items.length) % items.length;
      items[next]?.focus();
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      event.stopPropagation();
      if (!items.length) return;
      items[event.key === "Home" ? 0 : items.length - 1]?.focus();
    } else if (event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  return (
    <div class="ctx-list" role="presentation" ref={list} onKeyDown={handleKeyDown}>
      <For each={props.items}>
        {(item, index) => (
          <MenuEntry
            item={item}
            open={openIndex() === index()}
            focusOnOpen={focusOnOpen()}
            openSelf={(focus) => { setFocusOnOpen(focus); setOpenIndex(index()); }}
            closeSelf={() => setOpenIndex(null)}
            closeAll={props.close}
          />
        )}
      </For>
    </div>
  );
}

/** One item row plus its (optional) open submenu. */
function MenuEntry(props: {
  item: MenuItem;
  open: boolean;
  focusOnOpen: boolean;
  openSelf: (focus: boolean) => void;
  closeSelf: () => void;
  closeAll: () => void;
}) {
  let button: HTMLButtonElement | undefined;
  const item = () => props.item;
  /** Parents advertise their submenu (even while disabled); opening stays
   * gated on the enabled state everywhere below. */
  const hasSubmenu = () => Boolean(item().children);
  const canOpen = () => hasSubmenu() && !item().disabled;

  return (
    <div
      class="ctx-entry"
      onMouseEnter={() => {
        if (canOpen()) props.openSelf(false); // hover peeks without stealing focus
        else props.closeSelf();
      }}
    >
      <button
        ref={button}
        role="menuitem"
        data-label={item().label}
        disabled={item().disabled}
        title={item().disabled ? (item().reason ?? item().label) : item().label}
        aria-haspopup={hasSubmenu() ? "menu" : undefined}
        aria-expanded={hasSubmenu() ? props.open : undefined}
        onClick={() => {
          if (item().disabled) return;
          if (canOpen()) {
            props.openSelf(true); // click or Enter: open (or refocus) the children
            return;
          }
          item().run?.();
          props.closeAll();
        }}
        onKeyDown={(event) => {
          if (!canOpen()) return;
          if (event.key === "ArrowRight") {
            event.preventDefault();
            props.openSelf(true);
          } else if ((event.key === "ArrowLeft" || event.key === "Escape") && props.open) {
            event.preventDefault();
            event.stopPropagation();
            button?.focus();
            props.closeSelf();
          }
        }}
      >
        <span><ActionIcon name={item().label} />{item().label}</span>
        <Show when={hasSubmenu()}>
          <span class="ctx-more" aria-hidden="true">▸</span>
        </Show>
        <Show when={item().shortcut}>
          <span class="ctx-shortcut">{item().shortcut}</span>
        </Show>
      </button>
      <Show when={hasSubmenu() && props.open}>
        <div
          class="ctx-submenu"
          role="menu"
          aria-label={item().label}
          ref={(el) => {
            // Flip leftwards when the submenu would overflow the viewport.
            queueMicrotask(() => {
              const rect = el.getBoundingClientRect();
              if (rect.width > 0 && rect.right > window.innerWidth - 8 && rect.left > rect.width + 8) {
                el.classList.add("ctx-flip-left");
              }
            });
          }}
        >
          <MenuList
            items={item().children!}
            close={props.closeAll}
            closeLevel={() => { button?.focus(); props.closeSelf(); }}
            focusOnMount={props.focusOnOpen}
            onFocusReturn={() => button?.focus()}
          />
        </div>
      </Show>
    </div>
  );
}
