import { collectPcbIssues } from "../issues";
import { electricalMembers } from "./actions";
import { createSignal, createEffect, createMemo, onCleanup, For, Show } from "solid-js";
import type { PlacementStore } from "../placement/store";
import type { Point } from "../placement/projectDoc";
import type { ComponentDefinition } from "../../bridge/kicad";
import type { ElectricalComponent } from "./model";
import {
  createInstance,
  drawFootprint,
  ensureSchematic,
  componentContains,
  componentProximities,
  componentWorldBounds,
  replacementBoards,
  padPoint,
  terminalNumbers,
} from "./domain";
import { mergeNets, newNet, ncContacts } from "../visual/copper";
import { layerLabel, visualId, type OverlayVisibility, type VisualPcb } from "../visual/model";
import { NetSelector } from "../visual/NetSelector";
import { ComponentManager } from "./ComponentManager";
import { ActionIcon } from "../ActionIcon";
export function createComponentEditor(
  store: PlacementStore,
  layer: () => string,
  active: () => boolean,
  changed: () => void,
  selectLayer: (id: string) => void = () => {},
  /** View-only overlay filter for placed components; absent = visible. */
  visibility?: OverlayVisibility,
) {
  const pcb = store.visual.activePcb,
    [selected, setSelected] = createSignal(""),
    [manager, setManager] = createSignal(false),
    [replacement, setReplacement] = createSignal<string[]>([]),
    [armed, setArmed] = createSignal<ComponentDefinition>(),
    [placementGeneration, setPlacementGeneration] = createSignal(0),
    [placementRotation, setPlacementRotation] = createSignal(0),
    [error, setError] = createSignal(""),
    [pending, setPending] = createSignal<{
      next: VisualPcb;
      old: VisualPcb;
      ids: string[];
      seeds: string[];
      resume?: () => void;
    } | null>(null),
    [survivor, setSurvivor] = createSignal("");
  let cursor: Point = { x: 0, y: 0 },
    drag: { id: string; start: Point; origin: VisualPcb } | null = null,
    session = "";
  const componentLayers = (currentLayerId?: string) => {
    const layers = pcb()?.layers ?? [];
    if (layers.length === 0) return [];
    if (layers.length === 1) {
      return [{ id: layers[0], label: layerLabel(0, 1) }];
    }
    const front = { id: layers[0], label: layerLabel(0, layers.length) };
    const back = {
      id: layers[layers.length - 1],
      label: layerLabel(layers.length - 1, layers.length),
    };
    const list = [front, back];
    if (currentLayerId && !list.some((l) => l.id === currentLayerId)) {
      const idx = layers.indexOf(currentLayerId);
      list.push({
        id: currentLayerId,
        label: idx >= 0 ? layerLabel(idx, layers.length) : currentLayerId,
      });
    }
    return list;
  };
  const targetPlacementLayer = (targetPcb: VisualPcb = pcb()!) => {
    const layers = targetPcb?.layers ?? [];
    const current = layer();
    if (layers.length <= 1) return layers[0] ?? current;
    const back = layers[layers.length - 1];
    return current === back ? back : layers[0];
  };
  const current = () => pcb()?.components?.find((c) => c.id === selected());
  /** Derived overlap notification: recomputed from committed placements, so
   * it never touches the document and vanishes as soon as pairs separate. */
  const persistentIssues = createMemo(() => pcb() ? collectPcbIssues(pcb()!) : []);
  createEffect(() => {
    const key = store.projectSession() + ":" + pcb()?.id;
    if (key !== session) {
      session = key;
      setSelected("");
      setArmed(undefined);
      setManager(false);
      drag = null;
    }
    if (!active()) {
      setArmed(undefined);
      drag = null;
      setPending(null);
    }
    if (active()) {
      const raw = sessionStorage.getItem("component-replace");
      if (raw) {
        sessionStorage.removeItem("component-replace");
        try {
          const ids = JSON.parse(raw) as string[];
          if (Array.isArray(ids)) {
            setReplacement(ids);
            setManager(true);
          }
        } catch {
          /* stale navigation */
        }
      }
      const nav = sessionStorage.getItem("electrical-navigation");
      if (nav) {
        sessionStorage.removeItem("electrical-navigation");
        try {
          const request = JSON.parse(nav) as { componentId: string };
          setSelected(request.componentId);
          const c = pcb()?.components?.find(
            (c) => c.id === request.componentId,
          );
          if (c) selectLayer(c.layerId);
        } catch {
          /* stale navigation */
        }
      }
    }
    if (pending() && pending()!.old !== pcb()) setPending(null);
    if (selected() && !current()) setSelected("");
  });
  const copy = () => structuredClone(pcb()!);
  const validBoards = (values: VisualPcb[]) => {
    const all = (store.visual.editor()?.pcbs ?? []).map(
        (p) => values.find((v) => v.id === p.id) ?? p,
      ),
      marks = new Set<string>();
    for (const p of all) {
      const refs = new Set<string>();
      for (const c of p.components ?? []) {
        if (values.includes(p)) c.reference = c.reference.trim();
        const ref = c.reference.toLowerCase();
        if (!ref || c.reference.length > 200 || refs.has(ref)) {
          setError(
            "References must be nonempty and unique (case insensitive) within a PCB.",
          );
          return false;
        }
        refs.add(ref);
        if (c.markingId) {
          if (
            marks.has(c.markingId) ||
            !store.doc()?.components.some((m) => m.id === c.markingId)
          ) {
            setError(
              "A marking can be linked to only one electrical component.",
            );
            return false;
          }
          marks.add(c.markingId);
        }
        if (values.includes(p))
          c.definition.pinMap = Object.fromEntries(
            Object.entries(c.definition.pinMap).filter(([, v]) => Boolean(v)),
          );
        const pins = new Set(
          c.definition.symbol?.units.flatMap((u) =>
            u.pins.map((p) => p.number),
          ),
        );
        if (
          c.definition.footprint.diagnostics.length ||
          c.definition.symbol?.diagnostics.length ||
          (c.definition.symbol &&
            Object.entries(c.definition.pinMap).some(
              ([key, value]) =>
                !c.terminals.some((t) => t.number === key) || !pins.has(value),
            ))
        ) {
          setError(
            "Resolve unsupported geometry and invalid pin mappings before applying.",
          );
          return false;
        }
      }
    }
    return true;
  };
  const confirmNc = (next: VisualPcb, old: VisualPcb) => {
    const geo = (p: VisualPcb) =>
      JSON.stringify(
        p.components?.map((c) => [
          c.id,
          c.x,
          c.y,
          c.rotation,
          c.scale,
          c.layerId,
          c.definition.footprint,
        ]),
      );
    if (geo(next) === geo(old)) return true;
    const prior = new Set(ncContacts(old)),
      conflicts = ncContacts(next).filter((id) => !prior.has(id));
    if (!conflicts.length) return true;
    if (
      !confirm(
        `This edit contacts ${conflicts.length} NC terminal(s). Clear NC and connect?`,
      )
    )
      return false;
    for (const c of next.components ?? [])
      for (const t of c.terminals)
        if (conflicts.includes(c.id + ":" + t.number)) t.nc = false;
    return true;
  };
  const commit = (next: VisualPcb, seeds: string[]) => {
    const old = pcb();
    if (!old || old.id !== next.id) return;
    if (!validBoards([next])) return;
    if (!confirmNc(next, old)) return;
    for (const seed of seeds) {
      const group = electricalMembers(next, [seed]);
      const ids = [
        ...new Set(
          group.map((c) => c.netId).filter((x): x is string => Boolean(x)),
        ),
      ];
      if (ids.length > 1) {
        setPending({ next, old, ids, seeds });
        setSurvivor(ids[0]);
        return;
      }
      if (ids[0]) for (const c of group) c.netId = ids[0];
    }
    if (pcb() === old) store.visual.replacePcb(next);
  };
  const applyBatch = (values: VisualPcb[], origin = store.doc()) => {
    if (store.doc() !== origin || !validBoards(values)) return;
    for (const next of values) {
      const old = store.visual.editor()?.pcbs.find((p) => p.id === next.id);
      if (old && !confirmNc(next, old)) return;
      for (const c of next.components ?? [])
        for (const t of c.terminals) {
          const group = electricalMembers(next, [c.id + ":" + t.number]),
            ids = [
              ...new Set(
                group
                  .map((c) => c.netId)
                  .filter((n): n is string => Boolean(n)),
              ),
            ];
          if (ids.length > 1) {
            setPending({
              next,
              old: pcb()!,
              ids,
              seeds: [],
              resume: () => applyBatch(values, origin),
            });
            setSurvivor(ids[0]);
            return;
          }
          if (ids[0]) for (const g of group) g.netId = ids[0];
        }
    }
    store.visual.replacePcbs(values);
  };
  const update = (fn: (c: ElectricalComponent, p: VisualPcb) => void) => {
    const next = copy(),
      c = next.components?.find((c) => c.id === selected());
    if (!c) return;
    fn(c, next);
    commit(
      next,
      c.terminals.map((t) => c.id + ":" + t.number),
    );
  };
  // ---- element clipboard (Ctrl+C / Ctrl+V) --------------------------------
  // App-internal clipboard for ONE placed electrical component. Paste
  // re-clones it into the ACTIVE PCB: fresh id and reference, +12/+12
  // offset, unlocked, no marking link (one marking maps to one component),
  // and FRESH unconnected terminals — net membership is deliberately not
  // copied, so a pasted part starts unconnected instead of silently joining
  // the source's nets. The layer survives when the target PCB has it, else
  // the placement layer applies.
  let componentClipboard: ElectricalComponent | null = null;

  /** True when a selected component was cloned to the clipboard. */
  const copySelected = (): boolean => {
    const c = current();
    if (!c || !pcb()) return false;
    componentClipboard = structuredClone(c);
    return true;
  };

  /** Pastes the clipboard component into the active PCB (one commit). True
   * when a paste attempt ran, so the caller consumes the shortcut; the copy
   * is selected only when it actually landed (commit can bail on a declined
   * NC dialog). False when the clipboard is empty or the tab is inactive. */
  const pasteClipboard = (): boolean => {
    const source = componentClipboard;
    if (!source || !pcb() || !active()) return false;
    const next = copy();
    const clone = structuredClone(source);
    delete clone.markingId; // one marking maps to one component
    const layers = next.layers ?? [];
    let n = 1;
    const prefix = source.definition.referencePrefix || "U";
    while (next.components?.some((c) => c.reference === prefix + n)) n++;
    const c: ElectricalComponent = {
      ...clone,
      id: visualId(),
      reference: prefix + n,
      x: source.x + 12,
      y: source.y + 12,
      layerId: layers.includes(source.layerId) ? source.layerId : targetPlacementLayer(next),
      locked: false,
      terminals: terminalNumbers(source.definition).map((number) => ({
        number,
        ...(source.definition.ncPins?.includes(number) ? { nc: true } : {}),
      })),
    };
    (next.components ??= []).push(c);
    ensureSchematic(next);
    commit(next, c.terminals.map((t) => c.id + ":" + t.number));
    // commit can bail (declined NC dialog): only select a copy that landed.
    if (pcb()?.components?.some((x) => x.id === c.id)) setSelected(c.id);
    return true;
  };
  const open = (ids: string[] = []) => {
    setReplacement(ids);
    setManager(true);
    setArmed(undefined);
  };
  const remove = () => {
    const c = current();
    if (!c) return;
    const next = copy();
    next.components = next.components?.filter((x) => x.id !== c.id);
    for (const t of next.traces ?? [])
      for (const key of ["startPad", "endPad"] as const)
        if (t[key]?.componentId === c.id) delete t[key];
    if (next.schematic) {
      next.schematic.units = next.schematic.units.filter(
        (u) => u.componentId !== c.id,
      );
      next.schematic.labels = next.schematic.labels.filter(
        (l) => l.anchor?.componentId !== c.id,
      );
      next.schematic.wires = next.schematic.wires.filter(
        (w) => w.start?.componentId !== c.id && w.end?.componentId !== c.id,
      );
    }
    store.visual.replacePcb(next);
    setSelected("");
  };
  const moveAttached = (
    before: ElectricalComponent,
    after: ElectricalComponent,
    next: VisualPcb,
  ) => {
    for (const t of next.traces ?? []) {
      for (const [key, index] of [
        ["startPad", 0],
        ["endPad", t.points.length - 1],
      ] as const) {
        const anchor = t[key];
        if (anchor?.componentId !== before.id) continue;
        const pad = after.definition.footprint.pads.find(
          (p) => p.number === anchor.terminal,
        );
        if (pad) t.points[index] = padPoint(after, pad, next.pxPerMm ?? 1);
        else delete t[key];
      }
    }
  };
  const arm = (d: ComponentDefinition) => {
    if (!pcb()?.pxPerMm) {
      setError("Calibrate the PCB before placement.");
      return;
    }
    setError("");
    // A drop into a hidden family would commit an invisible component; the
    // placement ghost is drawn regardless, and arming re-shows the family.
    visibility?.reveal("components");
    setArmed(structuredClone(d));
    setPlacementRotation(0);
    setPlacementGeneration(n => n + 1);
    changed();
  };
  return {
    arm,
    placementGeneration,
    placementActive: () => Boolean(armed()),
    selected,
    setSelected: (id: string) => setSelected(id),
    hit: (p: Point) =>
      visibility?.isVisible("components") === false
        ? undefined
        : [...(pcb()?.components ?? [])]
            .reverse()
            .find((c) => componentContains(c, p, pcb()?.pxPerMm ?? 1, layer())),
    current,
    open,
    remove,
    copySelected,
    pasteClipboard,
    Inspector: () => {
      const BoardMappingSelector = (props: {
        value: () => string | undefined;
        onChange: (id: string | undefined) => void;
      }) => {
        const [open, setOpen] = createSignal(false);
        const [filter, setFilter] = createSignal("");
        const [dropUp, setDropUp] = createSignal(false);
        const [dropdownMaxHeight, setDropdownMaxHeight] = createSignal(160);
        let inputRef: HTMLInputElement | undefined;

        const markings = () => store.doc()?.components ?? [];
        const currentMarking = () =>
          markings().find((m) => m.id === props.value());
        const filteredMarkings = () => {
          const q = filter().trim().toLowerCase();
          if (!q) return markings();
          return markings().filter(
            (m) =>
              m.refdes.toLowerCase().includes(q) ||
              (m.partNumber && m.partNumber.toLowerCase().includes(q)) ||
              (m.value && m.value.toLowerCase().includes(q)),
          );
        };

        const updatePlacement = () => {
          if (!inputRef) return;
          const rect = inputRef.getBoundingClientRect();
          const inspector =
            inputRef.closest(".component-inspector") ??
            inputRef.closest(".ve-sidebar");
          const bounds = inspector
            ? inspector.getBoundingClientRect()
            : { top: 0, bottom: window.innerHeight || 800 };

          if (bounds.bottom === 0 && bounds.top === 0) {
            setDropUp(false);
            setDropdownMaxHeight(160);
            return;
          }

          const spaceBelow = Math.max(0, bounds.bottom - rect.bottom - 12);
          const spaceAbove = Math.max(0, rect.top - bounds.top - 12);

          if (spaceBelow < 120 && spaceAbove > spaceBelow) {
            setDropUp(true);
            setDropdownMaxHeight(Math.max(80, Math.min(180, Math.floor(spaceAbove))));
          } else {
            setDropUp(false);
            setDropdownMaxHeight(Math.max(80, Math.min(180, Math.floor(spaceBelow))));
          }
        };

        const openDropdown = () => {
          updatePlacement();
          setOpen(true);
          setFilter("");
        };

        const handleSelect = (id: string | undefined) => {
          props.onChange(id);
          setOpen(false);
          setFilter("");
        };

        return (
          <div class="ve-net-selector">
            <div class="ve-net-selector-header">
              <span>Board mapping link</span>
              <span class="ve-net-current-badge">
                <Show
                  when={currentMarking()}
                  fallback={<span class="muted">Independent</span>}
                >
                  {(m) => <span>{m().refdes}</span>}
                </Show>
              </span>
            </div>
            <div class="ve-net-input-bar">
              <input
                ref={inputRef}
                type="text"
                role="combobox"
                aria-label="Board mapping link"
                aria-expanded={open()}
                aria-autocomplete="list"
                placeholder={
                  currentMarking() ? currentMarking()!.refdes : "Link component…"
                }
                value={open() ? filter() : (currentMarking()?.refdes ?? "")}
                onClick={() => {
                  if (!open()) {
                    openDropdown();
                  }
                }}
                onFocus={() => {
                  if (!open()) {
                    openDropdown();
                  }
                }}
                onInput={(e) => {
                  setFilter(e.currentTarget.value);
                  if (!open()) {
                    openDropdown();
                  } else {
                    updatePlacement();
                  }
                }}
                onChange={(e) => {
                  const val = e.currentTarget.value.trim();
                  if (!val || val.toLowerCase() === "independent") {
                    handleSelect(undefined);
                    return;
                  }
                  const match = markings().find(
                    (m) =>
                      m.id === val ||
                      m.refdes.toLowerCase() === val.toLowerCase(),
                  );
                  if (match) {
                    handleSelect(match.id);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    const val = filter().trim();
                    if (!val || val.toLowerCase() === "independent") {
                      handleSelect(undefined);
                      return;
                    }
                    const match =
                      filteredMarkings()[0] ??
                      markings().find(
                        (m) =>
                          m.id === val ||
                          m.refdes.toLowerCase() === val.toLowerCase(),
                      );
                    if (match) {
                      handleSelect(match.id);
                    }
                  } else if (e.key === "Escape") {
                    setOpen(false);
                    setFilter("");
                  }
                }}
                onBlur={() => {
                  window.setTimeout(() => {
                    if (open()) {
                      setOpen(false);
                      setFilter("");
                    }
                  }, 150);
                }}
              />
            </div>
            <Show when={open()}>
              <div
                class="ve-net-dropdown"
                role="listbox"
                aria-label="Board mapping components list"
                style={{
                  ...(dropUp()
                    ? {
                        bottom: "100%",
                        top: "auto",
                        "margin-bottom": "3px",
                        "margin-top": "0",
                      }
                    : {
                        top: "100%",
                        bottom: "auto",
                        "margin-top": "3px",
                        "margin-bottom": "0",
                      }),
                  "max-height": `${dropdownMaxHeight()}px`,
                }}
              >
                <button
                  type="button"
                  class="ve-net-item"
                  data-selected={!props.value()}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => handleSelect(undefined)}
                >
                  <span class="ve-net-item-name">Independent</span>
                  <Show when={!props.value()}>
                    <span class="ve-net-check">✓</span>
                  </Show>
                </button>
                <For each={filteredMarkings()}>
                  {(m) => (
                    <button
                      type="button"
                      class="ve-net-item"
                      data-selected={m.id === props.value()}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => handleSelect(m.id)}
                    >
                      <span class="ve-net-item-name">
                        {m.refdes}
                        {m.partNumber
                          ? ` (${m.partNumber})`
                          : m.value
                            ? ` (${m.value})`
                            : ""}
                      </span>
                      <Show when={m.id === props.value()}>
                        <span class="ve-net-check">✓</span>
                      </Show>
                    </button>
                  )}
                </For>
                <Show when={filteredMarkings().length === 0 && filter().trim()}>
                  <div class="ve-net-empty">No matching components</div>
                </Show>
              </div>
            </Show>
          </div>
        );
      };

      const fieldLabels = {
        reference: "Reference",
        value: "Value",
        partName: "Part Name",
      } as const;

      const numericLabels = {
        rotation: "Rotation (°)",
        scale: "Scale",
      } as const;

      const [showIssues, setShowIssues] = createSignal(false);
      createEffect(() => {
        if (showIssues()) {
          const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              setShowIssues(false);
            }
          };
          window.addEventListener("keydown", onKey, true);
          onCleanup(() => window.removeEventListener("keydown", onKey, true));
        }
      });

      const componentIssues = () => {
        const c = current();
        return [
          ...(error() ? [error()] : []),
          ...persistentIssues().filter(i => i.category === "Component issues" && (i.severity === "Warning" || i.target?.componentIds?.includes(c?.id ?? ""))).map(i => i.message),
        ];
      };

      return (
        <Show when={current()} keyed>
          {(c) => (
            <div class="component-inspector">
              <div class="component-inspector-title-row">
                <h3>Component</h3>
                <Show when={componentIssues().length > 0}>
                  <button
                    type="button"
                    class="component-issue-btn"
                    aria-label={`Component issues (${componentIssues().length})`}
                    title={`${componentIssues().length} issue${componentIssues().length > 1 ? "s" : ""}. Click to view details.`}
                    onClick={() => setShowIssues(true)}
                  >
                    <ActionIcon name="alert" />
                    <span>{componentIssues().length}</span>
                  </button>
                </Show>
              </div>
              <For each={["reference", "value", "partName"] as const}>
                {(key) => (
                  <label>
                    {fieldLabels[key]}
                    <input
                      aria-label={`Component ${key}`}
                      value={c[key]}
                      onChange={(e) =>
                        update((v) => {
                          if (
                            key === "reference" &&
                            pcb()?.components?.some(
                              (x) =>
                                x.id !== v.id &&
                                x.reference === e.currentTarget.value,
                            )
                          ) {
                            setError("Reference already exists.");
                            return;
                          }
                          v[key] = e.currentTarget.value;
                        })
                      }
                    />
                  </label>
                )}
              </For>
              <div class="component-footprint-row">
                <p class="component-footprint-text">
                  Footprint:{" "}
                  <strong
                    class="component-footprint-name"
                    title={c.definition.footprint.name}
                  >
                    {c.definition.footprint.name}
                  </strong>
                </p>
                <button
                  type="button"
                  class="component-action-icon-btn"
                  aria-label="Change footprint / symbol"
                  title="Change footprint / symbol"
                  disabled={c.locked}
                  onClick={() => open([c.id])}
                >
                  <ActionIcon name="replace" />
                </button>
              </div>
              <p class="component-symbol-text">
                Symbol: {c.definition.symbol?.name ?? "Generic - unresolved"}
              </p>
              <label>
                Layer
                <select
                  disabled={c.locked}
                  aria-label="Component layer"
                  value={c.layerId}
                  onChange={(e) => {
                    const newLayerId = e.currentTarget.value;
                    update((v) => {
                      v.layerId = newLayerId;
                    });
                    selectLayer(newLayerId);
                  }}
                >
                  <For each={componentLayers(c.layerId)}>
                    {(l) => <option value={l.id}>{l.label}</option>}
                  </For>
                </select>
              </label>
              <For each={["rotation", "scale"] as const}>
                {(key) => (
                  <label class="component-numeric-field">
                    <span class="component-numeric-label">{numericLabels[key]}</span>
                    <div class="component-numeric-row">
                      <input
                        type="number"
                        step="0.1"
                        aria-label={`Component ${key}`}
                        value={c[key]}
                        disabled={c.locked}
                        min={key === "scale" ? 0.001 : undefined}
                        onChange={(e) => {
                          const n = +e.currentTarget.value;
                          if (!Number.isFinite(n) || (key === "scale" && n <= 0))
                            return;
                          update((v, next) => {
                            const old = structuredClone(v);
                            v[key] =
                              key === "rotation" ? ((n % 360) + 360) % 360 : n;
                            moveAttached(old, v, next);
                          });
                        }}
                      />
                      <button
                        type="button"
                        class="component-stepper-btn"
                        aria-label={`Decrease component ${key}`}
                        title={`Decrease ${key}`}
                        disabled={c.locked}
                        onClick={(e) => {
                          e.preventDefault();
                          const shift = e.shiftKey;
                          update((v, next) => {
                            const currentVal = v[key];
                            const step = key === "rotation" ? (shift ? 15 : 1) : (shift ? 0.5 : 0.1);
                            let nextVal: number;
                            if (key === "rotation") {
                              const raw = currentVal - step;
                              nextVal = Math.round((((raw % 360) + 360) % 360) * 10) / 10;
                            } else {
                              const raw = Math.max(0.001, currentVal - step);
                              nextVal = Math.round(raw * 100) / 100;
                            }
                            const old = structuredClone(v);
                            v[key] = nextVal;
                            moveAttached(old, v, next);
                          });
                        }}
                      >
                        −
                      </button>
                      <button
                        type="button"
                        class="component-stepper-btn"
                        aria-label={`Increase component ${key}`}
                        title={`Increase ${key}`}
                        disabled={c.locked}
                        onClick={(e) => {
                          e.preventDefault();
                          const shift = e.shiftKey;
                          update((v, next) => {
                            const currentVal = v[key];
                            const step = key === "rotation" ? (shift ? 15 : 1) : (shift ? 0.5 : 0.1);
                            let nextVal: number;
                            if (key === "rotation") {
                              const raw = currentVal + step;
                              nextVal = Math.round((((raw % 360) + 360) % 360) * 10) / 10;
                            } else {
                              const raw = currentVal + step;
                              nextVal = Math.round(raw * 100) / 100;
                            }
                            const old = structuredClone(v);
                            v[key] = nextVal;
                            moveAttached(old, v, next);
                          });
                        }}
                      >
                        +
                      </button>
                    </div>
                  </label>
                )}
              </For>
              <BoardMappingSelector
                value={() => c.markingId}
                onChange={(markingId) =>
                  update((v) => {
                    const mark = store
                      .doc()
                      ?.components.find((m) => m.id === markingId);
                    v.markingId = mark?.id;
                    if (mark) {
                      v.reference = mark.refdes;
                      v.value = mark.value ?? v.value;
                      v.partName = mark.partNumber ?? v.partName;
                    }
                  })
                }
              />
              <table>
                <thead>
                  <tr>
                    <th>Pad / Pin</th>
                    <th>Net</th>
                    <th>NC</th>
                  </tr>
                </thead>
                <tbody>
                  <For each={c.terminals}>
                    {(t) => (
                      <tr>
                        <td>
                          {t.number} /{" "}
                          {c.definition.pinMap[t.number] ?? "Unmapped"}
                        </td>
                        <td>
                          <NetSelector
                            compact
                            nets={() => pcb()?.nets ?? []}
                            value={() => t.netId ?? ""}
                            ariaLabel={`Net for ${c.reference} pad ${t.number}`}
                            onChange={(id) => {
                              if (t.nc && !confirm("Clear NC and assign net?"))
                                return;
                              update((v) => {
                                const term = v.terminals.find(
                                  (x) => x.number === t.number,
                                )!;
                                term.nc = false;
                                term.netId = id || undefined;
                              });
                            }}
                            onAdd={(name) => {
                              const trimmed = name.trim();
                              if (!trimmed) return;
                              if (t.nc && !confirm("Clear NC and assign net?"))
                                return;
                              update((v, next) => {
                                next.nets ??= [];
                                let net = next.nets.find(
                                  (n) =>
                                    n.name.toLowerCase() ===
                                    trimmed.toLowerCase(),
                                );
                                if (!net) net = newNet(next, trimmed);
                                const term = v.terminals.find(
                                  (x) => x.number === t.number,
                                )!;
                                term.nc = false;
                                term.netId = net.id;
                              });
                            }}
                          />
                        </td>
                        <td>
                          <input
                            type="checkbox"
                            aria-label={`NC ${c.reference} pad ${t.number}`}
                            checked={t.nc}
                            onChange={(e) => {
                              if (
                                e.currentTarget.checked &&
                                t.netId &&
                                !confirm("Detach net and mark pin NC?")
                              )
                                return;
                              update((v, next) => {
                                const term = v.terminals.find(
                                  (x) => x.number === t.number,
                                )!;
                                term.nc = e.currentTarget.checked;
                                if (term.nc) {
                                  delete term.netId;
                                  for (const w of next.schematic?.wires ?? []) {
                                    if (
                                      w.start?.componentId === v.id &&
                                      w.start.terminal === term.number
                                    )
                                      delete w.start;
                                    if (
                                      w.end?.componentId === v.id &&
                                      w.end.terminal === term.number
                                    )
                                      delete w.end;
                                    w.connections = w.connections?.filter(
                                      (a) =>
                                        a.componentId !== v.id ||
                                        a.terminal !== term.number,
                                    );
                                  }
                                  for (const l of next.schematic?.labels ?? [])
                                    if (
                                      l.anchor?.componentId === v.id &&
                                      l.anchor.terminal === term.number
                                    )
                                      delete l.anchor;
                                }
                              });
                            }}
                          />
                        </td>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
              <div class="component-inspector-actions">
                <button
                  type="button"
                  class="component-nav-btn"
                  onClick={() => {
                    sessionStorage.setItem(
                      "electrical-schematic-navigation",
                      JSON.stringify({ componentId: c.id }),
                    );
                    window.dispatchEvent(
                      new CustomEvent("electrical-navigate", {
                        detail: { tab: 3 },
                      }),
                    );
                  }}
                >
                  Show in schematic
                </button>
                <button
                  type="button"
                  class="component-lock-btn"
                  aria-pressed={c.locked ? "true" : "false"}
                  title={c.locked ? "Unlock component" : "Lock component"}
                  onClick={() =>
                    update((v) => {
                      v.locked = !v.locked;
                    })
                  }
                >
                  <ActionIcon name="Lock" />{c.locked ? "Locked" : "Lock"}
                </button>
                <button
                  type="button"
                  class="component-action-icon-btn danger"
                  disabled={c.locked}
                  aria-label="Delete component"
                  title={c.locked ? "Component is locked" : "Delete component"}
                  onClick={remove}
                >
                  <ActionIcon name="Delete" />
                </button>
              </div>
              <Show when={showIssues()}>
                <div
                  class="overlay overlay--center"
                  onClick={(e) => {
                    if (e.target === e.currentTarget) setShowIssues(false);
                  }}
                >
                  <div
                    class="palette ve-value-dialog component-issues-modal"
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="component-issues-title"
                  >
                    <div class="dialog-header">
                      <h2 id="component-issues-title">Component Issues</h2>
                    </div>
                    <div class="dialog-content">
                      <ul class="component-issues-list" role="status">
                        <For each={componentIssues()}>
                          {(issue) => (
                            <li class="component-issue-item">
                              <ActionIcon name="alert" />
                              <span>{issue}</span>
                            </li>
                          )}
                        </For>
                      </ul>
                    </div>
                    <div class="dialog-actions">
                      <button
                        type="button"
                        onClick={() => setShowIssues(false)}
                      >
                        Close
                      </button>
                    </div>
                  </div>
                </div>
              </Show>
            </div>
          )}
        </Show>
      );
    },
    Manager: () => (
      <>
        <Show when={error()}><p role="alert">{error()}</p></Show>
        <Show when={pending()} keyed>
          {(state) => (
            <div class="overlay overlay--center">
              <section
                class="palette ve-value-dialog"
                role="dialog"
                aria-modal="true"
                aria-label="Join component nets"
              >
                <header class="dialog-header">
                  <h2>Join component nets</h2>
                </header>
                <div class="dialog-content">
                  <p>
                    This edit joins assigned nets. Select the net to retain.
                  </p>
                  <select
                    aria-label="Surviving net"
                    value={survivor()}
                    onChange={(e) => setSurvivor(e.currentTarget.value)}
                  >
                    <For each={state.ids}>
                      {(id) => (
                        <option value={id}>
                          {state.next.nets?.find((n) => n.id === id)?.name}
                        </option>
                      )}
                    </For>
                  </select>
                </div>
                <footer class="dialog-actions">
                  <button onClick={() => setPending(null)}>
                    Cancel
                  </button>
                  <button
                    onClick={() => {
                      if (pcb() === state.old) {
                        mergeNets(state.next, state.ids, survivor());
                        setPending(null);
                        if (state.resume) state.resume();
                        else commit(state.next, state.seeds);
                        return;
                      }
                      setPending(null);
                    }}
                  >
                    Merge and apply
                  </button>
                </footer>
              </section>
            </div>
          )}
        </Show>
        <Show when={manager()}>
          <ComponentManager
            initial={
              store.visual
                .editor()
                ?.pcbs.flatMap((p) => p.components ?? [])
                .find((c) => replacement().includes(c.id))?.definition
            }
            onClose={() => setManager(false)}
            placementUnavailableReason={!pcb()?.pxPerMm ? "Calibrate the PCB in the Visual Editor before placing a footprint." : undefined}
            onPlace={(d) => {
              if (!pcb()?.pxPerMm) return;
              setManager(false);
              arm(d);
            }}
            isInUse={(d) => {
              const pcbs = store.visual.editor()?.pcbs ?? [];
              return pcbs.some((p) =>
                (p.components ?? []).some(
                  (c) => c.definition.id === d.id || c.definition.name === d.name,
                ),
              );
            }}
            onApply={
              replacement().length
                ? (d) => {
                    const result = replacementBoards(
                      store.visual.editor()?.pcbs ?? [],
                      replacement(),
                      d,
                    );
                    if (
                      result.detached.length &&
                      !confirm(
                        `Detach removed connected terminals: ${result.detached.join(", ")}?`,
                      )
                    )
                      return;
                    applyBatch(result.boards);
                    setManager(false);
                  }
                : undefined
            }
          />
        </Show>
      </>
    ),
    down: (p: Point) => {
      if (!active()) return false;
      if (armed()) {
        if (!pcb()?.pxPerMm) {
          setError("Calibrate the PCB before placement.");
          return true;
        }
        const next = copy(),
          c = createInstance(next, armed()!, p, targetPlacementLayer(next));
        c.rotation = placementRotation();
        (next.components ??= []).push(c);
        ensureSchematic(next);
        commit(
          next,
          c.terminals.map((t) => c.id + ":" + t.number),
        );
        setSelected(c.id);
        return true;
      }
      const c = [...(pcb()?.components ?? [])]
        .reverse()
        .find((c) => componentContains(c, p, pcb()?.pxPerMm ?? 1, layer()));
      if (!c) {
        setSelected("");
        return false;
      }
      setSelected(c.id);
      if (!c.locked) drag = { id: c.id, start: p, origin: pcb()! };
      return true;
    },
    move: (p: Point) => {
      cursor = p;
      changed();
    },
    up: (p: Point) => {
      if (!drag) return;
      const d = drag;
      drag = null;
      if (pcb() !== d.origin) return;
      const next = copy(),
        c = next.components?.find((c) => c.id === d.id);
      if (!c) return;
      const before = structuredClone(c);
      c.x += p.x - d.start.x;
      c.y += p.y - d.start.y;
      moveAttached(before, c, next);
      commit(
        next,
        c.terminals.map((t) => c.id + ":" + t.number),
      );
    },
    cancelDrag: () => {
      drag = null;
      changed();
    },
    cancel: () => {
      drag = null;
      setArmed(undefined);
      changed();
    },
    draw: (
      ctx: CanvasRenderingContext2D,
      scale = 1,
      offset?: { ids: Set<string>; dx: number; dy: number },
      selectedIds?: Set<string>,
      highlightNet?: string,
      hoverPad?: { componentId: string; terminal: string } | null,
      selectedPads?: Set<string>,
    ) => {
      const px = pcb()?.pxPerMm ?? 1;
      // Hidden components are fully hidden: no footprints, labels or overlap
      // outlines. The placement ghost below still draws so placement works.
      // (Document-level overlap diagnostics remain in the Issues browser.)
      const visible = (visibility?.isVisible("components") === false
        ? []
        : (pcb()?.components ?? []).filter(
            (c) =>
              c.layerId === layer() ||
              c.definition.footprint.pads.some((p) => p.plated && p.drill),
          )
      );
      // Drawn variants (drag/multi-drag drafts) so extents track the gesture.
      const shown = visible.map((c) =>
        drag?.id === c.id
          ? {
              ...c,
              x: c.x + cursor.x - drag.start.x,
              y: c.y + cursor.y - drag.start.y,
            }
          : offset?.ids.has(c.id)
          ? { ...c, x: c.x + offset.dx, y: c.y + offset.dy }
          : c,
      );
      const netColorMap = new Map<string, string>(
        pcb()?.nets?.map((n) => [n.id, n.color]) ?? [],
      );
      for (const [i, c] of visible.entries()) {
        const isSel = c.id === selected() || Boolean(selectedIds?.has(c.id));
        const hlPads = highlightNet
          ? new Set(
              c.terminals
                .filter((t) => t.netId === highlightNet)
                .map((t) => t.number),
            )
          : undefined;
        const isDimmed = Boolean(
          highlightNet && (!hlPads || hlPads.size === 0),
        );
        // The pad under the cursor joins the net-highlight set so it lights
        // up (full alpha + white outline) without dimming anything else.
        const padSet = new Set(hlPads ?? []);
        if (hoverPad && hoverPad.componentId === c.id) padSet.add(hoverPad.terminal);
        if (selectedPads) {
          for (const key of selectedPads) {
            if (key.startsWith(c.id + ":")) {
              padSet.add(key.slice(c.id.length + 1));
            }
          }
        }
        drawFootprint(
          ctx,
          shown[i],
          px,
          isSel ? "#ffffff" : "#ffcd11",
          padSet.size > 0 ? padSet : undefined,
          isDimmed,
          (padNumber) => {
            const term = c.terminals?.find((t) => t.number === padNumber);
            return term?.netId ? netColorMap.get(term.netId) : undefined;
          },
        );
      }
      const ghost =
        armed() && pcb()?.pxPerMm
          ? (() => {
              const c = createInstance(pcb()!, armed()!, cursor, targetPlacementLayer());
              c.rotation = placementRotation();
              ctx.save();
              ctx.globalAlpha = 0.5;
              drawFootprint(ctx, c, px, "#ffcd11");
              ctx.restore();
              return c;
            })()
          : undefined;
      // Overlap notification: dashed danger outlines around components whose
      // footprint extents collide or nearly do — including the placement
      // ghost, so a bad drop is flagged before it happens.
      const pairs = componentProximities(ghost ? [...shown, ghost] : shown, px);
      if (pairs.length) {
        const offenders = new Set<ElectricalComponent>();
        for (const pair of pairs) {
          offenders.add(pair.a);
          offenders.add(pair.b);
        }
        const lineWidth = 1.5 / Math.max(scale, 1e-6);
        ctx.save();
        ctx.strokeStyle = "#e5484d";
        ctx.lineWidth = lineWidth;
        ctx.setLineDash([lineWidth * 2.5, lineWidth * 2]);
        for (const c of offenders) {
          // Dimmed (net-highlight) footprints keep their muted look.
          if (
            highlightNet &&
            !c.terminals.some((t) => t.netId === highlightNet)
          )
            continue;
          const box = componentWorldBounds(c, px);
          if (!box) continue;
          ctx.strokeRect(
            box.minX,
            box.minY,
            box.maxX - box.minX,
            box.maxY - box.minY,
          );
        }
        ctx.restore();
      }
    },
    key: (key: string) => {
      if (key.toLowerCase() === "r" && armed()) {
        setPlacementRotation((n) => (n + 90) % 360);
        changed();
        return true;
      }
      if (key === "Escape") {
        const wasArmed = Boolean(armed());
        drag = null;
        setArmed(undefined);
        setSelected("");
        changed();
        return wasArmed;
      }
      if (key === "Delete" && current()) {
        remove();
        return true;
      }
      return false;
    },
  };
}
