# Photograph crop alignment

## Plan

Add an explicit Image axes / Editor axes crop selector while retaining the existing source-axis crop workflow. Editor axes creates a horizontal/vertical rectangle after rotation, alignment, flips or deskew. Keep every retained pixel stationary, original assets recoverable, live previews outside document state, and one undo entry on Apply. Fit the frame within source coverage so the new rectangle has no empty corners. Reopening and widening crops must recover original pixels.

Represent the editor-axis boundary as an optional four-point source-space cropQuad, with additive schema-v1 persistence and frontend/native validation. Render the exact boundary for bitmap and tiled/perspective paths; use it for selection, bounds and hit testing. Guard crop previews and commits against any changed image pose, lock or project session.

Owned files: visual crop math/controller/model/actions, rotation pose identity, VisualCanvas and VisualPanel, focused crop tests, native schema/tests, transform ADR, user guidance, architecture/design and this review. VisualCanvas, transform, schema and architecture/design already contain unrelated changes: preserve their baseline bytes and stage only this feature's hunks. No asset baking, new IPC, dependencies or capability changes.

Acceptance: both modes are selectable by keyboard; editor-axis frame/grid/committed footprint remain horizontal/vertical after non-quarter rotation and flipped/skewed/perspective transforms; preview equals applied geometry; no document writes until Apply; cancel, undo, redo, widening and save/reload work; cropped-away pixels are not hit targets; old files omit the new field. Validate focused tests, full frontend/type/lint/build/check-agents, native fmt/clippy/tests, then review isolated staged content and create a local commit on the current branch.

## Implementation and review

Added a scoped Crop alignment select using existing toolbar styles/focus and horizontal overflow. Image axes retains the original workflow; Editor axes starts an inscribed world rectangle, supports handle/inside/new-frame drags and constrains the result to full source coverage. Changing axes resets the draft, existing quads reopen in Editor axes, and an unchanged reapply creates no undo entry.

The cropQuad stores four precise original-source coordinates with an enclosing integer crop and compensated position. One world-space clip precedes either bitmap or perspective/tile rendering. Footprints, hit tests and existing tile planning use that boundary. Both native and frontend validation reject nonfinite, out-of-bounds, nonconvex and degenerate boundaries; invalid boundary/position transactions are rejected together. Full pose checks now protect crop previews and commits against translation, rotation, boundary edits and locks, alongside existing project/PCB session cancellation.

Self-review checked transform order, perspective inversion, mirrored winding, source recovery, outward rounding, exact preview/apply geometry, no-op detection, source-axis compatibility and crop-center compensation. Fixed the old rect-only stale check, preserved pointer-up as the final crop position, and added feedback when a replacement editor rectangle starts outside the photograph. No source bytes, native commands, capabilities or dependencies changed. Partial staging excludes pre-existing direct-resize, issues, save/export and unrelated documentation changes. The isolated VisualCanvas merge required manually dropping two unrelated resize context blocks while retaining the new crop guard.

## Validation

Full frontend run: 1,039 tests passed in 74 files. Focused tests exercise all four transform combinations, replacement/move/cancel/widen, stale position/rotation/boundary/lock, keyboard-accessible selection, one-edit undo/redo, saved-document reopening, bitmap/mesh clips and bounded gigapixel tiles with no original read. Native fmt, clippy with warnings denied and all 118 active tests passed (one child-process audit helper intentionally ignored). TypeScript, lint, production build, check-agents and staged whitespace checks passed. The production build reports its 500 kB chunk advisory; no build errors.

An isolated staged-index checkout passed strict TypeScript, lint on every affected frontend file, 176 focused tests across 10 suites, native formatting and the new native crop round-trip/validation test. All 19 staged files matched the checkout before this final documentation update. A separate diff comparison confirmed that all five shared files retain exactly their pre-existing unstaged edits. No unresolved review findings. Canvas tests record drawing operations rather than browser raster output; no private project or live application was modified.
