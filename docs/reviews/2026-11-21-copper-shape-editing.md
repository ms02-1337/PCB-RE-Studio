# Copper drawing previews and shape editing

## Plan

Show an in-progress trace as a thin dashed centerline plus a translucent full-width band, preserving round caps/joins, free angles, snapping and the actual committed width. Make selected trace/zone corners visible with contrasting constant-screen-size handles that follow the live draft. Midpoint handles insert a new bend/corner only when dragged. Existing corners and segment handles take priority over body/group movement and overlapping objects; polygon edges remain selectable near their boundary.

Keep pointer drafts outside the document, commit one edit on release through the existing electrical reconciliation, preserve locked geometry, snap trace vertices with Shift bypass, reject crossing zone edges and stale edits, and support cancel/undo/redo. Polygon means Visual Editor copper zones. No schema/native changes. Preserve pre-existing changes in VisualCanvas and design guidance.

Owned scope: CopperEditor and a small handle geometry/render helper, VisualCanvas event routing, targeted editor/canvas tests, copper user guidance, design guidance and this review. Validate drawing operations, real canvas routing (including repeated zone drags, midpoint insertion, zoom/view flips, locks/cancel/undo and electrical snapping), existing copper tests, full frontend/type/lint/build/check-agents and native required checks. Review the diff and fix actionable findings. The user's explicit instruction overrides the repository's usual commit step: do not stage or commit.

## Implementation and review

Added the dashed centerline/translucent width band for every in-progress trace segment. The actual draft width, free-angle vertices and committed rendering remain unchanged. Added a shared handle helper with dark-filled/yellow-outlined square vertices, round midpoint insertions, nearest vertex priority and screen-sized drawing/hit tolerances. Short screen segments omit midpoint handles to avoid crowding; existing corners always remain visible.

Handles now render above all copper and follow the same geometry release commits, including shared unlocked trace joints. Canvas routing prioritizes handles over multi-selection movement for traces and zones, including the polygon's closing edge and points just outside its footprint; hover announces move/crosshair. Selecting a path exposes concise inspector guidance. Drafts stay outside the store; release uses existing contact/net reconciliation and one history entry. Locked neighbors stay fixed, invalid crossing polygons are rejected, stale revisions cancel the drag, and clicks/jitter on a midpoint never insert a bend through incidental snapping.

Self-review checked preview/commit consistency, trace endpoint anchors, electrical seeds and conflict cancellation, repeated/closed trace joints, zone closing-edge insertion, round caps/joins, selection and lock semantics, pointer-up authority and view transforms. Only four event-routing hunks were added to the pre-existing VisualCanvas edits; design gained one standalone paragraph. The user's no-commit instruction is respected: no Git staging or commits.

## Validation

42 focused tests passed across five copper/trace/canvas suites, including 19 new tests. After restricting inspector guidance to Select mode, all 19 new tests and TypeScript/affected-file lint passed again. The full serial frontend run passed 1,058 tests across 76 files. Native formatting, clippy with warnings denied and all 118 active tests passed; one child-process audit helper is intentionally ignored. TypeScript, full lint, production build, check-agents and whitespace checks passed. The build retains its existing 500 kB chunk advisory.

A reverse-hunk comparison confirmed the pre-existing canvas and design contents are exactly preserved. Git HEAD is unchanged and the index remains empty. No unresolved review findings. Tests use synthetic documents and canvas drawing-operation recording rather than browser raster output; no private project or live application was modified.
