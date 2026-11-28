// Tab-row shortcuts help: the "?" button stays closed until hover or focus,
// the card lists the ACTIVE tab's shortcuts plus the global section, tabs
// without their own keys say so honestly, and leave/blur/Escape all dismiss.

import { it, expect } from "vitest";
import { cleanup, render, screen, fireEvent, within } from "@solidjs/testing-library";
import { ShortcutsHelp } from "./ShortcutsHelp";

function mount(activeTab: Parameters<typeof ShortcutsHelp>[0]["activeTab"]) {
  const result = render(() => <ShortcutsHelp activeTab={activeTab} />);
  return { ...result, wrapper: result.container.querySelector(".shortcuts-help")! };
}

const button = () => screen.getByRole("button", { name: "Keyboard shortcuts" });

it("renders the help button and keeps the card closed until hover", () => {
  mount("Board Mapping");
  expect(button()).toBeTruthy();
  expect(screen.queryByText("Board Mapping shortcuts")).toBeNull();
  // Closed button declares no live description target.
  expect(button().getAttribute("aria-describedby")).toBeNull();
});

it("hover shows the active tab's shortcuts and leaving hides the card", () => {
  const { wrapper } = mount("Board Mapping");
  fireEvent.mouseEnter(wrapper);
  expect(screen.getByText("Board Mapping shortcuts")).toBeTruthy();
  // Tool keys come from the placement toolbar inventory…
  expect(screen.getByText("Polygon")).toBeTruthy();
  expect(screen.getByText("P").closest("kbd")).toBeTruthy();
  // …and the global section is appended to every tab.
  expect(screen.getByText("All tabs")).toBeTruthy();
  expect(screen.getByText("Save project")).toBeTruthy();
  // Open card is the button's description target.
  expect(button().getAttribute("aria-describedby")).toBe("shortcuts-help-card");

  fireEvent.mouseLeave(wrapper);
  expect(screen.queryByText("Board Mapping shortcuts")).toBeNull();
  expect(button().getAttribute("aria-describedby")).toBeNull();
});

it("keyboard focus shows the card; Escape and blur dismiss it", () => {
  const { wrapper } = mount("Visual Editor");
  fireEvent.focus(button());
  expect(screen.getByText("Visual Editor shortcuts")).toBeTruthy();
  fireEvent.keyDown(button(), { key: "Escape" });
  expect(screen.queryByText("Visual Editor shortcuts")).toBeNull();

  fireEvent.focus(button());
  expect(screen.getByText("Visual Editor shortcuts")).toBeTruthy();
  fireEvent.blur(button());
  expect(screen.queryByText("Visual Editor shortcuts")).toBeNull();
  // Leaving via the mouse still works on a keyboard-opened card.
  fireEvent.mouseEnter(wrapper);
  fireEvent.mouseLeave(wrapper);
  expect(screen.queryByText("Visual Editor shortcuts")).toBeNull();
});

it("the Board Mapping card lists the four view orientation keys under View", () => {
  const { wrapper } = mount("Board Mapping");
  fireEvent.mouseEnter(wrapper);
  const view = screen.getByRole("group", { name: "Board Mapping keyboard shortcuts" });
  for (const [label, keys] of [
    ["Rotate view right", ["Shift", "R"]],
    ["Rotate view left", ["Shift", "L"]],
    ["Flip view horizontally", ["Shift", "H"]],
    ["Flip view vertically", ["Shift", "V"]],
  ] as const) {
    const row = within(view).getByText(label).closest(".shortcuts-row")!;
    expect(Array.from(row.querySelectorAll("kbd"), (chip) => chip.textContent)).toEqual(keys);
    expect(row.closest("section")!.querySelector("h3")!.textContent).toBe("View");
  }
  // The picture edits keep their own wording: a mirror changes the picture, a flip only the view.
  expect(within(view).queryByText("Mirror vertical")).toBeNull();
});

it("each tab gets its own shortcuts; empty tabs stay honest", () => {
  const schematic = mount("Schematic");
  fireEvent.mouseEnter(schematic.wrapper);
  expect(screen.getByText("Finish the active wire")).toBeTruthy();
  expect(screen.queryByText("Polygon")).toBeNull();
  cleanup();

  const bom = mount("BOM");
  fireEvent.mouseEnter(bom.wrapper);
  expect(screen.getByText("No shortcuts specific to this tab.")).toBeTruthy();
  expect(screen.getByText("BOM shortcuts")).toBeTruthy();
  expect(screen.getByText("Save project")).toBeTruthy();
});
