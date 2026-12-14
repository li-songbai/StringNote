type PaperRect = Pick<DOMRect, "top" | "right" | "bottom" | "left">;

export function visiblePaperAnchor(anchor: PaperRect, ...clipBounds: (PaperRect | undefined)[]): PaperRect | undefined {
  const clipped = { top: anchor.top, right: anchor.right, bottom: anchor.bottom, left: anchor.left };
  for (const clip of clipBounds) {
    if (!clip) continue;
    clipped.top = Math.max(clipped.top, clip.top);
    clipped.right = Math.min(clipped.right, clip.right);
    clipped.bottom = Math.min(clipped.bottom, clip.bottom);
    clipped.left = Math.max(clipped.left, clip.left);
  }
  return clipped.left < clipped.right && clipped.top < clipped.bottom ? clipped : undefined;
}

export function paperPopupPosition(
  rect: Pick<DOMRect, "top" | "bottom" | "left">,
  viewport: { width: number; height: number },
  preferredHeight: number,
) {
  const top = Math.max(0, Math.min(rect.top, viewport.height));
  const bottom = Math.max(0, Math.min(rect.bottom, viewport.height));
  const below = viewport.height - bottom;
  const above = below < preferredHeight && top > below;
  return {
    above,
    maxHeight: Math.max(0, (above ? top : below) - 13),
    x: Math.max(8, Math.min(rect.left, viewport.width - 288)),
    y: above ? viewport.height - top + 5 : bottom + 5,
  };
}
