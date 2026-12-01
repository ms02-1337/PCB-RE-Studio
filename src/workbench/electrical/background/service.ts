import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  getOwner,
  onCleanup,
  untrack,
} from "solid-js";
import type { VisualPcb } from "../../visual/model";
import { jsonEqual } from "../../jsonEqual";
import { createCodec } from "./codec";
import { apply, diff } from "./patch";
import type { Change } from "./patch";
import {
  electricalPcb,
  type Approval,
  type BoardEdit,
  type Confirmation,
  type Diagnostics,
  type Edit,
  type Request,
  type Response,
} from "./protocol";

export interface WorkerPort {
  postMessage(value: unknown): void;
  terminate(): void;
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
}
export interface Operation {
  id: number;
  pcbId: string;
  label: string;
  edit: Edit;
  dependencies: number[];
  approvals: Approval[];
}
const factory = (): WorkerPort =>
  new Worker(new URL("./electrical.worker.ts", import.meta.url), {
    type: "module",
  });

function boardEdits(pcbId: string, edit: Edit) {
  return edit.kind === "batch" ? edit.edits : [{ pcbId, edit }];
}
/** Applies an edit's field-level changes to one board, creating the
 * schematic when an edit first touches it. Shared by the worker-validated
 * commit and by the preview of queued edits (here and in a replica store). */
export function applyPcb(pcb: VisualPcb, changes: Change[]): VisualPcb {
  if (!changes.length) return pcb;
  const withSchematic =
    changes.some((change) => change.path[0] === "schematic") && !pcb.schematic
      ? { ...pcb, schematic: { units: [], wires: [], labels: [] } }
      : pcb;
  return apply(withSchematic, changes);
}

type SchematicEdit = Extract<BoardEdit, { kind: "geometry" }>["schematic"];
/** The descriptor the queue carries for a before/after pair of one board: the
 * field-level diff between the two, so the worker validates and rebases only
 * what changed. The authority's service builds it from the panels' calls; a
 * detached panel window builds the very same descriptor from the same
 * arguments (docs/decisions/0018), which is what keeps both sides identical. */
export function geometryEdit(
  previous: VisualPcb,
  next: VisualPcb,
  seeds: string[],
  component: boolean,
  adopt: boolean,
  auto = false,
  added?: string,
  schematic?: SchematicEdit,
  targets?: string[],
): Extract<BoardEdit, { kind: "geometry" }> {
  return {
    kind: "geometry",
    changes: diff(electricalPcb(previous), electricalPcb(next)),
    seeds,
    component,
    adopt,
    auto,
    added,
    schematic,
    targets,
  };
}
function entityId(change: Change) {
  const selector = change.path.find((part) => typeof part === "object");
  return typeof selector === "object" ? selector.value : undefined;
}
function referencedIds(edit: BoardEdit): Set<string> {
  const ids = new Set<string>();
  const padId = (key: string) =>
    key.includes(":") ? key.slice(0, key.lastIndexOf(":")) : key;
  if (edit.kind === "replace") return new Set([edit.componentId]);
  if (edit.kind === "assign") {
    for (const id of [
      ...(edit.targets.copperIds ?? []),
      ...(edit.targets.componentIds ?? []),
      ...(edit.targets.padIds ?? []).map(padId),
    ])
      ids.add(id);
    if (edit.netId) ids.add(edit.netId);
    return ids;
  }
  const addReference = (key: unknown, value: unknown) => {
    if ((key === "componentId" || key === "netId") && typeof value === "string")
      ids.add(value);
  };
  const visit = (value: unknown) => {
    if (!value || typeof value !== "object") return;
    for (const [key, nested] of Object.entries(value)) {
      if (key === "definition" || key === "points") continue;
      addReference(key, nested);
      visit(nested);
    }
  };
  for (const id of edit.targets ?? []) ids.add(id);
  for (const seed of edit.seeds) ids.add(padId(seed));
  for (const change of edit.changes) {
    const id = entityId(change);
    if (id) ids.add(id);
    addReference(change.path.at(-1), change.after);
    visit(change.after);
  }
  return ids;
}

export function createElectricalService(options: {
  boards: () => VisualPcb[];
  session: () => number;
  commit: (pcb: VisualPcb) => void;
  commitMany?: (pcbs: VisualPcb[]) => void;
  status: (message: string) => void;
  worker?: () => WorkerPort;
  /** Replica stores (detached panel windows) mirror the authority's results
   * and never run a worker of their own. */
  disabled?: boolean;
}) {
  // Unit tests without a worker transport retain their synchronous editor harness.
  const enabled = !options.disabled && (Boolean(options.worker) || import.meta.env.MODE !== "test");
  const [queue, setQueue] = createSignal<Operation[]>([]);
  const [confirmation, setConfirmation] = createSignal<{
    operation: Operation;
    prompt: Confirmation;
  } | null>(null);
  const [failure, setFailure] = createSignal("");
  const [diagnostics, setDiagnostics] = createSignal<
    Record<string, { revision: number; data: Diagnostics }>
  >({});
  const [version, setVersion] = createSignal(0);
  const [waiting, setWaiting] = createSignal(false);
  let session = options.session(),
    revision = 0,
    sequence = 0,
    disposed = false,
    locked = false;
  let mirror: Record<string, VisualPcb> = {},
    sent: Record<string, VisualPcb> = {},
    diagnosticSent: Record<string, VisualPcb> = {};
  let editWorker: WorkerPort | undefined,
    diagnosticWorker: WorkerPort | undefined;
  let editCodec = createCodec(),
    diagnosticCodec = createCodec();
  let busy: number | undefined,
    diagnosticBusy = false,
    restarts = 0;
  let diagnosticsAfter = 0;
  let diagnosticsTimer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  const barriers = new Set<{
    ids: Set<number>;
    resolve: (ok: boolean) => void;
  }>();
  const finish = (ids: number[]) => {
    setQueue((q) => q.filter((op) => !ids.includes(op.id)));
    for (const barrier of barriers) {
      for (const id of ids) barrier.ids.delete(id);
      if (barrier.ids.size) continue;
      barriers.delete(barrier);
      barrier.resolve(true);
    }
  };
  const stop = () => {
    clearTimeout(diagnosticsTimer);
    diagnosticsTimer = undefined;
    editWorker?.terminate();
    diagnosticWorker?.terminate();
    editWorker = undefined;
    diagnosticWorker = undefined;
    busy = undefined;
    diagnosticBusy = false;
  };
  const resetWorkers = () => {
    generation++;
    stop();
    sent = {};
    diagnosticSent = {};
    editCodec = createCodec();
    diagnosticCodec = createCodec();
  };
  const reset = () => {
    resetWorkers();
    session = options.session();
    mirror = {};
    revision++;
    setVersion(revision);
    setQueue([]);
    setConfirmation(null);
    setFailure("");
    setDiagnostics({});
    restarts = 0;
    for (const barrier of barriers) barrier.resolve(false);
    barriers.clear();
    locked = false;
    setWaiting(false);
  };
  function sync() {
    if (session !== options.session()) reset();
    const next = Object.fromEntries(
      options.boards().map((p) => [p.id, electricalPcb(p)]),
    );
    if (!jsonEqual(mirror, next)) {
      mirror = next;
      revision++;
      setVersion(revision);
      // In-flight proposals and approvals belong to the previous revision.
      setConfirmation(null);
      setQueue((q) => q.map((op) => ({ ...op, approvals: [] })));
    }
  }
  const stamp = (pcbId: string, operation = 0) => ({
    session,
    revision,
    pcbId,
    operation,
  });
  function start() {
    if (editWorker || disposed) return;
    try {
      const workerGeneration = generation;
      editWorker = (options.worker ?? factory)();
      diagnosticWorker = (options.worker ?? factory)();
      editWorker.onmessage = (event) => {
        if (workerGeneration !== generation) return;
        try {
          receive(editCodec.decode<Response>(event.data));
        } catch (error) {
          fail(String(error));
        }
      };
      diagnosticWorker.onmessage = (event) => {
        if (workerGeneration !== generation) return;
        const response = diagnosticCodec.decode<Response>(event.data);
        if (response.kind === "ready") return;
        diagnosticBusy = false;
        if (
          response.session === session &&
          response.revision === revision &&
          response.kind === "diagnostics"
        )
          setDiagnostics((old) => ({
            ...old,
            [response.pcbId]: { revision, data: response.data },
          }));
        if (response.kind === "error") fail(response.message);
        else schedule();
      };
      for (const worker of [editWorker, diagnosticWorker]) {
        worker.onerror = (event) => {
          if (workerGeneration !== generation) return;
          event.preventDefault?.();
          fail(event.message || "Electrical worker failed.");
        };
        worker.onmessageerror = () => {
          if (workerGeneration === generation)
            fail("Electrical worker returned an unreadable message.");
        };
      }
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
  }
  function fail(message: string) {
    resetWorkers();
    setConfirmation(null);
    setQueue((q) => q.map((op) => ({ ...op, approvals: [] })));
    if (restarts++ === 0) {
      options.status("Restarting electrical checks…");
      schedule();
    } else {
      setFailure(message);
      options.status(
        "Electrical checks stopped. Retry or cancel pending edits.",
      );
    }
  }
  let scheduled = false;
  function schedule() {
    if (scheduled || disposed || !enabled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      try {
        untrack(pump);
      } catch (error) {
        fail(String(error));
      }
    });
  }
  function pump() {
    if (disposed || failure()) return;
    sync();
    if (!Object.keys(mirror).length) return;
    start();
    if (!editWorker || !diagnosticWorker) return;
    if (busy === undefined && !confirmation() && sent !== mirror) {
      const changes = diff(sent, mirror);
      sent = mirror;
      editWorker.postMessage(
        editCodec.encode({
          ...stamp(queue()[0]?.pcbId ?? Object.keys(mirror)[0]),
          kind: "sync",
          changes,
        } satisfies Request),
      );
    }
    if (busy === undefined && !confirmation() && queue().length) {
      const op = queue()[0];
      busy = op.id;
      editWorker.postMessage(
        editCodec.encode({
          ...stamp(op.pcbId, op.id),
          kind: "edit",
          edit: op.edit,
          approvals: op.approvals,
        } satisfies Request),
      );
    }
    if (!diagnosticBusy) {
      const delay = diagnosticsAfter - performance.now();
      if (delay > 0) {
        diagnosticsTimer ??= setTimeout(() => {
          diagnosticsTimer = undefined;
          schedule();
        }, delay);
        return;
      }
      const pcbId = Object.keys(mirror).find(
        (id) => diagnostics()[id]?.revision !== revision,
      );
      if (pcbId) {
        diagnosticBusy = true;
        const changes = diff(diagnosticSent, mirror);
        diagnosticSent = mirror;
        diagnosticWorker.postMessage(
          diagnosticCodec.encode({
            ...stamp(pcbId),
            kind: "sync",
            changes,
          } satisfies Request),
        );
        diagnosticWorker.postMessage(
          diagnosticCodec.encode({
            ...stamp(pcbId),
            kind: "diagnostics",
          } satisfies Request),
        );
      }
    }
  }
  function receive(response: Response) {
    if (response.kind === "ready") return;
    if (response.session !== session || response.operation !== busy) return;
    busy = undefined;
    sync();
    const op = queue()[0];
    if (!op || op.id !== response.operation || response.revision !== revision) {
      schedule();
      return;
    }
    if (response.kind === "confirm")
      setConfirmation({ operation: op, prompt: response.confirmation });
    else if (response.kind === "error") {
      setFailure(response.message);
      options.status(response.message);
    } else if (response.kind === "patch") {
      restarts = 0;
      const current = options.boards().find((p) => p.id === op.pcbId);
      if (!current) {
        cancel(op.id);
        return;
      }
      diagnosticsAfter = performance.now() + 125;
      batch(() => {
        if (response.boards && options.commitMany)
          options.commitMany(
            options
              .boards()
              .filter((p) => response.boards![p.id])
              .map((p) => applyPcb(p, response.boards![p.id])),
          );
        else options.commit(applyPcb(current, response.changes));
        finish([op.id]);
        sync();
      });
      schedule();
    }
  }
  const previewBoards = createMemo(() => {
    const boards = options.boards();
    const operations = queue();
    return boards.map((p) =>
      operations.reduce((next, op) => {
        const edit =
          op.edit.kind === "batch"
            ? op.edit.edits.find((e) => e.pcbId === p.id)?.edit
            : op.pcbId === p.id
              ? op.edit
              : undefined;
        return edit?.kind === "geometry" ? applyPcb(next, edit.changes) : next;
      }, p),
    );
  });
  function enqueue(pcbId: string, edit: Edit, label: string) {
    if (!enabled || disposed || locked) return false;
    sync();
    if (!mirror[pcbId]) return false;
    const incoming = new Map(
      boardEdits(pcbId, edit).map((entry) => [
        entry.pcbId,
        referencedIds(entry.edit),
      ]),
    );
    const dependencies = queue()
      .filter((op) =>
        boardEdits(op.pcbId, op.edit).some((entry) => {
          const targets = incoming.get(entry.pcbId);
          return (
            entry.edit.kind === "geometry" &&
            targets &&
            entry.edit.changes.some((change) => {
              const id = entityId(change);
              return id !== undefined && targets.has(id);
            })
          );
        }),
      )
      .map((op) => op.id);
    setQueue((q) => [
      ...q,
      { id: ++sequence, pcbId, edit, label, dependencies, approvals: [] },
    ]);
    diagnosticsAfter = performance.now() + 125;
    schedule();
    return true;
  }
  function cancel(id = queue().at(-1)?.id) {
    if (id === undefined) {
      setFailure("");
      return;
    }
    const cancelled = new Set([id]);
    for (const op of queue())
      if (op.dependencies.some((dep) => cancelled.has(dep)))
        cancelled.add(op.id);
    if (busy !== undefined && cancelled.has(busy)) {
      resetWorkers();
    }
    if (confirmation() && cancelled.has(confirmation()!.operation.id))
      setConfirmation(null);
    finish([...cancelled]);
    setFailure("");
    options.status("Pending edit cancelled");
    schedule();
  }
  function answer(approval: Approval) {
    const value = confirmation();
    if (!value) return;
    setConfirmation(null);
    setQueue((q) =>
      q.map((op) =>
        op.id === value.operation.id
          ? { ...op, approvals: [...op.approvals, approval] }
          : op,
      ),
    );
    // Resume the generator without syncing away its local continuation.
    const op = queue().find((op) => op.id === value.operation.id);
    if (!op || !editWorker) return;
    busy = op.id;
    editWorker.postMessage(
      editCodec.encode({
        ...stamp(op.pcbId, op.id),
        kind: "edit",
        edit: op.edit,
        approvals: op.approvals,
      } satisfies Request),
    );
  }
  async function flush(freeze = false) {
    if (freeze) locked = true;
    const ids = queue().map((op) => op.id);
    if (!ids.length) return true;
    setWaiting(true);
    const ok = await new Promise<boolean>((resolve) =>
      barriers.add({ ids: new Set(ids), resolve }),
    );
    setWaiting(barriers.size > 0);
    return ok;
  }
  const cancelWait = () => {
    for (const barrier of barriers) barrier.resolve(false);
    barriers.clear();
    locked = false;
    setWaiting(false);
  };
  const dispose = () => {
    disposed = true;
    stop();
    cancelWait();
  };
  if (enabled) {
    createEffect(() => {
      options.boards();
      options.session();
      untrack(() => {
        sync();
        schedule();
      });
    });
    if (getOwner()) onCleanup(dispose);
  }
  return {
    enabled,
    queue,
    confirmation,
    failure,
    diagnostics,
    version,
    waiting,
    enqueue,
    cancel,
    answer,
    flush,
    cancelWait,
    release: () => {
      locked = false;
    },
    dispose,
    retry: () => {
      setFailure("");
      restarts = 0;
      resetWorkers();
      setQueue((q) => q.map((op) => ({ ...op, approvals: [] })));
      setConfirmation(null);
      schedule();
    },
    preview: (id: string) => previewBoards().find((p) => p.id === id),
    pendingIds: (pcbId: string) =>
      new Set(
        queue().flatMap((op) => {
          const edits =
            op.edit.kind === "batch"
              ? op.edit.edits
                  .filter((e) => e.pcbId === pcbId)
                  .map((e) => e.edit)
              : op.pcbId === pcbId
                ? [op.edit]
                : [];
          return edits.flatMap((edit) =>
            edit.kind === "geometry"
              ? edit.changes.flatMap((change) => {
                  const part = change.path.find((p) => typeof p !== "string");
                  return typeof part === "object" ? [part.value] : [];
                })
              : [],
          );
        }),
      ),
    edit: (
      previous: VisualPcb,
      next: VisualPcb,
      seeds: string[],
      component: boolean,
      adopt: boolean,
      auto = false,
      added?: string,
      schematic?: SchematicEdit,
      targets?: string[],
    ) =>
      enqueue(
        next.id,
        geometryEdit(previous, next, seeds, component, adopt, auto, added, schematic, targets),
        component ? "Component edit" : "Copper edit",
      ),
  };
}
export type ElectricalService = ReturnType<typeof createElectricalService>;
