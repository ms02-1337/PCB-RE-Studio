# Visual photograph visibility investigation

## Plan

Reproduce the user's four-photo example: two Front and two Back photographs have their eyes on; hiding the Front pair leaves the canvas empty until a Back eye is toggled. Inspect drawing-layer filtering, drag-generated card clicks and asynchronous loading before changing behavior. The user explicitly confirmed that photograph visibility should follow the eye and that the selected drawing layer should filter only copper/components.

Acceptance: photograph visibility and the eye controls agree under the chosen filter behavior; reordering does not silently switch the drawing layer; visible instances sharing a large asset are prepared even when an earlier instance is hidden; stale image-load completion cannot leave an eligible photo stuck until another visibility toggle. Add regression tests that fail before fixes, preserve copper/component layer filtering, and retain cache limits and source assets.

Owned scope: targeted VisualCanvas.tsx changes, VisualPanel.tsx reorder propagation, new visibility regression tests, ADR 0006/design/user photograph and copper guidance where behavior changes, and this record. VisualCanvas.tsx and design.md have preexisting unrelated edits; baseline copies in ignored .tmp-visibility-baseline support feature-only staging. No schema, native IPC or persistence changes are planned.

Run appropriate frontend and required native checks, review the feature-only diff, fix findings, preserve unrelated edits and commit locally on the current branch after validation.

## Findings and implementation

The regression reproduced the exact empty-canvas message while both Back eyes remained enabled. Drawing-layer filtering was excluding their images, not changing their saved visibility. Photographs now remain in the shared stack according to eye/opacity; electrical elements still use the drawing layer. Explicitly observing the drawing-layer signal preserves electrical repainting without invalidating photo resources. Opaque photographs can still cover lower ones, and zero opacity still makes a photograph transparent.

A generated reorder-grip click also bubbled to card selection and switched the drawing layer. The grip now stops click propagation; reorder/keyboard/undo semantics remain unchanged. Ordinary card selection still selects its assigned drawing layer.

Two related loading defects were also reproduced: large-image preparation chose the first same-hash instance even if hidden/transparent, and small-image completion could clear its pending state after the current PCB had already returned, leaving no reactive retry. The loader now chooses an eligible large-photo instance, rechecks pending completion through a dedicated completion signal, and scopes small-image successes/errors to a PCB/session visit generation. Removed photos cannot leave stale failures that poison later imports. Genuine current errors still require explicit Retry, preventing automatic failure loops. Stale/disposed resources are closed or skipped.

During regression checks, drawing-layer-independent photos exposed a latent tool activation dependency: a commit-and-exit tool could restart when its own document commit retriggered activation. Activation now observes the requested tool only through Solid's on() helper, so Align/Crop/Deskew completion cannot reactivate from their own edits. Existing Align exit/progress tests pass. No native cache bounds, transforms, assets or file format changed.

Initial regression run: six of seven cases failed before fixes (four-photo empty state, reorder-induced layer switch, hidden/transparent aliases, stale completion stall and stale failure). The existing genuine-failure Retry control passed. Further tests cover late failure after deletion/reimport and copper-layer repainting with photo-cache reuse.

## Validation

Passed: npm run check; npm run lint; npm run build; node scripts/check-agents.mjs; the complete serial frontend run (node node_modules/vitest/vitest.mjs run --maxWorkers=1: 972 tests, 68 files); cargo fmt --manifest-path src-tauri/Cargo.toml --check; cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings; cargo test --manifest-path src-tauri/Cargo.toml (117 passed, one ignored child-process helper). Existing JSDOM canvas warnings remain nonfatal.

The feature-only index was checked out into an isolated temporary snapshot: strict TypeScript and 51 tests across four visibility/canvas/panel/rotation suites passed without unrelated working-tree code. The remaining unstaged Canvas and design diffs retain the baseline change counts (168/4 and 4/4 respectively). Temporary snapshot files are removed after verification. Validation uses synthetic in-memory documents and mocked image resources; no private project was opened or manipulated.
