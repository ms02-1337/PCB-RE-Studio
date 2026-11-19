# Native development linker recovery

## Plan

The normal Windows development build fails with LNK2019/LNK1120 for anonymous LLVM symbols referenced from optimized Rust object files. The previous image-preparation validation succeeded with command-local CARGO_INCREMENTAL=0, but that workaround was not persisted, leaving normal desktop development affected.

Reproduce the ordinary build, then disable incremental compilation in the repository's development Cargo profile while retaining image-code optimization. Verify that ordinary cargo build succeeds without an environment override, including a second build, and run the required native checks. Document the rebuild tradeoff. Do not change global Rust settings, dependencies, application code, project data, or the unrelated workspace edits. No running app is to be closed.

Owned files: src-tauri/Cargo.toml, README.md, and this record. Acceptance: the normal native binary links successfully without CARGO_INCREMENTAL=0, existing optimization overrides remain, and validation passes. Review and commit only these files on the current branch.

## Implementation and review

Reproduced the user's exact two missing anonymous LLVM symbols in core::slice::copy_within with an ordinary cargo build on Rust 1.95.0/MSVC. The same build succeeds when incremental compilation is disabled. This isolates the observed failure to the incremental build path; it does not establish the underlying compiler defect.

Added incremental = false to profile.dev in Cargo.toml, preserving the optimized application/image dependency overrides. The development build now uses the configuration previously verified through a temporary CARGO_INCREMENTAL=0 override. README documents the slower Rust rebuild tradeoff. No source-code, dependency, global-toolchain, release-profile or application-data changes were made, and no app process was closed.

Self-review checked profile scope, unchanged optimization overrides, and the three-file change scope. No synthetic test was added for a configuration assignment: ordinary native builds and existing tests verify the relevant behavior directly.

## Validation

The initial ordinary build failed with LNK2019/LNK1120, matching the reported symbols. After the profile change, two ordinary cargo build --manifest-path src-tauri/Cargo.toml invocations passed with no CARGO_INCREMENTAL environment variable (explicitly checked). The first waited for another active Cargo artifact lock; the repeat completed in 1.82 s. Native formatting, Clippy with -D warnings, and cargo test passed without an environment override: 117 tests passed, with one ignored child-process helper.

Frontend type checking, lint, production build and scripts/check-agents.mjs passed. The first frontend test attempt passed 598 tests but failed to start 26 worker processes due to worker-response timeouts during parallel validation; that run is not counted as a passing suite. After native validation finished, npm test -- --maxWorkers=2 passed all 934 tests in 64 files, without skipped tests or changed assertions. Existing JSDOM canvas warnings remain nonfatal.
