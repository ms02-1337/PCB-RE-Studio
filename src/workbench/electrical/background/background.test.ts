import { createRoot, createSignal } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { createEngine } from "./engine";
import { createCodec } from "./codec";
import { apply, diff } from "./patch";
import { createElectricalService, type WorkerPort } from "./service";
import { electricalPcb, type Request } from "./protocol";
import type { VisualPcb } from "../../visual/model";
import type { ComponentDefinition } from "../../../bridge/kicad";
import { createInstance, ensureSchematic } from "../domain";
import { createPlacementStore } from "../../placement/store";
import { SEED_TYPES, type ProjectDoc } from "../../placement/projectDoc";

const board = (): VisualPcb => ({
  id: "p",
  name: "PCB",
  layers: ["front", "back"],
  images: [],
  pxPerMm: 1,
  nets: [
    { id: "gnd", name: "GND", color: "#fff" },
    { id: "sig", name: "SIG", color: "#f00" },
  ],
  vias: [{ id: "v", x: 0, y: 0, diameter: 2, drill: 1, netId: "sig" }],
  traces: [],
  zones: [],
  components: [],
});
const definition: ComponentDefinition = {
  id: "d",
  name: "R",
  partName: "",
  value: "",
  referencePrefix: "R",
  pinMap: { "1": "1" },
  footprint: {
    id: "f",
    name: "R_1206",
    source: "",
    raw: "original library source",
    pads: [
      {
        number: "1",
        x: 0,
        y: 0,
        width: 1,
        height: 1,
        shape: "rect",
        rotation: 0,
        plated: false,
        layers: ["F.Cu"],
      },
    ],
    graphics: [],
    diagnostics: [],
  },
};
const stamp = { session: 1, revision: 1, operation: 1, pcbId: "p" };
function engineFor(p = board()) {
  const engine = createEngine();
  engine({
    ...stamp,
    kind: "sync",
    changes: diff({}, { p: electricalPcb(p) }),
  });
  return engine;
}
function harness() {
  const workers: FakeWorker[] = [];
  let dispose!: () => void;
  const value = createRoot((stop) => {
    dispose = stop;
    const [boards, setBoards] = createSignal([board()]),
      [session, setSession] = createSignal(1);
    const commits: VisualPcb[] = [];
    const service = createElectricalService({
      boards,
      session,
      worker: () => {
        const worker = new FakeWorker();
        workers.push(worker);
        return worker;
      },
      status: () => {},
      commit: (p) => {
        commits.push(p);
        setBoards((v) => v.map((old) => (old.id === p.id ? p : old)));
      },
    });
    return { service, boards, setBoards, setSession, commits };
  });
  const drain = async () => {
    for (let turn = 0; turn < 40; turn++) {
      await Promise.resolve();
      let count = 0;
      for (const worker of workers)
        if (!worker.stopped)
          while (worker.messages.length) {
            worker.deliver();
            count++;
          }
      await Promise.resolve();
      if (!count && !workers.some((w) => !w.stopped && w.messages.length))
        break;
    }
  };
  return { ...value, workers, drain, dispose };
}
class FakeWorker implements WorkerPort {
  onmessage: WorkerPort["onmessage"] = null;
  onerror: WorkerPort["onerror"] = null;
  onmessageerror: WorkerPort["onmessageerror"] = null;
  stopped = false;
  messages: unknown[] = [];
  engine = createEngine();
  codec = createCodec();
  postMessage(value: unknown) {
    this.messages.push(structuredClone(value));
  }
  terminate() {
    this.stopped = true;
  }
  deliver() {
    const request = this.codec.decode<Request>(
      this.messages.shift() as Parameters<
        ReturnType<typeof createCodec>["decode"]
      >[0],
    );
    const response = this.codec.encode(this.engine(request));
    this.onmessage?.({ data: structuredClone(response) } as MessageEvent);
  }
}

describe("electrical worker protocol", () => {
  it("keeps an assignment atomic until each substitution is authorized", () => {
    const p = board();
    p.nets!.push({ id: "third", name: "THIRD", color: "#000" });
    p.vias!.push({ ...p.vias![0], id: "v2", x: 20, netId: "third" });
    const engine = engineFor(p);
    const request: Request = {
      ...stamp,
      kind: "edit",
      edit: {
        kind: "assign",
        targets: { copperIds: ["v", "v2"] },
        netId: "gnd",
      },
      approvals: [],
    };
    let response = engine(request);
    expect(response.kind).toBe("confirm");
    if (response.kind === "confirm")
      expect(response.confirmation.choices?.map((n) => n.id)).toEqual([
        "gnd",
        "sig",
      ]);
    response = engine({ ...request, approvals: [{ choice: "gnd" }] });
    expect(response.kind).toBe("confirm");
    if (response.kind === "confirm")
      expect(response.confirmation.choices?.map((n) => n.id)).toEqual([
        "gnd",
        "third",
      ]);
    response = engine({
      ...request,
      approvals: [{ choice: "gnd" }, { choice: "gnd" }],
    });
    expect(response.kind).toBe("patch");
    if (response.kind === "patch")
      expect(apply(p, response.changes).vias?.map((v) => v.netId)).toEqual([
        "gnd",
        "gnd",
      ]);
    expect(p.vias?.map((v) => v.netId)).toEqual(["sig", "third"]);
  });
  it("rejects stale revisions and keeps the committed mirror unchanged", () => {
    const engine = engineFor();
    expect(engine({ ...stamp, revision: 0, kind: "diagnostics" }).kind).toBe(
      "error",
    );
    const request: Request = {
      ...stamp,
      kind: "edit",
      edit: { kind: "assign", targets: { copperIds: ["v"] } },
      approvals: [],
    };
    const first = engine(request),
      duplicate = engine(request);
    expect(duplicate).toEqual(first);
    const fresh = engine({ ...request, operation: 2 });
    expect(fresh).toEqual({ ...first, operation: 2 });
  });
  it("rebases field edits without clobbering earlier net assignments", () => {
    const a = board(),
      b = structuredClone(a);
    b.vias![0].x = 4;
    const changes = diff(a, b);
    const newer = structuredClone(a);
    newer.vias![0].netId = "gnd";
    const result = apply(newer, changes, true);
    expect(result.vias![0]).toMatchObject({ x: 4, netId: "gnd" });
    newer.vias![0].x = 10;
    expect(() => apply(newer, changes, true)).toThrow("changed");
  });
  it("sends definitions once, omits raw source and restores original references", () => {
    const sender = createCodec(),
      receiver = createCodec();
    const packet = sender.encode({ definition });
    expect(packet.definitions).toHaveLength(1);
    expect(packet.definitions[0][1].footprint.raw).toBe("");
    const decoded = receiver.decode<{ definition: ComponentDefinition }>(
      structuredClone(packet),
    );
    expect(sender.encode({ definition }).definitions).toHaveLength(0);
    const returned = sender.decode<{ definition: ComponentDefinition }>(
      receiver.encode(decoded),
    );
    expect(returned.definition).toBe(definition);
    expect(returned.definition.footprint.raw).toBe("original library source");
  });
  it("preserves structural sharing when applying a small patch", () => {
    const p = board();
    p.components = [createInstance(p, definition, { x: 20, y: 0 }, "front")];
    const next = { ...p, vias: p.vias!.map((v) => ({ ...v, x: 3 })) };
    const patched = apply(p, diff(p, next));
    expect(patched.components).toBe(p.components);
    expect(patched.images).toBe(p.images);
  });
});

describe("ordered electrical queue", () => {
  it("rechecks physical copper after a schematic edit clears an NC terminal", () => {
    const p = board();
    const c = createInstance(p, definition, { x: 0, y: 0 }, "front");
    c.terminals[0].nc = true;
    p.components = [c];
    p.schematic = { units: [{ id: "u", componentId: c.id, unit: 1, x: 100, y: 0, rotation: 0 }], labels: [], wires: [{ id: "w", netId: "gnd", points: [{ x: -20, y: -5 }, { x: 20, y: -5 }] }] };
    const next = structuredClone(p);
    next.schematic!.units[0].x = 0;
    const engine = engineFor(p);
    const request: Request = { ...stamp, kind: "edit", approvals: [], edit: { kind: "geometry", changes: diff(p, next), seeds: [`${c.id}:1`], component: true, adopt: false, auto: false } };
    expect(engine(request)).toMatchObject({ kind: "confirm", confirmation: { title: "Clear NC terminals" } });
    expect(engine({ ...request, approvals: [{}] })).toMatchObject({ kind: "confirm", confirmation: { title: "Join connected nets" } });
    expect(p.components[0].terminals[0].nc).toBe(true);
  });
  it("requires net approval when a moved schematic pin lands on another net's wire", () => {
    const p = board();
    p.vias = [];
    const c = createInstance(p, definition, { x: 100, y: 0 }, "front");
    c.terminals[0].netId = "gnd";
    p.components = [c];
    p.schematic = { units: [{ id: "u", componentId: c.id, unit: 1, x: 100, y: 0, rotation: 0 }], labels: [], wires: [{ id: "w", netId: "sig", points: [{ x: -20, y: -5 }, { x: 20, y: -5 }] }] };
    const next = structuredClone(p);
    next.schematic!.units[0].x = 0;
    const engine = engineFor(p);
    const response = engine({ ...stamp, kind: "edit", approvals: [], edit: { kind: "geometry", changes: diff(p, next), seeds: [`${c.id}:1`], component: true, adopt: false, auto: false } });
    expect(response.kind).toBe("confirm");
    expect(p.components[0].terminals[0].netId).toBe("gnd");
  });
  it("applies every replacement in a same-PCB batch without overwriting earlier replacements", () => {
    const p = board();
    p.vias = [];
    p.components = [createInstance(p, definition, { x: 20, y: 0 }, "front")];
    p.components.push(createInstance(p, definition, { x: 40, y: 0 }, "front"));
    const engine = engineFor(p);
    const changed = { ...definition, name: "Replacement", value: "100k" };
    const response = engine({ ...stamp, kind: "edit", approvals: [], edit: { kind: "batch", edits: p.components.map(c => ({ pcbId: "p", edit: { kind: "replace", componentId: c.id, definition: changed } })) } });
    expect(response.kind).toBe("patch");
    if (response.kind !== "patch") throw new Error(JSON.stringify(response));
    const next = apply(electricalPcb(p), response.boards?.p ?? response.changes);
    expect(next.components!.map(c => c.definition.name)).toEqual(["Replacement", "Replacement"]);
    expect(p.components.map(c => c.definition.name)).toEqual(["R", "R"]);
  });
  it("previews ten placements immediately, allocates unique references and commits in order", async () => {
    const h = harness();
    for (let i = 0; i < 10; i++) {
      const previous = h.service.preview("p")!,
        next = {
          ...previous,
          components: [...previous.components!],
          schematic: previous.schematic
            ? structuredClone(previous.schematic)
            : undefined,
        };
      const c = createInstance(
        previous,
        definition,
        { x: 20 + i * 5, y: 0 },
        "front",
        true,
      );
      next.components!.push(c);
      ensureSchematic(next);
      h.service.edit(previous, next, [c.id + ":1"], true, false, false, c.id);
    }
    expect(h.commits).toHaveLength(0);
    expect(h.service.preview("p")!.components).toHaveLength(10);
    expect(
      new Set(h.service.preview("p")!.components!.map((c) => c.reference)).size,
    ).toBe(10);
    await h.drain();
    expect(h.service.failure()).toBe("");
    expect(h.commits).toHaveLength(10);
    expect(h.service.queue()).toHaveLength(0);
    h.dispose();
  });
  it("cancels dependents while retaining independent edits", async () => {
    const h = harness(),
      p = h.service.preview("p")!;
    const added = {
      ...p,
      vias: [...p.vias!, { id: "new", x: 20, y: 0, diameter: 2, drill: 1 }],
    };
    h.service.edit(p, added, ["new"], false, true);
    h.service.enqueue(
      "p",
      { kind: "assign", targets: { copperIds: ["new"] }, netId: "gnd" },
      "dependent",
    );
    h.service.enqueue(
      "p",
      { kind: "assign", targets: { copperIds: ["v"] } },
      "independent",
    );
    h.service.cancel(h.service.queue()[0].id);
    expect(h.service.queue().map((op) => op.label)).toEqual(["independent"]);
    await h.drain();
    expect(h.commits).toHaveLength(1);
    expect(h.boards()[0].vias![0].netId).toBeUndefined();
    h.dispose();
  });
  it("waits for approvals at a save barrier and cancels only the wait", async () => {
    const h = harness();
    h.service.enqueue(
      "p",
      { kind: "assign", targets: { copperIds: ["v"] }, netId: "gnd" },
      "assign",
    );
    const barrier = h.service.flush(true);
    await h.drain();
    expect(h.service.confirmation()).not.toBeNull();
    expect(h.service.waiting()).toBe(true);
    expect(
      h.service.enqueue(
        "p",
        { kind: "assign", targets: { copperIds: ["v"] } },
        "later",
      ),
    ).toBe(false);
    h.service.cancelWait();
    expect(await barrier).toBe(false);
    expect(h.service.queue()).toHaveLength(1);
    const second = h.service.flush();
    h.service.answer({ choice: "gnd" });
    await h.drain();
    expect(await second).toBe(true);
    expect(h.boards()[0].vias![0].netId).toBe("gnd");
    h.dispose();
  });
  it("drops replies and barriers from a replaced project session", async () => {
    const h = harness();
    h.service.enqueue(
      "p",
      { kind: "assign", targets: { copperIds: ["v"] } },
      "assign",
    );
    const barrier = h.service.flush();
    await Promise.resolve();
    const old = h.workers[0];
    h.setSession(2);
    h.setBoards([board()]);
    while (old.messages.length) old.deliver();
    await h.drain();
    expect(await barrier).toBe(false);
    expect(h.commits).toHaveLength(0);
    h.dispose();
  });
  it("revalidates a reply after an outside mutation", async () => {
    const h = harness();
    h.service.enqueue(
      "p",
      { kind: "assign", targets: { copperIds: ["v"] } },
      "assign",
    );
    await Promise.resolve();
    h.setBoards((bs) =>
      bs.map((p) => ({ ...p, vias: p.vias!.map((v) => ({ ...v, x: 42 })) })),
    );
    await h.drain();
    expect(h.boards()[0].vias![0]).toMatchObject({ x: 42 });
    expect(h.boards()[0].vias![0].netId).toBeUndefined();
    expect(h.commits).toHaveLength(1);
    h.dispose();
  });
  it("restarts once then exposes a retry without losing commands", async () => {
    const h = harness();
    h.service.enqueue(
      "p",
      { kind: "assign", targets: { copperIds: ["v"] } },
      "assign",
    );
    await Promise.resolve();
    h.workers[0].onerror?.({
      message: "crash",
      preventDefault: () => {},
    } as ErrorEvent);
    await Promise.resolve();
    h.workers[2].onerror?.({
      message: "again",
      preventDefault: () => {},
    } as ErrorEvent);
    expect(h.service.failure()).toBe("again");
    expect(h.service.queue()).toHaveLength(1);
    h.service.retry();
    await h.drain();
    expect(h.commits).toHaveLength(1);
    h.dispose();
  });
});

describe("store pending-edit barriers", () => {
  async function storeHarness() {
    const workers: FakeWorker[] = [];
    const doc: ProjectDoc = {
      schemaVersion: 1,
      name: "test",
      createdAt: "t",
      updatedAt: "t",
      types: SEED_TYPES,
      assets: {},
      boards: [],
      components: [],
      visualEditor: { activePcbId: "p", pcbs: [board()] },
    };
    const save = vi.fn(async () => ({
      path: "test.pcbrew",
      bytes: 1,
      blobCount: 0,
      savedAt: new Date().toISOString(),
    }));
    const close = vi.fn(async () => null);
    let dispose!: () => void;
    const store = createRoot((stop) => {
      dispose = stop;
      return createPlacementStore(
        {
          openProject: async () => ({ doc, assets: {}, path: "test.pcbrew" }),
          save,
          close,
        },
        undefined,
        () => {
          const worker = new FakeWorker();
          workers.push(worker);
          return worker;
        },
      );
    });
    await store.openProject("test.pcbrew");
    store.configureAutosave({ enabled: false });
    const drain = async () => {
      for (let i = 0; i < 30; i++) {
        await Promise.resolve();
        for (const worker of workers)
          if (!worker.stopped) while (worker.messages.length) worker.deliver();
      }
    };
    await drain();
    return { store, save, close, drain, dispose };
  }
  it("saves only after the pending substitution is approved", async () => {
    const h = await storeHarness();
    h.store.electrical.enqueue(
      "p",
      { kind: "assign", targets: { copperIds: ["v"] }, netId: "gnd" },
      "assign",
    );
    const saving = h.store.saveNow();
    await h.drain();
    expect(h.save).not.toHaveBeenCalled();
    h.store.electrical.answer({ choice: "gnd" });
    await h.drain();
    await saving;
    expect(h.save).toHaveBeenCalledTimes(1);
    expect(h.store.doc()!.visualEditor!.pcbs[0].vias![0].netId).toBe("gnd");
    h.dispose();
  });
  it("undo cancels the latest pending edit before touching committed history", async () => {
    const h = await storeHarness();
    h.store.electrical.enqueue(
      "p",
      { kind: "assign", targets: { copperIds: ["v"] } },
      "clear",
    );
    h.store.undo();
    expect(h.store.electrical.queue()).toHaveLength(0);
    expect(h.store.doc()!.visualEditor!.pcbs[0].vias![0].netId).toBe("sig");
    h.store.electrical.enqueue(
      "p",
      { kind: "assign", targets: { copperIds: ["v"] } },
      "clear",
    );
    await h.drain();
    expect(h.store.doc()!.visualEditor!.pcbs[0].vias![0].netId).toBeUndefined();
    h.store.undo();
    expect(h.store.doc()!.visualEditor!.pcbs[0].vias![0].netId).toBe("sig");
    h.dispose();
  });
  it("does not save previews when the user cancels the save wait", async () => {
    const h = await storeHarness();
    h.store.electrical.enqueue(
      "p",
      { kind: "assign", targets: { copperIds: ["v"] }, netId: "gnd" },
      "assign",
    );
    const saving = h.store.saveNow();
    await h.drain();
    h.store.electrical.cancelWait();
    await saving;
    expect(h.save).not.toHaveBeenCalled();
    expect(h.store.electrical.queue()).toHaveLength(1);
    h.dispose();
  });
  it("keeps the project open with the validated edit when close cannot save", async () => {
    const h = await storeHarness();
    h.save.mockRejectedValueOnce(new Error("Disk full"));
    h.store.electrical.enqueue(
      "p",
      { kind: "assign", targets: { copperIds: ["v"] } },
      "Clear via net",
    );
    const closing = h.store.closeProject();
    await h.drain();
    await closing;
    expect(h.close).not.toHaveBeenCalled();
    expect(h.store.saveState()).toBe("error");
    expect(h.store.doc()!.visualEditor!.pcbs[0].vias![0].netId).toBeUndefined();
    expect(
      h.store.electrical.enqueue(
        "p",
        { kind: "assign", targets: { copperIds: ["v"] }, netId: "sig" },
        "Restore via net",
      ),
    ).toBe(true);
    h.dispose();
  });
});
