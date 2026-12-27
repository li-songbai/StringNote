export type ReadingMode = "reflow" | "original";

export const READING_MODE_STORAGE_KEY = "stringnote.readingMode";
export const MIN_REFLOW_WIDTH = 320;
export const MAX_REFLOW_WIDTH = 640;

export function readReadingMode(defaultMode: ReadingMode): ReadingMode {
  try {
    const saved = localStorage.getItem(READING_MODE_STORAGE_KEY);
    if (saved === "reflow" || saved === "original") return saved;
  } catch { /* ignore storage errors */ }
  return defaultMode;
}

export function saveReadingMode(mode: ReadingMode): void {
  try {
    localStorage.setItem(READING_MODE_STORAGE_KEY, mode);
  } catch { /* ignore storage errors */ }
}

/**
 * Resolves the screen-reflow logical paper width in CSS pixels (UX-17).
 * Returns undefined when Original 840px layout or A4 pagination is active,
 * guaranteeing that static A4 / PNG / PDF exports remain unaffected.
 */
export function resolveScreenReflowWidth({
  readingMode,
  viewportWidth,
  a4,
}: {
  readingMode: ReadingMode;
  viewportWidth: number;
  a4: boolean;
}): number | undefined {
  if (a4 || readingMode !== "reflow" || !Number.isFinite(viewportWidth) || viewportWidth <= 0) {
    return undefined;
  }
  const quantized = Math.floor(Math.max(MIN_REFLOW_WIDTH, viewportWidth - 4) / 8) * 8;
  return Math.max(MIN_REFLOW_WIDTH, Math.min(MAX_REFLOW_WIDTH, quantized));
}
