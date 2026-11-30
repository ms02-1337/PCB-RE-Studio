# Validation record

2026-11-30, Board Mapping in a separate window, Windows / Node 24.21.0. Board Mapping can move into its own editable window while the main window stays the single document authority (a replica store, replayed operations, identity-diff frames). See [ADR 0017](decisions/0017-detached-board-mapping-window.md) and the [review](reviews/2026-11-30-detached-board-mapping-window.md).

Passed: npm run check; npm run lint; npm run build (the main-chunk size advisory remains, 615 kB against 597 kB at the previous commit); node scripts/check-agents.mjs; cargo fmt --manifest-path src-tauri/Cargo.toml --check; cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings; cargo test --manifest-path src-tauri/Cargo.toml (145 passed, 5 ignored: the previous 142 plus three for the window relay); the complete frontend suite on the final state, both serially (npx vitest run --maxWorkers=1) and with npm test's default parallel workers (110 files, 1430 tests, 64 new); mutation checks of the behavioural fixes (the fix removed, the named test fails); Prettier on the new and edited markdown other than the 26 shortcut-table lines that were already unformatted; the guest capability against the ACL tauri-build generated; an encoding scan of every touched file.

The default parallel npm test run is load-sensitive on this host, before and after this change: an earlier run that hour passed 1427 and timed out two tests in files this change does not touch (ComponentEditor, NetSelector; 44/44 in three isolated reruns), while the final run above passed in full. Not verified: the separate window at runtime (creation, frameless chrome, caption buttons, the relay between two real webviews), macOS and Linux, and the optional wdio desktop suite.

2026-11-29, remaining logic review repairs, Windows / Node 24.21.0. Repaired component-manager batch replacement, schematic mid-wire and new geometric contacts, NC/copper revalidation, populated-board calibration, independent layer-conflict groups, assigned-wire export, footprint curves/bounds, portable archive integrity, bounded autosave wait, shared edit/history payloads and interned save IPC. See [repair scope, regressions and measurements](reviews/2026-11-28-remaining-repairs.md).

Passed: 1,366 frontend tests across 105 files with one worker; 142 native tests with one test thread (five ignored); frontend check/lint/build; agent/document checker; Rust formatting; all-target Clippy with warnings denied; new-file Prettier and Git whitespace checks. The build retains its main-chunk size warning. Desktop visual QA and actual large-project performance remain unmeasured. Earlier interrupted/concurrent test failures and fixes are recorded in the repair notes; no checks were bypassed.

2026-11-17, user guide (docs/user) — documentation batch, Windows. Added the end-user manual modeled on the PCB-RevEng wiki: a home page plus 13 task-based chapters under docs/user, a 38-entry screenshot shot list with the exact capture setup for every image, and a README link. Content was sourced from docs/design.md, docs/architecture.md, the decision notes, and direct verification of UI labels, tool orders, dialog texts and shortcuts in src/workbench (toolbar arrays, menus, inspector fields, panel actions).

Passed: node scripts/check-agents.mjs; Prettier check over docs/user/**/*.md and README.md; a link/image cross-check confirmed all 38 image references match shot-list entries, all internal links resolve, and no placeholder image file exists yet. Application behavior was not modified, so frontend, native, and desktop checks were not rerun for this batch. Screenshots remain to be captured against docs/user/images/shot-list.md.

2026-11-15, visual workbench implementation, Windows. Node 24.21.0 was used for frontend validation attempts; Rust 1.95.0 was initialized successfully.

Passed: cargo fmt --manifest-path src-tauri/Cargo.toml --check; cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings; cargo test --manifest-path src-tauri/Cargo.toml (one native unit test). Updated feature source and design/architecture documentation were formatted with Prettier. Independent source review found no actionable issues.

Frontend validation is blocked by dependency installation. npm 10 repeatedly crashed in peer resolution (edgesOut); npm 11 installation encountered repeated TAR_ENTRY_ERROR missing paths. A repair reported success, but lint, tests and build could not load missing dependency files. TypeScript found two unsupported test-query options, which were removed; the subsequent dependency repair failed before checks could rerun. The generated npm lockfile has not been validated with a successful clean install. The generated Cargo lockfile was exercised by the passing native checks.

Frontend tests, final typecheck, lint, build, browser visual QA and native window interaction smoke tests remain outstanding. The desktop test scenario was updated but not executed. No feature commit was created because required validation did not pass. The damaged dependency backup, where present, is under .cache/failed-node-modules.

2026-11-15, component marking tool and .pcbre persistence, Windows.

Passed: npm run check; npm run lint; npm test (87+ vitest tests across geometry, refdes, color, view, pointerController, the placement store including autosave single-flight and data-loss guards, the bridge, and panel component tests); npm run build; cargo fmt --manifest-path src-tauri/Cargo.toml --check; cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings; cargo test --manifest-path src-tauri/Cargo.toml (35 tests across schema, container, assets, and commands, including dedup, garbage collection, atomic replace, and corrupt-container handling).

Canvas painting and desktop-only flows (pickers, project file IO, save/reload) are covered by a manual smoke checklist; jsdom cannot verify rendering or native IPC, so real-desktop rendering and dialogs remain unverified by automated tests. The wdio desktop suite stays optional and was not part of this record.

2026-11-15, component image browsing and clipboard paste, Windows (Node 24.21.0, Rust 1.95.0).

Passed: npm run check; npm run lint; npm run build; cargo fmt --manifest-path src-tauri/Cargo.toml --check; cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings; cargo test --manifest-path src-tauri/Cargo.toml (50 tests). Targeted frontend validation passed 23 tests across the properties panel and project bridge; targeted Rust validation passed both clipboard tests, including bounds, deduplication, and component-image persistence. Independent review found no actionable issues.

Earlier parallel npm test runs timed out in the command-palette test in src/workbench/App.test.tsx at 5000 ms. The isolated App test file then passed all 9 tests, and npm test -- --no-file-parallelism passed all 357 tests across 23 files. Actual OS clipboard access, native image picker interaction, and narrow desktop layout have not been exercised.

The feature-only patch could not be applied to the Git index because it overlaps pre-existing uncommitted changes. A three-way reconstruction also conflicts and would need adaptation against the older committed interfaces; current working-tree validation does not validate that reconstruction. No local commit was created, and unrelated changes were preserved.

2026-11-15, project management, board transforms, and HTML export batch — documentation gate note. The documentation pass ran no checks and records no results; the recorded validation evidence remains the authority for this batch. Desktop-only flows without a recorded smoke run: standalone HTML export (token inlining, atomic replace, opening the file in a browser), export copy, project delete and its recents cleanup, recent-project reopen with unsaved changes, canvas rendering under crop/rotation/flip/scale, and the Projects tab actions behind native dialogs. The exported report's mouse-only board tabs are a documented accessibility limitation.

2026-11-15, tab-local navigation and inspector layout, Windows.

Explorer/Search and the primary sidebar now belong to Projects, Board mapping retains its own properties inspector, and the global Inspector is removed. The title-bar Settings gear opens the existing in-app autosave dialog. Projects and Board mapping hosts explicitly stretch their content to the available workspace height.

Passed: npm run check; npm run lint; npm run build; 40 targeted frontend tests; all 364 frontend tests across 23 files via node node_modules/vitest/vitest.mjs run --no-file-parallelism; cargo fmt --manifest-path src-tauri/Cargo.toml --check; cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings. Independent review found no actionable issues and independently passed all 11 App tests.

Native validation is blocked: cargo test --manifest-path src-tauri/Cargo.toml passed 51 tests and failed commands::tests::delete_clears_state_even_when_staging_cannot_be_cleared at src-tauri/src/commands.rs:512. The test expects clear_staging(&staging).is_err() for a path beneath a plain file, but it returns no error on this Windows host; an isolated rerun also failed. This UI change does not modify native code.

Actual rendered geometry, resizing, and narrow-layout overflow remain unverified because the running desktop app was minimized and could not be captured. WDIO scope and geometry checks were updated but not run. No local feature commit was created: required native validation fails, and the feature overlaps pre-existing uncommitted work. Unrelated changes were preserved.
