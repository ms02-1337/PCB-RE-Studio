export const COPPER_BORDER = "#000000";
export const HOVER_BORDER = "#ffffff";
export const SELECTED_BORDER = "#ffcd11";
export const COPPER_BORDER_PX = 1;
export const SELECTED_BORDER_PX = 2;

/** Via borders follow only the outer circumference; never outline the drill. */
export function drawViaBorder(
  ctx: CanvasRenderingContext2D,
  via: { x: number; y: number; diameter: number; drill: number },
  scale: number,
  selected = false,
  hovered = false,
) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(via.x, via.y, via.diameter / 2, 0, Math.PI * 2);
  ctx.strokeStyle = selected
    ? SELECTED_BORDER
    : hovered
      ? HOVER_BORDER
      : COPPER_BORDER;
  // Keep the net-colored annulus visible even when the ring is sub-pixel thin.
  ctx.lineWidth = Math.min(
    (selected ? SELECTED_BORDER_PX : COPPER_BORDER_PX) / scale,
    (via.diameter - via.drill) / 2,
  );
  ctx.setLineDash([]);
  ctx.stroke();
  ctx.restore();
}
