import { render, screen, fireEvent, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { IssuesBrowser } from "./IssuesBrowser";
import type { PlacementStore } from "./placement/store";
import type { VisualPcb } from "./visual/model";

function setup(docComponents: Record<string, unknown>[] = [], probeAssets?: () => Promise<unknown[]>) {
  const [pcbs, setPcbs] = createSignal<VisualPcb[]>([
    {
      id: "p",
      name: "Main PCB",
      layers: ["front"],
      images: [],
      traces: [
        {
          id: "trace",
          layerId: "front",
          width: 1,
          points: [
            { x: 0, y: 0 },
            { x: 100, y: 0 },
          ],
        },
      ],
    },
  ]);
  const [session, setSession] = createSignal(1);
  const store = {
    doc: () => ({
      name: "Project",
      types: [],
      mappingTabs: [{ id: "tab", name: "Board 1", boardIds: [] }],
      components: docComponents,
    }),
    projectSession: session,
    visual: { editor: () => ({ pcbs: pcbs() }) },
    ...(probeAssets ? { probeAssets } : {}),
  } as unknown as PlacementStore;
  const reveal = vi.fn();
  render(() => <IssuesBrowser store={store} onReveal={reveal} />);
  return { setPcbs, setSession, reveal };
}
describe("Issues browser", () => {
  it("expands categories, filters severities, and restores focus after dismissal", () => {
    setup();
    const button = screen.getByRole("button", { name: "Issues (2)" });
    fireEvent.click(button);
    const dialog = screen.getByRole("dialog", { name: "Project issues" });
    const category = within(dialog).getByRole("button", {
      name: /Trace issues/,
    });
    expect(category.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(category);
    expect(
      within(dialog).getAllByRole("button", { name: /Show on canvas/ }),
    ).toHaveLength(2);
    fireEvent.change(within(dialog).getByLabelText("Severity"), {
      target: { value: "Error" },
    });
    expect(
      within(dialog).getByText("No issues match these filters."),
    ).toBeTruthy();
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(button);
  });
  it("reveals the exact endpoint with PCB/session identity and closes the modal", () => {
    const { reveal } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Issues (2)" }));
    fireEvent.click(screen.getByRole("button", { name: /Trace issues/ }));
    fireEvent.click(
      screen.getByRole("button", {
        name: "Show on canvas: Trace trace: start is not connected",
      }),
    );
    expect(reveal.mock.calls[0][0]).toMatchObject({
      session: 1,
      issue: {
        pcbId: "p",
        target: { traceId: "trace", point: { x: 0, y: 0 } },
      },
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("updates live and dismisses on project replacement", () => {
    const { setPcbs, setSession } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Issues (2)" }));
    setPcbs([]);
    expect(
      screen.getByText("No detected issues or unfinished work."),
    ).toBeTruthy();
    setSession(2);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Issues (0)" })).toBeTruthy();
  });
  it("counts board-mapping duplicate refdes and reveals it on the mapping tab", () => {
    const { reveal } = setup([
      { id: "c1", refdes: "U1", mappingTabId: "tab" },
      { id: "c2", refdes: "U1", mappingTabId: "tab" },
    ]);
    // Two open trace ends from the seeded PCB plus one duplicate-refdes error.
    fireEvent.click(screen.getByRole("button", { name: "Issues (3)" }));
    const dialog = screen.getByRole("dialog", { name: "Project issues" });
    fireEvent.click(within(dialog).getByRole("button", { name: /Component issues/ }));
    const row = within(dialog).getByText(
      "Refdes U1 is used by 2 markings on Board 1 - saving is blocked",
    );
    expect(row).toBeTruthy();
    fireEvent.click(
      within(dialog).getByRole("button", {
        name: "Show on canvas: Refdes U1 is used by 2 markings on Board 1 - saving is blocked",
      }),
    );
    expect(reveal.mock.calls[0][0]).toMatchObject({
      session: 1,
      issue: {
        pcbId: "board-mapping",
        mapping: { tabId: "tab", componentIds: ["c1", "c2"] },
      },
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("probes dangling assets on open and reveals them on the mapping tab", async () => {    const probeAssets = vi.fn().mockResolvedValue([
      { hash: "danglinghash", components: [{ id: "c1", refdes: "U1" }], boards: [], pcbs: [] },
    ]);
    const { reveal } = setup(
      [{ id: "c1", refdes: "U1", mappingTabId: "tab", imageHash: "danglinghash" }],
      probeAssets,
    );
    // Until the dialog opens, only the two visual trace issues are counted.
    expect(screen.getByRole("button", { name: "Issues (2)" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Issues (2)" }));
    const row = await screen.findByText(/Missing asset danglinghash/);
    expect(row).toBeTruthy();
    expect(screen.getByRole("button", { name: "Issues (3)" })).toBeTruthy();
    const dialog = screen.getByRole("dialog", { name: "Project issues" });
    fireEvent.click(within(dialog).getByRole("button", { name: /Data issues/ }));
    fireEvent.click(
      within(dialog).getByRole("button", {
        name: /Show on canvas: Missing asset danglinghash/,
      }),
    );
    expect(reveal.mock.calls[0][0]).toMatchObject({
      session: 1,
      issue: {
        pcbId: "board-mapping",
        category: "Data issues",
        mapping: { tabId: "tab", componentIds: ["c1"] },
      },
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("counts a blank component ID as a blocking issue and reveals its marking", () => {
    const { reveal } = setup([{ id: "c1", refdes: "   ", mappingTabId: "tab" }]);
    fireEvent.click(screen.getByRole("button", { name: "Issues (3)" }));
    const dialog = screen.getByRole("dialog", { name: "Project issues" });
    fireEvent.click(within(dialog).getByRole("button", { name: /Component issues/ }));
    expect(
      within(dialog).getByText("A marking on Board 1 has no component ID - saving is blocked"),
    ).toBeTruthy();
    fireEvent.click(
      within(dialog).getByRole("button", {
        name: "Show on canvas: A marking on Board 1 has no component ID - saving is blocked",
      }),
    );
    expect(reveal.mock.calls[0][0]).toMatchObject({
      session: 1,
      issue: { pcbId: "board-mapping", mapping: { tabId: "tab", componentIds: ["c1"] } },
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
