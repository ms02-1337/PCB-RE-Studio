import { electricalMembers } from "../electrical/actions";
import { COPPER_BORDER, COPPER_BORDER_PX, HOVER_BORDER, SELECTED_BORDER, SELECTED_BORDER_PX, drawViaBorder } from "./copperAppearance";
import { componentPose, copperPose } from "../electrical/background/protocol";
import { netEditDraft, geometryEditDraft } from "./netEdits";
import { sameCopperGeometry } from "./copperGeometry";
import { prepareNetAssignment, type NetAssignment, type NetAssignmentTargets } from "./netAssignment";
import { padPoint, componentContains } from "../electrical/domain";
import { createEffect, createSignal, createMemo, For, onMount, Show } from "solid-js";
import type { PlacementStore } from "../placement/store";
import { ActionIcon } from "../ActionIcon";
import type { Point } from "../placement/projectDoc";
import {
  layerLabel,
  visualId,
  type OverlayKind,
  type OverlayVisibility,
  type VisualPcb,
  type CopperTrace,
  type CopperZone,
  type CopperVia,
  type PadAnchor,
} from "./model";
import {
  openTraceEnds,
  padConductors,
  area,
  mirrorZonePoints,
  copperIndex,
  queryCopperTree,
  type Bounds,
  distance,
  inside,
  length,
  mergeNets,
  newNet,
  project,
  validPolygon,
  zoneCensus,
  ncContacts,
  type PadConductor,
  type Conductor,
} from "./copper";
import { NetSelector } from "./NetSelector";
import { loadCopperDefaults, type CopperDefaults } from "./defaults";
import {
  clipAroundDrills,
  drawCopperHandles,
  drawTraceDraft,
  drawZoneDraft,
  drawZoneHatching,
  hitCopperHandle,
  type CopperPath,
  type Drill,
} from "./copperHandles";

type Element = CopperTrace | CopperZone | CopperVia;
type Mode = "select" | "trace" | "zone" | "via";

/** Draws a white circle with a solid center point for hovering a via, trace
 * or component pad. */
function drawHoverReticle(
  ctx: CanvasRenderingContext2D,
  center: Point,
  radius: number,
  scale: number,
) {
  ctx.save();
  // White circle outline (unfilled)
  ctx.beginPath();
  ctx.arc(center.x, center.y, radius, 0, Math.PI * 2);
  ctx.strokeStyle = "#ffffff";
  ctx.globalAlpha = 1;
  ctx.lineWidth = 1.5 / scale;
  ctx.stroke();

  // Solid white point in the center
  ctx.beginPath();
  const pointRadius = Math.max(0.5 / scale, Math.min(2 / scale, radius * 0.3));
  ctx.arc(center.x, center.y, pointRadius, 0, Math.PI * 2);
  ctx.fillStyle = "#ffffff";
  ctx.globalAlpha = 1;
  ctx.fill();
  ctx.restore();
}

/** The layer a scene opens on: the first stack entry that still shows a
 * photograph. A saved project whose front photos are hidden (or whose first
 * visible photo lives deeper in the stack) opens on the layer the user will
 * actually see; hidden or fully transparent photos and layer-less photos
 * never count. Falls back to the front layer when nothing is visible. */
const firstShownLayer = (p: VisualPcb | undefined): string =>
  p?.layers.find((l) =>
    p.images.some((i) => i.visible && i.opacity > 0 && i.layerId === l),
  ) ??
  p?.layers[0] ??
  "";

export function createCopperEditor(
  store: PlacementStore,
  enabled: () => boolean,
  changed: () => void,
  activate: () => void = () => {},
  placeComponent: () => void = () => {},
  /** View-only overlay filters; absent = every family visible. */
  visibility?: OverlayVisibility,
) {
  const pcb = store.visual.activePcb;
  const geometry = createMemo(pcb, undefined, { equals: sameCopperGeometry });
  const openEnds = createMemo(() =>
    store.electrical.enabled ? store.electrical.diagnostics()[pcb()?.id??""]?.data.openEnds??[] : geometry() ? openTraceEnds(geometry()!) : [],
  );
  function backgroundIndex() {
    const current=geometry();if(!current)return null;
    const data=store.electrical.diagnostics()[current.id]?.data;
    const unchanged=new Set((current.components??[]).filter(c=>data?.componentDefinitions[c.id]===c.definition&&data?.componentPoses[c.id]===componentPose(c,current.pxPerMm)).map(c=>c.id));
    const copper = [...(current.traces ?? []), ...(current.vias ?? [])];
    const unchangedCopper = new Set(copper.filter(c => data?.copperPoses[c.id] === copperPose(c)).map(c => c.id));
    const changedPads=padConductors({...current,components:current.components?.filter(c=>!unchanged.has(c.id))});
    const changed = copperIndex(current, [...copper.filter(c => !unchangedCopper.has(c.id)), ...changedPads]);
    return { query: (box: Bounds) => [
      ...queryCopperTree(data?.spatial, box).filter(c => "padTerminal" in c ? unchanged.has(c.attachment.componentId) : unchangedCopper.has(c.id)),
      ...changed.query(box),
    ] };
  }
  const spatialGeometry = createMemo(() =>
    store.electrical.enabled ? backgroundIndex() : geometry() ? copperIndex(geometry()!) : null,
  );
  const viaGeometry = createMemo(() => geometry()?.vias, undefined, {equals:(a,b)=>a===b});
  const viaIndex = createMemo(() => {
    const vias=viaGeometry();
    return vias?.length ? copperIndex(geometry()!, vias) : undefined;
  });
  const liveMembers = createMemo(() => ({
    copper: new Map(
      [...(pcb()?.traces ?? []), ...(pcb()?.vias ?? [])].map((c) => [c.id, c]),
    ),
    terminals: new Map<string, { netId?: string }>(
      (pcb()?.components ?? []).flatMap((c) =>
        c.terminals.map((t) => [`${c.id}:${t.number}`, t] as const),
      ),
    ),
  }));
  // Keep the spatial geometry, but bind every query to CURRENT net metadata.
  // Cached pad conductors otherwise retain getters for an older undo snapshot.
  const spatial = () => {
    const index = spatialGeometry();
    if (!index) return null;
    return {
      query: (box: Parameters<typeof index.query>[0]) => {
        const live = liveMembers();
        return index.query(box).map((c): Conductor => {
          if (!("padTerminal" in c)) return live.copper.get(c.id) ?? c;
          const terminal = live.terminals.get(c.padTerminal);
          return {
            ...c,
            get netId() {
              return terminal?.netId;
            },
            set netId(value: string | undefined) {
              if (terminal) terminal.netId = value;
            },
          };
        });
      },
    };
  };
  const [layer, setLayer] = createSignal("");
  const [mode, setMode] = createSignal<Mode>("select");
  const [selected, setSelected] = createSignal<string | null>(null);
  const [highlight, setHighlight] = createSignal("");
  const [hoverNet, setHoverNet] = createSignal("");
  // Element hover (PCBRevEng-style): the trace/via/zone under the cursor and
  // the component pad under the cursor each get a bright white circle in
  // select mode. View-only, like the net hover — never touches the document.
  const [hover, setHover] = createSignal<
    { id: string; point: Point } | null
  >(null, { equals: (a, b) => a?.id === b?.id });
  const [hoverPad, setHoverPad] = createSignal<
    { componentId: string; terminal: string; center: Point; radius: number } | null
  >(null, {
    equals: (a, b) =>
      a?.componentId === b?.componentId && a?.terminal === b?.terminal,
  });
  const activeHighlight = () => hoverNet() || highlight();
  // Placement parameters start from the persisted user defaults; the
  // settings modal can push new defaults mid-session (in-progress drafts
  // already captured their width at start, so they are unaffected).
  const initialDefaults = loadCopperDefaults();
  const [width, setWidth] = createSignal(initialDefaults.traceWidthMm),
    [diameter, setDiameter] = createSignal(initialDefaults.viaDiameterMm),
    [drill, setDrill] = createSignal(initialDefaults.viaDrillMm);
  const [placementNet, setPlacementNet] = createSignal("");
  const [message, setMessage] = createSignal("");
  const [modal, setModal] = createSignal<{
    title: string;
    choices: { id: string; name: string }[];
    confirm: (id: string, name: string) => void;
    /** Runs when the dialog is dismissed without confirming (Cancel button,
     * Escape or backdrop). */
    cancel?: () => void;
    description?: string;
    validate?: (id:string,name:string) => string | undefined;
    returnFocus?: HTMLElement;
  } | null>(null);
  const [choice, setChoice] = createSignal(""),
    [netName, setNetName] = createSignal("");
  /** Overlay families are fully hidden: not drawn, not hit, not snapped. */
  const kindVisible = (kind: OverlayKind) => visibility?.isVisible(kind) ?? true;
  const revealKind = (kind: OverlayKind) => visibility?.reveal(kind);
  const kindOpacity = (kind: OverlayKind) => (visibility?.opacity ? visibility.opacity(kind) : 1);
  let draftStartPad: PadAnchor | undefined, draftEndPad: PadAnchor | undefined;
  let draftStartTarget: string | undefined, draftEndTarget: string | undefined;
  let points: Point[] = [],
    cursor: Point | null = null,
    draftLayer = "",
    draftWidth = 0,
    draftNet = "",
    origin: VisualPcb | undefined;
  let drag: {
    start: Point;
    element: Element;
    vertex: number;
    inserted: boolean;
    pcb: VisualPcb | undefined;
  } | null = null;
  let revision: VisualPcb | undefined;
  let projectSession = -1;
  const elements = (): Element[] => [
    ...(kindVisible("traces") ? pcb()?.traces ?? [] : []),
    ...(kindVisible("vias") ? pcb()?.vias ?? [] : []),
    ...(kindVisible("zones") ? pcb()?.zones ?? [] : []),
  ];
  const element = () => elements().find((e) => e.id === selected());
  const censusInputs = createMemo(() => {
    const p = geometry(), e = element();
    return p && e && "points" in e && !("width" in e) ? {p, zone:e} : undefined;
  }, undefined, {equals:(a,b)=>a===b || Boolean(a && b && a.p===b.p &&
    a.zone.id===b.zone.id && a.zone.points===b.zone.points && a.zone.layerId===b.zone.layerId)});
  const selectedZoneCensus = createMemo(() => {
    const input = censusInputs();
    return input ? zoneCensus(input.p, input.zone) : {traces:0, vias:0};
  });
  const cancel = () => {
    points = [];
    cursor = null;
    drag = null;
    origin = undefined;
    setHoverNet("");
    setHover(null);
    setHoverPad(null);
    changed();
  };
  const setActiveLayer = (id: string) => {
    cancel();
    setLayer(id);
    setSelected(null);
    setHoverNet("");
    setHover(null);
    setHoverPad(null);
  };
  /** Select an element, switch to its layer and light its whole net — the
   * shared landing behavior for net-navigation requests from the Nets tab,
   * the sidebar nets browser and stale sessionStorage handoffs. Revealing a
   * hidden family first keeps the landing visible. */
  const locate = (elementId: string, netId: string, layerId?: string) => {
    cancel();
    setMode("select");
    const p = pcb();
    if (p?.traces?.some((t) => t.id === elementId)) revealKind("traces");
    else if (p?.vias?.some((v) => v.id === elementId)) revealKind("vias");
    else if (p?.zones?.some((z) => z.id === elementId)) revealKind("zones");
    if (layerId && p?.layers.includes(layerId)) setLayer(layerId);
    setSelected(elementId);
    setHighlight(netId);
    changed();
  };
  createEffect(() => {
    const p = pcb();
    if (p?.id !== revision?.id || projectSession !== store.projectSession()) {
      projectSession = store.projectSession();
      // Open on the first layer the user will actually see, not blindly L1.
      setLayer(firstShownLayer(p));
      setSelected(null);
      setMode("select");
      setPlacementNet("");
      setHighlight("");
      setModal(null);
      cancel();
    }
    if (p && !p.layers.includes(layer())) setLayer(firstShownLayer(p));
    if (placementNet() && !p?.nets?.some((n) => n.id === placementNet()))
      setPlacementNet("");
    if (p !== revision) {
      if (modal()) setModal(null);
      if (drag && p !== drag.pcb) { drag = null; cursor = null; changed(); }
      revision = p;
    }
    if (!enabled()) {
      cancel();
      setModal(null);
    }
    if (enabled()) {
      const raw = sessionStorage.getItem("visual-net-navigation");
      if (raw) {
        sessionStorage.removeItem("visual-net-navigation");
        try {
          const nav = JSON.parse(raw) as {
            pcbId: string;
            elementId: string;
            layerId?: string;
            netId: string;
          };
          if (nav.pcbId === p?.id) locate(nav.elementId, nav.netId, nav.layerId);
        } catch {
          /* A stale navigation request is harmless. */
        }
      }
    }
  });
  const copy = () => geometryEditDraft(pcb()!);
  function commit(next: VisualPcb, seeds: string[], auto = false, addedCopper?: string, targets?: string[]) {
    const previous = pcb();
    if (store.electrical.enabled && previous) {
      store.electrical.edit(previous,next,seeds,false,true,auto,addedCopper,undefined,targets);
      changed();
      return;
    }
    for (const t of next.traces ?? [])
      for (const [key, index] of [
        ["startPad", 0],
        ["endPad", t.points.length - 1],
      ] as const) {
        const anchor = t[key];
        if (!anchor) continue;
        const c = next.components?.find((c) => c.id === anchor.componentId),
          p = c?.definition.footprint.pads.find(
            (p) => p.number === anchor.terminal,
          );
        if (
          !c ||
          !p ||
          distance(t.points[index], padPoint(c, p, next.pxPerMm ?? 1)) > 1e-5
        )
          delete t[key];
      }
    if (!previous || previous.id !== next.id) return;
    const validNets = new Set(next.nets?.map((n) => n.id) ?? []);
    for (const e of [
      ...(next.traces ?? []),
      ...(next.vias ?? []),
      ...(next.zones ?? []),
    ])
      if (e.netId && !validNets.has(e.netId)) delete e.netId;
    const contacts = ncContacts(next, undefined, addedCopper ? new Set([addedCopper]) : undefined);
    const previousNc = new Set(contacts.length ? ncContacts(previous) : []),
      newNc = contacts.filter((id) => !previousNc.has(id));
    if (newNc.length) {
      if (
        !window.confirm(
          `This edit contacts ${newNc.length} NC terminal(s). Clear NC and connect?`,
        )
      )
        return;
      for (const c of next.components ?? [])
        for (const t of c.terminals)
          if (newNc.includes(c.id + ":" + t.number)) t.nc = false;
    }
    const group = electricalMembers(next, seeds);
    const ids = [
      ...new Set(
        group.map((e) => e.netId).filter((id): id is string => Boolean(id)),
      ),
    ];
    const apply = (netId?: string) => {
      if (pcb() !== previous) return;
      if (netId) {
        mergeNets(next, ids, netId);
        for (const e of group) e.netId = netId;
      }
      store.visual.replaceCopper(next.id, next);
    };
    if (ids.length > 1) {
      openModal(
        "Join connected nets",
        next.nets!.filter((n) => ids.includes(n.id)),
        (id, name) => {
          if (name.trim()) {
            if (
              next.nets!.some(
                (n) =>
                  n.id !== id &&
                  !ids.includes(n.id) &&
                  n.name.toLowerCase() === name.trim().toLowerCase(),
              )
            ) {
              setMessage("Net name already exists.");
              return;
            }
            next.nets!.find((n) => n.id === id)!.name = name.trim();
          }
          apply(id);
        },
      );
      return;
    }
    apply(ids[0] ?? (auto ? newNet(next).id : undefined));
  }
  function openModal(
    title: string,
    choices: { id: string; name: string }[],
    confirm: (id: string, name: string) => void,
    cancel?: () => void,
    initialChoice?: string,
    details?: {
      description?: string;
      validate?: (id: string, name: string) => string | undefined;
      returnFocus?: HTMLElement;
    },
  ) {
    const isJoin = title.startsWith("Join");
    setChoice(
      initialChoice !== undefined
        ? initialChoice
        : isJoin
          ? (choices[0]?.id ?? "")
          : placementNet() || "",
    );
    setNetName("");
    setMessage("");
    setModal({ title, choices, confirm, cancel, ...details });
  }
  function netForZone(id: string) {
    const current = pcb();
    if (!current) return;
    openModal(
      "Zone net",
      current.nets ?? [],
      (netId, name) => {
        if (pcb() !== current) return;
        const next = netEditDraft(pcb()!);
        // Case-insensitive reuse like NetSelector: "gnd" must not fork a
        // duplicate "GND" net.
        const net = name.trim()
          ? (next.nets?.find(
              (n) => n.name.toLowerCase() === name.trim().toLowerCase(),
            ) ?? newNet(next, name))
          : next.nets?.find((n) => n.id === netId);
        next.zones!.find((z) => z.id === id)!.netId = net?.id;
        store.visual.replaceCopper(next.id, next);
      },
      () => {
        if (pcb() !== current) return;
        const next = netEditDraft(pcb()!);
        next.zones = next.zones?.filter((z) => z.id !== id);
        store.visual.replaceCopper(next.id, next);
        setSelected(null);
        setMode("select");
      },
      placementNet() || "",
    );
  }
  function finish() {
    const p = pcb();
    if (!p || (p !== origin && (!store.electrical.enabled || p.id !== origin?.id))) return cancel();
    if(store.electrical.enabled&&draftStartPad){
      const c=p.components?.find(c=>c.id===draftStartPad!.componentId),pad=c?.definition.footprint.pads.find(p=>p.number===draftStartPad!.terminal);
      if(!c||!pad||!points[0]||distance(padPoint(c,pad,p.pxPerMm??1),points[0])>1e-5)return cancel();
    }
    const clean = points.filter(
      (v, i) => !i || distance(v, points[i - 1]) > 1e-8,
    );
    const next = store.electrical.enabled ? {...p,traces:[...(p.traces??[])]} : netEditDraft(p);
    const id = visualId();
    if (mode() === "zone") {
      if (!validPolygon(clean)) {
        setMessage("Use at least three corners without crossing edges.");
        return;
      }
      if(store.electrical.enabled){
        const zone={id,layerId:draftLayer,points:clean};
        cancel();
        openModal("Zone net",p.nets??[],(netId,name)=>{
          const current=pcb();if(!current||current.id!==p.id)return;
          const draft=netEditDraft(current);
          const net=name.trim()?(draft.nets?.find(n=>n.name.toLowerCase()===name.trim().toLowerCase())??newNet(draft,name)):draft.nets?.find(n=>n.id===netId);
          (draft.zones??=[]).push({...zone,netId:net?.id});
          store.electrical.edit(current,draft,[],false,false);
          setSelected(id);
        });
        return;
      }
      (next.zones ??= []).push({ id, layerId: draftLayer, points: clean });
      cancel();
      store.visual.replaceCopper(next.id, next);
      setSelected(id);
      netForZone(id);
    } else if (clean.length >= 2) {
      (next.traces ??= []).push({
        id,
        layerId: draftLayer,
        points: clean,
        width: draftWidth,
        netId: draftNet || undefined,
        startPad: draftStartPad,
        endPad: draftEndPad,
      });
      cancel();
      commit(next, [id], true, id, [draftStartTarget,draftEndTarget].filter((target):target is string=>Boolean(target)));
      setSelected(id);
    } else cancel();
  }
  function snap(p: Point, scale: number, shift: boolean, excludeId?: string) {
    if (shift)
      return {
        point: p,
        hit: false,
        anchor: undefined as PadAnchor | undefined,
        target: undefined as string | undefined,
      };
    let anchor: PadAnchor | undefined;
    let target: string | undefined;
    let nearest = p,
      best = Infinity,
      hit = false;
    for (const e of spatial()?.query({
      left: p.x - 8 / scale,
      right: p.x + 8 / scale,
      top: p.y - 8 / scale,
      bottom: p.y + 8 / scale,
    }) ?? []) {
      if (e.id === excludeId) continue;
      if ("padTerminal" in e) {
        if (!kindVisible("components") || e.layerId !== layer()) continue;
        const d = distance(p, e.padCenter);
        if ((inside(p, e.points) || d <= 8 / scale) && d < best) {
          nearest = e.padCenter;
          anchor = e.attachment;
          target = e.attachment.componentId;
          best = d;
          hit = true;
        }
        continue;
      }
      if ("points" in e) {
        if (!kindVisible("traces") || !("width" in e) || e.layerId !== layer()) continue;
        for (let i = 1; i < e.points.length; i++) {
          const q = project(p, e.points[i - 1], e.points[i]);
          const d = distance(p, q);
          if (d <= 8 / scale + e.width / 2 && d < best) {
            anchor = undefined;
            target = e.id;
            nearest = q;
            best = d;
            hit = true;
          }
        }
      } else {
        if (!kindVisible("vias")) continue;
        const d = distance(p, e);
        if (d <= Math.max(8 / scale, e.diameter / 2) && d < best) {
          anchor = undefined;
          target = e.id;
          nearest = { x: e.x, y: e.y };
          best = d;
          hit = true;
        }
      }
    }
    return { point: nearest, hit, anchor, target };
  }
  function hitHandle(p: Point, scale: number, ids?: ReadonlySet<string>) {
    if (mode() !== "select") return undefined;
    return hitCopperHandle(elements().filter((e): e is CopperPath =>
      "points" in e && !e.locked && e.layerId === layer() && (e.id === selected() || Boolean(ids?.has(e.id)))), p, scale);
  }
  function hitViaOrTrace(p: Point, scale: number) {
    return (
      elements().find(
        (e) => !("points" in e) && distance(p, e) <= e.diameter / 2 + 5 / scale,
      ) ??
      elements().find(
        (e) =>
          "width" in e &&
          e.layerId === layer() &&
          e.points
            .slice(1)
            .some(
              (q, i) =>
                distance(p, project(p, e.points[i], q)) <=
                e.width / 2 + 5 / scale,
            ),
      )
    );
  }
  function hitZone(p: Point, scale: number) {
    return elements().find(
      (e) =>
        "points" in e &&
        !("width" in e) &&
        e.layerId === layer() &&
        (inside(p, e.points) ||
          e.points.some(
            (q, i) =>
              distance(p, project(p, q, e.points[(i + 1) % e.points.length])) <=
              5 / scale,
          )),
    );
  }
  function hit(p: Point, scale: number) {
    return (
      hitHandle(p, scale)?.element ??
      hitViaOrTrace(p, scale) ??
      hitZone(p, scale)
    );
  }
  function hitNet(p: Point, scale: number): string | undefined {
    const handle = hitHandle(p, scale)?.element;
    const topCopper = handle ?? hitViaOrTrace(p, scale);
    if (topCopper?.netId) return topCopper.netId;
    for (const c of spatial()?.query({
      left: p.x - 6 / scale,
      right: p.x + 6 / scale,
      top: p.y - 6 / scale,
      bottom: p.y + 6 / scale,
    }) ?? []) {
      if ("padTerminal" in c) {
        if (
          kindVisible("components") &&
          c.layerId === layer() &&
          (inside(p, c.points) || distance(p, c.padCenter) <= 6 / scale) &&
          c.netId
        ) {
          return c.netId;
        }
      }
    }
    const zone = hitZone(p, scale);
    if (zone?.netId) return zone.netId;
    return undefined;
  }
  /** The component pad under the cursor (same tolerance and layer/visibility
   * rules as the pad branch of hitNet) — drives the per-pad hover emphasis. */
  function hitPad(p: Point, scale: number): PadConductor | undefined {
    for (const c of spatial()?.query({
      left: p.x - 6 / scale,
      right: p.x + 6 / scale,
      top: p.y - 6 / scale,
      bottom: p.y + 6 / scale,
    }) ?? []) {
      if (
        "padTerminal" in c &&
        kindVisible("components") &&
        c.layerId === layer() &&
        (inside(p, c.points) || distance(p, c.padCenter) <= 6 / scale)
      ) {
        return c;
      }
    }
    return undefined;
  }
  function down(p: Point, scale: number, shift: boolean, button: number) {
    if (!enabled() || modal()) return false;
    if (button === 2 && points.length) {
      finish();
      return true;
    }
    if (button !== 0) return false;
    setHoverNet("");
    setHover(null);
    setHoverPad(null);
    if (mode() === "select") {
      setHighlight("");
      const handle = hitHandle(p, scale);
      const e = handle?.element ?? hit(p, scale);
      setSelected(e?.id ?? null);
      if (!e) return false;
      // Locked elements stay selectable (the inspector still offers net
      // changes and unlocking) but never drag - body or vertex.
      if (e.locked) return true;
      setMessage("");
      const vertex = handle ? handle.index + (handle.kind === "midpoint" ? 1 : 0) :
        "points" in e
          ? e.points.findIndex((q) => distance(p, q) < 8 / scale)
          : -1;
      const draft = JSON.parse(JSON.stringify(e)) as Element;
      if (handle?.kind === "midpoint" && "points" in draft) draft.points.splice(vertex, 0, { ...handle.point });
      cursor = p;
      drag = {
        pcb: pcb(),
        start: p,
        element: draft,
        vertex,
        inserted: handle?.kind === "midpoint",
      };
      return true;
    }
    if (!pcb()?.pxPerMm) return true;
    const s =
      mode() === "zone"
        ? { point: p, hit: false, anchor: undefined, target: undefined }
        : snap(p, scale, shift);
    draftEndPad = s.anchor;
    draftEndTarget = s.target;
    cursor = s.point;
    if (mode() === "via") {
      const next = copy(),
        id = visualId(),
        unit = next.pxPerMm!;
      (next.vias ??= []).push({
        id,
        x: s.point.x,
        y: s.point.y,
        diameter: diameter() * unit,
        drill: drill() * unit,
        netId: placementNet() || undefined,
      });
      commit(next, [id], false, id, s.target ? [s.target] : undefined);
      setSelected(id);
      return true;
    }
    if (!points.length) {
      draftStartPad = s.anchor;
      draftStartTarget = s.target;
      origin = pcb();
      draftLayer = layer();
      draftWidth = width() * pcb()!.pxPerMm!;
      draftNet = placementNet();
      const start = hit(p, scale);
      if (start && "width" in start) draftWidth = Number(start.width);
    }
    if (
      mode() === "zone" &&
      points.length >= 3 &&
      distance(s.point, points[0]) < 9 / scale
    ) {
      finish();
      return true;
    }
    points.push(s.point);
    if (mode() === "trace" && s.hit && points.length > 1) finish();
    changed();
    return true;
  }
  function snappedDrag(p: Point, scale: number, shift: boolean) {
    if (!drag || drag.vertex < 0 || !("width" in drag.element)) return {point:p, anchor:undefined as PadAnchor | undefined};
    const vertex = drag.element.points[drag.vertex];
    const target = snap({x:vertex.x+p.x-drag.start.x,y:vertex.y+p.y-drag.start.y},scale,shift,drag.element.id);
    return {point:{x:drag.start.x+target.point.x-vertex.x,y:drag.start.y+target.point.y-vertex.y},anchor:target.anchor};
  }
  function move(p: Point, scale: number, shift: boolean) {
    if (drag) {
      cursor = snappedDrag(p, scale, shift).point;
      changed();
      return;
    }
    if (mode() === "select" || mode() === "trace" || mode() === "via") {
      if (mode() === "select") {
        const net = hitNet(p, scale) ?? "";
        if (net !== hoverNet()) {
          setHoverNet(net);
        }
      } else if (hoverNet()) {
        setHoverNet("");
      }
      const pad = hitPad(p, scale);
      const topCopper = hitHandle(p, scale)?.element ?? hitViaOrTrace(p, scale);
      const hitComp = kindVisible("components")
        ? pcb()?.components?.find((c) =>
            componentContains(c, p, pcb()?.pxPerMm ?? 1, layer()),
          )
        : undefined;
      const zone = !topCopper && !hitComp && !pad ? hitZone(p, scale) : undefined;
      let hovered = topCopper ?? zone;
      if (pad && hovered) {
        const dPad = distance(p, pad.padCenter);
        const target = hovered;
        let dHover = Infinity;
        if (!("points" in target)) {
          dHover = distance(p, target);
        } else if ("width" in target) {
          dHover = Math.min(
            ...target.points
              .slice(1)
              .map((q, i) => distance(p, project(p, target.points[i], q))),
          );
        }
        if (dPad <= dHover) {
          hovered = undefined;
        }
      }
      setHover(hovered ? { id: hovered.id, point: p } : null);
      setHoverPad(
        pad && !hovered
          ? {
              componentId: pad.attachment.componentId,
              terminal: pad.attachment.terminal,
              center: pad.padCenter,
              radius: Math.max(
                ...pad.points.map((q) => distance(pad.padCenter, q)),
              ),
            }
          : null,
      );
    } else if (hoverNet() || hover() || hoverPad()) {
      setHoverNet("");
      setHover(null);
      setHoverPad(null);
    }
    cursor = snap(p, scale, shift).point;
    if (mode() === "zone") cursor = p;
    changed();
  }
  function up(p: Point, scale = 1, shift = false) {
    if (!drag) return;
    if (drag.inserted && distance(p, drag.start) * scale < 3) {
      drag = null; changed(); return; // a click (including nearby snap targets) never inserts a bend
    }
    const snapped = snappedDrag(p, scale, shift);
    p = snapped.point;
    const d = drag;
    drag = null;
    if (pcb() !== d.pcb) return;
    const next = copy(),
      all = [
        ...(next.traces ?? []),
        ...(next.vias ?? []),
        ...(next.zones ?? []),
      ],
      e = all.find((x) => x.id === d.element.id)!;
    const dx = p.x - d.start.x,
      dy = p.y - d.start.y;
    if (Math.hypot(dx, dy) < 1e-8) return;
    const movedIds = [e.id];
    if ("points" in e) {
      if (d.vertex >= 0) {
        if (d.inserted && "points" in d.element) e.points = d.element.points.map(q => ({ ...q }));
        const before = { ...e.points[d.vertex] };
        if (!d.inserted) for (const other of all)
          if (
            "points" in other &&
            "width" in other &&
            "width" in e &&
            !other.locked &&
            other.layerId === e.layerId
          )
            for (const q of other.points)
              if (distance(q, before) < 1e-8) {
                movedIds.push(other.id);
                q.x += dx;
                q.y += dy;
                const anchorKey = q === other.points[0] ? "startPad" : q === other.points[other.points.length-1] ? "endPad" : undefined;
                if (anchorKey) {
                  if (snapped.anchor) (other as CopperTrace)[anchorKey] = {...snapped.anchor};
                  else delete (other as CopperTrace)[anchorKey];
                }
              }
        if (!("width" in e) || d.inserted)
          e.points[d.vertex] = { x: before.x + dx, y: before.y + dy };
      } else e.points = e.points.map((q) => ({ x: q.x + dx, y: q.y + dy }));
      if (!("width" in e) && !validPolygon(e.points)) {
        setMessage("Zone edges cannot cross.");
        return;
      }
    } else {
      for (const t of next.traces ?? [])
        for (const q of t.points)
          if (distance(q, e) < 1e-8) {
            q.x += dx;
            q.y += dy;
          }
      e.x += dx;
      e.y += dy;
    }
    commit(next, movedIds);
    changed();
  }
  /** The same joint motion that release commits, kept entirely outside history. */
  function previewPoints(e: CopperPath): Point[] {
    const gesture = drag;
    if (!gesture || !cursor || gesture.vertex < 0 || !("points" in gesture.element)) return e.points;
    const dx = cursor.x - gesture.start.x, dy = cursor.y - gesture.start.y;
    const before = gesture.element.points[gesture.vertex];
    if (e.id === gesture.element.id) return gesture.element.points.map((q, i) =>
      (i === gesture.vertex || (!gesture.inserted && "width" in e && distance(q, before) < 1e-8)) ? { x: q.x + dx, y: q.y + dy } : q);
    if (!gesture.inserted && "width" in e && "width" in gesture.element && !e.locked && e.layerId === gesture.element.layerId) {
      return e.points.map(q => distance(q, before) < 1e-8 ? { x: q.x + dx, y: q.y + dy } : q);
    }
    return e.points;
  }
  const remove = () => {
    const e = element();
    if (!e) return;
    if (e.locked) {
      setMessage("Element is locked; unlock it to delete.");
      return;
    }
    const next = copy();
    next.traces = next.traces?.filter((x) => x.id !== e.id);
    next.vias = next.vias?.filter((x) => x.id !== e.id);
    next.zones = next.zones?.filter((x) => x.id !== e.id);
    store.visual.replaceCopper(next.id, next);
    setSelected(null);
  };
  function continueAssignment(plan: NetAssignment) {
    const session = store.projectSession();
    const returnFocus =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : undefined;
    if (
      plan.clearedNc &&
      !window.confirm(
        `Clear NC on ${plan.clearedNc} terminal(s) and assign their connected nets?`,
      )
    )
      return;
    const advance = () => {
      if (pcb() !== plan.previous || store.projectSession() !== session) return;
      const pair = plan.conflict();
      if (!pair) {
        store.visual.replaceCopper(plan.next.id, plan.next);
        return;
      }
      const choices = pair.map((id) =>
        plan.next.nets!.find((net) => net.id === id)!,
      );
      openModal(
        "Join connected nets",
        choices,
        (id, name) => {
          if (pcb() !== plan.previous || store.projectSession() !== session)
            return;
          plan.accept(id, name);
          advance();
        },
        undefined,
        pair[0],
        {
          description: `Replace ${choices[1].name} with ${choices[0].name} throughout this PCB. Each substitution requires confirmation. Cancel discards the entire assignment.`,
          validate: plan.validate,
          returnFocus,
        },
      );
    };
    advance();
  }
  function assignNet(targets: NetAssignmentTargets, netId: string | undefined) {
    const previous = pcb();
    if (!previous) return;
    if (store.electrical.enabled) {
      store.electrical.enqueue(previous.id,{kind:"assign",targets,netId},"Assign net");
      return;
    }
    try {
      const plan = prepareNetAssignment(previous, targets, netId);
      if (plan) continueAssignment(plan);
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "The net could not be assigned.",
      );
    }
  }
  function addAndAssignNet(targets: NetAssignmentTargets, name: string) {
    const previous = pcb();
    if (!previous) return;
    if (store.electrical.enabled) {
      store.electrical.enqueue(previous.id,{kind:"assign",targets,name},"Assign new net");
      return;
    }
    try {
      const plan = prepareNetAssignment(previous, targets, undefined, name);
      if (plan) continueAssignment(plan);
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "The net could not be assigned.",
      );
    }
  }
  /** Bulk size edit for the multi-selection inspector: sets trace width
   * and/or via diameter/drill (mm) on every matching UNLOCKED element in ONE
   * reconciled commit — the same stale-anchor cleanup, NC-contact
   * confirmation and net-merge dialog as single-element edits, and a single
   * undo entry. Cross-field rules mirror the single-element inspector (the
   * committed diameter must exceed the element's drill and vice versa); an
   * element whose kept partner rejects the value keeps its size. Locked
   * members are skipped everywhere else and stay untouched here too. */
  function resizeCopper(
    targets: { copperIds?: string[] },
    sizes: { traceWidthMm?: number; viaDiameterMm?: number; viaDrillMm?: number },
  ) {
    const unit = pcb()?.pxPerMm;
    if (!unit) return;
    const next = copy();
    const ids = new Set(targets.copperIds ?? []);
    const seeds: string[] = [];
    for (const t of next.traces ?? []) {
      if (!ids.has(t.id) || t.locked || sizes.traceWidthMm === undefined) continue;
      const px = sizes.traceWidthMm * unit;
      if (Number.isFinite(px) && px > 0) {
        t.width = px;
        seeds.push(t.id);
      }
    }
    for (const v of next.vias ?? []) {
      if (!ids.has(v.id) || v.locked) continue;
      let changed = false;
      if (sizes.viaDrillMm !== undefined) {
        const px = sizes.viaDrillMm * unit;
        if (Number.isFinite(px) && px > 0 && px < v.diameter) {
          v.drill = px;
          changed = true;
        }
      }
      if (sizes.viaDiameterMm !== undefined) {
        const px = sizes.viaDiameterMm * unit;
        if (Number.isFinite(px) && px > v.drill) {
          v.diameter = px;
          changed = true;
        }
      }
      if (changed) seeds.push(v.id);
    }
    if (!seeds.length) return;
    commit(next, seeds);
  }
  function patch(change: (e: Element) => void) {
    const e = element();
    if (!e) return;
    const next = copy();
    const target = [
      ...(next.traces ?? []),
      ...(next.vias ?? []),
      ...(next.zones ?? []),
    ].find((x) => x.id === e.id)!;
    change(target);
    commit(next, [e.id]);
  }
  function draw(
    ctx: CanvasRenderingContext2D,
    scale: number,
    offset?: { ids: Set<string>; dx: number; dy: number },
    selectedIds?: Set<string>,
    pass: "all" | "zones" | "foreground" = "all",
  ) {
    const p = pcb();
    if (!p) return;
    const pendingIds=store.electrical.pendingIds(p.id);
    const colors = new Map(p.nets?.map(n => [n.id,n.color]));
    const netOf = (e: Element) => e.netId ? colors.get(e.netId) : undefined;
    const transform = typeof ctx.getTransform === "function" ? ctx.getTransform() : undefined;
    const hl = activeHighlight();
    const shouldDrawZones = pass === "all" || pass === "zones";
    const shouldDrawForeground = pass === "all" || pass === "foreground";
    /** How far an element is painted from its stored geometry this frame:
     * the multi-selection draft offset, else a whole-element drag. */
    const drawnShift = (e: Element): Point =>
      offset?.ids.has(e.id) && (offset.dx || offset.dy)
        ? { x: offset.dx, y: offset.dy }
        : drag?.element.id === e.id && cursor && drag.vertex < 0
          ? { x: cursor.x - drag.start.x, y: cursor.y - drag.start.y }
          : { x: 0, y: 0 };
    // Painted geometry sits at most this far from the indexed stored
    // geometry, so the via lookup below allows for it.
    const reach = Math.max(
      offset ? Math.hypot(offset.dx, offset.dy) : 0,
      drag && cursor ? Math.hypot(cursor.x - drag.start.x, cursor.y - drag.start.y) : 0,
    );
    /** Restricts painting to a trace's band minus every via drill it meets,
     * so the trace stops at the drill wall and the hole stays open.
     * `shift` is the translation already applied for this trace. */
    const clipAroundVias = (e: CopperPath, width: number, shift: Point) => {
      // The band encloses everything the trace paints (casing, net glow) at
      // both its stored and its drafted vertex positions.
      const band = width / 2 + 3 / scale;
      let left = Infinity,
        right = -Infinity,
        top = Infinity,
        bottom = -Infinity;
      for (const q of [...e.points, ...previewPoints(e)]) {
        left = Math.min(left, q.x);
        right = Math.max(right, q.x);
        top = Math.min(top, q.y);
        bottom = Math.max(bottom, q.y);
      }
      const box = {
        left: left - band,
        right: right + band,
        top: top - band,
        bottom: bottom + band,
      };
      const drills: Drill[] = [];
      for (const v of viaIndex()?.query({
        left: box.left - reach,
        right: box.right + reach,
        top: box.top - reach,
        bottom: box.bottom + reach,
      }) ?? []) {
        if ("points" in v) continue;
        const own = drawnShift(v);
        const drill = {
          x: v.x + own.x - shift.x,
          y: v.y + own.y - shift.y,
          r: v.drill / 2,
        };
        if (
          drill.x + drill.r >= box.left &&
          drill.x - drill.r <= box.right &&
          drill.y + drill.r >= box.top &&
          drill.y - drill.r <= box.bottom
        )
          drills.push(drill);
      }
      if (drills.length) clipAroundDrills(ctx, box, drills);
    };
    for (const e of [
      ...(shouldDrawZones && kindVisible("zones") ? p.zones ?? [] : []),
      ...(shouldDrawForeground && kindVisible("traces") ? p.traces ?? [] : []),
      ...(shouldDrawForeground && kindVisible("vias") ? p.vias ?? [] : []),
    ]) {
      if ("points" in e && e.layerId !== layer()) continue;
      const kind: OverlayKind = "width" in e ? "traces" : "points" in e ? "zones" : "vias";
      const op = kindOpacity(kind);
      if (op <= 0) continue;
      const isMoved = Boolean(offset?.ids.has(e.id));
      const shift = drawnShift(e);
      const box = elementBox(e);
      if (transform && ctx.canvas && !transform.b && !transform.c && drag?.element.id !== e.id) {
        const x = box.x + shift.x, y = box.y + shift.y;
        const left = transform.a*x + transform.e, right = transform.a*(x+box.w) + transform.e;
        const top = transform.d*y + transform.f, bottom = transform.d*(y+box.h) + transform.f;
        const margin = 16 + ("width" in e ? Math.abs(transform.a)*Number(e.width)/2 : 0);
        if (Math.max(left,right)<-margin || Math.min(left,right)>ctx.canvas.width+margin || Math.max(top,bottom)<-margin || Math.min(top,bottom)>ctx.canvas.height+margin) continue;
      }
      ctx.save();
      if (shift.x || shift.y) ctx.translate(shift.x, shift.y);
      if ("points" in e && "width" in e && kindVisible("vias"))
        clipAroundVias(e, Number(e.width), shift);
      const isSel =
        mode() === "select" &&
        (selected() === e.id || Boolean(selectedIds?.has(e.id)));
      const isHov = hover()?.id === e.id;
      const isHl = Boolean(hl && e.netId === hl);
      if (hl && e.netId !== hl && hover()?.id !== e.id) ctx.globalAlpha = 0.2 * op;
      else ctx.globalAlpha = op;
      if (isHl && !isSel) {
        ctx.save();
        if ("points" in e) {
          if ("width" in e) {
            ctx.beginPath();
            e.points.forEach((q, i) =>
              i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y),
            );
            ctx.strokeStyle = "#ffffff";
            ctx.lineWidth = Number(e.width) + 3 / scale;
            ctx.lineCap = "round";
            ctx.lineJoin = "round";
            ctx.globalAlpha = 0.85;
            ctx.stroke();
          } else {
            ctx.beginPath();
            e.points.forEach((q, i) =>
              i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y),
            );
            ctx.closePath();
            ctx.strokeStyle = "#ffffff";
            ctx.lineWidth = 2.5 / scale;
            ctx.globalAlpha = 0.9;
            ctx.stroke();
          }
        } else {
          ctx.beginPath();
          ctx.arc(e.x, e.y, e.diameter / 2 + 2.5 / scale, 0, Math.PI * 2);
          ctx.strokeStyle = "#ffffff";
          ctx.lineWidth = 2 / scale;
          ctx.globalAlpha = 0.9;
          ctx.stroke();
        }
        ctx.restore();
      }
      // Unassigned copper never borrows a hue: a black core with a white
      // casing is a 21:1-contrast pair no net color can imitate, and one
      // half always stands off the photograph (two-color technique from
      // docs/reviews/2026-11-21-trace-preview-contrast.md).
      const net = netOf(e);
      ctx.strokeStyle = net ?? "#000000";
      ctx.fillStyle = net ?? "#000000";
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.beginPath();
      if ("points" in e) {
        previewPoints(e).forEach((moved, i) => {
          if (i) ctx.lineTo(moved.x, moved.y);
          else ctx.moveTo(moved.x, moved.y);
        });
        if ("width" in e) {
          if (net || isSel) {
            ctx.lineCap = isSel ? "round" : "butt";
            ctx.strokeStyle = isSel ? SELECTED_BORDER : isHov || isHl ? HOVER_BORDER : COPPER_BORDER;
            ctx.lineWidth = Number(e.width) + 2 * (isSel ? SELECTED_BORDER_PX : COPPER_BORDER_PX) / scale;
            ctx.stroke();
            ctx.lineCap = "round";
            ctx.strokeStyle = net ?? "#000000";
          }
          if (!net && !isSel) {
            // Black track with a white border: identifiable next to any
            // net-colored trace, whose thin casing is black.
            ctx.strokeStyle = "#ffffff";
            ctx.lineWidth = Number(e.width) + 3 / scale;
            ctx.stroke();
            ctx.strokeStyle = "#000000";
            ctx.lineWidth = Number(e.width);
          } else ctx.lineWidth = Number(e.width);
          ctx.stroke();
        } else {
          ctx.closePath();
          ctx.globalAlpha = 0.18 * op;
          ctx.fill();
          drawZoneHatching(ctx, previewPoints(e), net ?? "#000000", scale, 0.6 * op);
          ctx.beginPath();
          previewPoints(e).forEach((moved, i) => {
            if (i) ctx.lineTo(moved.x, moved.y);
            else ctx.moveTo(moved.x, moved.y);
          });
          ctx.closePath();
          ctx.globalAlpha = op;
          ctx.lineWidth = (isSel ? SELECTED_BORDER_PX : 1.5) / scale;
          // Unassigned zones: black hatching with a dashed white border.
          if (!net && !isSel) {
            ctx.strokeStyle = isSel ? "#ffcd11" : "#ffffff";
            ctx.setLineDash([5 / scale, 4 / scale]);
          } else {
            ctx.strokeStyle = isSel ? SELECTED_BORDER : (net ?? "#ffffff");
            ctx.setLineDash([]);
          }
          ctx.stroke();
          ctx.setLineDash([]);
        }
      } else {
        ctx.arc(e.x, e.y, (e.diameter + e.drill) / 4, 0, Math.PI * 2);
        if (!net && !isSel) {
          // Black annulus ringed by a white halo; the drill stays open so
          // the photograph shows through the middle.
          ctx.strokeStyle = "#ffffff";
          ctx.lineWidth = (e.diameter - e.drill) / 2 + 3 / scale;
          ctx.stroke();
          ctx.strokeStyle = "#000000";
          ctx.lineWidth = (e.diameter - e.drill) / 2;
        } else ctx.lineWidth = (e.diameter - e.drill) / 2;
        ctx.stroke();
        if (isSel) {
          drawViaBorder(ctx, e, scale, true);
        } else if (net) {
          drawViaBorder(ctx, e, scale, false, isHov || isHl);
        }
      }
      ctx.restore();
      if(pendingIds.has(e.id)){
        if("points" in e&&"width" in e)drawTraceDraft(ctx,e.points,Number(e.width),scale);
        else {
          const pendingBox=elementBox(e);ctx.save();ctx.strokeStyle="#ffffff";ctx.lineWidth=2/scale;ctx.setLineDash([5/scale,4/scale]);
          ctx.strokeRect(pendingBox.x,pendingBox.y,pendingBox.w,pendingBox.h);ctx.restore();
        }
      }
      if (isMoved && (offset?.dx || offset?.dy)) {
        box.x += offset.dx;
        box.y += offset.dy;
      }
      if (e.locked) drawLock(ctx, scale, box);
    }
    // Screen-sized rings stay readable at every zoom. Suppress stale draft positions.
    // The rings diagnose trace endpoints, so they vanish with hidden traces.
    if (shouldDrawForeground && !drag && !offset?.dx && !offset?.dy && kindVisible("traces")) {
      ctx.save();
      ctx.globalAlpha = hl ? 0.2 : 1;
      ctx.strokeStyle = "#ff5555";
      ctx.lineWidth = 2 / scale;
      ctx.setLineDash([]);
      for (const end of openEnds()) {
        if (end.layerId !== layer()) continue;
        ctx.beginPath();
        ctx.arc(end.point.x, end.point.y, 4 / scale, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }
    // Handles are a final overlay so thick traces, vias and net highlights
    // cannot cover their contrast. They follow both corner and group drafts.
    if (shouldDrawForeground && mode() === "select") for (const e of [...(kindVisible("traces") ? p.traces ?? [] : []), ...(kindVisible("zones") ? p.zones ?? [] : [])]) {
      if (e.locked || e.layerId !== layer() || (e.id !== selected() && !selectedIds?.has(e.id))) continue;
      ctx.save();
      if (offset?.ids.has(e.id)) ctx.translate(offset.dx, offset.dy);
      else if (drag?.element.id === e.id && drag.vertex < 0 && cursor) ctx.translate(cursor.x - drag.start.x, cursor.y - drag.start.y);
      drawCopperHandles(ctx, { ...e, points: previewPoints(e) }, scale);
      ctx.restore();
    }
    if (shouldDrawForeground && points.length && mode() === "trace") {
      drawTraceDraft(ctx, [...points, ...(cursor ? [cursor] : [])], draftWidth, scale);
    } else if (shouldDrawZones && points.length && mode() === "zone") {
      drawZoneDraft(ctx, [...points, ...(cursor ? [cursor] : [])], points, scale);
    } else if (
      shouldDrawForeground &&
      enabled() &&
      (mode() === "via" || mode() === "trace") &&
      cursor &&
      !drag &&
      !modal() &&
      !hover() &&
      !hoverPad()
    ) {
      // Transparent placement preview riding the cursor until the next click;
      // committed elements keep their real (net) colors. Placing without a
      // selected net previews the black-with-white-casing unassigned style.
      const unit = p.pxPerMm;
      if (unit) {
        const previewNet = p.nets?.find((n) => n.id === placementNet())?.color;
        ctx.save();
        ctx.globalAlpha = 0.5;
        if (mode() === "via") {
          const d = diameter() * unit,
            dr = drill() * unit;
          ctx.beginPath();
          ctx.arc(cursor.x, cursor.y, (d + dr) / 4, 0, Math.PI * 2);
          if (previewNet) {
            ctx.strokeStyle = previewNet;
            ctx.lineWidth = (d - dr) / 2;
          } else {
            ctx.strokeStyle = "#ffffff";
            ctx.lineWidth = (d - dr) / 2 + 3 / scale;
            ctx.stroke();
            ctx.strokeStyle = "#000000";
            ctx.lineWidth = (d - dr) / 2;
          }
          ctx.stroke();
          if (previewNet) drawViaBorder(ctx, { ...cursor, diameter: d, drill: dr }, scale);
        } else {
          ctx.beginPath();
          ctx.arc(cursor.x, cursor.y, (width() * unit) / 2, 0, Math.PI * 2);
          ctx.fillStyle = previewNet ?? "#000000";
          ctx.fill();
          ctx.strokeStyle = previewNet ? COPPER_BORDER : "#ffffff";
          ctx.lineWidth = (previewNet ? COPPER_BORDER_PX : 1.5) / scale;
          ctx.stroke();
        }
        ctx.restore();
      }
    }
    // Bright hover cue: a white circle with a point in the center —
    // centered on a via, at the cursor's crossing point on a trace (never
    // the whole track), and a white wash over a zone.
    // Drawn as a top-level overlay so it stays visible over committed elements and draft routing.
    const h = hover();
    if (h) {
      const e = elements().find((item) => item.id === h.id);
      const isSelected =
        mode() === "select" &&
        (selected() === e?.id || Boolean(selectedIds?.has(e?.id ?? "")));
      if (e && !isSelected) {
        const isMoved = Boolean(offset?.ids.has(e.id));
        const at = h.point;
        if ("points" in e && "width" in e) {
          if (shouldDrawForeground) {
            ctx.save();
            if (isMoved && (offset?.dx || offset?.dy)) {
              ctx.translate(offset.dx, offset.dy);
            } else if (drag?.element.id === e.id && cursor) {
              if (!("points" in e) || drag.vertex < 0)
                ctx.translate(cursor.x - drag.start.x, cursor.y - drag.start.y);
            }
            // Circle with center point: project the cursor onto the nearest trace segment
            // so the target sits on the track under the pointer.
            const pts = previewPoints(e);
            let best = { d: Infinity, x: at.x, y: at.y };
            for (let i = 0; i < pts.length - 1; i++) {
              const q = project(at, pts[i], pts[i + 1]);
              const d = distance(at, q);
              if (d < best.d) best = { d, x: q.x, y: q.y };
            }
            drawHoverReticle(
              ctx,
              best,
              Math.max(Number(e.width) / 2 + 3 / scale, 6 / scale),
              scale,
            );
            ctx.restore();
          }
        } else if ("points" in e) {
          if (shouldDrawZones) {
            ctx.save();
            if (isMoved && (offset?.dx || offset?.dy)) {
              ctx.translate(offset.dx, offset.dy);
            } else if (drag?.element.id === e.id && cursor) {
              if (!("points" in e) || drag.vertex < 0)
                ctx.translate(cursor.x - drag.start.x, cursor.y - drag.start.y);
            }
            ctx.beginPath();
            previewPoints(e).forEach((moved, i) => {
              if (i) ctx.lineTo(moved.x, moved.y);
              else ctx.moveTo(moved.x, moved.y);
            });
            ctx.closePath();
            ctx.fillStyle = "#ffffff";
            ctx.globalAlpha = 0.4;
            ctx.fill();
            ctx.strokeStyle = "#ffffff";
            ctx.globalAlpha = 0.9;
            ctx.lineWidth = 1.5 / scale;
            ctx.stroke();
            ctx.restore();
          }
        } else {
          if (shouldDrawForeground) {
            ctx.save();
            if (isMoved && (offset?.dx || offset?.dy)) {
              ctx.translate(offset.dx, offset.dy);
            } else if (drag?.element.id === e.id && cursor) {
              if (!("points" in e) || drag.vertex < 0)
                ctx.translate(cursor.x - drag.start.x, cursor.y - drag.start.y);
            }
            drawHoverReticle(ctx, { x: e.x, y: e.y }, e.diameter / 2, scale);
            ctx.restore();
          }
        }
      }
    }
    // The hovered component pad gets the same white circle with a center point,
    // drawn in world space from the spatial index's pad polygon.
    const hovered = hoverPad();
    if (shouldDrawForeground && hovered && kindVisible("components")) {
      drawHoverReticle(ctx, hovered.center, hovered.radius, scale);
    }
  }
  const Toolbar = () => (
    <>
      <label>
        Layer{" "}
        <select
          aria-label="Shown copper layer"
          value={layer()}
          onChange={(e) => setActiveLayer(e.currentTarget.value)}
        >
          <For each={pcb()?.layers}>
            {(id, i) => (
              <option value={id}>
                {layerLabel(i(), pcb()!.layers.length)}
              </option>
            )}
          </For>
        </select>
      </label>
      <span class="ve-tool-separator" aria-hidden="true" />
      <For each={["select", "trace", "zone", "via"] as Mode[]}>
        {(m) => (
          <button
            aria-pressed={mode() === m}
            aria-label={m === "select" ? "Select" : `Place ${m}`}
            disabled={!pcb() || (m !== "select" && !pcb()?.pxPerMm)}
            title={
              m !== "select" && !pcb()?.pxPerMm
                ? "Calibrate the PCB first"
                : m === "select"
                  ? "Select"
                  : `Place ${m}`
            }
            onClick={() => {
              activate();
              cancel();
              setMode(m);
              setSelected(null);
              // Placing into a hidden family would commit invisible geometry;
              // arming its mode re-shows it first.
              if (m === "trace") revealKind("traces");
              else if (m === "via") revealKind("vias");
              else if (m === "zone") revealKind("zones");
            }}
          >
            <ActionIcon name={m === "select" ? "Select tool" : `Place ${m}`} />
          </button>
        )}
      </For>
      <button
        aria-label="Place component"
        title="Place component"
        disabled={!pcb()}
        onClick={() => {
          activate();
          setMode("select");
          placeComponent();
        }}
      >
        <ActionIcon name="Place component" />
      </button>
    </>
  );
  const Inspector = () => (
    <div class="ve-copper-inspector">
      <Show when={!pcb()?.pxPerMm}>
        <p>Calibrate the PCB to place copper.</p>
      </Show>
      <Show when={message()}>
        <p role="alert">{message()}</p>
      </Show>
      <Show
        when={element()}
        keyed
        fallback={
          <Show when={mode() !== "select"}>
            <p>New {mode()}</p>
            <NetSelector
              nets={() => pcb()?.nets ?? []}
              value={placementNet}
              onChange={setPlacementNet}
              onAdd={(name) => {
                const next = copy();
                next.nets ??= [];
                const trimmed = name.trim();
                let net = trimmed
                  ? next.nets.find(
                      (n) => n.name.toLowerCase() === trimmed.toLowerCase(),
                    )
                  : undefined;
                if (!net) {
                  net = newNet(next, trimmed || undefined);
                  store.visual.replaceCopper(next.id, next);
                }
                setPlacementNet(net.id);
              }}
            />
            <label>
              Trace width (mm)
              <input
                type="number"
                min="0.001"
                step="0.1"
                value={width()}
                onChange={(e) => {
                  const v = +e.currentTarget.value;
                  if (Number.isFinite(v) && v > 0) setWidth(v);
                }}
              />
            </label>
            <label>
              Via diameter (mm)
              <input
                type="number"
                min="0.001"
                value={diameter()}
                onChange={(e) => {
                  const v = +e.currentTarget.value;
                  if (Number.isFinite(v) && v > drill()) setDiameter(v);
                }}
              />
            </label>
            <label>
              Drill (mm)
              <input
                type="number"
                min="0.001"
                value={drill()}
                onChange={(e) => {
                  const v = +e.currentTarget.value;
                  if (Number.isFinite(v) && v > 0 && v < diameter())
                    setDrill(v);
                }}
              />
            </label>
          </Show>
        }
      >
        {(e) => {
          const zone = () => "points" in e && !("width" in e) ? (e as CopperZone) : undefined;
          const trace = () => "points" in e && "width" in e ? (e as CopperTrace) : undefined;
          const via = () => !("points" in e) ? (e as CopperVia) : undefined;
          return (
            <>
              <p class="ve-copper-title">
                {"width" in e ? "Trace" : "points" in e ? "Zone" : "Through via"}
                {e.locked ? " (locked)" : ""}
              </p>
              <Show when={"points" in e && !e.locked && mode() === "select"}>
                <p class="ve-copper-hint">Drag square handles to move corners. Drag a round midpoint handle to add a corner.</p>
              </Show>
              <NetSelector
                nets={() => pcb()?.nets ?? []}
                value={() => e.netId ?? ""}
                onChange={(id) => assignNet({copperIds:[e.id]},id || undefined)}
                onAdd={(name) => addAndAssignNet({copperIds:[e.id]},name)}
              />
              <Show when={zone()} keyed>
                {(z) => (
                  <>
                    <div class="component-layer-row">
                      <label class="component-layer-field">
                        <span class="component-layer-label">Layer</span>
                        <select
                          aria-label="Element layer"
                          disabled={z.locked}
                          value={z.layerId}
                          onChange={(ev) =>
                            patch((target) => {
                              if ("points" in target && !("width" in target))
                                target.layerId = ev.currentTarget.value;
                            })
                          }
                        >
                          <For each={pcb()?.layers}>
                            {(id, i) => (
                              <option value={id}>
                                {layerLabel(i(), pcb()!.layers.length)}
                              </option>
                            )}
                          </For>
                        </select>
                      </label>
                      <button
                        type="button"
                        class="component-mirror-btn"
                        aria-pressed={z.flip ? "true" : "false"}
                        disabled={z.locked}
                        title={
                          z.locked
                            ? "Zone is locked"
                            : z.flip
                              ? "Unmirror zone"
                              : "Mirror zone"
                        }
                        onClick={() =>
                          patch((target) => {
                            if ("points" in target && !("width" in target)) {
                              target.points = mirrorZonePoints(target.points);
                              target.flip = target.flip ? undefined : true;
                            }
                          })
                        }
                      >
                        <ActionIcon name="Mirror" />
                        {z.flip ? "Mirrored" : "Mirror"}
                      </button>
                    </div>
                    <p class="ve-copper-meta">
                      {z.points.length} vertices · area{" "}
                      {(area(z.points) / (pcb()?.pxPerMm ?? 1) ** 2).toFixed(3)} mm²
                    </p>
                    <p class="ve-copper-meta">
                      Perimeter:{" "}
                      {(
                        length([...z.points, z.points[0]]) / (pcb()?.pxPerMm ?? 1)
                      ).toFixed(3)}{" "}
                      mm
                    </p>
                    <p class="ve-copper-meta">Zones are manually netted; enclosed copper is independent.</p>
                    <p class="ve-copper-meta">
                      {selectedZoneCensus().traces} traces ·{" "}
                      {selectedZoneCensus().vias} vias
                      enclosed/intersecting
                    </p>
                  </>
                )}
              </Show>
              <Show when={trace()} keyed>
                {(t) => (
                  <>
                    <label>
                      Layer
                      <select
                        aria-label="Element layer"
                        disabled={t.locked}
                        value={t.layerId}
                        onChange={(ev) =>
                          patch((target) => {
                            if ("points" in target && "width" in target)
                              target.layerId = ev.currentTarget.value;
                          })
                        }
                      >
                        <For each={pcb()?.layers}>
                          {(id, i) => (
                            <option value={id}>
                              {layerLabel(i(), pcb()!.layers.length)}
                            </option>
                          )}
                        </For>
                      </select>
                    </label>
                    <label>
                      Width (mm)
                      <input
                        type="number"
                        min="0.001"
                        step="0.1"
                        disabled={t.locked}
                        value={t.width / (pcb()?.pxPerMm ?? 1)}
                        onChange={(ev) => {
                          const v = +ev.currentTarget.value;
                          if (Number.isFinite(v) && v > 0)
                            patch((target) => {
                              if ("width" in target) target.width = v * pcb()!.pxPerMm!;
                            });
                        }}
                      />
                    </label>
                    <p class="ve-copper-meta">
                      Length:{" "}
                      {(length(t.points) / (pcb()?.pxPerMm ?? 1)).toFixed(3)} mm
                    </p>
                  </>
                )}
              </Show>
              <Show when={via()} keyed>
                {(v) => (
                  <>
                    <label>
                      Diameter (mm)
                      <input
                        type="number"
                        min="0.001"
                        disabled={v.locked}
                        value={v.diameter / (pcb()?.pxPerMm ?? 1)}
                        onChange={(ev) => {
                          const val = +ev.currentTarget.value * pcb()!.pxPerMm!;
                          if (val > v.drill)
                            patch((target) => {
                              if (!("points" in target)) target.diameter = val;
                            });
                        }}
                      />
                    </label>
                    <label>
                      Drill (mm)
                      <input
                        type="number"
                        min="0.001"
                        disabled={v.locked}
                        value={v.drill / (pcb()?.pxPerMm ?? 1)}
                        onChange={(ev) => {
                          const val = +ev.currentTarget.value * pcb()!.pxPerMm!;
                          if (val > 0 && val < v.diameter)
                            patch((target) => {
                              if (!("points" in target)) target.drill = val;
                            });
                        }}
                      />
                    </label>
                    <p class="ve-copper-meta">All copper layers</p>
                  </>
                )}
              </Show>
              <div class="copper-inspector-actions">
                <button
                  type="button"
                  class="component-lock-btn"
                  aria-label={e.locked ? "Unlock element" : "Lock element"}
                  aria-pressed={e.locked ? "true" : "false"}
                  title={
                    e.locked
                      ? "Unlock element"
                      : "Lock structure: no move, layer, size or delete; net stays editable"
                  }
                  onClick={() =>
                    patch((target) => {
                      target.locked = !target.locked;
                    })
                  }
                >
                  <ActionIcon name="Lock" />
                  {e.locked ? "Locked" : "Lock"}
                </button>
                <button
                  type="button"
                  class="component-action-icon-btn danger"
                  disabled={e.locked}
                  aria-label="Delete element"
                  title={e.locked ? "Element is locked" : "Delete element"}
                  onClick={remove}
                >
                  <ActionIcon name="Delete" />
                </button>
              </div>
            </>
          );
        }}
      </Show>
    </div>
  );
  const Dialog = () => (
    <Show when={modal()} keyed>
      {(state) => {
        const restore =
          state.returnFocus ?? (document.activeElement as HTMLElement | null);
        let root: HTMLElement | undefined;
        const restoreFocus = () =>
          queueMicrotask(() => {
            if (modal()) return;
            if (restore?.isConnected) {
              restore.focus();
              return;
            }
            const label = restore?.getAttribute("aria-label");
            if (label)
              [...document.querySelectorAll<HTMLElement>("[aria-label]")]
                .find(
                  (node) =>
                    node.getAttribute("aria-label") === label &&
                    !node.closest("[hidden],[inert]"),
                )
                ?.focus();
          });
        onMount(() => {
          if (modal() === state)
            root
              ?.querySelector<HTMLElement>(
                "button:not(:disabled),select:not(:disabled),input:not(:disabled)",
              )
              ?.focus();
        });
        const close = () => {
          setModal(null);
          state.cancel?.();
          restoreFocus();
        };
        const isJoin = state.title.startsWith("Join");
        const executeConfirm = (targetNetId: string, customName: string) => {
          const trimmed = customName.trim();
          const error = state.validate?.(targetNetId, trimmed);
          if (error) {
            setMessage(error);
            return;
          }
          if (
            isJoin &&
            !state.validate &&
            trimmed &&
            pcb()?.nets?.some(
              (n) =>
                n.id !== targetNetId &&
                !state.choices.some((c) => c.id === n.id) &&
                n.name.toLowerCase() === trimmed.toLowerCase(),
            )
          ) {
            setMessage("Net name already exists.");
            return;
          }
          setModal(null);
          state.confirm(targetNetId, trimmed);
          restoreFocus();
        };
        return (
          <div
            class="overlay overlay--center"
            onClick={(e) => {
              if (e.target === e.currentTarget) close();
            }}
          >
            <section
              ref={root}
              class={`palette ve-value-dialog ${isJoin ? "ve-join-dialog" : ""}`}
              role="dialog"
              aria-modal="true"
              aria-label={state.title}
              tabIndex={-1}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  close();
                }
                if (e.key === "Tab") {
                  const items = Array.from(
                    e.currentTarget.querySelectorAll<HTMLElement>(
                      "input:not([disabled]),select:not([disabled]),button:not([disabled])",
                    ),
                  );
                  if (items.length === 0) return;
                  if (!e.shiftKey && document.activeElement === items.at(-1)) {
                    e.preventDefault();
                    items[0]?.focus();
                  }
                  if (e.shiftKey && document.activeElement === items[0]) {
                    e.preventDefault();
                    items.at(-1)?.focus();
                  }
                }
              }}
            >
              <header class="dialog-header">
                <h2>{state.title}</h2>
              </header>
              <div class="dialog-content">
                <Show when={message()}>
                  <p role="alert" class="ve-value-error">
                    {message()}
                  </p>
                </Show>
                <Show
                  when={!state.title.startsWith("Place component")}
                  fallback={
                    <p>
                      Component selection and placement are not implemented yet.
                    </p>
                  }
                >
                  <Show
                    when={isJoin}
                    fallback={
                      <>
                        <label class="ve-value-field">
                          <span class="ve-join-label-text">Net</span>
                          <select
                            aria-label="Net"
                            value={choice()}
                            onChange={(e) => setChoice(e.currentTarget.value)}
                          >
                            <option value="">Unassigned</option>
                            <For each={state.choices}>
                              {(n) => <option value={n.id}>{n.name}</option>}
                            </For>
                          </select>
                        </label>
                        <label
                          class="ve-value-field"
                          style={{ "margin-top": "14px" }}
                        >
                          <span class="ve-join-label-text">
                            New name (optional)
                          </span>
                          <input
                            aria-label="New name (optional)"
                            value={netName()}
                            onInput={(e) => setNetName(e.currentTarget.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                executeConfirm(choice(), netName());
                              }
                            }}
                          />
                        </label>
                      </>
                    }
                  >
                    <p class="ve-join-explanation">
                      {state.description ??
                        "Connecting these elements joins assigned nets. Select which net should survive for all connected elements, or merge them into a custom net name:"}
                    </p>
                    <div class="ve-join-buttons">
                      <For each={state.choices}>
                        {(net) => {
                          const others = state.choices
                            .filter((c) => c.id !== net.id)
                            .map((c) => c.name)
                            .join(", ");
                          return (
                            <button
                              type="button"
                              class="ve-join-net-btn"
                              onClick={() => executeConfirm(net.id, "")}
                            >
                              <span class="ve-join-btn-arrow">
                                {others} → {net.name}
                              </span>
                              <span class="ve-join-btn-desc">
                                Keep <strong>{net.name}</strong> (merge {others}{" "}
                                into it)
                              </span>
                            </button>
                          );
                        }}
                      </For>
                    </div>
                    <div class="ve-join-divider">
                      <span>or merge into a custom net</span>
                    </div>
                    <label class="ve-join-custom-field">
                      <span class="ve-join-label-text">
                        New net name (optional)
                      </span>
                      <div class="ve-join-custom-row">
                        <input
                          type="text"
                          class="ve-join-custom-input"
                          placeholder="e.g. CUSTOM_NET"
                          value={netName()}
                          onInput={(e) => setNetName(e.currentTarget.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              executeConfirm(
                                choice() || state.choices[0]?.id,
                                netName(),
                              );
                            }
                          }}
                        />
                        <button
                          type="button"
                          class="ve-join-custom-btn"
                          disabled={!netName().trim()}
                          onClick={() => {
                            executeConfirm(
                              choice() || state.choices[0]?.id,
                              netName(),
                            );
                          }}
                        >
                          {state.choices.length === 2
                            ? `${state.choices[0].name} & ${state.choices[1].name} → ${netName().trim() || "Custom"}`
                            : `Merge into "${netName().trim() || "Custom"}"`}
                        </button>
                      </div>
                    </label>
                  </Show>
                </Show>
              </div>
              <footer class="dialog-actions">
                <button type="button" onClick={close}>
                  Cancel
                </button>
                <Show when={!state.title.startsWith("Place component")}>
                  <button
                    type="button"
                    class="ve-value-confirm"
                    disabled={isJoin && !choice() && !state.choices[0]?.id}
                    onClick={() => {
                      executeConfirm(
                        isJoin ? choice() || state.choices[0]?.id : choice(),
                        netName(),
                      );
                    }}
                  >
                    Confirm
                  </button>
                </Show>
              </footer>
            </section>
          </div>
        );
      }}
    </Show>
  );
  /** Applies new persisted defaults to the placement parameters; drafts that
   * already started keep the values captured at their first click. */
  function applyDefaults(defaults: CopperDefaults) {
    setWidth(defaults.traceWidthMm);
    setDiameter(defaults.viaDiameterMm);
    setDrill(defaults.viaDrillMm);
  }
  return {
    layer,
    selectLayer: setActiveLayer,
    mode,
    selected,
    setSelected: (id: string | null) => setSelected(id),
    hit: (p: Point, scale: number) => hit(p, scale),
    hitViaOrTrace: (p: Point, scale: number) => hitViaOrTrace(p, scale),
    hitZone: (p: Point, scale: number) => hitZone(p, scale),
    hitPad: (p: Point, scale: number) => hitPad(p, scale),
    hitHandle,
    assignNet,
    addAndAssignNet,
    resizeCopper,
    Toolbar,
    Inspector,
    Dialog,
    down,
    move,
    up,
    draw,
    drawZones: (
      ctx: CanvasRenderingContext2D,
      scale: number,
      offset?: { ids: Set<string>; dx: number; dy: number },
      selectedIds?: Set<string>,
    ) => draw(ctx, scale, offset, selectedIds, "zones"),
    cancel,
    finish,
    remove,
    /** Reconciled commit for callers that mutate several elements at once
     * (multi-selection move): runs the same stale-anchor cleanup, NC-contact
     * confirmation and net-merge pending dialog as single-element edits.
     * `next` is the caller's full proposed PCB; `seeds` are moved element ids
     * plus moved components' `id:terminal` keys. */
    commitMoved: (next: VisualPcb, seeds: string[]) => commit(next, seeds, false),
    applyDefaults,
    key: (key: string) => {
      if (key === "Escape") {
        const handled = points.length > 0 || Boolean(selected());
        cancel();
        setSelected(null);
        setMode("select");
        return handled;
      }
      if (key === "Enter" && points.length) {
        finish();
        return true;
      }
      if (key === "Delete" && element()) {
        remove();
        return true;
      }
      return false;
    },
    drawing: () => mode() !== "select",
    highlightedNet: () => activeHighlight(),
    hoveredPad: () => hoverPad(),
    hoveredElement: () => hover(),
    locate,
    clearHover: () => {
      if (hoverNet() || hover() || hoverPad()) {
        setHoverNet("");
        setHover(null);
        setHoverPad(null);
        changed();
      }
    },
    cancelDrag: () => {
      drag = null;
      changed();
    },
  };
}
/** World-space bbox of a copper element (traces/zones by points, vias by
 * diameter). */
function elementBox(e: Element): { x: number; y: number; w: number; h: number } {
  if ("points" in e) {
    let x=Infinity, y=Infinity, right=-Infinity, bottom=-Infinity;
    for (const point of e.points) {
      x=Math.min(x,point.x);y=Math.min(y,point.y);right=Math.max(right,point.x);bottom=Math.max(bottom,point.y);
    }
    return { x, y, w: right - x, h: bottom - y };
  }
  return {
    x: e.x - e.diameter / 2,
    y: e.y - e.diameter / 2,
    w: e.diameter,
    h: e.diameter,
  };
}

/** Screen-constant padlock at the element's top-right corner - the same
 * double-stroked glyph as the placement stage (dark halo pass, then light
 * stroke), with sizes divided by the view scale. */
function drawLock(
  ctx: CanvasRenderingContext2D,
  scale: number,
  box: { x: number; y: number; w: number; h: number },
): void {
  const width = 11 / scale;
  const height = 10 / scale;
  const left = box.x + box.w - width - 6 / scale;
  const top = box.y + 3 / scale;
  const bodyTop = top + height * 0.45;
  const radius = width * 0.28;
  const centerX = left + width / 2;
  const passes: Array<[string, number]> = [
    ["#111827", 4 / scale],
    ["#f9fafb", 1.5 / scale],
  ];
  for (const [color, lineWidth] of passes) {
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.arc(centerX, bodyTop, radius, Math.PI, 0);
    ctx.moveTo(left, bodyTop);
    ctx.rect(left, bodyTop, width, height * 0.55);
    ctx.stroke();
  }
}

export type CopperEditor = ReturnType<typeof createCopperEditor>;
