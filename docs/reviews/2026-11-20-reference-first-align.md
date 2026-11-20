# Reference-first photograph alignment

## Plan

The requested contract is explicit: select the fixed reference photograph, place four ordered reference points, select a different photograph, then place its four matching points. Only the second photograph is transformed. The existing controller does the reverse and ignores subsequent selection.

Implement explicit reference/selection/moving phases in the pure controller and connect sidebar/canvas selection without consuming the selecting click as a marker. Preserve the existing affine composition, non-destructive transforms, one-edit undo, pan/zoom/view flips, Backspace and confirmed exit. Allow a locked reference, reject a locked or identical moving photograph, and reject stale poses/deleted participants. Update user/design/decision guidance.

Owned files: toolController.ts and its tests; focused changes to VisualCanvas.tsx and VisualPanel.tsx/panel tests; a dedicated alignment canvas regression suite; ADR 0008, design and photograph user guidance; this review. Preserve all unrelated working-tree edits with baseline copies and partial staging where necessary. No native/format changes.

Acceptance: reference remains byte-for-byte unchanged; the second image's clicked features land on the first image's features; selection alone and incomplete/cancelled procedures make no document edits; point order, image switching, degeneracy, locks, stale transforms, layer changes and undo are covered. Review the diff, run the repository-required checks and validate the staged feature separately before a local commit on the current branch.

## Implementation and review

Confirmed the original behavior was reversed: the first selected image was the moving target, and selection of another photograph was ignored. The controller now captures four fixed references, waits for explicit selection, and maps the second photograph's four points onto those references. Numbering/colors and target outlines follow these roles. Sidebar and canvas selection both work, including repeated selection after Backspace. Off-photo clicks are rejected. Locked references are accepted; identical or locked moving photographs are rejected. Retargeting clears only matching points.

The existing affine solve/composition remains unchanged in direction after feeding it moving-to-reference pairs. Both participant poses are checked against their captures while active and at commit; reference deletion, moving deletion/lock and geometry edits cancel safely. Live visibility/opacity is used for point containment. Selection and points do not modify the document; applying is one undo entry. No native commands, image bytes or schema changed.

Self-review checked render and inverse hit-coordinate paths under view mirroring, copper-layer switches, explicit selection without marker consumption, reselecting the same Images card, pose guards, existing warp/crop/scale/flip/perspective composition, degeneracy and preservation of unrelated working-tree edits. Two independent Crop/Delete commits landed during this work; partial staging was regenerated against the latest HEAD to preserve them without including their changes in this feature.

## Validation

Passed: npm run check; npm run lint; npm run build; node scripts/check-agents.mjs; the complete serial frontend suite (node node_modules/vitest/vitest.mjs run --maxWorkers=1: 996 tests, 69 files); cargo fmt --manifest-path src-tauri/Cargo.toml --check; cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings; cargo test --manifest-path src-tauri/Cargo.toml (117 passed, one ignored child-process helper). Existing JSDOM canvas warnings are nonfatal. An initial full run was interrupted after a temporary baseline test copy matched test discovery; the copy was renamed before the clean full rerun.

The exact feature-only index was checked out into a temporary snapshot: strict TypeScript and 100 tests across the controller, panel, canvas and new alignment suite passed. All eleven staged files matched that snapshot. Remaining unstaged Canvas tests contain only the pre-existing per-PCB camera-memory test, and the unstaged Canvas/design changes remain separate from this feature. The temporary snapshot is removed after verification. Automated tests use synthetic documents and mocked resources; no private project or running app was modified. No manual visual/desktop verification is claimed.
