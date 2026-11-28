# Component image blob audit — 2026-11-18

Scope: current working tree, including existing uncommitted work. Investigation only; application behavior was not changed. The reported incidents cannot be attributed to one path without the affected project/session state. The findings below establish ways the current implementation can produce the reported missing-blob/save-blocked symptoms.

## Confirmed findings

### P1 — Saving an older snapshot deletes newly imported images

`src-tauri/src/project/mod.rs:94` calls `gc_staging` after every successful save, retaining only hashes referenced by that save's document. `assets.rs:28` removes every other staging entry, including newly staged assets and temporary import files. The save has no knowledge of the live frontend document or in-flight imports.

Allowed ordering:

1. An autosave captures document revision A and starts native IO.
2. A paste/import stages photo B. The frontend attaches B to the current component; the live document is now revision B.
3. Revision A finishes saving. It does not reference B, so its staging GC deletes B.
4. The trailing save includes B, but neither staging nor the saved container contains its bytes. It fails with `missing_blob` / `No stored blob for hash …`.

The frontend save queue serializes saves, but does not serialize imports with the native save/GC transaction. Its trailing save correctly notices mutations but cannot recreate deleted bytes. Clipboard staging's open-path mutex does not protect against GC, which runs without that mutex.

The native diagnostic reproduces this permitted ordering without nondeterministic timing: stage the new asset after snapshot capture, save the old snapshot, then save the live revision. It verifies that both blob sources are absent and the second save fails with `missing_blob`. Board image references exercise the same native lifetime machinery as component photo references.

This is the closest match to a photo becoming unusable during ordinary editing with autosave enabled.

### P1 — The copied-component clipboard can resurrect collected photo references

`store.ts:929` copies the entire component, including photo and datasheet hashes. The clipboard and pending placement are outside the project document. `commitComponentPlacement` later copies those hashes back without ensuring their bytes still exist.

Deterministic trigger: copy a photographed component, delete its last referencing original (or detach its photo), save, then paste the copied marking. Save removes the blob from both the archive and staging. Paste restores its hash, and the next save fails. Clearing undo at asset-reference boundaries does not clear or pin the internal clipboard.

The frontend diagnostic verifies real copy/delete/save/paste restores `imageHashes`. The native diagnostic independently verifies that saving away the last reference makes restoring that reference fail. Existing clipboard tests cover deletion without an intervening save and without a photo, so do not catch this.

### P1 — Queued Save As uses stale document data with a newer dirty baseline

`store.ts:600` captures its document before joining the save queue. `runSave`, at line 229, captures `mutationCount` only when the queued operation begins. Edits between these points are absent from the saved snapshot but included in the baseline used to mark the document clean.

The diagnostic holds an earlier save, queues Save As, adds a photo, releases the save and observes: Save As receives the old photo list, the live document has the new photo, and `saveState` says `saved`. Native GC then has the same opportunity to delete the omitted image. With no later edits the missing edit may never trigger another autosave.

### P1 — Export Copy shares destructive GC and bypasses the save queue

`store.ts:427` captures a document before the destination picker and calls `projectExportCopy` outside `serializeSave`. Native `commands.rs:253` calls the same `save_doc`, including staging GC.

An export based on an older revision can therefore delete an active project's newer unsaved image. It can overlap autosave/import too. Even though the active file path is unchanged, this operation mutates the active project's staging. The native export reproduction confirms an old export snapshot removes an asset needed by the next active-project save.

### P1 — Opening/new-project operations can overlap saves and revert the native target

`store.ts:561–574` does not wait for the save chain in `newProject`/`openProject`. Their regular UI flows confirm discarding changes but do not drain the queue. In `commands.rs:204`, a save completes its blocking work and unconditionally calls `set_open` with the path captured before that work.

If project B opens while a save of A is outstanding, the late completion can set the native target back to A while the frontend displays B. The next save sends B's document to A's container, which can cause missing-blob errors or overwrite the wrong project when its assets happen to be available.

A frontend diagnostic with a bridge model following the command's exact capture/await/set-open ordering demonstrates the target divergence. This is not a native desktop end-to-end reproduction. Open Recent and Close contain save-chain waits, but ordinary Open/New do not provide the equivalent protection.

## Additional weaknesses found by inspection

- **Shared cache across app processes.** `lib.rs:30` clears the global staging folder at startup, and close/delete clear it too. No single-instance enforcement was found. Starting a second process can therefore erase the first process's unsaved staged assets. This was not tested by launching a second desktop process.
- **Incomplete containers can load successfully.** `container.rs:171–213` validates document references against asset metadata and lists ZIP blob names, but does not require every referenced hash to have an entry or verify the bytes against the hash. A missing blob can remain latent until read/save. This does not explain how the app initially loses the bytes, but weakens detection.
- **Import integrity has gaps.** File import hashes the source and subsequently copies it; it checks copied size, not a hash of the copied stream. A same-size source modification can store different bytes under the old hash. Same-hash imports share predictable temporary paths. These were inspection findings, not reproductions of the reported incidents.
- **Issues conflates read failures.** `probeAssets` classifies every rejected read except universal preview failures as a dangling asset. `read_from_container` collapses IO/ZIP/read errors to `None`. A blob issue alone does not distinguish absent bytes from temporarily unreadable storage.

## Why the photo could previously look fine

`ComponentPhoto` reads once on mount and creates a browser Blob/object URL. That decoded or cached image can remain visible after native staging loses the bytes. A later remount/read fails, while save fails immediately because it reads native storage. Browser object-URL cleanup itself does not delete the native asset.

The container writer builds a sibling temporary ZIP, syncs it, and replaces the destination only after writing succeeds. Its existing failure-preservation tests passed. The reviewed failures principally concern which asset bytes survive between operations, rather than a partial ZIP replacing the last good file.

## Recommended repair scope

1. Give staged assets a project-session lifetime independent of individual save snapshots. A simple safe starting point is retaining staged bytes until session teardown, rather than deleting them based on an old revision. Keep archive garbage collection separate. Use session/process-isolated staging so another app instance cannot clear live assets.
2. Preserve/pin bytes for the internal clipboard and pending paste, including assets already sourced only from the container; or explicitly invalidate that clipboard when its last persistent source is removed. A check alone after deletion cannot recover the photo.
3. Capture Save As document and mutation revision together when its queue job actually begins. Mark clean only for the revision actually written.
4. Make Export Copy independent of destructive active-session GC and coordinate it with other native writes.
5. Serialize lifecycle transitions with saves/imports, cancel pending autosave timers during transition, and use native session identity/generation checks so stale completions cannot change the active project. A frontend queue alone does not protect multiple processes.
6. Validate required blob presence on load, use unique import temp files, hash the actual copied stream and preserve useful IO error details.

## Validation evidence

- Node `v24.21.0`.
- `cargo test --manifest-path src-tauri/Cargo.toml --test asset_lifetime_audit`: **3 passed**.
- `npm test -- src/workbench/placement/assetLifetime.audit.test.ts src/workbench/placement/store.test.ts src/workbench/placement/PropertiesPanel.test.tsx`: **132 passed** at that point (2 audit cases plus 130 existing cases).
- After adding the lifecycle case, `npm test -- src/workbench/placement/assetLifetime.audit.test.ts`: **3 passed**.
- `cargo test --manifest-path src-tauri/Cargo.toml project::`: **71 passed**, 32 filtered out; the separate integration audit is filtered out by this command and was run explicitly above.
- `npm run check`: passed.
- `npx eslint src/workbench/placement/assetLifetime.audit.test.ts`: passed. The Rust diagnostic file was formatted with rustfmt.

The six diagnostic tests intentionally assert the currently broken outcomes. Their passing results prove the reproductions; they do not mean the defects are fixed. Convert them to assertions of the repaired behavior during implementation. No production fix, full release validation, desktop stress test, commit or push was performed in this analysis-only task. Existing workspace edits were preserved.
