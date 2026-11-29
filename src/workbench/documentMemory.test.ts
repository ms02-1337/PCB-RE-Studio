import { expect, it } from "vitest";
import { cloneDocument, shareDocument, retainedBytes } from "./documentMemory";
import { projectSnapshot } from "../bridge/projectSnapshot";
import { fixtureComponent } from "./electrical/testFixtures";
import type { ProjectDoc } from "./placement/projectDoc";
import { createPlacementStore } from "./placement/store";

it("keeps definitions shared, owns editable coordinates, and reuses untouched branches", () => {
  const c = fixtureComponent();
  const before = { components: [c], images: [{ x: 1 }], points: [{ x: 2 }] };
  const draft = cloneDocument(before);
  expect(draft.components[0].definition).toBe(c.definition);
  draft.points[0].x = 4;
  expect(before.points[0].x).toBe(2);
  const next = shareDocument(before, draft);
  expect(next.images).toBe(before.images);
  expect(next.components).toBe(before.components);
  expect(next.points).not.toBe(before.points);
  expect(
    shareDocument({ value: 1 }, { value: 1, optional: undefined }),
  ).toEqual({ value: 1 });
  expect(shareDocument([], [undefined])).toHaveLength(1);
});

it("counts shared payload once and sends each definition once per native save", () => {
  const c = fixtureComponent();
  c.definition.footprint.raw = "x".repeat(32768);
  const components = Array.from({ length: 1000 }, (_, i) => ({
    ...c,
    id: `${i}`,
    reference: `R${i}`,
  }));
  const doc = {
    schemaVersion: 1,
    name: "Memory",
    boards: [],
    components: [],
    assets: {},
    types: [],
    createdAt: "t",
    updatedAt: "t",
    visualEditor: {
      activePcbId: "p",
      pcbs: [
        { id: "p", name: "PCB", layers: ["front"], images: [], components },
      ],
    },
  } satisfies ProjectDoc;
  const json = JSON.stringify(projectSnapshot(doc));
  expect(json.match(/"raw":"x{32768}"/g)).toHaveLength(1);
  expect(json.length).toBeLessThan(JSON.stringify(doc).length / 20);
  expect(retainedBytes([doc, cloneDocument(doc)])).toBeLessThan(
    4 * 1024 * 1024,
  );
  expect(doc.visualEditor.pcbs[0].components[0].definition).toBe(c.definition);
});

it("a no-op edit preserves the current document and its nested object identities", async () => {
  const doc: ProjectDoc = {
    schemaVersion: 1,
    name: "No-op",
    createdAt: "t",
    updatedAt: "t",
    types: [],
    boards: [],
    components: [],
    assets: {},
  };
  const store = createPlacementStore({
    openProject: async () => ({ doc, assets: {}, path: "test.pcbrew" }),
  });
  store.configureAutosave({ enabled: false });
  await store.openProject("test.pcbrew");
  try {
    const before = store.doc()!,
      editor = before.visualEditor;
    store.visual.calibratePcb(0);
    expect(store.doc()).toBe(before);
    expect(before.visualEditor).toBe(editor);
    expect(store.canUndo()).toBe(false);
  } finally {
    store.dispose();
  }
});
