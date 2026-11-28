[← Previous: Home](README.md) · [User guide](README.md) · [Next: Projects, saving and autosave](projects-and-saving.md)

# Getting started

PCB RE Studio is a desktop application for reverse engineering printed circuit boards from photographs. You load photos of the board, line them up, mark the components, draw the copper, and export the result as a report, a bill of materials, or a KiCad package.

This page gets you from nothing to an open project.

## Running the application

PCB RE Studio is not installed from an installer yet. Today you run it from source (see the repository `README.md` for the one-time setup). There is no setup program to download; a packaged installer is a planned addition.

- On Windows: `npm run tauri -- dev` starts the desktop application in a development build.

You can also open the interface in a plain web browser with `npm run dev`. The browser preview is useful for looking at the interface, but anything that touches your files — creating projects, importing photos, exporting — is honestly disabled there with a note that the action is only available in the desktop app. Everything below assumes the desktop app.

<!-- TODO(capture): desktop app, fresh start, no project open — the empty window with title bar, tab row and Projects tab. -->

![The PCB RE Studio window with no project open](images/getting-started-window.png)

## The window

The window has four fixed regions:

- The **title bar** at the top holds the app symbol, the **File**, **Edit** and **About** menus, the window title in the middle, and the minimize, maximize and close buttons at the right. Drag the empty title bar to move the window; double-click it to maximize.
- The **workspace tab row** sits below it: **Projects, Board Mapping, Visual Editor, Schematic, BOM** and **Nets**. These tabs are the application — each one is a work area described in its own chapter. Until a project is open, only the Projects tab is enabled.
- The **save badge** at the right end of the tab row shows the save state of the open project in every tab (see [Projects, saving and autosave](projects-and-saving.md)).
- The **status bar** along the bottom edge carries compact status information.

The dark theme is the default. Switch to light under **Edit → Configuration**, on the **General** tab. The preference is remembered locally.

## Creating your first project

All work lives inside a **project** — a single `.pcbrew` working file on your computer (with `.pcbre` archives for exchange). Photos, component markings, copper and settings are stored inside that one file, so a project is easy to copy, back up, or move to another machine.

1. On the **Projects** tab, click **New project…**
2. Choose where to save the file and give it a name.
3. The project is created and opened immediately. The tab row unlocks and the window title shows the project name.

With a project open, the Projects tab becomes a dashboard: the project name and description are editable at the top, followed by live statistics (components, photographs, traces, nets, storage) and the project actions.

<!-- TODO(capture): Projects tab with a project open — the "Project overview" card with statistics and actions. -->

![The Projects tab with a project open](images/projects-overview.png)

There are three more ways to get a project open:

- **Open…** opens an existing `.pcbrew` working file or `.pcbre` archive.
- **Import project…** imports an existing `.pcbre` archive or `.pcbrew` project into a new working file and opens it — useful for starting work on someone else's file without touching it. Your unsaved work is saved first; cancelling either file picker leaves your current project untouched.
- **Open recent** in the File menu lists the last ten projects you had open. Opening one saves your current unsaved work first.

## Starting a board, end to end

A typical reverse engineering session looks like this:

1. **Add photographs** in the Visual Editor — front, back, and any inner layers. See [Photographs: measure, calibrate and align](photos-align-calibrate.md).
2. **Calibrate** so millimetres are real, then **Align** the photos to each other.
3. **Mark components** — either quickly on a photo in the Board Mapping tab, or electrically in the Visual Editor with real KiCad footprints. See [Marking components](board-mapping.md) and [Components and KiCad libraries](components-and-libraries.md).
4. **Draw the copper** — traces, zones and vias — and assign nets. See [Drawing copper and assigning nets](copper-and-nets-drawing.md).
5. **Draw a schematic** sheet and check the **BOM** and **Nets** tabs.
6. **Run the Issues browser** to find unfinished work, then **export**: an HTML report, a KiCad package, or a CSV.

<!-- TODO(capture): Visual Editor with two overlapping photographs mid-alignment — the "poster shot" for the workflow. -->

![Two board photographs being aligned in the Visual Editor](images/photos-align-overview.png)

## What is not available yet

To set expectations honestly:

- There is no installer or packaged release yet; you run from source.
- Importing existing board designs (KiCad layouts, Gerber files, netlists) is not supported yet — you start from photographs.
- Releases and publishing are deferred while the application is under active development.

Features that arrive will get their own chapters here.

---

[← Previous: Home](README.md) · [User guide](README.md) · [Next: Projects, saving and autosave](projects-and-saving.md)
