import { createSignal } from "solid-js";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { expect, it, vi } from "vitest";
import { QueueStatus } from "./QueueStatus";
import type { PlacementStore } from "../../placement/store";

function setup() {
  const [confirmation, setConfirmation] = createSignal({
    operation: { id: 1, pcbId: "pcb" },
    prompt: {
      title: "Join connected nets",
      description: "Authorize this substitution.",
      choices: [
        { id: "gnd", name: "GND" },
        { id: "net23", name: "NET23" },
      ],
    },
  });
  const answer = vi.fn(),
    cancel = vi.fn();
  const store = {
    doc: () => ({ visualEditor: { pcbs: [{ id: "pcb", name: "Board" }] } }),
    electrical: {
      confirmation,
      answer,
      cancel,
      failure: () => "",
      waiting: () => false,
      queue: () => [{ id: 1 }],
      retry: vi.fn(),
      cancelWait: vi.fn(),
    },
  } as unknown as PlacementStore;
  render(() => <QueueStatus store={store} />);
  return { answer, cancel, setConfirmation };
}

it("offers both merge directions with the requested destination first", () => {
  const { answer } = setup();
  expect(screen.queryByRole("combobox")).toBeNull();
  const directions = screen
    .getAllByRole("button")
    .filter((button) => button.classList.contains("ve-join-net-btn"));
  expect(directions[0].textContent).toContain("NET23 → GND");
  expect(directions[1].textContent).toContain("GND → NET23");
  fireEvent.click(directions[1]);
  expect(answer).toHaveBeenCalledWith({ choice: "net23", name: "" });
});

it("merges using a custom name and resets it for the next substitution", () => {
  const { answer, setConfirmation } = setup();
  const input = screen.getByRole("textbox", {
    name: "New net name (optional)",
  });
  expect((screen.getByRole("button", { name: "GND & NET23 → Custom" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.input(input, { target: { value: "POWER" } });
  fireEvent.click(screen.getByRole("button", { name: "GND & NET23 → POWER" }));
  expect(answer).toHaveBeenCalledWith({ choice: "gnd", name: "POWER" });
  setConfirmation((value) => ({
    ...value,
    operation: { ...value.operation, id: 2 },
  }));
  expect((input as HTMLInputElement).value).toBe("");
});

it("cancels the pending assignment on Escape", () => {
  const { cancel } = setup();
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(cancel).toHaveBeenCalledWith(1);
});
