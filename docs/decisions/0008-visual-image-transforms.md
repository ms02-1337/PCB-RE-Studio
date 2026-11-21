# Decision 0008: Visual editor image transforms

Date: 2026-11-16
Status: Accepted
Extends: 0006 (visual editor images), 0003 (v1 additive board transforms)

## Context

The Visual editor needs Measure, Calibrate, Rotate, Align (4-point), Crop,
Resize and Deskew tools over its photographs. Photos must be
comparable across sources: mirrored back-side shots, different resolutions,
unknown scale. The reference workflow (PCB-RevEng) bakes pixels into new
bitmaps for crop/deskew and stores a free `warp` matrix per layer; this repo
already has a non-destructive, render-time transform pipeline for Board
mapping (0003) and a strict asset boundary where image bytes never cross JS.

## Decision

- `VisualImage` gains additive optional fields, all `skip_serializing_if`
  absent so legacy files stay byte-identical on reload+save:
  `crop` (source-image px rect, u32 semantics, non-destructive — cropped-away
  pixels stay in the file and are recoverable by re-cropping wider),
  `rotation` (degrees CW, finite `[0, 360)`), `scaleX`/`scaleY` (per-axis,
  `(0, 100]`), `warp` (2×2 linear `{a,b,c,d}` in canvas transform order,
  `|det| > 1e-9`, negative determinants allowed for mirrored mappings), and
  `perspective` (3×3 homography `{a..h}` with h33 = 1 implicit, mapping
  source px → straightened source px; Rust requires all coefficients finite,
  `|det| > 1e-9`, an invertible linear part `|a·e − b·d| > 1e-9` — the JS
  inverse divides by it — and a pole-free denominator `1 + g·x + h·y > 1e-9`
  at the image corners).
  `VisualPcb` gains `pxPerMm` (world px per real mm, finite > 0). Rust
  validates every present value; `schemaVersion` stays 1.
- Fixed render-time pipeline, all about the crop-rect center:
  `perspective` (when present) applies INNERMOST: `p' = P(p)`;
  `local = p' − cropCenter`; `L = warp · F(flipH,flipV) · R(rotation) ·
  S(scaleX,scaleY)`; `world = L · local + anchor` with
  `anchor = (x + cropCenter.x, y + cropCenter.y)`. Flips apply in displayed
  (post-rotation) axes exactly like Board mapping, so pictures flip the same
  way in both tabs; per-axis scale applies in source axes, while resize's
  world-axis scaling folds into `warp` (outermost). At identity (all fields
  absent) this reproduces the legacy top-left placement exactly, so no
  migration is needed. World-space rotate deltas commit into `warp` when a
  warp exists or a single-axis flip blocks folding, else into `rotation`.
  With `perspective` absent every function is bit-identical to the legacy
  math; all other tools rewrite only `L` and the anchor, never `P`.
- Deskew is a quad procedure modeled on the reference app: four draggable
  corner handles (14 screen-px grab radius) over the selected photo, drag
  inside to translate all four, ENTER applies, ESC cancels, and applying
  without movement is a no-op. On apply the world corners are inverted to
  ORIGINAL source px, sorted TL,TR,BR,BL, validated inside the photo
  (±1 px) and convex; the 8×8 projective system (h33 = 1, Gaussian
  elimination with partial pivoting) maps them onto an axis-aligned rect
  sized from averaged opposite edges about the quad centroid; the raw H is
  then fit into the photo bounds (scale = min fit × 0.98, centered) and
  stored as the image's `perspective`. Unlike the reference, nothing is
  baked: the straightened photo renders live as a 12×12 subdivided mesh
  (exact per-triangle affines, clipped in world space before the transform
  with a slight radial overdraw to hide seams), hit testing inverts through
  P⁻¹, and re-deskewing replaces the previous perspective. The frozen
  `VisualToolController` contract gains one additive method, `key(key)`,
  for the ENTER path.
- Align starts with the selected fixed reference photograph and four ordered
  features. The user then explicitly selects a different, unlocked photograph
  (Images card or a separate canvas click) and places four matching features
  on that photograph in the same order. A locked reference is allowed. Only
  the second photograph moves. Align solves a least-squares affine T from
  those second-photo features to the first-photo references (normal equations;
  collinear input aborts) and
  composes left: `warp' = A · (warp ?? I)`, `anchor' = A · anchor + (e,f)`,
  which moves only `x`/`y` and `warp`. Rotation, flips and scales are never
  rewritten, so align is incremental and reversible; mirroring falls out of
  the solve naturally.
- Align guidance (procedure clarity + work protection): the canvas outlines
  the reference during its phase and the moving photograph after selection.
  Banners name each photograph and explicitly request the second selection;
  selecting it never consumes a feature point. Changing the moving photograph
  keeps the four references and clears its matching points. Backspace removes the
  last placed marker with toast feedback, so one stray click never forces a
  full restart; crossing back into the reference phase requires choosing the
  moving photograph again. Both captured poses and the moving photograph's
  lock are checked during the procedure and before commit; pose changes or
  deletion cancel without applying a stale transform. The controller exposes
  additive `selectAlignImage()` and `alignment()` methods. The contract also has
  a `progress()` method reporting the align point count; the panel confirms
  before any action that would discard ≥ 1 placed point (copper tool
  buttons, the tool's own toolbar toggle-off, switching tools). The canvas
  "target disappeared" guard checks every image of the active PCB —
  switching the shown copper layer no longer cancels a live tool, while
  deletion/undo still does — and the Delete multi-delete is inert while a
  tool is active.
- Rotate applies world-space deltas about the anchor: into `warp` when one is
  present, else into `rotation` (so quarter-turn-ish files keep small field
  sets). Resize (two known-dimension reference lines, one per axis) folds
  `diag(fx,fy)` into `warp` the same way; when the PCB is uncalibrated the
  first entered axis sets `pxPerMm` instead of scaling (auto-calibration).
- Calibrate is a PCB-level scale (not a per-image rescale): measuring a known
  span and entering its real length sets `pxPerMm = span / mm`. Measure
  displays px always and mm only when calibrated.
- View flips (toolbar buttons) mirror the whole canvas about its center for
  rendering and pointer mapping only; they are component-local UI state,
  never persisted, never marked dirty, and flip future canvas content
  (e.g., components) with the photos.
- Transform tools are pure modules: `transform.ts` (math only) and
  `toolController.ts` (DOM-free state machine emitting commit intents and
  overlay descriptors), mirroring the placement pointer-controller/transform
  split. Every user gesture commits at most one document mutation, so undo
  history stays 1:1 with gestures.

## Consequences

- Crop offers Image axes (the original source rectangle) and Editor axes
  (a horizontal/vertical world rectangle). Editor axes inscribes its initial
  frame in the current footprint and constrains adjustments to full source
  coverage. The inverse-mapped four corners persist in optional `cropQuad`
  (original source pixels, either winding, strictly convex, finite, inside
  the source crop). Its outward-rounded `crop` bounds drive the existing
  anchor compensation, mesh and tile planning. One world-space clip before
  bitmap/mesh/tile drawing retains the exact boundary without resampling.
  Footprints and hit tests use the quad. Image axes clears it on Apply.
  Original assets remain recoverable; legacy records omit the field and
  schemaVersion stays 1. Both previews and commits require the complete
  captured image pose to match, including cropQuad, and an unlocked target.
  Changing axes resets only the draft. Reopening a level quad and applying
  it unchanged produces no history entry.

- Rotate now exposes a controller-owned `previewRotation()` draft. Rendering,
  footprints and tile selection consume the preview; pointer movements never
  mutate document/history. Release commits one edit using the final pointer
  position. Escape, pointer cancellation and lost capture discard it. Shift
  snaps the displayed image axis, accounting for the knob grab offset.
- Rotate's level line uses click-click rather than drag-release: the first
  world-space point survives pan/zoom/view flips, the second opens a themed
  Horizontal/Vertical choice modal. The smallest undirected correction about
  the crop-center anchor left-composes into the existing transform. Modal
  replies accept an axis in addition to existing numeric values; cancel is
  inert. Backspace resets the first point, and progress reports 1/2 or 2/2.
  The controller advances its captured pose after each commit for repeated
  adjustments. Pose/session guards reject stale confirmations and changed or
  locked targets. No schema, asset or IPC changes are required.

- Crop is non-destructive and cheap to undo (one geometry edit per gesture); it
  deviates from the reference app's pixel baking by design — pixels never
  cross IPC, no new assets are created, and crop never invalidates other
  images' alignments. A crop commit also compensates x/y for the moved crop
  center, so every KEPT source pixel stays at its current world position
  (identity-transform photos keep their exact x/y).
- Transforming an image that participates in an alignment can visually break
  that alignment; the UI warns before Rotate/Align/Crop/Resize/Deskew when
  the target or any sibling image carries a `warp` or a `perspective` (the
  future component-placement warning generalizes this).
- A stored `perspective` leaves `worldToSource` returning ORIGINAL source px
  (the affine inverse unwinds first, then P⁻¹), so crop rects and hit
  testing keep their documented meaning and the deskew solve sees photo
  pixels. Rendering a deskewed photo costs one clipped affine draw per mesh
  triangle instead of one `drawImage`; the mesh path is taken only when the
  field is present, so legacy rendering is untouched.
- A skewed `warp` makes `rotation`/`scale` fields insufficient to describe
  the image, which is why `warp` composes outside them; the inspector shows
  derived values from the composed matrix, not the raw fields.
- `hitVisualImage` gained an optional world→source mapper so hit testing is
  crop- and transform-aware; the default keeps the legacy behavior for
  callers without transforms.
