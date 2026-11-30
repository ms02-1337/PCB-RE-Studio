// Document patches between the main window and a detached panel window
// (docs/decisions/0017-detached-board-mapping-window.md). The store's
// cloneDocument/shareDocument keep every unchanged branch identical by
// reference, so comparing two consecutive documents by identity yields
// exactly the edited records: a one-marking edit is a few hundred bytes even
// in a huge project, and placed components keep their shared KiCad
// `definition` objects by reference, so those are never re-sent. A full
// document (attach, project change) travels with definitions interned
// through the same snapshot the save path uses.

import type { ComponentDefinition } from "../../bridge/kicad";
import { projectSnapshot } from "../../bridge/projectSnapshot";
import type { ProjectDoc } from "./projectDoc";

/** A patch node. `set` holds added or replaced entries - nested nodes for
 * changed containers, plain data for replaced leaves; `remove` lists deleted
 * keys; `length` marks an array patch and gives its new length. */
export interface DocPatch {
  $patch: true;
  set?: Record<string, unknown>;
  remove?: string[];
  length?: number;
}

/** The guest's document no longer matches the base a patch was diffed
 * against; it asks the main window for a full document instead. */
export class PatchMismatchError extends Error {
  constructor() {
    super("The document patch does not apply to the replica document.");
    this.name = "PatchMismatchError";
  }
}

type Container = Record<string, unknown> | unknown[];

function container(value: unknown): value is Container {
  if (!value || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === Array.prototype;
}

export function isPatch(value: unknown): value is DocPatch {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { $patch?: unknown }).$patch === true
  );
}

/**
 * Identity diff of `next` against `previous`: undefined when nothing changed,
 * `next` itself when a whole value is replaced, otherwise a patch node.
 * `undefined`-valued keys count as absent, as they do in JSON and in
 * shareDocument, so clearing an optional field is a removal.
 */
export function diff(previous: unknown, next: unknown): unknown {
  if (previous === next) return undefined;
  if (
    !container(previous) ||
    !container(next) ||
    Array.isArray(previous) !== Array.isArray(next)
  )
    return next;
  const set: Record<string, unknown> = {};
  let changed = false;
  if (Array.isArray(next)) {
    const before = previous as unknown[];
    const shared = Math.min(before.length, next.length);
    for (let index = 0; index < shared; index += 1) {
      const part = diff(before[index], next[index]);
      if (part !== undefined) {
        set[String(index)] = part;
        changed = true;
      }
    }
    for (let index = before.length; index < next.length; index += 1) {
      set[String(index)] = next[index];
      changed = true;
    }
    if (next.length < before.length) changed = true;
    return changed ? { $patch: true, set, length: next.length } : undefined;
  }
  const before = previous as Record<string, unknown>;
  const after = next as Record<string, unknown>;
  const remove: string[] = [];
  for (const key of Object.keys(after)) {
    if (after[key] === undefined) {
      if (before[key] !== undefined) {
        remove.push(key);
        changed = true;
      }
      continue;
    }
    const part = diff(before[key], after[key]);
    if (part !== undefined) {
      set[key] = part;
      changed = true;
    }
  }
  for (const key of Object.keys(before)) {
    if (!(key in after) && before[key] !== undefined) {
      remove.push(key);
      changed = true;
    }
  }
  if (!changed) return undefined;
  const patch: DocPatch = { $patch: true };
  if (Object.keys(set).length) patch.set = set;
  if (remove.length) patch.remove = remove;
  return patch;
}

/**
 * Applies a diff to the container it was diffed against. Unchanged subtrees
 * keep their identity; a mismatch throws so the caller can request a full
 * document instead of silently guessing.
 */
export function apply(current: unknown, patch: unknown): unknown {
  if (!isPatch(patch)) return patch;
  if (!container(current)) throw new PatchMismatchError();
  const set = patch.set ?? {};
  if (patch.length !== undefined) {
    if (!Array.isArray(current)) throw new PatchMismatchError();
    const result: unknown[] = new Array(patch.length);
    for (let index = 0; index < patch.length; index += 1) {
      const part = set[String(index)];
      if (part === undefined) {
        if (index >= current.length) throw new PatchMismatchError();
        result[index] = current[index];
      } else {
        result[index] = apply(current[index], part);
      }
    }
    return result;
  }
  if (Array.isArray(current)) throw new PatchMismatchError();
  const removed = new Set(patch.remove ?? []);
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(current)) {
    if (!removed.has(key) && !(key in set)) result[key] = current[key];
  }
  for (const key of Object.keys(set)) result[key] = apply(current[key], set[key]);
  return result;
}

/** A full document for the wire: definitions interned once per snapshot. */
export function encodeFullDocument(doc: ProjectDoc | null): unknown {
  return doc ? projectSnapshot(doc) : null;
}

type InternedComponent = Record<string, unknown> & { definitionKey?: string };
type InternedPcb = { components?: InternedComponent[] };
type InternedDoc = ProjectDoc & {
  definitionSnapshots?: Record<string, ComponentDefinition>;
  visualEditor?: { pcbs: InternedPcb[] };
};

/** Restores a document from `encodeFullDocument`, re-sharing each interned
 * definition object among its placements like a native load does. */
export function decodeFullDocument(value: unknown): ProjectDoc | null {
  if (!value) return null;
  const source = value as InternedDoc;
  const { definitionSnapshots: snapshots, ...rest } = source;
  const visualEditor = rest.visualEditor;
  if (!snapshots || !visualEditor) return rest as ProjectDoc;
  const pcbs = visualEditor.pcbs as InternedPcb[];
  return {
    ...rest,
    visualEditor: {
      ...visualEditor,
      pcbs: pcbs.map((pcb) => ({
        ...pcb,
        components: pcb.components?.map((component) => {
          if (!component.definitionKey) return component;
          const { definitionKey, ...instance } = component;
          return { ...instance, definition: snapshots[definitionKey] };
        }),
      })),
    },
  } as ProjectDoc;
}
