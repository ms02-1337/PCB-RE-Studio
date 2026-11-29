/** Project records are plain data; placed definitions are immutable snapshots. */
export function cloneDocument<T>(value: T): T {
  const seen = new WeakMap<object, unknown>();
  const copy = (value: unknown, key = ""): unknown => {
    if (!value || typeof value !== "object" || key === "definition")
      return value;
    if (seen.has(value)) return seen.get(value);
    const result: Record<string, unknown> | unknown[] = Array.isArray(value)
      ? []
      : {};
    seen.set(value, result);
    for (const [key, nested] of Object.entries(value))
      Object.defineProperty(result, key, {
        value: copy(nested, key),
        writable: true,
        enumerable: true,
        configurable: true,
      });
    return result;
  };
  return copy(value) as T;
}

/** Reuse unchanged branches so history retains only data changed by an edit. */
export function shareDocument<T>(previous: T, next: T): T {
  if (previous === next) return previous;
  if (
    !previous ||
    !next ||
    typeof previous !== "object" ||
    typeof next !== "object" ||
    Array.isArray(previous) !== Array.isArray(next)
  )
    return next;
  const a = previous as Record<string, unknown>,
    b = next as Record<string, unknown>;
  const array = Array.isArray(next);
  const keys = Object.keys(b).filter((key) => array || b[key] !== undefined);
  let same =
    keys.length ===
      Object.keys(a).filter((key) => array || a[key] !== undefined).length &&
    (!array || (previous as unknown[]).length === (next as unknown[]).length);
  for (const key of keys) {
    const value = shareDocument(a[key], b[key]);
    if (value !== b[key])
      Object.defineProperty(b, key, {
        value,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    if (value !== a[key] || !(key in a)) same = false;
  }
  return same ? previous : next;
}

/** Approximate retained JS payload, counting shared objects and strings once. */
export function retainedBytes(values: unknown[]): number {
  const objects = new Set<object>(),
    strings = new Set<string>();
  const size = (v: unknown): number => {
    if (typeof v === "string") {
      if (strings.has(v)) return 0;
      strings.add(v);
      return v.length * 2;
    }
    if (!v || typeof v !== "object") return 8;
    if (objects.has(v)) return 0;
    objects.add(v);
    return (
      32 +
      Object.entries(v).reduce(
        (n, [key, value]) => n + key.length * 2 + 8 + size(value),
        0,
      )
    );
  };
  return size(values);
}
