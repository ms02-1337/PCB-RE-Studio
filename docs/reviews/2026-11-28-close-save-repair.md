# Window close save protection

Scope: protect ordinary dirty, saving, and failed-save documents through the same native close barrier as pending electrical work. Owned changes: the App close predicate/callback and close regression tests. The existing working tree contains unrelated changes in these files.

Plan and acceptance: titlebar close and native close requests wait for electrical validation and the save queue, save the newest dirty revision, and keep the window open if saving fails. Repeated close requests do not start concurrent flushes. A successful retry can close. Validate App/store integration and the actual native callback adapter, then run the repository checks. Autosave maximum-wait behavior and the other electrical review findings remain separate repairs.

Implementation: include dirty/saving/error save states in the native close predicate and force the existing leave barrier to await saves for every guarded window close. Keep the existing failed-save refusal and pending-electrical approval behavior.

Self-review: the existing leave barrier awaits the save chain, saves the current document if dirty, and refuses exit if newer edits arrive during that save or if saving fails. The native adapter deduplicates close requests while the barrier runs. No changes to the project schema or native API are required.

Validation: typecheck, lint, production build, agent/document checker, Rust formatting, and Clippy passed. Targeted close/App tests passed (25 tests before adding the native callback case; the final close/store/native subset passed 10 tests). Native tests passed with `--test-threads=1` (140 passed, five ignored); the first concurrent native run failed the existing JPEG cancellation case with image_error instead of cancelled, and its isolated rerun passed. Full frontend suite passed: 1,357 tests across 102 files, exit code 0. Native desktop window interaction was not manually exercised.
