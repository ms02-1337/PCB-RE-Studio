# Trace preview contrast

## Plan and research

The yellow draft line blends into copper/gold photographs. Research primary PCB manufacturers for common masks/finishes and W3C contrast guidance; choose a narrow overlay robust to light and dark surfaces, preserving physical-width preview, drawing geometry and prior uncommitted edits. This is a small rendering-only adjustment: own copperHandles.ts, the existing preview regression, user/design guidance and this review. Do not stage or commit, per the user's ongoing instruction.

JLCPCB lists green, purple, red, yellow, blue, white and black solder masks: https://jlcpcb.com/capabilities/pcb-capabilities . Eurocircuits lists HAL/HASL, ENIG and immersion silver finishes: https://www.eurocircuits.com/technical-guidelines/pcb-manufacturing-technology/which-surface-finish-fits-your-design/ . Their range includes both bright and dark surfaces; a single hue cannot be relied on to distinguish itself from every PCB photograph.

W3C's two-color indicator technique explains that two colors with at least 9:1 mutual contrast ensure one achieves at least 3:1 against any solid background: https://www.w3.org/WAI/WCAG22/Techniques/css/C40 . Applying that principle to a drawing overlay is a design inference, not a claim that the WCAG focus criterion directly certifies a photograph overlay. Pure white/black have 21:1 mutual contrast. Real photographs vary spatially and anti-aliasing affects edge pixels; do not claim guaranteed visibility for every image.

## Implementation and review

Use a white 1.5 CSS-px centerline over a black 3.5 CSS-px casing, creating a 1 CSS-px outline. Both use the same path, round caps/joins and 6/6 CSS-px dash pattern. The gap accounts for the wider round caps so the black casing remains dashed. Existing low-opacity yellow band alone retains physical trace width. One additional stroke reuses the same path; no bitmap, per-pixel inspection, store updates, schema or native changes. Extend the existing multi-zoom regression to verify colors, order, thickness, matching dashes, exact geometry and unchanged draft/commit behavior.

## Validation

Passed 41 focused tests across the preview, canvas shape editing, CopperEditor and free-angle suites, including the revised multi-zoom stroke assertions. Production build (including strict TypeScript), affected-file lint, check-agents and whitespace checks passed. The build retains the existing 500 kB chunk advisory. Self-review verified that only the draft centerline gained casing; width band, geometry, committed colors and handle rendering retain their prior behavior. These are drawing-operation tests, not a claim of real-photo raster verification. Git HEAD remains f6d8ba1e586e640ed18687d49493843afe1af544 and the index is empty; no staging or commits performed.
