export type ScorePaint = Pick<CanvasRenderingContext2D,
  "fillStyle" | "strokeStyle" | "lineWidth" | "font" | "textAlign" |
  "fillRect" | "fillText" | "measureText" | "beginPath" | "moveTo" | "lineTo" |
  "quadraticCurveTo" | "arc" | "rect" | "fill" | "stroke" | "clip" |
  "save" | "restore" | "translate"> & Partial<Pick<CanvasRenderingContext2D, "roundRect" | "scale">>;

export function fillRoundedRect(ctx: ScorePaint, x: number, y: number, width: number, height: number, radius: number) {
  if (width <= 0 || height <= 0) return;
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  if (r > 0 && typeof ctx.roundRect === "function") {
    ctx.beginPath();
    ctx.roundRect(x, y, width, height, r);
    ctx.fill();
    return;
  }
  ctx.fillRect(x, y, width, height);
}
