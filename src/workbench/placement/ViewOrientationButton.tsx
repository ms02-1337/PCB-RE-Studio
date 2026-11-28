// Header-row "View" button (Board Mapping): opens the view-orientation menu,
// which turns or flips the whole tab for viewing. It replaced the angle button
// that used to sit below the zoom controls of the tool column. The canvas
// context menu offers the same commands under "View orientation" - both share
// one item list, so they always agree.

import { Show, createEffect, createSignal, on } from "solid-js";
import { ActionIcon } from "../ActionIcon";
import { ContextMenu, type MenuItem } from "./ContextMenu";
import type { PlacementStore } from "./store";
import { isUpright, orientationDegrees, orientationMenuItems } from "./viewOrientation";

/** An open menu: where it sits (under the button) and what it lists. */
interface OpenMenu {
  x: number;
  y: number;
  items: MenuItem[];
}

export function ViewOrientationButton(props: { store: PlacementStore }) {
  const store = props.store;
  const [menu, setMenu] = createSignal<OpenMenu | null>(null);
  let button: HTMLButtonElement | undefined;
  // A project closed while the menu is open (by keyboard: any press elsewhere
  // closes the menu first) takes the menu with it.
  createEffect(on(() => Boolean(store.doc()), (hasDoc) => { if (!hasDoc) setMenu(null); }));
  /** The button does not show the angle, so the tooltip states it. */
  const title = () => {
    const orientation = store.view().orientation;
    if (isUpright(orientation)) return "Turn or flip the whole view";
    return `Turn or flip the whole view — now ${orientationDegrees(orientation)}°${orientation.mirrored ? ", mirrored" : ""}`;
  };
  return (
    <>
      <button
        ref={button}
        title={title()}
        aria-label="View orientation"
        aria-haspopup="menu"
        aria-expanded={menu() !== null}
        disabled={!store.doc()}
        onClick={(event) => {
          // A second click closes the menu; the menu itself ignores presses
          // on this button (its `trigger`) so the two never fight.
          if (menu()) {
            setMenu(null);
            button?.focus();
            return;
          }
          const rect = event.currentTarget.getBoundingClientRect();
          // The list is fixed at opening: a zoom or pan of the canvas under
          // the open menu (its backdrop lets the wheel through) must not
          // rebuild the list and drop the focused item. Every command closes
          // the menu, so the list cannot go stale.
          setMenu({
            x: rect.left,
            y: rect.bottom + 2,
            items: orientationMenuItems({
              turn: (op) => store.turnView(op),
              reset: () => store.resetViewOrientation(),
              upright: isUpright(store.view().orientation),
            }),
          });
        }}
        onPointerDown={(event) => {
          // While open, keep focus inside the menu: the default would move it
          // to this button, where Escape no longer reaches the menu.
          if (menu()) event.preventDefault();
        }}
      >
        <ActionIcon name="View orientation" />
        View
        <span class="pl-view-caret" aria-hidden="true">▾</span>
      </button>
      <Show when={menu()} keyed>
        {(open) => (
          <ContextMenu
            x={open.x}
            y={open.y}
            ariaLabel="View orientation"
            // Not modal: this button must stay pressable to toggle the menu.
            modal={false}
            trigger={button}
            items={open.items}
            onClose={() => setMenu(null)}
            restoreFocus={button ?? null}
          />
        )}
      </Show>
    </>
  );
}
