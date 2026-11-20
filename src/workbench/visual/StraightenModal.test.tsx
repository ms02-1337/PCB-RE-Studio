import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import userEvent from "@testing-library/user-event";
import { createSignal, Show } from "solid-js";
import { StraightenModal } from "./StraightenModal";

// JSDOM omits CSS.escape, used by userEvent's native-radio arrow handling.
// This fixture uses the identifier-only radio name "straighten-axis".
beforeEach(() => vi.stubGlobal("CSS", { escape: (value: string) => value }));
afterEach(() => { document.querySelector("#rotate-invoker")?.remove(); vi.unstubAllGlobals(); });
function fixture() {
  const invoker = document.createElement("button"); invoker.id = "rotate-invoker"; document.body.append(invoker); invoker.focus();
  const confirm = vi.fn(), cancel = vi.fn();
  const [open, setOpen] = createSignal(true);
  render(() => <Show when={open()}><StraightenModal choice={{ imageName: "Cropped front", horizontal: -17.123456, vertical: 72.876544, axis: "horizontal" }}
    restoreFocusTo={invoker} onConfirm={axis => { confirm(axis); setOpen(false); }} onCancel={() => { cancel(); setOpen(false); }} /></Show>);
  return { invoker, confirm, cancel };
}
it("supports radio keyboard selection, contained Tab focus and Enter confirmation", async () => {
  const user = userEvent.setup(), f = fixture();
  expect(document.activeElement).toBe(screen.getByRole("radio", { name: "Horizontal" }));
  await user.keyboard("{ArrowDown}");
  expect((screen.getByRole("radio", { name: "Vertical" }) as HTMLInputElement).checked).toBe(true);
  expect(screen.getByText("Rotation correction: 72.8765°.")).toBeTruthy();
  await user.tab(); expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" }));
  await user.tab(); expect(document.activeElement).toBe(screen.getByRole("button", { name: "Apply rotation" }));
  await user.tab(); expect(document.activeElement).toBe(screen.getByRole("radio", { name: "Vertical" }));
  await user.tab({ shift: true }); expect(document.activeElement).toBe(screen.getByRole("button", { name: "Apply rotation" }));
  await user.keyboard("{Enter}");
  expect(f.confirm).toHaveBeenCalledExactlyOnceWith("vertical"); expect(f.cancel).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull(); expect(document.activeElement).toBe(f.invoker);
});
it.each(["Escape", "backdrop", "Cancel"])("dismisses through %s without applying and restores focus", mode => {
  const f = fixture(), dialog = screen.getByRole("dialog");
  if (mode === "Escape") fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  else if (mode === "backdrop") fireEvent.click(dialog.parentElement!);
  else fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(f.cancel).toHaveBeenCalledOnce(); expect(f.confirm).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull(); expect(document.activeElement).toBe(f.invoker);
});
