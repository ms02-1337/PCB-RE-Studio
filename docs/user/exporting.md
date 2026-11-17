[← Previous: Checking your work](checking-your-work.md) · [User guide](README.md) · [Next: Keyboard shortcuts](keyboard-shortcuts.md)

# Exporting your work

Everything that leaves PCB RE Studio is written to files you choose. Exports never modify the project.

## The standalone HTML report

**Export HTML…** (Board Mapping header, or the File menu) writes a single self-contained `.html` file — a read-only, shareable snapshot of the Board Mapping documentation:

- One scene per mapping tab, with the positioned photographs (crop, rotation, mirror and scale applied) and the component markings drawn over them.
- Hover tooltips and a click-to-open **details drawer** with every component field — including any inlined component photos.
- Datasheet **names and URLs** are listed; attached PDF files are not inlined, only referenced by name.
- Zoom out / in / 100% controls with a percentage readout; a tab strip switches scenes.

The file needs no internet connection and no software beyond a browser, and it follows the reader's dark or light preference. A note on accessibility: the scene tabs in the report are mouse-only — a known limitation.

<!-- TODO(capture): the exported HTML report opened in a browser — header, one scene, details drawer open. -->

![The exported HTML report](images/html-report.png)

## The KiCad package

**Export KiCad…** (Schematic toolbar) writes a KiCad 9 schematic package — a ZIP containing the schematic with private symbol libraries generated for your components.

- Explicitly assigned nets are preserved: where wiring is unfinished, assigned nets are carried as net labels instead of drawn wires.
- Unsupported or ambiguous electrical data **blocks** the export with an explanation rather than producing a file with silently wrong connectivity.
- The package includes an **unfinished-work report**, listing the reverse engineering that remains.

## The BOM CSV

**Export CSV…** (BOM toolbar) writes the bill of materials grouped by part, with references in natural order and values written so spreadsheets do not misinterpret them (a leading `=` is not treated as a formula).

## Single assets

Individual stored images can be exported back out to a file you choose — for example to recover a photograph at full resolution.

## A word on unfinished work

Exports represent the project as it stands. Unfinished wiring becomes net labels, unidentified parts keep their placeholders, and the unfinished-work report tells the next person exactly what is left. Running through the [Issues browser](checking-your-work.md) first is the best way to export something complete.

---

[← Previous: Checking your work](checking-your-work.md) · [User guide](README.md) · [Next: Keyboard shortcuts](keyboard-shortcuts.md)
