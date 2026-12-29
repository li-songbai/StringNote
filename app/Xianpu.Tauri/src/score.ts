import { projectLyricSlots } from "./score-hit-geometry";
import { layoutTabRows, tabKind, type TabSection } from "./tab";
import { drawChordDiagram, hasNonstandardChordTuning, selectedVoicing, type CustomPaletteChord, type Voicing, type Voicings } from "./chord-diagram";
import { fillRoundedRect, type ScorePaint } from "./score-paint";
import { lightScorePalette, type ScorePalette } from "./score-palette";
import { chordDegreeName } from "./harmony";
import { drawScoreWithIncrementalFallback, drawScoreWithViewportIncremental, flushScoreViewportBands, measureCurrentFont, measureTextCached, placedGroupPaintKey, type PaintBand } from "./score-paint-cache";

export interface Chord {
  Name: string;
  Position: number;
  BeforeChar: boolean;
  ShapeId?: string;
}

export interface Line {
  Text: string;
  AltLyrics: string[];
  Chords: Chord[];
  PartTitle?: string;
  RepeatCount?: number;
  IsReferenceLine?: boolean;
}

export interface Score {
  Title: string;
  Artist?: string;
  Category?: string;
  Favorite?: boolean;
  Bpm?: number;
  OriginalKey?: string;
  SelectedKey?: string;
  Capo?: string;
  Lines: Line[];
  TabSections: TabSection[];
  ShowTabSections?: boolean;
  ChordDisplayMode?: "name" | "diagram" | "first-diagram" | "degree";
  ShowChordGuide?: boolean;
  ColumnMode?: number;
  CustomChordPalette?: CustomPaletteChord[];
}

export const scorePaperWidth = 840;
const width = scorePaperWidth;
export const a4Height = 1188;
const margin = 44;
const continuousTop = 26;
const previewScale = 2;
const a4ContentHeight = a4Height - 2 * margin;
const typeface = '"Microsoft YaHei UI", "PingFang SC", sans-serif';
const lyricFont = `18px ${typeface}`;

type ScoreMetrics = {
  paperWidth: number;
  margin: number;
  contentWidth: number;
  lyricFont: string;
  chordFont: string;
  diagramCaptionFont: string;
  diagramFootprint: number;
  diagramUnit: number;
  stackedHalfCell: number;
  verseGutter: number;
  isReflow: boolean;
  tabZoom: number;
  tabMaxFragments: number;
};

const defaultMetrics: ScoreMetrics = {
  paperWidth: scorePaperWidth,
  margin,
  contentWidth: scorePaperWidth - 2 * margin,
  lyricFont,
  chordFont: `bold 14px ${typeface}`,
  diagramCaptionFont: `bold 10px ${typeface}`,
  diagramFootprint: 56,
  diagramUnit: 7,
  stackedHalfCell: 12.5,
  verseGutter: 26,
  isReflow: false,
  tabZoom: 1,
  tabMaxFragments: 4,
};

function resolveScoreMetrics(screenWidth?: number): ScoreMetrics {
  if (!screenWidth || !Number.isFinite(screenWidth)) return defaultMetrics;
  const paperWidth = Math.max(320, Math.min(640, Math.round(screenWidth)));
  const reflowMargin = paperWidth <= 440 ? 14 : 20;
  return {
    paperWidth,
    margin: reflowMargin,
    contentWidth: paperWidth - 2 * reflowMargin,
    lyricFont: `17px ${typeface}`,
    chordFont: `bold 15px ${typeface}`,
    diagramCaptionFont: `bold 11px ${typeface}`,
    diagramFootprint: 52,
    diagramUnit: 6.5,
    stackedHalfCell: 11.5,
    verseGutter: 22,
    isReflow: true,
    tabZoom: paperWidth <= 460 ? 1.25 : 1.2,
    tabMaxFragments: 2,
  };
}

type TextRun = { text: string; x: number; y: number; font: string; color: keyof ScorePalette };
type Block = {
  height: number;
  draw(context: ScorePaint, y: number, palette?: ScorePalette): void;
  paintKey?: string;
  group?: symbol;
  keepWithNext?: boolean;
  lineIndex?: number;
  children?: PlacedBlock[];
  lyricRow?: {
    verse?: number;
    left?: number;
    top: number;
    slots: { position: number; x: number; width: number }[];
    chords: { diagram?: boolean; index: number; x: number; width: number; y: number; height: number }[];
  };
  overview?: { line: number; index: number; name: string; x: number; width: number }[];
  tabSection?: number;
  boxes?: ReturnType<typeof layoutTabRows>[number]["boxes"];
};
type PlacedBlock = { block: Block; x: number; y: number; width: number };

type ScoreLayoutCache = {
  context: CanvasRenderingContext2D;
  lyricEnvKey: string;
  tabEnvKey: string;
  lines: Map<string, Block[]>;
  tabs: Map<string, Block[]>;
};

export interface ScoreLayoutStats {
  lyricHits: number;
  lyricMisses: number;
  tabHits: number;
  tabMisses: number;
}

export interface ScoreLayout {
  title: string;
  paperWidth: number;
  margin: number;
  isReflow: boolean;
  blocks: Block[];
  pages: Block[][];
  continuousHeight: number;
  fitsPng: boolean;
  /** Internal incremental layout reuse cache; not part of serialized or painted output. */
  _cache?: ScoreLayoutCache;
  /** Exact cache reuse counts for B2/B8 diagnostics; not part of serialized output. */
  _stats?: ScoreLayoutStats;
}

function wrap(text: string, context: CanvasRenderingContext2D, available: number) {
  const rows = [];
  let start = 0;
  let row = "";
  // Keep the measured prefix ends for positioning. Measuring isolated glyphs
  // would lose kerning, and UTF-16 offsets may advance by two for a glyph.
  let ends: number[] = [];
  const measure = measureCurrentFont(context);
  for (const character of text) {
    let width = measure(row + character);
    if (row && width > available) {
      rows.push({ start, text: row, ends });
      start += row.length;
      row = "";
      ends = [];
      width = measure(character);
    }
    row += character;
    ends.push(width);
  }
  rows.push({ start, text: row, ends });
  return rows;
}

const placeholderDiagramShape: Voicing = { id: "fit", frets: [0, 0, 0, 0, 0, 0], fingers: [0, 0, 0, 0, 0, 0] };

export function fitsSingleLyricRow(context: CanvasRenderingContext2D, line: Line) {
  const available = width - 2 * margin;
  const isStacked = !line.IsReferenceLine && line.AltLyrics.length > 0;
  const textLimit = available - (isStacked ? verseGutter : 0);
  context.font = lyricFont;
  if ([line.Text, ...line.AltLyrics].some((text) => context.measureText(text).width > textLimit)) return false;
  if (isStacked && line.AltLyrics.some((text) => [...text].reduce((cells, glyph) => cells + halfCells(glyph), 0) * stackedHalfCell > textLimit)) {
    return false;
  }
  const markers = new Map<number, LyricMarker[]>();
  const sorted = line.Chords.map((chord, index) => ({ chord, index }))
    .sort((a, b) => a.chord.Position - b.chord.Position || Number(b.chord.BeforeChar) - Number(a.chord.BeforeChar));
  for (const { chord, index } of sorted) {
    const position = Math.max(0, Math.min(chord.Position, line.Text.length));
    const offset = position > 0 && /[\uDC00-\uDFFF]/.test(line.Text[position] ?? "") ? position - 1 : position;
    context.font = chordFont;
    const labelWidth = Math.max(12, context.measureText(chord.Name).width);
    const marker: LyricMarker = { index, label: chord.Name, width: labelWidth, shape: placeholderDiagramShape, before: chord.BeforeChar };
    if (!markers.has(offset)) markers.set(offset, []);
    markers.get(offset)!.push(marker);
  }
  return spacedLyricBands(line, context, markers, available, isStacked).length === 1;
}

function textBlock(height: number, runs: TextRun[], group?: symbol): Block {
  return {
    height,
    group,
    draw(context, top, palette = lightScorePalette) {
      for (const run of runs) {
        context.font = run.font;
        context.fillStyle = palette[run.color];
        context.fillText(run.text, run.x, top + run.y);
      }
    },
  };
}

type DiagramOptions = {
  voicings: Voicings;
  mode: NonNullable<Score["ChordDisplayMode"]>;
  overview: boolean;
  columnMode?: number;
  /** When set (UX-17), reflows the score into a readable single-column screen width without changing A4/PNG/PDF exports. */
  screenWidth?: number;
};
type LyricSlot = { position: number; text: string; x: number; width: number };
type LyricMarker = { index: number; label: string; width: number; shape?: Voicing; before: boolean };
type LyricPlacement = LyricMarker & { x: number; anchor: number };
type LyricBand = { slots: LyricSlot[]; placements: LyricPlacement[]; text?: string };

const { chordFont, stackedHalfCell, verseGutter } = defaultMetrics;
const halfCells = (glyph: string) => (glyph.codePointAt(0) ?? 0) > 0x024f ? 2 : 1;

function spacedLyricBands(line: Line, context: CanvasRenderingContext2D,
  markers: Map<number, LyricMarker[]>, available: number, stacked = false, metrics: ScoreMetrics = defaultMetrics): LyricBand[] {
  context.font = metrics.lyricFont;
  const raw: Omit<LyricSlot, "x">[] = [];
  const measure = measureCurrentFont(context);
  let offset = 0;
  for (const text of line.Text) {
    const natural = measure(text);
    raw.push({ position: offset, text, width: stacked ? Math.max(natural, halfCells(text) * metrics.stackedHalfCell) : natural });
    offset += text.length;
  }
  raw.push({ position: line.Text.length, text: "", width: 18 });

  const bands: LyricBand[] = [{ slots: [], placements: [] }];
  const leftEdge = metrics.margin + (stacked ? metrics.verseGutter : 0);
  let pen = leftEdge;
  let previousRight = leftEdge;
  const rightEdge = metrics.margin + available;
  const naturalWidth = raw.reduce((sum, slot) => sum + slot.width, 0);
  const usesDiagrams = [...markers.values()].some((group) => group.some((marker) => marker.shape));
  const tracking = usesDiagrams && !stacked ? Math.max(0, Math.min(2.5, (available - naturalWidth) / Math.max(raw.length, 1))) : 0;

  for (const slot of raw) {
    const entries = markers.get(slot.position) ?? [];
    const widthFor = (entry: LyricMarker) => Math.max(entry.width, entry.shape ? metrics.diagramFootprint : 0);
    const gapFor = (entry: LyricMarker) => entry.shape ? 8 : 5;
    const idealLeft = (entry: LyricMarker, x: number) =>
      x + (entry.before ? -4 : slot.width / 2) - widthFor(entry) / 2;
    const place = (x: number, prevRight: number) => entries.map((entry, index) => {
      const proposed = idealLeft(entry, x);
      const left = Math.max(leftEdge, proposed, prevRight + (index > 0 || prevRight > leftEdge ? gapFor(entry) : 0));
      prevRight = left + widthFor(entry);
      return { ...entry, x: left, anchor: Math.max(leftEdge, x + (entry.before ? -4 : slot.width / 2)) };
    });

    let band = bands[bands.length - 1];
    let x = pen;
    const alignDual = (baseX: number, prevRight: number) => {
      if (entries.length < 2 || !entries[0].before || entries[1].before) return baseX;
      const beforeLeft = prevRight > leftEdge ? prevRight + gapFor(entries[0]) : leftEdge;
      return Math.max(baseX, beforeLeft + widthFor(entries[0]) + gapFor(entries[1]));
    };
    if (entries.length && previousRight > leftEdge) {
      x += Math.max(0, previousRight + gapFor(entries[0]) - idealLeft(entries[0], x));
    }
    x = alignDual(x, previousRight);
    let placements = place(x, previousRight);
    const fits = () => x + (slot.text || entries.length ? slot.width : 0) <= rightEdge &&
      placements.every((entry) => entry.x + widthFor(entry) <= rightEdge);
    if (band.slots.length && !fits() && (slot.text || entries.length)) {
      band = { slots: [], placements: [] };
      bands.push(band);
      previousRight = leftEdge;
      x = alignDual(leftEdge, previousRight);
      placements = place(x, previousRight);
    }
    if (!slot.text && !entries.length) x = Math.min(x, rightEdge - 4);
    band.slots.push({ ...slot, x, width: Math.max(4, Math.min(slot.width, rightEdge - x)) });
    band.placements.push(...placements);
    if (placements.length) {
      const last = placements[placements.length - 1];
      previousRight = last.x + widthFor(last);
    }
    pen = x + slot.width + tracking;
  }
  return bands;
}

function lyricBlocks(line: Line, context: CanvasRenderingContext2D, firstShapes: Map<number, Voicing>,
  degreeKey: string | undefined, available: number, showRepeats: boolean, metrics: ScoreMetrics = defaultMetrics): Block[] {
  const m = metrics.margin;
  const gutter = metrics.verseGutter;
  const halfCell = metrics.stackedHalfCell;
  const group = Symbol();
  const markers = new Map<number, LyricMarker[]>();
  // Anchor offsets are UTF-16; a chord inside a surrogate pair belongs to the whole glyph.
  const sorted = line.Chords.map((chord, index) => ({ chord, index }))
    .sort((a, b) => a.chord.Position - b.chord.Position || Number(b.chord.BeforeChar) - Number(a.chord.BeforeChar));
  for (const { chord, index } of sorted) {
    const shape = firstShapes.get(index);
    const label = degreeKey === undefined ? chord.Name : chordDegreeName(chord.Name, degreeKey);
    const position = Math.max(0, Math.min(chord.Position, line.Text.length));
    const offset = position > 0 && /[\uDC00-\uDFFF]/.test(line.Text[position] ?? "") ? position - 1 : position;
    context.font = shape ? metrics.diagramCaptionFont : metrics.chordFont;
    const marker = { index, label, width: Math.max(12, measureTextCached(context, label)), shape, before: chord.BeforeChar };
    if (!markers.has(offset)) markers.set(offset, []);
    markers.get(offset)!.push(marker);
  }

  context.font = metrics.lyricFont;
  const naturalRows = firstShapes.size ? [] :
    wrap(line.Text, context, available).map<LyricBand>((row, index, wrapped) => {
      const slots: LyricSlot[] = [];
      let at = 0;
      let glyph = 0;
      let x = m;
      for (const text of row.text) {
        const right = m + row.ends[glyph++];
        slots.push({ position: row.start + at, text, x, width: right - x });
        at += text.length;
        x = right;
      }
      if (index === wrapped.length - 1) {
        slots.push({ position: line.Text.length, text: "", x, width: Math.min(20, m + available + 4 - x) });
      }
      const placements = slots.flatMap((slot) => (markers.get(slot.position) ?? []).map((marker) => {
        const anchor = slot.x - (marker.before ? 8 : 0);
        return { ...marker, anchor, x: Math.max(m, Math.min(anchor, m + available - marker.width)) };
      }));
      return { text: row.text, slots, placements };
    });
  // A right-clamped label can look like it belongs to an earlier syllable even without a neighbor.
  // Reflow the lyric and its marker together instead of painting the label over earlier columns.
  const needsReflow = naturalRows.some(({ placements }) => placements.some((marker, index) => {
    const previous = placements[index - 1];
    return marker.x < Math.max(m, marker.anchor) - 0.5 ||
      (!!previous && marker.x < previous.x + previous.width + 5);
  }));
  const isStacked = !line.IsReferenceLine && line.AltLyrics.length > 0;
  const rows = isStacked
    ? spacedLyricBands(line, context, markers, available, true, metrics)
    : firstShapes.size || needsReflow
      ? spacedLyricBands(line, context, markers, available, false, metrics)
      : naturalRows;

  // For stacked lines (including wrapped multi-band lines), compute each band's half-cell X map
  // and slice every AltLyric by half-cell range so Verse 1 and Verse 2+ align vertically per band.
  type BandCellMap = { startCell: number; endCell: number; cellStarts: number[] };
  type AltBandSlice = { startPos: number; startLocalCell: number; glyphs: string[]; overflow: string };
  const bandMaps: BandCellMap[] = [];
  const altSlicesByBand: AltBandSlice[][] = rows.map(() => []);

  if (isStacked) {
    let runningCell = 0;
    const rightLimit = m + available;
    for (let b = 0; b < rows.length; b++) {
      const band = rows[b];
      const cellStarts: number[] = [];
      let endX = m + gutter;
      for (const slot of band.slots) {
        if (!slot.text) {
          if (!cellStarts.length) cellStarts.push(slot.x);
          break;
        }
        const units = halfCells(slot.text);
        for (let c = 0; c < units; c++) cellStarts.push(slot.x + (c * slot.width) / units);
        endX = slot.x + slot.width;
      }
      if (!cellStarts.length) cellStarts.push(m + gutter);
      cellStarts.push(endX);
      const bandPrimaryCells = cellStarts.length - 1;
      const startCell = runningCell;
      const endCell = runningCell + Math.max(1, bandPrimaryCells);
      runningCell = endCell;
      // Extend the last band's cell grid to the right edge so slightly longer alt lyrics still align.
      if (b === rows.length - 1) {
        while (cellStarts.at(-1)! + halfCell <= rightLimit + 0.5) {
          cellStarts.push(cellStarts.at(-1)! + halfCell);
        }
      }
      bandMaps.push({ startCell, endCell, cellStarts });
    }

    for (const lyric of line.AltLyrics) {
      const perBand: AltBandSlice[] = rows.map(() => ({ startPos: -1, startLocalCell: 0, glyphs: [], overflow: "" }));
      let cellPos = 0;
      let bandIdx = 0;
      let utf16Pos = 0;
      for (const glyph of lyric) {
        const units = halfCells(glyph);
        while (bandIdx < rows.length - 1 && cellPos >= bandMaps[bandIdx].endCell) {
          bandIdx++;
        }
        const slice = perBand[bandIdx];
        const map = bandMaps[bandIdx];
        const localCell = Math.max(0, cellPos - map.startCell);
        if (slice.startPos < 0) {
          slice.startPos = utf16Pos;
          slice.startLocalCell = localCell;
        }
        if (localCell + units < map.cellStarts.length) {
          slice.glyphs.push(glyph);
        } else {
          slice.overflow += glyph;
        }
        cellPos += units;
        utf16Pos += glyph.length;
      }
      for (let b = 0; b < rows.length; b++) {
        altSlicesByBand[b].push(perBand[b]);
      }
    }
  }

  const blocks: Block[] = [];
  const altLineHeight = 30;
  const headingFont = `bold 11px ${typeface}`;

  const layoutMainVerse = (row: (typeof rows)[number], index: number) => {
    const bandGroup = isStacked ? Symbol() : group;
    const runs: TextRun[] = [];
    const repeat = showRepeats && (line.RepeatCount ?? 1) > 1 ? `×${line.RepeatCount}` : "";
    const part = index === 0 ? line.PartTitle?.trim() || "" : "";
    const count = index === 0 ? repeat : "";
    const top = part || count ? 34 : 0;
    context.font = headingFont;
    const partWidth = part ? Math.min(available, context.measureText(part).width + 16) : 0;
    const repeatX = m + partWidth + (part ? 6 : 0);
    const repeatWidth = count ? Math.max(0, Math.min(m + available - repeatX, context.measureText(count).width + 12)) : 0;
    const add = (text: string, y: number, font: string, color: keyof ScorePalette, x = m) =>
      runs.push({ text, x, y, font, color });
    if (part) add(part, 17, headingFont, "accentText", m + 8);
    if (repeatWidth) add(count, 17, headingFont, "onAccent", repeatX + 6);
    const hasDiagram = row.placements.some((item) => item.shape);
    const lyricTop = top + (hasDiagram ? 31 : 0);
    const lyricBaseline = lyricTop + 53;
    const chords: NonNullable<Block["lyricRow"]>["chords"] = [];
    for (const marker of row.placements) {
      if (marker.shape) {
        const y = top + 20;
        // Center the smaller caption above the actual grid, keeping its editor hit target separate.
        const x = marker.x + Math.max(0, (metrics.diagramFootprint - marker.width) / 2);
        add(marker.label, top + 16, metrics.diagramCaptionFont, "accentText", x);
        chords.push({ diagram: true, index: marker.index, x: marker.x, width: metrics.diagramFootprint, y, height: 39 });
        chords.push({ index: marker.index, x, width: marker.width, y: top + 5, height: 14 });
      } else {
        const labelY = hasDiagram ? lyricBaseline - 24 : top + 28;
        add(marker.label, labelY, metrics.chordFont, "accent", marker.x);
        chords.push({ index: marker.index, x: marker.x, width: marker.width, y: labelY - 15, height: 19 });
      }
    }
    if (row.text !== undefined) add(row.text, lyricBaseline, metrics.lyricFont, "ink");
    else {
      context.font = metrics.lyricFont;
      if (isStacked) add("1", lyricBaseline - 2, headingFont, "accent", m + 7);
      for (const slot of row.slots) if (slot.text.trim()) {
        const inset = isStacked ? Math.max(0, (slot.width - context.measureText(slot.text).width) / 2) : 0;
        add(slot.text, lyricBaseline, metrics.lyricFont, "ink", slot.x + inset);
      }
    }
    const mainHeight = lyricBaseline + (isStacked ? 9 : hasDiagram ? 13 : 0);
    const block = textBlock(mainHeight, runs, bandGroup);
    return { bandGroup, block, lyricTop, chords, top, partWidth, repeatWidth, repeatX, lyricBaseline, mainHeight };
  };

  const appendAlternateVerses = (index: number, bandGroup: symbol) => {
    context.font = metrics.lyricFont;
    const map = bandMaps[index];
    const slices = altSlicesByBand[index];
    const railX = m + 2;
    const altEntries: { block: Block; drawContent: Block["draw"] }[] = [];
    const appendVerseBlock = (content: Block, verse: number, position: number) => {
      altEntries.push({
        block: {
          ...content,
          lyricRow: { verse: verse + 1, left: m + gutter, top: -32, chords: [],
            slots: [{ position, x: m + gutter, width: available - gutter }] },
        },
        drawContent: content.draw,
      });
    };
    for (let verse = 0; verse < slices.length; verse++) {
      const slice = slices[verse];
      const hasVisibleGlyphs = slice.glyphs.some((g) => g.trim().length > 0);
      const hasOverflow = slice.overflow.trim().length > 0;
      // Skip empty trailing slices on continuation bands so short alt lyrics don't leave ghost rows,
      // while keeping band 0 visible so users can always see and click to edit verse 2+.
      if (index > 0 && !hasVisibleGlyphs && !hasOverflow) continue;

      const altRuns: TextRun[] = [{ text: String(verse + 2), x: m + 7, y: 20, font: "11px " + typeface, color: "muted" }];
      let localCell = slice.startLocalCell;
      for (const glyph of slice.glyphs) {
        const units = halfCells(glyph);
        const x = map.cellStarts[localCell];
        const span = map.cellStarts[localCell + units] - x;
        if (glyph.trim()) {
          altRuns.push({
            text: glyph,
            x: x + Math.max(0, (span - context.measureText(glyph).width) / 2),
            y: 22,
            font: metrics.lyricFont,
            color: "secondary",
          });
        }
        localCell += units;
      }
      const pos = slice.startPos >= 0 ? slice.startPos : index * 10000;
      const altBlock = textBlock(altLineHeight, altRuns, bandGroup);
      appendVerseBlock(altBlock, verse, pos);
      if (hasOverflow) {
        const overflowOffset = pos + slice.glyphs.reduce((sum, g) => sum + g.length, 0);
        for (const wrappedRow of wrap(slice.overflow, context, available - gutter)) {
          const extraBlock = textBlock(
            altLineHeight,
            [{ text: wrappedRow.text, x: m + gutter, y: 22, font: metrics.lyricFont, color: "secondary" }],
            bandGroup,
          );
          appendVerseBlock(extraBlock, verse, overflowOffset + wrappedRow.start);
        }
      }
    }
    altEntries.forEach(({ block: altBlock, drawContent }, entryIdx) => {
      const isFinal = entryIdx === altEntries.length - 1;
      const railHeight = isFinal ? 25 : altLineHeight;
      if (isFinal) altBlock.height += 14;
      altBlock.draw = (ctx, y, palette = lightScorePalette) => {
        ctx.fillStyle = palette.railFill;
        ctx.fillRect(railX, y, 1.5, railHeight);
        drawContent(ctx, y, palette);
      };
      blocks.push(altBlock);
    });
  };

  rows.forEach((row, index) => {
    const { bandGroup, block, lyricTop, chords, top, partWidth, repeatWidth, repeatX, lyricBaseline, mainHeight } = layoutMainVerse(row, index);
    blocks.push({ ...block, ...(index === 0 && rows.length === 1 && line.PartTitle?.trim() && !line.Text.trim() && !line.Chords.length ? { keepWithNext: true } : {}), lyricRow: { top: lyricTop, left: isStacked ? m + gutter : undefined, slots: row.slots, chords }, draw(ctx, y, palette = lightScorePalette) {
      if (top) {
        if (partWidth) { ctx.fillStyle = palette.badgeFill; fillRoundedRect(ctx, m, y + 3, partWidth, 20, 5); }
        if (repeatWidth) { ctx.fillStyle = palette.repeatFill; fillRoundedRect(ctx, repeatX, y + 4, repeatWidth, 18, 4.5); }
        const ruleX = repeatWidth ? repeatX + repeatWidth + 9 : m + partWidth + 8;
        ctx.fillStyle = palette.divider;
        ctx.fillRect(ruleX, y + 13, Math.max(0, m + available - ruleX), 1);
      }
      if (isStacked) {
        ctx.fillStyle = palette.railFill;
        ctx.fillRect(m + 2, y + lyricBaseline - 14, 1.5, mainHeight - (lyricBaseline - 14));
      }
      block.draw(ctx, y, palette);
      for (const marker of row.placements) {
        if (row.text === undefined) {
          const onGlyph = row.slots.some((slot) =>
            slot.text.trim().length > 0 && marker.anchor >= slot.x - 0.5 && marker.anchor <= slot.x + slot.width + 0.5);
          if (onGlyph) {
            ctx.fillStyle = palette.underline;
            ctx.fillRect(Math.max(m, marker.anchor - 3), y + lyricBaseline + 2, 6, 1);
          }
        }
        if (!marker.shape) continue;
        const diagramX = marker.x - 3;
        drawChordDiagram(ctx, marker.shape, diagramX, y + top + 20, metrics.diagramUnit, palette);
        const center = diagramX + metrics.diagramUnit * 4.5;
        if (Math.abs(center - marker.anchor) > 13) {
          ctx.strokeStyle = palette.connector;
          ctx.lineWidth = 0.7;
          ctx.beginPath();
          ctx.moveTo(center, y + top + 57);
          ctx.lineTo(marker.anchor, y + lyricBaseline - 17);
          ctx.stroke();
        }
      }
    } });
    if (isStacked) appendAlternateVerses(index, bandGroup);
  });
  // Give the bottom line room for descenders when this stanza ends a page.
  blocks[blocks.length - 1].height += 6;
  return blocks;
}

function placedGroup(children: PlacedBlock[], divider = false): Block {
  const height = Math.max(...children.map(({ block, y }) => y + block.height));
  return { height, children, paintKey: placedGroupPaintKey(children, divider), draw(ctx, top, palette = lightScorePalette) {
    if (divider) {
      ctx.save();
      ctx.strokeStyle = palette.divider;
      ctx.beginPath();
      ctx.moveTo(width / 2, top + 6);
      ctx.lineTo(width / 2, top + height - 6);
      ctx.stroke();
      ctx.restore();
    }
    for (const child of children) {
      ctx.save();
      ctx.translate(child.x, 0);
      child.block.draw(ctx, top + child.y, palette);
      ctx.restore();
    }
  } };
}

type LyricGroup = { line: Line; blocks: Block[] };
const contentWidth = width - 2 * margin;
const columnGap = 24;
const columnWidth = (contentWidth - columnGap) / 2;

function packedLyrics(groups: LyricGroup[]) {
  const blocks: Block[] = [];
  let row: PlacedBlock[] = [];
  let occupied = 0;
  const finish = () => {
    if (row.length) {
      const top = Math.max(...row.map(({ block }) => block.lyricRow!.top));
      blocks.push(placedGroup(row.map((child) => ({ ...child, y: top - child.block.lyricRow!.top }))));
    }
    row = [];
    occupied = 0;
  };
  for (const { line, blocks: group } of groups) {
    const block = group[0];
    if (!block.lyricRow || group.length !== 1 || !line.Text.trim() || line.PartTitle || line.IsReferenceLine || (line.RepeatCount ?? 0) > 1) {
      finish();
      blocks.push(...group);
      continue;
    }
    const needed = Math.max(...[...block.lyricRow.slots, ...block.lyricRow.chords].map((box) => box.x + box.width - margin));
    if (occupied + needed > contentWidth) finish();
    row.push({ block, x: occupied, y: 0, width: Math.min(needed, contentWidth) });
    occupied += needed + columnGap;
  }
  finish();
  return blocks;
}

function columnLyrics(groups: LyricGroup[]) {
  const result: Block[] = [];
  let band: Block[][] = [];
  let total = 0;
  const finish = () => {
    if (!band.length) return;
    const heights = band.map((group) => group.reduce((sum, block) => sum + block.height, 0));
    let split = 1;
    let left = heights[0];
    let imbalance = Math.abs(2 * left - total) + (band[0].at(-1)?.keepWithNext ? 10000 : 0);
    for (let index = 1; index < heights.length - 1; index++) {
      left += heights[index];
      const difference = Math.abs(2 * left - total) + (band[index].at(-1)?.keepWithNext ? 10000 : 0);
      if (difference < imbalance) { split = index + 1; imbalance = difference; }
    }
    const place = (groups: Block[][], x: number) => {
      let y = 0;
      return groups.flatMap((group) => group.map((block) => {
        const placed = { block, x, y, width: columnWidth };
        y += block.height;
        return placed;
      }));
    };
    result.push(placedGroup([...place(band.slice(0, split), 0), ...place(band.slice(split), columnWidth + columnGap)], split < band.length));
    band = [];
    total = 0;
  };
  for (const group of groups) {
    const height = group.blocks.reduce((sum, block) => sum + block.height, 0);
    if (height > a4ContentHeight - 80) {
      finish();
      for (const block of group.blocks) result.push(placedGroup([{ block, x: 0, y: 0, width: columnWidth }]));
      continue;
    }
    band.push(group.blocks);
    total += height;
    // Keep each shared band small enough for both paper representations.
    if (total >= a4ContentHeight - 80) finish();
  }
  finish();
  return result;
}

function paginate(blocks: Block[]): Block[][] {
  const pages: Block[][] = [[]];
  let used = 0;
  let groupEnd = 0;
  for (const [index, block] of blocks.entries()) {
    let height = block.height;
    if (index >= groupEnd) {
      groupEnd = index + 1;
      while (block.group && blocks[groupEnd]?.group === block.group) height += blocks[groupEnd++].height;
      if (block.keepWithNext && blocks[groupEnd]) {
        const nextGroup = blocks[groupEnd].group;
        let look = groupEnd;
        height += blocks[look++].height;
        while (nextGroup && blocks[look]?.group === nextGroup) height += blocks[look++].height;
      }
      if (height > a4ContentHeight) height = block.height;
    }
    if (blocks[index - 1]?.keepWithNext) height = block.height;
    if (used > 0 && used + height > a4ContentHeight) {
      pages.push([]);
      used = 0;
    }
    pages[pages.length - 1].push(block);
    used += block.height;
  }
  return pages;
}

function cloneCachedLyricBlocks(cached: Block[], lineIndex: number, lineKey: string): Block[] {
  const groupMap = new Map<symbol, symbol>();
  return cached.map((block, idx) => {
    let group = block.group;
    if (group) {
      let remapped = groupMap.get(group);
      if (!remapped) {
        remapped = Symbol();
        groupMap.set(group, remapped);
      }
      group = remapped;
    }
    return { ...block, group, lineIndex, paintKey: `L:${lineIndex}:${idx}:${lineKey}` };
  });
}

function lyricShapeSignature(firstShapes: Map<number, Voicing>): string {
  if (!firstShapes.size) return "";
  const parts: string[] = [];
  for (const [idx, shape] of firstShapes.entries()) {
    parts.push(`${idx}:${shape.id}:${shape.frets.join(",")}:${shape.fingers.join(",")}`);
  }
  return parts.join("|");
}

function orderedBlocks(
  score: Score,
  context: CanvasRenderingContext2D,
  options: DiagramOptions | undefined,
  metrics: ScoreMetrics,
  previousCache?: ScoreLayoutCache,
): { blocks: Block[]; cache: ScoreLayoutCache; stats: ScoreLayoutStats } {
  const m = metrics.margin;
  const heading: TextRun[] = [];
  function centered(text: string, y: number, font: string, color: keyof ScorePalette) {
    context.font = font;
    heading.push({ text, x: Math.max(m, (metrics.paperWidth - measureTextCached(context, text)) / 2), y, font, color });
  }
  centered(score.Title || "未命名歌曲", 19, `bold ${metrics.isReflow ? 19 : 21}px ${typeface}`, "ink");
  const original = score.OriginalKey?.trim();
  const key = score.SelectedKey?.trim() || original;
  const capo = Number(String(score.Capo ?? "").match(/\d+/)?.[0] ?? 0);
  const details = [score.Artist?.trim(), original && original !== key ? `原调 ${original}` : "",
    key ? `1 = ${key}` : "", capo ? `变调夹 ${capo} 品` : "", score.Bpm ? `BPM ${score.Bpm}` : ""]
    .filter(Boolean).join("   ·   ");
  if (details) centered(details, 41, `11px ${typeface}`, "muted");
  const blocks: Block[] = [{ ...textBlock(details ? 55 : 37, heading), keepWithNext: true, paintKey: `H:${score.Title}:${details}:${metrics.paperWidth}` }];
  const seenPlacements = new Set<string>();
  const seenOverviewShapes = new Set<string>();
  const overview: { line: number; index: number; name: string; shape: Voicing }[] = [];
  const shapes = score.Lines.map((line, lineIndex) => {
    const diagramShapes = new Map<number, Voicing>();
    const resolved = line.Chords.flatMap((chord, index) => {
      const shape = selectedVoicing(options?.voicings[chord.Name], chord.ShapeId);
      return shape ? [{ chord, index, shape }] : [];
    });
    for (const { chord, index, shape } of resolved) {
      const overviewId = shape.id.startsWith("pinned:") ? chord.Name.toLowerCase() + ":" + shape.id : shape.id.toLowerCase();
      if (!line.IsReferenceLine && !seenOverviewShapes.has(overviewId)) {
        seenOverviewShapes.add(overviewId);
        overview.push({ line: lineIndex, index, name: chord.Name, shape });
      }
      if (options?.mode === "diagram") diagramShapes.set(index, shape);
    }
    if (options?.mode === "first-diagram" && !line.IsReferenceLine) {
      resolved.sort((a, b) => a.chord.Position - b.chord.Position || Number(b.chord.BeforeChar) - Number(a.chord.BeforeChar));
      for (const { chord, index, shape } of resolved) {
        const name = chord.Name.trim().replaceAll("♯", "#").replaceAll("♭", "b").toLowerCase();
        const key = JSON.stringify([name, shape.id.toLowerCase()]);
        if (seenPlacements.has(key)) continue;
        seenPlacements.add(key);
        diagramShapes.set(index, shape);
      }
    }
    return diagramShapes;
  });
  if (score.ShowTabSections !== false && !hasNonstandardChordTuning(score)) {
    for (const section of score.TabSections ?? []) {
      for (const bar of section.Bars ?? []) {
        for (const mark of bar.ChordMarks ?? []) {
          const name = mark.Text.trim();
          if (!name) continue;
          const shape = selectedVoicing(options?.voicings[name]);
          if (!shape) continue;
          const overviewId = shape.id.toLowerCase();
          if (!seenOverviewShapes.has(overviewId)) {
            seenOverviewShapes.add(overviewId);
            overview.push({ line: -1, index: -1, name, shape });
          }
        }
      }
    }
  }
  if (options?.overview) {
    const columns = metrics.isReflow ? Math.max(4, Math.floor((metrics.contentWidth + 4) / 68)) : 10;
    const cellStep = metrics.isReflow ? metrics.contentWidth / columns : 75;
    const cellWidth = metrics.isReflow ? Math.min(68, cellStep - 4) : 70;
    const diagramUnitOverview = metrics.isReflow ? 7.2 : 8;
    const labelCenterWidth = metrics.isReflow ? cellWidth : 72;
    for (let offset = 0; offset < overview.length; offset += columns) {
      const entries = overview.slice(offset, offset + columns).map((entry, col) => ({
        ...entry,
        x: m + col * cellStep,
        width: cellWidth,
      }));
      const top = offset === 0 ? 23 : 0;
      blocks.push({ height: top + (metrics.isReflow ? 70 : 74), overview: entries, paintKey: JSON.stringify(["overview", offset, metrics, entries]), draw(ctx, y, palette = lightScorePalette) {
        ctx.fillStyle = palette.accent;
        ctx.font = `bold 13px ${typeface}`;
        if (top) ctx.fillText("谱首和弦图", m, y + 15);
        for (const entry of entries) {
          ctx.fillStyle = palette.accent;
          ctx.font = `bold ${metrics.isReflow ? 12.5 : 13}px ${typeface}`;
          let labelWidth = ctx.measureText(entry.name).width;
          if (labelWidth > cellWidth - 4) {
            ctx.font = `bold 10.5px ${typeface}`;
            labelWidth = ctx.measureText(entry.name).width;
          }
          const labelX = entry.x + Math.max(0, (labelCenterWidth - labelWidth) / 2);
          ctx.fillText(entry.name, labelX, y + top + 14);
          drawChordDiagram(ctx, entry.shape, entry.x, y + top + 20, diagramUnitOverview, palette);
        }
      } });
    }
  }
  const effectiveColumnMode = metrics.isReflow ? 1 : options?.columnMode;
  const degreeKey = options?.mode === "degree" ? key ?? "C" : undefined;
  const lineAvailable = effectiveColumnMode === 2 ? columnWidth : metrics.contentWidth;
  const showRepeats = options?.columnMode !== undefined;
  const tabEnvKey = JSON.stringify([metrics.margin, metrics.contentWidth, metrics.tabMaxFragments, metrics.tabZoom]);
  const lyricEnvKey = JSON.stringify([metrics, degreeKey ?? null, lineAvailable, showRepeats]);
  const reuseTabs = previousCache && previousCache.tabEnvKey === tabEnvKey ? previousCache.tabs : undefined;
  const reuseLines = previousCache && previousCache.context === context && previousCache.lyricEnvKey === lyricEnvKey
    ? previousCache.lines
    : undefined;
  const nextTabsCache = new Map<string, Block[]>();
  const nextLinesCache = new Map<string, Block[]>();
  const stats: ScoreLayoutStats = { lyricHits: 0, lyricMisses: 0, tabHits: 0, tabMisses: 0 };

  const sections = score.ShowTabSections === false ? [] : score.TabSections.map((section, index) => ({ section, index }));
  const addTab = ({ section, index }: (typeof sections)[number]) => {
    const tabKey = JSON.stringify(section);
    let rows = reuseTabs?.get(tabKey) ?? nextTabsCache.get(tabKey);
    if (rows) stats.tabHits += 1;
    else {
      stats.tabMisses += 1;
      rows = layoutTabRows(section, m, metrics.contentWidth, false, metrics.tabMaxFragments, metrics.tabZoom);
    }
    nextTabsCache.set(tabKey, rows);
    for (let rowIdx = 0; rowIdx < rows.length; rowIdx += 1) {
      blocks.push({ ...rows[rowIdx], tabSection: index, paintKey: `T:${index}:${rowIdx}:${tabKey}` });
    }
  };
  const before = [];
  const after = [];
  const interludes = new Map<number, typeof sections>();
  for (const item of sections) {
    const { section } = item;
    const kind = tabKind(section);
    const position = section.InsertAfterLineIndex ?? 0;
    if (kind === "outro" || (kind === "interlude" && position >= score.Lines.length)) after.push(item);
    else if (kind === "intro" || position < 0) before.push(item);
    else {
      const attached = interludes.get(position) ?? [];
      attached.push(item);
      interludes.set(position, attached);
    }
  }
  before.forEach(addTab);
  let lyrics: LyricGroup[] = [];
  const flushLyrics = () => {
    blocks.push(...(effectiveColumnMode === 0 ? packedLyrics(lyrics) : effectiveColumnMode === 2 ? columnLyrics(lyrics) : lyrics.flatMap((group) => group.blocks)));
    lyrics = [];
  };
  for (const [lineIndex, line] of score.Lines.entries()) {
    const shapeSig = lyricShapeSignature(shapes[lineIndex]);
    const lineKey = `${shapeSig}\0${JSON.stringify(line)}`;
    let rawGroup = reuseLines?.get(lineKey) ?? nextLinesCache.get(lineKey);
    if (rawGroup) stats.lyricHits += 1;
    else {
      stats.lyricMisses += 1;
      rawGroup = lyricBlocks(line, context, shapes[lineIndex], degreeKey, lineAvailable, showRepeats, metrics);
    }
    nextLinesCache.set(lineKey, rawGroup);
    lyrics.push({ line, blocks: cloneCachedLyricBlocks(rawGroup, lineIndex, lineKey) });
    const attached = interludes.get(lineIndex);
    if (attached) {
      flushLyrics();
      attached.forEach(addTab);
    }
  }
  flushLyrics();
  after.forEach(addTab);
  return { blocks, stats, cache: { context, lyricEnvKey, tabEnvKey, lines: nextLinesCache, tabs: nextTabsCache } };
}

function positionedBlocks(layout: ScoreLayout, pageIndex?: number): PlacedBlock[] {
  const blocks = pageIndex === undefined ? layout.blocks : layout.pages[pageIndex];
  const layoutContentWidth = layout.paperWidth - 2 * layout.margin;
  let y = pageIndex === undefined ? continuousTop : layout.margin;
  return blocks.flatMap((block) => {
    const top = y;
    y += block.height;
    return block.children?.map((child) => ({ ...child, y: child.y + top }))
      ?? [{ block, x: 0, y: top, width: layoutContentWidth }];
  });
}

const TAB_PLAYHEAD_PAD_Y = 8;

export function tabPreviewBoxes(layout: ScoreLayout, section: number, pageIndex?: number) {
  const blocks = pageIndex === undefined ? layout.blocks : layout.pages[pageIndex];
  const height = pageIndex === undefined ? layout.continuousHeight : a4Height;
  let y = pageIndex === undefined ? continuousTop : layout.margin;
  return blocks.flatMap((block) => {
    const top = y;
    y += block.height;
    if (block.tabSection !== section || !block.boxes) return [];
    return block.boxes.map((box) => {
      const boxTop = Math.max(0, top + box.top - TAB_PLAYHEAD_PAD_Y);
      const boxHeight = Math.min(height - boxTop, box.height + TAB_PLAYHEAD_PAD_Y * 2);
      return {
        ...box,
        xPercent: box.left * 100 / layout.paperWidth,
        yPercent: boxTop * 100 / height,
        widthPercent: box.width * 100 / layout.paperWidth,
        heightPercent: boxHeight * 100 / height,
      };
    });
  });
}

export function scorePageForTabPosition(layout: ScoreLayout, section: number, bar: number, column: number) {
  return layout.pages.findIndex((blocks) => blocks.some((block) =>
    block.tabSection === section && block.boxes?.some((box) =>
      box.bar === bar && box.first <= column && column < box.end)));
}

export function scoreEditRows(layout: ScoreLayout, pageIndex?: number, includeAlternate = false) {
  const height = pageIndex === undefined ? layout.continuousHeight : a4Height;
  const layoutWidth = layout.paperWidth;
  const layoutMargin = layout.margin;
  return positionedBlocks(layout, pageIndex).flatMap(({ block, x, y: top, width: allocated }) => {
    if (!block.lyricRow || block.lineIndex === undefined) return [];
    const row = block.lyricRow;
    if (row.verse && !includeAlternate) return [];
    const horizontal = <T extends { x: number; width: number }>(box: T) => ({
      ...box, x: (box.x + x) / layoutWidth * 100, width: box.width / layoutWidth * 100,
    });
    return [{
      line: block.lineIndex, verse: row.verse ?? 0,
      left: ((row.left ?? layoutMargin) + x) / layoutWidth * 100, right: (layoutWidth - layoutMargin - x - allocated) / layoutWidth * 100,
      top: (top + row.top + 10) / height * 100, lyricTop: (top + row.top + 32) / height * 100,
      lyricHeight: 24 / height * 100,
      blockTopPx: top, lyricOffsetPx: row.top + 32, lyricHeightPx: 24,
      slots: projectLyricSlots(row.slots, x, layoutWidth),
      chords: row.chords.map((box) => ({ ...horizontal(box), top: (top + box.y) / height * 100, height: box.height / height * 100, offsetPx: box.y, heightPx: box.height })),
    }];
  });
}

export function hitTestScore(
  layout: ScoreLayout,
  yRatio: number,
  pageIndex?: number,
  xRatio?: number,
): { kind: "line"; lineIndex: number } | { kind: "tab"; tabSection: number; top: number; height: number } | null {
  const height = pageIndex === undefined ? layout.continuousHeight : a4Height;
  const layoutContentWidth = layout.paperWidth - 2 * layout.margin;
  const targetY = yRatio * height;
  const targetX = xRatio === undefined ? undefined : xRatio * layout.paperWidth;
  for (const { block, x, y, width: allocated } of positionedBlocks(layout, pageIndex)) {
    const across = !x || targetX === undefined || targetX >= layout.margin + x;
    const beforeEnd = allocated === layoutContentWidth || targetX === undefined || targetX < layout.margin + x + allocated;
    if (across && beforeEnd && targetY >= y && targetY < y + block.height) {
      if (block.lineIndex !== undefined) return { kind: "line", lineIndex: block.lineIndex };
      if (block.tabSection !== undefined) {
        return { kind: "tab", tabSection: block.tabSection, top: y / height * 100, height: block.height / height * 100 };
      }
      return null;
    }
  }
  return null;
}

export function scoreOverviewTargets(layout: ScoreLayout, pageIndex?: number) {
  const blocks = pageIndex === undefined ? layout.blocks : layout.pages[pageIndex];
  const height = pageIndex === undefined ? layout.continuousHeight : a4Height;
  let y = pageIndex === undefined ? continuousTop : layout.margin;
  return blocks.flatMap((block) => {
    const top = y;
    y += block.height;
    return (block.overview ?? []).map((item) => ({ ...item, x: item.x / layout.paperWidth * 100,
      width: item.width / layout.paperWidth * 100, top: top / height * 100, height: block.height / height * 100 }));
  });
}

export function scorePageForLine(layout: ScoreLayout, line: number) {
  return layout.pages.findIndex((_, page) => positionedBlocks(layout, page).some(({ block }) => block.lineIndex === line && block.lyricRow));
}

export function nextScoreSlot(
  rows: ReturnType<typeof scoreEditRows>, score: Score, row: number, slot: number, key: string, shift: boolean,
) {
  if (key === "ArrowUp" || key === "ArrowDown") {
    const nextRow = row + (key === "ArrowUp" ? -1 : 1);
    const candidates = rows[nextRow]?.slots;
    if (!candidates?.length) return;
    const x = rows[row].slots[slot].x;
    const nearest = candidates.reduce((best, candidate, index) =>
      Math.abs(candidate.x - x) < Math.abs(candidates[best].x - x) ? index : best, 0);
    return { row: nextRow, slot: nearest };
  }
  const step = key === "ArrowLeft" || (key === "Tab" && shift) ? -1 : 1;
  for (let nextRow = row; nextRow >= 0 && nextRow < rows.length; nextRow += step) {
    const { line, slots } = rows[nextRow];
    const start = nextRow === row ? slot + step : step > 0 ? 0 : slots.length - 1;
    for (let index = start; index >= 0 && index < slots.length; index += step) {
      if (key === "Tab" && !score.Lines[line].Text[slots[index].position]?.trim()) continue;
      return { row: nextRow, slot: index };
    }
  }
}

export function nextScorePageSlot(
  layout: ScoreLayout, score: Score, page: number, origin: ReturnType<typeof scoreEditRows>[number],
  slot: number, key: string, shift: boolean,
) {
  const step = key === "ArrowUp" || key === "ArrowLeft" || (key === "Tab" && shift) ? -1 : 1;
  for (let nextPage = page + step; nextPage >= 0 && nextPage < layout.pages.length; nextPage += step) {
    const rows = scoreEditRows(layout, nextPage);
    if (rows.length === 0) continue;
    const combined = step > 0 ? [origin, ...rows] : [...rows, origin];
    const next = nextScoreSlot(combined, score, step > 0 ? 0 : rows.length, slot, key, shift);
    if (next) return { page: nextPage, row: next.row - Number(step > 0), slot: next.slot };
  }
}

export function layoutScore(
  canvas: HTMLCanvasElement,
  score: Score,
  options?: DiagramOptions,
  previous?: ScoreLayout,
): ScoreLayout {
  const context = canvas.getContext("2d");
  if (!context) throw new Error("无法绘制谱面。");
  const metrics = resolveScoreMetrics(options?.screenWidth);
  const { blocks, cache, stats } = orderedBlocks(score, context, options, metrics, previous?._cache);
  const continuousHeight = blocks.reduce((total, block) => total + block.height, continuousTop + metrics.margin);
  return {
    title: score.Title || "未命名歌曲", paperWidth: metrics.paperWidth, margin: metrics.margin, isReflow: metrics.isReflow,
    blocks, pages: metrics.isReflow ? [blocks] : paginate(blocks), continuousHeight,
    fitsPng: metrics.isReflow ? true : continuousHeight * previewScale <= 16384, _cache: cache, _stats: stats,
  };
}

/** The live HTML header replaces the continuous preview's printed header. A4 pages retain it. */
export function editableScoreLayout(layout: ScoreLayout): ScoreLayout {
  return { ...layout, blocks: layout.blocks.slice(1), continuousHeight: layout.continuousHeight - layout.blocks[0].height };
}

export const scoreDisplayHeight = (layout: ScoreLayout, paged: boolean) => (paged ? a4Height : layout.continuousHeight);

export function drawScore(
  canvas: HTMLCanvasElement, layout: ScoreLayout, pageIndex?: number, scale = previewScale,
  palette: ScorePalette = lightScorePalette, backingHeightPx?: number,
) {
  const height = pageIndex === undefined ? layout.continuousHeight : a4Height;
  let resolvedScale = scale;
  if (height * resolvedScale > 16384) {
    if (layout.isReflow && pageIndex === undefined) resolvedScale = Math.max(1, Math.floor((16384 / height) * 100) / 100);
    else throw new Error("谱面超过单张 PNG 的高度上限。");
  }
  canvas.width = Math.round(layout.paperWidth * resolvedScale);
  canvas.height = backingHeightPx !== undefined ? Math.max(Math.round(height * resolvedScale), backingHeightPx) : Math.round(height * resolvedScale);
  canvas.setAttribute("aria-label", layout.title);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("无法绘制谱面。");
  context.scale(resolvedScale, resolvedScale);
  paintScore(context, layout, pageIndex, palette);
  const backingLayoutH = canvas.height / resolvedScale;
  if (backingLayoutH > height) { context.fillStyle = palette.paper; context.fillRect(0, height, layout.paperWidth, backingLayoutH - height); }
}

export type { PaintBand };
export const drawScoreIncremental = (
  canvas: HTMLCanvasElement, layout: ScoreLayout, previous: { layout: ScoreLayout; page: number | undefined; isDark: boolean } | null,
  pageIndex?: number, scale = previewScale, palette: ScorePalette = lightScorePalette, isDark = false, allowHeadroom = false,
) => drawScoreWithIncrementalFallback({ canvas, layout, previous, pageIndex, scale, a4Height, continuousTop, palette, isDark, typeface, allowHeadroom, drawFull: (h) => drawScore(canvas, layout, pageIndex, scale, palette, h) });
export const drawScoreViewport = (
  canvas: HTMLCanvasElement, layout: ScoreLayout, previous: { layout: ScoreLayout; page: number | undefined; isDark: boolean; pendingBands?: readonly PaintBand[] } | null,
  viewport: PaintBand, pageIndex?: number, scale = previewScale, palette: ScorePalette = lightScorePalette, isDark = false, allowHeadroom = true,
) => drawScoreWithViewportIncremental({ canvas, layout, previous, viewport, pageIndex, scale, a4Height, continuousTop, palette, isDark, typeface, allowHeadroom, drawFull: (h) => drawScore(canvas, layout, pageIndex, scale, palette, h) });
export const flushScorePendingBands = (
  canvas: HTMLCanvasElement, layout: ScoreLayout, pendingBands: readonly PaintBand[], targetBand: PaintBand,
  pageIndex?: number, scale = previewScale, palette: ScorePalette = lightScorePalette,
) => flushScoreViewportBands({ canvas, layout, pendingBands, targetBand, pageIndex, scale, a4Height, continuousTop, palette, typeface });

export function paintScore(context: ScorePaint, layout: ScoreLayout, pageIndex?: number, palette: ScorePalette = lightScorePalette) {
  const blocks = pageIndex === undefined ? layout.blocks : layout.pages[pageIndex];
  const height = pageIndex === undefined ? layout.continuousHeight : a4Height;
  context.fillStyle = palette.paper;
  context.fillRect(0, 0, layout.paperWidth, height);
  let top = pageIndex === undefined ? continuousTop : layout.margin;
  for (const block of blocks) { block.draw(context, top, palette); top += block.height; }
  if (pageIndex !== undefined) {
    context.fillStyle = palette.muted;
    context.font = `11.5px ${typeface}`;
    context.textAlign = "center";
    context.fillText(`${pageIndex + 1} / ${layout.pages.length}`, layout.paperWidth / 2, height - 17);
  }
}
