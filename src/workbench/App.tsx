import { SchematicPanel } from "./electrical/SchematicPanel";
import { IssuesBrowser } from "./IssuesBrowser";
import { QueueStatus } from "./electrical/background/QueueStatus";
import type { IssueReveal } from "./issues";
import { BomPanel } from "./electrical/BomPanel";
import { VisualPanel } from "./visual/VisualPanel";
import { NetsPanel } from "./visual/NetsPanel";
import { ActionIcon } from "./ActionIcon";
import { createSignal, For, Show, onMount, onCleanup } from "solid-js";
import { getAppInfo } from "../bridge/app-info";
import { createEffect } from "solid-js";
import {
  hasNativeWindow,
  runWindowAction,
  watchMaximized,
  watchPendingClose,
  type WindowAction,
} from "../bridge/window";
import { PlacementPanel } from "./placement/PlacementPanel";
import { createPlacementStore } from "./placement/store";
import { hoverSummary } from "./placement/hoverInfo";
import { fitScene } from "./placement/sceneGeometry";
import { SaveBadge } from "./SaveBadge";
import { ShortcutsHelp } from "./ShortcutsHelp";
import type { TabName } from "./shortcuts";
import { ProjectsPanel } from "./projects/ProjectsPanel";
import { loadRecent } from "./projects/recent";
import { AutosaveSettingsModal } from "./projects/AutosaveSettingsModal";
import { OpenRecentMenu } from "./OpenRecentMenu";
import { ConfirmDialog } from "./ConfirmDialog";
import { WindowControls } from "./WindowControls";
import { DetachedPanelNotice } from "./DetachedPanelNotice";
import { savedTheme, themeKey, type Theme } from "./theme";
import { createPanelLinkHost, type PanelLinkHost } from "./placement/panelLinkHost";
import { parseGuestMessage } from "./placement/panelLinkProtocol";
import {
  MAPPING_PANEL,
  closePanelWindow,
  listenPanelMessages,
  listenPanelWindowClosed,
  openPanelWindow,
  sendPanelMessage,
} from "../bridge/panelLink";
import {
  loadAutosaveSettings,
  saveAutosaveSettings,
  type AutosaveSettings,
} from "./settings";

const tabs: TabName[] = [
  "Projects",
  "Board Mapping",
  "Visual Editor",
  "Schematic",
  "BOM",
  "Nets",
];
function AboutDialog(props: {
  appInfo: string;
  restoreFocusTo: HTMLElement | null;
  onClose: () => void;
}) {
  let closeButton: HTMLButtonElement | undefined;
  onMount(() => closeButton?.focus());
  const close = () => {
    props.onClose();
    if (props.restoreFocusTo?.isConnected) props.restoreFocusTo.focus();
  };
  return (
    <div
      class="overlay overlay--center"
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <section
        class="palette about-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="About PCB RE Studio"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            close();
            return;
          }
          if (event.key !== "Tab") return;
          const items = Array.from(
            event.currentTarget.querySelectorAll<HTMLElement>("button"),
          );
          if (event.shiftKey && document.activeElement === items[0]) {
            event.preventDefault();
            items.at(-1)?.focus();
          } else if (
            !event.shiftKey &&
            document.activeElement === items.at(-1)
          ) {
            event.preventDefault();
            items[0]?.focus();
          }
        }}
      >
        <header class="dialog-header">
          <h2>PCB RE Studio</h2>
        </header>
        <div class="dialog-content">
          <p>{props.appInfo}</p>
        </div>
        <footer class="type-dialog-footer">
          <button ref={closeButton} class="type-close" onClick={close}>
            <ActionIcon name="Close" />
            Close
          </button>
        </footer>
      </section>
    </div>
  );
}
export default function App(props: { projectName?: string }) {
  const [status, setStatus] = createSignal("Ready"),
    [activeTab, setActiveTab] = createSignal(0);
  onMount(() => {
    const navigate = (event: Event) => {
      const target = (event as CustomEvent<{ tab: number }>).detail?.tab;
      if (
        hasProject() &&
        (target === 3 || target === 2 || target === 4 || target === 5)
      )
        setActiveTab(target);
    };
    window.addEventListener("electrical-navigate", navigate);
    onCleanup(() =>
      window.removeEventListener("electrical-navigate", navigate),
    );
  });
  const [theme, setTheme] = createSignal<Theme>(savedTheme());
  const [maximized, setMaximized] = createSignal(false);
  const [autosave, setAutosave] = createSignal(loadAutosaveSettings());
  const [settingsOpen, setSettingsOpen] = createSignal(false);
  const [aboutOpen, setAboutOpen] = createSignal(false);
  const [appInfo, setAppInfo] = createSignal("PCB RE Studio");
  const [recentProjects, setRecentProjects] = createSignal(loadRecent());
  /** Whether the File menu's "Open recent" flyout is showing. */
  const [recentOpen, setRecentOpen] = createSignal(false);
  let settingsInvoker: HTMLElement | null = null;
  let aboutInvoker: HTMLElement | null = null;
  const placement = createPlacementStore();
  let closeWithPendingEdits = false;
  onMount(() => {
    let disposed=false,stop:(()=>void)|undefined;
    void watchPendingClose(
      () => closeWithPendingEdits || placement.electrical.queue().length > 0 ||
        ["dirty", "saving", "error"].includes(placement.saveState()),
      () => placement.finishElectricalBeforeLeave(true),
      () => { closeWithPendingEdits = false; placement.electrical.release(); },
    )
      .then(unlisten=>{if(disposed)unlisten();else stop=unlisten;})
      .catch(()=>setStatus("Could not install the pending-edit close guard."));
    onCleanup(()=>{disposed=true;stop?.();});
  });
  const [issueReveal, setIssueReveal] = createSignal<IssueReveal | null>(null);
  const native = hasNativeWindow();
  const tabButtons: HTMLButtonElement[] = [];
  const hasProject = () => Boolean(props.projectName || placement.doc());
  createEffect(() => {
    if (!hasProject() && activeTab() !== 0) {
      setActiveTab(0);
    }
  });
  const projectTitle = () => props.projectName || placement.doc()?.name;
  /** Footer text: the canvas hover summary when present, else "Ready" with a
   * project open (save state lives only in the tab-row SaveBadge), else the
   * app-level status. */
  const footerText = () =>
    hoverSummary() ?? (placement.doc() ? "Ready" : status());
  const toggleTheme = () => {
    const next = theme() === "dark" ? "light" : "dark";
    setTheme(next);
    try {
      localStorage.setItem(themeKey, next);
    } catch {
      /* Theme remains usable without storage. */
    }
  };
  const action = (name: WindowAction) => {
    if (name === "close" && placement.electrical.queue().length) closeWithPendingEdits = true;
    void runWindowAction(name).catch((error: Error) => {
      if (name === "close") closeWithPendingEdits = false;
      setStatus(error.message);
    });
  };
  // Board Mapping can live in its own window (docs/decisions/0017). This
  // window stays the document authority: while detached, a panel link
  // replays the guest's edits here and streams document frames back. Rust
  // reports the guest's destruction, which re-attaches the panel.
  const [mappingDetached, setMappingDetached] = createSignal(false);
  let panelLink: PanelLinkHost | null = null;
  createEffect(() => {
    if (!mappingDetached()) {
      panelLink = null;
      return;
    }
    const link = createPanelLinkHost({
      store: placement,
      theme: () => theme(),
      send: (message) => {
        void sendPanelMessage(MAPPING_PANEL, message).catch(() => undefined);
      },
      listen: (handler) =>
        listenPanelMessages((raw) => {
          const message = parseGuestMessage(raw);
          if (message) handler(message);
        }),
      onShowTab: (tab) => setActiveTab(tab),
    });
    panelLink = link;
    onCleanup(() => {
      panelLink = null;
      link.dispose();
    });
    // The listener must be in place before the guest can say hello.
    void link.ready
      .then(() => openPanelWindow(MAPPING_PANEL))
      .catch((error: Error) => {
        placement.setPanelError(error.message);
        setMappingDetached(false);
      });
  });
  onMount(() => {
    let active = true;
    let stop: (() => void) | undefined;
    void listenPanelWindowClosed((label) => {
      if (!active || label !== MAPPING_PANEL) return;
      // "Move back" re-attaches on Rust's confirmation and this event usually
      // finds the panel attached already; closing the guest itself needs it.
      if (!mappingDetached()) return;
      setMappingDetached(false);
      setActiveTab(1);
    })
      .then((unlisten) => {
        if (active) stop = unlisten;
        else unlisten();
      })
      .catch((error: Error) => setStatus(error.message));
    onCleanup(() => {
      active = false;
      stop?.();
    });
  });
  /** Window actions report failures in the panel's error banner: the footer
   * only shows the app status while no project is open, and a panel window
   * only ever opens with one. */
  const panelWindowAction = (action: () => Promise<void>, done?: () => void) => {
    placement.setPanelError("");
    void action()
      .then(() => {
        placement.setPanelError("");
        done?.();
      })
      .catch((error: Error) => placement.setPanelError(error.message));
  };
  const detachMapping = () => {
    if (mappingDetached()) return;
    placement.setPanelError("");
    setMappingDetached(true);
  };
  const showMappingWindow = () => panelWindowAction(() => openPanelWindow(MAPPING_PANEL));
  const returnMapping = () =>
    // The panel returns as soon as Rust confirms the close rather than on
    // the destruction event, so a failed listener cannot strand it. Should
    // the event land first it has re-attached already and this is a no-op.
    panelWindowAction(
      () => closePanelWindow(MAPPING_PANEL),
      () => {
        if (!mappingDetached()) return;
        setMappingDetached(false);
        setActiveTab(1);
      },
    );
  const closeMenus = (restoreFocus = false) => {
    setRecentOpen(false); // the flyout never outlives the File menu
    const openMenus = Array.from(
      document.querySelectorAll<HTMLDetailsElement>(
        ".title-menus details[open]",
      ),
    );
    const focusedMenu = openMenus.find((menu) =>
      menu.contains(document.activeElement),
    );
    const summary = focusedMenu?.querySelector<HTMLElement>("summary");
    openMenus.forEach((menu) => menu.removeAttribute("open"));
    if (restoreFocus && summary?.isConnected) summary.focus();
  };
  const closeSiblingMenus = (summary: HTMLElement) => {
    setRecentOpen(false);
    const current = summary.closest("details");
    document
      .querySelectorAll<HTMLDetailsElement>(".title-menus details[open]")
      .forEach((menu) => {
        if (menu !== current) menu.removeAttribute("open");
      });
  };
  const rememberInvoker = (target: EventTarget | null) => {
    const element = target instanceof HTMLElement ? target : null;
    return element?.closest("details")?.querySelector("summary") ?? element;
  };
  const openSettings = (
    target: EventTarget | null = document.activeElement,
  ) => {
    settingsInvoker = rememberInvoker(target);
    setSettingsOpen(true);
  };
  const openAbout = (target: EventTarget | null = document.activeElement) => {
    aboutInvoker = rememberInvoker(target);
    setAboutOpen(true);
  };
  const menuAction = (
    label: string,
    run: (target: HTMLElement) => void,
    disabled = false,
  ) => (
    <button
      role="menuitem"
      disabled={disabled}
      onClick={(event) => {
        run(event.currentTarget);
        closeMenus();
      }}
    >
      <ActionIcon name={label} />
      {label}
    </button>
  );
  const applyAutosaveSettings = (settings: AutosaveSettings) => {
    setAutosave(settings);
    saveAutosaveSettings(settings);
    placement.configureAutosave(settings);
    setSettingsOpen(false);
  };
  createEffect(() => {
    placement.doc();
    placement.projectPath();
    setRecentProjects(loadRecent());
  });
  onMount(() => {
    placement.configureAutosave(autosave());
    let active = true;
    let unlisten: (() => void) | undefined;
    void getAppInfo()
      .then((info) => {
        if (active) {
          setStatus(info.version);
          setAppInfo(`${info.name} ${info.version}`);
        }
      })
      .catch((error: Error) => {
        if (active) setStatus(error.message);
      });
    void watchMaximized((value) => {
      if (active) setMaximized(value);
    })
      .then((cleanup) => {
        if (active) unlisten = cleanup;
        else cleanup();
      })
      .catch((error: Error) => {
        if (active) setStatus(error.message);
      });
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (settingsOpen()) return;
      const target = event.target instanceof Element ? event.target : null;
      if (
        (activeTab() === 1 || activeTab() === 2) &&
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !target?.closest(
          "input,textarea,select,[contenteditable],[role='dialog']",
        ) &&
        !document.querySelector("[role='dialog']")
      ) {
        const key = event.key.toLowerCase();
        if (key === "z" || key === "y") {
          event.preventDefault();
          if (key === "y" || event.shiftKey) placement.redo();
          else placement.undo();
          return;
        }
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        if (placement.doc()) {
          event.preventDefault();
          void placement.requestSave();
        }
      }
      if (event.key === "Escape") {
        closeMenus(true);
        setAboutOpen(false);
      }
    };
    const outside = (event: PointerEvent) => {
      const menus = document.querySelector(".title-menus");
      if (!(event.target instanceof Node) || !menus?.contains(event.target))
        closeMenus();
    };
    window.addEventListener("keydown", key);
    document.addEventListener("pointerdown", outside);
    onCleanup(() => {
      active = false;
      unlisten?.();
      window.removeEventListener("keydown", key);
      document.removeEventListener("pointerdown", outside);
    });
  });
  return (
    <div class="workbench" data-theme={theme()}>
      <header class="titlebar">
        <div class="title-tools">
          <span class="app-symbol" aria-hidden="true">
            ▧
          </span>
          <nav
            class="title-menus"
            aria-label="Application menu"
            onKeyDown={(event) => {
              const menu = (event.target as HTMLElement).closest(
                '[role="menu"]',
              );
              if (
                !menu ||
                !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)
              )
                return;
              const items = Array.from(
                menu.querySelectorAll<HTMLButtonElement>(
                  '[role="menuitem"]:not(:disabled)',
                ),
              ).filter(
                // This level only: an open flyout's projects stay separate.
                (item) => item.closest('[role="menu"]') === menu,
              );
              if (!items.length) return;
              const current = items.indexOf(
                document.activeElement as HTMLButtonElement,
              );
              const next =
                event.key === "Home"
                  ? 0
                  : event.key === "End"
                    ? items.length - 1
                    : (current +
                        (event.key === "ArrowDown" ? 1 : -1) +
                        items.length) %
                      items.length;
              event.preventDefault();
              items[next].focus();
              // Leaving the "Open recent" row for a sibling closes its flyout.
              if (!items[next].closest(".menu-submenu")) setRecentOpen(false);
            }}
          >
            <details>
              <summary
                onClick={(event) => {
                  closeSiblingMenus(event.currentTarget);
                  setRecentProjects(loadRecent());
                }}
              >
                File
              </summary>
              <div role="menu" aria-label="File">
                {menuAction(
                  "New project…",
                  () => void placement.newProjectFlow(),
                  !native,
                )}
                {menuAction(
                  "Open…",
                  () => void placement.openProjectFlow(),
                  !native,
                )}
                {menuAction(
                  "Import project…",
                  () => void placement.importProjectFlow(),
                  !native,
                )}
                <OpenRecentMenu
                  entries={recentProjects()}
                  disabled={!native || recentProjects().length === 0}
                  open={recentOpen()}
                  onOpenChange={setRecentOpen}
                  onPick={(path) => {
                    void placement.openRecentFlow(path);
                    closeMenus();
                  }}
                />
                {menuAction(
                  "Save",
                  () => void placement.requestSave(),
                  !placement.doc(),
                )}
                {menuAction(
                  "Save as…",
                  () => void placement.saveAsFlow(),
                  !native || !placement.doc(),
                )}
                {menuAction(
                  "Export copy…",
                  () => void placement.exportCopyFlow(),
                  !native || !placement.doc(),
                )}
                {menuAction(
                  "Export HTML…",
                  () => void placement.exportHtmlFlow(),
                  !native || !placement.doc(),
                )}
                {menuAction(
                  "Close project",
                  () => void placement.closeProjectFlow(),
                  !placement.doc(),
                )}
              </div>
            </details>
            <details>
              <summary
                onClick={(event) => closeSiblingMenus(event.currentTarget)}
              >
                Edit
              </summary>
              <div role="menu" aria-label="Edit">
                {menuAction(
                  "Project details",
                  () => {
                    setActiveTab(0);
                    requestAnimationFrame(() =>
                      document
                        .querySelector<HTMLInputElement>(
                          ".projects-panel input",
                        )
                        ?.focus(),
                    );
                  },
                  !placement.doc(),
                )}
                {menuAction("Configuration", (target) =>
                  openSettings(target),
                )}
              </div>
            </details>
            <details>
              <summary
                onClick={(event) => closeSiblingMenus(event.currentTarget)}
              >
                About
              </summary>
              <div role="menu" aria-label="About">
                {menuAction("About PCB RE Studio", (target) =>
                  openAbout(target),
                )}
              </div>
            </details>
          </nav>
        </div>
        <div
          class="window-title"
          title={`PCB RE Studio - ${projectTitle() || "No project open"}`}
          onMouseDown={(event) => {
            if (event.button === 0 && native)
              action(event.detail === 2 ? "toggleMaximize" : "startDragging");
          }}
        >
          PCB RE Studio <span>- {projectTitle() || "No project open"}</span>
        </div>
        <WindowControls native={native} maximized={maximized()} onAction={action} />
      </header>

      <div class="workspace-tabs">
        <div
          class="workspace-tablist"
          role="tablist"
          aria-label="Workspace tabs"
          onKeyDown={(event) => {
            const enabledIndices = tabs
              .map((_, i) => i)
              .filter((i) => i === 0 || hasProject());
            const currentPos = enabledIndices.indexOf(activeTab());
            if (currentPos === -1) return;
            const next =
              event.key === "ArrowRight"
                ? enabledIndices[(currentPos + 1) % enabledIndices.length]
                : event.key === "ArrowLeft"
                  ? enabledIndices[
                      (currentPos + enabledIndices.length - 1) %
                        enabledIndices.length
                    ]
                  : event.key === "Home"
                    ? enabledIndices[0]
                    : event.key === "End"
                      ? enabledIndices.at(-1)!
                      : null;
            if (next !== null) {
              event.preventDefault();
              setActiveTab(next);
              tabButtons[next]?.focus();
              tabButtons[next]?.scrollIntoView?.({
                block: "nearest",
                inline: "nearest",
              });
            }
          }}
        >
          <For each={tabs}>
            {(name, index) => {
              const isDisabled = () => index() !== 0 && !hasProject();
              return (
                <button
                  ref={(element) => {
                    tabButtons[index()] = element;
                  }}
                  role="tab"
                  id={`tab-${index()}`}
                  aria-selected={activeTab() === index()}
                  aria-controls={`panel-${index()}`}
                  disabled={isDisabled()}
                  title={
                    isDisabled()
                      ? "Open or create a project to enable this tab"
                      : undefined
                  }
                  tabIndex={activeTab() === index() ? 0 : -1}
                  onClick={() => {
                    if (!isDisabled()) {
                      setActiveTab(index());
                    }
                  }}
                >
                  {name}
                </button>
              );
            }}
          </For>
        </div>
        {/* Right group: save message, then the issues and help buttons. The
            wrapper owns the auto left margin, so when the message changes
            length it grows into the free space and the buttons hold their
            positions (see .tab-row-right in theme.css). */}
        <div class="tab-row-right">
          <SaveBadge store={placement} />
          <QueueStatus store={placement} />
          <IssuesBrowser store={placement} onReveal={request => {
            if (request.session !== placement.projectSession()) return;
            const mapping = request.issue.mapping;
            if (mapping) {
              // Board Mapping issue: activate the duplicated markings' scene tab
              // and select every member. With the panel detached the tab switch
              // travels in a frame and the guest selects and frames the scene;
              // the authority only has to raise the guest window.
              placement.activateMappingTab(mapping.tabId);
              if (mappingDetached()) {
                panelLink?.reveal({ session: request.session, tabId: mapping.tabId, componentIds: mapping.componentIds });
                showMappingWindow();
                return;
              }
              placement.setSelectedId(mapping.componentIds[0] ?? null);
              placement.selectMany(mapping.componentIds);
              setActiveTab(1);
              requestAnimationFrame(() => {
                const size = placement.viewport();
                if (size.width > 0) {
                  placement.setView(fitScene(size, placement.sceneBoards(), placement.view().orientation, undefined, placement.sceneComponents()));
                }
              });
              return;
            }
            placement.visual.activate(request.issue.pcbId);
            setActiveTab(2);
            setIssueReveal(request);
          }} />
          <ShortcutsHelp activeTab={tabs[activeTab()]} />
        </div>
      </div>
      <div class="workspace">
        <main>
          <For each={tabs}>
            {(name, index) => (
              <section
                class={`editor-panel${index() === 0 ? " projects-host" : index() === 1 || index() === 2 ? " placement-host" : " electrical-host"}`}
                id={`panel-${index()}`}
                role="tabpanel"
                aria-labelledby={`tab-${index()}`}
                hidden={activeTab() !== index()}
              >
                <Show
                  when={index() === 1}
                  fallback={
                    <Show
                      when={index() === 0}
                      fallback={
                        <Show
                          when={index() === 2}
                          fallback={
                            <Show
                              when={index() === 5}
                              fallback={
                                <Show
                                  when={index() === 3}
                                  fallback={
                                    <BomPanel
                                      store={placement}
                                      active={activeTab() === 4}
                                      onNavigate={(componentId) => {
                                        sessionStorage.setItem(
                                          "electrical-navigation",
                                          JSON.stringify({ componentId }),
                                        );
                                        setActiveTab(2);
                                      }}
                                      onReplace={(ids) => {
                                        sessionStorage.setItem(
                                          "component-replace",
                                          JSON.stringify(ids),
                                        );
                                        setActiveTab(2);
                                      }}
                                    />
                                  }
                                >
                                  <SchematicPanel
                                    store={placement}
                                    active={activeTab() === 3}
                                    onNavigate={(componentId) => {
                                      sessionStorage.setItem(
                                        "electrical-navigation",
                                        JSON.stringify({ componentId }),
                                      );
                                      setActiveTab(2);
                                    }}
                                    onReplace={(ids) => {
                                      sessionStorage.setItem(
                                        "component-replace",
                                        JSON.stringify(ids),
                                      );
                                      setActiveTab(2);
                                    }}
                                  />
                                </Show>
                              }
                            >
                              <NetsPanel
                                store={placement}
                                active={activeTab() === 5}
                                onNavigate={() => setActiveTab(2)}
                              />
                            </Show>
                          }
                        >
                          <VisualPanel
                            issueReveal={issueReveal()}
                            store={placement}
                            active={activeTab() === 2}
                          />
                        </Show>
                      }
                    >
                      <div class="projects-workspace">
                        <ProjectsPanel
                          store={placement}
                          onOpenSettings={() =>
                            openSettings(document.activeElement)
                          }
                        />
                      </div>
                    </Show>
                  }
                >
                  <Show
                    when={!mappingDetached()}
                    fallback={
                      <DetachedPanelNotice
                        error={() => placement.panelError()}
                        onShow={showMappingWindow}
                        onReturn={returnMapping}
                      />
                    }
                  >
                    <PlacementPanel
                      store={placement}
                      onOpenProjectsTab={() => setActiveTab(0)}
                      onDetach={detachMapping}
                    />
                  </Show>
                </Show>
              </section>
            )}
          </For>
        </main>
      </div>
      <footer>
        <span role="status">{footerText()}</span>
      </footer>
      <Show when={aboutOpen()}>
        <AboutDialog
          appInfo={appInfo()}
          restoreFocusTo={aboutInvoker}
          onClose={() => setAboutOpen(false)}
        />
      </Show>
      {/* Root-level, so a prompt raised from the Projects tab stays visible
          whichever tab is active by the time the flow reaches it. */}
      <Show when={placement.pendingConfirmation()} keyed>
        {(request) => (
          <ConfirmDialog
            title={request.title}
            message={request.message}
            confirmLabel={request.confirmLabel}
            onAnswer={placement.answerConfirmation}
          />
        )}
      </Show>
      <Show when={settingsOpen()}>
        <AutosaveSettingsModal
          store={placement}
          initial={autosave()}
          theme={theme()}
          appInfo={appInfo()}
          onToggleTheme={toggleTheme}
          restoreFocusTo={settingsInvoker}
          onApply={applyAutosaveSettings}
          onClose={() => setSettingsOpen(false)}
        />
      </Show>
    </div>
  );
}
