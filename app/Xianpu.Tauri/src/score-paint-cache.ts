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

export interface PaintBand {
  top: number;
  bottom: number;
}

export type DirtyBandResult =
  | { kind: "none" }
  | { kind: "full" }
  | { kind: "band"; top: number; bottom: number };

const DIRTY_SAFETY_PAD = 14;
const FULL_REPAINT_RATIO = 0.45;
const HEADROOM_STEP = 512;
const HEADROOM_MIN_PAD = 256;
const HEADROOM_MAX_EXCESS = 1536;

export function resolveHeadroomCanvasHeight(height: number, scale: number, maxBackingPx = 16384): number {
  const targetH = Math.round(height * scale);
  const bucketH = Math.ceil((height + HEADROOM_MIN_PAD) / HEADROOM_STEP) * HEADROOM_STEP * scale;
  return Math.min(maxBackingPx, Math.max(targetH, Math.round(bucketH)));
}

function placeBlocks(blocks: readonly PaintTrackedBlock[], startTop: number) {
  let top = startTop;
  return blocks.map((block) => {
    const y = top;
    top += block.height;
    return { top: y, height: block.height, paintKey: block.paintKey };
  });
}

export function mergePaintBands(existing: readonly PaintBand[], added: readonly PaintBand[], maxHeight: number): PaintBand[] {
  const items: PaintBand[] = [];
  for (const band of [...existing, ...added]) {
    const top = Math.max(0, Math.floor(band.top));
    const bottom = Math.min(Math.ceil(maxHeight), Math.ceil(band.bottom));
    if (bottom > top) items.push({ top, bottom });
  }
  items.sort((a, b) => a.top - b.top || a.bottom - b.bottom);
  const merged: PaintBand[] = [];
  for (const item of items) {
    const last = merged[merged.length - 1];
    if (last && item.top <= last.bottom) last.bottom = Math.max(last.bottom, item.bottom);
    else merged.push({ ...item });
  }
  return merged;
}

export function subtractPaintBand(
  bands: readonly PaintBand[],
  cut: PaintBand,
): { inside: PaintBand[]; remaining: PaintBand[] } {
  const inside: PaintBand[] = [];
  const remaining: PaintBand[] = [];
  for (const band of bands) {
    if (band.bottom <= cut.top || band.top >= cut.bottom) {
      remaining.push(band);
      continue;
    }
    if (band.top < cut.top) remaining.push({ top: band.top, bottom: cut.top });
    const hitTop = Math.max(band.top, cut.top);
    const hitBottom = Math.min(band.bottom, cut.bottom);
    if (hitBottom > hitTop) inside.push({ top: hitTop, bottom: hitBottom });
    if (band.bottom > cut.bottom) remaining.push({ top: cut.bottom, bottom: band.bottom });
  }
  return { inside, remaining };
}

export function computeDirtyLayoutRange(
  prevBlocks: readonly PaintTrackedBlock[],
  nextBlocks: readonly PaintTrackedBlock[],
  startTop: number,
  prevHeight: number,
  nextHeight: number,
): PaintBand | null {
  const prevPlaced = placeBlocks(prevBlocks, startTop);
  const nextPlaced = placeBlocks(nextBlocks, startTop);
  const maxHeight = Math.max(prevHeight, nextHeight);
  if (prevHeight !== nextHeight) {
    let prefix = 0;
    const minLen = Math.min(prevPlaced.length, nextPlaced.length);
    while (prefix < minLen) {
      const a = prevPlaced[prefix];
      const b = nextPlaced[prefix];
      if (!a.paintKey || a.paintKey !== b.paintKey || a.height !== b.height || a.top !== b.top) break;
      prefix += 1;
    }
    const prefixBottom = prefix > 0 ? prevPlaced[prefix - 1].top + prevPlaced[prefix - 1].height : 0;
    const top = prefix > 0 ? Math.max(0, Math.floor(prefixBottom - DIRTY_SAFETY_PAD)) : 0;
    return { top, bottom: Math.ceil(maxHeight) };
  }
  let dirtyTop = Infinity;
  let dirtyBottom = -Infinity;
  const maxLen = Math.max(prevPlaced.length, nextPlaced.length);
  for (let i = 0; i < maxLen; i += 1) {
    const a = prevPlaced[i];
    const b = nextPlaced[i];
    const same = a !== undefined && b !== undefined && a.paintKey !== undefined
      && a.paintKey === b.paintKey && a.top === b.top && a.height === b.height;
    if (!same) {
      if (a) { dirtyTop = Math.min(dirtyTop, a.top); dirtyBottom = Math.max(dirtyBottom, a.top + a.height); }
      if (b) { dirtyTop = Math.min(dirtyTop, b.top); dirtyBottom = Math.max(dirtyBottom, b.top + b.height); }
    }
  }
  if (dirtyTop === Infinity) return null;
  return {
    top: Math.max(0, Math.floor(dirtyTop - DIRTY_SAFETY_PAD)),
    bottom: Math.min(Math.ceil(maxHeight), Math.ceil(dirtyBottom + DIRTY_SAFETY_PAD)),
  };
}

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

export interface IncrementalPaintLayout<TPalette = { paper: string; muted: string }> {
  paperWidth: number;
  margin: number;
  isReflow: boolean;
  continuousHeight: number;
  title: string;
  _cache?: { lyricEnvKey: string; tabEnvKey: string };
  blocks: readonly IncrementalPaintBlock<TPalette>[];
  pages: readonly (readonly IncrementalPaintBlock<TPalette>[])[];
}

function resolveViewportPaintEnv<TPalette extends { paper: string; muted: string }, TLayout extends IncrementalPaintLayout<TPalette>>(
  layout: TLayout, previous: { layout: TLayout; page: number | undefined; isDark: boolean } | null,
  pageIndex: number | undefined, scale: number, a4Height: number, isDark: boolean, allowHeadroom: boolean,
) {
  const height = pageIndex === undefined ? layout.continuousHeight : a4Height;
  const resolvedScale = height * scale > 16384 && layout.isReflow && pageIndex === undefined
    ? Math.max(1, Math.floor((16384 / height) * 100) / 100) : scale;
  const prevHeight = previous ? (previous.page === undefined ? previous.layout.continuousHeight : a4Height) : -1;
  const prevScale = previous && prevHeight * scale > 16384 && previous.layout.isReflow && previous.page === undefined
    ? Math.max(1, Math.floor((16384 / prevHeight) * 100) / 100) : scale;
  const sameContext = Boolean(previous && previous.page === pageIndex && previous.isDark === isDark && prevScale === resolvedScale
    && previous.layout._cache?.lyricEnvKey === layout._cache?.lyricEnvKey
    && previous.layout._cache?.tabEnvKey === layout._cache?.tabEnvKey
    && (pageIndex === undefined || previous.layout.pages.length === layout.pages.length));
  const targetW = Math.round(layout.paperWidth * resolvedScale);
  const targetH = Math.round(height * resolvedScale);
  const useHeadroom = allowHeadroom && resolvedScale === scale && pageIndex === undefined && targetH < 16384;
  return { height, resolvedScale, prevHeight, sameContext, targetW, targetH, useHeadroom, fullBackingH: useHeadroom ? resolveHeadroomCanvasHeight(height, resolvedScale) : undefined };
}

export function drawScoreWithViewportIncremental<TPalette extends { paper: string; muted: string }, TLayout extends IncrementalPaintLayout<TPalette>>(params: {
  canvas: HTMLCanvasElement;
  layout: TLayout;
  previous: { layout: TLayout; page: number | undefined; isDark: boolean; pendingBands?: readonly PaintBand[] } | null;
  pageIndex: number | undefined;
  scale: number;
  a4Height: number;
  continuousTop: number;
  palette: TPalette;
  isDark: boolean;
  typeface: string;
  viewport?: PaintBand;
  allowHeadroom?: boolean;
  drawFull: (backingHeightPx?: number) => void;
}): { kind: "none" | "band" | "full"; pendingBands: PaintBand[] } {
  const { canvas, layout, previous, pageIndex, scale, a4Height, continuousTop, palette, isDark, typeface, viewport, allowHeadroom = false, drawFull } = params;
  if (previous && previous.layout.title !== layout.title) canvas.setAttribute("aria-label", layout.title);
  const env = resolveViewportPaintEnv(layout, previous, pageIndex, scale, a4Height, isDark, allowHeadroom);
  const heightFits = env.useHeadroom
    ? canvas.height >= env.targetH && canvas.height <= env.targetH + Math.round(HEADROOM_MAX_EXCESS * env.resolvedScale)
    : canvas.height === env.targetH && env.prevHeight === env.height;
  const startTop = pageIndex === undefined ? continuousTop : layout.margin;
  const prevBlocks = previous ? (pageIndex === undefined ? previous.layout.blocks : previous.layout.pages[pageIndex]) : [];
  const nextBlocks = pageIndex === undefined ? layout.blocks : layout.pages[pageIndex];

  if (!viewport) {
    const kind = runIncrementalCanvasPaint({
      canvas, paperWidth: layout.paperWidth, height: env.height, prevPaperWidth: previous?.layout.paperWidth ?? -1,
      prevHeight: env.prevHeight, sameContext: env.sameContext, scale: env.resolvedScale, startTop, prevBlocks, nextBlocks,
      pageIndex, pageCount: layout.pages.length, palette, typeface, allowHeadroom: env.useHeadroom, drawFull,
    });
    return { kind, pendingBands: [] };
  }
  const resetBacking = !env.sameContext || (previous?.layout.paperWidth ?? -1) !== layout.paperWidth || canvas.width !== env.targetW || !heightFits;
  if (resetBacking) {
    canvas.width = env.targetW;
    canvas.height = env.fullBackingH ?? env.targetH;
    canvas.setAttribute("aria-label", layout.title);
    const context = canvas.getContext("2d");
    if (!context) { drawFull(env.fullBackingH); return { kind: "full", pendingBands: [] }; }
    context.save();
    context.setTransform(env.resolvedScale, 0, 0, env.resolvedScale, 0, 0);
    context.fillStyle = palette.paper;
    context.fillRect(0, 0, layout.paperWidth, canvas.height / env.resolvedScale);
    context.restore();
    const { inside, remaining } = subtractPaintBand([{ top: 0, bottom: Math.ceil(env.height) }], viewport);
    paintCanvasBands({ context, paperWidth: layout.paperWidth, height: env.height, scale: env.resolvedScale, startTop, bands: inside, nextBlocks, pageIndex, pageCount: layout.pages.length, palette, typeface });
    return { kind: "full", pendingBands: remaining };
  }
  const newDirty = computeDirtyLayoutRange(prevBlocks, nextBlocks, startTop, env.prevHeight, env.height);
  const allDirty = mergePaintBands(previous?.pendingBands ?? [], newDirty ? [newDirty] : [], Math.max(env.prevHeight, env.height));
  if (!allDirty.length) return { kind: "none", pendingBands: [] };
  const context = canvas.getContext("2d");
  if (!context) { drawFull(env.fullBackingH); return { kind: "full", pendingBands: [] }; }
  const { inside, remaining } = subtractPaintBand(allDirty, viewport);
  paintCanvasBands({ context, paperWidth: layout.paperWidth, height: env.height, scale: env.resolvedScale, startTop, bands: inside, nextBlocks, pageIndex, pageCount: layout.pages.length, palette, typeface });
  return { kind: inside.length ? "band" : "none", pendingBands: remaining };
}

export function flushScoreViewportBands<TPalette extends { paper: string; muted: string }, TLayout extends IncrementalPaintLayout<TPalette>>(params: {
  canvas: HTMLCanvasElement;
  layout: TLayout;
  pageIndex: number | undefined;
  scale: number;
  a4Height: number;
  continuousTop: number;
  palette: TPalette;
  typeface: string;
  pendingBands: readonly PaintBand[];
  targetBand: PaintBand;
}): PaintBand[] {
  const { canvas, layout, pageIndex, scale, a4Height, continuousTop, palette, typeface, pendingBands, targetBand } = params;
  if (!pendingBands.length) return [];
  const context = canvas.getContext("2d");
  if (!context) return [];
  const height = pageIndex === undefined ? layout.continuousHeight : a4Height;
  const resolvedScale = height * scale > 16384 && layout.isReflow && pageIndex === undefined
    ? Math.max(1, Math.floor((16384 / height) * 100) / 100) : scale;
  const { inside, remaining } = subtractPaintBand(pendingBands, targetBand);
  if (inside.length) {
    paintCanvasBands({
      context, paperWidth: layout.paperWidth, height, scale: resolvedScale,
      startTop: pageIndex === undefined ? continuousTop : layout.margin,
      bands: inside, nextBlocks: pageIndex === undefined ? layout.blocks : layout.pages[pageIndex],
      pageIndex, pageCount: layout.pages.length, palette, typeface,
    });
  }
  return remaining;
}

export function drawScoreWithIncrementalFallback<TPalette extends { paper: string; muted: string }, TLayout extends IncrementalPaintLayout<TPalette>>(params: {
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
  allowHeadroom?: boolean;
  drawFull: (backingHeightPx?: number) => void;
}): "none" | "band" | "full" {
  return drawScoreWithViewportIncremental(params).kind;
}

function paintCanvasBands<TPalette extends { paper: string; muted: string }>(params: {
  context: CanvasRenderingContext2D;
  paperWidth: number;
  height: number;
  scale: number;
  startTop: number;
  bands: readonly PaintBand[];
  nextBlocks: readonly IncrementalPaintBlock<TPalette>[];
  pageIndex: number | undefined;
  pageCount: number;
  palette: TPalette;
  typeface: string;
}) {
  const { context, paperWidth, height, scale, startTop, bands, nextBlocks, pageIndex, pageCount, palette, typeface } = params;
  for (const { top, bottom } of bands) {
    if (bottom <= top) continue;
    context.save();
    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.beginPath();
    context.rect(0, top, paperWidth, bottom - top);
    context.clip();
    context.fillStyle = palette.paper;
    context.fillRect(0, top, paperWidth, bottom - top);
    let y = startTop;
    for (const block of nextBlocks) {
      if (y + block.height + 16 >= top && y - 16 <= bottom) block.draw(context, y, palette);
      y += block.height;
    }
    if (pageIndex !== undefined && bottom >= height - 36) {
      context.fillStyle = palette.muted;
      context.font = `11.5px ${typeface}`;
      context.textAlign = "center";
      context.fillText(`${pageIndex + 1} / ${pageCount}`, paperWidth / 2, height - 17);
    }
    context.restore();
  }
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
  allowHeadroom?: boolean;
  drawFull: (backingHeightPx?: number) => void;
}): "none" | "band" | "full" {
  const {
    canvas, paperWidth, height, prevPaperWidth, prevHeight, sameContext, scale,
    startTop, prevBlocks, nextBlocks, pageIndex, pageCount, palette, typeface, allowHeadroom = false, drawFull,
  } = params;
  const targetW = Math.round(paperWidth * scale);
  const targetH = Math.round(height * scale);
  const useHeadroom = allowHeadroom && pageIndex === undefined && targetH < 16384;
  const fullBackingH = useHeadroom ? resolveHeadroomCanvasHeight(height, scale) : undefined;
  const heightFits = useHeadroom
    ? canvas.height >= targetH && canvas.height <= targetH + Math.round(HEADROOM_MAX_EXCESS * scale)
    : canvas.height === targetH && prevHeight === height;
  if (!sameContext || prevPaperWidth !== paperWidth || canvas.width !== targetW || !heightFits) {
    drawFull(fullBackingH);
    return "full";
  }
  if (prevHeight !== height) {
    const range = computeDirtyLayoutRange(prevBlocks, nextBlocks, startTop, prevHeight, height);
    if (!range) return "none";
    const context = canvas.getContext("2d");
    if (!context || (!useHeadroom && range.bottom - range.top >= height * FULL_REPAINT_RATIO)) {
      drawFull(fullBackingH);
      return "full";
    }
    paintCanvasBands({ context, paperWidth, height, scale, startTop, bands: [range], nextBlocks, pageIndex, pageCount, palette, typeface });
    return "band";
  }
  const dirty = computeDirtyBand(prevBlocks, nextBlocks, startTop, height);
  if (dirty.kind === "none") return "none";
  if (dirty.kind === "full") {
    drawFull(fullBackingH);
    return "full";
  }
  const context = canvas.getContext("2d");
  if (!context) {
    drawFull(fullBackingH);
    return "full";
  }
  paintCanvasBands({ context, paperWidth, height, scale, startTop, bands: [{ top: dirty.top, bottom: dirty.bottom }], nextBlocks, pageIndex, pageCount, palette, typeface });
  return "band";
}

