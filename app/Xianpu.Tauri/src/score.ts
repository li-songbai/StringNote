import { layoutTabRows, tabKind, type TabSection } from "./tab";

export interface Chord {
  Name: string;
  Position: number;
  BeforeChar: boolean;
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
}

const width = 840;
const a4Height = 1188;
const margin = 44;
const previewScale = 2;
const a4ContentHeight = a4Height - 2 * margin;
const typeface = '"Microsoft YaHei UI", "PingFang SC", sans-serif';
const lyricFont = `18px ${typeface}`;

type TextRun = { text: string; x: number; y: number; font: string; color: string };
type Block = {
  height: number;
  draw(context: CanvasRenderingContext2D, y: number): void;
  group?: symbol;
  keepWithNext?: boolean;
  lineIndex?: number;
  tabSection?: number;
  boxes?: ReturnType<typeof layoutTabRows>[number]["boxes"];
};

export interface ScoreLayout {
  title: string;
  blocks: Block[];
  pages: Block[][];
  continuousHeight: number;
  fitsPng: boolean;
}

function wrap(text: string, context: CanvasRenderingContext2D) {
  const rows = [];
  let start = 0;
  let row = "";
  for (const character of text) {
    if (row && context.measureText(row + character).width > width - 2 * margin) {
      rows.push({ start, text: row });
      start += row.length;
      row = "";
    }
    row += character;
  }
  rows.push({ start, text: row });
  return rows;
}

export function fitsSingleLyricRow(context: CanvasRenderingContext2D, line: Line) {
  const available = width - 2 * margin;
  context.font = lyricFont;
  if ([line.Text, ...line.AltLyrics].some((text) => context.measureText(text).width > available)) return false;
  let occupied = -2;
  return line.Chords.every((chord) => {
    context.font = lyricFont;
    const x = Math.max(0, context.measureText(line.Text.slice(0, chord.Position)).width - (chord.BeforeChar ? 8 : 0));
    context.font = `bold 14px ${typeface}`;
    if (x < occupied + 2) return false;
    occupied = x + context.measureText(chord.Name).width;
    return occupied <= available;
  });
}

function textBlock(height: number, runs: TextRun[], group?: symbol): Block {
  return {
    height,
    group,
    draw(context, top) {
      for (const run of runs) {
        context.font = run.font;
        context.fillStyle = run.color;
        context.fillText(run.text, run.x, top + run.y);
      }
    },
  };
}

function lyricBlocks(line: Line, context: CanvasRenderingContext2D): Block[] {
  const group = Symbol();
  context.font = lyricFont;
  const rows = wrap(line.Text, context);
  const blocks = rows.map((row, index) => {
    const runs: TextRun[] = [];
    const heading = index === 0 ? line.PartTitle : undefined;
    const top = heading ? 20 : 0;
    const add = (text: string, y: number, font: string, color: string, x = margin) =>
      runs.push({ text, x, y, font, color });
    if (heading) add(heading, 20, `bold 14px ${typeface}`, "#3F3F46");
    const end = rows[index + 1]?.start ?? line.Text.length + 1;
    for (const chord of line.Chords) {
      if (chord.Position < row.start || chord.Position >= end) continue;
      const offset = chord.Position - row.start;
      const chordX = margin + context.measureText(row.text.slice(0, offset)).width;
      add(chord.Name, top + 28, `bold 14px ${typeface}`, "#236B46",
        chord.BeforeChar ? Math.max(margin, chordX - 8) : chordX);
    }
    add(row.text, top + 53, lyricFont, "#18181B");
    return textBlock(top + 53, runs, group);
  });
  for (const lyric of line.AltLyrics) {
    for (const row of wrap(lyric, context)) {
      blocks.push(textBlock(24, [{ text: row.text, x: margin, y: 24, font: lyricFont, color: "#3F3F46" }], group));
    }
  }
  // Give the bottom line room for descenders when this stanza ends a page.
  blocks[blocks.length - 1].height += 5;
  return blocks;
}

function paginate(blocks: Block[]): Block[][] {
  const pages: Block[][] = [[]];
  let used = 0;
  let groupEnd = 0;
  for (const [index, block] of blocks.entries()) {
    let height = block.height;
    if (index >= groupEnd) {
      groupEnd = index + 1;
      while (block.group && blocks[groupEnd]?.group === block.group) {
        height += blocks[groupEnd++].height;
      }
      if (block.keepWithNext && blocks[groupEnd]) height += blocks[groupEnd].height;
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

function orderedBlocks(score: Score, context: CanvasRenderingContext2D): Block[] {
  const heading: TextRun[] = [
    { text: score.Title || "未命名歌曲", x: margin, y: 24, font: `bold 24px ${typeface}`, color: "#18181B" },
  ];
  const key = score.SelectedKey?.trim() || score.OriginalKey?.trim();
  const details = [score.Artist, key ? `1 = ${key}` : "", score.Capo].filter(Boolean).join(" · ");
  if (details) heading.push(
    { text: details, x: margin, y: 50, font: `14px ${typeface}`, color: "#71717A" });
  const blocks: Block[] = [{ ...textBlock(details ? 76 : 50, heading), keepWithNext: true }];
  const sections = score.ShowTabSections === false ? [] : score.TabSections.map((section, index) => ({ section, index }));
  const addTab = ({ section, index }: (typeof sections)[number]) => {
    for (const row of layoutTabRows(section, margin, width - 2 * margin - 20)) blocks.push({ ...row, tabSection: index });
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
  for (const [lineIndex, line] of score.Lines.entries()) {
    for (const block of lyricBlocks(line, context)) blocks.push({ ...block, lineIndex });
    interludes.get(lineIndex)?.forEach(addTab);
  }
  after.forEach(addTab);
  return blocks;
}

export function tabPreviewBoxes(layout: ScoreLayout, section: number, pageIndex?: number) {
  const blocks = pageIndex === undefined ? layout.blocks : layout.pages[pageIndex];
  const height = pageIndex === undefined ? layout.continuousHeight : a4Height;
  let y = margin;
  return blocks.flatMap((block) => {
    const top = y;
    y += block.height;
    if (block.tabSection !== section || !block.boxes) return [];
    return block.boxes.map((box) => ({
      ...box, xPercent: box.left * 100 / width, yPercent: (top + box.top) * 100 / height,
      widthPercent: box.width * 100 / width, heightPercent: box.height * 100 / height,
    }));
  });
}

export function hitTestScore(
  layout: ScoreLayout,
  yRatio: number,
  pageIndex?: number,
): { kind: "line"; lineIndex: number } | { kind: "tab"; tabSection: number } | null {
  const blocks = pageIndex === undefined ? layout.blocks : layout.pages[pageIndex];
  const height = pageIndex === undefined ? layout.continuousHeight : a4Height;
  const targetY = yRatio * height;
  let y = margin;
  for (const block of blocks) {
    const bottom = y + block.height;
    if (targetY >= y && targetY <= bottom) {
      if (block.lineIndex !== undefined) return { kind: "line", lineIndex: block.lineIndex };
      if (block.tabSection !== undefined) return { kind: "tab", tabSection: block.tabSection };
      return null;
    }
    y = bottom;
  }
  return null;
}

export function layoutScore(canvas: HTMLCanvasElement, score: Score): ScoreLayout {
  const context = canvas.getContext("2d");
  if (!context) throw new Error("无法绘制谱面。");
  const blocks = orderedBlocks(score, context);
  const continuousHeight = blocks.reduce((total, block) => total + block.height, 2 * margin);
  return {
    title: score.Title || "未命名歌曲", blocks, pages: paginate(blocks),
    continuousHeight, fitsPng: continuousHeight * previewScale <= 16384,
  };
}

export function drawScore(
  canvas: HTMLCanvasElement, layout: ScoreLayout, pageIndex?: number, scale = previewScale,
) {
  const blocks = pageIndex === undefined ? layout.blocks : layout.pages[pageIndex];
  const height = pageIndex === undefined ? layout.continuousHeight : a4Height;
  if (height * scale > 16384) throw new Error("谱面超过单张 PNG 的高度上限。");
  canvas.width = width * scale;
  canvas.height = height * scale;
  canvas.setAttribute("aria-label", layout.title);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("无法绘制谱面。");
  context.scale(scale, scale);
  context.fillStyle = "#FFFFFF";
  context.fillRect(0, 0, width, height);
  let top = margin;
  for (const block of blocks) {
    block.draw(context, top);
    top += block.height;
  }
  if (pageIndex !== undefined) {
    context.fillStyle = "#71717A";
    context.font = `11.5px ${typeface}`;
    context.textAlign = "center";
    context.fillText(`${pageIndex + 1} / ${layout.pages.length}`, width / 2, height - 17);
  }
}
