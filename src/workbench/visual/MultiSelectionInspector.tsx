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

  const selectedVias = createMemo(() => {
    const ids = new Set(props.selection().copperIds);
    return pcb()?.vias?.filter((v) => ids.has(v.id)) ?? [];
  });

  const selectedTraces = createMemo(() => {
    const ids = new Set(props.selection().copperIds);
    return pcb()?.traces?.filter((t) => ids.has(t.id)) ?? [];
  });

  const viasCount = createMemo(() => selectedVias().length);

  const tracesCount = createMemo(() => selectedTraces().length);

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

  /** Shared-value prefill for the bulk size fields: the common value in mm
   * when every selected member agrees, "" (a "Mixed" placeholder) when they
   * differ. Lock is irrelevant here — locked members are skipped on commit. */
  const commonMm = (
    values: number[],
    pxPerMm: number | undefined,
  ): string => {
    if (!values.length || !pxPerMm) return "";
    const first = values[0];
    return values.every((v) => Math.abs(v - first) < 1e-9)
      ? String(+(first / pxPerMm).toFixed(3))
      : "";
  };
  const pxPerMm = createMemo(() => pcb()?.pxPerMm);
  const commonViaDiameter = createMemo(() =>
    commonMm(
      selectedVias().map((v) => v.diameter),
      pxPerMm(),
    ),
  );
  const commonViaDrill = createMemo(() =>
    commonMm(
      selectedVias().map((v) => v.drill),
      pxPerMm(),
    ),
  );
  const commonTraceWidth = createMemo(() =>
    commonMm(
      selectedTraces().map((t) => t.width),
      pxPerMm(),
    ),
  );
  const lockedViasCount = createMemo(
    () => selectedVias().filter((v) => v.locked).length,
  );
  const lockedTracesCount = createMemo(
    () => selectedTraces().filter((t) => t.locked).length,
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

      <Show when={viasCount() > 0 || tracesCount() > 0}>
        <div class="ve-multi-size-section">
          <p class="ve-size-heading">Set size on selected elements</p>
          <Show when={viasCount() > 0}>
            <label>
              Via diameter (mm)
              <input
                type="number"
                min="0.001"
                step="0.1"
                placeholder="Mixed"
                value={commonViaDiameter()}
                disabled={!pxPerMm()}
                onChange={(ev) => {
                  const v = +ev.currentTarget.value;
                  if (Number.isFinite(v) && v > 0)
                    props.copper.resizeCopper(props.selection(), {
                      viaDiameterMm: v,
                    });
                }}
              />
            </label>
            <label>
              Drill (mm)
              <input
                type="number"
                min="0.001"
                step="0.1"
                placeholder="Mixed"
                value={commonViaDrill()}
                disabled={!pxPerMm()}
                onChange={(ev) => {
                  const v = +ev.currentTarget.value;
                  if (Number.isFinite(v) && v > 0)
                    props.copper.resizeCopper(props.selection(), {
                      viaDrillMm: v,
                    });
                }}
              />
            </label>
            <Show when={lockedViasCount() > 0}>
              <p class="ve-size-note">
                {lockedViasCount()} locked{" "}
                {lockedViasCount() === 1
                  ? "via keeps its size"
                  : "vias keep their size"}
              </p>
            </Show>
          </Show>
          <Show when={tracesCount() > 0}>
            <label>
              Trace width (mm)
              <input
                type="number"
                min="0.001"
                step="0.1"
                placeholder="Mixed"
                value={commonTraceWidth()}
                disabled={!pxPerMm()}
                onChange={(ev) => {
                  const v = +ev.currentTarget.value;
                  if (Number.isFinite(v) && v > 0)
                    props.copper.resizeCopper(props.selection(), {
                      traceWidthMm: v,
                    });
                }}
              />
            </label>
            <Show when={lockedTracesCount() > 0}>
              <p class="ve-size-note">
                {lockedTracesCount()} locked{" "}
                {lockedTracesCount() === 1
                  ? "trace keeps its width"
                  : "traces keep their width"}
              </p>
            </Show>
          </Show>
        </div>
      </Show>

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
