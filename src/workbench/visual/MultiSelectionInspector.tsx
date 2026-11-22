import { createMemo, Show } from "solid-js";
import type { PlacementStore } from "../placement/store";
import type { CopperEditor } from "./CopperEditor";
import { NetSelector } from "./NetSelector";

export interface VisualSelection {
  copperIds: string[];
  componentIds: string[];
  padIds: string[];
}

export function MultiSelectionInspector(props: {
  store: PlacementStore;
  copper: CopperEditor;
  selection: () => VisualSelection;
}) {
  const pcb = props.store.visual.activePcb;

  const viasCount = createMemo(() => {
    const ids = new Set(props.selection().copperIds);
    return pcb()?.vias?.filter((v) => ids.has(v.id)).length ?? 0;
  });

  const tracesCount = createMemo(() => {
    const ids = new Set(props.selection().copperIds);
    return pcb()?.traces?.filter((t) => ids.has(t.id)).length ?? 0;
  });

  const zonesCount = createMemo(() => {
    const ids = new Set(props.selection().copperIds);
    return pcb()?.zones?.filter((z) => ids.has(z.id)).length ?? 0;
  });

  const padsCount = createMemo(() => props.selection().padIds.length);
  const compsCount = createMemo(() => props.selection().componentIds.length);

  const total = createMemo(
    () =>
      viasCount() +
      tracesCount() +
      zonesCount() +
      padsCount() +
      compsCount(),
  );

  const commonNetId = createMemo(() => {
    const p = pcb();
    if (!p) return "";
    const nets = new Set<string | undefined>();
    const copperIds = new Set(props.selection().copperIds);
    for (const v of p.vias ?? []) {
      if (copperIds.has(v.id)) nets.add(v.netId);
    }
    for (const t of p.traces ?? []) {
      if (copperIds.has(t.id)) nets.add(t.netId);
    }
    for (const z of p.zones ?? []) {
      if (copperIds.has(z.id)) nets.add(z.netId);
    }
    const padSet = new Set(props.selection().padIds);
    const compSet = new Set(props.selection().componentIds);
    for (const c of p.components ?? []) {
      for (const t of c.terminals ?? []) {
        if (padSet.has(`${c.id}:${t.number}`) || compSet.has(c.id)) {
          nets.add(t.netId);
        }
      }
    }
    if (nets.size === 1) {
      const [single] = nets;
      return single ?? "";
    }
    return "";
  });

  return (
    <div
      class="ve-copper-inspector ve-multi-selection-inspector"
      aria-label="Multiple elements selection details"
    >
      <div class="ve-selection-summary">
        <p class="ve-multi-title">
          <strong>{total()} elements selected</strong>
        </p>
        <ul
          class="ve-selection-breakdown"
          aria-label="Selected elements breakdown"
        >
          <Show when={viasCount() > 0}>
            <li>
              {viasCount()} {viasCount() === 1 ? "Via" : "Vias"}
            </li>
          </Show>
          <Show when={tracesCount() > 0}>
            <li>
              {tracesCount()} {tracesCount() === 1 ? "Trace" : "Traces"}
            </li>
          </Show>
          <Show when={zonesCount() > 0}>
            <li>
              {zonesCount()} {zonesCount() === 1 ? "Zone" : "Zones"}
            </li>
          </Show>
          <Show when={padsCount() > 0}>
            <li>
              {padsCount()} {padsCount() === 1 ? "Pad / Pin" : "Pads / Pins"}
            </li>
          </Show>
          <Show when={compsCount() > 0}>
            <li>
              {compsCount()} {compsCount() === 1 ? "Component" : "Components"}
            </li>
          </Show>
        </ul>
      </div>

      <div class="ve-multi-net-section">
        <NetSelector
          label="Set net on all elements"
          ariaLabel="Assign net to all selected elements"
          nets={() => pcb()?.nets ?? []}
          value={commonNetId}
          onChange={(netId) => {
            props.copper.assignNet(props.selection(), netId || undefined);
          }}
          onAdd={(name) => {
            props.copper.addAndAssignNet(props.selection(), name);
          }}
        />
      </div>
    </div>
  );
}
