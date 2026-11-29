[← Previous: Components and KiCad libraries](components-and-libraries.md) · [User guide](README.md) · [Next: The bill of materials](bom.md)

# Drawing a schematic

Moving, rotating or mirroring a symbol keeps its attached wiring connected. Pins attached to the middle of a wire receive visible branches when they move away. New pin-to-wire contacts participate in the net-conflict and NC confirmation flow. KiCad export preserves assigned nets on standalone wire groups even before a component is attached.

The **Schematic** tab gives each PCB one schematic sheet, where the components you placed in the Visual Editor appear as symbol units you can wire together. Wiring is optional but makes the reverse-engineered connectivity explicit — and unfinished wiring is reported honestly rather than silently guessed (see [Checking your work](checking-your-work.md)).

## The sheet

Pick the PCB at the left of the toolbar; each PCB has its own independent sheet. The canvas zooms with the wheel and pans by dragging with the right mouse button (right-drag never edits wires).

<!-- TODO(capture): a schematic sheet with a few symbol units, wires, a junction and a net label. -->

![A schematic sheet with symbols and wires](images/schematic-sheet.png)

## Tools

The toolbar offers **Select**, **Wire**, **Junction** and **Net label**, plus a **Net** dropdown (_Automatic_ or a specific net).

- **Wire** — click a pin to start, click waypoints; the wire routes orthogonally. **Enter** finishes on a pin; **Escape** cancels.
- **Junction** — click on a wire to split it into a connected T-junction.
- **Net label** — click anywhere to attach a label that names the net at that point; handy for power rails that are not fully routed.
- The **Net** dropdown assigns the next wire or label to a chosen net; _Automatic_ derives connectivity from the wiring itself.

Right of the tools: **Fit** frames the sheet; **Rotate** and **Mirror** act on the selection; **Delete wire** removes the selected wire; **Export KiCad…** writes the schematic package (see [Exporting your work](exporting.md)).

## Moving and rotating

With **Select**, click a symbol unit, label or wire segment to select it. **Arrow keys** (or dragging) move the selection, **R** rotates it, **Escape** cancels. Symbols stay connected: wires anchor to their pins and follow moves.

## Editing wires

Wires are orthogonal and stay orthogonal while reshaped:

- Every straight segment shows an **add-joint handle at its midpoint** — click it to bend the wire there.
- **Right-click a wire** and choose **Add joint** to bend it at the clicked point, or **Delete wire** to remove the whole wire.
- Remove a bend by double-clicking the joint, right-clicking it (**Delete joint**), or selecting it and pressing **Delete**.

<!-- TODO(capture): a selected wire showing the midpoint add-joint handle and its right-click menu open. -->

![Editing a wire's joints](images/schematic-wire-joints.png)

## Cross-navigation

Schematic units belong to the same logical components as the pads on the copper — nets, names and NC flags are shared. Selecting things on either side keeps the two views in step, and the **Nets** tab is reachable from the Visual Editor's nets browser as well.

---

[← Previous: Components and KiCad libraries](components-and-libraries.md) · [User guide](README.md) · [Next: The bill of materials](bom.md)
