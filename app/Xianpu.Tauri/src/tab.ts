type LegacyEnum = string | number;

export interface TabNote {
  Column: number;
  StringIndex: number;
  Fret: string;
  GraceFret?: string;
  GraceLink?: LegacyEnum;
  LinkToNext?: LegacyEnum;
  Technique?: LegacyEnum;
  BendCurve?: { Position: number; Semitones: number }[];
}

interface TabColumnMeta {
  Column: number;
  Duration?: LegacyEnum;
  IsRest: boolean;
  Dotted?: boolean;
  TupletGroup?: number;
  Strum?: LegacyEnum;
  PalmMute?: boolean;
  LetRing?: boolean;
  Accent?: boolean;
}

export interface TabBar {
  ColumnCount: number;
  Marker?: string;
  TimeSignature?: string;
  PickupTicks?: number;
  RepeatStart?: boolean;
  RepeatEnd?: boolean;
  RepeatCount?: number;
  AlternateEnding?: number;
  Notes: TabNote[];
  ChordMarks?: { Column: number; Text: string }[] | null;
  ColumnMetas: TabColumnMeta[];
}

export interface TabSection {
  Title?: string;
  Kind?: LegacyEnum;
  TimeSignature?: string;
  InsertAfterLineIndex?: number;
  OpenStringMidi?: number[] | null;
  CapoFretOverride?: number;
  ShowRhythmStems?: boolean;
  ColumnsPerBar: number;
  Bars: TabBar[];
}

export const tabTechniques = ["", "全推", "半推", "回落", "泛音", "人工泛音", "揉弦", "闷音", "滑入", "滑出",
  "半推回落", "点弦", "推弦揉弦", "预推", "预推回落", "宽揉弦", "捏泛音"];
const techniqueNames = ["None", "BendFull", "BendHalf", "BendRelease", "NaturalHarmonic", "ArtificialHarmonic",
  "Vibrato", "GhostNote", "SlideIn", "SlideOut", "BendHalfRelease", "Tap", "BendFullVibrato",
  "PreBend", "PreBendRelease", "WideVibrato", "PinchHarmonic"];
const links = ["", "H", "P", "/", "连"];
const linkNames = ["None", "HammerOn", "PullOff", "Slide", "Tie"];
export const tabLinkOptions = ["", "击弦", "勾弦", "滑弦", "连音"];

function enumIndex(value: LegacyEnum | undefined, names: string[]) {
  const index = typeof value === "number" ? value : names.indexOf(value ?? "");
  return Number.isInteger(index) && index >= 0 && index < names.length ? index : 0;
}

export function tabArticulation(note: TabNote | undefined) {
  return { technique: enumIndex(note?.Technique, techniqueNames), link: enumIndex(note?.LinkToNext, linkNames) };
}
const strums = ["", "↓", "↑", "×", "琶音", "打板"];
const strumNames = ["None", "Down", "Up", "Mute", "Arpeggio", "Slap"];
const durations = new Map<string | number, number>([
  ["Whole", 1], ["Half", 2], ["Quarter", 4], ["Eighth", 8],
  ["Sixteenth", 16], ["ThirtySecond", 32], ["SixtyFourth", 64],
  ...[1, 2, 4, 8, 16, 32, 64].map((value): [number, number] => [value, value]),
]);

export function tabDuration(meta: TabColumnMeta | undefined) {
  return durations.get(meta?.Duration ?? "") ?? 0;
}

const staffTop = 48;
const spacing = 14;
const rowHeight = 155;
const mono = '"Cascadia Mono", Consolas, monospace';
const sans = '"Microsoft YaHei UI", "PingFang SC", sans-serif';
const ink = "#18181B";
const muted = "#3F3F46";
const green = "#236B46";

export function tabKind(section: TabSection) {
  if (section.Kind === 2 || section.Kind === "Outro") return "outro";
  if (section.Kind === 1 || section.Kind === "Interlude") return "interlude";
  return "intro";
}

export function tabTitle(section: TabSection): string {
  return section.Title?.trim() || { intro: "前奏", interlude: "间奏", outro: "尾奏" }[tabKind(section)];
}

export function tabColumns(section: TabSection, bar: TabBar): number {
  const fallback = section.ColumnsPerBar > 0 ? Math.max(4, section.ColumnsPerBar) : 8;
  return Math.min(64, bar.ColumnCount > 0 ? bar.ColumnCount : fallback);
}

type Fragment = { bar: TabBar; index: number; first: number; end: number; columns: number; width: number };
type NoteAnchor = { note: TabNote; bar: number; x: number };

function visibleNotes(part: Fragment): TabNote[] {
  const cells = new Map<string, TabNote>();
  for (const note of part.bar.Notes) {
    if (note.Column >= part.first && note.Column < part.end &&
        note.StringIndex >= 0 && note.StringIndex < 6 && note.Fret.trim()) {
      cells.set(`${note.Column}/${note.StringIndex}`, note);
    }
  }
  return [...cells.values()];
}

function noteX(part: Fragment, x: number, column: number) {
  return x + 13 + (column - part.first + 0.5) * (part.width - 26) / (part.end - part.first);
}

function tabRows(section: TabSection, width: number): Fragment[][] {
  const rows: Fragment[][] = [[]];
  let occupied = 0;
  const maxColumns = Math.max(1, Math.floor((width - 26) / 24));
  for (const [index, bar] of section.Bars.entries()) {
    const columns = tabColumns(section, bar);
    for (let first = 0; first < columns; first += maxColumns) {
      const end = Math.min(first + maxColumns, columns);
      const fragmentWidth = Math.max(136, 26 + (end - first) * 24);
      if (occupied && occupied + fragmentWidth > width) {
        rows.push([]);
        occupied = 0;
      }
      rows[rows.length - 1].push({ bar, index, first, end, columns, width: fragmentWidth });
      occupied += fragmentWidth;
    }
  }
  return section.Bars.length ? rows : [];
}

function drawLine(context: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number) {
  context.beginPath();
  context.moveTo(x1, y1);
  context.lineTo(x2, y2);
  context.stroke();
}

function label(context: CanvasRenderingContext2D, value: string, x: number, y: number, color = ink, font = `12px ${sans}`) {
  context.fillStyle = color;
  context.font = font;
  context.fillText(value, x, y);
}

function dot(context: CanvasRenderingContext2D, x: number, y: number) {
  context.beginPath();
  context.arc(x, y, 1.55, 0, Math.PI * 2);
  context.fill();
}

function enumLabel(value: LegacyEnum | undefined, names: string[], labels: string[]) {
  return labels[enumIndex(value, names)] ?? "";
}

function drawFragment(
  context: CanvasRenderingContext2D, section: TabSection, part: Fragment, x: number,
  y: number, notes: TabNote[], anchors: NoteAnchor[],
) {
  const { bar, first, end, columns, width, index } = part;
  const right = x + width;
  const top = y + staffTop;
  const bottom = top + spacing * 5;
  const cellX = (column: number) => noteX(part, x, column);
  context.strokeStyle = muted;
  context.fillStyle = muted;
  if (first === 0) {
    drawLine(context, x, top, x, bottom);
    const meter = bar.TimeSignature || (index === 0 ? section.TimeSignature || "4/4" : "");
    const heading = [String(index + 1), meter, bar.PickupTicks ? "弱起" : "", bar.Marker].filter(Boolean).join(" · ");
    context.save();
    context.beginPath();
    context.rect(x + 1, y, width - 3, rowHeight);
    context.clip();
    label(context, heading, x + 4, y + 16, muted);
    if (bar.AlternateEnding) label(context, `${bar.AlternateEnding}.`, right - 24, y + 16, green);
    context.restore();
    if (bar.RepeatStart) {
      drawLine(context, x + 3, top, x + 3, bottom);
      dot(context, x + 7, top + 2 * spacing);
      dot(context, x + 7, bottom - 2 * spacing);
    }
  } else {
    label(context, `${index + 1}（续）`, x + 4, y + 16, muted);
  }
  if (end === columns) {
    drawLine(context, right, top, right, bottom);
    if (bar.RepeatEnd) {
      drawLine(context, right - 3, top, right - 3, bottom);
      dot(context, right - 7, top + 2 * spacing);
      dot(context, right - 7, bottom - 2 * spacing);
      if ((bar.RepeatCount ?? 2) > 2) label(context, `×${bar.RepeatCount}`, right - 20, y + 31, muted);
    }
  }
  for (const mark of bar.ChordMarks ?? []) {
    if (mark.Column >= first && mark.Column < end) {
      label(context, mark.Text, cellX(mark.Column) - 8, y + 32, green);
    }
  }
  for (const note of notes) {
    const link = enumLabel(note.LinkToNext, linkNames, links);
    if (!link) continue;
    const startX = cellX(note.Column);
    const next = anchors.find((anchor) =>
      anchor.x > startX && anchor.note.StringIndex === note.StringIndex && anchor.bar <= index + 1);
    const endX = next?.x ?? right - 4;
    const stringY = top + note.StringIndex * spacing;
    context.beginPath();
    context.moveTo(startX, stringY - 1);
    context.quadraticCurveTo((startX + endX) / 2, stringY - 13, endX, stringY - 1);
    context.stroke();
    label(context, link, (startX + endX) / 2 - 3, stringY - 10, green, `10px ${sans}`);
  }
  for (const note of notes) {
    const center = cellX(note.Column);
    const stringY = top + note.StringIndex * spacing;
    context.font = `bold 13px ${mono}`;
    const fretWidth = context.measureText(note.Fret).width;
    context.fillStyle = "#FFFFFF";
    context.fillRect(center - fretWidth / 2 - 2, stringY - 7, fretWidth + 4, 14);
    label(context, note.Fret, center - fretWidth / 2, stringY + 4, ink, `bold 13px ${mono}`);
    const bend = note.BendCurve?.reduce((maximum, point) => Math.max(maximum, point.Semitones), 0);
    const technique = bend ? `↑${bend}` : enumLabel(note.Technique, techniqueNames, tabTechniques);
    if (technique) label(context, technique, center + fretWidth / 2 + 1, stringY - 3, green, `9px ${sans}`);
    if (note.GraceFret) label(context, note.GraceFret, center - fretWidth / 2 - 9, stringY - 3, muted, `9px ${mono}`);
  }
  if (section.ShowRhythmStems !== false) {
    for (const meta of bar.ColumnMetas) {
      if (meta.Column < first || meta.Column >= end) continue;
      const duration = durations.get(meta.Duration ?? "");
      const center = cellX(meta.Column);
      const symbol = meta.IsRest ? "休" : duration ? `${duration}${meta.Dotted ? "·" : ""}` : "";
      const extra = [enumLabel(meta.Strum, strumNames, strums), meta.PalmMute ? "P.M." : "",
        meta.LetRing ? "L.R." : "", meta.Accent ? ">" : "", meta.TupletGroup ? String(meta.TupletGroup) : ""].filter(Boolean).join(" ");
      if (duration && !meta.IsRest && duration >= 2) drawLine(context, center, bottom + 6, center, bottom + 15);
      if (symbol) label(context, symbol, center - 4, bottom + 27, muted, `10px ${mono}`);
      if (extra) label(context, extra, center - 4, bottom + 38, muted, `9px ${mono}`);
    }
  }
}

export function layoutTabRows(section: TabSection, x: number, width: number) {
  const rows = tabRows(section, width);
  return rows.map((row, index) => {
    let left = x + 20;
    const boxes = row.map((part) => {
      const box = {
        bar: part.index, left, width: part.width, first: part.first, end: part.end,
        top: staffTop + (index === 0 ? 35 : 0), height: 5 * spacing,
      };
      left += part.width;
      return box;
    });
    return {
      height: rowHeight + (index === 0 ? 35 : 0),
      boxes,
      draw(context: CanvasRenderingContext2D, y: number) {
        const rowY = index === 0 ? y + 35 : y;
        if (index === 0) label(context, tabTitle(section), x, y + 25, ink, `bold 14px ${sans}`);
        const left = x + 20;
        const right = left + row.reduce((occupied, part) => occupied + part.width, 0);
        context.strokeStyle = "#71717A";
        for (let string = 0; string < 6; string++) {
          const lineY = rowY + staffTop + string * spacing;
          drawLine(context, left, lineY, right, lineY);
          label(context, String(string + 1), x + 2, lineY + 3, muted, `10px ${mono}`);
        }
        let fragmentX = left;
        const geometries = row.map((part) => {
          const geometry = { part, x: fragmentX, notes: visibleNotes(part) };
          fragmentX += part.width;
          return geometry;
        });
        const anchors = geometries.flatMap(({ part, x, notes }) => notes
          .filter((note) => !part.bar.ColumnMetas.some((meta) => meta.Column === note.Column && meta.IsRest))
          .map((note) => ({ note, x: noteX(part, x, note.Column), bar: part.index })))
          .sort((a, b) => a.x - b.x);
        for (const { part, x, notes } of geometries) {
          drawFragment(context, section, part, x, rowY, notes, anchors);
        }
      },
    };
  });
}
