# Save durability and interrupted-save audit — 2026-11-18

## Conclusion

The current app has a sound basic defense against a process dying during an archive write: it writes a sibling temporary file, completes the ZIP, calls `sync_all`, closes the handle, and then replaces the destination. It never deliberately truncates the active project to begin a save. Forced-process-termination tests exercised this real writer successfully.

It does **not** currently justify a guarantee that all work visible in the editor, or even everything apparently covered by the “Saved” badge, survives closing, a system crash or power loss. There are confirmed problems in close handling and save status, previously identified image/session races, and missing durability/recovery safeguards. No production changes were made during this analysis.

## Threat model and what survives

| Interruption | Current assessment |
| --- | --- |
| Kill while constructing the replacement ZIP | Existing project is not opened for truncation; tests found a complete old or new revision, never a partial project at the destination. Latest edits can be lost. |
| Kill after native save returns | Test recovered the complete new revision and verified its 128 MiB asset through ZIP CRC, byte count and SHA-256. OS remained running. |
| Native writer returns a handled error before replacement | Existing tests verify old destination preservation for missing source bytes and rename failure. Actual disk-full and device-flush errors were not injected. |
| Close the app with unsaved work | Confirmed frontend bypass: title-bar close invokes native close immediately, without a flush or discard confirmation. |
| Edit during an outstanding save | A trailing save is scheduled, but the badge prematurely says “Saved” before that trailing revision is stored. |
| Continuous editing before autosave | Autosave waits for idle; tested one minute of changes with zero saves. There is no maximum dirty-age checkpoint. |
| OS crash / sudden power cut | Not tested. File contents are flushed before replacement, but persistence of the subsequent replacement is not explicitly completed by the application. |
| Existing project or asset already corrupt | There is no previous-generation backup or full asset-integrity validation before replacement. Some invalid asset states are accepted and can be copied forward. |
| Multiple instances / overlapping lifecycle operations | No project-file lock; earlier audit reproduced lifecycle target divergence and destructive asset cleanup. Atomic replacement alone does not protect against those logical errors. |

“The previous saved project remains intact” and “all the latest edits survive” are separate guarantees. The current writer principally addresses the first one during ordinary process termination.

## Findings

### P1 — Window close bypasses save coordination

`src/workbench/App.tsx:506` calls `action("close")`, which calls `runWindowAction`. `src/bridge/window.ts` directly invokes the Tauri window `close()` operation. There is no `onCloseRequested`, native `CloseRequested` handler or equivalent save gate in the app sources inspected.

`closeProject()` has a save-chain wait and discard confirmation, but closing a project through the File menu is a separate path from closing the application window. The title-bar close does not call that code. Alt+F4/default window-close handling likewise has no application-level save interception. A forced process kill cannot be intercepted reliably even after ordinary close is fixed.

Two frontend diagnostics render the real App with its real store and stub only native boundaries. They verify that a close click immediately invokes native close with either dirty work or an outstanding save, does not request discard confirmation, and does not start an additional save. These tests establish the frontend bypass; they do not simulate Windows shutdown or assert exactly how long Tauri's blocking worker remains alive during teardown.

### P1 — “Saved” does not mean the current visible revision is saved

In `placement/store.ts:235`, `runSave` correctly keeps `dirty` true when edits arrive during a save. It nevertheless unconditionally sets `saveState` to `saved` and displays a saved timestamp immediately afterwards. `SaveBadge.tsx` renders those values directly.

The diagnostic starts saving revision A, changes the document to B, completes A and observes “Saved” while B is still absent from the only save request. B is sent only after the trailing debounce. If autosave is disabled, that trailing automatic save does not happen.

The prior audit also confirmed a stronger queued Save As defect: the document snapshot is captured before queueing, while the mutation baseline is captured when execution starts. Some omitted edits can be marked clean altogether. The earlier image-lifetime and project-switching findings remain applicable; none were fixed in this review.

### P1 — No bounded autosave or crash-recovery record for unsaved edits

`store.ts:188–212` restarts the autosave timer on every document mutation. The default 2 seconds means 2 seconds of idle, not a save at least every 2 seconds. A test applies an edit once per second for a minute and observes no save until editing stops.

The document and history live in frontend memory. No document journal, recovery snapshot or automatic previous project generation was found. Staged files alone do not record where newly pasted images belong; startup clears staging. Failed saves retain the in-memory dirty document and report an error, but provide no durable rescue copy.

An abrupt termination can therefore lose much more than the nominal debounce interval. This is a data-loss window even when the last successfully stored project survives perfectly.

### P1 assurance gap — Replacement is not explicitly made power-loss durable

`src-tauri/src/project/container.rs:55` calls `sync_all` on the temporary archive; line 62 performs `fs::rename`. The function returns after that rename without an additional platform-specific durability step for the installed destination/directory entry.

The inspected host toolchain is Rust 1.95.0 for Windows MSVC. Its [Windows filesystem implementation](https://raw.githubusercontent.com/rust-lang/rust/1.95.0/library/std/src/sys/fs/windows.rs) implements file synchronization with `FlushFileBuffers` and initially implements rename with `MoveFileExW` using `MOVEFILE_REPLACE_EXISTING`, without `MOVEFILE_WRITE_THROUGH`; an access-denied path uses a handle-based rename fallback. The app supplies no stronger replacement protocol around this.

[Microsoft documents file flushing](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-flushfilebuffers) separately from the [move options and write-through flag](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-movefileexw). Flushing the temporary file before renaming does not by itself establish an application-level guarantee about the later namespace update surviving sudden power failure. Merely adding one Windows flag should not be treated as a proof across every volume/provider.

For Linux, [fsync documentation](https://man7.org/linux/man-pages/man2/fsync.2.html) explicitly distinguishes file synchronization from synchronizing its containing directory. The app has no post-rename directory sync. Other supported platforms require their own reviewed persistence contract.

This is a missing guarantee, not evidence that a power failure actually destroyed a project in testing. Ordinary process-kill tests leave the OS cache and filesystem running and cannot establish physical power-loss behavior. Network shares, removable media, cloud-synced folders, storage controllers and filesystems require separate coverage; the project path is not restricted to one local filesystem.

### P1/P2 — No verified fallback generation; incomplete assets can pass load/save

The writer replaces the only active project generation. No automatic `.bak`, version rotation, recovery selection or full readback validation before installation was found. `container.rs:171` validates document structure and metadata, but does not require every referenced blob to exist or verify asset contents against their recorded hashes. Previously stored blobs are raw-copied between archives.

Two native diagnostics demonstrate:

1. A structurally valid project referencing a missing blob loads successfully.
2. Saving succeeds with wrong same-size staged bytes under a valid expected hash, and reopening accepts the project. This deliberately constructed fixture proves lack of verification; it does not show that an ordinary interrupted save creates these bytes.

A later successful replacement can therefore preserve or propagate a bad asset state with no automatically retained last-good generation to recover from.

### P2 — Cross-operation/process coordination remains insufficient

The native mutex guards the open path, not an entire save transaction. There is no exclusive project writer lock. Export Copy bypasses the frontend save queue, normal project switching can overlap saves, and staging is shared and cleared at startup. These risks are documented with reproductions in [the image-blob audit](2026-11-18-image-blob-audit.md).

The temporary filename is checked for existence and then opened with `File::create`, rather than atomically reserved with `create_new`. Its short generated suffix and check/create gap are a secondary concurrency weakness. No collision was reproduced in this review.

## Recommended implementation and acceptance criteria

1. **Truthful revision acknowledgement:** identify the document revision actually committed. Keep the UI dirty/pending while the editor is ahead of it. Capture Save As snapshot and revision together at queue execution. A manual flush/close must drain the intended revision, or explicitly keep the app open with the save error.
2. **One coordinated close path:** intercept native close requests, stop transition-related autosave races, await required saves and block closing on failure unless the user explicitly discards. Reuse it for the title bar and Alt+F4. Do not rely on shutdown callbacks to protect against forced termination.
3. **Bounded crash recovery:** combine idle debounce with a maximum dirty age and durable recovery checkpoints/journal. Preserve recovery assets and metadata across startup. Show recovered work explicitly; do not silently overwrite a healthy project with a guessed temporary file.
4. **Durable replacement and generations:** retain the previous independently usable verified project while preparing the new one; finalize and flush the new container; validate required entries and integrity; install with a platform-reviewed replacement protocol; complete required persistence steps before acknowledging success. Design backup rotation itself to tolerate interruption. Never create a delete-old-then-move-new gap.
5. **Protect asset and session lifetimes:** fix the already reproduced staging GC, internal clipboard, export and project-switch races. Isolate process/session staging and coordinate exclusive writers so a logically wrong snapshot cannot atomically replace the right project.
6. **Verification matrix:** test process termination and injected failures before/after ZIP finalization, data flush, replacement, metadata persistence, backup rotation and acknowledgement. Test full disk, permissions/sharing failures and failed flushes. Exercise both staged and previous-container blob sources. Verify each surviving generation completely. Run controlled VM crash/power-cut tests on the supported filesystems; retain independent backups for hardware/device failure outside application control.

The product can make a precise promise such as “a completed save has passed validation and the supported platform's durability protocol; interrupted saves retain a recoverable valid generation.” It cannot honestly promise that every unsaved keystroke or a physically failed storage device is recoverable.

## Validation and limitations

- Native diagnostic: `src-tauri/tests/save_crash_audit.rs`. It launches its own child test worker, calls the actual `save_doc`/container writer, terminates only that worker and inspects disposable test projects. It does not terminate the desktop app or touch user projects. Payload: 128 MiB; old revisions are compared byte-for-byte; accepted new revisions are reopened and their asset CRC, length and SHA-256 verified.
- Final command: `cargo test --manifest-path src-tauri/Cargo.toml --test save_crash_audit -- --nocapture --test-threads=1`: **5 passed, 1 ignored** (the ignored case is the child worker, explicitly invoked by its parents). The staged-source trials yielded **4 intact previous revisions and 4 complete new revisions**; the previous-container-source trials yielded **7 intact previous revisions and 1 complete new revision**. All 16 trials observed a temporary archive before issuing the kill. The separate post-save-return kill also preserved the fully verified new revision. Runtime: 73.63 seconds. The two integrity diagnostics intentionally pass by exposing the currently accepted bad states; they are evidence of gaps, not fixes.
- Timing observation can race the writer: a temporary archive observed by the parent may commit before the kill. Either complete old or complete new is accepted. At least one pre-replacement kill must preserve the previous revision in each source mode.
- Initial harness runs exposed timing assumptions in observing the temporary file. They were corrected to account for file-size behavior and commits between polls. Those harness failures were not corrupted-project observations.
- Frontend command: `npm test -- src/workbench/saveDurability.audit.test.tsx src/workbench/SaveBadge.test.tsx src/workbench/App.test.tsx src/workbench/placement/store.test.ts`: **118 passed**, including **4 new diagnostic cases**. JSDOM emitted its existing canvas-context warnings; this is not a native rendering/teardown test.
- `cargo test --manifest-path src-tauri/Cargo.toml project::container::tests`: **12 passed**, covering roundtrips, stream copies, handled failure preservation, rename replacement and cleanup, import copy, and truncated archives. It filters out the separate audit integration tests, which are run explicitly.
- `npm run check`: passed. `npx eslint src/workbench/saveDurability.audit.test.tsx`: passed. Rust diagnostic formatted with rustfmt.
- No physical power cut, OS shutdown, actual disk-full/device failure or network-filesystem durability test was performed. No claim of “100% safe” follows from these tests. No production fix, commit or push was made in this analysis-only task; existing workspace changes were preserved.
