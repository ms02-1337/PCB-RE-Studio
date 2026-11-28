/** Project documents contain JSON values. Shared immutable branches need no walk. */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (
    a === null ||
    b === null ||
    typeof a !== "object" ||
    typeof b !== "object"
  )
    return false;
  if (Array.isArray(a) || Array.isArray(b))
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((value, i) => jsonEqual(value, b[i]))
    );
  const first = a as Record<string, unknown>,
    second = b as Record<string, unknown>;
  const keys = Object.keys(first).filter((key) => first[key] !== undefined);
  return (
    keys.length ===
      Object.keys(second).filter((key) => second[key] !== undefined).length &&
    keys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(second, key) &&
        jsonEqual(first[key], second[key]),
    )
  );
}
