[← Previous: Drawing a schematic](schematic.md) · [User guide](README.md) · [Next: Working with nets](nets.md)

# The bill of materials

The **BOM** tab groups the project's electrical components into part rows, so you can see at a glance what the board is made of and finish loose data.

<!-- TODO(capture): the BOM tab with several grouped rows and one row's inline editors visible. -->

![The BOM tab with grouped part rows](images/bom-table.png)

## Reading the table

One row per distinct part, with:

- **ID** and **Quantity** — how many components share this part.
- **Value**, **Part name**, **Footprint**, **Symbol** — the shared fields; Value and Part name are editable directly in the row (click a cell to edit).
- **References** — the list of component references in natural sort order (R1, R2, R10), with the count.

## Searching and scoping

- The **search box** filters rows as you type.
- The **scope selector** switches between the active PCB and all PCBs in the project.

## Replacing parts

The **References / replace** dialog on each row shows its member components and supports **subset replacement**: move references in or out to split a row — for example when two capacitors marked with the same value turn out to have different footprints. You can also navigate to any member component from here.

<!-- TODO(capture): the references/replace dialog open with a subset selected. -->

![Replacing a subset of a part row](images/bom-replace.png)

A second replace action — **Replace footprint / symbol… (N selected)** — swaps the footprint and/or symbol definitions for a selected subset of components, with the same replacement review used elsewhere.

## Exporting

**Export CSV…** writes the bill of materials as a CSV file. Values that could be misread by spreadsheets (leading `=` or `-`, for instance) are written safely. See [Exporting your work](exporting.md).

---

[← Previous: Drawing a schematic](schematic.md) · [User guide](README.md) · [Next: Working with nets](nets.md)
