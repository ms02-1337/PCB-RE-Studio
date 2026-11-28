import { jsonEqual } from "../../jsonEqual";

export type Segment = string | { key: "id" | "number"; value: string };
export interface Change {
  path: Segment[];
  before: unknown;
  after: unknown;
}
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** Field-level edits rebase without overwriting net changes from earlier queued edits. */
export function diff(
  before: unknown,
  after: unknown,
  path: Segment[] = [],
): Change[] {
  if (before === after) return [];
  if (Array.isArray(before) && Array.isArray(after)) {
    const values = [...before, ...after] as unknown[];
    const key = (["id", "number"] as const).find(
      (k) =>
        values.length &&
        values.every((v) => record(v) && typeof v[k] === "string"),
    );
    if (key) {
      const a = new Map(before.map((v) => [v[key] as string, v as unknown]));
      const b = new Map(after.map((v) => [v[key] as string, v as unknown]));
      return [...new Set([...a.keys(), ...b.keys()])].flatMap((value) =>
        diff(a.get(value), b.get(value), [...path, { key, value }]),
      );
    }
  }
  if (record(before) && record(after) && path.at(-1) !== "definition")
    return [
      ...new Set([...Object.keys(before), ...Object.keys(after)]),
    ].flatMap((key) => diff(before[key], after[key], [...path, key]));
  return jsonEqual(before, after) ? [] : [{ path, before, after }];
}

export function apply<T>(value: T, changes: Change[], check = false): T {
  function update(node: unknown, entries: Change[], depth: number): unknown {
    if (!entries.length) return node;
    const leaf = entries.find((change) => change.path.length === depth);
    if (leaf) {
      if (check && !jsonEqual(node, leaf.before))
        throw new Error(
          "An edited value changed while this operation was pending. Cancel it and try again.",
        );
      return leaf.after;
    }
    const groups = new Map<string, { segment: Segment; changes: Change[] }>();
    for (const change of entries) {
      const segment = change.path[depth];
      const key =
        typeof segment === "string"
          ? segment
          : segment.key + ":" + segment.value;
      const group = groups.get(key);
      if (group) group.changes.push(change);
      else groups.set(key, { segment, changes: [change] });
    }
    const first = groups.values().next().value!;
    if (typeof first.segment === "string") {
      const copy = { ...(node as Record<string, unknown>) };
      for (const { segment, changes } of groups.values()) {
        const key = segment as string;
        const next = update(copy[key], changes, depth + 1);
        if (next === undefined) delete copy[key];
        else
          Object.defineProperty(copy, key, {
            value: next,
            enumerable: true,
            writable: true,
            configurable: true,
          });
      }
      return copy;
    }
    const key = first.segment.key;
    const copy: unknown[] = [];
    if (Array.isArray(node))
      for (const item of node) {
        const identity = key + ":" + item[key];
        const group = groups.get(identity);
        if (!group) {
          copy.push(item);
          continue;
        }
        groups.delete(identity);
        const next = update(item, group.changes, depth + 1);
        if (next !== undefined) copy.push(next);
      }
    for (const { changes } of groups.values()) {
      if (changes.some((change) => change.path.length > depth + 1)) {
        if (check)
          throw new Error("An element edited by this operation was removed.");
        continue;
      }
      const next = update(undefined, changes, depth + 1);
      if (next !== undefined) copy.push(next);
    }
    return copy;
  }
  return update(value, changes, 0) as T;
}
