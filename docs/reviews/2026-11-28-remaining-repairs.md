# Remaining logic review repairs

Plan: repair findings 2–10 and the maximum autosave wait from the logic review. Work sequentially through implementation, self-review, focused regressions, full validation, documentation, and local commit. Preserve photograph placement during recalibration by compensating instance scale, as selected by the user. Do not add a PCB export format.

Owned scope: electrical replacement/worker transactions, schematic anchor reconciliation, layer planner/settings, calibration actions, schematic export, footprint geometry, portable archive validation, autosave scheduling, document cloning/history and save serialization. Acceptance: every reproduced defect has a desired-behavior regression; cancellation is atomic; independent circuits stay independent; images and immutable definitions remain bounded/shared; save failures preserve the destination. Run frontend checks/tests/build and native fmt/clippy/tests. Record measurements and remaining limits without claiming perfect correctness.

## Implemented behavior

- Component-manager replacement uses validated worker batch transactions. Batch entries for one PCB compose rather than overwriting prior entries. The synchronous harness uses the same replacement planner, including attachments, NC contacts and locked components.
- Schematic moves, rotations and mirrors preserve mid-wire contacts with visible branches. New geometric pin contacts are persisted using a wire spatial index and checked for net/NC conflicts before production commits. Later net edits follow these anchors without scanning unrelated wire geometry.
- Recalibration compensates existing instance scales, preserving world pad geometry and attachments. Existing locked components remain visually fixed too; new placements use the new calibration.
- Layer reduction includes moved pads, requires NC approval, blocks moving locked structural elements, and preserves separate conflict groups with separate surviving-net choices. Confirmation belongs to the current PCB snapshot. One acceptance creates one undo entry; cancellation leaves the document intact.
- KiCad export labels explicitly assigned wires even without component anchors and lists unfinished standalone wiring. Footprint arcs/Béziers use curve commands; bounds include curve extrema and stroke widths.
- Portable loads reject missing or size-mismatched referenced assets. Production saves stream-check SHA-256 and size before replacing the destination, including bytes sourced from old ZIPs. Import-copy verifies copied contents before installation. Normal open checks metadata/entry presence/size without hashing every large original; save/import are the content verification boundaries. The low-level raw ZIP builder remains available to construct test fixtures; user save/export commands use the verified writer.
- Continuous editing no longer postpones autosave beyond one minute. Existing definitions are shared through mutation drafts, unchanged branches are reused, and history has an approximate 64 MiB payload budget plus its 60-entry ceiling (at least one undo entry retained). Native save packets intern shared definitions before IPC; hydration runs on the blocking pool and accepts both the new packet and existing hydrated documents. The persisted format is unchanged.

## Self-review and regression coverage

The former diagnostic reproductions now assert repaired behavior. Additional tests cover the actual manager-to-queue path, same-PCB batch composition, new schematic geometric shorts, NC/lock refusal, independent layer-conflict controls and undo, immutable no-op edits, shared payloads, IPC hydration and invalid keys, corrupt old-archive copy refusal, and preservation of an existing destination after failed integrity verification. Existing real KiCad netlist fixtures cover rotation/mirror output.

Review fixes included preserving the existing fast path for unrelated schematic wire queries; preserving unrelated wire geometry during replacement; rebuilding physical connectivity after schematic NC clearance; performing link cleanup before structural sharing so no-op edits cannot mutate history; retaining the JSON equivalence of absent/undefined optional fields; and correcting historical test-fixture byte counts exposed by stricter validation. The extra all-target Clippy run found three avoidable clones in existing import tests; these were replaced with borrowed slices.

## Measurement

`node scripts/benchmark-document-memory.ts`, Node 24.21.0 on this host, seven runs per size, shared 32 KiB raw definition and no image bytes:

| Components | Old clone median | New clone + sharing median | Hydrated JSON | Save packet |
| ---------- | ---------------: | -------------------------: | ------------: | ----------: |
| 250        |          60.3 ms |                     9.3 ms |      8.08 MiB |   0.085 MiB |
| 1,000      |         209.6 ms |                    28.4 ms |     32.32 MiB |   0.243 MiB |

These are the final-code measurements, rerun on 2026-11-29 during validation. They demonstrate the targeted reduction, not real-project frame-time or full save-latency guarantees. Native storage still validates/hydrates the document and hash verification consumes IO/CPU on the blocking pool.

## Validation

Final validation on 2026-11-29:

- `node node_modules/vitest/vitest.mjs run --maxWorkers=1 --reporter=dot`: 1,366 passed across 105 files, exit code 0. The focused worker regression run also passed all 18 tests after the NC/copper recheck.
- `cargo test --manifest-path src-tauri/Cargo.toml -- --test-threads=1`: 142 passed, five ignored, exit code 0.
- `npm run check`, `npm run lint`, `npm run build`, `node scripts/check-agents.mjs`, `git diff --check`, new-file Prettier check, `cargo fmt --manifest-path src-tauri/Cargo.toml --check`, and `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings`: passed.

The first broad frontend run exposed a corrected wire-query regression, an expected stroke-bounds assertion update, and a UI timeout that passed isolated. An interrupted later run had worker-start timeouts and stale failures from source changed during the run; the fresh one-worker run above is the final frontend check. Intermediate native validation exposed inaccurate old fixture sizes and a new test placed outside its module; both were corrected. No checks or hooks were bypassed.

Desktop window interaction, pixel-perfect screenshots, and a benchmark of an actual large user project remain unmeasured. The existing build emits a main-chunk size warning. This repair addresses the confirmed review findings; it cannot prove absence of every possible defect or add the unspecified routed-PCB export format.
