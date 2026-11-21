# Free-angle trace drawing

## Plan

Remove the Visual Editor's automatic horizontal/vertical/45-degree trace projection from both pointer previews and placed vertices. Retire the 45-degree inspector/default controls and ignore the obsolete local preference, so existing installations get free-angle drawing immediately. Preserve trace width, via dimensions, pad/via/trace snapping, Shift's snapping bypass, electrical reconciliation, one-edit undo and the project format.

Owned scope: CopperEditor and defaults/settings code and affected tests; new regression coverage for non-45-degree multi-segment preview/commit, legacy stored preferences, snapping and undo; copper/photo user guidance, ADR 0009, design guidance and this review. Preserve unrelated dirty files, partially stage design guidance, review the diff, run required repository checks and commit locally on the current branch.

Acceptance: an arbitrary-angle preview endpoint and its committed vertex agree; legacy route45=true cannot re-enable constraints; retired controls no longer promise constrained routing; dimensional defaults still round-trip and apply; snapping remains available and Shift permits exact free points. No native or schema changes.

## Implementation and review

Removed the duplicated angular projection in CopperEditor.down and move, so both now consume their existing snapping result directly. Removed the angle state, inspector checkbox, settings checkbox and local-default field. Existing saved JSON may contain route45=true; the dimensional loader deliberately ignores that obsolete field, without rewriting project geometry or schema. Dimensional defaults continue to round-trip and apply mid-session.

Self-review verified preview/commit consistency, Shift behavior, magnetic via/trace/pad target paths, existing contact/net reconciliation, undo/redo and removal of obsolete UI promises. The new tests seed the old enabled preference and cover two non-45-degree segments, both Shift states, via snapping/bypass, one-edit undo/redo and dimensional UI defaults. Updated copper/photo guidance, design and ADR 0009. ADR 0009 had a pre-existing non-UTF-8 header; the new ASCII paragraph was inserted while preserving its existing bytes.

## Validation

Passed npm run check, npm run lint, npm run build, node scripts/check-agents.mjs and git diff --check. The full serial frontend run passed 1,021 tests across 72 files. Native formatting, clippy with warnings denied and cargo test passed: 117 active tests, with one child-process helper intentionally ignored.

An isolated checkout of the staged index passed strict TypeScript and all 27 focused tests across the angle, copper-editor and defaults suites. All 11 staged files matched that checkout, including the original ADR encoding. Self-review found no remaining actionable issues. Tests use synthetic documents; no private project or live app was modified.
