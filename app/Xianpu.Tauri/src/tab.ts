import { fillRoundedRect, type ScorePaint } from "./score-paint";
import { lightScorePalette, type ScorePalette } from "./score-palette";
import { guitarTunings, noteName } from "./tunings";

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
  AlternateEndingMask?: number;
  GpRouteOrdinal?: number;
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
  GpPlaybackOrder?: number[];
  GpRouteBarCount?: number;
  ColumnsPerBar: number;
  Bars: TabBar[];
}

export function tabEndingMask(bar?: TabBar): number {
  const mask = bar?.AlternateEndingMask;
  if (typeof mask === "number" && Number.isInteger(mask) && mask > 0 && mask <= 0xff) return mask;
  const ending = bar?.AlternateEnding;
  return ending === 1 || ending === 2 ? 1 << (ending - 1) : 0;
}

export function tabTuning(section: TabSection | undefined): number[] {
  const tuning = section?.OpenStringMidi;
  return tuning?.length === 6 && tuning.every((pitch) => Number.isInteger(pitch) && pitch >= 0 && pitch <= 127)
    ? tuning : guitarTunings.standard.midi;
}

export const tabTechniques = ["", "全推", "半推", "回落", "泛音", "人工泛音", "揉弦", "闷音", "滑入", "滑出",
  "半推回落", "点弦", "推弦揉弦", "预推", "预推回落", "宽揉弦", "捏泛音"];
const techniqueNames = ["None", "BendFull", "BendHalf", "BendRelease", "NaturalHarmonic", "ArtificialHarmonic",
  "Vibrato", "GhostNote", "SlideIn", "SlideOut", "BendHalfRelease", "Tap", "BendFullVibrato",
  "PreBend", "PreBendRelease", "WideVibrato", "PinchHarmonic"];
const linkMarks = ["", "H", "P", "S", ""];
const linkNames = ["None", "HammerOn", "PullOff", "Slide", "Tie"];
export const tabLinkOptions = ["", "击弦", "勾弦", "滑弦", "连音"];

function enumIndex(value: LegacyEnum | undefined, names: string[]) {
  const index = typeof value === "number" ? value : names.indexOf(value ?? "");
  return Number.isInteger(index) && index >= 0 && index < names.length ? index : 0;
}

export function tabArticulation(note: TabNote | undefined) {
  return { technique: enumIndex(note?.Technique, techniqueNames), link: enumIndex(note?.LinkToNext, linkNames),
    graceLink: enumIndex(note?.GraceLink, linkNames) || 3 };
}
const strums = ["", "↓", "↑", "×", "琶音", "打板"];
const strumNames = ["None", "Down", "Up", "Mute", "Arpeggio", "Slap"];
export const tabStrumOptions = ["无", "下扫（6→1）", "上扫（1→6）", "切音 ×", "琶音", "拍弦打板"];

export function tabColumnExpression(meta: TabColumnMeta | undefined) {
  const tuplet = meta?.TupletGroup ?? 0;
  return {
    tuplet: Number.isInteger(tuplet) && tuplet >= 2 && tuplet <= 7 ? tuplet : 0,
    strum: enumIndex(meta?.Strum, strumNames),
    accent: meta?.Accent === true,
    palmMute: meta?.PalmMute === true,
    letRing: meta?.LetRing === true,
  };
}
const durations = new Map<string | number, number>([
  ["Whole", 1], ["Half", 2], ["Quarter", 4], ["Eighth", 8],
  ["Sixteenth", 16], ["ThirtySecond", 32], ["SixtyFourth", 64],
  ...[1, 2, 4, 8, 16, 32, 64].map((value): [number, number] => [value, value]),
]);

export function tabDuration(meta: TabColumnMeta | undefined) {
  return durations.get(meta?.Duration ?? "") ?? 0;
}

export function tabColumnMark(meta: TabColumnMeta | undefined) {
  if (!meta) return "";
  const { strum, palmMute, letRing, accent, tuplet } = tabColumnExpression(meta);
  return [meta.IsRest ? "休止" : strums[strum], meta.Dotted ? "附点" : "", tuplet || "", !meta.IsRest && palmMute ? "P.M." : "",
    !meta.IsRest && letRing ? "L.R." : "", !meta.IsRest && accent ? ">" : ""].filter(Boolean).join(" ");
}

const spacing = 10;
const barPadding = 8;
const tabPrefix = 39;
const sectionHeading = 25;
const tabLayoutScale = 0.7;
const mono = '"Cascadia Mono", Consolas, monospace';
const sans = '"Microsoft YaHei UI", "PingFang SC", sans-serif';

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

type Fragment = { bar: TabBar; index: number; first: number; end: number; columns: number; width: number; weights: number[]; meter?: string };
export type TabStaffBox = { bar: number; left: number; width: number; first: number; end: number; top: number; height: number; offsets: number[] };

type NoteAnchor = { note: TabNote; bar: number; row: number; x: number };
type LinkSegment = { from: number; to: number; string: number; mark: string; slide: number; edge?: "outgoing" | "incoming" | "through" };

function pitchedFret(note: TabNote) {
  const match = /^\d+/.exec(note.Fret.trimStart());
  return match && Number(match[0]) <= 36 ? Number(match[0]) : undefined;
}

function blocksTabLink(section: TabSection, anchor: NoteAnchor, next: NoteAnchor) {
  for (let index = anchor.bar; index <= next.bar; index++) {
    const bar = section.Bars[index];
    const after = index === anchor.bar ? anchor.note.Column : -1;
    const before = index === next.bar ? next.note.Column : Infinity;
    if (bar.ColumnMetas.some((mark) => mark.Column >= after && mark.Column <= before &&
      (mark.IsRest || tabColumnExpression(mark).strum === 3))) return true;
  }
  const ends = tabEndingMask(section.Bars[anchor.bar]);
  const starts = tabEndingMask(section.Bars[next.bar]);
  return anchor.bar !== next.bar && !!ends && !!starts && !(ends & starts);
}

function linkFretInset(note: TabNote, leading: boolean) {
  const digitWidth = Array.from(displayFret(note)).length * 3 + 1.5;
  const grace = leading ? note.GraceFret?.trim() : undefined;
  return digitWidth + (grace ? 7 + Array.from(grace).length * 4.5 : 0);
}
const bendTechniques = new Set([1, 2, 3, 10, 12, 13, 14]);

function displayFret(note: TabNote) {
  const { technique } = tabArticulation(note);
  if ([4, 5, 16].includes(technique)) return `<${note.Fret}>`;
  if (technique === 7) return `(${note.Fret})`;
  return note.Fret;
}

function visibleNotes(part: Fragment): TabNote[] {
  const cells = new Map<string, TabNote>();
  const rests = new Set(part.bar.ColumnMetas.filter((meta) => meta.IsRest).map((meta) => meta.Column));
  for (const note of part.bar.Notes) {
    if (note.Column >= part.first && note.Column < part.end &&
        note.StringIndex >= 0 && note.StringIndex < 6 && note.Fret.trim() && !rests.has(note.Column)) {
      cells.set(`${note.Column}/${note.StringIndex}`, note);
    }
  }
  return [...cells.values()];
}

export function tabColumnOffset(box: { first: number; end: number; offsets: number[] }, column: number) {
  const index = Math.max(0, Math.min(box.end - box.first, column - box.first));
  const start = Math.floor(index);
  return box.offsets[start] + (index - start) * ((box.offsets[start + 1] ?? box.offsets[start]) - box.offsets[start]);
}

export function hitTabStaff(boxes: readonly TabStaffBox[], width: number, height: number,
  bounds: { left: number; top: number; width: number; height: number }, clientX: number, clientY: number) {
  if (bounds.width <= 0 || bounds.height <= 0) return null;
  const x = (clientX - bounds.left) * width / bounds.width;
  const y = (clientY - bounds.top) * height / bounds.height;
  for (const box of boxes) {
    const relative = x - box.left, spacing = box.height / 5;
    if (relative < box.offsets[0] || relative >= box.offsets[box.end - box.first] ||
      y < box.top - spacing / 2 || y >= box.top + box.height + spacing / 2) continue;
    let low = 0, high = box.offsets.length - 1;
    while (low + 1 < high) {
      const middle = Math.floor((low + high) / 2);
      if (box.offsets[middle] <= relative) low = middle;
      else high = middle;
    }
    return { bar: box.bar, column: box.first + low, string: Math.round((y - box.top) / spacing) };
  }
  return null;
}

function columnWidths(bar: TabBar, columns: number) {
  const notes = Array.from({ length: columns }, () => [] as TabNote[]);
  for (const note of bar.Notes) if (note.Fret.trim()) notes[note.Column]?.push(note);
  const rests = new Set(bar.ColumnMetas.filter((meta) => meta.IsRest).map((meta) => meta.Column));
  const marks = new Map(bar.ColumnMetas.filter((meta) => {
    const expression = tabColumnExpression(meta);
    return !meta.IsRest && (expression.strum || expression.palmMute || expression.letRing || expression.accent);
  }).map((meta) => [meta.Column, meta]));
  const chords = new Map((bar.ChordMarks ?? []).map((mark) => [mark.Column, mark.Text.trim()]));
  let empty = 0;
  return notes.map((items, column) => {
    const chord = chords.get(column);
    const chordWidth = chord ? Math.min(42, 9 + chord.length * 4.1) : 0;
    if (!items.length && !rests.has(column) && !marks.has(column) && !chordWidth) {
      empty++;
      return columns <= 8 ? 8.4 : empty === 1 ? 6.4 : empty === 2 ? 4.2 : 2.7;
    }
    empty = 0;
    const mark = marks.get(column);
    const markWidth = mark ? 12 + (mark.PalmMute ? 10 : 0) + (mark.LetRing ? 10 : 0) : 0;
    return Math.max(items.length ? 0 : 12.4, markWidth, chordWidth, ...items.map((note) => {
      const { technique, link } = tabArticulation(note);
      const textLength = displayFret(note).length;
      const need = 11.2 + (textLength - 1) * 4.4 + (note.GraceFret?.trim() ? 22 + note.GraceFret.trim().length * 5 : 0)
        + ([1, 2, 3, 8, 9, 10, 12, 13, 14].includes(technique) ? 7 : 0) + (link ? 3 : 0);
      const hasNeighbor = [notes[column - 1], notes[column + 1]].some((group) =>
        group?.some((other) => other.StringIndex === note.StringIndex));
      // Leave visible daylight between closely repeated fret digits on the same string.
      return hasNeighbor ? Math.max(need, (textLength * 6.2 + 2) / tabLayoutScale) : need;
    }));
  });
}

function barMeter(section: TabSection, index: number) {
  return section.Bars[index]?.TimeSignature || section.TimeSignature || "4/4";
}

function meterParts(text: string): [number, number] {
  const match = /^(\d{1,2})\s*\/\s*(\d{1,2})$/.exec(text.trim());
  return match && Number(match[1]) > 0 && Number(match[2]) > 0 ? [Number(match[1]), Number(match[2])] : [4, 4];
}

export function tabRhythmMarks(section: TabSection, bar: TabBar) {
  const columns = tabColumns(section, bar);
  const [numerator, denominator] = meterParts(bar.TimeSignature || section.TimeSignature || "4/4");
  const nominal = numerator * 4 / denominator;
  const pickup = (bar.PickupTicks ?? 0) / 960;
  const length = pickup > 0 && pickup < nominal ? pickup : nominal;
  const meta = new Map(bar.ColumnMetas.map((mark) => [mark.Column, mark]));
  const active = new Set<number>();
  for (const note of bar.Notes) if (note.StringIndex >= 0 && note.StringIndex < 6 && note.Fret.trim()) active.add(note.Column);
  for (const mark of meta.values()) if (mark.IsRest || tabColumnExpression(mark).strum) active.add(mark.Column);
  const ordered = [...active].filter((column) => Number.isInteger(column) && column >= 0 && column < columns).sort((a, b) => a - b);
  return ordered.map((column, index) => {
    const mark: TabColumnMeta = meta.get(column) ?? { Column: column, IsRest: false };
    const span = (ordered[index + 1] ?? columns) - column;
    const quarter = span * length / columns;
    const duration = tabDuration(mark) || (quarter >= 3.5 ? 1 : quarter >= 1.75 ? 2 : quarter >= .85 ? 4
      : quarter <= .078 && columns >= 48 ? 64 : quarter <= .155 && columns >= 28 ? 32 : quarter <= .34 && columns >= 12 ? 16 : 8);
    return { ...mark, duration, span };
  });
}

// Keep beat groupings and tuplet groups distinct, including in compound meters.
export function tabRhythmGroups(section: TabSection, bar: TabBar) {
  const marks = tabRhythmMarks(section, bar);
  const [num, den] = meterParts(bar.TimeSignature || section.TimeSignature || "4/4");
  const beats = den === 8 && num % 3 === 0 ? num / 3 : num;
  const columns = tabColumns(section, bar);
  const nominal = num * 4 / den;
  const pickup = (bar.PickupTicks ?? 0) / 960;
  const effective = pickup > 0 && pickup < nominal ? pickup : nominal;
  let previousTuplet = 0, tupleStart = -1, tupleSize = 0;
  return marks.map((mark, i) => {
    const tuplet = tabColumnExpression(mark).tuplet;
    if (tuplet && (tuplet !== previousTuplet || tupleSize >= tuplet || marks[i - 1]?.Column !== mark.Column - 1)) {
      tupleStart = mark.Column;
      tupleSize = 0;
    }
    previousTuplet = tuplet;
    tupleSize = tuplet ? tupleSize + 1 : 0;
    const beat = Math.floor((nominal - effective + mark.Column * effective / columns) * beats / nominal + 1e-8);
    return { ...mark, group: tuplet ? "t" + tupleStart : "b" + beat };
  });
}

function fragmentPadding(bar: TabBar, first: number, end: number, columns: number, meter?: string) {
  const graceAtStart = bar.Notes.some((note) => note.Column === first &&
    (note.GraceFret?.trim() || tabArticulation(note).technique === 8));
  return {
    left: barPadding + (first === 0 && bar.RepeatStart ? 4 : 0) + (meter ? 19 : 0) + (graceAtStart ? 8 : 0),
    right: barPadding + (end === columns && bar.RepeatEnd ? 4 : 0),
  };
}

function tabRows(section: TabSection, width: number, maxFragments: number): Fragment[][] {
  const parts: Fragment[] = [];
  for (const [index, bar] of section.Bars.entries()) {
    const columns = tabColumns(section, bar);
    const weights = columnWidths(bar, columns).map((need) => need * tabLayoutScale);
    const meter = index > 0 && barMeter(section, index) !== barMeter(section, index - 1) ? barMeter(section, index) : undefined;
    const floor = Math.max(columns <= 4 ? 96 : columns <= 8 ? 132 : 156, (bar.ChordMarks?.length ?? 0) * 42) * tabLayoutScale;
    const [num, den] = meterParts(barMeter(section, index));
    const beats = den === 8 && num % 3 === 0 ? num / 3 : num;
    const offsets = [0];
    for (const weight of weights) offsets.push(offsets.at(-1)! + weight);
    const joins = new Set<number>();
    const ordered = visibleNotes({ bar, index, first: 0, end: columns, columns, width, weights }).sort((a, b) => a.Column - b.Column);
    const previous: (TabNote | undefined)[] = new Array(6);
    for (const note of ordered) {
      const from = previous[note.StringIndex];
      if (from && tabArticulation(from).link) for (let split = from.Column + 1; split <= note.Column; split++) joins.add(split);
      previous[note.StringIndex] = note;
    }
    const tuplets = new Set<number>();
    const tupleByColumn = new Map(bar.ColumnMetas.map((mark) => [mark.Column, tabColumnExpression(mark).tuplet]));
    for (let column = 0; column < columns;) {
      const length = tupleByColumn.get(column) || 0;
      if (!length) { column++; continue; }
      let count = 1;
      while (count < length && tupleByColumn.get(column + count) === length) {
        tuplets.add(column + count);
        count++;
      }
      column += count;
    }
    for (let first = 0; first < columns;) {
      const fragmentMeter = first === 0 ? meter : undefined;
      const required = (end: number) => {
        const { left, right } = fragmentPadding(bar, first, end, columns, fragmentMeter);
        return offsets[end] - offsets[first] + left + right;
      };
      let limit = first + 1;
      while (limit < columns && required(limit + 1) <= width) limit++;
      let end = limit;
      if (limit < columns) {
        let best = -Infinity;
        for (let split = limit; split > first; split--) {
          const fill = required(split) / Math.max(1, required(limit));
          if (fill < .63) break;
          const before = Math.floor((split - 1) * beats / columns), after = Math.floor(split * beats / columns);
          const score = fill + (before !== after ? .48 : 0) - (joins.has(split) ? .65 : 0) - (tuplets.has(split) ? 1.6 : 0);
          if (score > best) { best = score; end = split; }
        }
      }
      parts.push({ bar, index, first, end, columns, width: Math.min(width, Math.max(first === 0 && end === columns ? floor : 0, required(end))),
        weights: weights.slice(first, end), meter: fragmentMeter });
      first = end;
    }
  }
  // Match the desktop layout's priorities: fewer rows, then fewer isolated bars.
  const best = Array.from({ length: parts.length + 1 }, () => ({ rows: 0, cost: 0, count: 0 }));
  for (let first = parts.length - 1; first >= 0; first--) {
    let total = 0;
    let choice = { rows: Infinity, cost: Infinity, count: 1 };
    for (let count = 1; count <= maxFragments && first + count <= parts.length; count++) {
      total += parts[first + count - 1].width;
      if (count > 1 && (total > width || parts[first + count - 2].end < parts[first + count - 2].columns)) break;
      const tail = best[first + count];
      const rows = tail.rows + 1;
      const cost = tail.cost + 4 * (1 - total / width) ** 2 + (count === 1 && parts.length > 1 ? 10 : 0);
      if (rows < choice.rows || (rows === choice.rows && cost <= choice.cost)) choice = { rows, cost, count };
    }
    best[first] = choice;
  }
  const rows = [];
  for (let first = 0; first < parts.length;) {
    const count = best[first].count;
    const row = parts.slice(first, first + count);
    const total = row.reduce((sum, part) => sum + part.width, 0);
    rows.push(row.map((part) => ({ ...part, width: width * part.width / total })));
    first += count;
  }
  return rows;
}

function columnOffsets(part: Fragment) {
  const total = part.weights.reduce((sum, weight) => sum + weight, 0);
  const padding = fragmentPadding(part.bar, part.first, part.end, part.columns, part.meter);
  const fit = Math.min(1, Math.max(0, part.width - 1) / (padding.left + padding.right));
  const scale = Math.max(1, part.width - (padding.left + padding.right) * fit) / total;
  let cursor = padding.left * fit;
  return [cursor, ...part.weights.map((weight) => cursor += weight * scale)];
}

function drawLine(context: ScorePaint, x1: number, y1: number, x2: number, y2: number) {
  context.beginPath();
  context.moveTo(x1, y1);
  context.lineTo(x2, y2);
  context.stroke();
}

function label(context: ScorePaint, value: string, x: number, y: number, color: string, font = `12px ${sans}`) {
  context.fillStyle = color;
  context.font = font;
  context.fillText(value, x, y);
}

function dot(context: ScorePaint, x: number, y: number) {
  context.beginPath();
  context.arc(x, y, 1.55, 0, Math.PI * 2);
  context.fill();
}

function drawRest(context: ScorePaint, x: number, y: number, duration: number) {
  if (duration === 1 || duration === 2) {
    context.fillRect(x - 3, y + (duration === 1 ? 0 : -3), 6, 3);
  } else if (duration >= 8) {
    const flags = Math.log2(duration) - 2;
    drawLine(context, x + 2, y - 5, x - 1, y + 6 + (flags - 1) * 2);
    for (let flag = 0; flag < flags; flag++) {
      dot(context, x - 2, y - 4 + flag * 3);
      drawLine(context, x - 1, y - 3 + flag * 3, x + 2, y - 5 + flag * 3);
    }
  } else {
    context.beginPath();
    context.moveTo(x - 1, y - 6);
    context.lineTo(x + 2, y - 2);
    context.lineTo(x - 1, y + 1);
    context.quadraticCurveTo(x + 3, y + 4, x, y + 6);
    context.stroke();
  }
}

function drawRhythm(context: ScorePaint, section: TabSection, part: Fragment,
  cellX: (column: number) => number, top: number, bottom: number, notes: TabNote[], tiedTargets: Set<TabNote>, palette: ScorePalette) {
  const { bar, first, end } = part;
  const marks = tabRhythmGroups(section, bar).filter((mark) => mark.Column >= first && mark.Column < end);
  const tiedOnly = new Set(notes.filter((note) => tiedTargets.has(note)).map((note) => note.Column));
  for (const note of notes) if (!tiedTargets.has(note)) tiedOnly.delete(note.Column);
  const flags = (mark: (typeof marks)[number] | undefined) => mark && !mark.IsRest && !tiedOnly.has(mark.Column)
    ? Math.max(0, Math.log2(mark.duration) - 2) : 0;
  const y = bottom + 15;
  const showStems = section.ShowRhythmStems !== false;
  const joins = (left: (typeof marks)[number] | undefined, right: (typeof marks)[number] | undefined, level: number) =>
    !!left && !!right && left.group === right.group && flags(left) >= level && flags(right) >= level;
  context.save();
  context.lineWidth = 1.05;
  context.strokeStyle = context.fillStyle = palette.ink;
  for (const [index, mark] of marks.entries()) {
    const center = cellX(mark.Column);
    if (mark.IsRest) {
      const restY = top + spacing * 2;
      drawRest(context, center, restY, mark.duration);
      if (mark.Dotted) dot(context, center + 5, restY - 2);
    } else if (showStems && !tiedOnly.has(mark.Column)) {
      if (mark.duration === 1) {
        context.beginPath();
        context.arc(center, y - 2, 2.45, 0, Math.PI * 2);
        context.stroke();
      } else drawLine(context, center, bottom + (mark.duration === 2 ? 9 : 3.5), center, y);
      if (mark.Dotted) dot(context, center + 4.5, y - 3);
      const previous = marks[index - 1], next = marks[index + 1];
      for (let level = 1; level <= flags(mark); level++) {
        const beamY = y - (level - 1) * 2.85;
        if (joins(mark, next, level)) {
          context.fillRect(center, beamY - 1.15, cellX(next.Column) - center, level === 1 ? 1.9 : 1.55);
        } else if (!joins(previous, mark, level)) {
          const leftBeam = joins(previous, mark, 1);
          const rightBeam = joins(mark, next, 1);
          if (leftBeam || rightBeam) {
            const adjacent = cellX((leftBeam ? previous : next).Column);
            const hook = Math.sign(adjacent - center) * Math.min(5.5, Math.abs(adjacent - center) * .44);
            context.fillRect(Math.min(center, center + hook), beamY - 1.15, Math.abs(hook), 1.45);
          } else drawLine(context, center, beamY, center + 4.5, beamY - 2.5);
        }
      }
    }
  }
  const tuplets = [...new Map(bar.ColumnMetas.map((mark) => [mark.Column, mark])).values()]
    .filter((mark) => mark.Column >= first && mark.Column < end && tabColumnExpression(mark).tuplet)
    .sort((a, b) => a.Column - b.Column);
  for (let index = 0; index < tuplets.length;) {
    const mark = tuplets[index];
    const group = tabColumnExpression(mark).tuplet;
    let count = 1;
    while (count < group && tuplets[index + count]?.Column === mark.Column + count &&
      tabColumnExpression(tuplets[index + count]).tuplet === group) count++;
    const left = cellX(mark.Column), right = cellX(tuplets[index + count - 1].Column);
    const center = (left + right) / 2, bracketY = showStems ? y + 7 : bottom + 7;
    if (right - left > 12) {
      drawLine(context, left, bracketY - 2, left, bracketY);
      drawLine(context, left, bracketY, center - 4, bracketY);
      drawLine(context, center + 4, bracketY, right, bracketY);
      drawLine(context, right, bracketY, right, bracketY - 2);
    }
    label(context, String(group), center - 2.5, bracketY + 2, palette.secondary, `8px ${mono}`);
    index += count;
  }
  context.restore();
}

function drawMeter(context: ScorePaint, meter: string, center: number, top: number, palette: ScorePalette) {
  const [upper, lower] = meterParts(meter);
  context.save();
  context.fillStyle = palette.paper;
  context.fillRect(center - 8.5, top + 5, 17, spacing * 5 - 10);
  context.textAlign = "center";
  label(context, String(upper), center, top + 19, palette.ink, `bold 14px ${sans}`);
  label(context, String(lower), center, top + 41, palette.ink, `bold 14px ${sans}`);
  context.restore();
}

function drawColumnTechniques(context: ScorePaint, part: Fragment, notes: TabNote[], top: number,
  cellX: (column: number) => number, bendLift: number, palette: ScorePalette, partRight?: number) {
  const metas = part.bar.ColumnMetas.filter((mark) => !mark.IsRest && mark.Column >= part.first && mark.Column < part.end)
    .sort((a,b) => a.Column - b.Column);
  context.save();
  const slaps: number[] = [];
  for (const mark of metas) {
    const center = cellX(mark.Column);
    const { strum, accent } = tabColumnExpression(mark);
    if (accent) {
      context.strokeStyle = palette.emphasis;
      context.lineWidth = 1.4;
      drawLine(context, center - 3.2, top - 28 - bendLift, center + 3.2, top - 25.6 - bendLift);
      drawLine(context, center + 3.2, top - 25.6 - bendLift, center - 3.2, top - 23 - bendLift);
    }
    if (strum === 3) {
      const font = `bold 9.5px ${sans}`;
      context.font = font;
      const w = context.measureText("×").width;
      label(context, "×", center - w / 2, top - 11, palette.emphasis, font);
    } else if (strum === 5) {
      slaps.push(mark.Column);
    } else if (strum) {
      const strings = notes.filter((note) => note.Column === mark.Column).map((note) => note.StringIndex);
      const upper = strings.length > 1 ? Math.min(...strings) : 0, lower = strings.length > 1 ? Math.max(...strings) : 5;
      const arrowX = (center + cellX(mark.Column - .5)) / 2;
      const lo = top + lower * spacing, hi = top + upper * spacing;
      const tip = strum === 1 ? hi : lo, direction = strum === 1 ? 1 : -1;
      context.strokeStyle = palette.ink;
      context.lineWidth = 1.05;
      if (strum === 4) {
        context.beginPath();
        context.moveTo(arrowX, lo);
        for (let at = lo - 2, side = 1; at > hi; at -= 2, side *= -1) context.lineTo(arrowX + side * 1.6, at);
        context.lineTo(arrowX, hi);
        context.stroke();
      } else {
        drawLine(context, arrowX, lo, arrowX, hi);
        drawLine(context, arrowX - 2.5, tip + direction * 4, arrowX, tip);
        drawLine(context, arrowX + 2.5, tip + direction * 4, arrowX, tip);
      }
    }
  }
  const hasBetween = (leftCol: number, rightCol: number) =>
    notes.some((n) => n.Column > leftCol && n.Column < rightCol) ||
    part.bar.ColumnMetas.some((m) => m.Column > leftCol && m.Column < rightCol && (m.IsRest || tabColumnExpression(m).strum !== 5));
  for (let at = 0; at < slaps.length;) {
    const startIdx = at;
    const firstCol = slaps[at++];
    let lastCol = firstCol;
    while (at < slaps.length && !hasBetween(lastCol, slaps[at]) && cellX(slaps[at]) - cellX(lastCol) <= 68) lastCol = slaps[at++];
    context.fillStyle = palette.emphasis;
    for (let idx = startIdx; idx < at; idx++) {
      const cx = cellX(slaps[idx]);
      context.beginPath();
      context.arc(cx, top - 8.5, 2.1, 0, Math.PI * 2);
      context.fill();
    }
    const captionFont = `bold 8.5px ${sans}`;
    context.font = captionFont;
    const captionWidth = context.measureText("打板").width;
    const midX = (cellX(firstCol) + cellX(lastCol)) / 2;
    const maxLeft = partRight !== undefined ? partRight - captionWidth - 2 : midX - captionWidth / 2;
    const textX = Math.min(maxLeft, midX - captionWidth / 2);
    label(context, "打板", textX, top - 14.2, palette.emphasis, captionFont);
  }
  for (const [text, predicate, color] of [
    ["P.M.", (mark: TabColumnMeta) => mark.PalmMute, palette.secondary],
    ["let ring", (mark: TabColumnMeta) => !mark.PalmMute && mark.LetRing, palette.accent],
  ] as const) {
    const spans = metas.filter(predicate);
    for (let at = 0; at < spans.length;) {
      const first = spans[at++].Column;
      let last = first;
      while (spans[at]?.Column === last + 1) last = spans[at++].Column;
      const left = cellX(first) - 4;
      const font = `8px ${sans}`;
      const y = top - 36 - bendLift;
      label(context, text, left, y, color, font);
      if (last > first) {
        const start = left + context.measureText(text).width + 3;
        const end = cellX(last) + 3;
        context.strokeStyle = color;
        context.lineWidth = .85;
        for (let px = start; px < end; px += 5) drawLine(context, px, y - 2, Math.min(end, px + 2.7), y - 2);
        if (end > start) drawLine(context, end, y - 4, end, y - 2);
      }
    }
  }
  const harmonics = new Map<number, Set<string>>();
  for (const note of notes) {
    const abbreviation = ({4:"N.H.", 5:"A.H.", 16:"P.H."} as Record<number, string>)[tabArticulation(note).technique];
    if (!abbreviation) continue;
    if (!harmonics.has(note.Column)) harmonics.set(note.Column, new Set());
    harmonics.get(note.Column)!.add(abbreviation);
  }
  for (const [column, labels] of harmonics) label(context, [...labels].join(" "), cellX(column) - 4, top - 8, palette.accent, `8px ${sans}`);
  context.restore();
}

function drawWave(context: ScorePaint, left: number, right: number, y: number, wide = false) {
  const steps = Math.max(2, Math.floor((right - left) / 2));
  if (right <= left) return;
  context.beginPath();
  context.moveTo(left, y);
  for (let step = 1; step <= steps; step++) {
    const height = step === steps ? 0 : (step % 2 ? -1 : 1) * (wide ? 2.4 : 1.4);
    context.lineTo(left + (right - left) * step / steps, y + height);
  }
  context.stroke();
}

function bendPoints(note: TabNote) {
  const technique = tabArticulation(note).technique;
  const points = (note.BendCurve ?? []).filter((point) => Number.isFinite(point.Position) &&
    point.Position >= 0 && point.Position <= 1 && Number.isFinite(point.Semitones)).sort((a, b) => a.Position - b.Position);
  if (points.length || !bendTechniques.has(technique)) return points;
  const amount = technique === 2 || technique === 10 ? 1 : 2;
  const preBend = technique === 13 || technique === 14;
  const result = preBend ? [{ Position: 0, Semitones: amount }, { Position: .45, Semitones: amount }]
    : [{ Position: 0, Semitones: 0 }, { Position: .55, Semitones: amount }];
  if ([3, 10, 14].includes(technique)) result.push({ Position: 1, Semitones: 0 });
  return result;
}

const bendLaneStep = 18;

function layoutBends(part: Fragment, notes: TabNote[], offsets: number[]) {
  const cell = (column: number) => tabColumnOffset({ first: part.first, end: part.end, offsets }, column + .5);
  const candidates = notes.map((note) => ({ note, points: bendPoints(note) })).filter(({ points }) => points.length)
    .sort((a, b) => a.note.Column - b.note.Column || a.note.StringIndex - b.note.StringIndex);
  const occupied: number[] = [];
  const bendsAtColumn = new Map<number, number>();
  for (const { note } of candidates) bendsAtColumn.set(note.Column, (bendsAtColumn.get(note.Column) ?? 0) + 1);
  return candidates.map(({ note, points }) => {
    const technique = tabArticulation(note).technique;
    const location = cell(note.Column);
    const bendLeft = Math.max(2, Math.min(location - 1, part.width - 11));
    const bendRight = Math.min(part.width - 2, bendLeft + Math.max(10, Math.min(24, cell(note.Column + .5) - cell(note.Column - .5))));
    const largest = points.reduce((peak, point) => Math.abs(point.Semitones) > Math.abs(peak) ? point.Semitones : peak, 0);
    const amount = largest === 2 ? "Full" : largest === 1 ? "½" : `${Number(largest.toFixed(1))} st`;
    const qualifier = (bendsAtColumn.get(note.Column) ?? 0) > 1 ? ` · ${note.StringIndex + 1}弦` : "";
    const caption = (points[0].Semitones > 0 ? "pb " : "") + amount + qualifier;
    const captionWidth = caption.length * 5 + 2;
    const captionX = Math.max(1, Math.min(bendLeft, part.width - captionWidth - 1));
    const left = Math.min(bendLeft - 2, captionX), right = Math.max(bendRight + (technique === 12 ? 14 : 2), captionX + captionWidth);
    let lane = 0;
    while ((occupied[lane] ?? -Infinity) + 3 > left) lane++;
    occupied[lane] = right;
    return { points, technique, largest, caption, captionX, bendLeft, bendRight, lane };
  });
}

function drawPitchMarks(context: ScorePaint, part: Fragment, notes: TabNote[],
  x: number, top: number, cellX: (column: number) => number, bends: ReturnType<typeof layoutBends>, palette: ScorePalette) {
  const right = x + part.width;
  const occupied = [...new Set([...notes.map((note) => note.Column), ...part.bar.ColumnMetas
    .filter((meta) => meta.IsRest).map((meta) => meta.Column)])].sort((a, b) => a - b);
  const vibrato = new Map<number, boolean>();
  for (const note of notes) {
    const { technique } = tabArticulation(note);
    if (technique === 6 || technique === 15) vibrato.set(note.Column, technique === 15 || !!vibrato.get(note.Column));
  }
  context.strokeStyle = palette.accent;
  for (const bend of bends) {
    const { points, technique, largest, caption, captionX, lane } = bend;
    const bendLeft = x + bend.bendLeft, bendRight = x + bend.bendRight;
    const rail = top - lane * bendLaneStep - (largest < 0 ? 13 : 7);
    const yAt = (value: number) => rail - value * 7 / Math.max(1, Math.abs(largest));
    context.beginPath();
    if (points.length === 1) {
      const y = yAt(points[0].Semitones);
      context.moveTo(bendLeft, y);
      context.lineTo(bendRight, y);
    } else {
      points.forEach((point, index) => {
        const px = bendLeft + (bendRight - bendLeft) * point.Position;
        const py = yAt(point.Semitones);
        if (index === 0) context.moveTo(px, py);
        else context.lineTo(px, py);
      });
    }
    context.stroke();
    // Mark the peak and the return separately so a bent note does not look like a slide.
    for (let i = 1; i < points.length; i++) {
      const current = points[i], prior = points[i - 1];
      const motion = Math.sign(current.Semitones - prior.Semitones);
      if (!motion || (i < points.length - 1 && Math.sign(points[i + 1].Semitones - current.Semitones) === motion)) continue;
      const tipX = bendLeft + (bendRight - bendLeft) * current.Position, tipY = yAt(current.Semitones);
      drawLine(context, tipX - 2, tipY + motion * 3, tipX, tipY);
      drawLine(context, tipX + 1.8, tipY + motion * 3, tipX, tipY);
    }
    label(context, caption, x + captionX, top - 17 - lane * bendLaneStep, palette.accent, `8px ${sans}`);
    if (technique === 12) {
      drawWave(context, bendRight + 2, Math.min(right - 1, bendRight + 14), yAt(points.at(-1)!.Semitones));
    }
  }
  for (const [column, wide] of vibrato) {
    const next = occupied.find((at) => at > column) ?? part.end;
    const left = Math.max(x + 1, cellX(column) - 3);
    const end = Math.min(next - .5, column + 5.2, part.end - .5);
    drawWave(context, left, Math.min(right - 1, cellX(end)), top - 7, wide);
  }
}

function drawGraceNote(context: ScorePaint, note: TabNote, fretLeft: number, y: number, palette: ScorePalette) {
  const grace = note.GraceFret?.trim();
  if (!grace) return;
  const font = `7px ${mono}`;
  context.font = font;
  const width = context.measureText(grace).width;
  const from = fretLeft - 7;
  const to = fretLeft - 2;
  context.fillStyle = palette.paper;
  context.fillRect(from - width - 1, y - 5, width + 2, 8);
  label(context, grace, from - width, y + 1, palette.secondary, font);
  const { graceLink: link } = tabArticulation(note);
  context.strokeStyle = palette.accent;
  if (link === 3) {
    const down = Number.parseInt(grace, 10) > Number.parseInt(note.Fret, 10);
    drawLine(context, from + 1, y + (down ? -2 : 2), to, y + (down ? 2 : -2));
  } else {
    context.beginPath();
    context.moveTo(from + 1, y - 2);
    context.quadraticCurveTo((from + to) / 2, y - 7, to, y - 2);
    context.stroke();
  }
  if (linkMarks[link]) label(context, linkMarks[link].toLowerCase(), from + 1, y - 6, palette.accent, font);
}

function drawFragment(
  context: ScorePaint, section: TabSection, part: Fragment, x: number,
  y: number, top: number, notes: TabNote[], offsets: number[], startsRow: boolean, tiedTargets: Set<TabNote>,
  bends: ReturnType<typeof layoutBends>, bendLift: number, palette: ScorePalette,
) {
  const { bar, first, end, columns, width, index } = part;
  const right = x + width;
  const bottom = top + spacing * 5;
  const cellX = (column: number) => x + tabColumnOffset({ first, end, offsets }, column + .5);
  context.strokeStyle = palette.secondary;
  context.fillStyle = palette.secondary;
  if (first === 0) {
    drawLine(context, x, top, x, bottom);
    const heading = [String(index + 1), bar.PickupTicks ? "弱起" : "", bar.Marker].filter(Boolean).join(" · ");
    context.save();
    context.beginPath();
    context.rect(x + 1, y, width - 3, 16);
    context.clip();
    label(context, heading, x + 4, y + 12, palette.secondary, `10px ${sans}`);
    context.restore();
    if (bar.RepeatStart) {
      context.lineWidth = 2.2;
      drawLine(context, x, top, x, bottom);
      context.lineWidth = 1;
      drawLine(context, x + 3.5, top, x + 3.5, bottom);
      dot(context, x + 7.2, top + 1.5 * spacing);
      dot(context, x + 7.2, top + 3.5 * spacing);
    }
    if (part.meter) drawMeter(context, part.meter, x + (bar.RepeatStart ? 17 : 12), top, palette);
  } else {
    label(context, `${index + 1}（续）`, x + 4, y + 12, palette.secondary, `10px ${sans}`);
  }
  const endingMask = tabEndingMask(bar);
  if (endingMask) {
    const opening = first === 0 && tabEndingMask(section.Bars[index - 1]) !== endingMask;
    const closing = end === columns && tabEndingMask(section.Bars[index + 1]) !== endingMask;
    const bracketY = y + 16;
    context.strokeStyle = palette.accent;
    drawLine(context, opening || startsRow ? x + 1 : x, bracketY, closing ? right - 1 : right, bracketY);
    if (opening || startsRow) {
      drawLine(context, x + 1, bracketY, x + 1, bracketY + 6);
      const endings = Array.from({ length: 8 }, (_, pass) => pass + 1).filter((pass) => endingMask & (1 << (pass - 1)));
      label(context, `${endings.join(", ")}.`, x + 4, bracketY + 9, palette.accent, `9px ${sans}`);
    }
    if (closing) drawLine(context, right - 1, bracketY, right - 1, bracketY + 6);
    context.strokeStyle = palette.secondary;
  }
  if (end === columns) {
    drawLine(context, right, top, right, bottom);
    if (bar.RepeatEnd || index === section.Bars.length - 1) {
      context.lineWidth = 2.2;
      drawLine(context, right - 1, top, right - 1, bottom);
      context.lineWidth = 1;
      drawLine(context, right - 4, top, right - 4, bottom);
      if (bar.RepeatEnd) {
        context.fillStyle = palette.ink;
        dot(context, right - 7.5, top + 1.5 * spacing);
        dot(context, right - 7.5, top + 3.5 * spacing);
        if ((bar.RepeatCount ?? 2) > 2) label(context, `×${bar.RepeatCount}`, right - 21, top - 5, palette.secondary, `9px ${sans}`);
      }
    }
  }
  const chords = (bar.ChordMarks ?? []).filter((mark) => mark.Text.trim() && mark.Column >= first && mark.Column < end)
    .sort((a, b) => a.Column - b.Column);
  if (chords.length) {
    context.save();
    const font = `bold 11px ${sans}`;
    context.font = font;
    const chordWidths = chords.map((mark) => context.measureText(mark.Text).width);
    const positions = chords.map((mark, i) => Math.max(x + 2, Math.min(cellX(mark.Column) - chordWidths[i] / 2, right - chordWidths[i] - 2)));
    for (let i = 1; i < positions.length; i++) positions[i] = Math.max(positions[i], positions[i - 1] + chordWidths[i - 1] + 4);
    if (positions.at(-1)! + chordWidths.at(-1)! > right - 2) {
      positions[positions.length - 1] = right - 2 - chordWidths.at(-1)!;
      for (let i = positions.length - 2; i >= 0; i--) positions[i] = Math.min(positions[i], positions[i + 1] - chordWidths[i] - 4);
    }
    context.beginPath();
    const chordTop = y + (endingMask ? 28 : 16);
    context.rect(x + 1, chordTop, Math.max(1, width - 2), 16);
    context.clip();
    for (const [i, mark] of chords.entries()) label(context, mark.Text, Math.max(x + 2, positions[i]), chordTop + 12, palette.accent, font);
    context.restore();
  }
  drawPitchMarks(context, part, notes, x, top, cellX, bends, palette);
  drawColumnTechniques(context, part, notes, top, cellX, bendLift, palette, right);
  for (const note of notes) {
    const center = cellX(note.Column);
    const stringY = top + note.StringIndex * spacing;
    context.font = `bold 10px ${mono}`;
    const fret = displayFret(note);
    const fretWidth = context.measureText(fret).width;
    context.fillStyle = palette.paper;
    context.fillRect(center - fretWidth / 2 - 1.8, stringY - 5.2, fretWidth + 3.6, 10.4);
    label(context, fret, center - fretWidth / 2, stringY + 3, palette.ink, `bold 10px ${mono}`);
    const { technique } = tabArticulation(note);
    if (technique === 11) label(context, "T", center + fretWidth / 2 + 1, stringY - 3, palette.accent, `bold 8px ${sans}`);
    if (technique === 8 || technique === 9) {
      context.strokeStyle = palette.accent;
      const entry = technique === 8;
      const near = center + (entry ? -1 : 1) * (fretWidth / 2 + 2);
      drawLine(context, near + (entry ? -5 : 0), stringY + 2.5, near + (entry ? 0 : 5), stringY - 2.5);
    }
    drawGraceNote(context, note, center - fretWidth / 2, stringY, palette);
  }
  drawRhythm(context, section, part, cellX, top, bottom, notes, tiedTargets, palette);
}

function drawLinks(context: ScorePaint, links: LinkSegment[], top: number, left: number, right: number, palette: ScorePalette) {
  context.strokeStyle = palette.accent;
  context.lineWidth = 1;
  for (const { from, to, string, mark, slide, edge } of links) {
    const stringY = top + string * spacing;
    const middle = (from + to) / 2;
    if (edge === "through") {
      for (let at = from; at < to; at += 9) drawLine(context, at, stringY - 5, Math.min(to, at + 4), stringY - 5);
      continue;
    }
    if (slide) {
      const pad = !edge && to - from > 4.5 ? .8 : 0;
      const rise = slide * Math.min(2.6, (to - from) * .32);
      drawLine(context, from + pad, stringY + (edge === "incoming" ? 0 : rise), to - pad,
        stringY - (edge === "outgoing" ? 0 : rise));
    } else {
      const base = stringY - 3.6;
      const lift = Math.min(6.3, Math.max(3, (to - from) * .14));
      context.beginPath();
      context.moveTo(from, base - (edge === "incoming" ? 1.8 : 0));
      context.quadraticCurveTo(middle, base - lift, to, base - (edge === "outgoing" ? 1.8 : 0));
      context.stroke();
    }
    if (mark) {
      const caption = edge === "incoming" ? `›${mark}` : edge === "outgoing" ? `${mark}›` : mark;
      context.font = `8px ${sans}`;
      const width = context.measureText(caption).width;
      const preferred = edge === "incoming" ? from + 1 : edge === "outgoing" ? to - width - 1 : middle - width / 2;
      const textX = Math.max(left + 1, Math.min(preferred, right - width - 1));
      const baseline = stringY - 9;
      context.fillStyle = palette.paper;
      context.fillRect(textX - .8, baseline - 7, width + 1.6, 8);
      label(context, caption, textX, baseline, palette.accent, context.font);
    }
  }
}

export function layoutTabRows(
  section: TabSection,
  x: number,
  width: number,
  editor = false,
  maxFragments = editor ? 2 : 4,
  zoom = 1,
) {
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const scaled = Math.abs(safeZoom - 1) > 1e-4;
  const originX = scaled ? 0 : x;
  const innerWidth = width / safeZoom;
  if (innerWidth <= tabPrefix) return [];
  const rows = tabRows(section, innerWidth - tabPrefix, Math.max(1, Math.floor(maxFragments) || 1));
  const leftEdge = originX + tabPrefix;
  const rightEdge = originX + innerWidth;
  let string0CrossLink = false;
  const incomingTopLinkRows = rows.map((row, index) => {
    const incoming = index > 0 && string0CrossLink;
    for (const part of row) {
      for (const note of visibleNotes(part).sort((a, b) => a.Column - b.Column)) {
        if (note.StringIndex === 0) string0CrossLink = Boolean(tabArticulation(note).link);
      }
    }
    return incoming;
  });
  const geometries = rows.map((row, index) => {
    const notes = row.map(visibleNotes);
    const offsets = row.map(columnOffsets);
    const bends = row.map((part, at) => layoutBends(part, notes[at], offsets[at]));
    const bendLift = Math.max(0, ...bends.flat().map(({ lane }) => lane * bendLaneStep));
    // Bar numbers, endings and chord names stack from above. Techniques are
    // drawn relative to the strings, so reserve only the highest mark per bar.
    let staffTop = editor ? 34 : 24;
    let below = editor ? 36 : section.ShowRhythmStems === false ? 12 : 23;
    row.forEach(({ bar, first, end }, at) => {
      const inRange = (mark: { Column: number }) => mark.Column >= first && mark.Column < end;
      const hasChords = bar.ChordMarks?.some(mark => inRange(mark) && mark.Text.trim());
      const header = (tabEndingMask(bar) ? 28 : 16) + (hasChords ? 16 : 0);
      let above = bar.RepeatEnd && (bar.RepeatCount ?? 2) > 2 ? 16 : 8;
      if (at === 0 && incomingTopLinkRows[index]) above = Math.max(above, 19);
      for (const note of notes[at]) {
        const { technique, link } = tabArticulation(note);
        if (link || note.GraceFret || [4, 5, 16].includes(technique)) above = Math.max(above, 19);
        if (technique === 6 || technique === 15) above = Math.max(above, 13);
      }
      for (const { lane } of bends[at]) above = Math.max(above, 27 + lane * bendLaneStep);
      for (const mark of bar.ColumnMetas) {
        if (!inRange(mark)) continue;
        const { accent, palmMute, letRing, strum, tuplet } = tabColumnExpression(mark);
        if (tuplet) below = Math.max(below, section.ShowRhythmStems === false ? 16 : 30);
        if (mark.IsRest) continue;
        if (accent) above = Math.max(above, 31 + bendLift);
        if (palmMute || letRing) above = Math.max(above, 46 + bendLift);
        if (strum === 3 || strum === 5) above = Math.max(above, 23);
      }
      staffTop = Math.max(staffTop, header + above);
    });
    const rowHeight = staffTop + spacing * 5 + below;
    let left = leftEdge;
    const boxes = row.map((part, at): TabStaffBox => {
      const box = {
        bar: part.index, left, width: part.width, first: part.first, end: part.end,
        top: staffTop + (index === 0 ? sectionHeading : 0), height: 5 * spacing, offsets: offsets[at],
      };
      left += part.width;
      return box;
    });
    return { row, boxes, notes, staffTop, rowHeight, bends, bendLift };
  });
  const anchors = geometries.flatMap(({ row, boxes, notes }, index) =>
    row.flatMap((part, at) => notes[at]
      .map((note) => ({
        note, bar: part.index, row: index,
        x: boxes[at].left + tabColumnOffset(boxes[at], note.Column + .5),
      }))
      .sort((a, b) => a.note.Column - b.note.Column)));
  const segments: LinkSegment[][] = rows.map(() => []);
  const tiedTargets = new Set<TabNote>();
  const following: (NoteAnchor | undefined)[] = new Array(6);
  for (const anchor of anchors.reverse()) {
    const note = anchor.note, string = note.StringIndex;
    const next = following[string], fret = pitchedFret(note);
    if (fret === undefined) { following[string] = undefined; continue; }
    following[string] = anchor;
    const { link } = tabArticulation(note);
    if (!link || !next || next.bar > anchor.bar + 1 || blocksTabLink(section, anchor, next)) continue;
    const targetFret = pitchedFret(next.note)!;
    if (link === 4 && fret !== targetFret) continue;
    if (link === 4) tiedTargets.add(next.note);
    const mark = linkMarks[link];
    const slide = link === 3 ? (targetFret < fret ? -1 : 1) : 0;
    const sourceInset = linkFretInset(note, false), targetInset = linkFretInset(next.note, true);
    if (anchor.row === next.row) {
      const gap = next.x - anchor.x;
      let from = anchor.x + sourceInset, to = next.x - targetInset;
      if (to - from < 3 && !next.note.GraceFret?.trim() && gap >= 5) {
        const inset = Math.min(2.4, gap * .22);
        from = anchor.x + inset;
        to = next.x - inset;
      }
      if (to - from >= 2.5) segments[anchor.row].push({ from, to, string, mark, slide });
    } else {
      const from = Math.min(anchor.x + sourceInset, rightEdge - 4);
      const to = Math.max(leftEdge + 4, next.x - targetInset);
      segments[anchor.row].push({ from, to: rightEdge - 1, string, mark, slide, edge: "outgoing" });
      for (let row = anchor.row + 1; row < next.row; row++) {
        segments[row].push({ from: leftEdge + 1, to: rightEdge - 1, string, mark: "", slide, edge: "through" });
      }
      segments[next.row].push({ from: leftEdge + 1, to, string, mark, slide, edge: "incoming" });
    }
  }
  return geometries.map(({ row, boxes, notes, staffTop, rowHeight, bends, bendLift }, index) => {
    const rawHeight = rowHeight + (index === 0 ? sectionHeading : 0);
    const outBoxes = scaled
      ? boxes.map((b): TabStaffBox => ({ ...b, left: x + b.left * safeZoom, width: b.width * safeZoom, top: b.top * safeZoom, height: b.height * safeZoom, offsets: b.offsets.map((o) => o * safeZoom) }))
      : boxes;
    const paintRow = (context: ScorePaint, y: number, palette: ScorePalette) => {
        const rowY = index === 0 ? y + sectionHeading : y;
        const top = rowY + staffTop;
        if (index === 0) {
          const title = tabTitle(section);
          context.font = `bold 11px ${sans}`;
          const badge = context.measureText(title).width + 12;
          context.fillStyle = palette.badgeFill;
          fillRoundedRect(context, originX, y + 5, badge, 17, 4.5);
          label(context, title, originX + 6, y + 17, palette.accent, `bold 11px ${sans}`);
          const tuning = tabTuning(section);
          const tuningName = tuning.some((pitch, string) => pitch !== guitarTunings.standard.midi[string])
            ? ` · ${tuning.map(noteName).join(" ")}` : "";
          label(context, `${section.TimeSignature || "4/4"} · ${section.Bars.length} 小节${tuningName}`, originX + badge + 7, y + 17, palette.secondary, `10px ${sans}`);
        }
        const left = leftEdge;
        const right = left + row.reduce((occupied, part) => occupied + part.width, 0);
        context.strokeStyle = palette.staffLine;
        context.lineWidth = .82;
        for (let string = 0; string < 6; string++) {
          const lineY = top + string * spacing;
          drawLine(context, left, lineY, right, lineY);
          if (string === 1 || string === 2 || string === 3) {
            label(context, "TAB"[string - 1], originX + 3, lineY + 3, palette.secondary, `bold 9px ${mono}`);
          }
        }
        if (index === 0) drawMeter(context, barMeter(section, 0), left - 11, top, palette);
        drawLinks(context, segments[index], top, left, right, palette);
        for (const [partIndex, part] of row.entries()) {
          const box = boxes[partIndex];
          drawFragment(context, section, part, box.left, rowY, top, notes[partIndex], box.offsets, partIndex === 0, tiedTargets, bends[partIndex], bendLift, palette);
        }
    };
    return {
      height: rawHeight * safeZoom,
      boxes: outBoxes,
      draw(context: ScorePaint, y: number, palette: ScorePalette = lightScorePalette) {
        if (!scaled) return paintRow(context, y, palette);
        context.save();
        context.translate(x, y);
        context.scale?.(safeZoom, safeZoom);
        paintRow(context, 0, palette);
        context.restore();
      },
    };
  });
}
