[← Previous: Working with nets](nets.md) · [User guide](README.md) · [Next: Exporting your work](exporting.md)

# Checking your work

Reverse engineering always leaves loose ends. The **Issues browser** collects everything unfinished or inconsistent into one place, so you can work through it before exporting.

## Opening the browser

Click the **Issues** button beside the save badge in the tab row. A centered, scrollable browser opens over the workspace.

<!-- TODO(capture): the Issues browser open with mixed categories — a component issue expanded, trace issues, and unfinished work. -->

![The project issues browser](images/issues-browser.png)

## Categories

Issues are grouped into expandable cards, each showing its count and a textual severity:

- **Component issues** — problems with component markings (for example duplicate reference designators, which also block saving).
- **Trace issues** — copper problems such as open trace ends.
- **Electrical conflicts** — invalid electrical data, like conflicting net assignments.
- **Unfinished work** — reverse engineering that is known to be incomplete: unrouted connections, unassigned nets, unidentified parts. These are normal in a working project, not errors.

Filter the list by PCB and by severity to focus on one board or the serious items first. Filters and expansion are remembered for the session only.

## Jumping to an issue

Each issue has a **Show on canvas** action that:

1. Closes the browser,
2. activates the affected PCB and layer,
3. selects the object, and
4. frames its location with a marker — a yellow outline around the component, or an exact ring on the offending pad or trace endpoint.

The marker keeps a constant on-screen size at any zoom and works even while photographs are hidden or the view is flipped. **Escape** or clicking away clears it.

<!-- TODO(capture): the canvas after "Show on canvas" — a component framed by the yellow reveal outline. -->

![An issue revealed on the canvas](images/issue-reveal.png)

## Diagnostics vs. real errors

Distinguish two kinds of messages:

- **Diagnostics** (this chapter) are derived live from your committed data; they guide the remaining work and never block saving on their own.
- **Invalid data** — things like duplicate references — appears both here and in the save badge (_Save blocked_) because the project cannot be written until fixed.

---

[← Previous: Working with nets](nets.md) · [User guide](README.md) · [Next: Exporting your work](exporting.md)
