import type { KFillMode, KGraphic } from "../../bridge/kicad";

/** Old snapshots used a boolean; their schematic exporter treated true as background. */
export function symbolFillMode(graphic: KGraphic): KFillMode {
  return graphic.fillMode ?? (graphic.fill ? "background" : "none");
}

export function symbolFillColor(graphic: KGraphic): string {
  const mode = symbolFillMode(graphic);
  return mode === "background"
    ? "var(--surface)"
    : mode === "outline"
      ? "currentColor"
      : "none";
}

/** Filled bodies must not cover internal strokes that precede them in a library. */
export function symbolGraphicsForRender(graphics: KGraphic[]): KGraphic[] {
  return [
    ...graphics.filter((g) => symbolFillMode(g) === "background"),
    ...graphics.filter((g) => symbolFillMode(g) !== "background"),
  ];
}
