import { pitchClass } from "./theory";
import { tabColumns, tabDuration, tabTitle, type TabBar, type TabSection } from "./tab";
import type { Score } from "./score";

const TPQN = 480;
const STANDARD_TUNING = [40, 45, 50, 55, 59, 64]; // 6E -> 1e

type RawEvent = { tick: number; order: number; data: number[] };

const noteOffsets: Record<string, number> = {
  C: 0, "C#": 1, Db: 1, D: 2, "D#": 3, Eb: 3, E: 4, F: 5, "F#": 6, Gb: 6,
  G: 7, "G#": 8, Ab: 8, A: 9, "A#": 10, Bb: 10, B: 11,
};

function vlq(value: number): number[] {
  let v = Math.max(0, Math.floor(value));
  const bytes = [v & 0x7f];
  v >>= 7;
  while (v > 0) {
    bytes.push((v & 0x7f) | 0x80);
    v >>= 7;
  }
  return bytes.reverse();
}

function u16(value: number): number[] {
  return [(value >> 8) & 0xff, value & 0xff];
}

function u32(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
}

function utf8(text: string): number[] {
  return [...new TextEncoder().encode(text)];
}

function parseCapo(capo?: string): number {
  const m = /\d+/.exec(capo ?? "");
  return m ? Math.min(12, Math.max(0, Number(m[0]))) : 0;
}

function parseTimeSignature(sig?: string): { num: number; den: number; denPow: number } {
  const m = /^(\d+)\s*\/\s*(\d+)$/.exec((sig ?? "4/4").trim());
  const num = m ? Math.min(16, Math.max(1, Number(m[1]))) : 4;
  const den = m && [1, 2, 4, 8, 16].includes(Number(m[2])) ? Number(m[2]) : 4;
  const denPow = Math.round(Math.log2(den));
  return { num, den, denPow };
}

function barTicksFor(sig?: string): number {
  const { num, den } = parseTimeSignature(sig);
  return Math.round((num * 4 / den) * TPQN);
}

function chordToMidis(symbol: string, capo: number): number[] {
  const clean = symbol.trim().split("/")[0].replace("♯", "#").replace("♭", "b");
  const m = /^([A-G][#b]?)(.*)$/.exec(clean);
  if (!m) return [];
  const root = noteOffsets[m[1]];
  if (root === undefined) return [];
  const q = m[2];
  const isMin = /^m(?!aj)/i.test(q);
  const isDim = /dim|°/i.test(q);
  const isSus2 = /sus2/i.test(q);
  const isSus4 = /sus4/i.test(q);
  const isMaj7 = /maj7/i.test(q);
  const is7 = !isMaj7 && /7/.test(q);
  const intervals = isDim ? [0, 3, 6]
    : isSus2 ? [0, 2, 7]
    : isSus4 ? [0, 5, 7]
    : isMin ? [0, 3, 7] : [0, 4, 7];
  if (isMaj7) intervals.push(11);
  else if (is7) intervals.push(10);
  const base = 48 + pitchClass(root) + capo;
  return intervals.map((iv) => Math.min(127, Math.max(0, base + iv)));
}

function expandBarOrder(bars: TabBar[]): number[] {
  const order: number[] = [];
  let start = 0;
  let i = 0;
  const visitedEnds = new Map<number, number>();
  while (i < bars.length && order.length < 512) {
    const bar = bars[i];
    if (bar.RepeatStart) start = i;
    order.push(i);
    if (bar.RepeatEnd) {
      const target = Math.max(2, bar.RepeatCount ?? 2);
      const count = (visitedEnds.get(i) ?? 0) + 1;
      visitedEnds.set(i, count);
      if (count < target) {
        i = start;
        continue;
      }
    }
    i++;
  }
  return order;
}

function encodeTrack(events: RawEvent[]): number[] {
  events.sort((a, b) => a.tick - b.tick || a.order - b.order);
  const body: number[] = [];
  let lastTick = 0;
  for (const ev of events) {
    const delta = Math.max(0, ev.tick - lastTick);
    lastTick = ev.tick;
    body.push(...vlq(delta), ...ev.data);
  }
  // End of track meta event
  body.push(0x00, 0xff, 0x2f, 0x00);
  return [0x4d, 0x54, 0x72, 0x6b, ...u32(body.length), ...body];
}

function buildConductorTrack(title: string, bpm: number, timeSig: string): number[] {
  const safeBpm = Math.min(240, Math.max(30, Math.round(bpm || 88)));
  const usPerQuarter = Math.round(60_000_000 / safeBpm);
  const { num, denPow } = parseTimeSignature(timeSig);
  const nameBytes = utf8(title || "StringNote Song");
  const events: RawEvent[] = [
    { tick: 0, order: 0, data: [0xff, 0x03, ...vlq(nameBytes.length), ...nameBytes] },
    { tick: 0, order: 1, data: [0xff, 0x51, 0x03, (usPerQuarter >> 16) & 0xff, (usPerQuarter >> 8) & 0xff, usPerQuarter & 0xff] },
    { tick: 0, order: 2, data: [0xff, 0x58, 0x04, num, denPow, 24, 8] },
  ];
  return encodeTrack(events);
}

function buildChordTrack(score: Score, channel: number, capo: number): number[] | null {
  const chords: string[] = [];
  for (const line of score.Lines ?? []) {
    const sorted = [...(line.Chords ?? [])].sort((a, b) => a.Position - b.Position);
    for (const c of sorted) if (c.Name?.trim()) chords.push(c.Name.trim());
  }
  if (!chords.length) return null;

  const nameBytes = utf8("Chords");
  const events: RawEvent[] = [
    { tick: 0, order: 0, data: [0xff, 0x03, ...vlq(nameBytes.length), ...nameBytes] },
    // GM Program 25: Acoustic Guitar (steel)
    { tick: 0, order: 1, data: [0xc0 | channel, 25] },
  ];

  let tick = 0;
  const barTicks = TPQN * 4;
  for (const symbol of chords) {
    const midis = chordToMidis(symbol, capo);
    if (midis.length) {
      midis.forEach((midi, idx) => {
        const start = tick + idx * 14;
        const end = tick + barTicks - 20;
        events.push({ tick: start, order: 2, data: [0x90 | channel, midi, 76] });
        events.push({ tick: end, order: 1, data: [0x80 | channel, midi, 0] });
      });
    }
    tick += barTicks;
  }
  return encodeTrack(events);
}

function buildTabTrack(section: TabSection, channel: number, capo: number): number[] {
  const title = tabTitle(section);
  const nameBytes = utf8(title);
  const isElectric = /solo|电吉他|lead/i.test(title);
  const program = isElectric ? 29 : 25; // 29 Overdriven Guitar, 25 Steel Acoustic
  const tuning = section.OpenStringMidi?.length === 6 ? section.OpenStringMidi : STANDARD_TUNING;
  const effectiveCapo = section.CapoFretOverride ?? capo;

  const events: RawEvent[] = [
    { tick: 0, order: 0, data: [0xff, 0x03, ...vlq(nameBytes.length), ...nameBytes] },
    { tick: 0, order: 1, data: [0xc0 | channel, program] },
  ];

  const order = expandBarOrder(section.Bars ?? []);
  let cursor = 0;

  for (const barIdx of order) {
    const bar = section.Bars[barIdx];
    const cols = tabColumns(section, bar);
    const barTicks = barTicksFor(bar.TimeSignature || section.TimeSignature);
    const colTicks = Math.max(1, Math.round(barTicks / cols));

    const metaByCol = new Map(bar.ColumnMetas.map((m) => [m.Column, m]));
    const notesByCol = new Map<number, typeof bar.Notes>();
    for (const note of bar.Notes) {
      const list = notesByCol.get(note.Column) ?? [];
      list.push(note);
      notesByCol.set(note.Column, list);
    }

    for (let col = 0; col < cols; col++) {
      const meta = metaByCol.get(col);
      if (meta?.IsRest) continue;
      const colNotes = notesByCol.get(col);
      if (!colNotes?.length) continue;

      const durVal = tabDuration(meta);
      const noteTicks = durVal > 0
        ? Math.round((4 / durVal) * TPQN * (meta?.Dotted ? 1.5 : 1))
        : colTicks;
      const clampedDur = Math.max(30, Math.min(barTicks, meta?.PalmMute ? Math.round(noteTicks * 0.45) : noteTicks));
      const velocity = meta?.Accent ? 108 : meta?.PalmMute ? 72 : 88;
      const stagger = meta?.Strum === "Arpeggio" ? 28 : (meta?.Strum === "Down" || meta?.Strum === "Up") ? 12 : 0;

      const sorted = [...colNotes].sort((a, b) =>
        meta?.Strum === "Up" ? a.StringIndex - b.StringIndex : b.StringIndex - a.StringIndex);

      sorted.forEach((note, idx) => {
        const fret = Number(note.Fret);
        if (!Number.isFinite(fret) || fret < 0) return;
        const fbString = 5 - note.StringIndex; // 0=6E .. 5=1e
        if (fbString < 0 || fbString > 5) return;
        const midi = Math.min(127, Math.max(0, tuning[fbString] + effectiveCapo + Math.round(fret)));
        const start = cursor + col * colTicks + idx * stagger;
        const end = start + clampedDur;
        events.push({ tick: start, order: 2, data: [0x90 | channel, midi, velocity] });
        events.push({ tick: end, order: 1, data: [0x80 | channel, midi, 0] });
      });
    }
    cursor += barTicks;
  }

  return encodeTrack(events);
}

export function exportScoreMidi(score: Score): Uint8Array {
  const bpm = score.Bpm && score.Bpm > 0 ? score.Bpm : 88;
  const capo = parseCapo(score.Capo);
  const firstSig = score.TabSections?.[0]?.TimeSignature || "4/4";
  const tracks: number[][] = [buildConductorTrack(score.Title || "StringNote", bpm, firstSig)];

  const chordTrack = buildChordTrack(score, 0, capo);
  if (chordTrack) tracks.push(chordTrack);

  let nextChannel = chordTrack ? 1 : 0;
  for (const section of score.TabSections ?? []) {
    if (!section.Bars?.length) continue;
    const ch = nextChannel === 9 ? 10 : Math.min(15, nextChannel);
    tracks.push(buildTabTrack(section, ch, capo));
    nextChannel = ch + 1;
  }

  if (tracks.length === 1) {
    throw new Error("当前曲谱尚无和弦或六线谱小节，无法导出 MIDI。");
  }

  const header = [
    0x4d, 0x54, 0x68, 0x64, // MThd
    ...u32(6),              // header length
    ...u16(1),              // Format 1
    ...u16(tracks.length),  // track count
    ...u16(TPQN),           // division
  ];
  return new Uint8Array([...header, ...tracks.flat()]);
}
