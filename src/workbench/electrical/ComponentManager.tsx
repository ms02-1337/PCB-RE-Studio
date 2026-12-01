import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  For,
  Show,
  onCleanup,
  onMount,
} from "solid-js";
import { librarySplit } from "./librarySplit";
import { compareLibraryRows, createLibraryFilters, LibraryFilterControls, LibrarySortHeader } from "./libraryFilters";
import { drawPadNumbers, drawSymbolPins, fitLibraryPreview, libraryPreviewBounds, previewPoint } from "./libraryPreview";
import { ImportDialog, type ImportPreview, type ImportRow } from "./ImportDialog";
import { LibrarySettings } from "./LibrarySettings";
import { ActionIcon } from "../ActionIcon";
import { pickKiCadLibraryFiles } from "../../bridge/dialog";
import {
  kicad,
  type ComponentDefinition,
  type LibraryEntry,
  type LibrarySource,
} from "../../bridge/kicad";
import { visualId } from "../visual/model";
import { drawFootprint, drawGraphics, terminalNumbers } from "./domain";
export function ComponentManager(props: {
  initial?: ComponentDefinition;
  instanceLabel?: string;
  onClose: () => void;
  onPlace: (d: ComponentDefinition) => void;
  placementUnavailableReason?: string;
  onApply?: (d: ComponentDefinition) => void | string;
  isInUse?: (d: ComponentDefinition) => boolean;
}) {
  const replacementMode = () => Boolean(props.onApply);
  const isComponentInUse = (d: ComponentDefinition) => Boolean(props.isInUse?.(d));
  type Step = "start" | "saved" | "geometry" | "footprint" | "symbol" | "review";
  const [step, setStep] = createSignal<Step>(props.initial ? "review" : "start");
  const [savedFlow, setSavedFlow] = createSignal(!!props.initial);
  const [success, setSuccess] = createSignal("");
  const [savedDraft, setSavedDraft] = createSignal(props.initial ? JSON.stringify(props.initial) : "");
  const [definition, setDefinition] = createSignal<
      ComponentDefinition | undefined
    >(props.initial ? structuredClone(props.initial) : undefined),
    [saved, setSaved] = createSignal<ComponentDefinition[]>([]),
    // True until the mount-time definitions fetch settles: the saved view
    // shows the library spinner instead of a misleading empty table.
    [savedLoading, setSavedLoading] = createSignal(true),
    [sources, setSources] = createSignal<LibrarySource[]>([]),
    [configuration, setConfiguration] = createSignal(false),
    [revision, setRevision] = createSignal(0),
    [loading, setLoading] = createSignal(false),
    [query, setQuery] = createSignal(""),
    [kind, setKind] = createSignal<"saved" | "footprint" | "symbol">("footprint"),
    [entries, setEntries] = createSignal<LibraryEntry[]>([]),
    [total, setTotal] = createSignal(0),
    [offset, setOffset] = createSignal(0),
    [error, setError] = createSignal(""),

    [busy, setBusy] = createSignal(false);
  const [importing, setImporting] = createSignal(false);
  // Picked files waiting for the user to confirm (and possibly rename) in the
  // import dialog, plus their asynchronously loaded previews.
  const [importDraft, setImportDraft] = createSignal<ImportRow[] | null>(null);
  const [importPreviews, setImportPreviews] = createSignal<Record<string, ImportPreview | undefined>>({});
  const filters = createLibraryFilters(() => setOffset(0));
  const savedMetadata = createMemo(() => saved().map(d => ({
    definition: d, id: d.id, name: d.name, pinCount: terminalNumbers(d).length,
    footprintName: d.footprint.name, symbolName: d.symbol?.name ?? "", createdAt: d.createdAt,
  })));
  const savedRows = createMemo(() => {
    const options = filters.options(), q = query().toLowerCase();
    if (filters.invalid()) return [];
    return savedMetadata()
      // The search field matches the component name and the names of its
      // footprint and symbol, so parts of a definition can be found too.
      .filter(row => [row.name, row.footprintName, row.symbolName].some(value => value.toLowerCase().includes(q))
        && (options.pinCount === undefined || row.pinCount === options.pinCount))
      .sort((a,b) => compareLibraryRows(a, b, { sortBy: filters.sortBy(), sortDirection: filters.sortDirection() }));
  });
  // ISO date (yyyy-mm-dd, UTC) for the saved view's Added column: compact and
  // stable regardless of the machine's locale or timezone.
  const addedDate = (millis: number) => new Date(millis).toISOString().slice(0, 10);
  const [importStatus, setImportStatus] = createSignal("");
  let dialog: HTMLElement | undefined;
  let alive = true,
    request = 0;
  onCleanup(() => {
    alive = false;
  });
  const guard = async <T,>(
    action: () => Promise<T>,
  ): Promise<T | undefined> => {
    setError("");
    try {
      return await action();
    } catch (e) {
      if (alive) setError(e instanceof Error ? e.message : String(e));
    }
  };
  const refresh = async () => {
    setSavedLoading(true);
    const result = await guard(() =>
      Promise.all([kicad.definitions(), kicad.sources()]),
    );
    if (result && alive) {
      setSaved(result[0]);
      setSources(result[1]);
    }
    if (alive) setSavedLoading(false);
  };
  onMount(() => {
    void refresh();
    queueMicrotask(() => {
      if (alive && replacementMode()) dialog?.querySelector<HTMLInputElement>(".component-review-info input")?.focus();
    });
  });
  createEffect(() => {
    revision();
    const q = query(),
      k = kind(),
      o = offset(),
      options = filters.options(),
      invalid = filters.invalid(),
      token = ++request;
    if (k === "saved" || !["footprint", "symbol"].includes(step())) return;
    setEntries([]);
    setTotal(0);
    setError("");
    if (invalid) { setLoading(false); return; }
    setLoading(true);
    void kicad.search(k, q, o, 50, options).then((page) => {
      if (page && alive && token === request) {
        if (o > 0 && o >= page.total) { setOffset(0); return; }
        setLoading(false);
        setEntries(page.entries);
        setTotal(page.total);
      }
    }).catch(e => { if (alive && token === request) setError(e instanceof Error ? e.message : String(e)); }).finally(() => { if (alive && token === request) setLoading(false); });
  });
  const patch = (values: Partial<ComponentDefinition>) => {
    setSuccess("");
    setDefinition((d) => (d ? { ...d, ...values } : d));
  };
  let chooseId = 0;
  const choose = async (entry: LibraryEntry) => {
    const id = ++chooseId;
    setSuccess("");
    setBusy(true);
    if (entry.kind === "footprint") {
      const fp = await guard(() => kicad.footprint(entry.id));
      if (id !== chooseId) return;
      if (fp && alive) {
        const d = definition();
        const next: ComponentDefinition = {
          ...d,
          id: d?.id ?? visualId(),
          name: (!d?.name || d.name === d.footprint.name) ? fp.name : d.name,
          partName: d?.partName ?? "",
          value: d?.value ?? "",
          referencePrefix: d?.referencePrefix ?? "U",
          footprint: fp,
          symbol: replacementMode() || savedFlow() ? d?.symbol : undefined,
          pinMap: {},
          ncPins: d?.ncPins ?? [],
        };
        const pins = new Set(next.symbol?.units.flatMap(u => u.pins.map(p => p.number)));
        next.pinMap = Object.fromEntries(terminalNumbers(next).map(n => {
          const previous = replacementMode() || savedFlow() ? d?.pinMap[n] : undefined;
          return [n, next.symbol ? (previous && pins.has(previous) ? previous : pins.has(n) ? n : "") : n];
        }));
        next.ncPins = next.ncPins?.filter(n => terminalNumbers(next).includes(n));
        setDefinition(next);
      }
    } else {
      const symbol = await guard(() => kicad.symbol(entry.id));
      if (id !== chooseId) return;
      if (symbol && alive)
        patch({
          symbol,
          pinMap: Object.fromEntries(terminalNumbers(definition()!).map(n => {
            const previous = definition()?.pinMap[n];
            const exists = (number: string) => symbol.units.some(u => u.pins.some(p => p.number === number));
            return [n, previous && exists(previous) ? previous : exists(n) ? n : ""];
          })),
          referencePrefix:
            !replacementMode() && definition()?.referencePrefix === "U"
              ? symbol.reference
              : definition()?.referencePrefix,
        });
    }
    if (id === chooseId && alive) {
      setBusy(false);
    }
  };
  const importLibraryFiles = async () => {
    if (importing()) return;
    setImportStatus("");
    const paths = await guard(() => pickKiCadLibraryFiles());
    if (!paths || !paths.length || !alive) return;
    // The dialog opens immediately; previews stream into it per file so one
    // slow or broken download never delays the others.
    const rows = paths.map(path => {
      const file = path.split(/[\\/]/).pop() ?? path;
      const dot = file.lastIndexOf(".");
      return { path, file, name: dot > 0 ? file.slice(0, dot) : file };
    });
    setImportPreviews({});
    setImportDraft(rows);
    for (const row of rows) void loadImportPreview(row);
  };
  const loadImportPreview = async (row: ImportRow) => {
    // Preview failures stay inline in the dialog row; they must not raise the
    // manager-level error alert the way the import call itself does.
    try {
      const preview = await kicad.previewImportFile(row.path);
      if (alive) setImportPreviews(prev => ({ ...prev, [row.path]: preview }));
    } catch (e) {
      if (alive) setImportPreviews(prev => ({ ...prev, [row.path]: { error: e instanceof Error ? e.message : String(e) } }));
    }
  };
  const renameImport = (index: number, name: string) =>
    setImportDraft(rows => (rows ? rows.map((r, i) => (i === index ? { ...r, name } : r)) : rows));
  const confirmImport = async () => {
    const rows = importDraft();
    if (!rows || importing()) return;
    setImporting(true);
    const outcomes = await guard(() => kicad.importFiles(rows.map(r => r.path), rows.map(r => r.name.trim())));
    if (outcomes && alive) {
      setImportDraft(null);
      const failures = outcomes.filter(o => o.error);
      const count = outcomes.reduce((total, o) => total + o.entries.length, 0);
      if (failures.length)
        setError(failures.map(f => `${f.file}: ${f.error}`).join(" "));
      if (count) {
        setImportStatus(`Imported ${count} ${count === 1 ? "entry" : "entries"} into the local library.`);
        setRevision(n => n + 1);
        void refresh();
      }
    }
    if (alive) setImporting(false);
  };
  const save = async (place = false) => {
    const d = definition();
    if (!d || busy() || step() !== "review" || (place && props.placementUnavailableReason)) return;
    if (!d.name.trim()) {
      setError("Enter a component name.");
      return;
    }
    if (d.footprint.diagnostics.length || d.symbol?.diagnostics.length) {
      setError("Resolve unsupported library geometry before use.");
      return;
    }
    setBusy(true);
    setSuccess("");
    const result = await guard(async () => {
      await kicad.saveDefinition(d);
      return true;
    });
    if (result && alive) {
      setSavedDraft(JSON.stringify(d));
      await refresh();
      if (!alive) return;
      if (place) props.onPlace(structuredClone(d));
      else setSuccess("Component saved to library.");
    }
    if (alive) setBusy(false);
  };
  const navigate = (next: Step) => batch(() => {
    setStep(next); setError(""); setSuccess(""); setQuery(""); setOffset(0); setImportStatus("");
    if (next === "saved" || next === "footprint" || next === "symbol") setKind(next);
    // The KiCad library browser cannot sort by added date; leaving the saved
    // view with that sort active falls back to the default name sort.
    if (next !== "saved" && filters.sortBy() === "added") filters.changeSort("name", "asc");
    queueMicrotask(() => {
      if (!alive || step() !== next || configuration()) return;
      const selector = next === "review" ? ".component-review-info input" : next === "geometry" ? ".component-replacement-browser input" : next === "start" ? ".component-start button" : ".component-browser input";
      dialog?.querySelector<HTMLElement>(selector)?.focus();
    });
  });
  const startNew = () => { setDefinition(undefined); setSavedFlow(false); navigate("footprint"); };
  const loadDefinition = (d: ComponentDefinition, duplicate = false, targetStep: "review" | "geometry" = "review") => {
    if (busy() || importing()) return;
    if (hasUnsavedDraft() && !confirm("Discard the current changes and load another component?")) return;
    // A duplicate drops the original's added date so the copy is stamped with
    // its own date when it is saved.
    const next = { ...structuredClone(d), ...(duplicate ? { id: visualId(), name: d.name + " copy", createdAt: undefined } : {}) };
    setDefinition(next);
    setSavedDraft(duplicate ? "" : JSON.stringify(next));
    setSavedFlow(true);
    navigate(targetStep);
  };
  const goToStart = () => {
    if (hasUnsavedDraft()) {
      if (!confirm("Discard current draft and return to the main screen?")) return;
    }
    setDefinition(undefined);
    setSavedFlow(false);
    setSavedDraft("");
    setSuccess("");
    navigate("start");
  };
  const back = () => {
    if (step() === "footprint" || step() === "saved") goToStart();
    else navigate(step() === "review" ? (savedFlow() ? "geometry" : "symbol") : step() === "geometry" ? "saved" : "footprint");
  };
  const genericSymbol = () => { const d = definition(); if (d) patch({symbol:undefined,pinMap:Object.fromEntries(terminalNumbers(d).map(n=>[n,n]))}); };
  const [listRatio,setListRatio]=createSignal(0.3), [splitAvailable,setSplitAvailable]=createSignal(600);
  const split=()=>librarySplit(splitAvailable(),listRatio());
  let region!:HTMLDivElement, separator:HTMLDivElement|undefined;
  let splitDrag:{id:number;y:number;size:number;ratio:number}|undefined;
  const finishSplit=(cancel=false)=>{const draft=splitDrag;splitDrag=undefined;if(!draft)return;if(cancel)setListRatio(draft.ratio);if(separator?.hasPointerCapture?.(draft.id))separator.releasePointerCapture(draft.id);};
  const changeSplit=(size:number)=>{const current=split();setListRatio(Math.max(current.min,Math.min(current.max,size))/current.height);};
  onMount(()=>{const resize=()=>{const height=region.getBoundingClientRect().height;if(height>0)setSplitAvailable(height-8);};resize();if(typeof ResizeObserver!=="undefined"){const observer=new ResizeObserver(resize);observer.observe(region);onCleanup(()=>observer.disconnect());}});
  createEffect(()=>{step();configuration();finishSplit(true);});
  onCleanup(()=>finishSplit(true));
  const [selectedPad, setSelectedPad] = createSignal("");
  const ComponentInformation = () => <Show when={definition()}><div class="component-review-info">
                          <h3>Information</h3>
                          <div class="component-fields">
                            <For each={["name", "partName", "value", "referencePrefix"] as const}>
                              {(key) => (
                                <label>
                                  {
                                    ({
                                      name: "Name",
                                      partName: "Part number",
                                      value: "Value",
                                      referencePrefix: "Reference prefix",
                                    })[key]
                                  }
                                  <input
                                    aria-label={`Component ${key}`}
                                    value={definition()![key]} disabled={busy() || importing()}
                                    onInput={(e) => patch({ [key]: e.currentTarget.value })}
                                  />
                                </label>
                              )}
                            </For>
                          </div>
                        </div></Show>;
  const ReplacementBrowser = (panel: { kind: "footprint" | "symbol" }) => {
    const [search,setSearch] = createSignal(""), [page,setPage] = createSignal(0);
    const [rows,setRows] = createSignal<LibraryEntry[]>([]), [count,setCount] = createSignal(0);
    const [pending,setPending] = createSignal(false), [failure,setFailure] = createSignal("");
    const filters = createLibraryFilters(() => setPage(0));
    let token = 0, mounted = true;
    onCleanup(() => { mounted = false; });
    createEffect(() => {
      revision(); const q = search(), offset = page(), current = ++token;
      const options = filters.options(), invalid = filters.invalid();
      setPending(true); setFailure(""); setRows([]);
      setCount(0);
      if (invalid) { setPending(false); return; }
      void kicad.search(panel.kind,q,offset,50,options).then(result => {
        if (mounted && alive && current === token) {
          if (offset > 0 && offset >= result.total) { setPage(0); return; }
          setRows(result.entries); setCount(result.total);
        }
      }).catch(e => { if (mounted && alive && current === token) setFailure(e instanceof Error ? e.message : String(e)); })
        .finally(() => { if (mounted && alive && current === token) setPending(false); });
    });
    return <section class="component-replacement-browser" aria-label={panel.kind === "footprint" ? "Replacement footprints" : "Replacement symbols"}>
      <div class="component-browser-controls"><h3>{panel.kind === "footprint" ? "Footprint" : "Symbol"}</h3>
        <label>Search <input aria-label={`Search replacement ${panel.kind}`} value={search()} onInput={e => batch(() => {setSearch(e.currentTarget.value);setPage(0);})} /></label>
        <LibraryFilterControls filters={filters} prefix={`replacement ${panel.kind}`} />
        <Show when={panel.kind === "symbol"}><button disabled={busy()} onClick={genericSymbol}>Use generic symbol</button></Show>
      </div>
      <div class="library-results" aria-busy={pending()}><Show when={!pending()} fallback={<div class="component-library-loading" role="status"><span class="component-library-spinner" aria-hidden="true" />Loading KiCad library</div>}>
        <table><thead><tr><LibrarySortHeader filters={filters} field="name" /><th class="col-source">Source</th><LibrarySortHeader filters={filters} field="pins" class="col-pin-count" /></tr></thead><tbody>
          <For each={rows()}>{entry => {
            const isSelected = () => definition()?.footprint.id === entry.id || definition()?.symbol?.id === entry.id;
            const select = () => {
              if (busy()) return;
              void choose(entry);
            };
            return (
              <tr
                classList={{ selected: isSelected() }}
                aria-selected={isSelected()}
                tabindex="0"
                onClick={select}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    select();
                  }
                }}
              >
                <td>{entry.name}</td>
                <td class="col-source">{sources().find(source => source.id === entry.sourceId)?.name ?? entry.sourceId}</td>
                <td class="col-pin-count">{entry.pinCount ?? "\u2014"}</td>
              </tr>
            );
          }}</For>
        </tbody></table><Show when={!rows().length && !failure()}><p>No matching library entries.</p></Show>
      </Show></div>
      <Show when={failure()}><p role="alert">{failure()}</p></Show>
      <div class="component-pagination"><button disabled={pending() || !page()} onClick={() => setPage(Math.max(0,page()-50))}>Previous page</button><span>{count() ? page()+1 : 0}-{Math.min(page()+50,count())} / {count()}</span><button disabled={pending() || page()+50>=count()} onClick={() => setPage(page()+50)}>Next page</button></div>
    </section>;
  };
  const Preview = (p: { symbol?: boolean; title?: string }) => {
    const [zoom,setZoom]=createSignal(1), [pan,setPan]=createSignal({x:0,y:0}), [size,setSize]=createSignal({width:400,height:260});
    let canvas!: HTMLCanvasElement, surface!: HTMLDivElement;
    let dragging: { id:number; x:number; y:number; pan:{x:number;y:number}; moved:boolean } | undefined;
    let didDrag = false;
    const bounds=createMemo(()=>libraryPreviewBounds(definition(),!!p.symbol));
    const fitted=()=>fitLibraryPreview(bounds(),size().width,size().height);
    const view=()=>{const f=fitted(), z=zoom(), center={x:size().width/2,y:size().height/2};return {scale:f.scale*z,x:center.x+(f.x-center.x)*z+pan().x,y:center.y+(f.y-center.y)*z+pan().y};};
    const reset=()=>{setZoom(1);setPan({x:0,y:0});};
    let previous="";
    createEffect(()=>{const key=(definition()?.footprint.id??"")+":"+(definition()?.symbol?.id??"generic");if(key!==previous){previous=key;reset();}});
    onMount(()=>{
      const measure=()=>{const r=surface.getBoundingClientRect();if(r.width>0&&r.height>0)setSize({width:r.width,height:r.height});};
      measure();
      if(typeof ResizeObserver!=="undefined"){const observer=new ResizeObserver(measure);observer.observe(surface);onCleanup(()=>observer.disconnect());}
    });
    createEffect(() => {
      const d=definition(), dimensions=size(), mapping=view();
      if(!canvas) return;
      const ratio=window.devicePixelRatio||1;
      canvas.width=Math.max(1,Math.round(dimensions.width*ratio));canvas.height=Math.max(1,Math.round(dimensions.height*ratio));
      const ctx=canvas.getContext("2d");if(!ctx)return;
      ctx.setTransform(ratio,0,0,ratio,0,0);ctx.clearRect(0,0,dimensions.width,dimensions.height);
      if(!d)return;
      ctx.save();ctx.translate(mapping.x,mapping.y);ctx.scale(mapping.scale,mapping.scale);
      const textColor = (surface ? getComputedStyle(surface).getPropertyValue("--text").trim() : "") || "#ccc";
      const background = (surface ? getComputedStyle(surface).getPropertyValue("--bg").trim() : "") || "#202020";
      ctx.strokeStyle = textColor;ctx.fillStyle = textColor;
      if (p.symbol && d.symbol) {
        const units = d.symbol.units.filter(
          (u) =>
            (u.unit === 1 || u.unit === 0) &&
            (u.bodyStyle === 1 || u.bodyStyle === 0),
        );
        const unit = {
          graphics: units.flatMap((u) => u.graphics),
          pins: units.flatMap((u) => u.pins),
        };
        ctx.save();
        ctx.scale(1, -1);
        drawGraphics(ctx, unit?.graphics ?? [], true, undefined, background);
        ctx.restore();
        drawSymbolPins(ctx, unit?.pins ?? []);
      } else if (!p.symbol) {
        const instance = {
          id: "preview",
          definition: d,
          reference: d.referencePrefix,
          value: d.value,
          partName: d.partName,
          x: 0,
          y: 0,
          layerId: "",
          rotation: 0,
          scale: 1,
          terminals: [],
        };
        drawFootprint(ctx, instance, 1, textColor);
        drawPadNumbers(ctx, instance, 1);
      }
      else {
        ctx.fillStyle = background;
        ctx.fillRect(-10, -8, 20, 16);
        ctx.fillStyle = textColor;
        ctx.strokeRect(-10, -8, 20, 16);
        ctx.font = "1px sans-serif";
        terminalNumbers(d).forEach((n, i) => ctx.fillText(n, -12, -6 + i * 2));
      }
      ctx.restore();
    });
    const local=(e:{clientX:number;clientY:number})=>{const r=canvas.getBoundingClientRect();return {x:(e.clientX-r.left)*size().width/Math.max(1,r.width),y:(e.clientY-r.top)*size().height/Math.max(1,r.height)};};
    const end=()=>{if(dragging&&canvas.hasPointerCapture?.(dragging.id))canvas.releasePointerCapture(dragging.id);dragging=undefined;};
    onCleanup(end);
    return (
      <div class="component-preview-pane">
        <div class="component-preview-header">
          <h3>{p.title ?? (p.symbol ? (definition()?.symbol?.name ?? "Generic symbol") : (definition()?.footprint.name ?? "Footprint preview"))}</h3>
          <button class="component-preview-fit" aria-label={p.symbol?"Fit symbol preview":"Fit footprint preview"} title="Fit preview; wheel to zoom; drag or middle-drag to pan" onClick={reset}>Fit</button>
        </div>
        <div ref={surface} class="component-preview-surface">
          <canvas ref={canvas} aria-label={p.symbol?"Symbol preview":"Footprint preview"}
            onWheel={e=>{e.preventDefault();const cursor=local(e), world=previewPoint(view(),cursor), next=Math.max(0.1,Math.min(30,zoom()*Math.exp(-e.deltaY*0.001)));setZoom(next);const mapping=view();setPan(current=>({x:current.x+cursor.x-(world.x*mapping.scale+mapping.x),y:current.y+cursor.y-(world.y*mapping.scale+mapping.y)}));}}
            onPointerDown={e=>{if(e.button!==0 && e.button!==1)return;e.preventDefault();const cursor=local(e);didDrag=false;dragging={id:e.pointerId,x:cursor.x,y:cursor.y,pan:pan(),moved:false};canvas.setPointerCapture?.(e.pointerId);}}
            onPointerMove={e=>{if(!dragging || dragging.id!==e.pointerId)return;const cursor=local(e);const dx=cursor.x-dragging.x, dy=cursor.y-dragging.y;if(!dragging.moved && Math.hypot(dx,dy)>3){dragging.moved=true;didDrag=true;}setPan({x:dragging.pan.x+dx,y:dragging.pan.y+dy});}}
            onPointerUp={end} onPointerCancel={end} onLostPointerCapture={()=>{dragging=undefined;}}
            onAuxClick={e=>e.preventDefault()}
            onClick={e=>{if(didDrag){didDrag=false;return;}const d=definition();if(!d)return;const point=previewPoint(view(),local(e));if(p.symbol){const pins=d.symbol?.units.filter(u=>(u.unit===1||u.unit===0)&&(u.bodyStyle===1||u.bodyStyle===0)).flatMap(u=>u.pins)??[];const hit=pins.find(pin=>Math.hypot(pin.x-point.x,-pin.y-point.y)<2);if(hit)setSelectedPad(Object.keys(d.pinMap).find(n=>d.pinMap[n]===hit.number)??"");}else{const hit=d.footprint.pads.find(pad=>Math.hypot(pad.x-point.x,pad.y-point.y)<Math.max(pad.width,pad.height));if(hit)setSelectedPad(hit.number);}}}
          />
        </div>
      </div>
    );
  };
  const [confirmDiscard, setConfirmDiscard] = createSignal(false);
  let keepEditingBtn: HTMLButtonElement | undefined;
  createEffect(() => {
    if (confirmDiscard()) {
      queueMicrotask(() => keepEditingBtn?.focus());
    }
  });
  const hasDraft = () => Boolean(definition()?.footprint);
  const hasUnsavedDraft = () => hasDraft() && JSON.stringify(definition()) !== savedDraft();
  const handleRequestClose = () => {
    if (hasUnsavedDraft()) {
      setConfirmDiscard(true);
    } else {
      props.onClose();
    }
  };
  return (
    <>
      <div
        class="overlay overlay--center"
        onClick={(e) => {
          if (e.target === e.currentTarget) handleRequestClose();
        }}
      >
        <section
          ref={dialog}
          class="palette component-manager"
          role="dialog"
          aria-modal="true"
          aria-label={props.instanceLabel ? `Edit ${props.instanceLabel}` : "Component library"}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              handleRequestClose();
              return;
            }
            if (e.key === "Tab") {
            const items = Array.from(
              e.currentTarget.querySelectorAll<HTMLElement>(
                "button:not([disabled]),input:not([disabled]),select:not([disabled]),[role=separator][tabindex]",
              ),
            ).filter(item => !item.closest("[hidden]"));
            if (e.shiftKey && document.activeElement === items[0]) {
              e.preventDefault();
              items.at(-1)?.focus();
            } else if (!e.shiftKey && document.activeElement === items.at(-1)) {
              e.preventDefault();
              items[0]?.focus();
            }
          }
        }}
      >
        <header class="dialog-header">
          <h2>{props.instanceLabel ? `Edit ${props.instanceLabel}` : "Component library"}</h2>
          <Show when={!replacementMode() && !configuration()}><button disabled={busy() || importing()} onClick={() => setConfiguration(true)}>Configuration</button></Show>
        </header>
        <div class="component-manager-body">
          <div hidden={!configuration()} class="component-configuration"><LibrarySettings onChanged={() => { void refresh(); setRevision(n => n + 1); }} /></div>
          <main hidden={configuration()} data-step={step()} classList={{"component-replacement-mode": replacementMode(), "component-geometry-mode": step() === "geometry"}}>
            <Show when={replacementMode()}><h3>Replace footprint / symbol</h3><div class="component-replacement-tables"><ReplacementBrowser kind="footprint" /><ReplacementBrowser kind="symbol" /></div></Show>
            <Show when={props.instanceLabel}><p>Changes apply only to this placed component. The saved library and other component definitions stay unchanged.</p></Show>
            <Show when={step() === "start"}>
              <section class="component-start">
                <div class="component-start-hero">
                  <h3>Choose a component</h3>
                  <p class="component-start-desc">
                    Use an existing saved component, or define a new one from KiCad libraries.
                  </p>
                  <div class="component-start-actions">
                    <button
                      autofocus
                      class="component-start-btn"
                      onClick={() => { setSavedFlow(true); navigate("saved"); }}
                    >
                      Use saved component
                    </button>
                    <button
                      class="component-start-btn component-start-btn--primary"
                      onClick={startNew}
                    >
                      Create new component
                    </button>
                  </div>
                </div>
                <div class="component-start-guide" aria-label="Component architecture guide">
                  <div class="component-guide-title">A complete component definition links three parts:</div>
                  <div class="component-guide-cards">
                    <div class="component-guide-card">
                      <div class="component-guide-badge">1</div>
                      <strong class="component-guide-name">Footprint</strong>
                      <span class="component-guide-info">Physical pads and board dimensions</span>
                    </div>
                    <span class="component-guide-connector" aria-hidden="true">+</span>
                    <div class="component-guide-card">
                      <div class="component-guide-badge">2</div>
                      <strong class="component-guide-name">Symbol</strong>
                      <span class="component-guide-info">Schematic pinout and symbol graphics</span>
                    </div>
                    <span class="component-guide-connector" aria-hidden="true">=</span>
                    <div class="component-guide-card">
                      <div class="component-guide-badge">3</div>
                      <strong class="component-guide-name">Pin Mapping</strong>
                      <span class="component-guide-info">Connects footprint pads to schematic pins</span>
                    </div>
                  </div>
                </div>
              </section>
            </Show>
            <Show when={!replacementMode() && step() !== "start"}><nav class="component-steps" aria-label="Component setup steps">
              <span aria-current={(savedFlow() ? step() === "saved" : step() === "footprint") ? "step" : undefined}>{savedFlow() ? "Saved component" : "1. Footprint"}</span>
              <span aria-current={(step() === "symbol" || step() === "geometry") ? "step" : undefined}>{savedFlow() ? "Footprint and symbol" : "2. Symbol"}</span>
              <span aria-current={step() === "review" ? "step" : undefined}>{savedFlow() ? "Review and pin assignments" : "3. Review and pin assignments"}</span>
            </nav></Show>
            <Show when={step() === "geometry"}>
              <div class="component-browser-controls">
                <h3>Footprint and symbol</h3>
                <button class="component-import-btn" disabled={busy() || importing()} title="Copy downloaded .kicad_mod or .kicad_sym files into the app-managed local library" onClick={() => void importLibraryFiles()}>Import…</button>
              </div>
              <Show when={importStatus()}><p role="status" aria-label="Import result" class="component-import-status">{importStatus()}</p></Show>
              <div class="component-replacement-tables"><ReplacementBrowser kind="footprint" /><ReplacementBrowser kind="symbol" /></div>
              <p class="component-geometry-note">Library edits apply to future placements. Already placed components keep their own snapshots.</p>
            </Show>
            <div ref={region} class="component-workspace" hidden={step() === "start"} data-resizable={step() === "footprint" || step() === "symbol"} style={{"--library-list-height":`${split().size}px`}}>
            <section hidden={!["saved","footprint","symbol"].includes(step())} class="component-browser" id="component-library-list" aria-label="Library browser">
              <div class="component-browser-controls">
                <h3>{step() === "saved" ? "Saved components" : step() === "symbol" ? "Select a symbol (optional)" : "Select a footprint"}</h3>
                <Show when={step() === "symbol"}><button disabled={!definition() || busy()} onClick={genericSymbol}>Use generic symbol</button></Show>
                <label class="component-search-label">Search <input aria-label="Search library" value={query()} onInput={e => batch(() => { setQuery(e.currentTarget.value); setOffset(0); })} /></label>
                <LibraryFilterControls filters={filters} fields={kind() === "saved" ? ["name", "pins", "added"] : ["name", "pins"]} />
                <Show when={kind() !== "saved"}><button class="component-import-btn" disabled={busy() || loading() || importing()} title="Copy downloaded .kicad_mod or .kicad_sym files into the app-managed local library" onClick={() => void importLibraryFiles()}>Import…</button></Show>

              </div>
              <Show when={importStatus()}><p role="status" aria-label="Import result" class="component-import-status">{importStatus()}</p></Show>
              <div class="library-results" id="component-library-results" role="tabpanel" aria-label="Library results" aria-busy={kind() === "saved" ? savedLoading() : loading()}><Show when={kind() === "saved" ? !savedLoading() : !loading()} fallback={<div class="component-library-loading" role="status" aria-live="polite"><span class="component-library-spinner" aria-hidden="true" /><Show when={kind() === "saved"} fallback={<><strong>Loading KiCad library</strong><span>Fetching {kind() === "symbol" ? "symbols" : "footprints"}...</span></>}><strong>Loading saved components</strong><span>Fetching saved definitions...</span></Show></div>}><table><thead><tr><LibrarySortHeader filters={filters} field="name" class="col-name" /><Show when={kind() === "saved"} fallback={<><th class="col-source">Source</th><LibrarySortHeader filters={filters} field="pins" class="col-pin-count" /></>}><th class="col-footprint">Footprint</th><th class="col-symbol">Symbol</th><LibrarySortHeader filters={filters} field="pins" class="col-pin-count" /><LibrarySortHeader filters={filters} field="added" class="col-added" /><th class="col-actions">Actions</th></Show></tr></thead><tbody>
                <Show when={kind() === "saved"} fallback={<For each={entries()}>{entry => {
                  const isSelected = () => definition()?.footprint.id === entry.id || definition()?.symbol?.id === entry.id;
                  const select = () => {
                    if (busy() || loading() || (entry.kind === "symbol" && !definition())) return;
                    void choose(entry);
                  };
                  return (
                    <tr
                      classList={{ selected: isSelected() }}
                      aria-selected={isSelected()}
                      tabindex="0"
                      onClick={select}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          select();
                        }
                      }}
                    >
                      <td class="col-name">{entry.name}</td>
                      <td class="col-source">{sources().find(s => s.id === entry.sourceId)?.name ?? entry.sourceId}</td>
                      <td class="col-pin-count" title={entry.pinCount === undefined ? "Rescan this library source to index pin counts." : "Distinct numbered electrical terminals"}>{entry.pinCount ?? "\u2014"}</td>
                    </tr>
                  );
                }}</For>}>
                  <For each={savedRows()}>{row => {
                    const d = row.definition;
                    const inUse = isComponentInUse(d);
                    return (
                      <tr classList={{ selected: definition()?.id === d.id }}>
                        <td
                          class="col-name col-clickable"
                          tabIndex={0}
                          title={`Edit ${d.name}`}
                          onClick={() => loadDefinition(d)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              loadDefinition(d);
                            }
                          }}
                        >
                          {d.name}
                        </td>
                        <td
                          class="col-footprint col-clickable"
                          tabIndex={0}
                          title={`Edit ${d.name}`}
                          onClick={() => loadDefinition(d)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              loadDefinition(d);
                            }
                          }}
                        >
                          {d.footprint.name}
                        </td>
                        <td class="col-symbol">{d.symbol?.name ?? "Generic"}</td>
                        <td class="col-pin-count">{row.pinCount}</td>
                        <td class="col-added" title={d.createdAt ? new Date(d.createdAt).toISOString() : "Unknown — saved before added dates were tracked"}>{d.createdAt ? addedDate(d.createdAt) : "\u2014"}</td>
                        <td class="col-actions">
                          <div class="component-row-actions">
                            <button aria-label={`Edit ${d.name}`} disabled={busy() || importing()} onClick={() => loadDefinition(d, false, "geometry")}>Edit</button>
                            <button aria-label={`Duplicate ${d.name}`} onClick={() => loadDefinition(d, true)}>Duplicate</button>
                            <button
                              class="component-action-icon-btn"
                              aria-label={`Delete ${d.name}`}
                              disabled={inUse}
                              title={inUse ? "Cannot delete: component is in use on the board" : `Delete ${d.name}`}
                              onClick={() => {
                                if (inUse) return;
                                if (confirm(`Delete local definition ${d.name}? Placed components stay unchanged.`)) void guard(() => kicad.deleteDefinition(d.id)).then(refresh);
                              }}
                            >
                              <ActionIcon name="Delete" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  }}</For>
                </Show>
              </tbody></table></Show></div>
              <Show when={kind() !== "saved"}><div class="component-pagination"><button disabled={loading() || !offset()} onClick={() => setOffset(Math.max(0,offset()-50))}>Previous page</button><span role="status">{loading() ? "Loading..." : `${total() ? offset()+1 : 0}-${Math.min(offset()+50,total())} / ${total()}`}</span><button disabled={loading() || offset()+50 >= total()} onClick={() => setOffset(offset()+50)}>Next page</button></div></Show>
              <Show when={kind() !== "saved" && !loading() && !entries().length}><p>No matching library entries.</p></Show>
              <Show when={kind() === "saved" && !savedLoading() && !savedRows().length}><p>No matching saved components.</p></Show>
            </section>
            <Show when={step() === "footprint" || step() === "symbol"}><div ref={separator} class="component-list-splitter" role="separator" tabIndex={0} aria-label="Resize library list and previews" aria-orientation="horizontal" aria-controls="component-library-list component-library-previews" aria-valuemin={Math.round(split().min/split().height*100)} aria-valuemax={Math.round(split().max/split().height*100)} aria-valuenow={Math.round(split().size/split().height*100)} aria-valuetext={`${Math.round(split().size)} pixels for library list`}
              onKeyDown={e=>{const current=split();const size=e.key === "ArrowUp" ? current.size-16 : e.key === "ArrowDown" ? current.size+16 : e.key === "Home" ? current.min : e.key === "End" ? current.max : undefined;if(size!==undefined){e.preventDefault();changeSplit(size);}}}
              onPointerDown={e=>{if(e.button!==0)return;e.preventDefault();e.currentTarget.focus();splitDrag={id:e.pointerId,y:e.clientY,size:split().size,ratio:listRatio()};e.currentTarget.setPointerCapture?.(e.pointerId);}}
              onPointerMove={e=>{if(!splitDrag||splitDrag.id!==e.pointerId)return;changeSplit(splitDrag.size+e.clientY-splitDrag.y);}}
              onPointerUp={()=>finishSplit()} onPointerCancel={()=>finishSplit(true)} onLostPointerCapture={()=>finishSplit(true)}
            /></Show>
            <Show when={step() !== "start" && step() !== "saved"}>
              {(visible) => (
                <div class="component-preview-stage" id="component-library-previews" data-visible={visible()}>
                  <div class="component-previews">
                    <Preview title={definition()?.footprint.name ?? "Footprint preview"} />
                    <Preview symbol title={definition()?.symbol?.name ?? "Generic symbol"} />
                  </div>
                  <Show when={step() === "review" && definition()}>
                      <div class="component-review-bottom">
                        <ComponentInformation />
                        <div class="component-review-pins">
                          <h3>Pin assignments</h3>
                          <div class="component-pin-table">
                            <table>
                              <thead>
                                <tr>
                                  <th class="col-pad">Pad</th>
                                  <th class="col-symbol-pin">Symbol pin</th>
                                  <th class="col-nc" title="Not connected (NC)">NC</th>
                                </tr>
                              </thead>
                              <tbody>
                                <For each={terminalNumbers(definition()!)}>
                                  {(number) => {
                                    const isNc = () => definition()!.ncPins?.includes(number) ?? false;
                                    return (
                                      <tr
                                        classList={{ selected: selectedPad() === number }}
                                        onClick={() => setSelectedPad(number)}
                                      >
                                        <td class="col-pad">{number}</td>
                                        <td class="col-symbol-pin">
                                          <select
                                            aria-label={`Map pad ${number}`}
                                            disabled={busy() || importing()}
                                            value={definition()!.pinMap[number] ?? ""}
                                            onChange={(e) =>
                                              patch({
                                                pinMap: {
                                                  ...definition()!.pinMap,
                                                  [number]: e.currentTarget.value,
                                                },
                                              })
                                            }
                                          >
                                            <option value="">Unmapped</option>
                                            <For
                                              each={[
                                                ...new Map(
                                                  definition()?.symbol?.units
                                                    .flatMap((u) => u.pins)
                                                    .map((p) => [p.number, p]) ?? [],
                                                ).values(),
                                              ]}
                                            >
                                              {(p) => (
                                                <option value={p.number}>
                                                  {p.number} - {p.name}
                                                </option>
                                              )}
                                            </For>
                                            <Show when={!definition()!.symbol}>
                                              <option value={number}>{number}</option>
                                            </Show>
                                          </select>
                                        </td>
                                        <td class="col-nc">
                                          <input
                                            type="checkbox"
                                            aria-label={`NC pad ${number}`}
                                            title={`Not connected pad ${number}`}
                                            checked={isNc()}
                                            disabled={busy() || importing()}
                                            onChange={(e) => {
                                              const checked = e.currentTarget.checked;
                                              const currentNc = new Set(definition()!.ncPins ?? []);
                                              if (checked) {
                                                currentNc.add(number);
                                              } else {
                                                currentNc.delete(number);
                                              }
                                              patch({
                                                ncPins: [...currentNc],
                                              });
                                            }}
                                          />
                                        </td>
                                      </tr>
                                    );
                                  }}
                                </For>
                              </tbody>
                            </table>
                          </div>
                        </div>
                      </div>
                  </Show>
                </div>
              )}
            </Show>
            </div>
          </main>
        </div>
        <Show when={success()}><div role="status" class="component-save-status"><ActionIcon name="Confirm" /><span>{success()}</span></div></Show>
        <Show when={error()}>
          <p role="alert">{error()}</p>
        </Show>
        <footer class="dialog-actions">
          <Show when={configuration()}><button disabled={busy() || importing()} onClick={() => setConfiguration(false)}>Back to component</button></Show>
          <Show when={!replacementMode() && !configuration() && step() !== "start"}>
            <Show when={step() !== "saved" && step() !== "footprint"}><button disabled={busy() || importing()} onClick={goToStart}><ActionIcon name="Home" />Main screen</button></Show>
            <button disabled={busy() || importing()} onClick={back}><ActionIcon name="chevron-left" />Back</button>
          </Show>
          <Show when={!replacementMode() && !configuration() && (step() === "footprint" || step() === "symbol" || step() === "geometry")}>
            <button disabled={busy() || importing() || !definition() || !!definition()?.footprint.diagnostics.length || !!definition()?.symbol?.diagnostics.length} onClick={() => navigate(step() === "footprint" ? "symbol" : "review")}><ActionIcon name="chevron-right" />Next</button>
          </Show>
          <Show when={!configuration() && step() === "review"}>
          <Show when={!replacementMode()}>
          <button disabled={!definition() || busy()} onClick={() => void save()}>
            <ActionIcon name="Save" />Save to library
          </button></Show>
          <Show when={props.onApply}>
            <button
              disabled={!definition()?.name.trim() || busy() || !!definition()?.footprint.diagnostics.length || !!definition()?.symbol?.diagnostics.length}
              onClick={() => {
                const d = definition();
                if (d) {
                  const result = props.onApply?.(structuredClone(d));
                  if (result) setError(result);
                }
              }}
            >
              Apply replacement
            </button>
          </Show>
          <Show when={!replacementMode()}><Show when={props.placementUnavailableReason}><span class="placement-reason">{props.placementUnavailableReason}</span></Show>
          <button disabled={!definition() || !!props.placementUnavailableReason || busy() || configuration()} onClick={() => void save(true)}>
            <ActionIcon name="Place component" />Place
          </button></Show>
          </Show>
          <button onClick={handleRequestClose}><ActionIcon name="Close" />Close</button>
        </footer>
      </section>
    </div>
    <Show when={confirmDiscard()}>
      <div
        class="overlay overlay--center"
        style={{ "z-index": "1001" }}
        onClick={(e) => {
          if (e.target === e.currentTarget) setConfirmDiscard(false);
        }}
      >
        <section
          class="palette ve-value-dialog component-confirm-dialog"
          role="dialog"
          aria-modal="true"
          aria-label="Discard component draft"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              setConfirmDiscard(false);
              return;
            }
            if (e.key === "Tab") {
              const items = Array.from(
                e.currentTarget.querySelectorAll<HTMLElement>("button:not([disabled])"),
              );
              if (e.shiftKey && document.activeElement === items[0]) {
                e.preventDefault();
                items.at(-1)?.focus();
              } else if (!e.shiftKey && document.activeElement === items.at(-1)) {
                e.preventDefault();
                items[0]?.focus();
              }
            }
          }}
        >
          <header class="dialog-header">
            <h2>Discard component?</h2>
          </header>
          <div class="dialog-content">
            <p>
              You have selected a component footprint and data that will be lost. Are you sure you want to discard your draft and close?
            </p>
          </div>
          <footer class="dialog-actions">
            <button ref={keepEditingBtn} onClick={() => setConfirmDiscard(false)}>
              Keep editing
            </button>
            <button
              class="component-discard-btn"
              onClick={() => {
                setConfirmDiscard(false);
                props.onClose();
              }}
            >
              Discard and close
            </button>
          </footer>
        </section>
      </div>
    </Show>
    <Show when={importDraft()}>
      <ImportDialog
        rows={importDraft()!}
        previews={importPreviews()}
        importing={importing()}
        onRename={renameImport}
        onConfirm={() => void confirmImport()}
        onCancel={() => setImportDraft(null)}
      />
    </Show>
  </>
  );
}
