// Confirmation modal: the safe choice holds focus, Tab stays inside, Escape
// and the backdrop decline, only the danger button accepts, and dismissal
// returns focus to the invoking control while it still exists.

import { it, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@solidjs/testing-library";
import { ConfirmDialog } from "./ConfirmDialog";

const MESSAGE =
  "Permanently delete C:\\p\\x.pcbre from disk? This cannot be undone.";

function mount() {
  const onAnswer = vi.fn();
  const view = render(() => (
    <ConfirmDialog
      title="Delete project?"
      message={MESSAGE}
      confirmLabel="Delete"
      onAnswer={onAnswer}
    />
  ));
  const dialog = screen.getByRole("dialog", { name: "Delete project?" });
  return {
    ...view,
    onAnswer,
    dialog,
    cancel: within(dialog).getByRole("button", { name: "Cancel" }),
    confirm: within(dialog).getByRole("button", { name: "Delete" }),
  };
}

it("presents the question as a modal dialog with the safe choice focused", () => {
  const { dialog, cancel, confirm } = mount();
  expect(dialog.getAttribute("aria-modal")).toBe("true");
  expect(dialog.textContent).toContain(MESSAGE);
  expect(dialog.textContent).toContain("Delete project?");
  expect(confirm.className).toContain("confirm-danger");
  expect(cancel.className).not.toContain("confirm-danger");
  expect(document.activeElement).toBe(cancel); // Enter dismisses, never deletes
});

it("accepts only from the confirming button", () => {
  const { onAnswer, confirm } = mount();
  fireEvent.click(confirm);
  expect(onAnswer).toHaveBeenCalledTimes(1);
  expect(onAnswer).toHaveBeenCalledWith(true);
});

it("declines from Cancel", () => {
  const { onAnswer, cancel } = mount();
  fireEvent.click(cancel);
  expect(onAnswer).toHaveBeenCalledTimes(1);
  expect(onAnswer).toHaveBeenCalledWith(false);
});

it("declines from Escape without letting the key reach window handlers", () => {
  const { onAnswer, cancel } = mount();
  const beyond = vi.fn();
  window.addEventListener("keydown", beyond);
  try {
    fireEvent.keyDown(cancel, { key: "Escape" });
    expect(onAnswer).toHaveBeenCalledWith(false);
    expect(beyond).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener("keydown", beyond);
  }
});

it("declines from a backdrop click but ignores clicks inside the dialog", () => {
  const { onAnswer, dialog } = mount();
  fireEvent.click(dialog.querySelector(".dialog-content")!);
  expect(onAnswer).not.toHaveBeenCalled();
  fireEvent.click(dialog.parentElement!); // the overlay itself
  expect(onAnswer).toHaveBeenCalledTimes(1);
  expect(onAnswer).toHaveBeenCalledWith(false);
});

it("wraps Tab at both ends so focus never leaves the dialog", () => {
  const { cancel, confirm } = mount();
  // Forward Tab past the last control returns to the first.
  confirm.focus();
  fireEvent.keyDown(confirm, { key: "Tab" });
  expect(document.activeElement).toBe(cancel);
  // Backward Tab from the first control returns to the last.
  fireEvent.keyDown(cancel, { key: "Tab", shiftKey: true });
  expect(document.activeElement).toBe(confirm);
});

it("returns focus to the invoking control on dismissal", () => {
  const invoker = document.createElement("button");
  document.body.appendChild(invoker);
  invoker.focus();
  const view = mount();
  expect(document.activeElement).not.toBe(invoker);
  view.unmount(); // the host removes the dialog once the answer is delivered
  expect(document.activeElement).toBe(invoker);
  invoker.remove();
});

it("tolerates an invoking control that disappeared with the action", () => {
  const invoker = document.createElement("button");
  document.body.appendChild(invoker);
  invoker.focus();
  const view = mount();
  invoker.remove(); // an accepted delete removes its own Delete… button
  expect(() => view.unmount()).not.toThrow();
});
