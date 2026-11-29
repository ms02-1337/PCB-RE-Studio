import { collectPcbIssues } from "../issues";
import { sameComponentIssueInputs, sameCopperGeometry } from "../visual/copperGeometry";
import { prepareNetAssignment, type NetAssignment } from "../visual/netAssignment";
import { createElectricalConnectivity, pruneComponentReferences } from "./actions";
import { netEditDraft, geometryEditDraft } from "../visual/netEdits";
import { batch, createSignal, createEffect, createMemo, onCleanup, For, Index, Show } from "solid-js";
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
  padPoint,
  terminalNumbers,
} from "./domain";
import { mergeNets, ncContacts } from "../visual/copper";
import { layerLabel, visualId, type OverlayVisibility, type VisualPcb } from "../visual/model";
import { NetSelector } from "../visual/NetSelector";
import { ComponentManager } from "./ComponentManager";
import { prepareComponentReplacement } from "./componentReplacement";
import { ActionIcon } from "../ActionIcon";

/** Symbol pin name mapped to a pad ("GND", "VCC", …): the pin's function. */
function pinFunctionality(c: ElectricalComponent, pad: string): string | undefined {
  const mapped = c.definition.pinMap[pad];
  if (!mapped) return undefined;
  return (c.definition.symbol?.units ?? [])
    .flatMap((u) => u.pins)
    .find((p) => p.number === mapped)?.name || undefined;
}
export function createComponentEditor(
  store: PlacementStore,
  layer: () => string,
  active: () => boolean,
  changed: () => void,
  selectLayer: (id: string) => void = () => {},
  /** View-only overlay filter for placed components; absent = visible. */
  visibility?: OverlayVisibility,
  /** View-only gate for footprint annotation: references (U1) and footprint
   * text. Absent = shown. Never affects bounds, hit testing or nets. */
  showLabels?: () => boolean,
) {
  const pcb = store.visual.activePcb,
    [selected, setSelected] = createSignal(""),
    // Pad row currently highlighted in the inspector, as "componentId:terminal".
    [padFocus, setPadFocus] = createSignal(""),
    [manager, setManager] = createSignal(false),
    [replacement, setReplacement] = createSignal<string[]>([]),
    [armed, setArmed] = createSignal<ComponentDefinition>(),
    [placementGeneration, setPlacementGeneration] = createSignal(0),
    [placementRotation, setPlacementRotation] = createSignal(0),
    [placementFlip, setPlacementFlip] = createSignal(false),
    [error, setError] = createSignal(""),
    [pending, setPending] = createSignal<{
      next: VisualPcb;
      old: VisualPcb;
      ids: string[];
      seeds: string[];
      resume?: () => void;
      assignment?: NetAssignment;
      assignmentSession?: number;
      returnFocus?: HTMLElement;
    } | null>(null),
    [survivor, setSurvivor] = createSignal("");
  let cursor: Point = { x: 0, y: 0 },
    drag: { id: string; start: Point; origin: VisualPcb } | null = null,
    session = "";
  let pendingNetSelect: HTMLSelectElement | undefined;
  createEffect(()=>{const state=pending();if (state?.assignment) queueMicrotask(()=>{if (pending()===state) pendingNetSelect?.focus();});});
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
  const issueInputs = createMemo(pcb,undefined,{equals:sameComponentIssueInputs});
  const persistentIssues = createMemo(() => store.electrical.enabled
    ? (store.electrical.diagnostics()[pcb()?.id??""]?.data.issues??[]).filter(i=>i.category==="Component issues")
    : active() && issueInputs() ? collectPcbIssues(issueInputs()!,["Component issues"]) : []);
  createEffect(() => {
    const key = store.projectSession() + ":" + pcb()?.id;
    if (key !== session) {
      session = key;
      setSelected("");
      setPadFocus("");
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
  const copy = () => geometryEditDraft(pcb()!);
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
        if (values.includes(p) && Object.values(c.definition.pinMap).some(v=>!v))
          c.definition = {...c.definition, pinMap: Object.fromEntries(
            Object.entries(c.definition.pinMap).filter(([, v]) => Boolean(v)),
          )};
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
  const confirmNc = (next: VisualPcb, old: VisualPcb, addedComponent?: string) => {
    if (!next.components?.some(c => c.terminals.some(t => t.nc))) return true;
    if (sameCopperGeometry(next,old)) return true;
    const contacts=ncContacts(next,addedComponent ? new Set([addedComponent]) : undefined);
    if (!contacts.length) return true;
    const prior = new Set(ncContacts(old)),
      conflicts = contacts.filter((id) => !prior.has(id));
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
  /** Commits structure/field edits. Ordinary movement/placement does not adopt
   * netted copper underneath it. Explicit net assignment uses its own staged
   * substitution plan; geometry conflicts still require confirmation here. */
  const commit = (next: VisualPcb, seeds: string[], adoptNet = true, addedComponent?: string) => {
    const old = pcb();
    if (!old || old.id !== next.id) return;
    if (store.electrical.enabled) {
      store.electrical.edit(old,next,seeds,true,adoptNet,false,addedComponent);
      changed();
      return;
    }
    if (!validBoards([next])) return;
    if (!confirmNc(next, old, addedComponent)) return;
    const members = createElectricalConnectivity(next);
    for (const seed of seeds) {
      const group = members([seed]);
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
      if (adoptNet && ids[0]) for (const c of group) c.netId = ids[0];
    }
    if (pcb() === old) store.visual.replacePcb(next);
  };
  const applyBatch = (values: VisualPcb[], origin = store.doc()) => {
    if(store.electrical.enabled){if(store.doc()===origin)store.visual.replacePcbs(values);return;}
    if (store.doc() !== origin || !validBoards(values)) return;
    for (const next of values) {
      const old = store.visual.editor()?.pcbs.find((p) => p.id === next.id);
      if (old && !confirmNc(next, old)) return;
      const members = createElectricalConnectivity(next);
      for (const c of next.components ?? [])
        for (const t of c.terminals) {
          const group = members([c.id + ":" + t.number]),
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
    // Only edits changing a terminal net may adopt contacted copper. Ordinary
    // rotation, layer and field edits must not silently join it.
    const netsBefore = c.terminals.map((t) => t.netId ?? "");
    fn(c, next);
    const adoptNet = c.terminals.some(
      (t, i) => (t.netId ?? "") !== netsBefore[i],
    );
    commit(
      next,
      c.terminals.map((t) => c.id + ":" + t.number),
      adoptNet,
    );
  };
  const advanceAssignment = (
    assignment: NetAssignment,
    assignmentSession: number,
    returnFocus?: HTMLElement,
  ) => {
    if (
      pcb() !== assignment.previous ||
      store.projectSession() !== assignmentSession
    )
      return;
    const ids = assignment.conflict();
    if (ids)
      batch(() => {
        setSurvivor(ids[0]);
        setPending({
          old: assignment.previous,
          next: assignment.next,
          ids,
          seeds: [],
          assignment,
          assignmentSession,
          returnFocus,
        });
      });
    else {
      store.visual.replacePcb(assignment.next);
      queueMicrotask(() => {
        if (returnFocus?.isConnected) returnFocus.focus();
      });
    }
  };
  const assignComponentNet = (terminal: string, id?: string, name?: string) => {
    const previous = pcb(),
      c = current();
    if (!previous || !c) return;
    if (store.electrical.enabled) {
      store.electrical.enqueue(previous.id,{kind:"assign",targets:{padIds:[`${c.id}:${terminal}`]},netId:id,name},"Assign pad net");
      return;
    }
    try {
      const assignment = prepareNetAssignment(
        previous,
        { padIds: [`${c.id}:${terminal}`] },
        id,
        name,
      );
      if (!assignment) return;
      const returnFocus =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : undefined;
      if (
        assignment.clearedNc &&
        !confirm(
          `Clear NC on ${assignment.clearedNc} terminal(s) and assign their connected nets?`,
        )
      )
        return;
      advanceAssignment(assignment, store.projectSession(), returnFocus);
    } catch (error) {
      setError(
        error instanceof Error ? error.message : "The net could not be assigned.",
      );
    }
  };
  const cancelPending = () => {
    const restore = pending()?.returnFocus;
    setPending(null);
    queueMicrotask(() => {
      if (restore?.isConnected) restore.focus();
    });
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
    // Placement only positions a fresh component: pads touching existing
    // copper do not adopt its net (adoption is a net-edit side effect).
    commit(next, c.terminals.map((t) => c.id + ":" + t.number), false);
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
    // Prunes trace pad anchors, schematic units, anchored labels and wires —
    // including mid-wire `connections` anchors, which native save rejects as
    // dangling exactly like start/end anchors.
    pruneComponentReferences(next, [c.id]);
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
    const snapshot = structuredClone(d);
    snapshot.pinMap = Object.fromEntries(Object.entries(snapshot.pinMap).filter(([, value]) => Boolean(value)));
    setArmed(snapshot);
    setPlacementRotation(0);
    setPlacementFlip(false);
    setPlacementGeneration(n => n + 1);
    changed();
  };
  return {
    arm,
    placementGeneration,
    placementActive: () => Boolean(armed()),
    selected,
    setSelected: (id: string) => setSelected(id),
    /** Selects a component and focuses its pad row in the inspector table. */
    focusPad: (componentId: string, terminal: string) => {
      setSelected(componentId);
      setPadFocus(`${componentId}:${terminal}`);
    },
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

      const componentIssues = createMemo(() => {
        const c = current();
        return [
          ...(error() ? [error()] : []),
          ...persistentIssues().filter(i => i.category === "Component issues" && (i.severity === "Warning" || i.target?.componentIds?.includes(c?.id ?? ""))).map(i => i.message),
        ];
      });

      // One pad row: pad number, the mapped symbol pin's function, its net and
      // the NC flag. A canvas pad click focuses and highlights the row.
      const TerminalRow = (p: { c: ElectricalComponent; t: ElectricalComponent["terminals"][number] }) => {
        let row: HTMLTableRowElement | undefined;
        const focused = () => padFocus() === `${p.c.id}:${p.t.number}`;
        createEffect(() => {
          if (focused() && row) {
            row.scrollIntoView?.({ block: "nearest" });
            row.focus();
          }
        });
        const functionality = () => pinFunctionality(p.c, p.t.number);
        return (
          <tr ref={row} tabindex={-1} classList={{ "component-pad-focus": focused() }}>
            <td class="component-pad-number-cell">{p.t.number}</td>
            <td class="component-pad-functionality-cell">
              <Show
                when={functionality()}
                fallback={
                  p.c.definition.pinMap[p.t.number] ? "—" : <span class="component-pad-unmapped">Unmapped</span>
                }
              >
                {(name) => (
                  <span class="component-pad-function" title={`Pin ${p.c.definition.pinMap[p.t.number]}`}>
                    {name()}
                  </span>
                )}
              </Show>
            </td>
            <td>
              <NetSelector
                compact
                nets={() => pcb()?.nets ?? []}
                value={() => p.t.netId ?? ""}
                ariaLabel={`Net for ${p.c.reference} pad ${p.t.number}`}
                onChange={(id) => assignComponentNet(p.t.number,id || undefined)}
                onAdd={(name) => assignComponentNet(p.t.number,undefined,name)}
              />
            </td>
            <td>
              <input
                type="checkbox"
                aria-label={`NC ${p.c.reference} pad ${p.t.number}`}
                checked={p.t.nc}
                onChange={(e) => {
                  if (
                    e.currentTarget.checked &&
                    p.t.netId &&
                    !confirm("Detach net and mark pin NC?")
                  )
                    return;
                  update((v, next) => {
                    const term = v.terminals.find(
                      (x) => x.number === p.t.number,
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
        );
      };

      return (
        <Show when={current()?.id} keyed>
          {(id) => {
            // Retain the controls for this selection while immutable edits replace
            // its data. Keep its last value until Show disposes a removed selection.
            const c = createMemo<ElectricalComponent>(previous => {
              const next = current();
              return next?.id === id ? next : previous;
            }, current()!);
            const layerOptions = createMemo(() => componentLayers(c().layerId),undefined,{
              equals: (a,b) => a.length === b.length && a.every((item,i) => item.id === b[i].id && item.label === b[i].label),
            });
            return (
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
                      value={c()[key]}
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
                    title={c().definition.footprint.name}
                  >
                    {c().definition.footprint.name}
                  </strong>
                </p>
                <button
                  type="button"
                  class="component-action-icon-btn"
                  aria-label="Change footprint / symbol"
                  title="Change footprint / symbol"
                  disabled={c().locked}
                  onClick={() => open([c().id])}
                >
                  <ActionIcon name="replace" />
                </button>
              </div>
              <p class="component-symbol-text">
                Symbol: {c().definition.symbol?.name ?? "Generic - unresolved"}
              </p>
              <label>
                Layer
                <select
                  disabled={c().locked}
                  aria-label="Component layer"
                  value={c().layerId}
                  onChange={(e) => {
                    const newLayerId = e.currentTarget.value;
                    update((v, next) => {
                      // Front↔back moves auto-set mirroring (KiCad convention):
                      // a part seen through the board has mirrored local X.
                      // Flip changes pad positions, so anchored trace endpoints
                      // follow via the same moveAttached contract as rotation.
                      const back = next.layers[next.layers.length - 1];
                      const old = structuredClone(v);
                      v.layerId = newLayerId;
                      v.flip = newLayerId === back ? true : undefined;
                      moveAttached(old, v, next);
                    });
                    selectLayer(newLayerId);
                  }}
                >
                  <For each={layerOptions()}>
                    {(l) => <option value={l.id}>{l.label}</option>}
                  </For>
                </select>
              </label>
              <button
                type="button"
                class="component-lock-btn"
                aria-pressed={c().flip ? "true" : "false"}
                disabled={c().locked}
                title={c().flip ? "Unmirror component" : "Mirror component (back-side view)"}
                onClick={() =>
                  update((v, next) => {
                    // Manual mirror, same moveAttached contract as rotation:
                    // anchored trace endpoints re-pin to the mirrored pads.
                    const old = structuredClone(v);
                    v.flip = v.flip ? undefined : true;
                    moveAttached(old, v, next);
                  })
                }
              >
                <ActionIcon name="Mirror" />{c().flip ? "Mirrored" : "Mirror"}
              </button>
              <For each={["rotation", "scale"] as const}>
                {(key) => (
                  <label class="component-numeric-field">
                    <span class="component-numeric-label">{numericLabels[key]}</span>
                    <div class="component-numeric-row">
                      <input
                        type="number"
                        step="0.1"
                        aria-label={`Component ${key}`}
                        value={c()[key]}
                        disabled={c().locked}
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
                        disabled={c().locked}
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
                        disabled={c().locked}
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
                value={() => c().markingId}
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
                    <th class="component-pad-head-pad">Pad</th>
                    <th class="component-pad-head-func">Func</th>
                    <th class="component-pad-head-net">Net</th>
                    <th class="component-pad-head-nc">NC</th>
                  </tr>
                </thead>
                <tbody>
                  <Index each={c().terminals}>
                    {(t) => <TerminalRow c={c()} t={t()} />}
                  </Index>
                </tbody>
              </table>
              <div class="component-inspector-actions">
                <button
                  type="button"
                  class="component-nav-btn"
                  onClick={() => {
                    sessionStorage.setItem(
                      "electrical-schematic-navigation",
                      JSON.stringify({ componentId: c().id }),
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
                  aria-pressed={c().locked ? "true" : "false"}
                  title={c().locked ? "Unlock component" : "Lock component"}
                  onClick={() =>
                    update((v) => {
                      v.locked = !v.locked;
                    })
                  }
                >
                  <ActionIcon name="Lock" />{c().locked ? "Locked" : "Lock"}
                </button>
                <button
                  type="button"
                  class="component-action-icon-btn danger"
                  disabled={c().locked}
                  aria-label="Delete component"
                  title={c().locked ? "Component is locked" : "Delete component"}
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
          );}}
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
                onKeyDown={event=>{
                  if (event.key==="Escape") {event.stopPropagation();cancelPending();}
                  if (event.key==="Tab") {
                    const items=[...event.currentTarget.querySelectorAll<HTMLElement>("button,select")];
                    if (event.shiftKey && document.activeElement===items[0]) {event.preventDefault();items.at(-1)?.focus();}
                    else if (!event.shiftKey && document.activeElement===items.at(-1)) {event.preventDefault();items[0]?.focus();}
                  }
                }}
              >
                <header class="dialog-header">
                  <h2>Join component nets</h2>
                </header>
                <div class="dialog-content">
                  <p>
                    {state.assignment
                      ? `${state.next.nets?.find(n=>n.id===state.ids[1])?.name} → ${state.next.nets?.find(n=>n.id===state.ids[0])?.name}: replace this net throughout the PCB. Cancel discards the entire assignment.`
                      : "This edit joins assigned nets. Select the net to retain."}
                  </p>
                  <select
                    ref={pendingNetSelect}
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
                  <button onClick={cancelPending}>
                    Cancel
                  </button>
                  <button
                    onClick={() => {
                      if (pcb() === state.old) {
                        if (state.assignment) {
                          if (store.projectSession()!==state.assignmentSession) {cancelPending();return;}
                          const error=state.assignment.validate(survivor());if (error) {setError(error);return;}
                          state.assignment.accept(survivor());setPending(null);
                          advanceAssignment(state.assignment,state.assignmentSession!,state.returnFocus);
                          return;
                        }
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
                    if (store.electrical.enabled) {
                      const ids = new Set(replacement());
                      const edits = (store.visual.editor()?.pcbs ?? []).flatMap(p =>
                        (p.components ?? []).filter(c => ids.has(c.id)).map(c => ({
                          pcbId: p.id,
                          edit: { kind: "replace" as const, componentId: c.id, definition: d },
                        })),
                      );
                      if (edits.length && store.electrical.enqueue(edits[0].pcbId, { kind: "batch", edits }, "Replace component definitions")) setManager(false);
                      return;
                    }
                    const result = { boards: [] as VisualPcb[], detached: [] as string[], nc: [] as string[] };
                    try {
                      for (const board of store.visual.editor()?.pcbs ?? []) {
                        let next = board;
                        for (const id of replacement().filter(id => board.components?.some(c => c.id === id))) {
                          const plan = prepareComponentReplacement(next, id, d);
                          next = plan.next;
                          result.detached.push(...plan.detached);
                          result.nc.push(...plan.newNcContacts);
                        }
                        if (next !== board) result.boards.push(next);
                      }
                    } catch (error) { setError(error instanceof Error ? error.message : "Replacement failed."); return; }
                    if (
                      result.detached.length &&
                      !confirm(
                        `Detach removed connected terminals: ${result.detached.join(", ")}?`,
                      )
                    )
                      return;
                    if (result.nc.length && !confirm(`Clear NC on ${result.nc.length} contacted terminals and connect?`)) return;
                    for (const board of result.boards) for (const c of board.components ?? []) for (const t of c.terminals)
                      if (result.nc.includes(`${c.id}:${t.number}`)) t.nc = false;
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
        const previous = pcb()!;
        const next = store.electrical.enabled ? {
          ...previous,
          components: [...(previous.components ?? [])],
          schematic: previous.schematic ? { ...previous.schematic, units: [...previous.schematic.units] } : undefined,
        } : netEditDraft(previous),
          c = createInstance(next, armed()!, p, targetPlacementLayer(next), true);
        if (!store.electrical.enabled && next.schematic) next.schematic.units = [...next.schematic.units];
        c.rotation = placementRotation();
        if (placementFlip()) c.flip = true;
        (next.components ??= []).push(c);
        ensureSchematic(next);
        // Fresh placement: pads do not adopt nets from copper they touch.
        commit(
          next,
          c.terminals.map((t) => c.id + ":" + t.number),
          false,
          c.id,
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
      if (pcb() !== d.origin || (p.x === d.start.x && p.y === d.start.y)) return;
      const next = copy(),
        c = next.components?.find((c) => c.id === d.id);
      if (!c) return;
      const before = structuredClone(c);
      c.x += p.x - d.start.x;
      c.y += p.y - d.start.y;
      moveAttached(before, c, next);
      // Moving a component over vias/zones/traces must not silently assign
      // their nets to the pads; only explicit net edits adopt.
      commit(
        next,
        c.terminals.map((t) => c.id + ":" + t.number),
        false,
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
      const pendingIds=store.electrical.pendingIds(pcb()?.id??"");
      const transform=typeof ctx.getTransform==="function"?ctx.getTransform():undefined;
      for (const [i, c] of visible.entries()) {
        const box=componentWorldBounds(shown[i],px);
        if(transform&&box&&ctx.canvas){
          const corners=[{x:box.minX,y:box.minY},{x:box.maxX,y:box.minY},{x:box.maxX,y:box.maxY},{x:box.minX,y:box.maxY}].map(p=>({x:transform.a*p.x+transform.c*p.y+transform.e,y:transform.b*p.x+transform.d*p.y+transform.f}));
          if(corners.every(p=>p.x < -32)||corners.every(p=>p.x > ctx.canvas.width+32)||corners.every(p=>p.y < -32)||corners.every(p=>p.y > ctx.canvas.height+32))continue;
        }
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
          showLabels?.() ?? true,
          true, // unassignedPadStyle: netless pads render black with a white border
          layer(),
        );
        if(c.layerId===layer()&&pendingIds.has(c.id)&&box){ctx.save();ctx.strokeStyle="#ffffff";ctx.lineWidth=2/scale;ctx.setLineDash([5/scale,4/scale]);ctx.strokeRect(box.minX,box.minY,box.maxX-box.minX,box.maxY-box.minY);ctx.restore();}
      }
      const ghost =
        armed() && pcb()?.pxPerMm
          ? (() => {
              const c = createInstance(pcb()!, armed()!, cursor, targetPlacementLayer(), true);
              c.rotation = placementRotation();
              if (placementFlip()) c.flip = true;
              ctx.save();
              ctx.globalAlpha = 0.5;
              drawFootprint(ctx, c, px, "#ffcd11", undefined, false, undefined, showLabels?.() ?? true, true, layer());
              ctx.restore();
              return c;
            })()
          : undefined;
      // Overlap notification: dashed danger outlines around components whose
      // footprint extents collide or nearly do — including the placement
      // ghost, so a bad drop is flagged before it happens.
      const byId=new Map(shown.map(c=>[c.id,c]));
      const pairs = store.electrical.enabled
        ? (store.electrical.diagnostics()[pcb()?.id??""]?.data.overlaps??[]).flatMap(([a,b])=>{
          const first=byId.get(a),second=byId.get(b);return first&&second?[{a:first,b:second}]:[];
        })
        : componentProximities(ghost ? [...shown, ghost] : shown, px);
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
          if (c.layerId !== layer()) continue;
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
      // F mirrors the placement ghost across its local X axis — the only way
      // to express a back-side part whose pin 1 sits on the mirrored side.
      if (key.toLowerCase() === "f" && armed()) {
        setPlacementFlip((f) => !f);
        changed();
        return true;
      }
      // R with a placed selection rotates it 90° clockwise. Locked parts are
      // read-only: they leave the key to other handlers (false, not consumed).
      if (key.toLowerCase() === "r" && current() && !current()!.locked) {
        update((v, next) => {
          // Same contract as the numeric rotation field: capture the old pose
          // so traces anchored to this component's pads follow the rotation
          // instead of detaching (their endpoints re-pin to the new pad
          // centers in the same single mutation).
          const old = structuredClone(v);
          v.rotation = ((v.rotation + 90) % 360 + 360) % 360;
          moveAttached(old, v, next);
        });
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
