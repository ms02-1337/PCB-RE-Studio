// Detached panel window (docs/decisions/0017-detached-board-mapping-window.md,
// docs/decisions/0018-detached-schematic-window-and-cross-probe.md): the
// frameless title bar, save badge and shortcuts help of the main window
// around one unchanged panel, running on a replica store. The main window
// stays the document authority; this shell only wires the panel link and the
// window controls, forwards undo/redo/save, and shows honest connection
// states until the first frame arrives.

import { Show, createEffect, createSignal, onCleanup, onMount } from "solid-js";
import { ActionIcon } from "./ActionIcon";
import { SaveBadge } from "./SaveBadge";
import { ShortcutsHelp } from "./ShortcutsHelp";
import { WindowControls } from "./WindowControls";
import { panelTitle } from "./DetachedPanelNotice";
import { PlacementPanel } from "./placement/PlacementPanel";
import { SchematicPanel } from "./electrical/SchematicPanel";
import { QueueStatus } from "./electrical/background/QueueStatus";
import { createReplicaLink } from "./placement/replicaStore";
import { parseHostMessage } from "./placement/panelLinkProtocol";
import { hoverSummary } from "./placement/hoverInfo";
import { fitScene } from "./placement/sceneGeometry";
import { savedTheme, type Theme } from "./theme";
import {
  hasNativeWindow,
  runWindowAction,
  setWindowTitle,
  watchMaximized,
  type WindowAction,
} from "../bridge/window";
import {
  MAIN_WINDOW_TARGET,
  closePanelWindow,
  focusMainWindow,
  listenPanelMessages,
  sendPanelMessage,
  type PanelId,
} from "../bridge/panelLink";

/** The authority answers `hello` with a full frame; silence means it is gone. */
const HELLO_TIMEOUT_MS = 5000;
/** The tab of the main window that shows the other electrical view, which a
 * "Locate on PCB" or a footprint change from a detached Schematic asks for. */
const VISUAL_EDITOR_TAB = 2;

export function PanelWindow(props: { panel: PanelId; helloTimeoutMs?: number }) {
  const title = panelTitle(props.panel);
  const [theme, setTheme] = createSignal<Theme>(savedTheme());
  const [maximized, setMaximized] = createSignal(false);
  /** Why the authority is not connected: it stayed silent, or this window
   * could not install its listener. */
  const [failure, setFailure] = createSignal<"silent" | "listener" | null>(null);
  const [status, setStatus] = createSignal("");
  const native = hasNativeWindow();
  let active = true;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let frameReveal: (() => void) | null = null;
  let stopLink: (() => void) | undefined;
  /** The pending or settled listener installation; a failed one is forgotten
   * so that Retry can try again. */
  let listening: Promise<void> | null = null;
  let attempts = 0;
  const link = createReplicaLink(
    { send: (message) => sendPanelMessage(MAIN_WINDOW_TARGET, message) },
    {
      panel: props.panel,
      onTheme: (value) => setTheme(value),
      onReveal: () => frameReveal?.(),
    },
  );
  const { store } = link;
  // The scene tab of a reveal may have become active on this very frame, so
  // the canvas is still laid out for the previous one: fit on the next frame.
  frameReveal = () => {
    requestAnimationFrame(() => {
      const size = store.viewport();
      if (size.width > 0) {
        store.setView(
          fitScene(size, store.sceneBoards(), store.view().orientation, undefined, store.sceneComponents()),
        );
      }
    });
  };
  /** Ready once any frame arrived; failed when the authority stayed silent or
   * the listener could not be installed; connecting otherwise. */
  const connection = () => (link.connected() ? "ready" : failure() ? "failed" : "connecting");
  const onMessage = (raw: unknown) => {
    const message = parseHostMessage(raw);
    if (!message) return;
    clearTimeout(timeout);
    link.receive(message);
  };
  const ensureListening = (): Promise<void> => {
    if (!listening) {
      listening = listenPanelMessages(onMessage).then(
        (unlisten) => {
          if (active) stopLink = unlisten;
          else unlisten();
        },
        (error: unknown) => {
          listening = null;
          throw error;
        },
      );
    }
    return listening;
  };
  /** Installs the listener (once) and then asks for a full frame: the
   * authority answers at once, so the listener has to be in place first.
   * Silence is reported, not hidden, and so is a listener that could not be
   * installed; Retry repeats both steps. */
  const connect = () => {
    const attempt = ++attempts;
    clearTimeout(timeout);
    setFailure(null);
    void ensureListening()
      .then(() => {
        if (!active || attempt !== attempts) return;
        link.hello();
        timeout = setTimeout(() => {
          if (active && attempt === attempts && !link.connected()) setFailure("silent");
        }, props.helloTimeoutMs ?? HELLO_TIMEOUT_MS);
      })
      .catch(() => {
        if (active && attempt === attempts) setFailure("listener");
      });
  };
  const projectName = () => store.doc()?.name;
  const footerText = () => hoverSummary() ?? (store.doc() ? "Ready" : status());
  const action = (name: WindowAction) => {
    void runWindowAction(name).catch((error: Error) => setStatus(error.message));
  };
  /** Closing this window is the "move back": the main window re-attaches the panel. */
  const moveBack = () => {
    void closePanelWindow(props.panel).catch((error: Error) => setStatus(error.message));
  };
  /** Asks the main window to show `tab` (the panel this window cannot host)
   * and brings it forward: the one way a guest can switch tabs. */
  const showTab = (tab: number, replace?: string[]) => {
    void focusMainWindow().catch((error: Error) => setStatus(error.message));
    void sendPanelMessage(MAIN_WINDOW_TARGET, { kind: "show", from: props.panel, tab, replace }).catch(() => undefined);
  };
  onMount(() => {
    let stopMaximized: (() => void) | undefined;
    connect();
    void watchMaximized((value) => {
      if (active) setMaximized(value);
    })
      .then((cleanup) => {
        if (active) stopMaximized = cleanup;
        else cleanup();
      })
      .catch((error: Error) => {
        if (active) setStatus(error.message);
      });
    // Global undo/redo/save, like the main window's; the canvas handles its
    // own Ctrl+Z/Y first and marks the event as handled.
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      const typing = () =>
        Boolean(
          target?.closest("input,textarea,select,[contenteditable],[role='dialog']") ||
            document.querySelector("[role='dialog']"),
        );
      if ((event.ctrlKey || event.metaKey) && !event.altKey) {
        const name = event.key.toLowerCase();
        if ((name === "z" || name === "y") && !typing()) {
          event.preventDefault();
          if (name === "y" || event.shiftKey) store.redo();
          else store.undo();
          return;
        }
        if (name === "s" && store.doc()) {
          event.preventDefault();
          void store.requestSave();
        }
      }
    };
    window.addEventListener("keydown", key);
    onCleanup(() => {
      active = false;
      stopLink?.();
      stopMaximized?.();
      clearTimeout(timeout);
      window.removeEventListener("keydown", key);
      store.dispose();
    });
  });
  createEffect(() => {
    const name = projectName();
    void setWindowTitle(name ? `${title} - ${name}` : title);
  });
  return (
    <div class="workbench panel-window" data-theme={theme()}>
      <header class="titlebar">
        <div class="title-tools">
          <span class="app-symbol" aria-hidden="true">▧</span>
          <button
            class="title-move-back"
            onClick={moveBack}
            title={`Close this window and show ${title} in the main window`}
          >
            <ActionIcon name="Move back" />
            Move back
          </button>
        </div>
        <div
          class="window-title"
          title={`${title} - ${projectName() || "No project open"}`}
          onMouseDown={(event) => {
            if (event.button === 0 && native)
              action(event.detail === 2 ? "toggleMaximize" : "startDragging");
          }}
        >
          {title} <span>- {projectName() || "No project open"}</span>
        </div>
        <WindowControls native={native} maximized={maximized()} onAction={action} />
      </header>
      <div class="workspace-tabs">
        <div class="workspace-tablist">
          <span class="panel-tab-label">{title}</span>
        </div>
        <div class="tab-row-right">
          <SaveBadge store={store} />
          {/* The authority's prompts, answered here: a detached Schematic is
              where the edit that raised one may have been made. */}
          <Show when={props.panel === "schematic"}>
            <QueueStatus store={store} />
          </Show>
          <ShortcutsHelp activeTab={title} />
        </div>
      </div>
      <Show
        when={connection() !== "connecting"}
        fallback={
          <p class="panel-connection" role="status">
            Connecting to the main window…
          </p>
        }
      >
        <Show
          when={connection() === "ready"}
          fallback={
            <p class="panel-connection" role="alert">
              {failure() === "listener"
                ? `${title} cannot receive updates from the main window.`
                : "The main window did not answer."}{" "}
              <button onClick={connect}>Retry</button>
            </p>
          }
        >
          <div class="workspace">
            <main>
              <section
                class={`editor-panel ${props.panel === "mapping" ? "placement-host" : "electrical-host"}`}
                role="tabpanel"
                aria-label={title}
              >
                <Show
                  when={props.panel === "mapping"}
                  fallback={<SchematicPanel store={store} onNavigate={() => showTab(VISUAL_EDITOR_TAB)} onReplace={(ids) => showTab(VISUAL_EDITOR_TAB, ids)} />}
                >
                  <PlacementPanel store={store} onOpenProjectsTab={() => showTab(0)} />
                </Show>
              </section>
            </main>
          </div>
        </Show>
      </Show>
      <footer>
        <span role="status">{footerText()}</span>
      </footer>
    </div>
  );
}
