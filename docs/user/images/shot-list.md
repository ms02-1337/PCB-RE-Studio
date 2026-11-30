# Screenshot shot list

Every screenshot referenced by the user guide, with the exact state to set up before capturing. Work top to bottom; each capture builds on the previous ones for the same demo project.

**Consistency rules for every shot**

- Dark theme (the default), default window size, 100% zoom unless the step says otherwise.
- Use one demo project throughout: a two-layer board with a front and a back photo, a handful of marked components (at least one with photos and a datasheet), a few nets, traces and vias.
- Capture the full window unless the shot says _cropped_.
- Save as PNG, exact filename, into this `images/` folder. Then tick the box.

| ☐   | File                                | Page                   | Setup                                                                                                                                           |
| --- | ----------------------------------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| ☐   | `getting-started-window.png`        | Getting started        | Desktop app, no project open, Projects tab selected                                                                                             |
| ☐   | `projects-overview.png`             | Getting started        | Project open, Projects tab, overview card with some statistics                                                                                  |
| ☐   | `photos-align-overview.png`         | Getting started        | Visual Editor, two photos mid-alignment (second photo semi-transparent over the first)                                                          |
| ☐   | `projects-dashboard.png`            | Projects, saving       | Projects tab, populated project — statistics groups, editable name/description, action row                                                      |
| ☐   | `save-badge.png`                    | Projects, saving       | _Cropped_: the right end of the tab row with the badge in "Saved HH:MM:SS" state                                                                |
| ☐   | `board-mapping-tab.png`             | Marking components     | Board Mapping tab: photo with 4–6 colored markings, one selected (inspector open)                                                               |
| ☐   | `board-mapping-toolbar.png`         | Marking components     | _Cropped_: the vertical tool toolbar with a tooltip visible on one button                                                                       |
| ☐   | `board-mapping-orientation.png`     | Marking components     | View menu open under the header's View button; the sheet turned 90°                                                                             |
| ☐   | `board-mapping-separate-window.png` | Marking components     | Both windows side by side: the separate Board Mapping window with the marked board, the main window on its Board Mapping tab showing the notice |
| ☐   | `component-inspector.png`           | Marking components     | A component with reference, type, part number, value, marking, package, status filled in                                                        |
| ☐   | `component-photos.png`              | Marking components     | Inspector Image section with two photo thumbnails, one caption being edited                                                                     |
| ☐   | `manage-types.png`                  | Marking components     | Manage types dialog with 3–4 rows, one color swatch's picker opened                                                                             |
| ☐   | `picture-inspector.png`             | Marking components     | Picture selected: name, rotate/mirror icons, fine rotation, scale, crop row visible                                                             |
| ☐   | `visual-image-cards.png`            | Photographs            | Visual Editor, Images sidebar with two cards — eye, lock, flips, layer select, opacity visible                                                  |
| ☐   | `measure-line.png`                  | Photographs            | A measured line across a component body with its px readout                                                                                     |
| ☐   | `calibrate-dialog.png`              | Photographs            | The real-length dialog open with a measured span under it                                                                                       |
| ☐   | `align-loupe.png`                   | Photographs            | Mid-align: markers 1–2 placed on the moving photo, the ~4× loupe near the cursor                                                                |
| ☐   | `crop-preview.png`                  | Photographs            | Crop rectangle dragged in the photo's own axes, outside dimmed                                                                                  |
| ☐   | `resize-lines.png`                  | Photographs            | A horizontal resize reference line with the mm prompt open                                                                                      |
| ☐   | `deskew-handles.png`                | Photographs            | Deskew quad handles positioned on a board's corners, before confirming                                                                          |
| ☐   | `mirror-all.png`                    | Photographs            | The mirror-all confirmation dialog over a multi-photo scene                                                                                     |
| ☐   | `trace-drawing.png`                 | Drawing copper         | A trace in progress — translucent width dot at the cursor, partial trace committed                                                              |
| ☐   | `zone-net-prompt.png`               | Drawing copper         | A zone outline being drawn (filled) with the net prompt visible                                                                                 |
| ☐   | `net-join-dialog.png`               | Drawing copper         | The net-join dialog with the survivor dropdown open                                                                                             |
| ☐   | `open-endpoint-rings.png`           | Drawing copper         | A half-routed trace with red open-end rings near an unconnected pad                                                                             |
| ☐   | `library-settings.png`              | Components & libraries | Configuration → Libraries with 1–2 sources, a rescan in progress                                                                                |
| ☐   | `component-manager-start.png`       | Components & libraries | Component manager start step: saved / new component choice                                                                                      |
| ☐   | `component-review.png`              | Components & libraries | Review step: side-by-side previews, pin assignment table                                                                                        |
| ☐   | `placement-ghost.png`               | Components & libraries | The translucent footprint ghost over a photo, mid-placement                                                                                     |
| ☐   | `component-inspector-visual.png`    | Components & libraries | Component inspector with terminal table: nets and NC flags                                                                                      |
| ☐   | `schematic-sheet.png`               | Schematic              | A sheet with symbol units, wires, a junction and a net label                                                                                    |
| ☐   | `schematic-wire-joints.png`         | Schematic              | A selected wire with the midpoint add-joint handle and the right-click menu open                                                                |
| ☐   | `bom-table.png`                     | BOM                    | Several grouped rows, one row's inline editors visible                                                                                          |
| ☐   | `bom-replace.png`                   | BOM                    | The references/replace dialog with a subset selected                                                                                            |
| ☐   | `nets-table.png`                    | Nets                   | A few nets with distinct colors and element counts                                                                                              |
| ☐   | `net-elements.png`                  | Nets                   | The elements dialog for a populated net                                                                                                         |
| ☐   | `issues-browser.png`                | Checking               | Issues browser with mixed categories, one card expanded                                                                                         |
| ☐   | `issue-reveal.png`                  | Checking               | The canvas after "Show on canvas": a component framed by the yellow outline                                                                     |
| ☐   | `html-report.png`                   | Exporting              | The exported report in a browser: a scene, the details drawer open                                                                              |
| ☐   | `workbench-overview.png`            | Home                   | Full workbench, Visual Editor active, all six tabs and save badge visible                                                                       |

## Suggested capture order

1. Create the demo project and add both photos (front, back).
2. `getting-started-window.png` **before** opening anything — or take it first with no project.
3. Calibrate, align (`calibrate-dialog`, `photos-align-overview`, `align-loupe`, then measure/crop/resize/deskew/mirror setups).
4. Visual Editor copper and components, nets (`trace-drawing` … `component-inspector-visual`, `nets-table`, `net-elements`).
5. Board Mapping tab on the same board (`board-mapping-*`, `component-*`, `manage-types`, `picture-inspector`).
6. Schematic, BOM, issues, exports, and finally `workbench-overview.png` and the cropped badges/toolbars.
