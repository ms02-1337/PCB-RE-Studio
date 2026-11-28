// Diagnostic reproductions: assertions capture current failures, not desired behavior.
import { expect, it, vi } from "vitest";
import { createPlacementStore } from "./store";
import { SEED_TYPES, type ProjectDoc } from "./projectDoc";
import type { SaveResult } from "../../bridge/project";

const hash = "a".repeat(64);
const photo = "b".repeat(64);
const fixture = (): ProjectDoc => ({
  schemaVersion: 1, name: "Audit", createdAt: "2026-11-15T00:00:00Z", updatedAt: "2026-11-15T00:00:00Z",
  types: SEED_TYPES.map(t => ({ ...t })),
  boards: [{ id: "b", name: "Board", assetHash: hash, width: 100, height: 100 }],
  components: [{ id: "c", boardId: "b", typeId: "ic", refdes: "U1", status: "identified", locked: false, shape: { rect: { x: 1, y: 1, w: 10, h: 10 } }, imageHashes: [photo] }],
  assets: { [hash]: { hash, size: 1, name: "board.png" }, [photo]: { hash: photo, size: 1, name: "photo.png" } },
});
const saved: SaveResult = { path: "C:\\audit.pcbre", bytes: 100, blobCount: 2, savedAt: "2026-11-15T00:00:00Z" };

it("copied marking resurrects a collected photo reference after delete and save", async () => {
  const source = fixture();
  const save = vi.fn().mockResolvedValue(saved);
  const store = createPlacementStore({ openProject: async () => ({ doc: source, assets: source.assets, path: saved.path }), save });
  store.configureAutosave({ enabled: false });
  await store.openProject(saved.path);
  expect(store.copyComponent("c")).toBe(true);
  store.deleteComponent("c");
  await store.saveNow();
  expect(save.mock.calls[0][0].components).toHaveLength(0);
  // Native save GC has now removed the photo (verified by asset_lifetime_audit.rs).
  expect(store.armComponentPaste()).toBe(true);
  const id = store.commitComponentPlacement({ x: 30, y: 30 });
  expect(store.doc()!.components.find(c => c.id === id)?.imageHashes).toEqual([photo]);
});

it("queued save-as captures the latest image edits when its turn starts", async () => {
  const source = fixture();
  let release!: (value: SaveResult) => void;
  const save = vi.fn(() => new Promise<SaveResult>(resolve => { release = resolve; }));
  const saveAs = vi.fn().mockResolvedValue({ ...saved, path: "C:\\copy.pcbre" });
  const store = createPlacementStore({ openProject: async () => ({ doc: source, assets: source.assets, path: saved.path }), save, saveAs });
  store.configureAutosave({ enabled: false });
  await store.openProject(saved.path);
  const first = store.saveNow();
  await Promise.resolve();
  const queued = store.saveProjectAs("C:\\copy.pcbre");
  const added = "d".repeat(64);
  store.registerAsset({ hash: added, size: 1, name: "new.png" });
  store.updateComponent("c", { imageHashes: [photo, added] });
  release(saved);
  await first; await queued;
  expect(saveAs.mock.calls[0][0].components[0].imageHashes).toEqual([photo, added]);
  expect(store.doc()!.components[0].imageHashes).toEqual([photo, added]);
  expect(store.saveState()).toBe("saved");
});

it("waits for pending saves before switching the active project", async () => {
  let nativePath = saved.path;
  let release!: () => void;
  const writes: string[] = [];
  const store = createPlacementStore({
    openProject: async path => {
      nativePath = path;
      const doc = fixture();
      return { doc, assets: doc.assets, path };
    },
    // Mirrors commands.rs: capture open_path, await blocking save, set_open(saved path).
    save: async () => {
      const target = nativePath;
      writes.push(target);
      if (writes.length === 1) await new Promise<void>(resolve => { release = resolve; });
      nativePath = target;
      return { ...saved, path: target };
    },
  });
  store.configureAutosave({ enabled: false });
  await store.openProject(saved.path);
  const pending = store.saveNow();
  await Promise.resolve();
  const opening = store.openProject("C:\\second.pcbre");
  await Promise.resolve();
  expect(nativePath).toBe(saved.path);
  release(); await pending; await opening;
  expect(store.projectPath()).toBe("C:\\second.pcbre");
  expect(nativePath).toBe("C:\\second.pcbre");
  await store.saveNow();
  expect(writes).toEqual([saved.path, "C:\\second.pcbre"]);
});
