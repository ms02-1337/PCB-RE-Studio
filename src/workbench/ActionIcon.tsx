import { Switch, Match } from "solid-js";

/** Small monochrome action glyph; the adjacent button text supplies its name. */
export function ActionIcon(props: { name: string }) {
  return <svg class="action-icon" viewBox="0 0 20 20" aria-hidden="true">
    <Switch fallback={<path d="M4 5h12v11H4zM7 2v6M13 2v6M7 11h6" />}>
      {/* Copper placement tools (icon-only toolbar buttons). */}
      <Match when={/^select tool$/i.test(props.name)}><path d="M4 3l5.6 14 2.2-6.2 6.2-2.2z" /></Match>
      <Match when={/^place trace$/i.test(props.name)}><path d="M4 15h4.5l3-8H16" /></Match>
      <Match when={/^place zone$/i.test(props.name)}><path d="M10 4l6 4.5-2.3 7H6.3L4 8.5z" /></Match>
      <Match when={/^place via$/i.test(props.name)}><><circle cx="10" cy="10" r="6.2" /><circle cx="10" cy="10" r="2.6" /></></Match>
      <Match when={/^place component$/i.test(props.name)}><><rect x="5.5" y="5.5" width="9" height="9" /><path d="M5.5 8.5h-2M5.5 11.5h-2M14.5 8.5h2M14.5 11.5h2M8.5 5.5v-2M11.5 5.5v-2M8.5 14.5v2M11.5 14.5v2" /></></Match>
      {/* Detached panel window (docs/decisions/0017): the panel leaves through
          the corner of a frame; "Show window" raises a frame, "Move back" is
          an arrow re-entering one. Specific, so they precede the generic
          open/show matches below. */}
      <Match when={/^open in new window$/i.test(props.name)}><path d="M3 8v9h12v-5M11 3h6v6M8 12l9-9" /></Match>
      <Match when={/^show window$/i.test(props.name)}><path d="M3 6h14v10H3zM10 15V9M7.5 11.5L10 9l2.5 2.5" /></Match>
      <Match when={/^move back$/i.test(props.name)}><path d="M3 6h14v10H3zM3 11h9M9.5 8.5L12 11l-2.5 2.5" /></Match>
      {/* Overlay-family visibility (Visual Editor toolbar): each element
          glyph gains the Hide slash while its family is hidden, mirroring
          the View/Hide eye pair. */}
      <Match when={/^show components$|^hide components$/i.test(props.name)}><><rect x="5.5" y="5.5" width="9" height="9" /><path d="M5.5 8.5h-2M5.5 11.5h-2M14.5 8.5h2M14.5 11.5h2M8.5 5.5v-2M11.5 5.5v-2M8.5 14.5v2M11.5 14.5v2" />{/^hide/i.test(props.name) && <path d="M3 3l14 14" />}</></Match>
      <Match when={/^show traces$|^hide traces$/i.test(props.name)}><><path d="M4 15h4.5l3-8H16" />{/^hide/i.test(props.name) && <path d="M3 3l14 14" />}</></Match>
      <Match when={/^show vias$|^hide vias$/i.test(props.name)}><><circle cx="10" cy="10" r="6.2" /><circle cx="10" cy="10" r="2.6" />{/^hide/i.test(props.name) && <path d="M3 3l14 14" />}</></Match>
      <Match when={/^show zones$|^hide zones$/i.test(props.name)}><><path d="M10 4l6 4.5-2.3 7H6.3L4 8.5z" />{/^hide/i.test(props.name) && <path d="M3 3l14 14" />}</></Match>
      <Match when={/^show (labels|references)$|^hide (labels|references)$/i.test(props.name)}><><path d="M4.5 16l4-10.5h1.5L14 16M6 12.5h6" />{/^hide/i.test(props.name) && <path d="M3 3l14 14" />}</></Match>
      <Match when={/^unlock$/i.test(props.name)}><path d="M5 9h10v8H5zM8 9V6a3 3 0 0 1 6 0M10 12v2" /></Match>
      <Match when={/^view$|^hide$/i.test(props.name)}><path d="M2 10s3-6 8-6 8 6 8 6-3 6-8 6-8-6-8-6Z M13 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0" />{props.name === "Hide" && <path d="M3 3l14 14" />}</Match>
      <Match when={/lock/i.test(props.name)}><path d="M5 9h10v8H5zM7 9V6a3 3 0 0 1 6 0v3M10 12v2" /></Match>
      <Match when={/delete|remove|detach/i.test(props.name)}><path d="M4 5h12M7 5V3h6v2M6 5l1 12h6l1-12M9 8v6M11 8v6" /></Match>
      <Match when={/new|add|create/i.test(props.name)}><path d="M10 3v14M3 10h14" /></Match>
      <Match when={/open|browse|import/i.test(props.name)}><path d="M3 6h5l2 2h7l-2 9H3zM3 8V4h5l2 2h6" /></Match>
      <Match when={/save|apply|confirm/i.test(props.name)}><path d="M4 3h10l3 3v11H3V3zM6 3v5h7V3M6 17v-6h8v6" /></Match>
      <Match when={/export/i.test(props.name)}><path d="M10 13V2M6 6l4-4 4 4M4 11v6h12v-6" /></Match>
      <Match when={/copy|duplicate/i.test(props.name)}><path d="M7 7h10v10H7zM4 13H3V3h10v1" /></Match>
      <Match when={/close|cancel/i.test(props.name)}><path d="m5 5 10 10M15 5 5 15" /></Match>
      <Match when={/settings|types/i.test(props.name)}><path d="M3 6h14M3 14h14M7 3v6M13 11v6" /></Match>
      {/* Component inventory: a ruled table glyph for the Component list. */}
      <Match when={/^component list/i.test(props.name)}><path d="M3 4h14v12H3zM3 8.5h14M3 13h14M9.5 4v12" /></Match>
      {/* Size matching: four corner brackets around a shared extent. */}
      <Match when={/^match size/i.test(props.name)}><path d="M7 3H3v4M13 3h4v4M17 13v4h-4M3 13v4h4" /></Match>
      <Match when={/paste/i.test(props.name)}><path d="M7 4H4v13h12V4h-3M7 2h6v4H7z" /></Match>
      {/* Circular arrows: the head points left (CCW first - "CCW" also
          contains "CW"; "Rotate view left" has no CCW in its name) or
          right, like the feather rotate icons. */}
      <Match when={/ccw|^rotate view left/i.test(props.name)}><path d="M.8 3.3v5h5M2.9 12.5a7.5 7.5 0 1 0 1.8-7.8L.8 8.3" /></Match>
      <Match when={/cw|rotate/i.test(props.name)}><path d="M19.2 3.3v5h-5M17.1 12.5a7.5 7.5 0 1 1-1.8-7.8l3.9 4.1" /></Match>
      <Match when={/recycle|replace|swap|refresh|reload/i.test(props.name)}><path d="M16.1 3.5v4.3h-4.3M3.9 7.8A6.5 6.5 0 0 1 16.1 7.8M3.9 16.5v-4.3h4.3M16.1 12.2A6.5 6.5 0 0 1 3.9 12.2" /></Match>
      <Match when={/alert|error|warning|issue/i.test(props.name)}><path d="M10 2.5L1.5 17.5h17L10 2.5zM10 7.5v4.5m0 2.5v.01" /></Match>
      {/* Table column filters: a funnel glyph (Component list Filters toggle). */}
      <Match when={/filter/i.test(props.name)}><path d="M3 4h14l-5.6 6.4v5.1l-2.8-1.4v-3.7z" /></Match>
      {/* Directional chevrons for collapsible sections; a bare "chevron"
          falls back to pointing down. */}
      <Match when={/^home$/i.test(props.name)}><path d="M3 10l7-6.5L17 10M5.5 8.5V17h3.5v-4.5h2V17h3.5V8.5" /></Match>
      <Match when={/chevron[- ]?left/i.test(props.name)}><path d="M12 5l-5 5 5 5" /></Match>
      <Match when={/chevron[- ]?right/i.test(props.name)}><path d="M8 5l5 5-5 5" /></Match>
      <Match when={/chevron[- ]?up/i.test(props.name)}><path d="M5 12l5-5 5 5" /></Match>
      <Match when={/chevron/i.test(props.name)}><path d="M5 8l5 5 5-5" /></Match>
      {/* Help: a plain question mark (tab-row shortcuts card). */}
      <Match when={/shortcut|help|\?/i.test(props.name)}><path d="M7.3 7.3a2.7 2.7 0 1 1 3.9 2.4c-.85.45-1.2 1.05-1.2 1.9v.4" /><path d="M10 15.2v.2" /></Match>
      {/* Alignment: a shared rail at the left with bars of differing length
          landing on it (submenu parents; leaves fall back to the generic). */}
      <Match when={/align/i.test(props.name)}><path d="M3 2v16M6 5h9M6 9h13M6 14h11M6 18h7" /></Match>
      {/* Mirrored triangle pairs: split by a vertical axis (horizontal
          mirror or flip) or a horizontal axis (vertical mirror or flip).
          The flips are anchored to "flip view" so "Flip board view" (next)
          keeps its own icon. */}
      <Match when={/mirror|flip view/i.test(props.name) && /vertical/i.test(props.name)}><path d="M3 10h14M6 3l4 5 4-5zM6 17l4-5 4 5z" /></Match>
      <Match when={/mirror|flip view/i.test(props.name)}><path d="M10 3v14M3 6l5 4-5 4zM17 6l-5 4 5 4z" /></Match>
      {/* View orientation (Board Mapping): Reset shows the way up restored;
          the submenu parent shows a frame with a turning arrow. */}
      <Match when={/^reset view orientation$/i.test(props.name)}><path d="M4 7v9h12V7M10 13V3.5M7 6l3-3 3 3" /></Match>
      <Match when={/^view orientation$/i.test(props.name)}><><rect x="5.5" y="5.5" width="9" height="9" /><path d="M2.5 7.5A8 8 0 0 1 12.5 2.6M17.5 12.5A8 8 0 0 1 7.5 17.4" /></></Match>
      {/* Board side flip: the stack seen from the other outer layer; a board
          with an arrow arcing over it (Visual Editor toolbar). */}
      <Match when={/flip board/i.test(props.name)}><><rect x="5" y="9" width="10" height="8" rx="1" /><path d="M5 8a5 5 0 0 1 10 0M13.2 6.2L15 8l1.8-1.8" /></></Match>
    </Switch>
  </svg>;
}
