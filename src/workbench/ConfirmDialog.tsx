import { ActionIcon } from "./ActionIcon";
import { onCleanup, onMount } from "solid-js";

// In-app confirmation modal. Destructive store flows ask through it (the
// store's pendingConfirmation) instead of window.confirm, so the prompt keeps
// the app's theme, holds keyboard focus and restores it on dismissal. The
// safe answer owns the initial focus: Enter dismisses, it never confirms.
export function ConfirmDialog(props: {
  title: string;
  message: string;
  confirmLabel: string;
  onAnswer: (accepted: boolean) => void;
}) {
  let cancelButton: HTMLButtonElement | undefined;
  let confirmButton: HTMLButtonElement | undefined;
  let restoreFocus: HTMLElement | null = null;

  onMount(() => {
    restoreFocus =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    cancelButton?.focus();
  });
  // The host unmounts the dialog once the answer is delivered. Focus returns
  // to the invoking control while it still exists: an accepted delete removes
  // its own Delete… button together with the project.
  onCleanup(() => {
    if (restoreFocus?.isConnected) restoreFocus.focus();
  });

  const answer = (accepted: boolean) => props.onAnswer(accepted);

  return (
    <div
      class="overlay overlay--center"
      onClick={(event) => {
        if (event.target === event.currentTarget) answer(false);
      }}
    >
      <section
        class="palette confirm-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={props.title}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation(); // this prompt is the only Escape target
            answer(false);
            return;
          }
          if (event.key !== "Tab") return;
          const first = cancelButton,
            last = confirmButton;
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last?.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first?.focus();
          }
        }}
      >
        <header class="dialog-header">
          <h2>{props.title}</h2>
        </header>
        <div class="dialog-content">
          <p>{props.message}</p>
        </div>
        <footer class="dialog-actions">
          <button ref={cancelButton} onClick={() => answer(false)}>
            <ActionIcon name="Cancel" />
            Cancel
          </button>
          <button
            ref={confirmButton}
            class="confirm-danger"
            onClick={() => answer(true)}
          >
            <ActionIcon name={props.confirmLabel} />
            {props.confirmLabel}
          </button>
        </footer>
      </section>
    </div>
  );
}
