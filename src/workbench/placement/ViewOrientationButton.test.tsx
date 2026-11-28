// The header's View button (Board Mapping): the entry point of the
// view-orientation menu, which it opens under itself and toggles
// (docs/decisions/0016-board-mapping-view-orientation.md).

import { it, expect, vi } from "vitest";
import { render, screen, fireEvent, within, createEvent } from "@solidjs/testing-library";
import type { ProjectDoc } from "./projectDoc";
import { SEED_TYPES } from "./projectDoc";
import { createPlacementStore, type PlacementStore } from "./store";
import { ViewOrientationButton } from "./ViewOrientationButton";
import { UPRIGHT } from "./viewOrientation";

/** A project with one 640×480 picture on its mapping tab. */
async function storeWithBoard(): Promise<PlacementStore> {
  const doc: ProjectDoc = {
    schemaVersion: 1,
    name: "Fixtures",
    createdAt: "2026-11-15T00:00:00Z",
    updatedAt: "2026-11-15T00:00:00Z",
    types: SEED_TYPES.map((type) => ({ ...type })),
    boards: [{ id: "b1", name: "Front", assetHash: "a".repeat(64), width: 640, height: 480 }],
    components: [],
    assets: {},
    activeBoardId: "b1",
  };
  const store = createPlacementStore({
    openProject: vi.fn(async () => ({ doc, assets: {}, path: "C:\\p.pcbre" })),
    save: vi.fn(async () => ({ path: "C:\\p.pcbre", bytes: 1, blobCount: 0, savedAt: "2026-11-15T10:00:00Z" })),
    saveAs: vi.fn(),
    newProject: vi.fn(),
    close: vi.fn(async () => null),
  });
  await store.openProject("C:\\p.pcbre");
  return store;
}

const ORIENTATION_ITEMS = [
  ["Rotate view right", "Shift+R"],
  ["Rotate view left", "Shift+L"],
  ["Flip view horizontally", "Shift+H"],
  ["Flip view vertically", "Shift+V"],
] as const;

/** The 640×480 picture fills an 800×600 viewport at 100%: the whole scene
 * is on screen, so turning it re-fits (zooming out), as the turning rule says. */
async function mount() {
  const store = await storeWithBoard();
  store.setViewport({ width: 800, height: 600 });
  render(() => <ViewOrientationButton store={store} />);
  const view = () => screen.getByRole("button", { name: "View orientation" }) as HTMLButtonElement;
  const menu = () => screen.getByRole("menu", { name: "View orientation" });
  const item = (label: string) =>
    within(menu()).getByRole("menuitem", { name: new RegExp(`^${label}`) }) as HTMLButtonElement;
  return { store, view, menu, item };
}

it("View button shows an icon, the word View and a caret; its tooltip states how the view sits", async () => {
  const { view } = await mount();
  // The word is the whole visible label; the caret only points at the menu.
  expect(view().textContent).toBe("View▾");
  // One glyph: the frame with turning arrows, not the eye of the component
  // visibility toggle that sits beside it in the header (and not the generic
  // box either) - both are a single path without a frame.
  const icons = view().querySelectorAll("svg");
  expect(icons).toHaveLength(1);
  expect(icons[0].querySelector("rect")).not.toBeNull();
  // The button shows no angle, so the tooltip does.
  expect(view().title).toBe("Turn or flip the whole view");
  expect(view().getAttribute("aria-haspopup")).toBe("menu");
  expect(view().getAttribute("aria-expanded")).toBe("false");
});

it("opens its menu under the button and turns or flips the view from it", async () => {
  const { store, view, menu, item } = await mount();
  view().getBoundingClientRect = () =>
    ({ left: 300, top: 8, right: 372, bottom: 30, width: 72, height: 22, x: 300, y: 8, toJSON: () => ({}) }) as DOMRect;
  fireEvent.click(view());
  expect(view().getAttribute("aria-expanded")).toBe("true");
  // Under the button, flush with its left edge.
  expect(menu().style.left).toBe("300px");
  expect(menu().style.top).toBe("32px");
  // Every operation shows its shortcut; Reset has none and waits until the view is turned.
  for (const [label, keys] of ORIENTATION_ITEMS) expect(item(label).querySelector(".ctx-shortcut")!.textContent).toBe(keys);
  expect(item("Reset view orientation").disabled).toBe(true);
  expect(item("Reset view orientation").title).toBe("The view is already upright");
  fireEvent.click(item("Rotate view right"));
  expect(store.view().orientation).toEqual({ turns: 1, mirrored: false });
  // Turned, the scene is 480 wide and 640 tall on screen: re-fitted to 600/640.
  expect(store.view().scale).toBeCloseTo(0.9375);
  // The leaf action closed the menu and gave focus back to the button.
  expect(screen.queryByRole("menu")).toBeNull();
  expect(view().getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(view());
  // The label stays "View"; the tooltip reports the turn.
  expect(view().textContent).toBe("View▾");
  expect(view().title).toBe("Turn or flip the whole view — now 90°");

  fireEvent.click(view());
  expect(item("Reset view orientation").disabled).toBe(false);
  fireEvent.click(item("Flip view horizontally"));
  expect(store.view().orientation).toEqual({ turns: 1, mirrored: true });
  // Nothing was cut off by the mirror, so the zoom is kept.
  expect(store.view().scale).toBeCloseTo(0.9375);
  // A mirrored view looks like a plain one on the canvas: the tooltip tells them apart.
  expect(view().title).toBe("Turn or flip the whole view — now 90°, mirrored");

  fireEvent.click(view());
  fireEvent.click(item("Reset view orientation"));
  expect(store.view().orientation).toEqual(UPRIGHT);
  expect(view().title).toBe("Turn or flip the whole view");
  expect(screen.queryByRole("menu")).toBeNull();
});

it("toggles its menu on a second click and keeps focus inside it while open", async () => {
  const { view, menu } = await mount();
  fireEvent.click(view());
  // The dropdown is not modal: its backdrop lets presses through, so this
  // button itself receives the press (and the click) while the menu is open.
  expect(menu().parentElement!.classList.contains("ctx-backdrop-passive")).toBe(true);
  const firstItem = within(menu()).getAllByRole("menuitem")[0];
  // The menu took focus (its first item)…
  expect(document.activeElement).toBe(firstItem);
  // …and a press on the button while open neither closes the menu (the
  // trigger is left to the button) nor hands focus back to the button, where
  // Escape would no longer reach the menu.
  const press = createEvent.pointerDown(view());
  fireEvent(view(), press);
  expect(press.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(firstItem);
  expect(menu()).toBeDefined();
  // A press anywhere else closes the menu.
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole("menu")).toBeNull();
  expect(view().getAttribute("aria-expanded")).toBe("false");
  // The button opens the menu again… and a second click closes it.
  fireEvent.click(view());
  expect(menu()).toBeDefined();
  fireEvent.click(view());
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(view());
  // Closed, a press on the button is an ordinary press.
  const plain = createEvent.pointerDown(view());
  fireEvent(view(), plain);
  expect(plain.defaultPrevented).toBe(false);
  // Escape from inside the menu closes it and returns focus to the button.
  fireEvent.click(view());
  fireEvent.keyDown(menu(), { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(view().getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(view());
});

it("keeps the open menu, and the focus in it, through a zoom of the canvas under it", async () => {
  const { store, view, item } = await mount();
  fireEvent.click(view());
  const first = within(screen.getByRole("menu", { name: "View orientation" })).getAllByRole("menuitem")[0];
  expect(document.activeElement).toBe(first);
  // The menu is not modal, so the wheel still reaches the canvas under it.
  // The list was fixed when the menu opened: the view changing must not
  // rebuild it and drop the focused item.
  store.setView({ ...store.view(), scale: store.view().scale / 2 });
  expect(item("Rotate view right")).toBe(first);
  expect(document.activeElement).toBe(first);
  expect(view().getAttribute("aria-expanded")).toBe("true");
  // So the keyboard still belongs to the menu.
  fireEvent.keyDown(first, { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(view());
});

it("needs only a document, like its header neighbours", async () => {
  const withoutProject = createPlacementStore();
  const closed = render(() => <ViewOrientationButton store={withoutProject} />);
  expect((screen.getByRole("button", { name: "View orientation" }) as HTMLButtonElement).disabled).toBe(true);
  closed.unmount();
  // A document, before the canvas has reported its size: the button already works.
  const store = await storeWithBoard();
  render(() => <ViewOrientationButton store={store} />);
  const view = screen.getByRole("button", { name: "View orientation" }) as HTMLButtonElement;
  expect(view.disabled).toBe(false);
  const before = store.view();
  fireEvent.click(view);
  fireEvent.click(screen.getByRole("menuitem", { name: /^Rotate view right/ }));
  expect(store.view().orientation).toEqual({ turns: 1, mirrored: false });
  // With no viewport to turn about, the zoom is kept and the view stays
  // finite; Fit (0) frames the scene once the canvas has its size.
  expect(store.view().scale).toBe(before.scale);
  expect(Number.isFinite(store.view().offsetX) && Number.isFinite(store.view().offsetY)).toBe(true);
});

it("closes its menu with the project", async () => {
  const { store, view } = await mount();
  fireEvent.click(view());
  expect(screen.getByRole("menu", { name: "View orientation" })).toBeTruthy();
  await store.closeProject();
  expect(screen.queryByRole("menu")).toBeNull();
  expect(view().getAttribute("aria-expanded")).toBe("false");
  expect(view().disabled).toBe(true);
});
