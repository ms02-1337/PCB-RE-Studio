import { createEffect, Index, onMount, Show } from "solid-js";
import type { ComponentDefinition, KFootprint, KSymbol, PreviewFile } from "../../bridge/kicad";
import { drawFootprint, drawGraphics } from "./domain";
import { drawPadNumbers, drawSymbolPins, fitLibraryPreview, libraryPreviewBounds } from "./libraryPreview";

/** One picked file pending an import decision. */
export interface ImportRow { path: string; file: string; name: string }
/** Preview payload for a row, or the parse failure that would block its import. */
export type ImportPreview = PreviewFile | { error: string };

// The shared preview bounds/draw helpers work off a ComponentDefinition; the
// import preview has no definition yet, so a stub carries just the parsed
// footprint or symbol. Branches only ever read the half that is present.
const stubDefinition = (footprint: KFootprint | undefined, symbol: KSymbol | undefined) =>
  ({ id: "", name: "", partName: "", value: "", referencePrefix: "U", footprint, symbol, pinMap: {} }) as ComponentDefinition;

const ImportPreviewCanvas = (p: { preview: ImportPreview | undefined; file: string }) => {
  let canvas!: HTMLCanvasElement;
  let surface: HTMLDivElement | undefined;
  createEffect(() => {
    const preview = p.preview;
    if (!canvas) return;
    const width = 240;
    const height = 150;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(width * ratio));
    canvas.height = Math.max(1, Math.round(height * ratio));
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    if (!preview || "error" in preview) return;
    const symbol = preview.symbol;
    const definition = stubDefinition(preview.footprint, symbol);
    // Same fit math as the library preview panes.
    const view = fitLibraryPreview(libraryPreviewBounds(definition, !!symbol), width, height);
    const textColor = (surface ? getComputedStyle(surface).getPropertyValue("--text").trim() : "") || "#ccc";
    const background = (surface ? getComputedStyle(surface).getPropertyValue("--bg").trim() : "") || "#202020";
    ctx.save();
    ctx.translate(view.x, view.y);
    ctx.scale(view.scale, view.scale);
    ctx.strokeStyle = textColor;
    ctx.fillStyle = textColor;
    if (symbol) {
      const units = symbol.units.filter(u => (u.unit === 1 || u.unit === 0) && (u.bodyStyle === 1 || u.bodyStyle === 0));
      const pins = units.flatMap(u => u.pins);
      ctx.save();
      ctx.scale(1, -1);
      drawGraphics(ctx, units.flatMap(u => u.graphics), true, undefined, background);
      ctx.restore();
      drawSymbolPins(ctx, pins);
    } else if (preview.footprint) {
      const instance = { id: "preview", definition, reference: "", value: "", partName: "", x: 0, y: 0, layerId: "", rotation: 0, scale: 1, terminals: [] };
      drawFootprint(ctx, instance, 1, textColor);
      drawPadNumbers(ctx, instance, 1);
    }
    ctx.restore();
  });
  return (
    <div ref={surface} class="component-import-preview">
      <canvas ref={canvas} aria-label={`Preview of ${p.file}`} />
      <Show when={!p.preview}>
        <div class="component-import-curtain" role="status"><span class="component-library-spinner" aria-hidden="true" /><span>Loading preview…</span></div>
      </Show>
      <Show when={p.preview && "error" in p.preview}>
        <div class="component-import-curtain component-import-curtain--error" role="alert">{(p.preview as { error: string }).error}</div>
      </Show>
    </div>
  );
};

/** Pre-import confirmation: preview each picked file and choose its library name. */
export function ImportDialog(props: {
  rows: ImportRow[];
  previews: Record<string, ImportPreview | undefined>;
  importing: boolean;
  onRename: (index: number, name: string) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  let dialog!: HTMLFormElement;
  onMount(() => dialog.querySelector<HTMLInputElement>("input")?.focus());
  const blank = () => props.rows.some(r => !r.name.trim());
  const confirm = () => {
    if (!props.importing && !blank()) props.onConfirm();
  };
  const cancel = () => {
    if (!props.importing) props.onCancel();
  };
  return (
    <div class="overlay overlay--center" style={{ "z-index": "1001" }} onClick={e => { if (e.target === e.currentTarget) cancel(); }}>
      <form
        ref={dialog}
        class="palette ve-value-dialog component-import-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Import into local library"
        onSubmit={e => { e.preventDefault(); confirm(); }}
        onKeyDown={e => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            cancel();
            return;
          }
          if (e.key !== "Tab") return;
          const items = Array.from(dialog.querySelectorAll<HTMLElement>("input:not([disabled]),button:not([disabled])"));
          if (e.shiftKey && document.activeElement === items[0]) {
            e.preventDefault();
            items.at(-1)?.focus();
          } else if (!e.shiftKey && document.activeElement === items.at(-1)) {
            e.preventDefault();
            items[0]?.focus();
          }
        }}
      >
        <header class="dialog-header"><h2>Import into local library</h2></header>
        <div class="dialog-content">
          <p class="component-import-hint">Each file is copied into the local library under the chosen name. The name is what the library browser lists.</p>
          <ul class="component-import-rows">
            {/* Index (positional keying), not For: renaming a row replaces its
                object immutably, and For — keyed by item identity — would tear
                the row down and rebuild it, dropping the name input's focus on
                every keystroke. Index updates the row data in place. */}
            <Index each={props.rows}>
              {(row, index) => {
                const preview = () => props.previews[row().path];
                const note = () => {
                  const p = preview();
                  if (!p || "error" in p) return "";
                  if (p.footprint) return `${p.footprint.pads.length} ${p.footprint.pads.length === 1 ? "pad" : "pads"}`;
                  if (!p.symbolCount) return "No symbols";
                  return p.symbolCount === 1 ? "1 symbol" : `${p.symbolCount} symbols — previewing the first`;
                };
                return (
                  <li class="component-import-row">
                    <ImportPreviewCanvas preview={preview()} file={row().file} />
                    <div class="component-import-fields">
                      <span class="component-import-file" title={row().path}>{row().file}</span>
                      <label>
                        Import name
                        <input
                          aria-label={`Import name for ${row().file}`}
                          value={row().name}
                          disabled={props.importing}
                          onInput={e => props.onRename(index, e.currentTarget.value)}
                        />
                      </label>
                      <Show when={note()}><span class="component-import-note">{note()}</span></Show>
                    </div>
                  </li>
                );
              }}
            </Index>
          </ul>
        </div>
        <footer class="dialog-actions">
          <button type="button" disabled={props.importing} onClick={cancel}>Cancel</button>
          <button type="submit" class="component-import-confirm" disabled={props.importing || blank()}>Import</button>
        </footer>
      </form>
    </div>
  );
}
