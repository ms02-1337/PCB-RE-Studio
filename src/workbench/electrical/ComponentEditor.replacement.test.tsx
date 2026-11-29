import { expect, it, vi } from "vitest";
import { render, fireEvent, screen, cleanup } from "@solidjs/testing-library";
import { createPlacementStore } from "../placement/store";
import { createComponentEditor } from "./ComponentEditor";
import { fixtureComponent } from "./testFixtures";
import type { ComponentDefinition } from "../../bridge/kicad";
vi.mock("./ComponentManager", () => ({
  ComponentManager: (props: {
    initial: ComponentDefinition;
    onApply: (d: ComponentDefinition) => void;
  }) => (
    <button onClick={() => props.onApply(props.initial)}>
      Apply test replacement
    </button>
  ),
}));

it("routes manager replacements through one validated batch without committing a draft", async () => {
  const doc = {
    schemaVersion: 1 as const,
    name: "Test",
    types: [],
    boards: [],
    components: [],
    assets: {},
    createdAt: "t",
    updatedAt: "t",
    visualEditor: {
      activePcbId: "p",
      pcbs: [
        {
          id: "p",
          name: "PCB",
          layers: ["front", "back"],
          images: [],
          pxPerMm: 1,
          components: [fixtureComponent()],
        },
      ],
    },
  };
  const store = createPlacementStore({
    openProject: async () => ({ doc, assets: {}, path: "test.pcbrew" }),
  });
  store.configureAutosave({ enabled: false });
  await store.openProject("test.pcbrew");
  Object.defineProperty(store.electrical, "enabled", { value: true });
  const enqueue = vi.spyOn(store.electrical, "enqueue").mockReturnValue(true);
  try {
    let editor!: ReturnType<typeof createComponentEditor>;
    render(() => {
      editor = createComponentEditor(
        store,
        () => "front",
        () => true,
        () => {},
      );
      return <editor.Manager />;
    });
    const previous = store.doc();
    editor.open(["r1"]);
    fireEvent.click(screen.getByText("Apply test replacement"));
    expect(enqueue).toHaveBeenCalledWith(
      "p",
      {
        kind: "batch",
        edits: [
          {
            pcbId: "p",
            edit: {
              kind: "replace",
              componentId: "r1",
              definition: expect.anything(),
            },
          },
        ],
      },
      "Replace component definitions",
    );
    expect(store.doc()).toBe(previous);
  } finally {
    cleanup();
    store.dispose();
  }
});
