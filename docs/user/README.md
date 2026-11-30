# PCB RE Studio User Guide

PCB RE Studio is a desktop workbench for reverse engineering printed circuit boards from photographs. You load photos of the board, set the real scale, line the photos up, mark the components, draw the copper, name the connections, and export a report, a bill of materials, or a KiCad schematic package.

Everything runs locally and lives inside one `.pcbrew` working project file, with portable `.pcbre` export — nothing is installed as a service and nothing is uploaded.

## What you can do

- Load front, back and inner-layer photographs and **align** them so the same pad sits in the same place in every photo.
- **Calibrate** the board so millimetres are real, and measure distances on the photos.
- Mark components two ways: quickly with shapes on a photo (**Board Mapping**), or electrically with real KiCad footprints (**Visual Editor**).
- Draw the copper — traces, zones and through-vias — and assign every piece to a named **net**.
- Draw a **schematic** sheet with wires, junctions and net labels; keep a grouped **BOM**.
- Record component details: reference, type, value, part number, photos, datasheet links and notes.
- **Check** for unfinished work with the Issues browser, and export an **HTML report**, a **KiCad 9 package**, or a **CSV**.

## Quick start

1. Create a project: **Projects** tab → **New project…** (see [Getting started](getting-started.md)).
2. In the **Visual Editor**, **Add image** for the front photo, then the back.
3. **Calibrate** across a feature of known length, then **Align** the back photo onto the front with four marker pairs (see [Photographs](photos-align-calibrate.md)).
4. Mark components: quickly in **Board Mapping** with shapes, or electrically with **Place component** (see [Marking components](board-mapping.md), [Components and KiCad libraries](components-and-libraries.md)).
5. Draw traces, zones and vias, and name the nets (see [Drawing copper](copper-and-nets-drawing.md)).
6. Wire the schematic, review the **BOM** and **Nets** tabs, run the **Issues** browser, then export (see [Exporting your work](exporting.md)).

<!-- TODO(capture): full workbench with a real project — photos aligned on the Visual Editor canvas, all six tabs and the save badge visible. -->

![The PCB RE Studio workbench with a project open](images/workbench-overview.png)

## Guide pages

| Chapter                                                                | Contents                                                                             |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| [Getting started](getting-started.md)                                  | Running the app, the window, creating a project                                      |
| [Projects, saving and autosave](projects-and-saving.md)                | The `.pcbre` file, the dashboard, save states, undo/redo                             |
| [Marking components](board-mapping.md)                                 | Board Mapping: shapes, types, component details, photos, a window of its own         |
| [Photographs: measure, calibrate and align](photos-align-calibrate.md) | Image management, Measure, Calibrate, Rotate, Align, Crop, Resize, Deskew, mirroring |
| [Drawing copper and assigning nets](copper-and-nets-drawing.md)        | Traces, zones, vias, net assignment, open ends                                       |
| [Components and KiCad libraries](components-and-libraries.md)          | Library sources, the component wizard, placement, pin nets                           |
| [Drawing a schematic](schematic.md)                                    | Sheets, wires, joints, labels                                                        |
| [The bill of materials](bom.md)                                        | Grouping, editing, replacement, CSV                                                  |
| [Working with nets](nets.md)                                           | Names, colors, merging, members                                                      |
| [Checking your work](checking-your-work.md)                            | The Issues browser and canvas reveal                                                 |
| [Exporting your work](exporting.md)                                    | HTML report, KiCad package, CSV                                                      |
| [Keyboard shortcuts](keyboard-shortcuts.md)                            | Every shortcut in one table                                                          |
| [Tips and troubleshooting](tips-and-troubleshooting.md)                | Disabled tools, save problems, align results, limitations                            |

## Where things are on screen

- The **title bar** holds the File, Edit and About menus, the project name in the middle, and the window controls at the right.
- Below it, the **workspace tabs**: Projects, Board Mapping, Visual Editor, Schematic, BOM, Nets.
- At the right end of the tab row: the **Issues** button and the **save badge**.
- Most tabs follow the same shape: a tool row at the top, work area in the middle, a **Selection details** inspector at the right, and status along the bottom.
- The **Projects** tab is the project home, with the dashboard and lifecycle actions.

## Capturing screenshots

The guide references screenshots in `images/`. The capture checklist — every image, the exact state to set up, and the filename — lives in [`images/shot-list.md`](images/shot-list.md).

---

Documentation for developers lives in [`docs/architecture.md`](../architecture.md) and [`docs/design.md`](../design.md).
