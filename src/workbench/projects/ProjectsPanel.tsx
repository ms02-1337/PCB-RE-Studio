import { ActionIcon } from "../ActionIcon";
// Projects tab: the project home. With a project open it shows a card with
// editable metadata (name/description via updateProjectMeta), timestamps,
// the file path, a stats line, and the lifecycle actions (all flows live in
// the store so menus can share them). Without one it offers
// New/Open plus the recent-projects list. Browser preview disables the
// dialog-backed actions honestly.

import { Show, createEffect, createSignal } from "solid-js";
import { isTauri } from "@tauri-apps/api/core";
import type { PlacementStore } from "../placement/store";
import { RecentProjects } from "./RecentProjects";

const PREVIEW_TITLE = "Projects are available in the desktop app.";

/** "YYYY-MM-DD HH:MM" (local time) from an RFC3339 string; "" when unparseable. */
export function formatDateTime(iso: string | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function formatSize(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

export function ProjectsPanel(props: {
  store: PlacementStore;
  onOpenSettings: () => void;
}) {
  const store = props.store;
  const preview = () => !isTauri();
  const previewTitle = () => (preview() ? PREVIEW_TITLE : undefined);
  const [nameDraft, setNameDraft] = createSignal("");
  const [descriptionDraft, setDescriptionDraft] = createSignal("");

  // Drafts follow the document so external renames (save-as adopts the file
  // base name) and project switches re-seed the fields; commits are the only
  // writes, so typing never touches the store.
  createEffect(() => {
    setNameDraft(store.doc()?.name ?? "");
    setDescriptionDraft(store.doc()?.description ?? "");
  });

  const commitName = () => {
    const current = store.doc();
    if (!current || nameDraft() === current.name) return;
    store.updateProjectMeta({ name: nameDraft() });
    // A rejected rename (empty after trim) reverts the field.
    setNameDraft(store.doc()?.name ?? current.name);
  };

  const commitDescription = () => {
    const current = store.doc();
    if (!current || descriptionDraft() === (current.description ?? "")) return;
    store.updateProjectMeta({ description: descriptionDraft() });
    // A rejected edit (over 4000 characters) reverts the field, like the name.
    setDescriptionDraft(store.doc()?.description ?? current.description ?? "");
  };

  const assetBytes = () => Object.values(store.doc()?.assets ?? {}).reduce(
    (sum, asset) => sum + asset.size, 0,
  );

  const visualPcbs = () => store.doc()?.visualEditor?.pcbs ?? [];
  const visualImagesCount = () =>
    visualPcbs().reduce((sum, pcb) => sum + (pcb.images?.length ?? 0), 0);
  const visualTracesCount = () =>
    visualPcbs().reduce((sum, pcb) => sum + (pcb.traces?.length ?? 0), 0);
  const visualViasCount = () =>
    visualPcbs().reduce((sum, pcb) => sum + (pcb.vias?.length ?? 0), 0);
  const visualZonesCount = () =>
    visualPcbs().reduce((sum, pcb) => sum + (pcb.zones?.length ?? 0), 0);
  const visualNetsCount = () =>
    visualPcbs().reduce((sum, pcb) => sum + (pcb.nets?.length ?? 0), 0);

  const componentsCount = () => store.doc()?.components.length ?? 0;
  const verifiedCount = () =>
    store.doc()?.components.filter((c) => c.status === "verified").length ?? 0;
  const typesCount = () => store.doc()?.types.length ?? 0;
  const layersCount = () => store.doc()?.boards.length ?? 0;
  const assetsCount = () => Object.keys(store.doc()?.assets ?? {}).length;

  const actionButton = (
    label: string,
    run: () => void,
    title: string,
    extra?: { class?: string },
  ) => (
    <button
      class={extra?.class}
      onClick={run}
      disabled={preview()}
      title={previewTitle() ?? title}
    >
      <ActionIcon name={label} />{label}
    </button>
  );

  return (
    <div class="projects-panel">
      <Show when={store.panelError()}>
        <p class="projects-error" role="alert">
          {store.panelError()}
        </p>
      </Show>
      <Show
        when={store.doc()}
        fallback={
          <div class="empty-state projects-empty">
            <span class="empty-mark" aria-hidden="true">
              ▧
            </span>
            <h1>Projects</h1>
            <p>No project open.</p>
            <p class="muted">
              Create a .pcbrew working project or open an existing project to start documenting a board.
            </p>
            <div
              class="projects-actions"
              role="toolbar"
              aria-label="Project actions"
            >
              {actionButton(
                "New project…",
                () => void store.newProjectFlow(),
                "Create a new project file",
              )}
              {actionButton(
                "Open…",
                () => void store.openProjectFlow(),
                "Open a working project or portable archive",
              )}
              {actionButton(
                "Import project…",
                () => void store.importProjectFlow(),
                "Import an existing project into a new working file",
              )}
            </div>
            <RecentProjects store={store} />
          </div>
        }
      >
        <div class="projects-card">
          <div class="projects-heading">
            <h1>Project overview</h1>
            <p class="muted">
              Project details and board documentation at a glance.
            </p>
          </div>
          <div class="projects-stats" aria-label="Project statistics">
            <div class="projects-stats-group">
              <h2 class="projects-stats-heading">Board mapping</h2>
              <dl class="project-metrics">
                <div><dt>Layers</dt><dd>{layersCount()}</dd></div>
                <div><dt>Components</dt><dd>{componentsCount()}</dd></div>
                <div><dt>Verified</dt><dd>{verifiedCount()}</dd></div>
                <div><dt>Component types</dt><dd>{typesCount()}</dd></div>
              </dl>
            </div>
            <div class="projects-stats-group">
              <h2 class="projects-stats-heading">Visual editor</h2>
              <dl class="project-metrics">
                <div><dt>Photographs</dt><dd>{visualImagesCount()}</dd></div>
                <div><dt>Traces</dt><dd>{visualTracesCount()}</dd></div>
                <div><dt>Vias</dt><dd>{visualViasCount()}</dd></div>
                <div><dt>Zones</dt><dd>{visualZonesCount()}</dd></div>
                <div><dt>Nets</dt><dd>{visualNetsCount()}</dd></div>
              </dl>
            </div>
            <div class="projects-stats-group">
              <h2 class="projects-stats-heading">Storage & Assets</h2>
              <dl class="project-metrics">
                <div><dt>Assets</dt><dd>{assetsCount()}</dd></div>
                <div><dt>Asset storage</dt><dd>{formatSize(assetBytes())}</dd></div>
              </dl>
            </div>
          </div>
          <label>
            <span>Project name</span>
            <input
              type="text"
              value={nameDraft()}
              onInput={(event) => setNameDraft(event.currentTarget.value)}
              onBlur={commitName}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  event.currentTarget.blur();
                }
              }}
            />
          </label>
          <label>
            <span>Description</span>
            <textarea
              rows={3}
              placeholder="What this project documents…"
              value={descriptionDraft()}
              onInput={(event) =>
                setDescriptionDraft(event.currentTarget.value)
              }
              onBlur={commitDescription}
            />
          </label>
          <div class="projects-meta">
            <p>Created {formatDateTime(store.doc()?.createdAt) || "-"}</p>
            <p>Updated {formatDateTime(store.doc()?.updatedAt) || "-"}</p>
            <p class="projects-path" title={store.projectPath() ?? undefined}>
              {store.projectPath()}
            </p>
          </div>
          <Show when={/\.pcbre$/i.test(store.projectPath() ?? "")}>
            <p class="muted">
              This project uses a portable archive. Use Save as… to create a .pcbrew working
              project for faster saves. Your original archive will be preserved.
            </p>
          </Show>
          <div
            class="projects-actions"
            role="toolbar"
            aria-label="Project actions"
          >
            {actionButton(
              "New project…",
              () => void store.newProjectFlow(),
              "Create a new project file",
            )}
            {actionButton(
              "Open…",
              () => void store.openProjectFlow(),
              "Open a working project or portable archive",
            )}
            {actionButton(
              "Save as…",
              () => void store.saveAsFlow(),
              "Save to a .pcbrew working file for incremental saves",
            )}
            {actionButton(
              "Export copy…",
              () => void store.exportCopyFlow(),
              "Export a portable .pcbre archive with all referenced images",
            )}
            {actionButton(
              "Delete…",
              () => void store.deleteProjectFlow(),
              "Permanently delete the project file",
              { class: "danger" },
            )}
            <button
              onClick={() => void store.closeProjectFlow()}
              disabled={!store.doc()}
              title="Close the project and clear staged assets"
            ><ActionIcon name="Close project" />
              Close project
            </button>
          </div>
        </div>
      </Show>
    </div>
  );
}
