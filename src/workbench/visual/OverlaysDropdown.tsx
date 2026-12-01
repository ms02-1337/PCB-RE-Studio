import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";
import { ActionIcon } from "../ActionIcon";

export type OverlayItemKind = "components" | "traces" | "vias" | "zones" | "references";

export interface OverlaysDropdownProps {
  isOpen: boolean;
  onClose: () => void;
  triggerRef: HTMLElement | null;
  visibility: Record<OverlayItemKind, boolean>;
  opacities: Record<OverlayItemKind, number>;
  allOpacity: number;
  onToggleVisibility: (kind: OverlayItemKind) => void;
  onToggleAllVisibility: () => void;
  onUpdateOpacity: (kind: OverlayItemKind, value: number) => void;
  onUpdateAllOpacity: (value: number) => void;
  onReset: () => void;
}

const ITEMS: Array<{ kind: OverlayItemKind; label: string; iconAction: string }> = [
  { kind: "components", label: "components", iconAction: "Show components" },
  { kind: "traces", label: "traces", iconAction: "Show traces" },
  { kind: "vias", label: "vias", iconAction: "Show vias" },
  { kind: "zones", label: "zones", iconAction: "Show zones" },
  { kind: "references", label: "references", iconAction: "Show references" },
];

export function OverlaysDropdown(props: OverlaysDropdownProps) {
  let menuRef: HTMLDivElement | undefined;
  const [position, setPosition] = createSignal<{ x: number; y: number } | null>(null);

  createEffect(() => {
    if (props.isOpen && props.triggerRef) {
      const rect = props.triggerRef.getBoundingClientRect();
      const menuWidth = 310;
      const x = Math.max(8, Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - 8));
      const y = rect.bottom + 4;
      setPosition({ x, y });
    }
  });

  createEffect(() => {
    if (!props.isOpen) return;

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (props.triggerRef?.contains(target)) return;
      if (menuRef && !menuRef.contains(target)) {
        props.onClose();
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        props.onClose();
        props.triggerRef?.focus();
      }
    };

    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    onCleanup(() => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    });
  });

  const allVisible = () =>
    props.visibility.components &&
    props.visibility.traces &&
    props.visibility.vias &&
    props.visibility.zones &&
    props.visibility.references;

  return (
    <Show when={props.isOpen && position()}>
      {(pos) => (
        <div
          ref={menuRef}
          class="ve-overlays-dropdown"
          role="dialog"
          aria-label="Overlays and transparency"
          style={{
            position: "fixed",
            left: `${pos().x}px`,
            top: `${pos().y}px`,
            "z-index": "100",
          }}
        >
          <div class="ve-overlays-header">
            <span class="ve-overlays-title">Overlays & Transparency</span>
            <button
              type="button"
              class="ve-overlays-reset-btn"
              title="Reset all overlays to visible and 100% opacity"
              onClick={() => props.onReset()}
            >
              Reset
            </button>
          </div>

          {/* Master "All elements" row */}
          <div class="ve-overlay-row ve-overlay-row--master">
            <button
              type="button"
              class="ve-overlay-eye-btn"
              aria-label={allVisible() ? "Hide all" : "Show all"}
              title={allVisible() ? "Hide all overlays on the canvas" : "Show all overlays on the canvas"}
              aria-pressed={!allVisible() ? "true" : "false"}
              classList={{ "is-active": !allVisible() }}
              onClick={() => props.onToggleAllVisibility()}
            >
              <ActionIcon name={allVisible() ? "View" : "Hide"} />
            </button>
            <span class="ve-overlay-name ve-overlay-name--master">All elements</span>
            <input
              type="range"
              min="0"
              max="100"
              step="1"
              class="ve-overlay-slider"
              aria-label="All overlays opacity"
              title="Adjust opacity for all overlays"
              value={Math.round(props.allOpacity * 100)}
              onInput={(e) => props.onUpdateAllOpacity(Number(e.currentTarget.value) / 100)}
            />
            <span class="ve-overlay-pct">{Math.round(props.allOpacity * 100)}%</span>
          </div>

          <div class="ve-overlay-divider" />

          {/* Individual items */}
          <div class="ve-overlay-list">
            <For each={ITEMS}>
              {({ kind, label, iconAction }) => {
                const isVis = () => props.visibility[kind];
                const op = () => props.opacities[kind];
                return (
                  <div class="ve-overlay-row" classList={{ "is-hidden": !isVis() }}>
                    <button
                      type="button"
                      class="ve-overlay-eye-btn"
                      aria-label={isVis() ? `Hide ${label}` : `Show ${label}`}
                      title={isVis() ? `Hide ${label} on the canvas` : `Show ${label} on the canvas`}
                      aria-pressed={!isVis() ? "true" : "false"}
                      classList={{ "is-active": !isVis() }}
                      onClick={() => props.onToggleVisibility(kind)}
                    >
                      <ActionIcon name={isVis() ? iconAction : `Hide ${label}`} />
                    </button>
                    <span class="ve-overlay-name">
                      {label.charAt(0).toUpperCase() + label.slice(1)}
                    </span>
                    <input
                      type="range"
                      min="0"
                      max="100"
                      step="1"
                      class="ve-overlay-slider"
                      aria-label={`${label} opacity`}
                      title={`Adjust ${label} opacity`}
                      disabled={!isVis()}
                      value={Math.round(op() * 100)}
                      onInput={(e) =>
                        props.onUpdateOpacity(kind, Number(e.currentTarget.value) / 100)
                      }
                    />
                    <span class="ve-overlay-pct">{Math.round(op() * 100)}%</span>
                  </div>
                );
              }}
            </For>
          </div>
        </div>
      )}
    </Show>
  );
}
