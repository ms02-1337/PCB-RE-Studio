// Context menu behavior: viewport-clamped positioning, roving focus over
// enabled items with arrow keys, Escape close with focus restore, and item
// activation. jsdom reports zero-size rects, so clamping lands at
// innerWidth/innerHeight minus the 8px margin.

import { it, expect, vi } from "vitest";
import { cleanup, render, screen, fireEvent } from "@solidjs/testing-library";
import { ContextMenu, type MenuItem } from "./ContextMenu";

function makeItems(): MenuItem[] {
  return [
    { label: "Fit to view", shortcut: "0", run: vi.fn() },
    { label: "Zoom 100%", shortcut: "1", run: vi.fn() },
    { label: "Delete", disabled: true, reason: "Component is locked", run: vi.fn() },
  ];
}

function mount(items: MenuItem[], restoreFocus?: HTMLElement | null, trigger?: HTMLElement) {
  const onClose = vi.fn();
  render(() => (
    <ContextMenu x={40} y={30} items={items} onClose={onClose} restoreFocus={restoreFocus} trigger={trigger} />
  ));
  return { onClose };
}

const enabledItems = () =>
  screen
    .getAllByRole("menuitem")
    .filter((item) => !(item as HTMLButtonElement).disabled) as HTMLButtonElement[];

it("opens positioned at the pointer and focuses the first enabled item", () => {
  mount(makeItems());
  const menu = screen.getByRole("menu", { name: "Canvas actions" });
  expect(menu.style.left).toBe("40px");
  expect(menu.style.top).toBe("30px");
  const enabled = enabledItems();
  expect(enabled).toHaveLength(2);
  expect((screen.getByRole("menuitem", { name: /Delete/ }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  expect(document.activeElement).toBe(enabled[0]);
});

it("clamps the menu inside the viewport", () => {
  render(() => (
    <ContextMenu x={5000} y={5000} items={makeItems()} onClose={vi.fn()} />
  ));
  const menu = screen.getByRole("menu", { name: "Canvas actions" });
  expect(menu.style.left).toBe(`${window.innerWidth - 8}px`);
  expect(menu.style.top).toBe(`${window.innerHeight - 8}px`);
});

it("arrow keys move focus through enabled items and wrap", () => {
  mount(makeItems());
  const menu = screen.getByRole("menu", { name: "Canvas actions" });
  const [first, second] = enabledItems();
  fireEvent.keyDown(menu, { key: "ArrowDown" });
  expect(document.activeElement).toBe(second);
  fireEvent.keyDown(menu, { key: "ArrowDown" });
  expect(document.activeElement).toBe(first); // wraps past the end
  fireEvent.keyDown(menu, { key: "ArrowUp" });
  expect(document.activeElement).toBe(second);
  fireEvent.keyDown(menu, { key: "Home" });
  expect(document.activeElement).toBe(first);
});

it("Escape closes the menu and restores focus to the invoker", () => {
  const invoker = document.createElement("button");
  document.body.appendChild(invoker);
  invoker.focus();
  const { onClose } = mount(makeItems(), invoker);
  fireEvent.keyDown(screen.getByRole("menu", { name: "Canvas actions" }), { key: "Escape" });
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(invoker);
  invoker.remove();
});

it("activating an item runs its action and closes the menu", () => {
  const items = makeItems();
  const { onClose } = mount(items);
  const second = enabledItems()[1];
  fireEvent.click(second);
  expect(items[1].run).toHaveBeenCalledTimes(1);
  expect(items[0].run).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("takes the accessible name of the control that opened it", () => {
  render(() => <ContextMenu x={40} y={30} items={makeItems()} onClose={vi.fn()} ariaLabel="View orientation" />);
  expect(screen.getByRole("menu", { name: "View orientation" })).toBeDefined();
  expect(screen.queryByRole("menu", { name: "Canvas actions" })).toBeNull();
});

it("leaves a press on the trigger control to that control, so it can toggle the menu", () => {
  const trigger = document.createElement("button");
  document.body.appendChild(trigger);
  const { onClose } = mount(makeItems(), null, trigger);
  // A dropdown's own button: closing here would be undone by the click that
  // follows the press and reopens the menu.
  fireEvent.pointerDown(trigger);
  expect(onClose).not.toHaveBeenCalled();
  // Any other press still closes the menu.
  fireEvent.pointerDown(document.body);
  expect(onClose).toHaveBeenCalledTimes(1);
  trigger.remove();
});

it("is modal by default; a non-modal menu's backdrop lets presses through to the trigger beneath", () => {
  render(() => <ContextMenu x={40} y={30} items={makeItems()} onClose={vi.fn()} />);
  expect(screen.getByRole("menu", { name: "Canvas actions" }).parentElement!.className).toBe("ctx-backdrop");
  cleanup();
  render(() => <ContextMenu x={40} y={30} items={makeItems()} onClose={vi.fn()} modal={false} />);
  // The stylesheet makes this backdrop `pointer-events: none`, so in a real
  // browser the press reaches the trigger button under it instead of the
  // backdrop - which would close the menu as an outside press.
  expect(screen.getByRole("menu", { name: "Canvas actions" }).parentElement!.classList.contains("ctx-backdrop-passive")).toBe(true);
});

// Nested submenus: keyboard open/close per level, hover peeking, and leaf
// activation closing the whole menu.
function makeNested(): MenuItem[] {
  return [
    {
      label: "Align",
      children: [
        {
          label: "Vertical",
          children: [
            { label: "Left", run: vi.fn() },
            { label: "Right", run: vi.fn() },
          ],
        },
        { label: "Horizontal", children: [{ label: "Top", run: vi.fn() }] },
      ],
    },
    { label: "Delete", run: vi.fn() },
  ];
}

const itemButton = (label: string) => screen.getByRole("menuitem", { name: label }) as HTMLButtonElement;
const press = (label: string, key: string) =>
  fireEvent.keyDown(itemButton(label), { key });

it("ArrowRight opens submenus level by level and focuses the first child", () => {
  mount(makeNested());
  expect(document.activeElement).toBe(itemButton("Align"));
  press("Align", "ArrowRight");
  expect(document.activeElement).toBe(itemButton("Vertical"));
  press("Vertical", "ArrowRight");
  expect(document.activeElement).toBe(itemButton("Left"));
  // Leaves stay reachable with the level's roving focus.
  press("Left", "ArrowDown");
  expect(document.activeElement).toBe(itemButton("Right"));
});

it("Escape closes one submenu level at a time and refocuses the parent item", () => {
  const { onClose } = mount(makeNested());
  press("Align", "ArrowRight");
  press("Vertical", "ArrowRight");
  expect(screen.getByRole("menuitem", { name: "Left" })).toBeDefined();
  press("Left", "Escape");
  expect(screen.queryByRole("menuitem", { name: "Left" })).toBeNull();
  expect(document.activeElement).toBe(itemButton("Vertical"));
  // The whole menu survives; a second Escape closes the Vertical submenu too.
  press("Vertical", "Escape");
  expect(screen.queryByRole("menuitem", { name: "Horizontal" })).toBeNull();
  expect(document.activeElement).toBe(itemButton("Align"));
  expect(onClose).not.toHaveBeenCalled();
  // Final Escape closes the menu itself.
  press("Align", "Escape");
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("hover opens a submenu without stealing focus and switching entries closes it", () => {
  mount(makeNested());
  const alignEntry = itemButton("Align").parentElement!;
  fireEvent.mouseEnter(alignEntry);
  expect(screen.getByRole("menuitem", { name: "Vertical" })).toBeDefined();
  expect(document.activeElement).toBe(itemButton("Align"));
  // Moving on to a leaf entry closes the peeked submenu; focused descendants
  // would return focus to their parent item.
  const deleteEntry = itemButton("Delete").parentElement!;
  fireEvent.mouseEnter(deleteEntry);
  expect(screen.queryByRole("menuitem", { name: "Vertical" })).toBeNull();
  expect(itemButton("Delete").disabled).toBe(false);
});

it("activating a nested leaf runs its action and closes the whole menu", () => {
  const items = makeNested();
  const { onClose } = mount(items);
  press("Align", "ArrowRight");
  press("Vertical", "ArrowRight");
  fireEvent.click(itemButton("Right"));
  expect((items[0].children![0].children![1]).run).toHaveBeenCalledTimes(1);
  expect((items[0].children![0].children![0]).run).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("ArrowLeft from an open parent closes just its submenu", () => {
  mount(makeNested());
  press("Align", "ArrowRight");
  expect(screen.getByRole("menuitem", { name: "Vertical" })).toBeDefined();
  press("Align", "ArrowLeft");
  expect(screen.queryByRole("menuitem", { name: "Vertical" })).toBeNull();
  expect(document.activeElement).toBe(itemButton("Align"));
});

it("disabled parents never expose their children", () => {
  const items = makeNested();
  items[0].disabled = true;
  items[0].reason = "No unlocked elements to align";
  mount(items);
  const align = itemButton("Align");
  expect(align.disabled).toBe(true);
  expect(align.title).toBe("No unlocked elements to align");
  expect(align.getAttribute("aria-haspopup")).toBe("menu");
  press("Align", "ArrowRight");
  expect(screen.queryByRole("menuitem", { name: "Vertical" })).toBeNull();
});
