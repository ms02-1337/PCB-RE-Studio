// Action glyphs are chosen by name, first matching rule wins. These pin the
// view-orientation set (Board Mapping) and the neighbouring names it must
// not steal a glyph from.

import { it, expect } from "vitest";
import { render } from "@solidjs/testing-library";
import { ActionIcon } from "./ActionIcon";

/** First path of the glyph for `name` (the fallback box for unknown names). */
function firstPath(name: string): string | null {
  const { container } = render(() => <ActionIcon name={name} />);
  return container.querySelector("path")!.getAttribute("d");
}

it("gives each view orientation command its own glyph", () => {
  // Circular arrows whose heads point the way the view turns.
  expect(firstPath("Rotate view left")).toMatch(/^M\.8 3\.3v5h5/);
  expect(firstPath("Rotate view right")).toMatch(/^M19\.2 3\.3v5h-5/);
  // The view flips reuse the picture mirrors' triangle pairs, by axis.
  expect(firstPath("Flip view horizontally")).toBe(firstPath("Mirror horizontal"));
  expect(firstPath("Flip view vertically")).toBe(firstPath("Mirror vertical"));
  // Reset and the submenu parent have glyphs of their own, not the generic box.
  const generic = firstPath("Something else");
  expect(firstPath("Reset view orientation")).not.toBe(generic);
  expect(firstPath("View orientation")).not.toBe(generic);
});

it("leaves neighbouring names on the glyphs they had", () => {
  // The Visual Editor's board-side flip is not one of the view flips.
  expect(firstPath("Flip board view")).not.toBe(firstPath("Flip view horizontally"));
  // The plain rotate commands share the arrows by direction.
  expect(firstPath("Rotate CCW")).toBe(firstPath("Rotate view left"));
  expect(firstPath("Rotate CW")).toBe(firstPath("Rotate view right"));
});
