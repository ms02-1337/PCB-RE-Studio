// "Open recent" flyout behavior: hover opens it without stealing focus and a
// grace period keeps it open across a diagonal pointer trip; keyboards enter
// it with ArrowRight/Enter/Space and leave one level with ArrowLeft/Escape;
// picking a project reports its path.

import { it, expect, vi } from "vitest";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { OpenRecentMenu, RECENT_CLOSE_DELAY_MS } from "./OpenRecentMenu";

const ENTRIES = [
  { path: "C:\\a\\one.pcbre", name: "One", at: 1 },
  { path: "C:\\a\\two.pcbre", name: "Two", at: 2 },
];

/** Mounts the row inside a host menu that owns `open`, like the File menu. */
function mount(options: { disabled?: boolean } = {}) {
  const onOpenChange = vi.fn();
  const onPick = vi.fn();
  let setOpen: (open: boolean) => void = () => undefined;
  const Host = () => {
    const [open, setOpenState] = createSignal(false);
    setOpen = setOpenState;
    return (
      <div role="menu" aria-label="File">
        <OpenRecentMenu
          entries={ENTRIES}
          disabled={options.disabled ?? false}
          open={open()}
          onOpenChange={(next) => {
            onOpenChange(next);
            setOpenState(next);
          }}
          onPick={onPick}
        />
      </div>
    );
  };
  const view = render(() => <Host />);
  const row = screen.getByRole("menuitem", {
    name: "Open recent",
  }) as HTMLButtonElement;
  return {
    ...view,
    row,
    rowArea: row.closest(".menu-submenu")!,
    onOpenChange,
    onPick,
    flyout: () => screen.queryByRole("menu", { name: "Recent projects" }),
    projects: () =>
      within(
        screen.getByRole("menu", { name: "Recent projects" }),
      ).getAllByRole("menuitem") as HTMLButtonElement[],
    setOpen: (open: boolean) => setOpen(open),
  };
}

it("advertises its submenu and opens it on hover without stealing focus", async () => {
  const elsewhere = document.createElement("button");
  document.body.appendChild(elsewhere);
  elsewhere.focus();
  const { row, rowArea, flyout, onOpenChange } = mount();
  expect(row.getAttribute("aria-haspopup")).toBe("menu");
  expect(row.getAttribute("aria-expanded")).toBe("false");
  expect(flyout()).toBeNull();

  fireEvent.mouseEnter(rowArea);
  expect(onOpenChange).toHaveBeenCalledTimes(1);
  expect(onOpenChange).toHaveBeenCalledWith(true);
  const list = await screen.findByRole("menu", { name: "Recent projects" });
  expect(row.getAttribute("aria-expanded")).toBe("true");
  // One item per project, in the given (most-recent-first) order, each
  // showing its name and path and carrying the path as its tooltip.
  const items = within(list).getAllByRole("menuitem") as HTMLButtonElement[];
  expect(items.map((item) => item.title)).toEqual([
    "C:\\a\\one.pcbre",
    "C:\\a\\two.pcbre",
  ]);
  expect(items[0].textContent).toContain("One");
  expect(items[0].textContent).toContain("C:\\a\\one.pcbre");
  expect(document.activeElement).toBe(elsewhere); // hover only shows
  elsewhere.remove();
});

it("closes shortly after the pointer leaves, and re-entering cancels the close", async () => {
  const { rowArea, flyout, onOpenChange } = mount();
  fireEvent.mouseEnter(rowArea);
  await screen.findByRole("menu", { name: "Recent projects" });

  fireEvent.mouseLeave(rowArea);
  await Promise.resolve();
  expect(flyout()).toBeTruthy(); // still open during the grace period
  expect(onOpenChange).not.toHaveBeenCalledWith(false);

  // The pointer comes back before the grace period ends: nothing closes.
  fireEvent.mouseEnter(rowArea);
  await new Promise((resolve) =>
    setTimeout(resolve, RECENT_CLOSE_DELAY_MS + 60),
  );
  expect(flyout()).toBeTruthy();

  // Leaving for good closes it once the grace period has passed.
  fireEvent.mouseLeave(rowArea);
  await waitFor(() => expect(flyout()).toBeNull());
  expect(onOpenChange).toHaveBeenLastCalledWith(false);
});

it("opens from a click, and clicking the row again never closes it", async () => {
  const { row, flyout, onOpenChange } = mount();
  fireEvent.click(row); // touch: no hover preceded the tap
  await screen.findByRole("menu", { name: "Recent projects" });
  fireEvent.click(row); // already open: a click must not toggle it closed
  await Promise.resolve();
  expect(flyout()).toBeTruthy();
  expect(onOpenChange).not.toHaveBeenCalledWith(false);
});

it("never opens while projects cannot be opened", async () => {
  const { row, rowArea, flyout, onOpenChange } = mount({ disabled: true });
  expect(row.disabled).toBe(true);
  fireEvent.mouseEnter(rowArea);
  fireEvent.keyDown(row, { key: "ArrowRight" });
  fireEvent.keyDown(row, { key: "Enter" });
  fireEvent.click(row);
  await Promise.resolve();
  expect(onOpenChange).not.toHaveBeenCalled();
  expect(flyout()).toBeNull();
});

it("ArrowRight, Enter and Space open the flyout and focus its first project", async () => {
  for (const key of ["ArrowRight", "Enter", " "]) {
    const view = mount();
    view.row.focus();
    fireEvent.keyDown(view.row, { key });
    const list = await view.findByRole("menu", { name: "Recent projects" });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(list).getAllByRole("menuitem")[0],
      ),
    );
    view.unmount();
  }
});

it("ArrowLeft and Escape close one level, return focus to the row and stop there", async () => {
  const { row, flyout, onOpenChange } = mount();
  const beyond = vi.fn(); // what a window-level Escape handler would see
  window.addEventListener("keydown", beyond);
  try {
    for (const key of ["ArrowLeft", "Escape"]) {
      row.focus();
      fireEvent.keyDown(row, { key: "ArrowRight" });
      const list = await screen.findByRole("menu", { name: "Recent projects" });
      const first = within(list).getAllByRole("menuitem")[0];
      await waitFor(() => expect(document.activeElement).toBe(first));
      beyond.mockClear(); // only the closing key is under test

      fireEvent.keyDown(first, { key });
      await waitFor(() => expect(flyout()).toBeNull());
      expect(document.activeElement).toBe(row);
      expect(onOpenChange).toHaveBeenLastCalledWith(false);
      expect(beyond).not.toHaveBeenCalled();
    }
  } finally {
    window.removeEventListener("keydown", beyond);
  }
});

it("re-entering by keyboard while the flyout is already open focuses its first project", async () => {
  const { row, rowArea, flyout } = mount();
  fireEvent.mouseEnter(rowArea); // opened by hover, focus untouched
  const list = await screen.findByRole("menu", { name: "Recent projects" });
  row.focus();
  fireEvent.keyDown(row, { key: "ArrowRight" });
  expect(flyout()).toBe(list); // the same flyout, not a rebuilt one
  await waitFor(() =>
    expect(document.activeElement).toBe(
      within(list).getAllByRole("menuitem")[0],
    ),
  );
});

it("returns focus to the row when the host closes the flyout under keyboard focus", async () => {
  const { row, flyout, setOpen } = mount();
  row.focus();
  fireEvent.keyDown(row, { key: "ArrowRight" });
  const list = await screen.findByRole("menu", { name: "Recent projects" });
  await waitFor(() =>
    expect(document.activeElement).toBe(
      within(list).getAllByRole("menuitem")[0],
    ),
  );
  setOpen(false); // e.g. the File menu closed
  await waitFor(() => expect(flyout()).toBeNull());
  expect(document.activeElement).toBe(row);
});

it("reports the picked project by path", async () => {
  const { rowArea, projects, onPick } = mount();
  fireEvent.mouseEnter(rowArea);
  await screen.findByRole("menu", { name: "Recent projects" });
  fireEvent.click(projects()[1]);
  expect(onPick).toHaveBeenCalledTimes(1);
  expect(onPick).toHaveBeenCalledWith("C:\\a\\two.pcbre");
});
