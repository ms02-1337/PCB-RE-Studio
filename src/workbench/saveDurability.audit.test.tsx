// Diagnostic tests: some assertions intentionally expose unsafe current behavior.
import { render, screen, fireEvent, cleanup } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "./App";
import { AUTOSAVE_DELAY_MS, createPlacementStore, type PlacementStore } from "./placement/store";
import { SEED_TYPES, type ProjectDoc } from "./placement/projectDoc";
import type { SaveResult } from "../bridge/project";

const m = vi.hoisted(() => ({
  store: null as PlacementStore | null,
  save: vi.fn(), open: vi.fn(), windowAction: vi.fn(),
  needsCloseGuard: undefined as undefined | (() => boolean),
  finishClose: undefined as undefined | (() => Promise<boolean>),
}));
vi.mock("../bridge/window", () => ({
  hasNativeWindow: () => true,
  runWindowAction: m.windowAction,
  watchMaximized: async () => () => {},
  watchPendingClose: async (pending: () => boolean, finish: () => Promise<boolean>) => {
    m.needsCloseGuard = pending;
    m.finishClose = finish;
    return () => {};
  },
}));
vi.mock("../bridge/app-info", () => ({ getAppInfo: async () => ({ name: "Audit", version: "test" }) }));
vi.mock("./placement/store", async importOriginal => {
  const actual = await importOriginal<typeof import("./placement/store")>();
  return { ...actual, createPlacementStore: (deps = {}) => {
    const store = actual.createPlacementStore({ openProject: m.open, save: m.save, ...deps });
    m.store = store; return store;
  } };
});
const saved: SaveResult = { path: "C:\\audit.pcbre", bytes: 1, blobCount: 0, savedAt: "2026-11-18T00:00:00Z" };
const fixture = (): ProjectDoc => ({
  schemaVersion: 1, name: "Before", createdAt: saved.savedAt, updatedAt: saved.savedAt,
  types: SEED_TYPES.map(t => ({ ...t })), boards: [], components: [], assets: {},
});
beforeEach(() => {
  vi.useFakeTimers(); localStorage.clear();
  m.save.mockReset().mockResolvedValue(saved);
  m.open.mockReset().mockImplementation(async () => ({ doc: fixture(), assets: {}, path: saved.path }));
  m.windowAction.mockReset().mockResolvedValue(undefined);
});
afterEach(() => { cleanup(); m.store?.dispose(); vi.restoreAllMocks(); vi.useRealTimers(); });

it.each(["dirty", "saving"])("window close waits for %s work to save", async state => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  render(() => <App />); const store = m.store!;
  await store.openProject(saved.path); store.updateProjectMeta({ name: "Unsaved" });
  let pending: Promise<void> | undefined; let release: ((value: SaveResult) => void) | undefined;
  if (state === "saving") {
    m.save.mockImplementation(() => new Promise<SaveResult>(resolve => { release = resolve; }));
    pending = store.saveNow(); await Promise.resolve();
  }
  expect(store.saveState()).toBe(state);
  fireEvent.click(screen.getByRole("button", { name: "Close window" }));
  expect(m.windowAction).toHaveBeenCalledWith("close");
  expect(m.needsCloseGuard!()).toBe(true);
  const finish = m.finishClose!();
  expect(confirm).not.toHaveBeenCalled();
  expect(m.save).toHaveBeenCalledTimes(state === "saving" ? 1 : 0);
  release?.(saved); await pending;
  expect(await finish).toBe(true);
  expect(store.saveState()).toBe("saved");
  expect(m.needsCloseGuard!()).toBe(false);
});

it("keeps the window open when saving ordinary dirty work fails", async () => {
  render(() => <App />);
  const store = m.store!;
  await store.openProject(saved.path);
  store.updateProjectMeta({ name: "Unsaved" });
  m.save.mockRejectedValue(new Error("Disk full"));
  expect(m.needsCloseGuard!()).toBe(true);
  expect(await m.finishClose!()).toBe(false);
  expect(store.saveState()).toBe("error");
  expect(m.needsCloseGuard!()).toBe(true);
  expect(store.doc()!.name).toBe("Unsaved");
});

it("keeps newer edits visibly unsaved when an older revision completes", async () => {
  const store = createPlacementStore(); await store.openProject(saved.path);
  let release!: (value: SaveResult) => void;
  m.save.mockImplementationOnce(() => new Promise<SaveResult>(resolve => { release = resolve; }));
  store.updateProjectMeta({ name: "Revision A" });
  const pending = store.saveNow(); await Promise.resolve();
  store.updateProjectMeta({ name: "Revision B" });
  release(saved); await pending;
  expect(m.save.mock.calls[0][0].name).toBe("Revision A");
  expect(store.doc()!.name).toBe("Revision B");
  expect(store.saveState()).toBe("dirty"); expect(store.statusMessage()).toBe("Unsaved changes");
  expect(m.save).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
  expect(m.save.mock.calls[1][0].name).toBe("Revision B");
});

it("continuous edits can postpone the first autosave for a full minute", async () => {
  const store = createPlacementStore(); await store.openProject(saved.path);
  for (let second = 0; second < 60; second++) {
    store.updateProjectMeta({ name: `Edit ${second}` });
    await vi.advanceTimersByTimeAsync(1000);
  }
  expect(m.save).not.toHaveBeenCalled(); expect(store.saveState()).toBe("dirty");
  await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
  expect(m.save).toHaveBeenCalledTimes(1);
});
