[← Previous: Getting started](getting-started.md) · [User guide](README.md) · [Next: Marking components](board-mapping.md)

# Projects, saving and autosave

Everything you do lives in one project file — a `.pcbre` file. This chapter covers the project dashboard, the ways a project can be saved and copied, and what the save badge is telling you.

## The .pcbre file

A `.pcbre` file is a portable container. Inside it:

- `project.json` — the document: boards, components, photographs placements, copper, nets, settings.
- The photographs themselves, stored once each no matter how many components reference them.

Nothing is stored outside the file, and nothing is uploaded anywhere. Copying the file to another computer moves the whole project, photos included.

## The project dashboard

With a project open, the **Projects** tab shows the overview card:

- **Project name** — an editable field; it cannot be empty. The window title follows it.
- **Description** — free text (up to 4000 characters) describing what the project documents.
- **Created / Updated** timestamps and the file path.
- **Statistics** in three groups: _Board mapping_ (layers, components, verified, component types), _Visual editor_ (photographs, traces, vias, zones, nets) and _Storage & Assets_ (asset count and total storage size).

<!-- TODO(capture): Projects tab overview card with a populated project (a few components, two photos, some nets). -->

![The project overview card with statistics](images/projects-dashboard.png)

The action row holds every project lifecycle action:

| Action            | What it does                                                                                               |
| ----------------- | ---------------------------------------------------------------------------------------------------------- |
| **New project…**  | Creates and opens a new `.pcbre` file.                                                                     |
| **Open…**         | Opens an existing `.pcbre` file.                                                                           |
| **Save as…**      | Saves to a new file and continues working in it.                                                           |
| **Export copy…**  | Writes a standalone copy to a path you choose **without switching to it** — the open project stays active. |
| **Delete…**       | Permanently deletes the project file from disk, after confirmation.                                        |
| **Close project** | Closes the project and clears staged assets.                                                               |

Deleting asks for confirmation, saves your unsaved work first, and removes the project from the recent list. If the deletion fails (for example the file is locked), the project stays open and the error is reported.

The same actions are in the **File** menu, together with **Import project…** and **Open recent**.

## Saving

Your work is saved inside the open `.pcbre` file, in place.

- **Ctrl/Cmd+S** saves now, from any tab.
- **Autosave** writes automatically after you stop editing. It is enabled by default with a short delay; configure the delay or disable it under **Edit → Configuration**, on the **Autosave** tab (anything between 500 ms and 60 seconds). With autosave disabled nothing is ever written automatically — **Ctrl/Cmd+S** remains the only way to save.
- Destructive project actions (open, import, delete, close, open a recent project) save your unsaved work first, so confirming them cannot lose edits.

## The save badge

The badge at the right end of the tab row shows the save state from every tab, with a colored dot:

<!-- TODO(capture): closeup of the save badge in the "Saved" state, cropped around the tab row's right end. -->

![The save badge showing the saved state](images/save-badge.png)

| State               | Meaning                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| **Unsaved changes** | There are edits not yet written. Autosave will pick them up, or press Ctrl/Cmd+S.                                                     |
| **Saving…**         | A save is in progress.                                                                                                                |
| **Saved HH:MM:SS**  | The file on disk matches your work; the time is when it was saved.                                                                    |
| **Save failed**     | The last save could not write the file — check the disk and the file's location.                                                      |
| **Save blocked**    | A save is not possible right now (for example a validation problem that must be fixed first, such as duplicate component references). |

## Undo and redo

- **Ctrl/Cmd+Z** undoes the last document edit — including picture crops and copper gestures — in the Board Mapping and Visual Editor tabs.
- **Ctrl/Cmd+Y** or **Ctrl/Cmd+Shift+Z** redoes it.

Undo and redo work on document changes, one gesture at a time: a full drag, a crop or a whole align operation is a single undo step. Text fields keep their own normal text undo. Opening a different project resets the undo history.

---

[← Previous: Getting started](getting-started.md) · [User guide](README.md) · [Next: Marking components](board-mapping.md)
