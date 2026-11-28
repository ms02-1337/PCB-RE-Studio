// Refdes generation: max numeric suffix per prefix project-wide; gaps are
// never refilled; derived values are never stored.

import type { Component } from "./projectDoc";

export function refdesNumber(prefix: string, refdes: string): number | null {
  const match = new RegExp(`^${escapePrefix(prefix)}(\\d+)$`).exec(refdes);
  return match ? Number.parseInt(match[1], 10) : null;
}

function escapePrefix(prefix: string): string {
  return prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function nextRefdes(
  prefix: string,
  components: Pick<Component, "refdes">[],
): string {
  let max = 0;
  for (const component of components) {
    const number = refdesNumber(prefix, component.refdes);
    if (number !== null && number > max) max = number;
  }
  return `${prefix}${max + 1}`;
}

/** Refdes values used more than once within a single mapping tab; flagged
 * inline and rejected on save. Markings are scoped per photo tab, so the
 * same ID on two tabs is one part seen in two photographs, not a conflict —
 * only two markings sharing an ID inside ONE tab collide. Blank values are
 * excluded: the backend validator counts duplicates only among non-empty
 * refdes and rejects blanks separately ("refdes must not be empty"), so each
 * rule reports exactly its own violation. */
export function duplicateRefdes(components: Pick<Component, "refdes" | "mappingTabId">[]): Set<string> {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const component of components) {
    if (!component.refdes.trim()) continue;
    const key = `${component.mappingTabId ?? ""}\u0000${component.refdes}`;
    if (seen.has(key)) duplicates.add(component.refdes);
    seen.add(key);
  }
  return duplicates;
}

export function refdesIsDuplicated(
  components: Pick<Component, "refdes" | "mappingTabId">[],
  refdes: string,
): boolean {
  return duplicateRefdes(components).has(refdes);
}
