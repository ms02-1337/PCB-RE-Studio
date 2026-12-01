import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { ActionIcon } from "../ActionIcon";
import { layerLabel, type CopperNet, type VisualPcb } from "./model";
import type { NetElement } from "./copper";

const kindLabels = {
  pad: "Pad",
  trace: "Trace",
  via: "Via",
  zone: "Zone",
} as const;

type ElementSortField = "type" | "name" | "layer" | "comment";
type SortDir = "asc" | "desc";

/** The "elements in net" review modal shared by the Nets workspace tab and
 * the visual editor's nets sidebar: one row per pad/trace/via/zone with its
 * layer, optional comment and a jump-to-element action. Focus is trapped
 * inside; Escape and the backdrop dismiss it. */
export function NetElementsModal(props: {
  net: CopperNet;
  pcb: () => VisualPcb | undefined;
  elements: () => NetElement[];
  onClose: () => void;
  onGoTo: (element: NetElement) => void;
  /** Omit in read-only contexts: the comment column becomes plain text. */
  onEditComment?: (element: NetElement, comment: string) => void;
  onRenameNet?: (newName: string) => void;
}) {
  const [renameOpen, setRenameOpen] = createSignal(false);
  const [nameDraft, setNameDraft] = createSignal(props.net.name);
  const [renameError, setRenameError] = createSignal<string | null>(null);
  let renameBtn: HTMLButtonElement | undefined;
  let renameInput: HTMLInputElement | undefined;

  createEffect(() => {
    setNameDraft(props.net.name);
    setRenameError(null);
    setRenameOpen(false);
  });

  const openRenamePrompt = () => {
    setNameDraft(props.net.name);
    setRenameError(null);
    setRenameOpen(true);
    queueMicrotask(() => {
      renameInput?.focus();
      renameInput?.select();
    });
  };

  const closeRenamePrompt = () => {
    setRenameOpen(false);
    setRenameError(null);
    if (renameBtn?.isConnected) renameBtn.focus();
  };

  const commitRename = (val: string) => {
    const trimmed = val.trim();
    if (!trimmed) {
      setRenameError("A net name cannot be empty.");
      return;
    }
    if (trimmed === props.net.name) {
      closeRenamePrompt();
      return;
    }
    const duplicate = props.pcb()?.nets?.some(
      (n) =>
        n.id !== props.net.id &&
        n.name.toLowerCase() === trimmed.toLowerCase(),
    );
    if (duplicate) {
      setRenameError(`A net named "${trimmed}" already exists.`);
      return;
    }
    setRenameError(null);
    setNameDraft(trimmed);
    setRenameOpen(false);
    props.onRenameNet?.(trimmed);
    if (renameBtn?.isConnected) renameBtn.focus();
  };

  const layerName = (layerId?: string) => {
    const p = props.pcb();
    if (!layerId || !p?.layers) return "-";
    const idx = p.layers.indexOf(layerId);
    if (idx < 0) return layerId;
    return layerLabel(idx, p.layers.length);
  };

  const [sortField, setSortField] = createSignal<ElementSortField | null>(null);
  const [sortDir, setSortDir] = createSignal<SortDir>("asc");

  const toggleSort = (field: ElementSortField) => {
    if (sortField() === field) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortField(field);
      setSortDir("asc");
    }
  };

  const sortedElements = createMemo(() => {
    const list = [...props.elements()];
    const field = sortField();
    if (!field) return list;
    const sign = sortDir() === "asc" ? 1 : -1;
    return list.sort((a, b) => {
      if (field === "type") {
        return sign * kindLabels[a.kind].localeCompare(kindLabels[b.kind]);
      }
      if (field === "name") {
        return sign * a.name.localeCompare(b.name, undefined, { numeric: true });
      }
      if (field === "layer") {
        const lA = a.kind === "via" ? "All layers" : layerName(a.layerId);
        const lB = b.kind === "via" ? "All layers" : layerName(b.layerId);
        return sign * lA.localeCompare(lB);
      }
      if (field === "comment") {
        const cA = a.comment ?? "";
        const cB = b.comment ?? "";
        return sign * cA.localeCompare(cB);
      }
      return 0;
    });
  });

  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (renameOpen()) closeRenamePrompt();
        else props.onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    onCleanup(() => window.removeEventListener("keydown", onKey));
  });
  const [closeBtn, setCloseBtn] = createSignal<HTMLButtonElement | undefined>();
  onMount(() => closeBtn()?.focus());
  return (
    <>
    <div
      class="overlay overlay--center"
      onClick={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
    >
      <section
        class="palette type-manager ve-net-modal"
        role="dialog"
        aria-modal="true"
        aria-label={`Elements in net ${props.net.name}`}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            if (!renameOpen()) props.onClose();
            return;
          }
          if (e.key !== "Tab") return;
          const items = Array.from(
            e.currentTarget.querySelectorAll<HTMLElement>(
              "input:not([disabled]),button:not([disabled]),select:not([disabled])",
            ),
          );
          const first = items[0];
          const last = items[items.length - 1];
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last?.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first?.focus();
          }
        }}
      >
        <header class="type-dialog-header">
          <div class="ve-net-modal-title">
            <span
              class="ve-net-dot"
              style={{ background: props.net.color }}
              aria-hidden="true"
            />
            <h2>Elements in net {props.net.name}</h2>
            <span class="ve-net-count-pill">{props.elements().length}</span>
          </div>
          <Show when={props.onRenameNet}>
            <button
              ref={renameBtn}
              type="button"
              class="ve-net-modal-rename-btn"
              onClick={openRenamePrompt}
            >
              Rename net
            </button>
          </Show>
        </header>

        <div class="type-dialog-content">
          <Show
            when={props.elements().length > 0}
            fallback={<p class="muted">No elements assigned to this net.</p>}
          >
            <table
              class="ve-net-elements-table"
              aria-label="Net elements table"
            >
              <thead>
                <tr>
                  <th scope="col" class="col-el-type">
                    <button
                      type="button"
                      class="ve-table-sort-btn"
                      onClick={() => toggleSort("type")}
                      aria-label={`Sort by type ${sortField() === "type" ? sortDir() : ""}`}
                    >
                      Type {sortField() === "type" ? (sortDir() === "asc" ? "↑" : "↓") : ""}
                    </button>
                  </th>
                  <th scope="col" class="col-el-name">
                    <button
                      type="button"
                      class="ve-table-sort-btn"
                      onClick={() => toggleSort("name")}
                      aria-label={`Sort by element name ${sortField() === "name" ? sortDir() : ""}`}
                    >
                      Element name {sortField() === "name" ? (sortDir() === "asc" ? "↑" : "↓") : ""}
                    </button>
                  </th>
                  <th scope="col" class="col-el-layer">
                    <button
                      type="button"
                      class="ve-table-sort-btn"
                      onClick={() => toggleSort("layer")}
                      aria-label={`Sort by layer ${sortField() === "layer" ? sortDir() : ""}`}
                    >
                      Layer {sortField() === "layer" ? (sortDir() === "asc" ? "↑" : "↓") : ""}
                    </button>
                  </th>
                  <th scope="col" class="col-el-comment">
                    <button
                      type="button"
                      class="ve-table-sort-btn"
                      onClick={() => toggleSort("comment")}
                      aria-label={`Sort by comment ${sortField() === "comment" ? sortDir() : ""}`}
                    >
                      Comment {sortField() === "comment" ? (sortDir() === "asc" ? "↑" : "↓") : ""}
                    </button>
                  </th>
                  <th scope="col" class="col-el-actions">Actions</th>
                </tr>
              </thead>
              <tbody>
                <For each={sortedElements()}>
                  {(el) => (
                    <tr>
                      <td class="col-el-type">
                        <span class="ve-element-badge">
                          {kindLabels[el.kind]}
                        </span>
                      </td>
                      <td class="col-el-name">
                        <button
                          type="button"
                          class="ve-element-goto-link"
                          title="Click to view and highlight in Visual Editor"
                          onClick={() => props.onGoTo(el)}
                        >
                          {el.name}
                        </button>
                      </td>
                      <td class="col-el-layer muted">
                        {el.kind === "via" ? "All layers" : layerName(el.layerId)}
                      </td>
                      <td class="col-el-comment">
                        <Show
                          when={props.onEditComment}
                          fallback={
                            <span class="muted">{el.comment || "—"}</span>
                          }
                        >
                          {(save) => (
                            <input
                              type="text"
                              class="ve-element-comment"
                              placeholder="Add comment…"
                              aria-label={`Comment for ${el.name}`}
                              value={el.comment ?? ""}
                              onChange={(e) =>
                                save()(el, e.currentTarget.value)
                              }
                              onKeyDown={(e) => {
                                if (e.key === "Enter") e.currentTarget.blur();
                              }}
                            />
                          )}
                        </Show>
                      </td>
                      <td class="col-el-actions">
                        <button
                          type="button"
                          class="ve-element-action-btn"
                          title="Inspect in Visual Editor"
                          onClick={() => props.onGoTo(el)}
                        >
                          Show in editor →
                        </button>
                      </td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </Show>
        </div>

        <footer class="type-dialog-footer">
          <button
            type="button"
            class="type-close"
            ref={setCloseBtn}
            onClick={props.onClose}
          >
            <ActionIcon name="Close" />
            Close
          </button>
        </footer>
      </section>
    </div>
    <Show when={renameOpen()}>
      <div
        class="overlay overlay--center ve-net-rename-overlay"
        onClick={(e) => {
          if (e.target === e.currentTarget) closeRenamePrompt();
        }}
      >
        <section
          class="palette ve-value-dialog"
          role="dialog"
          aria-modal="true"
          aria-label={`Rename net ${props.net.name}`}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              closeRenamePrompt();
              return;
            }
            if (e.key !== "Tab") return;
            const items = Array.from(
              e.currentTarget.querySelectorAll<HTMLElement>(
                "input:not([disabled]),button:not([disabled])",
              ),
            );
            const first = items[0];
            const last = items[items.length - 1];
            if (e.shiftKey && document.activeElement === first) {
              e.preventDefault();
              last?.focus();
            } else if (!e.shiftKey && document.activeElement === last) {
              e.preventDefault();
              first?.focus();
            }
          }}
        >
          <header class="dialog-header">
            <h2>Rename net</h2>
          </header>
          <div class="dialog-content">
            <p class="ve-value-message">
              Enter a new name for <strong>{props.net.name}</strong>.
            </p>
            <label class="ve-value-field">
              <span>Net name</span>
              <input
                ref={renameInput}
                type="text"
                autocomplete="off"
                spellcheck={false}
                aria-label="New net name"
                value={nameDraft()}
                onInput={(e) => {
                  setNameDraft(e.currentTarget.value);
                  setRenameError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    commitRename(e.currentTarget.value);
                  }
                }}
              />
            </label>
            <Show when={renameError()}>
              <p role="alert" class="ve-value-error">
                {renameError()}
              </p>
            </Show>
          </div>
          <div class="dialog-actions">
            <button type="button" onClick={closeRenamePrompt}>
              Cancel
            </button>
            <button
              type="button"
              class="ve-value-confirm"
              onClick={() => commitRename(nameDraft())}
            >
              Confirm
            </button>
          </div>
        </section>
      </div>
    </Show>
    </>
  );
}
