import { expect, it, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@solidjs/testing-library";
import { createPlacementStore } from "../placement/store";
import { VisualSettingsModal } from "./VisualSettingsModal";
import type { ProjectDoc } from "../placement/projectDoc";

it("reviews independent layer conflicts separately and commits them in one undo step", async () => {
  const pcb = {
    id: "p",
    name: "PCB",
    layers: ["front", "back"],
    images: [],
    nets: ["a", "b", "c", "d"].map((id) => ({
      id,
      name: id.toUpperCase(),
      color: "#ffffff",
    })),
    traces: ["a", "b", "c", "d"].map((netId, i) => ({
      id: netId,
      netId,
      width: 1,
      layerId: i % 2 ? "back" : "front",
      points: [
        { x: Math.floor(i / 2) * 100, y: 0 },
        { x: Math.floor(i / 2) * 100 + 10, y: 0 },
      ],
    })),
  };
  const doc: ProjectDoc = {
    schemaVersion: 1,
    name: "Test",
    createdAt: "t",
    updatedAt: "t",
    types: [],
    boards: [],
    components: [],
    assets: {},
    visualEditor: { activePcbId: "p", pcbs: [pcb] },
  };
  const store = createPlacementStore({
    openProject: async () => ({ doc, assets: {}, path: "test.pcbrew" }),
  });
  store.configureAutosave({ enabled: false });
  await store.openProject("test.pcbrew");
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  try {
    render(() => (
      <VisualSettingsModal
        store={store}
        onClose={() => {}}
        restoreFocusTo={null}
      />
    ));
    const before = store.doc();
    fireEvent.change(screen.getByLabelText("Copper layers"), {
      target: { value: "1" },
    });
    fireEvent.click(screen.getByText("Apply layer reassignment"));
    const choices = screen.getAllByRole("combobox", {
      name: /Surviving net for connection group/,
    }) as HTMLSelectElement[];
    expect(choices).toHaveLength(2);
    for (const choice of choices)
      fireEvent.change(choice, { target: { value: choice.options[1].value } });
    expect(store.doc()).toBe(before);
    fireEvent.click(screen.getByText("Apply layer reassignment"));
    const after = store.visual.activePcb()!;
    expect(after.layers).toEqual(["front"]);
    expect(after.nets).toHaveLength(2);
    const nets = after.traces!.map((t) => t.netId);
    expect(nets[0]).toBe(nets[1]);
    expect(nets[2]).toBe(nets[3]);
    expect(nets[0]).not.toBe(nets[2]);
    store.undo();
    expect(store.doc()).toBe(before);
  } finally {
    confirm.mockRestore();
    cleanup();
    store.dispose();
  }
});
