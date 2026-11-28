import { ActionIcon } from "../ActionIcon";
// Component list modal (existing overlay pattern): a read-only inventory of
// every component placed in the Board mapping. The header bar carries the
// tab filter, the optional-columns picker and the Show images toggle, so the
// table keeps the full modal height. Rows sort per column (asc → desc →
// document order) with draggable column widths; the images column pages
// through a component's photos with ‹ › steppers. Clicking a refdes closes
// the modal and frames that component on its mapping tab.

import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import type { JSX } from "solid-js";
import type { Component, ComponentStatus, ComponentType, ProjectDoc } from "./projectDoc";
import { UNASSIGNED_TYPE_ID } from "./projectDoc";
import type { PlacementStore } from "./store";
import { assetRead } from "../../bridge/project";
import { ImageViewer } from "./ComponentPhoto";
import { bbox } from "./geometry";
import { fitBounds } from "./view";

type SortDirection = "asc" | "desc";

type TextColumnKey =
  | "refdes"
  | "typeDescription"
  | "partNumber"
  | "value"
  | "marking"
  | "pkg"
  | "manufacturer"
  | "notes"
  | "description"
  | "datasheetUrl";

type ColumnKey =
  | "refdes"
  | "type"
  | "typeDescription"
  | "partNumber"
  | "value"
  | "marking"
  | "pkg"
  | "manufacturer"
  | "status"
  | "images"
  | "tab"
  | "notes"
  | "description"
  | "datasheetUrl";

interface ColumnDef {
  key: ColumnKey;
  label: string;
}

/** Always-visible columns, in display order. */
const BASE_COLUMNS: ColumnDef[] = [
  { key: "refdes", label: "Refdes" },
  { key: "type", label: "Type" },
  { key: "typeDescription", label: "Type description" },
  { key: "partNumber", label: "Part number" },
  { key: "value", label: "Value" },
  { key: "marking", label: "Marking" },
  { key: "pkg", label: "Package" },
  { key: "manufacturer", label: "Manufacturer" },
  { key: "status", label: "Status" },
  { key: "images", label: "Images" },
  { key: "tab", label: "Tab" },
];

/** Columns the user adds through the Columns popover; hidden by default. */
const OPTIONAL_COLUMNS: ColumnDef[] = [
  { key: "notes", label: "Notes" },
  { key: "description", label: "Description" },
  { key: "datasheetUrl", label: "Datasheet URL" },
];

/** Initial px widths for table-layout: fixed; the LAST visible column is
 * auto-sized and absorbs whatever space the resized columns leave. */
const DEFAULT_WIDTHS: Record<ColumnKey, number> = {
  refdes: 96,
  type: 124,
  typeDescription: 160,
  partNumber: 128,
  value: 88,
  marking: 108,
  pkg: 96,
  manufacturer: 124,
  status: 96,
  images: 224,
  tab: 116,
  notes: 232,
  description: 280,
  datasheetUrl: 280,
};

const MIN_COLUMN_WIDTH = 48;
const MAX_COLUMN_WIDTH = 560;
const COLUMN_KEY_STEP = 16;

const TEXT_COLUMNS: ReadonlySet<TextColumnKey> = new Set<TextColumnKey>([
  "refdes",
  "typeDescription",
  "partNumber",
  "value",
  "marking",
  "pkg",
  "manufacturer",
  "notes",
  "description",
  "datasheetUrl",
]);

/** Refdes, Status and Images carry short tags/badges rather than prose:
 * their header labels and cells center instead of left-aligning. */
const CENTER_COLUMNS: ReadonlySet<ColumnKey> = new Set<ColumnKey>([
  "refdes",
  "status",
  "images",
]);

const STATUS_LABEL: Record<ComponentStatus, string> = {
  unknown: "Unknown",
  identified: "Identified",
  verified: "Verified",
};

const STATUS_ORDER: Record<ComponentStatus, number> = {
  unknown: 0,
  identified: 1,
  verified: 2,
};

/** Only http(s) URLs become anchors (same rule as the HTML export). */
function isHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

function typeOf(doc: ProjectDoc, id: string): ComponentType {
  return (
    doc.types.find((type) => type.id === id) ?? {
      id: UNASSIGNED_TYPE_ID,
      name: "Unassigned",
      color: "#8a8a8a",
      prefix: "X",
    }
  );
}

function photoHashes(component: Component): string[] {
  return [...new Set(component.imageHashes ?? (component.imageHash ? [component.imageHash] : []))];
}

/** One table row: the component plus the derived values columns sort by. */
interface Row {
  component: Component;
  type: ComponentType;
  tabName: string;
  images: string[];
  /** Document order; the stable tie-break for every sort. */
  index: number;
}

function isTextColumn(column: ColumnKey): column is TextColumnKey {
  return TEXT_COLUMNS.has(column as TextColumnKey);
}

function textValue(row: Row, column: TextColumnKey): string {
  return row.component[column] ?? "";
}

/** Raw comparison for one column; direction is applied by the caller. */
function compareCore(column: ColumnKey, a: Row, b: Row): number {
  switch (column) {
    case "refdes":
      return a.component.refdes.localeCompare(b.component.refdes, undefined, {
        numeric: true,
        sensitivity: "base",
      });
    case "type":
      return a.type.name.localeCompare(b.type.name, undefined, { sensitivity: "base" });
    case "status":
      return STATUS_ORDER[a.component.status] - STATUS_ORDER[b.component.status];
    case "images":
      return a.images.length - b.images.length;
    case "tab":
      return a.tabName.localeCompare(b.tabName, undefined, { sensitivity: "base" });
    default:
      return textValue(a, column as TextColumnKey).localeCompare(
        textValue(b, column as TextColumnKey),
        undefined,
        {
          sensitivity: "base",
        },
      );
  }
}

function compareRows(column: ColumnKey, direction: SortDirection, a: Row, b: Row): number {
  // Empty text cells always sink to the bottom, independent of direction.
  if (isTextColumn(column)) {
    const emptiness = Number(!textValue(a, column)) - Number(!textValue(b, column));
    if (emptiness !== 0) return emptiness;
  }
  const raw = compareCore(column, a, b);
  const directed = direction === "desc" ? -raw : raw;
  return directed !== 0 ? directed : a.index - b.index;
}

/**
 * Checkbox popover behind a header button (tab filter / optional columns).
 * Outside pointerdown and Escape close it; Escape stops propagating so the
 * host modal survives. Focus moves to the first control on open.
 */
function FilterPopover(props: {
  label: string;
  title: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: JSX.Element;
}) {
  let invoker: HTMLButtonElement | undefined;
  let panel: HTMLDivElement | undefined;
  onMount(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!props.open) return;
      const target = event.target as Node;
      if (invoker && panel && !invoker.contains(target) && !panel.contains(target)) {
        props.onOpenChange(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    onCleanup(() => window.removeEventListener("pointerdown", onPointerDown, true));
  });
  return (
    <span class="pl-cl-pop-anchor">
      <button
        ref={invoker}
        aria-haspopup="true"
        aria-expanded={props.open}
        title={props.title}
        onClick={() => props.onOpenChange(!props.open)}
      >
        <ActionIcon name="Chevron" />
        {props.label}
      </button>
      <Show when={props.open}>
        <div
          class="pl-cl-pop"
          role="group"
          aria-label={props.title}
          ref={(element) => {
            panel = element;
            element.querySelector<HTMLElement>("input, button")?.focus();
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              props.onOpenChange(false);
              invoker?.focus();
            }
          }}
        >
          {props.children}
        </div>
      </Show>
    </span>
  );
}

export function ComponentList(props: { store: PlacementStore; onClose: () => void }) {
  const store = props.store;
  const [sortColumn, setSortColumn] = createSignal<ColumnKey | null>(null);
  const [sortDir, setSortDir] = createSignal<SortDirection | null>(null);
  /** Column filters: revealed by the Filters toggle. Hiding the strip keeps
   * the filters applying; the toggle label advertises the active count. */
  const [filtersOn, setFiltersOn] = createSignal(false);
  const [colFilters, setColFilters] = createSignal<Partial<Record<ColumnKey, string>>>({});
  const [showImages, setShowImages] = createSignal(false);
  const [optionalVisible, setOptionalVisible] = createSignal<ReadonlySet<string>>(new Set());
  /** null = every mapping tab; otherwise only the listed tab ids. */
  const [tabFilter, setTabFilter] = createSignal<ReadonlySet<string> | null>(null);
  const [tabsOpen, setTabsOpen] = createSignal(false);
  const [columnsOpen, setColumnsOpen] = createSignal(false);
  const [viewer, setViewer] = createSignal<{ url: string; alt: string } | null>(null);
  /** User-resized column widths, keyed by column (defaults fill the rest). */
  const [colWidths, setColWidths] = createSignal<Readonly<Partial<Record<ColumnKey, number>>>>({});
  /** Per-component photo page (images column stepper), keyed by component id. */
  const [photoIndex, setPhotoIndex] = createSignal<ReadonlyMap<string, number>>(new Map());
  let restoreFocus: HTMLElement | null = null;
  let dialog: HTMLElement | undefined;

  // Command-palette pattern: remember the invoking element, move focus into
  // the dialog, restore on close if it is still in the document.
  onMount(() => {
    restoreFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog?.querySelector<HTMLElement>("button")?.focus();
  });

  const close = () => {
    props.onClose();
    if (restoreFocus?.isConnected) restoreFocus.focus();
  };

  // Object URLs are modal-scoped: each unique hash loads once (deduplicated
  // across rows and photo pages), is shared by every row referencing it, and
  // is revoked as a batch when the modal unmounts. `imageTick` notifies cells
  // that a pending hash resolved (or failed).
  const imageUrls = new Map<string, string>();
  const imageFailed = new Set<string>();
  const [imageTick, setImageTick] = createSignal(0);
  let disposed = false;
  const ensureImage = async (hash: string) => {
    if (imageUrls.has(hash) || imageFailed.has(hash)) return;
    try {
      const bytes = await assetRead(hash);
      if (disposed) return;
      imageUrls.set(hash, URL.createObjectURL(new Blob([bytes])));
    } catch {
      if (disposed) return;
      imageFailed.add(hash);
    }
    setImageTick((tick) => tick + 1);
  };
  onCleanup(() => {
    disposed = true;
    for (const url of imageUrls.values()) URL.revokeObjectURL(url);
  });

  const thumbUrl = (hash: string | undefined): string | undefined => {
    imageTick();
    return hash ? imageUrls.get(hash) : undefined;
  };
  const thumbFailed = (hash: string | undefined): boolean => {
    imageTick();
    return Boolean(hash) && imageFailed.has(hash!);
  };

  const tabs = () => store.mappingTabs();
  const isTabSelected = (id: string) => !tabFilter() || tabFilter()!.has(id);
  const toggleTab = (id: string) => {
    const next = new Set(tabFilter() ?? tabs().map((tab) => tab.id));
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setTabFilter(next);
  };
  const tabsLabel = () => {
    const filter = tabFilter();
    if (!filter) return `Tabs: all (${tabs().length})`;
    const count = tabs().filter((tab) => filter.has(tab.id)).length;
    return `Tabs: ${count}/${tabs().length}`;
  };

  const toggleOptional = (key: string) => {
    const next = new Set(optionalVisible());
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setOptionalVisible(next);
  };
  const visibleColumns = createMemo(() => {
    const visible = optionalVisible();
    return [...BASE_COLUMNS, ...OPTIONAL_COLUMNS.filter((column) => visible.has(column.key))];
  });

  const rows = createMemo(() => {
    const current = store.doc();
    if (!current) return [] as Row[];
    const filter = tabFilter();
    const names = new Map(tabs().map((tab) => [tab.id, tab.name]));
    return current.components
      .map((component, index) => ({ component, index }))
      .filter(({ component }) => {
        const tabId = component.mappingTabId ?? "";
        return names.has(tabId) && (!filter || filter.has(tabId));
      })
      .map(({ component, index }) => ({
        component,
        type: typeOf(current, component.typeId),
        tabName: names.get(component.mappingTabId ?? "") ?? "",
        images: photoHashes(component),
        index,
      }));
  });

  /** The text a column filter matches against: the value the cell shows
   * (type name, status label, photo count, tab name, or the raw field). */
  const filterText = (row: Row, column: ColumnKey): string => {
    switch (column) {
      case "type":
        return row.type.name;
      case "status":
        return STATUS_LABEL[row.component.status];
      case "images":
        return String(row.images.length);
      case "tab":
        return row.tabName;
      default:
        return isTextColumn(column) ? textValue(row, column as TextColumnKey) : "";
    }
  };

  /** Tab-filtered rows narrowed by the active column filters: every
   * non-empty filter must match as a case-insensitive substring (AND). */
  const filteredRows = createMemo(() => {
    const active = Object.entries(colFilters()).filter(([, text]) => text.trim());
    if (active.length === 0) return rows();
    return rows().filter((row) =>
      active.every(([column, text]) =>
        filterText(row, column as ColumnKey).toLowerCase().includes(text.trim().toLowerCase()),
      ),
    );
  });

  /** How many columns currently filter, for the Filters toggle label. */
  const activeFilterCount = () =>
    Object.values(colFilters()).filter((text) => text.trim()).length;

  const sortedRows = createMemo(() => {
    const column = sortColumn();
    const direction = sortDir();
    if (!column || !direction) return filteredRows();
    return [...filteredRows()].sort((a, b) => compareRows(column, direction, a, b));
  });

  // Only the photo each row currently PAGES to is displayed, so only those
  // load; stepping to another page requests its hash on demand.
  createEffect(() => {
    if (!showImages()) return;
    for (const row of sortedRows()) {
      const hash = row.images[currentPhoto(row)];
      if (hash) void ensureImage(hash);
    }
  });

  /** Header click cycles asc → desc → back to document order. */
  const toggleSort = (column: ColumnKey) => {
    if (sortColumn() !== column) {
      setSortColumn(column);
      setSortDir("asc");
    } else if (sortDir() === "asc") {
      setSortDir("desc");
    } else {
      setSortColumn(null);
      setSortDir(null);
    }
  };

  // ---- Column resizing: one drag separator per header except the last
  // visible column (auto-sized, it absorbs the space the others release).
  const colWidth = (column: ColumnKey) => colWidths()[column] ?? DEFAULT_WIDTHS[column];
  const setWidth = (column: ColumnKey, width: number) =>
    setColWidths({
      ...colWidths(),
      [column]: Math.max(MIN_COLUMN_WIDTH, Math.min(MAX_COLUMN_WIDTH, Math.round(width))),
    });
  let resizing: { column: ColumnKey; startX: number; startWidth: number } | null = null;

  // ---- Photo paging in the images column (wraps around).
  const currentPhoto = (row: Row): number => {
    const index = photoIndex().get(row.component.id) ?? 0;
    return Math.min(Math.max(index, 0), Math.max(row.images.length - 1, 0));
  };
  const stepPhoto = (row: Row, delta: number) => {
    const count = row.images.length;
    if (count < 2) return;
    const next = (currentPhoto(row) + delta + count) % count;
    setPhotoIndex(new Map(photoIndex()).set(row.component.id, next));
  };

  /** Hide the modal, then select and frame the component on its mapping tab. */
  const reveal = (row: Row) => {
    close();
    const tabId = row.component.mappingTabId;
    if (!tabId) return;
    store.activateMappingTab(tabId);
    store.setSelectedId(row.component.id);
    // The newly activated tab's canvas may still be hidden on this tick;
    // frame the marking once it reports a real viewport (same pattern as the
    // App-level issue reveals).
    requestAnimationFrame(() => {
      const size = store.viewport();
      if (size.width > 0) {
        store.setView(fitBounds(size, bbox(row.component.shape), store.view().orientation, 4));
      }
    });
  };

  const emptyMessage = () => {
    if (tabs().length === 0) return "No mapping tabs yet - add an image first.";
    const filter = tabFilter();
    if (filter && !tabs().some((tab) => filter.has(tab.id))) return "No mapping tabs selected.";
    return "No components placed in the selected tabs yet.";
  };

  const textCell = (value: string | undefined) => (
    <td>{value ? <span class="pl-cl-ellip" title={value}>{value}</span> : <span class="muted">-</span>}</td>
  );

  const urlCell = (url: string | undefined) => {
    if (!url) return <td><span class="muted">-</span></td>;
    if (isHttpUrl(url)) {
      return (
        <td>
          <a class="pl-cl-ellip" href={url} target="_blank" rel="noreferrer" title={url}>{url}</a>
        </td>
      );
    }
    return <td><span class="pl-cl-ellip" title={url}>{url}</span></td>;
  };

  const imagesCell = (row: Row) => {
    const count = row.images.length;
    const hash = () => row.images[currentPhoto(row)] ?? row.images[0];
    // Branching must stay reactive (a plain if here would freeze the cell in
    // whatever state the row was created with), hence the nested Shows.
    return (
      <td class="pl-cl-images" classList={{ "pl-cl-center": true }}>
        <Show when={count > 0} fallback={<span class="muted">-</span>}>
          <Show
            when={showImages()}
            fallback={
              <span class="pl-cl-badge" title={`${count} photo${count === 1 ? "" : "s"}`}>{count}</span>
            }
          >
            <span class="pl-cl-thumb">
              <Show when={count > 1}>
                <button
                  class="pl-cl-step"
                  aria-label={`Previous image for ${row.component.refdes}`}
                  title="Previous image"
                  onClick={() => stepPhoto(row, -1)}
                ><ActionIcon name="Chevron left" /></button>
              </Show>
              <Show
                when={thumbUrl(hash())}
                fallback={
                  <Show
                    when={thumbFailed(hash())}
                    fallback={<span class="muted" title="Loading image…">…</span>}
                  >
                    <span class="muted" title="Image could not be loaded"><ActionIcon name="Close" /></span>
                  </Show>
                }
                keyed
              >
                {(url) => (
                  <button
                    class="pl-cl-thumb-open"
                    aria-label={`Open image for ${row.component.refdes}`}
                    title="Open the image viewer"
                    onClick={() => setViewer({ url, alt: `Image for ${row.component.refdes}` })}
                  >
                    <img src={url} alt="" />
                  </button>
                )}
              </Show>
              <Show when={count > 1}>
                <button
                  class="pl-cl-step"
                  aria-label={`Next image for ${row.component.refdes}`}
                  title="Next image"
                  onClick={() => stepPhoto(row, 1)}
                ><ActionIcon name="Chevron right" /></button>
                <span class="pl-cl-badge" title={`Image ${currentPhoto(row) + 1} of ${count}`}>
                  {currentPhoto(row) + 1}/{count}
                </span>
              </Show>
            </span>
          </Show>
        </Show>
      </td>
    );
  };

  const cell = (row: Row, column: ColumnKey): JSX.Element => {
    const component = row.component;
    switch (column) {
      case "refdes":
        return (
          <td classList={{ "pl-cl-center": true }}>
            <Show when={component.refdes} fallback={<span class="muted">-</span>}>
              <button
                class="pl-cl-refdes"
                title={`Show ${component.refdes} on the canvas`}
                onClick={() => reveal(row)}
              >
                <span class="pl-cl-ellip">{component.refdes}</span>
              </button>
            </Show>
          </td>
        );
      case "type":
        return (
          <td>
            <span class="pl-cl-type">
              <span class="pl-chip-dot" style={{ background: row.type.color }} aria-hidden="true" />
              <span class="pl-cl-ellip">{row.type.name}</span>
            </span>
          </td>
        );
      case "status":
        return <td classList={{ "pl-cl-center": true }}>{STATUS_LABEL[component.status]}</td>;
      case "images":
        return imagesCell(row);
      case "tab":
        return <td><span class="pl-cl-ellip" title={row.tabName}>{row.tabName}</span></td>;
      case "datasheetUrl":
        return urlCell(component.datasheetUrl);
      default:
        return textCell(component[column as TextColumnKey]);
    }
  };

  return (
    <div
      class="overlay overlay--center"
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <section
        ref={dialog}
        class="palette component-list"
        role="dialog"
        aria-modal="true"
        aria-label="Component list"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            // An open popover closes first; the modal survives one Escape.
            if (tabsOpen() || columnsOpen()) {
              setTabsOpen(false);
              setColumnsOpen(false);
              // The popover had focus; its unmount dropped focus to <body>.
              if (!dialog?.contains(document.activeElement)) {
                dialog?.querySelector<HTMLElement>("button")?.focus();
              }
              return;
            }
            close();
            return;
          }
          if (event.key !== "Tab") return;
          const items = Array.from(
            event.currentTarget.querySelectorAll<HTMLElement>("input,button,select"),
          );
          const first = items[0];
          const last = items[items.length - 1];
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last?.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first?.focus();
          }
        }}
      >
        {/* Title and controls share one bar so the table keeps the height. */}
        <header class="type-dialog-header pl-cl-header">
          <h2>Component list ({filteredRows().length})</h2>
          <div class="pl-cl-controls">
            <FilterPopover label={tabsLabel()} title="Filter by mapping tab" open={tabsOpen()} onOpenChange={setTabsOpen}>
              <For each={tabs()}>
                {(tab) => (
                  <label class="pl-cl-check">
                    <input
                      type="checkbox"
                      checked={isTabSelected(tab.id)}
                      onChange={() => toggleTab(tab.id)}
                    />
                    <span class="pl-cl-ellip">{tab.name}</span>
                  </label>
                )}
              </For>
            </FilterPopover>
            <FilterPopover label="Columns" title="Optional columns" open={columnsOpen()} onOpenChange={setColumnsOpen}>
              <For each={OPTIONAL_COLUMNS}>
                {(column) => (
                  <label class="pl-cl-check">
                    <input
                      type="checkbox"
                      checked={optionalVisible().has(column.key)}
                      onChange={() => toggleOptional(column.key)}
                    />
                    <span>{column.label}</span>
                  </label>
                )}
              </For>
            </FilterPopover>
            <button
              aria-pressed={filtersOn()}
              title={filtersOn() ? "Hide the per-column filter inputs" : "Show a filter input under each column"}
              onClick={() => setFiltersOn(!filtersOn())}
            >
              <ActionIcon name="Filter" />
              {activeFilterCount() > 0 ? `Filters (${activeFilterCount()})` : "Filters"}
            </button>
            <button
              class="pl-cl-images-toggle"
              aria-pressed={showImages()}
              title={
                showImages()
                  ? "Hide component photos"
                  : "Show each component's photos (page through them in the row)"
              }
              onClick={() => setShowImages(!showImages())}
            >
              <ActionIcon name={showImages() ? "Hide" : "View"} />
              {showImages() ? "Hide images" : "Show images"}
            </button>
          </div>
        </header>
        <div class="type-dialog-content pl-cl-body">
          {/* Components exist: keep the table (and its per-column filter
           * strip) mounted even when the filters match nothing, so a
           * no-match state is corrected where it was typed. */}
          <Show when={rows().length} fallback={<p class="muted pl-cl-empty">{emptyMessage()}</p>}>
            <table class="pl-cl-table">
              {/* Fixed layout: the colgroup widths are what the resize
               * separators edit; the last column stays auto. */}
              <colgroup>
                <For each={visibleColumns()}>
                  {(column, index) => (
                    <Show when={index() < visibleColumns().length - 1} fallback={<col />}>
                      <col style={{ width: `${colWidth(column.key)}px` }} />
                    </Show>
                  )}
                </For>
              </colgroup>
              <thead>
                <tr>
                  <For each={visibleColumns()}>
                    {(column, index) => (
                      <th
                        scope="col"
                        classList={{ "pl-cl-center": CENTER_COLUMNS.has(column.key) }}
                        /* Explicit name: the resize separator inside would
                           otherwise pollute the computed columnheader name. */
                        aria-label={column.label}
                        aria-sort={
                          sortColumn() === column.key
                            ? sortDir() === "asc"
                              ? "ascending"
                              : "descending"
                            : "none"
                        }
                      >
                        <button onClick={() => toggleSort(column.key)} title={`Sort by ${column.label}`}>
                          <span class="pl-cl-ellip">{column.label}</span>
                          <Show when={sortColumn() === column.key}>
                            <ActionIcon name={sortDir() === "asc" ? "Chevron up" : "Chevron"} />
                          </Show>
                        </button>
                        {/* Per-column filter: a thin strip under the sort
                           label, inside the sticky header cell so it stays
                           aligned with its column and pinned while rows
                           scroll. Escape clears just this filter. */}
                        <Show when={filtersOn()}>
                          <input
                            class="pl-cl-filter"
                            type="text"
                            placeholder="Filter"
                            aria-label={`Filter ${column.label}`}
                            title={`Filter by ${column.label}`}
                            value={colFilters()[column.key] ?? ""}
                            onInput={(event) =>
                              setColFilters({
                                ...colFilters(),
                                [column.key]: event.currentTarget.value,
                              })
                            }
                            onKeyDown={(event) => {
                              if (event.key === "Escape" && event.currentTarget.value) {
                                event.stopPropagation();
                                setColFilters({
                                  ...colFilters(),
                                  [column.key]: "",
                                });
                              }
                            }}
                          />
                        </Show>
                        <Show when={index() < visibleColumns().length - 1}>
                          <span
                            class="pl-cl-resize"
                            role="separator"
                            aria-orientation="vertical"
                            aria-label={`Resize ${column.label} column`}
                            aria-valuemin={MIN_COLUMN_WIDTH}
                            aria-valuemax={MAX_COLUMN_WIDTH}
                            aria-valuenow={colWidth(column.key)}
                            tabIndex={0}
                            title={`Drag or use arrow keys to resize ${column.label}`}
                            onPointerDown={(event) => {
                              if (event.button !== 0) return;
                              event.preventDefault();
                              resizing = {
                                column: column.key,
                                startX: event.clientX,
                                startWidth: colWidth(column.key),
                              };
                              event.currentTarget.setPointerCapture(event.pointerId);
                            }}
                            onPointerMove={(event) => {
                              if (!resizing) return;
                              setWidth(resizing.column, resizing.startWidth + event.clientX - resizing.startX);
                            }}
                            onPointerUp={(event) => {
                              resizing = null;
                              if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                                event.currentTarget.releasePointerCapture(event.pointerId);
                              }
                            }}
                            onPointerCancel={() => { resizing = null; }}
                            onLostPointerCapture={() => { resizing = null; }}
                            onKeyDown={(event) => {
                              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                              event.preventDefault();
                              setWidth(
                                column.key,
                                colWidth(column.key) + (event.key === "ArrowLeft" ? -COLUMN_KEY_STEP : COLUMN_KEY_STEP),
                              );
                            }}
                          />
                        </Show>
                      </th>
                    )}
                  </For>
                </tr>
              </thead>
              <tbody>
                <Show
                  when={filteredRows().length}
                  fallback={
                    <tr class="pl-cl-nomatch">
                      <td colspan={visibleColumns().length}>No components match the column filters.</td>
                    </tr>
                  }
                >
                  <For each={sortedRows()}>
                    {(row) => (
                      <tr classList={{ "is-expanded": showImages() && row.images.length > 0 }}>
                        <For each={visibleColumns()}>{(column) => cell(row, column.key)}</For>
                      </tr>
                    )}
                  </For>
                </Show>
              </tbody>
            </table>
          </Show>
        </div>
        <footer class="type-dialog-footer">
          <button class="type-close" onClick={close}><ActionIcon name="Close" />
            Close
          </button>
        </footer>
      </section>
      {/* The viewer is a sibling of (not inside) the modal section, so its
       * Escape/Tab handling never reaches the modal's own focus trap. */}
      <Show when={viewer()} keyed>
        {(current) => <ImageViewer url={current.url} alt={current.alt} onClose={() => setViewer(null)} />}
      </Show>
    </div>
  );
}
