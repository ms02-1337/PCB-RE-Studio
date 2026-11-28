# Incremental working projects

## Plan

Scope: add a SQLite `.pcbrew` working format; retain ZIP `.pcbre` compatibility and portable export. Existing archives are never silently converted. New, Import and Save as default to the working format. Archive projects offer Save as conversion guidance. No Git commits, per user instruction.

Owned files: native project storage/asset routing, native image source adapter and import command; Cargo manifest/lock; project file pickers, save status and Projects panel; focused persistence/bridge/UI tests; architecture, format decision and user documentation. Preserve unrelated existing changes in these files.

Acceptance criteria:

- Metadata-only saves do not rewrite stored images. New image chunks and document metadata commit together, with SQLite rollback recovery and durable synchronization enabled.
- Bounded image streaming, SHA-256 verification on insertion, immutable deduplicated assets, no binary JSON IPC. Retain unreferenced assets for undo; portable export drops them.
- ZIP to working import and working to ZIP export preserve document data and all referenced image bytes. Import never replaces an existing destination. Save as uses a verified temporary working file before replacement.
- Image reads, availability probes, tile preparation, asset/HTML exports work with both formats. Reject unknown storage versions and unsafe source/destination aliases.
- Save status reports only the committed revision; edits during save remain visibly unsaved.
- Real child-process termination tests demonstrate rollback and committed-save recovery. Benchmark a disposable copy of the supplied project, compare image hashes and verify the original fingerprint unchanged.

Implementation: rollback journal (`DELETE`) with `synchronous=EXTRA`, rather than WAL, keeps a closed working project self-contained and avoids persistent WAL lifecycle requirements. Journal files during a transaction/recovery belong to SQLite; never remove them manually. Store assets as bounded chunks and a size index; store the existing encoded metadata snapshot separately. No automatic compaction on save. Save as retains working originals for undo; Import/portable export compact to current references.

Validation: focused Rust storage/recovery tests and frontend flow/status tests, then repository checks/build, formatting, Clippy and complete test suites. Record results and self-review below.

## Implementation and self-review

- Added header-routed working storage, streaming asset sources and ZIP export; retained the existing document codec and schema.
- Reviewed transaction boundaries, failed imports and target replacement. New originals are hashed as they are inserted; metadata shares the same transaction. Failed insertions preserve the last committed revision. Temporary database names are reserved with create-new before SQLite opens them. Windows final flush uses a writable handle.
- Reviewed undo/clipboard lifetime: working Save as retains stored originals; Import and portable export copy only current references. Staging remains session-owned. Reopening the database checks referenced sizes/chunk structure and rejects newer storage versions.
- Fixed the stale Saved badge and queued Save as snapshot. Project lifecycle operations now share the frontend save queue and a native async operation mutex, preventing an old save from restoring an old active path after Open. Export destinations cannot alias the active project through ordinary/canonical paths.
- Reviewed resource bounds: 1 MiB chunks, 8 MiB SQLite page cache per connection, 8 GiB original cap, 16 MiB metadata cap, bounded metadata/chunk reads. SQLite chunks feed existing cancellable native tile preparation; no image payload enters JSON IPC.
- Existing dirty work was preserved; no staging, commits, branches or pushes. The supplied original was read only; all save tests use disposable workspace copies.

## Validation so far

- Frontend: all 81 suites / 1,144 tests passed with two workers and a 15-second per-test timeout. Initial default-concurrency runs suffered host-load timeouts; the earlier audit assertion for the stale Save as bug was updated to require the corrected behavior. Final affected subset: 135 tests passed.
- Native full suite: 126 tests passed, three intentionally ignored helpers/opt-in benchmark. Includes actual child-process kills before commit and after acknowledgement, cross-format byte equality, failed-insert rollback, damaged/versioned databases, and header/tile/HTML consumers without staging.
- Type check, ESLint, production build, agent-document check, Rust formatting and required production Clippy passed. An additional all-targets Clippy run identified an existing cloned-reference warning in `kicad/import.rs`; that unrelated code was left intact. Final affected native checks and the large-file benchmark are recorded below when finished.

Final optimized native validation repeated the complete suite successfully: 126 passed, three intentionally ignored helpers/opt-in benchmark. Working-format tests completed in 0.44 seconds; both process-kill tests passed. Production Clippy passed again. Development SHA-256 now uses optimization level 3 (same algorithm and full verification); the first diagnostic large-file run was deliberately terminated and its disposable outputs removed before the clean timing run.

The first measured working saves were still ~2.3 seconds because chunk validation traversed the payload table. Profiling exposed this directly. A stored byte count constrained to `length(data)` plus the covering layout index removes that traversal. The final native suite passed 127 tests, including a query-plan assertion that checks SQLite actually uses the covering index; crash and image-consumer tests passed again. Final large-file timings follow below.

## Final large-project measurements

Native development build, warm filesystem cache; excludes frontend IPC/rendering. A fresh, byte-verified copy of the supplied project was used. The original had newer metadata than the earlier analysis snapshot; all baseline and working timings here use the same new 959,730,142-byte source.

| Operation | Measured time |
| --- | --- |
| Legacy trace saves (3 samples) | 6.900 / 10.389 / 10.433 s; median 10.389 s |
| Working trace saves (5 samples) | 112.9 / 110.2 / 105.8 / 111.0 / 115.0 ms; median 111.0 ms |
| One-time working import | 25.316 s |
| Portable ZIP export | 30.814 s |

Working trace saves were approximately 94 times faster in this run. Working file size was 964,644,864 bytes (about 0.51% more than the source archive). Both working and exported metadata matched their expected snapshot; all 10 originals in both outputs passed SHA-256 and byte-count verification (1,919,041,292 image bytes checked). SQLite integrity check returned `ok`. The final benchmark completed successfully in 118.79 seconds. Raw aggregate results are retained under ignored `.tmp-save-benchmark-2026-11-23/incremental-results.json`.

Source SHA-256 before and after the work: `5a5c255e051c435bb287b3f33d3b3dedce89fce6a165ffadcc80cda256be0c87`. The original was never a save/conversion target. Large disposable project copies are removed after verification; diagnostic code and aggregate reports remain.

Final verification: aggregate report confirms original unchanged and disposable project copies removed. Latest affected frontend run passed 135 tests; production build/type check, ESLint, agent check, repository Rust formatting, whitespace check and production Clippy passed. The final Clippy rerun completed after waiting for a concurrent native build; unrelated file-manager reveal changes arriving during the session were preserved. No Git index changes or commits were made.
