import { batch, createMemo, createSignal, Show } from "solid-js";
import type { LibrarySearchOptions } from "../../bridge/kicad";

/** Sort fields shared by the saved view and the library browsers; "added"
 *  (date the component was saved to the local library) applies to the saved
 *  view only — the KiCad library has no such date. */
export type LibrarySortField = "name" | "pins" | "added";

export function parsePinCount(value: string): number | undefined | null {
  if (!value.trim()) return undefined;
  const count = Number(value);
  return Number.isSafeInteger(count) && count >= 0 ? count : null;
}

export function createLibraryFilters(resetPage: () => void) {
  const [pins, setPins] = createSignal("");
  const [sortBy, setSortBy] = createSignal<LibrarySortField>("name");
  const [sortDirection, setDirection] = createSignal<"asc" | "desc">("asc");
  const count = createMemo(() => parsePinCount(pins()));
  const options = createMemo<LibrarySearchOptions>(() => {
    // Remote KiCad search has no "added" sort, so it falls back to a name sort.
    const field = sortBy();
    return {
      pinCount: count() ?? undefined,
      sortBy: field === "added" ? "name" : field,
      sortDirection: sortDirection(),
    };
  });
  const changeSort = (field: LibrarySortField, direction: "asc" | "desc") => batch(() => {
    resetPage(); setSortBy(field); setDirection(direction);
  });
  return {
    pins, sortBy, sortDirection, options, invalid: () => count() === null,
    setPins: (value: string) => batch(() => { resetPage(); setPins(value); }),
    changeSort,
    toggleSort: (field: LibrarySortField) => changeSort(field, sortBy() === field && sortDirection() === "asc" ? "desc" : "asc"),
  };
}
export type LibraryFilters = ReturnType<typeof createLibraryFilters>;

export function LibraryFilterControls(props: { filters: LibraryFilters; prefix?: string; fields?: readonly LibrarySortField[] }) {
  const scope = () => props.prefix ? ` ${props.prefix}` : "";
  const fields = () => props.fields ?? ["name", "pins"];
  return <>
    <label class="component-pin-filter">Pins
      <input type="number" min="0" max={Number.MAX_SAFE_INTEGER} step="1" placeholder="Any"
        aria-label={`Filter${scope()} by pin count`} aria-invalid={props.filters.invalid()}
        title="Exact number of distinct electrical pins; leave blank for any count. Unknown counts require a library rescan."
        value={props.filters.pins()} onInput={e => props.filters.setPins(e.currentTarget.value)} />
    </label>
    <label>Sort
      <select aria-label={`Sort${scope()} library`} value={`${props.filters.sortBy()}-${props.filters.sortDirection()}`}
        onChange={e => {
          const [field,direction] = e.currentTarget.value.split("-");
          if (fields().includes(field as LibrarySortField) && (direction === "asc" || direction === "desc")) props.filters.changeSort(field as LibrarySortField,direction);
        }}>
        <option value="name-asc">Name: A–Z</option><option value="name-desc">Name: Z–A</option>
        <option value="pins-asc">Pins: low to high</option><option value="pins-desc">Pins: high to low</option>
        <Show when={fields().includes("added")}><option value="added-asc">Added: oldest first</option><option value="added-desc">Added: newest first</option></Show>
      </select>
    </label>
    <Show when={props.filters.invalid()}><span class="component-filter-error" role="alert">Enter a non-negative whole number of pins.</span></Show>
  </>;
}

export function LibrarySortHeader(props: { filters: LibraryFilters; field: LibrarySortField; class?: string }) {
  const active = () => props.filters.sortBy() === props.field;
  const label = () => props.field === "pins" ? "Pins" : props.field === "added" ? "Added" : "Name";
  const description = () => props.field === "pins" ? "pin count" : props.field === "added" ? "date added" : "name";
  return <th class={props.class} aria-sort={active() ? (props.filters.sortDirection() === "asc" ? "ascending" : "descending") : "none"}>
    <button class="component-sort-header" onClick={() => props.filters.toggleSort(props.field)} title={`Sort by ${description()}`}>
      {label()}<Show when={active()}><span aria-hidden="true">{props.filters.sortDirection() === "asc" ? " ↑" : " ↓"}</span></Show>
    </button>
  </th>;
}

export interface LibraryRow { name: string; id: string; pinCount: number; createdAt?: number }
export interface LibrarySortOptions { sortBy: LibrarySortField; sortDirection: "asc" | "desc" }

export function compareLibraryRows(a: LibraryRow, b: LibraryRow, options: LibrarySortOptions): number {
  const primary = options.sortBy === "pins" ? a.pinCount - b.pinCount
    : options.sortBy === "added" ? (a.createdAt ?? 0) - (b.createdAt ?? 0)
    : a.name.localeCompare(b.name);
  return primary * (options.sortDirection === "desc" ? -1 : 1) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
}
