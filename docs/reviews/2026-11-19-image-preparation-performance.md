# Image preparation performance

## Plan

First-time preparation currently decodes the source and encodes base PNG tiles, then rereads/decodes every child PNG to generate parent levels. Previous measured HIGH preparation was 187.35 s, preview 23.07 s, cache 1849974891 bytes. Warm views reuse the cache.

Replace disk-based pyramid generation with streaming strip accumulators: emit each level directly from uncompressed input and feed its reduced strip to the next level. Preserve lossless base pixels, original assets, dimensions, progress/cancellation, CRC checks and ready-marker publication. Retain existing valid caches. Bound memory by image width and tile height, never full-image area.

Owned files: native image_tiles.rs, its native tests, this record and ADR 0014. Profile the supplied HIGH photograph and compare against the recorded baseline; retain early preview and verify all levels/odd dimensions/alpha/cancellation/corrupt-cache recovery. Run required checks, review the diff and commit only this feature's changes. Preserve the unrelated workspace changes.

Acceptance: no reading/decoding generated PNGs during preparation; full-resolution pixels unchanged; correct complete parent levels; cancellation never publishes an incomplete pyramid; measured improvement on the supplied image without unbounded decoded memory. Investigation additionally found image 0.25.10's JPEG dimension inspection uses read_to_end on compressed input. Replace that metadata path with bounded MozJPEG header reading and add a read-budget regression test.

## Implementation and review

Decoded rows now flow through one strip accumulator per zoom level. Flushed strips write their tiles and pass reduced pixels directly to the next level; generated PNGs are never read back during preparation. RGB JPEG levels stay RGB. A level holds at most 512 rows, with bounded reduction scratch space and one encoded tile at a time. Original assets and full-resolution pixel values remain unchanged.

JPEG dimensions now use a buffered MozJPEG header reader inside the same C-unwind error boundary as decoding. The previous image crate decoder's constructor read the entire compressed file even for into_dimensions(), explaining peaks close to the 486/365 MB source sizes. A reader with only a 4096-byte allowance now successfully inspects a JPEG larger than 8192 bytes; malformed headers return a typed image error. This removes whole-file compressed allocations from native JPEG metadata inspection as well as extra complete source reads.

All levels finish before ready.json is published. Cancellation is checked at rows/tiles and before publication, and failures remove partial build output. A final completeness check rejects missing rows or unflushed strips. Existing cache metadata and tiles remain compatible, including CRC validation and Retry reconstruction. No project schema or IPC changes are needed. Decoding progress includes the integrated parent-level work.

Self-review checked cumulative cache accounting across levels, source and ragged-edge dimensions, recursive strip flushing, RGB/alpha handling, cancellation cleanup, and preservation of valid caches. Tests now compare every full-resolution PNG tile with its source, check every level's dimensions and constant RGBA values across odd strip boundaries, cancel after the first decoded strip and retry, and prove a warm cache works without opening the source or emitting preparation progress. Existing JPEG/preview, corruption and availability coverage remains.

## Measurements

Manual profiler: src-tauri/examples/profile_image_tiles.rs, the same supplied baseline JPEGs, an empty disposable cache on C:, optimized development image code, sampled native working set every 250 ms. Time includes hashing the source, preview and all tile generation; the warm number measures metadata lookup, not full UI rendering. Final runs have no concurrent validation compilation. The machine also runs other applications; these are observed timings rather than a controlled benchmark or a latency guarantee.

| Source | Previous preparation | Final preparation | Previous peak / final peak | Final preview | Final cache |
| --- | ---: | ---: | ---: | ---: | ---: |
| LAYER_1_HIGH.jpg (27168 x 37408) | 187.35 s | 144.63 s | 470.52 / 244.14 MiB | 15.12 s | 1790411394 bytes |
| LAYER_1_SOLDERMASK_HIGH.jpg (27170 x 37410) | 186.20 s | 142.16 s | 352.66 / 242.33 MiB | 15.53 s | 1297338501 bytes |

Both runs exited successfully; warm metadata lookup was 516/412 microseconds. Original source hashes match the prior runs. Preparation time fell by about 23% on both photographs; peak native working set fell by about 48%/31%. Final raw logs are in ignored .tmp-gigapixel-speed-headers/. Intermediate measurements in .tmp-gigapixel-speed/ and .tmp-gigapixel-speed-final/ show variation with system load; the streaming-only version still peaked near compressed source size before header inspection was fixed. Disposable benchmark caches are removed after measurement; originals and the app's own cache are untouched.

Cold preparation remains substantial: each photograph has over one billion pixels and produces more than a gigabyte of lossless derivatives. Retained caches avoid repeating this work on subsequent views. The application must be rebuilt and restarted to use native code changes; the user's running desktop process was not closed or restarted.

## Validation

Passed: npm run check, npm run lint, npm test (934 tests in 64 files), npm run build, node scripts/check-agents.mjs, cargo fmt --manifest-path src-tauri/Cargo.toml --check, cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings, and cargo test --manifest-path src-tauri/Cargo.toml (117 passed, one ignored child-process helper). The profiling example rebuilt successfully. Native checks were repeated after the header-reader change. Earlier native incremental artifacts produced stale LLVM linker symbols; final native checks used CARGO_INCREMENTAL=0 for the command only, without changing global settings or bypassing checks.
