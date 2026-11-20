import { createSignal, onMount } from "solid-js";
import type { LineAxis, StraightenChoice } from "./rotation";
import "./straighten.css";

export function StraightenModal(props: {
  choice: StraightenChoice;
  restoreFocusTo: HTMLElement | null;
  onConfirm: (axis: LineAxis) => void;
  onCancel: () => void;
}) {
  let dialog!: HTMLFormElement;
  const [axis, setAxis] = createSignal<LineAxis>(props.choice.axis);
  const restore = () => { if (props.restoreFocusTo?.isConnected) props.restoreFocusTo.focus(); };
  const cancel = () => { props.onCancel(); restore(); };
  const confirm = () => { props.onConfirm(axis()); restore(); };
  onMount(() => dialog.querySelector<HTMLInputElement>("input:checked")?.focus());
  const degrees = () => props.choice[axis()];
  return (
    <div class="overlay overlay--center" onClick={event => { if (event.target === event.currentTarget) cancel(); }}>
      <form ref={dialog} class="palette ve-value-dialog" role="dialog" aria-modal="true" aria-label="Straighten photograph"
        onSubmit={event => { event.preventDefault(); confirm(); }}
        onKeyDown={event => {
          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); cancel(); return; }
          if (event.key !== "Tab") return;
          const items = Array.from(dialog.querySelectorAll<HTMLElement>("input:checked,button:not([disabled])"));
          if (event.shiftKey && document.activeElement === items[0]) { event.preventDefault(); items.at(-1)?.focus(); }
          else if (!event.shiftKey && document.activeElement === items.at(-1)) { event.preventDefault(); items[0]?.focus(); }
        }}>
        <header class="dialog-header"><h2>Straighten photograph</h2></header>
        <div class="dialog-content">
          <p class="ve-value-message">Make the line between your two points on “{props.choice.imageName}”:</p>
          <fieldset class="ve-straighten-options">
            <legend>Line direction</legend>
            <label><input type="radio" name="straighten-axis" value="horizontal" checked={axis() === "horizontal"} onChange={() => setAxis("horizontal")} /> Horizontal</label>
            <label><input type="radio" name="straighten-axis" value="vertical" checked={axis() === "vertical"} onChange={() => setAxis("vertical")} /> Vertical</label>
          </fieldset>
          <p class="ve-straighten-angle" aria-live="polite">{Math.abs(degrees()) < 1e-9 ? "The line is already aligned." : `Rotation correction: ${degrees().toFixed(4)}°.`}</p>
        </div>
        <div class="dialog-actions"><button type="button" onClick={cancel}>Cancel</button><button type="submit" class="ve-value-confirm">Apply rotation</button></div>
      </form>
    </div>
  );
}
