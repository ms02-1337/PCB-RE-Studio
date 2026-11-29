[← Previous: Marking components](board-mapping.md) · [User guide](README.md) · [Next: Drawing copper and assigning nets](copper-and-nets-drawing.md)

# Photographs: measure, calibrate and align

The **Visual Editor** is where the board's photographs live. You stack the front, back and inner-layer photos, set the real scale in millimetres, and line them up so the same pad sits in the same place in every photo. Every transform here is non-destructive — the original pixels are never changed, and crops can be undone by re-cropping wider.

All of these tools work on the photographs of the PCB selected at the bottom of the tab.

## The Images sidebar

Photographs are listed as cards in the sidebar on the left, topmost image first. The card at the top of the list is the one drawn on top of the others.

<!-- TODO(capture): Visual Editor with two photos on canvas and the Images sidebar visible — cards with eye, lock, flips, layer and opacity controls. -->

![The Images sidebar with two photograph cards](images/visual-image-cards.png)

Each card offers:

- **Visibility** (eye) — show or hide the photo without deleting it.
- **Name** — double-click (or press **F2**) to rename.
- **Alignment lock** — a locked photo cannot be moved or transformed; comparisons like opacity and flips stay editable. Locked cards show a persistent gold highlight.
- **Delete** — with confirmation.
- **Flip horizontal / vertical** — per-photo mirroring.
- **Layer** — which physical copper layer this photo belongs to (see below).
- **Opacity** — blend the photo over the ones below it, essential while aligning.

Drag a card's grip (or select it and use the arrow keys) to change stacking order; the change commits when you release.

**Add image** (in the sidebar heading) imports a photograph from a file.

### Copper layers and photographs

Each PCB starts with two copper layers (front and back); the layer count can be changed in [Visual editor settings](#visual-editor-settings). Assigning a photo to a layer is a label — it tells you which side the photo shows, and it is used when you select where to draw copper. Several photos may share one layer, and photos left **Unassigned** act as pure reference backgrounds.

The layer selector in the toolbar filters copper and components for drawing. Photograph visibility follows each card's eye and opacity, regardless of its layer assignment. For example, hiding two Front photos reveals the enabled Back photos underneath without switching the drawing layer. Reordering changes the photograph stack without selecting another drawing layer.

## The photograph tools

The toolbar row: **Measure, Calibrate, Rotate, Align, Crop, Resize, Deskew**.

- **Measure** is always available.
- The others need a **selected, unlocked photograph**: click a card first. If a copper element or component holds the canvas selection, the tools disable — deselect or select the photo instead.

## Measuring distances

1. Click **Measure**. The cursor becomes a crosshair.
2. Either press, drag and release, **or** click once, let the line follow the cursor, and click a second time to fix it.
3. The length reads out at the line.

The readout shows **px** until the PCB is calibrated, and **mm** afterwards. Without calibration, the readout invites you to calibrate.

<!-- TODO(capture): a measured line across a component body with its px readout visible. -->

![Measuring a component with the Measure tool](images/measure-line.png)

## Setting the real scale (Calibrate)

Calibration tells the PCB how many pixels equal one millimetre. It is stored per PCB and shared by every photo — the photos themselves are never rescaled.

1. Click **Calibrate**, then measure across a feature whose real length you know: a component body with a standard package, a connector, the board edge.
2. A dialog asks for the **real length in millimetres**. Type it and confirm.

From then on: measurements read in mm, copper dimensions are in mm, and component footprints place at true size.

<!-- TODO(capture): the calibration value dialog open with a measured span under it. -->

![Entering the real length during calibration](images/calibrate-dialog.png)

To recalibrate, run Calibrate again with a new span — the new scale replaces the old. Existing footprints keep their size and position on the photographs, including their pad contacts and attached traces; their instance scale is adjusted to compensate. Newly placed footprints use the new calibration.

## Straightening a photo (Rotate)

For a photo that is only slightly rotated:

1. Select the photo and click **Rotate**. A circular gizmo appears at the photograph's centre.
2. Drag the knob to rotate freely: the photograph turns live as you move. Hold **Shift** to snap its displayed axis to 15° steps. Release to commit one undoable edit; **Escape** cancels the preview.
3. To align a feature precisely, click its first point on the photograph, release the mouse, move to its second point and click again. You can pan or zoom between clicks. **Backspace** removes the first point.
4. In **Straighten photograph**, choose **Horizontal** or **Vertical**, then **Apply rotation**. The nearest choice is selected initially, and the correction angle is shown. **Cancel**, **Escape** or clicking outside the dialog leaves the photograph unchanged.

Both methods work after inserting or cropping a photo. Rotation uses the cropped image's centre, keeps the original pixels, crop and scale, and supports **Undo/Redo**. Rotate remains active for another adjustment. Existing alignment warnings and photograph locks still apply.

## Aligning photos to each other (Align)

Use **Align** to make a second photo sit exactly over the base photo. One four-point pass corrects position, rotation, scale and skew in a single step.

1. Select the **base photo that must stay fixed** and click **Align**. The base photo may be locked.
2. Click **four features on this reference photo** — numbered markers 1–4 are placed as you click. Good choices are corner pads or mounting holes; spread the points toward the corners for the best fit.
3. Select a **different, unlocked photo to move**, using its Images card or a separate click on the canvas. This selection click does not place a point. Hide overlapping photographs or adjust their opacity as needed to see the features.
4. Click the **same four features on the second photo, in the same order**. A magnifier loupe (~4×) follows the cursor for precision. After its fourth point, only this second photo moves into alignment with the fixed reference; a message reports the maximum residual. **Undo** restores its previous transform in one step.

Backspace removes the last point. If you go back into the reference points, select the moving photo again after completing them. Selecting a different moving photo keeps the references and clears the previous moving points. Escape cancels; changing either photo's geometry during alignment cancels the procedure so stale points cannot move it incorrectly.

<!-- TODO(capture): mid-align — numbered markers 1 and 2 placed on the moving photo, the loupe visible near the cursor. -->

![Placing alignment markers with the loupe](images/align-loupe.png)

Things to know:

- If your four points are collinear (all on one line), the fit is impossible; the operation aborts with a message instead of guessing. Pick points that span the area.
- Align composes a warp into the photo's transform. Transforming an aligned photo later warns you first, because moving it independently breaks the registration with the others.
- The whole photo stack can be mirrored in one go — see [Mirroring everything](#mirroring-everything) below.

## Cropping a photo

1. Select the photo and click **Crop**.
2. Choose **Crop alignment** in the toolbar: **Image axes** follows the photograph's rotation; **Editor axes** keeps the cut horizontal and vertical in the editor, including after Rotate's two-point straightening. Changing axes resets the draft frame without changing the photograph.
3. Drag the corner/edge handles to resize, drag inside to move the frame, or drag outside to replace it. The kept region is previewed and the outside dims. Editor axes starts with a rectangle fitted inside the current boundary and limits adjustments to original pixels, so its corners stay filled. To draw a new editor-axis rectangle, start inside the original photograph.
4. Focus the canvas and press **Enter** to apply one undoable crop. **Escape** cancels.

Cropping is non-destructive: the discarded pixels are remembered, and you can re-crop a wider region later to bring features back. Component markings that fall inside the kept area keep their positions exactly.

An editor-axis crop reopens in Editor axes. Select Image axes to return to an image-aligned rectangular boundary. Both choices preserve the photograph's position, alignment, scale and original image data; widening the frame can recover pixels outside the previous crop.

<!-- TODO(capture): the crop rectangle being dragged in the photo's rotated axes — outside dimmed, kept region glued. -->

![Cropping a photograph non-destructively](images/crop-preview.png)

## Resizing a photo to real dimensions (Resize)

When a photo needs to be stretched so known features have their true size:

1. Select the photo and click **Resize**.
2. Drag a **horizontal** reference line across a feature of known width, then enter that width in millimetres (or skip this axis).
3. Drag a **vertical** reference line across a feature of known height, then enter its height (or skip).

If the PCB is not calibrated yet, the first dimension you enter **defines the scale** instead of stretching the photo.

<!-- TODO(capture): a horizontal resize reference line across a known feature, with the mm value prompt open. -->

![Resizing a photograph with a reference line](images/resize-lines.png)

## Deskewing a photo

For a photo taken at a noticeable angle, **Deskew** straightens it by mapping four corner handles you position onto a true rectangle: select the photo, click **Deskew**, drag the four handles onto the corners of something that is really rectangular (a chip, or the whole board), and confirm. Perspective and rotation are removed together.

<!-- TODO(capture): the deskew quad handles dragged onto the corners of the board, before confirming. -->

![Deskewing a photograph with four corner handles](images/deskew-handles.png)

## Mirroring everything

Two different flips exist, and it helps to keep them apart:

- **Flip view** buttons (in the toolbar, right of the photograph tools) mirror the whole canvas for viewing only — like holding the board up to the light. Nothing in the document changes, and they never fix a photo that is genuinely mirrored the wrong way.
- **Mirror all photographs horizontally / vertically** (in the Images sidebar) rewrites every photo's transform in one document step: a shared world reflection about the middle of the photo stack. Every photo participates, including hidden ones, and registration is preserved — this is the right move when you discover the whole set of photos is mirrored relative to your components. It requires **every photo to be unlocked**, and warns before proceeding when components or copper would stay stationary while the photos flip (they may need repositioning afterwards). Individual photo flips warn when alignment warps exist, for the same reason.

<!-- TODO(capture): the mirror-all confirmation dialog open over a multi-photo scene. -->

![Mirroring the whole photo stack](images/mirror-all.png)

## Visual editor settings

The gear button at the right end of the toolbar opens the settings for the active PCB:

- **Copper layer count** — changing it preserves the outer layers' assignments; removing inner layers that hold photos or copper asks for confirmation first.
- **Copper placement defaults** — the starting trace width, via diameter and drill. Traces can be drawn at any angle. See [Drawing copper and assigning nets](copper-and-nets-drawing.md).

---

[← Previous: Marking components](board-mapping.md) · [User guide](README.md) · [Next: Drawing copper and assigning nets](copper-and-nets-drawing.md)
