import { expect, it, vi } from "vitest";
import { render, screen, fireEvent, within } from "@solidjs/testing-library";
import { NetSelector } from "./NetSelector";
it("bounds the initial dropdown and searches or selects across every net", () => {
  const nets = Array.from({ length: 140 }, (_, i) => ({
      id: `n${i}`,
      name: `BUS${i}`,
      color: "#aaaaaa",
    })),
    change = vi.fn();
  render(() => (
    <NetSelector nets={() => nets} value={() => ""} onChange={change} />
  ));
  const input = screen.getByRole("combobox");
  fireEvent.focus(input);
  const list = screen.getByRole("listbox");
  expect(within(list).getAllByRole("button")).toHaveLength(52);
  fireEvent.click(within(list).getByRole("button", { name: /Show more nets/ }));
  expect(within(list).getAllByRole("button")).toHaveLength(102);
  fireEvent.input(input, { target: { value: "BUS139" } });
  expect(within(list).getAllByRole("button")).toHaveLength(2);
  fireEvent.click(within(list).getByRole("button", { name: "BUS139" }));
  expect(change).toHaveBeenLastCalledWith("n139");
  fireEvent.input(input, { target: { value: "BUS138" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(change).toHaveBeenLastCalledWith("n138");
  fireEvent.focus(input);
  expect(
    within(screen.getByRole("listbox")).getAllByRole("button"),
  ).toHaveLength(52);
  fireEvent.keyDown(input, { key: "Escape" });
  expect(screen.queryByRole("listbox")).toBeNull();
});
it("keeps keyboard focus inside the net picker while browsing and closes when focus leaves", () => {
  vi.useFakeTimers();
  try {
    const nets = Array.from({ length: 60 }, (_, i) => ({
      id: `n${i}`,
      name: `BUS${i}`,
      color: "#aaaaaa",
    }));
    render(() => (
      <>
        <NetSelector nets={() => nets} value={() => ""} onChange={() => {}} />
        <button>Outside</button>
      </>
    ));
    const input = screen.getByRole("combobox");
    input.focus();
    const more = screen.getByRole("button", { name: /Show more nets/ });
    more.focus();
    vi.advanceTimersByTime(200);
    expect(screen.getByRole("listbox")).toBeTruthy();
    fireEvent.click(more);
    expect(document.activeElement).toBe(input);
    screen.getByRole("button", { name: "Outside" }).focus();
    vi.advanceTimersByTime(200);
    expect(screen.queryByRole("listbox")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});
