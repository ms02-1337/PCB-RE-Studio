[← Previous: Exporting your work](exporting.md) · [User guide](README.md) · [Next: Tips and troubleshooting](tips-and-troubleshooting.md)

# Keyboard shortcuts

Shortcuts are shown on button tooltips throughout the application. **Ctrl/Cmd** means Ctrl on Windows/Linux and Cmd on macOS.

## Global

| Keys                               | Action                                                           |
| ---------------------------------- | ---------------------------------------------------------------- |
| `Ctrl/Cmd+S`                       | Save the project                                                 |
| `Ctrl/Cmd+Z`                       | Undo (Board Mapping and Visual Editor, outside text fields)      |
| `Ctrl/Cmd+Y` or `Ctrl/Cmd+Shift+Z` | Redo                                                             |
| `Escape`                           | Close menus and dialogs, cancel tools                            |
| `F2`                               | Rename the selected item (mapping tab, image card, PCB tab, net) |
| `Shift+F10` / context menu key     | Open the context menu of the focused item                        |

## Board Mapping

| Keys                                  | Action                                                           |
| ------------------------------------- | ---------------------------------------------------------------- |
| `V` `R` `E` `S` `O` `P` `H` `C`       | Select · Rect · Ellipse · Square · Circle · Polygon · Pan · Crop |
| `0`                                   | Fit to view                                                      |
| `1`                                   | Zoom 100%                                                        |
| `+` / `−`                             | Zoom in / out                                                    |
| Mouse wheel                           | Zoom at the cursor                                               |
| `Space` (hold)                        | Pan                                                              |
| `Shift+R` / `Shift+L`                 | Rotate the view right / left                                     |
| `Shift+H` / `Shift+V`                 | Flip the view horizontally / vertically                          |
| Arrow keys                            | Nudge selection (Shift = 10 px steps)                            |
| `Delete` / `Backspace`                | Delete selection                                                 |
| `Ctrl/Cmd+C`                          | Copy the selected marking (works while locked)                   |
| `Ctrl/Cmd+D`                          | Duplicate selection                                              |
| `Enter`                               | Close a polygon                                                  |
| `Backspace` (while drawing a polygon) | Remove the last polygon point                                    |
| `Escape`                              | Clear selection / cancel crop or drag                            |
| `Ctrl/Cmd+V`                          | Paste an image onto the selected component; when the OS clipboard has no image, paste the copied marking instead |

Every shortcut in this table also works in a [separate Board Mapping window](board-mapping.md#board-mapping-in-its-own-window), and so do Save, Undo and Redo from the global table above — they act on the project, history and file the two windows share.

## Visual Editor

| Keys                                      | Action                                                |
| ----------------------------------------- | ----------------------------------------------------- |
| `F2`                                      | Rename the selected photograph or PCB tab             |
| Arrow keys                                | Reorder the selected image card in the sidebar        |
| `Escape`                                  | Return to Select; cancel the active tool or placement |
| `R`                                       | Rotate a component while placing it                   |
| `Ctrl/Cmd+C`                              | Copy the selected placed component                    |
| `Ctrl/Cmd+V`                              | Paste a copy (fresh reference, offset, fresh unconnected terminals) |
| `Shift` (while drawing)                   | 15° snap in Rotate; bypass snapping for copper points |
| `Shift` (while dragging the rotate gizmo) | Snap rotation to 15° steps                            |

## Schematic

| Keys                      | Action                                     |
| ------------------------- | ------------------------------------------ |
| Arrow keys                | Move the selection                         |
| `Enter`                   | Finish a wire on a pin                     |
| `R`                       | Rotate the selection                       |
| `Delete` / `Backspace`    | Delete the selection (wire segment, joint) |
| Double-click (on a joint) | Remove a wire bend                         |
| `Escape`                  | Cancel the current action                  |

## Dialogs

Dialogs trap keyboard focus, close on `Escape`, and restore focus to the control that opened them. Menus and tab rows support `ArrowUp`/`ArrowDown`/`ArrowLeft`/`ArrowRight` with `Home` and `End`.

---

[← Previous: Exporting your work](exporting.md) · [User guide](README.md) · [Next: Tips and troubleshooting](tips-and-troubleshooting.md)
