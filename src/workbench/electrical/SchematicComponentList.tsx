import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  For,
  onMount,
  Show,
} from "solid-js";
import type { ComponentDefinition } from "../../bridge/kicad";
import type { PlacementStore } from "../placement/store";
import { layerLabel, type VisualPcb } from "../visual/model";
import { mergeNets } from "../visual/copper";
import { ComponentManager } from "./ComponentManager";
import {
  prepareComponentReplacement,
  replacementNetConflict,
} from "./componentReplacement";

type Editing = {
  pcb: VisualPcb;
  id: string;
  session: number;
  initial: ComponentDefinition;
};
type Plan = ReturnType<typeof prepareComponentReplacement>;
export function SchematicComponentList(props: {
  store: PlacementStore;
  onClose: () => void;
  onLocate?: (pcbId: string, id: string) => void;
}) {
  const [query, setQuery] = createSignal("");
  const [pcbFilter, setPcbFilter] = createSignal("");
  const [offset, setOffset] = createSignal(0);
  const [editing, setEditing] = createSignal<Editing>();
  const [pending, setPending] = createSignal<{ plan: Plan; nets: string[] }>();
  const [survivor, setSurvivor] = createSignal("");
  const [message, setMessage] = createSignal("");
  let list: HTMLElement | undefined;
  let search: HTMLInputElement | undefined;
  let mergeSelect: HTMLSelectElement | undefined;
  const rows = createMemo(() => {
    const q = query().trim().toLowerCase();
    return (props.store.visual.editor()?.pcbs ?? [])
      .filter((p) => !pcbFilter() || p.id === pcbFilter())
      .flatMap((pcb) =>
        (pcb.components ?? []).map((component) => ({ pcb, component })),
      )
      .filter(({ pcb, component: c }) =>
        [
          pcb.name,
          c.reference,
          c.value,
          c.partName,
          c.definition.name,
          c.definition.footprint.name,
          c.definition.symbol?.name ?? "Generic",
        ].some((text) => text.toLowerCase().includes(q)),
      )
      .sort(
        (a, b) =>
          a.pcb.name.localeCompare(b.pcb.name) ||
          a.component.reference.localeCompare(
            b.component.reference,
            undefined,
            { numeric: true },
          ),
      );
  });
  const pageRows = createMemo(() => rows().slice(offset(), offset() + 100));
  createEffect(() => {
    if (offset() > 0 && offset() >= rows().length) setOffset(0);
  });
  onMount(() => search?.focus());
  const restoreRow = (id?: string) =>
    queueMicrotask(() => {
      const button = [
        ...(list?.querySelectorAll<HTMLButtonElement>(
          "[data-edit-component]",
        ) ?? []),
      ].find((button) => button.dataset.editComponent === id);
      (button ?? search)?.focus();
    });
  const stale = (state: Editing) =>
    props.store.projectSession() !== state.session ||
    props.store.visual.editor()?.pcbs.find((p) => p.id === state.pcb.id) !==
      state.pcb;
  createEffect(() => {
    const state = editing();
    if (state && stale(state)) {
      setPending(undefined);
      setMessage(
        "The project changed while editing. Reopen the component before applying changes.",
      );
    }
  });
  const finish = (plan: Plan): string | undefined => {
    const state = editing();
    if (!state || stale(state))
      return "The project changed while editing. Close this editor and reopen the component.";
    const nets = replacementNetConflict(plan.next, plan.id);
    if (nets.length) {
      setPending({ plan, nets });
      setSurvivor(nets[0]);
      queueMicrotask(() => mergeSelect?.focus());
      return;
    }
    batch(() => {
      setPending(undefined);
      setEditing(undefined);
      props.store.visual.replacePcb(plan.next);
    });
    setMessage(
      "Component definition updated. Other definitions and the saved library are unchanged.",
    );
    restoreRow(`${state.pcb.id}/${plan.id}`);
  };
  const apply = (definition: ComponentDefinition): string | undefined => {
    const state = editing();
    if (!state || stale(state))
      return "The project changed while editing. Close this editor and reopen the component.";
    if (props.store.electrical.enabled) {
      const clean = { ...definition, pinMap: Object.fromEntries(Object.entries(definition.pinMap).filter(([, value])=>Boolean(value))) };
      if (!props.store.electrical.enqueue(state.pcb.id,{kind:"replace",componentId:state.id,definition:clean},"Replace component definition")) return "The project cannot accept edits right now.";
      setEditing(undefined);
      restoreRow(`${state.pcb.id}/${state.id}`);
      return;
    }
    try {
      const plan = prepareComponentReplacement(state.pcb, state.id, definition);
      if (
        plan.detached.length &&
        !confirm(
          `This edit removes or disconnects terminals ${plan.detached.join(", ")}. Their attached wires/labels may be removed. Apply this component edit?`,
        )
      )
        return;
      if (plan.newNcContacts.length) {
        if (
          !confirm(
            `This footprint contacts ${plan.newNcContacts.length} NC terminal(s). Clear NC and connect before applying?`,
          )
        )
          return;
        for (const c of plan.next.components ?? [])
          for (const t of c.terminals)
            if (plan.newNcContacts.includes(`${c.id}:${t.number}`))
              t.nc = false;
      }
      return finish(plan);
    } catch (error) {
      return error instanceof Error
        ? error.message
        : "The component could not be updated.";
    }
  };
  const cancelMerge = () => {
    setPending(undefined);
    queueMicrotask(() =>
      [
        ...document.querySelectorAll<HTMLButtonElement>(
          ".component-manager .dialog-actions button",
        ),
      ]
        .find((button) => button.textContent?.trim() === "Apply replacement")
        ?.focus(),
    );
  };
  const trap = (event: KeyboardEvent, root: HTMLElement, close: () => void) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      close();
    }
    if (event.key === "Tab") {
      const controls = [
        ...root.querySelectorAll<HTMLElement>(
          "button:not(:disabled),input:not(:disabled),select:not(:disabled)",
        ),
      ];
      if (event.shiftKey && document.activeElement === controls[0]) {
        event.preventDefault();
        controls.at(-1)?.focus();
      } else if (
        !event.shiftKey &&
        document.activeElement === controls.at(-1)
      ) {
        event.preventDefault();
        controls[0]?.focus();
      }
    }
  };
  return (
    <>
      <Show
        when={editing()}
        keyed
        fallback={
          <div
            class="overlay overlay--center"
            onClick={(event) => {
              if (event.target === event.currentTarget) props.onClose();
            }}
          >
            <section
              ref={list}
              class="palette schematic-component-list"
              role="dialog"
              aria-modal="true"
              aria-label="Schematic components"
              onKeyDown={(event) =>
                trap(event, event.currentTarget, props.onClose)
              }
            >
              <header class="dialog-header">
                <h2>Schematic components</h2>
              </header>
              <div class="schematic-component-controls">
                <label>
                  Search{" "}
                  <input
                    ref={search}
                    aria-label="Search schematic components"
                    value={query()}
                    onInput={(event) =>
                      batch(() => {
                        setQuery(event.currentTarget.value);
                        setOffset(0);
                      })
                    }
                  />
                </label>
                <label>
                  PCB{" "}
                  <select
                    aria-label="Filter component PCB"
                    value={pcbFilter()}
                    onChange={(event) =>
                      batch(() => {
                        setPcbFilter(event.currentTarget.value);
                        setOffset(0);
                      })
                    }
                  >
                    <option value="">All PCBs</option>
                    <For each={props.store.visual.editor()?.pcbs}>
                      {(pcb) => <option value={pcb.id}>{pcb.name}</option>}
                    </For>
                  </select>
                </label>
                <span role="status">{rows().length} components</span>
              </div>
              <Show when={message()}>
                <p role="status">{message()}</p>
              </Show>
              <div class="schematic-component-table">
                <table>
                  <thead>
                    <tr>
                      <th>Reference</th>
                      <th>PCB</th>
                      <th>Value</th>
                      <th>Part number</th>
                      <th>Library definition</th>
                      <th>Footprint</th>
                      <th>Symbol</th>
                      <th>Pins</th>
                      <th>Pin assignments</th>
                      <th>Layer</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    <For each={pageRows()}>
                      {({ pcb, component: c }) => (
                        <tr>
                          <td>{c.reference}</td>
                          <td>{pcb.name}</td>
                          <td>{c.value || "—"}</td>
                          <td>{c.partName || "—"}</td>
                          <td>{c.definition.name}</td>
                          <td>{c.definition.footprint.name}</td>
                          <td>{c.definition.symbol?.name ?? "Generic"}</td>
                          <td>{c.terminals.length}</td>
                          <td>
                            {
                              c.terminals.filter(
                                (t) => t.nc || c.definition.pinMap[t.number],
                              ).length
                            }
                            /{c.terminals.length} assigned ·{" "}
                            {c.terminals.filter((t) => t.netId).length} netted ·{" "}
                            {c.terminals.filter((t) => t.nc).length} NC
                          </td>
                          <td>
                            {layerLabel(
                              pcb.layers.indexOf(c.layerId),
                              pcb.layers.length,
                            )}
                          </td>
                          <td>
                            <button
                              data-edit-component={`${pcb.id}/${c.id}`}
                              aria-label={`Edit ${pcb.name} ${c.reference}`}
                              disabled={c.locked}
                              title={
                                c.locked
                                  ? "Unlock this component before editing"
                                  : "Edit only this placed component"
                              }
                              onClick={() => {
                                setMessage("");
                                setEditing({
                                  pcb,
                                  id: c.id,
                                  session: props.store.projectSession(),
                                  initial: {
                                    ...structuredClone(c.definition),
                                    value: c.value,
                                    partName: c.partName,
                                    ncPins: c.terminals
                                      .filter((t) => t.nc)
                                      .map((t) => t.number),
                                  },
                                });
                              }}
                            >
                              Edit…
                            </button>
                            <Show when={props.onLocate}>
                              <button
                                aria-label={`Locate ${pcb.name} ${c.reference}`}
                                onClick={() => props.onLocate?.(pcb.id, c.id)}
                              >
                                Locate
                              </button>
                            </Show>
                          </td>
                        </tr>
                      )}
                    </For>
                  </tbody>
                </table>
                <Show when={!rows().length}>
                  <p>No matching components.</p>
                </Show>
              </div>
              <footer class="dialog-actions">
                <button
                  disabled={!offset()}
                  onClick={() => setOffset(Math.max(0, offset() - 100))}
                >
                  Previous components
                </button>
                <span>
                  {rows().length ? offset() + 1 : 0}–
                  {Math.min(offset() + 100, rows().length)} / {rows().length}
                </span>
                <button
                  disabled={offset() + 100 >= rows().length}
                  onClick={() => setOffset(offset() + 100)}
                >
                  Next components
                </button>
                <button onClick={props.onClose}>Close</button>
              </footer>
            </section>
          </div>
        }
      >
        {(state) => (
          <div
            inert={Boolean(pending())}
            aria-hidden={pending() ? "true" : undefined}
          >
            <ComponentManager
              initial={state.initial}
              instanceLabel={`${state.pcb.components?.find((c) => c.id === state.id)?.reference ?? "component"} · ${state.pcb.name}`}
              onClose={() => {
                setEditing(undefined);
                restoreRow(`${state.pcb.id}/${state.id}`);
              }}
              onPlace={() => {}}
              onApply={apply}
            />
          </div>
        )}
      </Show>
      <Show when={pending()} keyed>
        {(state) => (
          <div class="overlay overlay--center component-net-confirmation">
            <section
              class="palette"
              role="dialog"
              aria-modal="true"
              aria-label="Join component nets"
              onKeyDown={(event) =>
                trap(event, event.currentTarget, cancelMerge)
              }
            >
              <header class="dialog-header">
                <h2>Join component nets</h2>
              </header>
              <div class="dialog-content">
                <p>
                  The new footprint joins these nets. Choose a surviving net, or
                  cancel the complete edit.
                </p>
                <select
                  ref={mergeSelect}
                  aria-label="Surviving component net"
                  value={survivor()}
                  onChange={(event) => setSurvivor(event.currentTarget.value)}
                >
                  <For each={state.nets}>
                    {(id) => (
                      <option value={id}>
                        {state.plan.next.nets?.find((net) => net.id === id)
                          ?.name ?? id}
                      </option>
                    )}
                  </For>
                </select>
              </div>
              <footer class="dialog-actions">
                <button onClick={cancelMerge}>Cancel</button>
                <button
                  onClick={() => {
                    const current = editing();
                    if (!current || stale(current)) {
                      setPending(undefined);
                      return;
                    }
                    mergeNets(state.plan.next, state.nets, survivor());
                    const error = finish(state.plan);
                    if (error) setMessage(error);
                  }}
                >
                  Merge and apply
                </button>
              </footer>
            </section>
          </div>
        )}
      </Show>
    </>
  );
}
