# PCB RE Studio logic and performance review

Repair status: findings 2–10 and the maximum autosave wait have implementations and regression coverage in the [remaining repairs record](2026-11-28-remaining-repairs.md). The findings below describe the original reviewed state; consult that record for current validation and limits. Window-close protection was committed separately as `619a179`.

Reviewed 2026-11-28 against the existing working tree, including its substantial uncommitted changes. This is a review, not a repair: no production implementation was changed and no commit was created. New diagnostic tests deliberately assert the observed defective behavior; passing those tests confirms reproduction, not correctness.

**Verdict: the application is not logically consistent in all supported workflows.** Several ordinary operations bypass reconciliation used elsewhere. The findings below prevent a claim that edits, exports, or unsaved work are always safe. No finite review can establish perfect correctness; the concrete defects here already answer that question negatively.

## Confirmed findings

P1 means high priority because of lost work, incorrect connectivity, or silently inconsistent electrical state. P2 means a narrower correctness or performance defect.

### 1. P1 — Ordinary dirty work can be lost when closing the window

Repair update: the close predicate now covers dirty/saving/error states and forces the existing save barrier before exit. See [close/save repair](2026-11-28-close-save-repair.md) for validation. The autosave maximum-wait observation below remains open.

Sources: `src/workbench/App.tsx:147`, `src/bridge/window.ts:14`, `src/workbench/placement/store.ts:851`.

The native close guard asks only whether the electrical queue has pending operations (or a close began with such operations). It does not ask whether the document is dirty, saving, or in a save-error state. With an empty electrical queue, a Board Mapping edit, project-name change, or already-committed electrical edit can be followed immediately by window close without a save or discard prompt. Closing the project through its project command has a separate guard; that does not protect closing the application window.

Reproduced by the existing `saveDurability.audit.test.tsx` dirty/saving cases, which passed in the isolated rerun. Source inspection confirms the missing predicate in the real window listener, beyond those tests' mocked listener. Also, autosave is debounced without a maximum wait: continuous edits can postpone it indefinitely; the existing one-minute diagnostic reproduces this.

Correction: one close barrier covering dirty state, outstanding saves, save errors, and queued electrical work. Await a successful flush or obtain an explicit discard decision before allowing close. Add a maximum autosave interval separately.

### 2. P1 — Component-manager replacement bypasses production reconciliation

Sources: `src/workbench/electrical/ComponentEditor.tsx:263` and `:1286`; `src/workbench/electrical/domain.ts` (`replacementBoards`).

The manager's Apply callback uses `replacementBoards`, then `applyBatch`. When the electrical worker is enabled (production), `applyBatch` directly replaces PCB snapshots and returns. It skips even the synchronous NC/conflict validation that runs in the test-mode fallback. It also bypasses `prepareComponentReplacement`, which performs the more complete attachment and schematic retargeting used by another editing path.

Reproduction: replace a footprint whose terminal 1 moves from x=-1 to x=-20. The trace still has `startPad = r1:1` but its endpoint stays at x=-1. Same-number terminals preserve their nets while physical contact changes. New shorts/NC contacts can be committed without the required electrical checks. Replacing a symbol with different units or mapping also misses the more complete anchor retargeting in the dedicated replacement planner.

Correction: route every instance and batch replacement through the same validated replacement transaction, including attachments, locks, NC, per-contact net approvals, schematic anchors, and atomic history. Tests must exercise worker-enabled UI behavior.

### 3. P1 — Moving/rotating/mirroring a schematic unit leaves stale mid-wire connections

Sources: `src/workbench/electrical/SchematicPanel.tsx:237`, `:743`, `:754`; `src/workbench/electrical/schematicGeometry.ts` (`resolveWireGeometry`); `src/workbench/electrical/actions.ts` (`createElectricalConnectivity`).

Ordinary schematic unit transforms reroute only wire start/end anchors. Mid-wire `connections` anchors remain unchanged. The connectivity resolver trusts those anchors irrespective of whether the pin still lies on the wire.

Reproduction: a pin initially on a horizontal wire is moved 30 units vertically. The wire remains at y=0, with no branch to the pin, but resolving electrical membership from the pin still returns that wire. Subsequent net edits can therefore propagate through a connection the drawing no longer shows. The dedicated component-replacement planner already contains a branch-generation approach for this scenario; ordinary schematic transforms do not use it.

Correction: reconcile every anchor kind on all schematic geometry changes, preserving connections with visible branches or explicitly detaching them according to the chosen UX. Check newly created overlaps/shorts through the same transaction.

### 4. P1 — Recalibration changes footprint geometry without reconciling copper

Sources: `src/workbench/visual/actions.ts:450`; `src/workbench/electrical/domain.ts` (`padPoint`); `src/workbench/visual/VisualCanvas.tsx:534`.

Calibration writes only `pcb.pxPerMm`. Footprint pad offsets and sizes use that value, while trace points remain stored in world pixels. Recalibrating an already populated board can detach traces or introduce new pad contacts without the geometry/NC/net reconciliation used for component movement.

Reproduction: changing calibration from 1 to 20 moves an offset pad from x=-1 to x=-20, while its anchored trace endpoint stays at x=-1 and its pad anchor remains present.

Correction: define and enforce recalibration behavior for populated boards, then reconcile all affected geometry and contacts atomically. If physical library dimensions are preserved and footprints resize, attachments and conflicts must follow; alternatively disallow this operation until an explicit conversion workflow exists.

### 5. P1 — Collapsing layers can miss component-induced shorts

Source: `src/workbench/visual/copper.ts:21`–`:46` (`layerResizePlan`).

Removed-layer components are moved to the surviving front layer, but conflict discovery iterates only moved traces/zones. Two overlapping SMD pads on opposite sides, assigned different nets, become same-layer contacts when the board collapses to one layer. With no moved traces, the plan reports no conflicts. The Issues browser may report the short afterward; it does not make this edit reconciled.

Reproduced with two opposite-layer components and no traces: `plan.conflicts` is empty, while the resulting physical connectivity contains both SIGNAL and GROUND.

Correction: include moved components and all changed layer memberships in the contact/NC reconciliation. Handle locks and orientation policy explicitly rather than assuming a layer relabel is sufficient.

### 6. P1 — Layer reassignment merges electrically independent conflict groups

Sources: `src/workbench/visual/copper.ts:36`; `src/workbench/visual/actions.ts:257`.

The resize planner flattens all conflicting net IDs into one set. The action then calls `mergeNets` once with that entire set and one survivor. If one region creates A↔B contact and a separate region creates C↔D contact, accepting the operation merges A, B, C, and D into one logical net, despite no connection between those regions.

Reproduced with two pairs of traces 100 units apart. All four nets collapse into A. A UI confirmation exists, but the only offered repair conflates independent circuits.

Correction: preserve connected conflict groups and resolve each group separately, with one atomic final commit.

### 7. P1 — Schematic export drops assigned nets on standalone wire groups

Source: `src/workbench/electrical/schematicExport.ts:363`–`:418`.

Wire segments are exported geometrically. Net labels are generated only for assigned component terminals and explicit labels. A wire/group assigned SIGNAL, with neither a terminal nor an explicit label attached, is exported without SIGNAL anywhere in the schematic. Two such disconnected groups assigned the same logical net lose their shared net identity. The unfinished-work file can incorrectly say that no unresolved electrical items were detected.

Reproduced with a standalone assigned wire: output contains the wire, contains no SIGNAL label/name, and reports no unresolved items.

Correction: materialize a net label for every assigned wire group lacking another representation of its logical net. Validate the resulting KiCad netlist, including groups without component anchors and incomplete work.

### 8. P2 — Footprint curves and bounds disagree with the imported geometry

Sources: `src/workbench/electrical/domain.ts:33` and `:170`; `src-tauri/src/kicad/parser.rs:18`.

The parser retains arcs as start/mid/end points and Béziers as control points. Canvas footprint `drawGraphics` handles circles and rectangles specially, but draws other kinds through `lineTo`, turning arcs into bent line segments and Béziers into control polygons. Schematic SVG rendering supports these curves, so the inconsistency is specific to the footprint canvas path.

`footprintBounds` also treats circle center/end and curve control points as ordinary extent samples. A circle centered at (0,0) with radius 5 returns x=[0,5], y=[0,0], omitting its real extent. This affects bounds-based selection, fit, and overlap notices for affected footprints; it is separate from the shared pad-copper geometry.

Both defects have diagnostic reproductions. Correction: reuse accurate curve rendering and geometry bounds, including stroke extents where appropriate.

### 9. P2 — Portable ZIP projects accept missing blobs and unverified blob contents

Source: `src-tauri/src/project/container.rs:142`, `:154`, `:212`; existing `src-tauri/tests/save_crash_audit.rs`.

The `.pcbre` reader validates metadata but can successfully open an archive whose referenced image blob is absent. The ZIP writer can commit staged bytes that do not match their SHA-256 filename, and raw ZIP copying propagates existing content without verifying it. Existing diagnostics `loader_accepts_metadata_referencing_a_missing_blob` and `save_can_commit_wrong_bytes_under_a_valid_asset_hash` both passed, demonstrating these behaviors rather than protecting against them.

Scope: this finding concerns portable/legacy ZIPs. The `.pcbrew` writer verifies newly inserted image content and transactionally rolls back integrity failures; its tests passed. Atomic replacement and checksums solve different problems: an atomically saved archive can still contain incorrect bytes.

Correction: verify required blob presence on load and stream-verify size/hash when accepting untrusted ZIP/staged content, with an appropriate verification policy for large immutable assets.

### 10. P2 — Full-document cloning and serialization remain on the UI thread

Sources: `src/workbench/placement/store.ts:631`; `src/workbench/visual/NetsPanel.tsx:25`; `src/workbench/electrical/SchematicPanel.tsx:237`; `src/bridge/project.ts` (`projectSave`).

The general mutation path serializes and parses the whole project. Some net and schematic edits clone entire PCBs including library snapshots. History retains up to 60 previous documents. The shallow PCB replacement path improves certain electrical edits, but does not cover these paths. Saving still sends the full hydrated document through IPC before Rust interns definitions and writes storage. Incremental image storage does not make this frontend work incremental.

Synthetic measurement on this host, Node 24.21.0, five clone runs per size, using a shared definition with a 32 KiB raw footprint string and no image bytes:

| Components | Serialized size | Median stringify+parse time |
| --- | ---: | ---: |
| 250 | 8.08 MiB | 64.5 ms |
| 1,000 | 32.32 MiB | 208.9 ms |

These are synthetic clone costs, not measured app frame times or save latency; validation processes were also running. They demonstrate repeated-definition expansion and synchronous work, not an exact production latency promise. Reproduction script: `.task-snapshots/logic-review-clone-benchmark.mjs`.

Correction: extend immutable structural sharing to routine edits, avoid cloning definitions, bound history by retained size as well as entry count, and measure/optimize the IPC encoding boundary. Avoid adding broad caches without profiling representative real projects.

## Behaviors with positive evidence

- Net identity is shared by terminal/copper/schematic records. `mergeNets` updates terminals, traces, vias, zones, schematic wires, and labels; renamed nets resolve through the shared ID. This supports propagation, but cannot compensate for incorrect connectivity or bypassed edit paths above.
- Clearing assignments intentionally remains local; named substitutions can merge whole PCB nets after approval. Disconnected geometry can intentionally retain a logical net. Those are product semantics, not automatically defects.
- Component flip math is centralized in pad/world transforms, with matching drawing and hit testing paths. Existing pad-world and mirror tests exercise these mappings. View flips and Board Mapping view orientation are distinct from physical component mirroring.
- Through-vias and plated through-hole pads span the PCB layers; ordinary SMD contacts are layer-specific. Zones are manually assigned planes and deliberately do not infer enclosed connectivity.
- Deletion prunes component references in trace anchors, schematic units, labels, and wire anchors. Definitions are embedded snapshots; updating a machine-local library is not an automatic update of all placed instances.
- Save acknowledgements track the submitted revision; newer edits remain dirty. Saves are serialized. Native file work uses the blocking pool. Working-storage tests exercise interrupted writes, rollback, incremental saves, asset reuse, and image consumers.
- Visual photograph tiles have bounded decoded-cache capacity (96 MiB), concurrency limits, stale-response checks, and cleanup. Canvas drawing uses scheduled invalidation and gesture drafts. These are useful safeguards, not proof of smooth performance on every project.

## Output scope

The KiCad package is a schematic plus private symbol/footprint libraries, not a PCB layout export. It does not generate a `.kicad_pcb` containing placed traces, vias, copper zones, board layers, and component placement. Board Mapping HTML is a documentation report, not a Visual Editor electrical-layout export. BOM CSV is another projection. An expectation that drawing traces produces a routed KiCad PCB is not currently met by the implemented export scope.

Existing export tests include real KiCad 9 netlist comparisons for four rotations with and without mirror. That fixture is valuable but does not cover standalone assigned wire groups, all library geometries, or every transition above.

## Validation and limits

New reproductions: `src/workbench/logicReview.audit.test.ts`, eight passing diagnostic tests. Existing save-durability diagnostics also passed in an isolated run. Their names/assertions describe unsafe current behavior; do not interpret a green diagnostic suite as a safety certificate.

Native: `cargo test --manifest-path src-tauri/Cargo.toml` passed 140 tests, with five ignored tests/helpers. `cargo fmt --manifest-path src-tauri/Cargo.toml --check` and `cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings` passed. Initial `npm run check`, `npm run lint`, and `node scripts/check-agents.mjs` passed.

The initial unrestricted frontend run had 1,297 passes and 50 failures, predominantly five-second timeouts under concurrent validation. The bounded-concurrency rerun (`node node_modules/vitest/vitest.mjs run --maxWorkers=2 --reporter=dot`) reported **1,355 passing tests across 102 files**, including the eight new diagnostic cases, in 311.8 seconds. The redirected PowerShell command nevertheless returned exit code 1 and recorded a `NativeCommandError` for jsdom's unimplemented canvas-context warning; the test summary alone is not a clean process-exit result. Log: `.task-snapshots/logic-review-vitest.log`.

`npm run build` passed, with a 603.85 kB minified main JavaScript chunk warning (184.81 kB gzip). This is a bundling warning, not evidence of runtime frame latency.

After the final diagnostic additions, TypeScript checking and targeted ESLint for `logicReview.audit.test.ts` also completed successfully. No production files were edited for this review.

This review traced the core state/edit boundaries, copper connectivity, replacement, schematic geometry, export, layer transforms, persistence, rendering/resource ownership, and existing tests. It did not visually exercise every desktop workflow, run the optional WDIO desktop suite, benchmark an actual large user project, or perform exhaustive fuzzing of geometry/foreign library input. Pixel-perfect rendering, native UI races, very large-project responsiveness, and all supported imported symbols remain additional verification work. No claim of complete or perfect coverage is made.

Recommended repair order: close/save protection; unify all electrical edits under validated transactions; repair schematic anchors and calibration/layer changes; preserve every assigned net in exports; then fix canvas geometry and remove avoidable full-document UI-thread work. Add regression tests asserting the desired behavior when fixing each defect.
