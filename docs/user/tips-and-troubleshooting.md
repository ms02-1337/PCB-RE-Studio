[← Previous: Keyboard shortcuts](keyboard-shortcuts.md) · [User guide](README.md) · [Next: Home](README.md)

# Tips and troubleshooting

## A tool is disabled

The application disables tools honestly instead of failing later. The common reasons:

| Symptom                                                 | Why                                                           | Fix                                                                                                                   |
| ------------------------------------------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Trace / zone / via tools disabled                       | The PCB is not calibrated                                     | Run **Calibrate** with a known length (see [Photographs](photos-align-calibrate.md#setting-the-real-scale-calibrate)) |
| Rotate / Align / Crop / Resize / Deskew disabled        | No photograph selected, or the selected photo is locked       | Click an unlocked photo card in the Images sidebar                                                                    |
| Photograph tools disabled while a component is selected | A copper element or component holds the canvas selection      | Switch the selection to the photograph                                                                                |
| Picture transform buttons disabled in Board Mapping     | The selected picture is locked, or nothing is selected        | Unlock the picture in its inspector footer, or select it                                                              |
| **Reset view orientation** greyed out in Board Mapping  | The view is already upright                                   | Nothing to restore; use a turn or flip command first                                                                  |
| Save blocked                                            | A validation problem (usually duplicate component references) | Open the [Issues browser](checking-your-work.md#diagnostics-vs-real-errors) and fix the reported items                |

## Save failed

The badge shows **Save failed** when writing did not complete — typically a full disk, a moved or renamed file, or lost access to the location. Fix the underlying problem and press **Ctrl/Cmd+S**; nothing was written halfway, the previous good file remains intact.

## Align results

- **The operation aborted with a message about collinear points.** Your four points lie on one line, so no unique fit exists. Spread the markers toward the corners of the feature area.
- **The photo is in place but slightly off.** Re-run Align with better-chosen points (pad corners and mounting holes beat large flat areas), or finish with small **Rotate** adjustments.
- **I moved a photo after aligning and the others no longer line up.** Aligned photos are a set — transform them together with **Mirror all photographs**, or re-align the moved one.

## Mirror and flip confusion

- **Flip view** is temporary and visual only — a flipped view never fixes data.
- **Mirror all photographs** is the real operation when the entire photo set is mirrored relative to reality. It needs every photo unlocked, and it keeps photos registered with each other.
- Back photos usually need a mirror to line up with the front; flip the individual photo with its card's **Flip horizontal** checkbox.
- In **Board Mapping**, **Rotate view …** and **Flip view …** (the **View** menu in the header row, or right-click → **View orientation**) only turn or flip how you look at the tab; they are never saved. **Mirror horizontal/vertical** change the selected picture in the project. See [Viewing the board from another side](board-mapping.md#viewing-the-board-from-another-side).

## Photographs

- **A cropped-away component "disappeared".** It is not deleted — marks outside the crop are not rendered. Re-crop the picture wider (crop is reversible; nothing is resampled).
- **Measure reads px but I want mm.** Calibrate the PCB; see [Setting the real scale](photos-align-calibrate.md#setting-the-real-scale-calibrate).
- **Very large photos are slow elsewhere but fine here.** Nothing to configure — decoded images are kept only for the photos you are actually looking at.

## Browser preview vs. desktop

Running in a plain browser (`npm run dev`) disables everything that touches files — project actions, image imports, exports — with a visible note instead of a silent failure. Use the desktop app for real work.

## Features not available yet

Stated plainly, so you do not search for them:

- No installer or packaged release yet — run from source.
- No importing of existing board designs (KiCad layouts, Gerbers, netlists) — the workflow starts from photographs.
- The exported HTML report's scene tabs are mouse-only (keyboard support there is a known limitation).

---

[← Previous: Keyboard shortcuts](keyboard-shortcuts.md) · [User guide](README.md)
