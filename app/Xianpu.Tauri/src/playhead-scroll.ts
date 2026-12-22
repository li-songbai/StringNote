export interface PlayheadScrollBounds {
  top: number;
  bottom: number;
}

export interface PlayheadScrollInput {
  /** Current scrollTop of the vertical scroll container (<main>). */
  scrollTop: number;
  /** Visible height of the vertical scroll container (clientHeight). */
  viewportHeight: number;
  /** Total scrollable content height (scrollHeight). */
  scrollHeight: number;
  /** Top edge of the active playhead row relative to the scroll container's content origin (px). */
  rowTop: number;
  /** Height of the active playhead row (px). */
  rowHeight: number;
  /** Optional vertical span of the active A–B loop relative to the scroll container's content origin (px). */
  loopBounds?: PlayheadScrollBounds | null;
}

const LOOP_VISIBILITY_MARGIN_PX = 12;
const SCROLL_DEADBAND_PX = 8;

/**
 * Computes the vertical scrollTop that keeps the active playhead row anchored
 * around the 2nd visible row (leaving ~1 row of played context above and maximum
 * sight-reading lookahead below), while:
 * - clamping naturally at the top (row 1) and bottom (final rows),
 * - capping headroom at 28% on short/landscape viewports so the next row stays visible,
 * - staying stationary when an entire A–B loop already fits comfortably on screen.
 */
export function computePlayheadScrollTop(input: PlayheadScrollInput): number | null {
  const { scrollTop, viewportHeight, scrollHeight, rowTop, rowHeight, loopBounds } = input;
  const maxScroll = Math.max(0, scrollHeight - viewportHeight);
  if (
    maxScroll <= 2 ||
    viewportHeight <= 0 ||
    rowHeight <= 0 ||
    !Number.isFinite(rowTop) ||
    !Number.isFinite(scrollTop)
  ) {
    return null;
  }

  if (loopBounds && loopBounds.bottom > loopBounds.top) {
    const loopHeight = loopBounds.bottom - loopBounds.top;
    const loopFits = loopHeight <= Math.max(0, viewportHeight - LOOP_VISIBILITY_MARGIN_PX * 2);
    const loopVisible =
      loopBounds.top >= scrollTop + LOOP_VISIBILITY_MARGIN_PX &&
      loopBounds.bottom <= scrollTop + viewportHeight - LOOP_VISIBILITY_MARGIN_PX;
    if (loopFits && loopVisible) {
      return null;
    }
  }

  const maxHeadroomForRow = Math.max(12, viewportHeight - rowHeight - 24);
  const headroom = Math.max(12, Math.min(rowHeight * 1.05, viewportHeight * 0.28, maxHeadroomForRow));
  const target = Math.max(0, Math.min(maxScroll, Math.round(rowTop - headroom)));
  if (Math.abs(target - scrollTop) < SCROLL_DEADBAND_PX) {
    return null;
  }
  return target;
}

/**
 * Scrolls the enclosing vertical scroll container (<main>) smoothly so the active
 * playhead element sits at the 2nd-row lookahead anchor.
 */
export function scrollPlayheadElementToAnchor(
  element: HTMLElement,
  loopBounds?: PlayheadScrollBounds | null,
): void {
  const scroller = element.closest("main");
  if (!scroller) {
    element.scrollIntoView({ block: "nearest", inline: "nearest" });
    return;
  }
  const scrollerRect = scroller.getBoundingClientRect();
  const rowRect = element.getBoundingClientRect();
  const rowTop = rowRect.top - scrollerRect.top + scroller.scrollTop;
  const target = computePlayheadScrollTop({
    scrollTop: scroller.scrollTop,
    viewportHeight: scroller.clientHeight,
    scrollHeight: scroller.scrollHeight,
    rowTop,
    rowHeight: rowRect.height,
    loopBounds,
  });
  if (target !== null) {
    scroller.scrollTo({ top: target, behavior: "smooth" });
  }
}
