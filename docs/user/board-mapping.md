[← Previous: Projects, saving and autosave](projects-and-saving.md) · [User guide](README.md) · [Next: Photographs: measure, calibrate and align](photos-align-calibrate.md)

# Marking components (Board Mapping)

The **Board Mapping** tab is the fastest way to document a board: you put a photograph on the canvas and draw a shape over every component, then fill in what it is. Each marking carries the component's reference designator, type, part number, value, photos, datasheet link and notes — and everything can be exported as a standalone HTML report.

Component markings live in the photograph's own pixels. Rotating, mirroring, scaling or cropping a picture does not move the markings; they stay glued to the features they describe.

<!-- TODO(capture): Board Mapping tab with a board photo, several colored component markings and the inspector open. -->

![The Board Mapping tab with components marked on a photograph](images/board-mapping-tab.png)

## Adding a photograph

Click **Add image…** in the header row and choose an image file. The photo appears on the canvas and as a selectable picture.

A project can hold several pictures. Each one lives on a **mapping tab** — think of them as sheets: one tab per photo (front, back, a zoomed section). Manage them on the board bar above the canvas:

- **Add** creates a new tab (you add its photo with Add image…).
- Click a tab to switch sheets.
- Double-click a tab (or press **F2**) to rename it.
- Right-click a tab for its menu, including **Delete** with confirmation.

## The tool column

The vertical toolbar at the left edge carries the tools. Icon-only buttons show their name and key on hover:

<!-- TODO(capture): the vertical tool toolbar, cropped tall, with a tooltip visible on one button. -->

![The Board Mapping tool toolbar](images/board-mapping-toolbar.png)

| Group     | Tools                                                                                                           |
| --------- | --------------------------------------------------------------------------------------------------------------- |
| Shapes    | **Rect** (R) · **Ellipse** (E) · **Square** (S, equal sides) · **Circle** (O, perfect circle) · **Polygon** (P) |
| Picture   | **Crop** (C) · rotate 90° CCW/CW · mirror vertical/horizontal                                                   |
| Selection | **Select** (V) · **Pan** (H)                                                                                    |
| View      | **Fit** (0) · **100%** (1) · zoom in/out (+/−)                                                                  |

The picture transform buttons act on the currently selected, unlocked picture and stay disabled otherwise.

## Drawing a component

1. Pick a shape tool — for most parts **Rect** is right.
2. Drag on the canvas over the component body.
3. The shape is created with the next free reference designator (Q1, Q2, …) and selected, so you can type its details straight into the inspector.

With the **Polygon** tool, click each corner; **Enter** closes the shape, **Backspace** removes the last point, and **Escape** cancels. **Square** and **Circle** lock the shape to equal sides while dragging.

## The component inspector

Select a marking (with the Select tool) and its details open in the panel at the right. Every field is optional except the reference:

<!-- TODO(capture): the component inspector with a filled-in component — reference, type, part number, value, marking, status. -->

![The component inspector with details filled in](images/component-inspector.png)

- **Component ID / reference designator** — the part label such as `R5` or `U3`. References must be unique; duplicates block saving until resolved.
- **Type** — a color-coded classification; see [Component types](#component-types) below.
- **Part number**, **Value**, **Marking** (the silk-screened text), **Package** (e.g. `SOIC-8`), **Manufacturer**.
- **Status** — _Unknown_, _Identified_ or _Verified_, so you can track how confident the documentation is.
- **Datasheet URL** — paste a link, or attach a local datasheet file; an attached file can be exported back out later.
- **Description** and **Notes** — longer observations.
- Icon-only copy buttons beside Part number, Value, datasheet URL, Description and Notes copy the saved value to the clipboard.

Bottom actions: **Lock** (a locked component ignores edits), **Duplicate** (creates a twin offset by 12 board pixels), **Delete**, and **Save** for manual commits.

### Component photos

A component can carry several photographs — the part's top marking, a close-up, the back side:

1. In the **Image** section, click **Browse…** to choose a file, or **Paste image** to grab whatever image is on the clipboard (**Ctrl/Cmd+V** works while a component is selected — an image on the clipboard wins; only when there is no usable image does the shortcut paste a copied marking instead).
2. Each photo gets a caption — type a per-photo name in its input.
3. Click a thumbnail to open a large viewer with zoom controls and drag-to-pan; close it with **Escape**, the backdrop or its close button.
4. Remove a photo with the trash button beside its caption.

<!-- TODO(capture): the Image section with two photo thumbnails, a caption being edited. -->

![Component photo thumbnails with captions](images/component-photos.png)

## Component types

Types are your own classification scheme — _Resistor_, _Capacitor_, _MCU_, _Connector_, whatever the board needs. Each type has a name, a prefix (used to generate reference designators) and a color; markings are drawn in their type's color with the reference label inside.

- The **type combobox** in the header row picks the type used for _new_ components. Click it to list all types, or type to filter by name or prefix.
- The **+** beside the combobox opens a create-type dialog that pre-fills the name from what you typed, suggests a prefix, and picks a color; **Enter** confirms and selects the new type.
- **Manage types…** opens the full editor: rename types, change a prefix, change the color via the color swatch, and delete types. A type still used by components cannot be deleted; deleting an unused type asks a simple confirmation.

<!-- TODO(capture): the Manage types dialog with a few rows, one color swatch opened. -->

![The Manage types dialog](images/manage-types.png)

## Selecting, moving and editing shapes

With the **Select** tool (V):

- Click a marking to select it; drag to move it. Drag its edges or corners to resize — rectangles and ellipses both resize from edges and corners.
- **Arrow keys** nudge the selection (hold **Shift** for 10-pixel steps), **Delete** removes it, **Ctrl/Cmd+D** duplicates, **Escape** clears the selection.
- **Ctrl/Cmd+C** copies the selected marking and **Ctrl/Cmd+V** pastes it as a new marking — fresh reference designator, offset by 12 board pixels, always unlocked, one undo step, and the copy is selected. A locked marking can still be copied; the paste lands on the active tab's picture (switching tabs re-targets it), and the clipboard survives deleting the original. If the OS clipboard holds a screenshot image, **Ctrl/Cmd+V** attaches it as a photo first — see [Component photos](#component-photos).
- Right-click a marking for its context menu: copy, paste, duplicate, rotate 90° clockwise/counterclockwise, lock/unlock, bring to front, send to back, delete. **Paste** is disabled (with a hint) until you have copied a marking; the rotate actions are disabled while the marking is locked.
- **Rotate 90° CW / CCW** turns the marking in place around its own center — rectangles swap width and height, ellipses swap their radii, and traced outlines turn with it. The reference label always stays horizontal, and each rotation is a single undo step.
- Clicking a photo selects the picture (a component under the cursor wins).
- Dragging an unlocked picture moves it — and its markings travel with it.

Hovering shows a tooltip with the component's reference, type and part number/value.

## Transforming the picture

Select the picture (not a component) and the inspector switches to the picture section:

<!-- TODO(capture): the picture inspector section — name, rotate buttons, fine rotation, scale, crop controls. -->

![The picture inspector](images/picture-inspector.png)

- **Name** — rename the picture.
- **Rotate 90° CCW/CW** and **Mirror horizontal/vertical** — also available as toolbar icons.
- **Fine rotation** in 0.1° steps for photographs that are slightly crooked.
- **Scale percent**.
- **Crop** — switch to the Crop tool (C), drag a rectangle, then apply or cancel.

All transforms are display-only and non-destructive: the original pixels are kept, and a crop can be recovered later by re-cropping wider. A locked picture ignores transforms; delete it (with its components) explicitly via the footer action if you truly want it gone.

## The view

- **Wheel** zooms toward the cursor; **Space** pans; **Fit** (0) frames the whole sheet; **100%** (1) shows real pixels; **+/−** zoom step.
- **Ctrl/Cmd+Z** undoes, **Ctrl/Cmd+Y** redoes.
- Reference labels are drawn inside their shape in a contrasting color and shrink or disappear when the shape is too small on screen — zoom in to read them.

---

[← Previous: Projects, saving and autosave](projects-and-saving.md) · [User guide](README.md) · [Next: Photographs: measure, calibrate and align](photos-align-calibrate.md)
