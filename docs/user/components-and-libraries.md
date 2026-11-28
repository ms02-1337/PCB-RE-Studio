[← Previous: Drawing copper and assigning nets](copper-and-nets-drawing.md) · [User guide](README.md) · [Next: Drawing a schematic](schematic.md)

# Components and KiCad libraries

The **Visual Editor** can host electrical components — real footprints with numbered pads, nets and NC flags — placed on top of the photographs. Components come from your local **KiCad libraries**: the app indexes your installed KiCad footprints and symbols and lets you search, preview and place them.

## Setting up library sources

Open **Edit → Configuration** and go to the **Libraries** tab:

1. Register a source by typing, pasting or browsing a directory path — an entire KiCad installation, a single library directory, a `.pretty` footprint folder, or individual `.kicad_mod` / `.kicad_sym` / library-table files.
2. Each source can be **rescanned** independently; indexing is cancellable and shows progress.
3. Sources can be removed from the list. Source paths are machine-local — they are not part of the project file.

<!-- TODO(capture): the Configuration dialog on the Libraries tab with one or two registered sources and a rescan in progress. -->

![Registering KiCad library sources](images/library-settings.png)

### Importing downloaded library files

Downloaded `.kicad_mod` footprint and `.kicad_sym` symbol files can be imported from the footprint and symbol browsers via **Import**. They are copied into an app-managed **Imported** library:

- Each file is fully parsed before it is copied; files that fail report errors per file, inline beside the search field.
- Identical content is stored once; same-named files with different content coexist under a content-hash suffix.
- The Imported source is protected: it cannot be redirected or removed.

Placed components snapshot their definition into the project, so the project stays stable even if your local libraries change afterwards.

## Creating a component

Click **Place component** in the Visual Editor toolbar to open the component manager — a large dialog combining search, previews and pin assignments.

<!-- TODO(capture): the component manager start step — saved components / new component choice. -->

![The component manager start step](images/component-manager-start.png)

1. **Choose**: start a _new_ component or reuse a _saved_ one from earlier sessions.
2. **Footprint** — search the indexed libraries (paged, with a _Pins_ column counting distinct numbered electrical terminals), click a result and study its preview (wheel zoom, middle-button pan, Fit). This step is required.
3. **Symbol** — optionally pick a schematic symbol, or click **Use generic symbol** to continue without one until the part is identified.
4. **Information and pin assignments** — review the combined preview and map every terminal: assign each pad's net (or mark it **NC**). Imported power pins wait for you to assign a net; nothing is inferred from names.

Navigate with **Back**, **Main screen** and **Next** at the top right; the draft is kept while you move around, and the footer's **Configuration** opens the library sources without discarding it.

Finish with **Save** to store the component as a saved local definition, or **Place** to put it on the board (saving first).

<!-- TODO(capture): the wizard's review step — side-by-side footprint and symbol previews with the pin assignment table. -->

![Reviewing a component before placing](images/component-review.png)

## Placing a component

Placing requires the PCB to be **calibrated**, so the footprint lands at true size. After clicking **Place**:

1. The dialog closes and the canvas gets focus; a translucent footprint ghost follows the cursor.
2. Press **R** to rotate it, **F** to mirror it (for a part seen from the back side).
3. Click to drop it, or press **Escape** to cancel.

<!-- TODO(capture): the placement ghost following the cursor over a photograph, mid-placement. -->

![Placing a footprint on the photograph](images/placement-ghost.png)

The placed component appears with its **reference drawn above the footprint**, rotating and scaling with the part.

## The component inspector

Select a placed component to edit it in the Selection details panel:

- **Reference**, **Value** and **Part name**.
- **Footprint** and **Symbol** — with a **Change footprint / symbol** action that opens a replacement review (below).
- **Layer** — front or back copper. Switching sides mirrors the footprint automatically (a back-side part is seen through the board); the **Mirror** toggle flips it manually. Either change re-pins any trace endpoints anchored to the part's pads.
- **Rotation**, **uniform scale** and **Mirror**.
- **Terminals** — the pad table assigns each numbered terminal a **Net** or **NC**. Pad nets use the same filterable combobox as vias: typing filters the matching nets and **Enter** or **+** creates a new net with an unknown name. Confirming an assignment on an NC pin asks to clear the NC flag; marking a connected pin NC asks to detach the net.
- **Board Mapping link** — optionally link the component to its marking in the Board Mapping tab.

### Copying and pasting a placed component

With the canvas focused and the Select tool active, **Ctrl/Cmd+C** copies the selected component and **Ctrl/Cmd+V** pastes a duplicate one undo step away:

- The copy gets the next free reference (`U1` → `U2`) and sits offset by 12 px down-right; rotation, scale, mirroring, layer, value and part name carry over.
- It is never locked, loses the Board Mapping link (one marking links one component), and its terminals start fresh — same pin numbers and NC pins as the definition, but **no nets**: a pasted part does not silently join the original's nets.

<!-- TODO(capture): the component inspector with the terminal/pin table showing nets and NC checkboxes. -->

![The component inspector with pin assignments](images/component-inspector-visual.png)

Components whose footprint extents overlap — or come within 0.5 mm — on the same copper layer are outlined with dashed red rectangles and listed in the inspector. The warning is informational; see [Drawing copper and assigning nets](copper-and-nets-drawing.md#component-placement-and-overlap-warnings).

## Replacing a footprint or symbol

**Change footprint / symbol** opens a dedicated review instead of applying blindly: independent searches for footprint and symbol at the top, paired previews, and information fields plus pin assignments at the bottom. Replacing one definition keeps the other, valid pin mappings are preserved, and conflicting assignments are surfaced for resolution before **Apply replacement** commits. **Close** discards.

---

[← Previous: Drawing copper and assigning nets](copper-and-nets-drawing.md) · [User guide](README.md) · [Next: Drawing a schematic](schematic.md)
