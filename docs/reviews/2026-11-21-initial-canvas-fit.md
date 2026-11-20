# Initial canvas fit

## Plan

Fit Visual Editor photographs on the first usable layout of a PCB, including multi-photo and gigapixel projects, using stored geometry rather than waiting for decoding. Remove later decode-driven camera jumps. Keep manual pan/zoom, explicit navigation and the existing session-only per-PCB view memory. Board Mapping already fits scenes; prevent its view cache from recording an uninitialized view while hidden or waiting for layout.

Acceptance: opening either workspace frames content once; initially hidden/zero-size panels wait for layout; later image completion and ordinary resize do not overwrite the user's camera; returning to a visited PCB/tab restores its view; another project/session fits afresh. Existing in-progress per-PCB/tab camera-memory blocks are directly relevant and will be included in this change; all unrelated dirty edits remain separate. No project schema or native behavior changes.

Owned scope: focused VisualCanvas.tsx and CanvasStage.tsx changes, camera regression tests and necessary pointer-fixture updates, design guidance and this review. Review the diff, run required repository checks, validate the staged snapshot and create a local commit on the current branch.

## Implementation and review

Visual Editor previously fitted only single-image decode/preparation completions and otherwise reset to scale 1 / offset 30. It now fits the first usable active viewport from document geometry, including multiple photographs and visible copper, without waiting for image bytes. Empty/hidden canvases remain pending. Successful Fit, explicit navigation or camera interaction ends the initial-fit phase; image preparation never reframes the view afterwards. Fit refreshes the tool controller's view mapping as well as rendering.

The existing in-progress per-PCB camera memory is retained in scope, with uninitialized views excluded from the cache. Board Mapping's session/tab cache similarly records only initialized layouts, so hidden startup cannot save the default camera as an intentional view. Empty interactive mapping tabs retain their existing behavior. Views are session-only; reopening a project fits afresh. The deferred visual navigation callback now waits for layout before consuming its token, so element navigation wins over default Fit.

Self-review checked resize/activation ordering, first layout before/after metadata, cached returns, explicit navigation, late bitmap/tile completion and document immutability. Existing rotation/crop/alignment pointer fixtures now project their original world points through the initial fitted view; separate camera regressions assert numeric scale and centering independently of that fixture helper. Partial staging includes only camera-related existing memory blocks and the new fix, leaving unrelated edits intact.

## Validation

Passed: npm run check; npm run lint; npm run build; node scripts/check-agents.mjs; cargo fmt --manifest-path src-tauri/Cargo.toml --check; cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings; cargo test --manifest-path src-tauri/Cargo.toml (117 passed, one ignored child-process helper). A full frontend run exposed one remaining copper-drag fixture using the old camera; its world-space gesture is now projected through the fitted copper bounds, with floating-point-tolerant coordinate assertions.

The feature-only index was checked out separately: strict TypeScript and 47 tests across six camera/gesture suites passed. All ten staged files matched the isolated snapshot; the snapshot was removed afterwards to avoid duplicate test discovery. The final complete serial frontend rerun passed: node node_modules/vitest/vitest.mjs run --maxWorkers=1, 1004 tests in 70 files. Existing JSDOM canvas warnings remain nonfatal. Unrelated source, test and design changes remain unstaged. Tests use synthetic documents and mocked image resources; no private project was opened and no running app was changed. No manual desktop verification is claimed.
