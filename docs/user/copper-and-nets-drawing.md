[← Previous: Photographs: measure, calibrate and align](photos-align-calibrate.md) · [User guide](README.md) · [Next: Components and KiCad libraries](components-and-libraries.md)

# Drawing copper and assigning nets

In the **Visual Editor** you can draw the board's copper — traces, zones and through-vias — on top of the photographs, and assign each piece to a net. Copper geometry is independent of the photographs: it is drawn in real millimetres and stays put even if you later crop or move a photo.

## Before you start

Copper tools require **calibration** — copper dimensions are real-world, so the PCB must know its pixels-per-millimetre scale. Until then, the trace, zone and via tools are disabled with a "Calibrate the PCB first" hint. See [Setting the real scale](photos-align-calibrate.md#setting-the-real-scale-calibrate).

## Choosing the layer

When reducing the number of copper layers in Visual editor settings, elements on removed layers need reassignment. Unlock affected components and copper first. The review checks contacts introduced by moved pads and traces, asks before clearing contacted NC terminals, and gives each independent net-conflict group its own surviving-net choice. Cancelling preserves the original PCB; accepting the review is one undo step.

The **Layer** selector at the left end of the toolbar chooses which copper layer you are looking at and drawing on. It filters copper and components to that layer. Photographs follow their eye and opacity controls regardless of layer assignment, so you can compare Front and Back photos together. Through-vias are visible on every layer.

Several photos may share a layer. Selecting a photograph on the canvas or its card activates its assigned drawing layer in the toolbar, even if it was already selected. Unassigned photographs leave the drawing layer unchanged. Eye, lock and other card controls do not select the photograph; hiding/showing photos therefore does not switch the drawing layer. Changing a card's Layer assignment still switches to that assigned layer.

Next to the view-flip buttons, four icon-only toggles hide or show overlay families on the canvas: **components**, **traces**, **vias** and **zones**. A hidden family is fully hidden — nothing is drawn, nothing can be clicked, rubber-band selection skips it and new geometry does not snap onto it; an open selection of that family is dropped. The toggles are a view for your eyes only: they never change the saved project, they are not part of undo, and they reset when you switch PCB or project. Arming a placement tool (or revealing an element from the [Issues browser](checking-your-work.md) or a nets list) automatically re-shows the family it lands in, so nothing you place or navigate to ends up invisible.

## The copper tools

Right of the layer selector: **Select**, **Place trace**, **Place zone**, **Place via**, and **Place component**.

- **Place trace** — click to start and add corner points at any angle; segments are not restricted to horizontal, vertical or 45°. Nearby pads, vias and traces still snap for connections; hold **Shift** to place a point freely. Double-click or press **Enter** to finish, or **Escape** to cancel. Before the first click a width dot follows the cursor; while drawing, a white dashed centerline with a thin black outline stays visible against light metal finishes and dark or colored solder masks. A transparent yellow band shows its actual width without hiding the photograph.
- **Place via** — click to drop a through-via. A translucent ring preview follows the cursor until the click.
- **Place zone** — click the outline points; the polygon fills while you draw with a contrasting white dashed border with black outline matching the trace draft style. Click the start point (with at least 3 points), double-click, or press **Enter** to finish and commit.
- **Place component** — opens the component library; see [Components and KiCad libraries](components-and-libraries.md).
- **Escape** at any time returns the editor to the **Select** mode.

<!-- TODO(capture): a trace being drawn — the translucent width dot preview following the cursor, part of a trace already committed. -->

![Drawing a trace with the width preview dot](images/trace-drawing.png)

## Nets

Every copper element can belong to a **net** — a named electrical connection. Nets are PCB-local, carry a random persistent color, and are managed in the **Nets** workspace tab (see [Working with nets](nets.md)). Vias, traces, zones, and connected component pads display their net's assigned color on the canvas.

Assign nets from the inspector of a selected trace, via or zone, using the filterable net box: it lists matching nets as you type, and **Enter** (or the **+**) creates a net with a new name on the spot. A zone drawn without a net prompts you for one — dismissing that prompt (Cancel, **Escape** or the backdrop) removes the just-drawn zone entirely. Unassigned zones show a dashed border with grey diagonal hatching across their interior, while net-assigned zones show a solid border with diagonal hatching in their assigned net color, ensuring high contrast against photograph backgrounds.

Zones document manually netted planes: enclosing other copper inside a zone never connects that copper automatically — membership is always explicit.

<!-- TODO(capture): a zone outline being drawn (filled) with the zone net prompt visible. -->

![Drawing a zone and assigning its net](images/zone-net-prompt.png)

## Joining nets

When a contact edit would join two different nets — a trace touching a pad of another net, or a via landing on foreign copper — a **net-join dialog** asks which net survives. Pick the survivor and the geometry commits atomically with the merge; **Cancel** aborts the whole edit without changes. Nets that are merely disconnected keep their logical membership — nothing merges on its own.

<!-- TODO(capture): the net-join conflict dialog with the survivor dropdown open. -->

![Choosing the surviving net in the join dialog](images/net-join-dialog.png)

## Finding open ends

Traces that end without touching a pad, a via or another trace show a **red ring** at the open endpoint — a constant-size marker that stays readable at any zoom. Contact clears the ring; belonging to a net alone does not. These rings are derived live from the committed geometry and never change what is saved.

<!-- TODO(capture): a half-routed trace with red open-end rings at both ends, near a pad it has not reached yet. -->

![Open trace ends marked with red rings](images/open-endpoint-rings.png)

## Selecting and editing copper

With the **Select** tool, click a trace, via, zone or component. Selection and display follow a strict layer hierarchy: **vias and traces** sit on top, followed by **components** (footprints and pads), with copper **zones** on the bottom. Clicking or hovering over a component placed inside a zone selects or highlights the component rather than the enclosing zone, while traces and vias routed across a component pad or zone take top priority.

Hovering highlights what is under the cursor: a trace, via or component pin is marked with a crisp white circle with a point in its center (zones wear a white outline and fill wash). If the hovered copper belongs to a net, the whole net glows as before. Hidden families never highlight.

When **multiple elements are selected** (for example, by marquee drag selection or by Shift-clicking several vias, traces, zones, and/or component pads), the right sidebar's **Selection details** panel automatically switches to a multi-selection inspector. It displays the total element count and a breakdown by type (vias, traces, zones, pads, components) along with a **Set net on all elements** selector. Selecting an existing net, creating a new net, or choosing *Unassigned* assigns that net to all selected elements in a single undoable step.

The inspector for a single selection shows, where applicable:

- **Dimensions in millimetres** — trace width, via diameter and drill, zone area.
- **Net** assignment (the filterable box described above).
- **Layer** membership for layer-bound elements.

Editing a trace's vertices reuses the same snap targets as drawing: endpoints of same-layer traces, pads and through-vias snap; hold **Shift** to place freely. A locked element ignores edits until unlocked.

Selected traces and polygon zones show contrasting square handles at every corner and trace endpoint. Drag a square to reshape the object; the other corners stay put. Round handles at segment midpoints let you drag out a new bend or polygon corner, including a zone's closing edge. Midpoints disappear when zoomed out too far to keep the controls distinct; zoom in to add a corner. Simply clicking a midpoint does not insert anything.

The handles follow your live preview. Release applies one undoable edit; **Escape**, pointer cancellation or lost capture discards the drag. Dragging the body away from its handles still moves the whole selection. Zone corners cannot create crossing edges. Shared trace joints move together while locked neighboring traces stay fixed; any new conflicting electrical connection still requires the normal net-join confirmation.

## Component placement and overlap warnings

Placed electrically live in the Visual Editor too — see [Components and KiCad libraries](components-and-libraries.md) for the full workflow. Placed components whose bodies overlap (or sit within 0.5 mm of each other) on the same copper layer are outlined with **dashed red rectangles** on the canvas, live during drags, and the component inspector lists the offending pairs. The warning never blocks anything — front and back components are allowed to stack without notification.

---

[← Previous: Photographs: measure, calibrate and align](photos-align-calibrate.md) · [User guide](README.md) · [Next: Components and KiCad libraries](components-and-libraries.md)
