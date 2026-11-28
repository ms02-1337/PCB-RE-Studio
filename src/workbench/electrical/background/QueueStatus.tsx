import {
  createEffect,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import type { PlacementStore } from "../../placement/store";

export function QueueStatus(props: { store: PlacementStore }) {
  const service = props.store.electrical;
  const Dialog = () => {
    let dialog!: HTMLDivElement;
    const restore = document.activeElement;
    const [name, setName] = createSignal("");
    createEffect(() => {
      service.confirmation();
      setName("");
      queueMicrotask(() =>
        dialog?.querySelector<HTMLElement>("button")?.focus(),
      );
    });
    onMount(() => dialog.querySelector<HTMLElement>("button")?.focus());
    onCleanup(() => {
      if (restore instanceof HTMLElement && restore.isConnected)
        restore.focus();
    });
    const cancel = () =>
      service.cancel(
        service.confirmation()?.operation.id ?? service.queue()[0]?.id,
      );
    return (
      <div class="overlay overlay--center">
        <div
          ref={dialog}
          class="palette ve-value-dialog"
          classList={{
            "ve-join-dialog": Boolean(
              service.confirmation()?.prompt.choices?.length,
            ),
          }}
          role="dialog"
          aria-modal="true"
          aria-label={
            service.confirmation()?.prompt.title ?? "Electrical checks"
          }
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              if (service.waiting()) service.cancelWait();
              else cancel();
            }
            if (e.key === "Tab") {
              const controls = Array.from(
                dialog.querySelectorAll<HTMLElement>(
                  "button:not(:disabled), input, select",
                ),
              );
              const first = controls[0],
                last = controls.at(-1);
              if (e.shiftKey && document.activeElement === first) {
                e.preventDefault();
                last?.focus();
              } else if (!e.shiftKey && document.activeElement === last) {
                e.preventDefault();
                first?.focus();
              }
            }
          }}
        >
          <header class="dialog-header">
            <h2>
              {service.confirmation()?.prompt.title ??
                "Electrical checks stopped"}
            </h2>
          </header>
          <div class="dialog-content">
            <Show when={service.confirmation()}>
              {(value) => (
                <>
                  <p class="ve-join-explanation">
                    {
                      props.store
                        .doc()
                        ?.visualEditor?.pcbs.find(
                          (p) => p.id === value().operation.pcbId,
                        )?.name
                    }
                    : {value().prompt.description}
                  </p>
                  <Show when={value().prompt.choices}>
                    <div class="ve-join-buttons">
                      <For each={value().prompt.choices}>
                        {(net) => {
                          const others = () =>
                            value()
                              .prompt.choices!.filter(
                                (other) => other.id !== net.id,
                              )
                              .map((other) => other.name)
                              .join(", ");
                          return (
                            <button
                              type="button"
                              class="ve-join-net-btn"
                              onClick={() =>
                                service.answer({ choice: net.id, name: "" })
                              }
                            >
                              <span class="ve-join-btn-arrow">
                                {others()} → {net.name}
                              </span>
                              <span class="ve-join-btn-desc">
                                Keep <strong>{net.name}</strong> (merge{" "}
                                {others()} into it)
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
                          aria-label="New net name (optional)"
                          type="text"
                          class="ve-join-custom-input"
                          placeholder="e.g. CUSTOM_NET"
                          value={name()}
                          onInput={(e) => setName(e.currentTarget.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && name().trim()) {
                              e.preventDefault();
                              service.answer({
                                choice: value().prompt.choices![0].id,
                                name: name().trim(),
                              });
                            }
                          }}
                        />
                        <button
                          type="button"
                          class="ve-join-custom-btn"
                          disabled={!name().trim()}
                          onClick={() =>
                            service.answer({
                              choice: value().prompt.choices![0].id,
                              name: name().trim(),
                            })
                          }
                        >
                          {value()
                            .prompt.choices!.map((net) => net.name)
                            .join(" & ")}{" "}
                          → {name().trim() || "Custom"}
                        </button>
                      </div>
                    </label>
                  </Show>
                  <Show when={!value().prompt.choices?.length}>
                    <button onClick={() => service.answer({})}>Apply</button>
                  </Show>
                </>
              )}
            </Show>
            <Show when={service.failure()}>
              <p role="alert">{service.failure()}</p>
              <button onClick={service.retry}>Retry checks</button>
            </Show>
          </div>
          <footer class="dialog-actions">
            <Show when={service.waiting()}>
              <button onClick={service.cancelWait}>Cancel save or close</button>
            </Show>
            <button onClick={cancel}>
              {service.queue().length ? "Cancel" : "Dismiss"}
            </button>
          </footer>
        </div>
      </div>
    );
  };
  return (
    <>
      <Show when={service.waiting()}>
        <span role="status">Waiting for electrical checks…</span>
        <button onClick={service.cancelWait}>Cancel wait</button>
      </Show>
      <Show when={service.confirmation() || service.failure()}>
        <Dialog />
      </Show>
    </>
  );
}
