[← Previous: The bill of materials](bom.md) · [User guide](README.md) · [Next: Checking your work](checking-your-work.md)

# Working with nets

Nets are the named electrical connections of a PCB — `GND`, `+3V3`, `SDA`. The **Nets** tab manages them for the active PCB: names, colors, membership, and merging.

Nets are created automatically when you assign one by name while drawing copper or assigning pads, so most of this chapter is about tidying up.

<!-- TODO(capture): the Nets tab with a handful of nets, distinct colors, and counts visible. -->

![The Nets workspace](images/nets-table.png)

## The table

Pick the PCB at the top, filter by name with the search box, and type a **New net name…** to create one. Each row shows:

- **Color** — click the swatch to change it; net colors are random on creation and persist in the project.
- **Name** — type in the row's name field to rename; a name that differs only in capitalization from another net is rejected.
- **Elements** — the connected member count (pads, vias, traces and zones), with the per-type breakdown on hover. Click the count to open the elements dialog.
- **Merge into** — pick a target net and click **Merge**; a confirmation spells out that all member assignments are combined (below).
- **Delete** — removes the net **and unassigns its members**, after confirmation; the copper itself is untouched.

## The elements dialog

Clicking a net's element count opens a dialog listing every member — which component pads, vias, traces and zones belong to it — with comments and a **go to** action that jumps to the element in the Visual Editor, switching to its layer and centering the view on it.

<!-- TODO(capture): the net elements modal for a populated net, showing pads, vias and traces. -->

![The net elements dialog](images/net-elements.png)

## Merging nets

Reverse engineering often produces several nets that turn out to be one — separate `GND1`, `GND2` segments discovered to be connected. **Merge into** folds the row's net into the target: every member is reassigned and the old name disappears. The same choice appears automatically when an edit physically joins two different nets (see [Joining nets](copper-and-nets-drawing.md#joining-nets)).

Disconnected copper always keeps its logical net — merging only happens explicitly or through a contact edit you confirmed.

## Nets in the Visual Editor

The Images sidebar hosts a read-only **nets browser** (the **Nets** button with the net count at its bottom). It offers the same name filter and a compact table of colors, names and connection counts, and clicking a row offers **Show in editor** — the same camera jump as the elements dialog. Editing stays here in the Nets tab.

---

[← Previous: The bill of materials](bom.md) · [User guide](README.md) · [Next: Checking your work](checking-your-work.md)
