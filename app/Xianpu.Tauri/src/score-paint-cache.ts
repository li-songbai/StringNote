/**
 * B2 Score Layout & Canvas Paint Cache Helpers.
 *
 * - Per-`(CanvasRenderingContext2D, font)` bounded glyph/short-string width cache
 *   that auto-invalidates when `measureText` is swapped or `document.fonts` updates.
 * - Pure vertical dirty-band calculation for incremental Canvas 2D repaints
 *   (strictly falling back to full `drawScore` on any structural/size/palette change).
 */

interface ContextWidthCacheEntry {
  measureFn: CanvasRenderingContext2D["measureText"];
  fontStatus: string;
  fontSize: number;
  byFont: Map<string, Map<string, number>>;
}

const MAX_FONT_WIDTH_ENTRIES = 2048;
const MAX_CACHED_TEXT_LENGTH = 8;
const contextWidthCaches = new WeakMap<CanvasRenderingContext2D, ContextWidthCacheEntry>();

export function measureTextCached(context: CanvasRenderingContext2D, text: string): number {
  return measureCurrentFont(context)(text);
}

// Use only inside a synchronous pass with an unchanged font. Avoid querying
// document.fonts and serializing context.font for every glyph and prefix.
export function measureCurrentFont(context: CanvasRenderingContext2D) {
  const fonts = typeof document !== "undefined" ? document.fonts : undefined;
  const fontStatus = fonts ? fonts.status : "";
  const fontSize = fonts ? fonts.size : 0;
  let entry = contextWidthCaches.get(context);
  if (!entry || entry.measureFn !== context.measureText || entry.fontStatus !== fontStatus || entry.fontSize !== fontSize) {
    entry = { measureFn: context.measureText, fontStatus, fontSize, byFont: new Map() };
    contextWidthCaches.set(context, entry);
  }
  const font = context.font;
  let fontMap = entry.byFont.get(font);
  if (!fontMap) {
    fontMap = new Map();
    entry.byFont.set(font, fontMap);
  }
  const widths = fontMap;
  return (text: string): number => {
    if (!text) return 0;
    if (text.length > MAX_CACHED_TEXT_LENGTH) return context.measureText(text).width;
    const cached = widths.get(text);
    if (cached !== undefined) return cached;
    const width = context.measureText(text).width;
    if (widths.size < MAX_FONT_WIDTH_ENTRIES) widths.set(text, width);
    return width;
  };
}

export interface PaintTrackedBlock {
  height: number;
  paintKey?: string;
}

export type DirtyBandResult =
  | { kind: "none" }
  | { kind: "full" }
  | { kind: "band"; top: number; bottom: number };

const DIRTY_SAFETY_PAD = 14;
const FULL_REPAINT_RATIO = 0.45;

export function computeDirtyBand(
  prevBlocks: readonly PaintTrackedBlock[],
  nextBlocks: readonly PaintTrackedBlock[],
  startTop: number,
  totalHeight: number,
): DirtyBandResult {
  let prevTop = startTop;
  let nextTop = startTop;
  const prevPlaced = prevBlocks.map((block) => {
    const top = prevTop;
    prevTop += block.height;
    return { top, height: block.height, paintKey: block.paintKey };
  });
  const nextPlaced = nextBlocks.map((block) => {
    const top = nextTop;
    nextTop += block.height;
    return { top, height: block.height, paintKey: block.paintKey };
  });

  const maxLen = Math.max(prevPlaced.length, nextPlaced.length);
  let dirtyTop = Infinity;
  let dirtyBottom = -Infinity;

  for (let i = 0; i < maxLen; i += 1) {
    const a = prevPlaced[i];
    const b = nextPlaced[i];
    const same =
      a !== undefined &&
      b !== undefined &&
      a.paintKey !== undefined &&
      a.paintKey === b.paintKey &&
      a.top === b.top &&
      a.height === b.height;
    if (!same) {
      if (a) {
        dirtyTop = Math.min(dirtyTop, a.top);
        dirtyBottom = Math.max(dirtyBottom, a.top + a.height);
      }
      if (b) {
        dirtyTop = Math.min(dirtyTop, b.top);
        dirtyBottom = Math.max(dirtyBottom, b.top + b.height);
      }
    }
  }

  if (dirtyTop === Infinity) return { kind: "none" };
  const top = Math.max(0, Math.floor(dirtyTop - DIRTY_SAFETY_PAD));
  const bottom = Math.min(totalHeight, Math.ceil(dirtyBottom + DIRTY_SAFETY_PAD));
  if (bottom - top >= totalHeight * FULL_REPAINT_RATIO) return { kind: "full" };
  return { kind: "band", top, bottom };
}

export function placedGroupPaintKey(
  children: readonly { x: number; y: number; width: number; block: PaintTrackedBlock }[],
  divider: boolean,
): string | undefined {
  const parts: string[] = [divider ? "d1" : "d0"];
  for (const child of children) {
    if (!child.block.paintKey) return undefined;
    parts.push(`${child.x}:${child.y}:${child.width}:${child.block.paintKey}`);
  }
  return parts.join("|");
}

export interface IncrementalPaintBlock<TPalette = { paper: string; muted: string }> extends PaintTrackedBlock {
  draw(context: CanvasRenderingContext2D, y: number, palette?: TPalette): void;
}

export function drawScoreWithIncrementalFallback<
  TPalette extends { paper: string; muted: string },
  TLayout extends {
    paperWidth: number;
    margin: number;
    isReflow: boolean;
    continuousHeight: number;
    title: string;
    _cache?: { lyricEnvKey: string; tabEnvKey: string };
    blocks: readonly IncrementalPaintBlock<TPalette>[];
    pages: readonly (readonly IncrementalPaintBlock<TPalette>[])[];
  },
>(params: {
  canvas: HTMLCanvasElement;
  layout: TLayout;
  previous: { layout: TLayout; page: number | undefined; isDark: boolean } | null;
  pageIndex: number | undefined;
  scale: number;
  a4Height: number;
  continuousTop: number;
  palette: TPalette;
  isDark: boolean;
  typeface: string;
  drawFull: () => void;
}): "none" | "band" | "full" {
  const { canvas, layout, previous, pageIndex, scale, a4Height, continuousTop, palette, isDark, typeface, drawFull } = params;
  if (previous && previous.layout.title !== layout.title) canvas.setAttribute("aria-label", layout.title);
  const height = pageIndex === undefined ? layout.continuousHeight : a4Height;
  const resolvedScale = height * scale > 16384 && layout.isReflow && pageIndex === undefined
    ? Math.max(1, Math.floor((16384 / height) * 100) / 100) : scale;
  return runIncrementalCanvasPaint({
    canvas, paperWidth: layout.paperWidth, height, scale: resolvedScale, palette, typeface, pageIndex,
    pageCount: layout.pages.length,
    prevPaperWidth: previous?.layout.paperWidth ?? -1,
    prevHeight: previous ? (previous.page === undefined ? previous.layout.continuousHeight : a4Height) : -1,
    sameContext: Boolean(previous && previous.page === pageIndex && previous.isDark === isDark
      && previous.layout._cache?.lyricEnvKey === layout._cache?.lyricEnvKey
      && previous.layout._cache?.tabEnvKey === layout._cache?.tabEnvKey
      && (pageIndex === undefined || previous.layout.pages.length === layout.pages.length)),
    startTop: pageIndex === undefined ? continuousTop : layout.margin,
    prevBlocks: previous ? (pageIndex === undefined ? previous.layout.blocks : previous.layout.pages[pageIndex]) : [],
    nextBlocks: pageIndex === undefined ? layout.blocks : layout.pages[pageIndex],
    drawFull,
  });
}

export function runIncrementalCanvasPaint<TPalette extends { paper: string; muted: string }>(params: {
  canvas: HTMLCanvasElement;
  paperWidth: number;
  height: number;
  prevPaperWidth: number;
  prevHeight: number;
  sameContext: boolean;
  scale: number;
  startTop: number;
  prevBlocks: readonly PaintTrackedBlock[];
  nextBlocks: readonly IncrementalPaintBlock<TPalette>[];
  pageIndex: number | undefined;
  pageCount: number;
  palette: TPalette;
  typeface: string;
  drawFull: () => void;
}): "none" | "band" | "full" {
  const {
    canvas, paperWidth, height, prevPaperWidth, prevHeight, sameContext, scale,
    startTop, prevBlocks, nextBlocks, pageIndex, pageCount, palette, typeface, drawFull,
  } = params;
  const targetW = Math.round(paperWidth * scale);
  const targetH = Math.round(height * scale);
  if (!sameContext || prevPaperWidth !== paperWidth || prevHeight !== height || canvas.width !== targetW || canvas.height !== targetH) {
    drawFull();
    return "full";
  }
  const dirty = computeDirtyBand(prevBlocks, nextBlocks, startTop, height);
  if (dirty.kind === "none") return "none";
  const context = dirty.kind === "band" ? canvas.getContext("2d") : null;
  if (dirty.kind === "full" || !context) {
    drawFull();
    return "full";
  }
  context.save();
  context.setTransform(scale, 0, 0, scale, 0, 0);
  context.beginPath();
  context.rect(0, dirty.top, paperWidth, dirty.bottom - dirty.top);
  context.clip();
  context.fillStyle = palette.paper;
  context.fillRect(0, dirty.top, paperWidth, dirty.bottom - dirty.top);
  let top = startTop;
  for (const block of nextBlocks) {
    if (top + block.height + 16 >= dirty.top && top - 16 <= dirty.bottom) {
      block.draw(context, top, palette);
    }
    top += block.height;
  }
  if (pageIndex !== undefined && dirty.bottom >= height - 36) {
    context.fillStyle = palette.muted;
    context.font = `11.5px ${typeface}`;
    context.textAlign = "center";
    context.fillText(`${pageIndex + 1} / ${pageCount}`, paperWidth / 2, height - 17);
  }
  context.restore();
  return "band";
}

