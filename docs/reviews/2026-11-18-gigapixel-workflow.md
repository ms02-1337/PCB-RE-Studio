# Gigapixel visual images — feature workflow

## Plan

Confirmed failure: import and VisualCanvas transfer the entire compressed asset to JS and call createImageBitmap for a >1-billion-pixel photograph. The supplied HIGH JPEGs are baseline 27168×37408 (485,938,630 bytes) and 27170×37410 (365,250,699 bytes). One RGBA surface alone exceeds 3.7 GiB.

Scope: native dimension inspection, streaming JPEG/PNG tile-pyramid preparation, small binary tile IPC, demand-driven visual canvas rendering, bounded client cache/concurrency, preparation progress/cancellation and stale-session cleanup. Original assets, schema and transform coordinate systems stay unchanged. Existing small-image behavior stays compatible. Cache derivatives are rebuildable and never replace original project blobs.

Owned files: new native image_tiles module/commands, new imageTiles bridge and frontend tile planner/cache with tests; narrow integration changes in lib.rs, project/mod.rs, Cargo manifests, placement/store.ts and VisualCanvas.tsx; architecture/design and a decision record. Preserve all pre-existing edits, including both prior audits. Do not stage unrelated work.

Acceptance: both supplied HIGH images prepare/render without full-image allocation or full compressed-blob IPC; zoom requests native-resolution detail; viewport work and decoded cache have explicit bounds; affine and perspective transforms retain source coordinates; hidden/unmounted/stale resources are cancelled/released; reopened originals rebuild cache; errors/cancellation permit retry. Profile supplied examples and report measured time/memory rather than promising zero latency.

Validation: native synthetic odd-sized tile/pyramid/cancellation/corruption tests, real-image preparation profile, pure frontend viewport/cache tests and canvas/import regression tests; then required check/lint/test/build/agents and fmt/clippy/cargo test. Review feature diff, fix actionable issues and rerun affected checks. Commit only feature changes locally after validation passes.

Baseline: npm run lint and cargo fmt --check passed before implementation. No branch changes.

## Implementation

Implemented native header inspection, serialized/cancellable scanline preparation, early JPEG previews, lossless 512-pixel tiles, source-pixel transforms, viewport level selection, a 96 MiB decoded LRU and four concurrent requests. Giant originals never cross the visual import/render IPC path. Issues now checks asset availability without reading original payloads. Staging lasts for the project session so an older save/export cannot delete an importing/preparing original. Archive garbage collection stays unchanged.

Encoding limits: single-scan baseline JPEG and non-interlaced PNG, up to 65535 pixels per side and 2147483648 pixels total. Larger progressive/multi-scan JPEG, interlaced PNG and other large encoding paths provide conversion instructions. One derivative pyramid is capped at 8 GiB; the persistent cache has no global quota. The original `.pcbre` assets are unchanged.

## Review and validation

Self-review fixed cache churn when the working set exceeded the cache budget, doubled opacity under fallback detail, perspective inversion outside the photograph, stale async resources, premature/invalid cache metadata, late cancellation inside tile rows, and the Issues browser's original-blob transfer. Native metadata for freshly staged images bypasses another photograph's preparation queue. Existing small-image bitmap dimensions are retained for orientation compatibility. Concurrent unrelated border-resize edits in VisualCanvas were preserved in the working tree and excluded from the feature patch.

Both supplied HIGH photographs completed native preparation. Measured in an optimized development worker on this machine (includes source hashing; concurrent validation adds contention):

| Sample | Pixels | Preview | Preparation | Peak native working set | Derivative bytes | Cached metadata lookup |
| --- | --- | --- | --- | --- | --- | --- |
| LAYER_1_HIGH.jpg | 27168 × 37408 | 23.07 s | 187.35 s | 470.52 MiB | 1849974891 | 1.00 ms |
| LAYER_1_SOLDERMASK_HIGH.jpg | 27170 × 37410 | 25.47 s | 186.20 s | 352.66 MiB | 1355283598 | 2.01 ms |

Native worker memory is not total desktop/webview memory. Metadata lookup is not time to paint a frame. Cold preparation is a one-time cost per cache generation; no claim of instant initial import or perfect frame rate is made. Earlier exploratory runs were stopped while tuning development compilation/compression. The final completed runs produced ready pyramids for both sources. The profiling PowerShell wrapper returned null exit-code properties, so success evidence is the worker's completed JSON record and ready pyramid, not a fabricated zero exit code.

Native validation passed: a full run of 103 unit tests, 3 staging regressions, 3 tile tests and 5 crash-audit tests (one child helper intentionally ignored), followed by affected checks with all 4 tile tests and 3 staging regressions passing after the availability probe was added. Fmt and Clippy with warnings denied passed. Frontend check/lint/build and agent metadata checks passed; the final full suite passed all 934 tests across 64 files after correcting the availability-probe mock. Renderer tests exercise original-coordinate tile painting, absence of giant original reads, resource release and cancellation; planner/cache/import tests cover bounds, transforms, stale completions and cache churn.

Live browser validation was attempted through CUA, but the browser host was unavailable. No visual screenshot, desktop pan/zoom FPS, or real WebView2 aggregate-memory result is claimed. A local benchmark page remains an ignored scratch artifact. Required final validation and feature-only staged review precede the local commit; no branch switch or push.

The feature patch excludes unrelated existing changes in shared files. The new native availability command is included; its integration into the already-uncommitted Issues probe remains with that existing Issues work, together with its frontend assertion. The earlier diagnostic's remaining container-only clipboard case also stays outside this feature commit. All remain intact and were included in working-tree validation.

The isolated staged snapshot passed TypeScript checking, the frontend build, and native Cargo checking, confirming the feature does not require unrelated workspace edits. Final review hoisted per-triangle bounds out of tile loops; all 13 affected renderer/cache tests passed afterward, as did checking/lint/build. Final native cache-integrity review added CRC validation and marker invalidation for damaged preview/detail files; fmt, Clippy and all 4 tile plus 3 staging tests passed again, including corrupt-cache regeneration. The native desktop process was left running to avoid discarding the user's work; applying new native commands requires a desktop rebuild/restart.
