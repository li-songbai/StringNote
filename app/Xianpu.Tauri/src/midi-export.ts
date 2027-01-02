import { tabColumns, tabDuration, tabEndingMask, tabTitle, type TabBar, type TabSection } from "./tab";
import type { Score } from "./score";
import { toneCategoryForKey, type GuitarTone } from "./session";

const TPQN = 480;
const STANDARD_TUNING = [40, 45, 50, 55, 59, 64]; // 6E -> 1e

type RawEvent = { tick: number; order: number; data: number[] };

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

function expandBarOrder(bars: TabBar[]): number[] {
  const order: number[] = [];
  let start = 0;
  let pass = 1;
  let skippedRepeatEnd = false;
  let i = 0;
  let visited = 0;
  // Match tab/playback.rs, including legacy scores missing their second ending.
  while (i < bars.length) {
    if (++visited > 4096) throw new Error("六线谱反复记号形成循环或超出 MIDI 导出容量。");
    const bar = bars[i];
    const ending = tabEndingMask(bar);
    if (skippedRepeatEnd && (!ending || bar.RepeatStart)) {
      start = i;
      pass = 1;
      skippedRepeatEnd = false;
    }
    if (bar.RepeatStart && pass === 1) start = i;
    if (!ending || (ending & (1 << (pass - 1)))) {
      order.push(i);
      if (bar.RepeatEnd) {
        skippedRepeatEnd = false;
        const target = Math.max(2, Math.min(16, bar.RepeatCount ?? 2));
        if (pass < target) {
          pass++;
          i = start;
          continue;
        }
        pass = 1;
        start = i + 1;
      } else if (ending && pass > 1 && !tabEndingMask(bars[i + 1])) {
        pass = 1;
        start = i + 1;
        skippedRepeatEnd = false;
      }
    } else if (bar.RepeatEnd) {
      skippedRepeatEnd = true;
    }
    i++;
  }
  return order;
}

function encodeTrack(events: RawEvent[], endTick = 0): number[] {
  events.sort((a, b) => a.tick - b.tick || a.order - b.order);
  const body: number[] = [];
  let lastTick = 0;
  for (const ev of events) {
    const delta = Math.max(0, ev.tick - lastTick);
    lastTick = ev.tick;
    body.push(...vlq(delta), ...ev.data);
  }
  // End of track meta event
  body.push(...vlq(Math.max(0, endTick - lastTick)), 0xff, 0x2f, 0x00);
  return [0x4d, 0x54, 0x72, 0x6b, ...u32(body.length), ...body];
}

function buildConductorTrack(title: string, bpm: number, timeSig: string, minimumBpm = 30,
  meterChanges: RawEvent[] = []): number[] {
  const safeBpm = Math.min(240, Math.max(minimumBpm, bpm || 88));
  const usPerQuarter = Math.round(60_000_000 / safeBpm);
  const { num, denPow } = parseTimeSignature(timeSig);
  const nameBytes = utf8(title || "StringNote Song");
  const events: RawEvent[] = [
    { tick: 0, order: 0, data: [0xff, 0x03, ...vlq(nameBytes.length), ...nameBytes] },
    { tick: 0, order: 1, data: [0xff, 0x51, 0x03, (usPerQuarter >> 16) & 0xff, (usPerQuarter >> 8) & 0xff, usPerQuarter & 0xff] },
    { tick: 0, order: 2, data: [0xff, 0x58, 0x04, num, denPow, 24, 8] },
  ];
  return encodeTrack([...events, ...meterChanges]);
}

export type LyricMidiPitches = Readonly<Record<string, readonly number[]>>;

function knownLyricPitches(pitches: LyricMidiPitches, name: string): readonly number[] {
  return Object.hasOwn(pitches, name) ? pitches[name] : [];
}

export function unrecognizedLyricChords(score: Score, pitches: LyricMidiPitches): string[] {
  return [...new Set(score.Lines.flatMap(line => line.Chords.map(chord => chord.Name))
    .filter(name => name.trim() && !knownLyricPitches(pitches, name).length))];
}

function buildChordTrack(score: Score, channel: number, pitches: LyricMidiPitches): number[] | null {
  const chords: string[] = [];
  for (const line of score.Lines ?? []) {
    const sorted = [...(line.Chords ?? [])].sort((a, b) => a.Position - b.Position || Number(b.BeforeChar) - Number(a.BeforeChar));
    for (const c of sorted) if (c.Name?.trim()) chords.push(c.Name);
  }
  if (!chords.some(name => knownLyricPitches(pitches, name).length)) return null;

  const nameBytes = utf8("Chords");
  const events: RawEvent[] = [
    { tick: 0, order: 0, data: [0xff, 0x03, ...vlq(nameBytes.length), ...nameBytes] },
    // GM Program 25: Acoustic Guitar (steel)
    { tick: 0, order: 1, data: [0xc0 | channel, 25] },
  ];

  let tick = 0;
  const barTicks = TPQN * 4;
  for (const symbol of chords) {
    const midis = knownLyricPitches(pitches, symbol);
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
  return encodeTrack(events, tick);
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

  const bars = section.Bars ?? [];
  const route = section.GpPlaybackOrder;
  const validRoute = route?.length && route.length <= 4096 && section.GpRouteBarCount === bars.length
    && bars.every((bar, index) => bar.GpRouteOrdinal === index)
    && route.every((index) => Number.isInteger(index) && index >= 0 && index < bars.length);
  const order = route && validRoute ? route : expandBarOrder(bars);
  let cursor = 0;

  for (const barIdx of order) {
    const bar = section.Bars[barIdx];
    const cols = tabColumns(section, bar);
    const nominalTicks = barTicksFor(bar.TimeSignature || section.TimeSignature);
    // Score/AlphaTab use 960 ticks per quarter; this MIDI uses 480.
    const pickup = (bar.PickupTicks ?? 0) * TPQN / 960;
    const barTicks = pickup > 0 && pickup < nominalTicks ? Math.max(1, Math.round(pickup)) : nominalTicks;
    const columnStart = (col: number) => Math.round(col * barTicks / cols);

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
        : columnStart(col + 1) - columnStart(col);
      const clampedDur = Math.max(1, Math.min(barTicks, meta?.PalmMute ? Math.round(noteTicks * 0.45) : noteTicks));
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
        const start = cursor + Math.min(barTicks - 1, columnStart(col) + idx * stagger);
        const end = start + clampedDur;
        events.push({ tick: start, order: 2, data: [0x90 | channel, midi, velocity] });
        events.push({ tick: end, order: 1, data: [0x80 | channel, midi, 0] });
      });
    }
    cursor += barTicks;
  }

  return encodeTrack(events, cursor);
}

export function exportScoreMidi(score: Score, playback?: readonly TabMidiStep[][], lyricPitches: LyricMidiPitches = {}): Uint8Array {
  const bpm = score.Bpm && score.Bpm > 0 ? score.Bpm : 88;
  const capo = parseCapo(score.Capo);
  const firstSection = score.TabSections?.findIndex((section) => section.Bars?.length) ?? -1;
  const first = score.TabSections?.[firstSection];
  const baseMeter = first?.TimeSignature || "4/4";
  const firstSteps = playback?.[firstSection];
  const { firstMeter, meterChanges } = tabMeterEvents(firstSteps ?? [], first?.Bars ?? [], baseMeter);
  const tracks: number[][] = [buildConductorTrack(score.Title || "StringNote", bpm, firstMeter, 30, meterChanges)];

  const chordTrack = buildChordTrack(score, 0, lyricPitches);
  if (chordTrack) tracks.push(chordTrack);

  let nextChannel = chordTrack ? 1 : 0;
  for (const [index, section] of (score.TabSections ?? []).entries()) {
    if (!section.Bars?.length) continue;
    const ch = nextChannel === 9 ? 10 : Math.min(15, nextChannel);
    const steps = playback?.[index];
    const title = tabTitle(section);
    if (steps?.length) {
      const tone = /solo|电吉他|lead/i.test(title) ? "overdrive" : "steel";
      tracks.push(buildExpressiveTabTrack(title, bpm, tone, steps, ch));
    } else {
      tracks.push(buildTabTrack(section, ch, capo));
    }
    nextChannel = ch + 1;
  }

  if (tracks.length === 1) {
    const missing = unrecognizedLyricChords(score, lyricPitches);
    throw new Error(missing.length ? "没有可导出的音符；未识别的歌词和弦：" + missing.slice(0, 5).join("、")
      : "当前曲谱尚无和弦或六线谱小节，无法导出 MIDI。");
  }

  return midiFile(tracks);
}

function midiFile(tracks: number[][]): Uint8Array {
  const header = [
    0x4d, 0x54, 0x68, 0x64, // MThd
    ...u32(6),              // header length
    ...u16(1),              // Format 1
    ...u16(tracks.length),  // track count
    ...u16(TPQN),           // division
  ];
  return new Uint8Array([...header, ...tracks.flat()]);
}

export type TabMidiStep = {
  bar?: number;
  quarterBeats: number;
  strumIntervalMs: number;
  accent: boolean;
  palmMute: boolean;
  letRing?: boolean;
  isRest: boolean;
  strike?: "None" | "DeadString" | "Mute" | "Slap";
  deadStrings?: number;
  notes: {
    string: number;
    pitch: number;
    linkToNext: string;
    pitchEffect: { curve: [number, number][]; vibrato?: [number, number, number] | null } | null;
    grace?: [number, "HammerOn" | "PullOff" | "Slide" | "Tie"] | null;
  }[];
};

export function exportTabMidi(title: string, bpm: number, timeSignature: string, tone: GuitarTone,
  steps: TabMidiStep[], bars: TabBar[] = []): Uint8Array {
  if (!steps.some((step) => !step.isRest && (step.notes.length || (step.strike && step.strike !== "None")))) {
    throw new Error("当前谱段没有可导出的音符。");
  }
  const { firstMeter, meterChanges } = tabMeterEvents(steps, bars, timeSignature);
  return midiFile([buildConductorTrack(title, bpm, firstMeter, 24, meterChanges), buildExpressiveTabTrack(title, bpm, tone, steps)]);
}

function tabMeterEvents(steps: TabMidiStep[], bars: TabBar[], base: string) {
  const firstMeter = bars[steps[0]?.bar ?? 0]?.TimeSignature || base;
  let activeMeter = firstMeter;
  let beats = 0;
  const meterChanges: RawEvent[] = [];
  for (const step of steps) {
    const meter = bars[step.bar ?? 0]?.TimeSignature || base;
    if (meter !== activeMeter) {
      const { num, denPow } = parseTimeSignature(meter);
      meterChanges.push({ tick: Math.round(beats * TPQN), order: 2, data: [0xff, 0x58, 4, num, denPow, 24, 8] });
      activeMeter = meter;
    }
    beats += step.quarterBeats;
  }
  return { firstMeter, meterChanges };
}

function emitMidiExpression(
  events: RawEvent[],
  channel: number,
  on: number,
  mainOn: number,
  off: number,
  slideGrace: number,
  pitchEffect: TabMidiStep["notes"][number]["pitchEffect"],
) {
  const curve = pitchEffect?.curve ?? [];
  if (slideGrace || curve.length) {
    const bend = (tick: number, semitones: number) => {
      const value = Math.max(0, Math.min(16_383, Math.round(8192 + semitones * 4096)));
      events.push({ tick, order: 4, data: [0xe0 | channel, value & 127, value >> 7] });
    };
    if (slideGrace) {
      for (let point = 0; point <= 4; point++) bend(on + Math.round((mainOn - on) * point / 4), slideGrace * (1 - point / 4));
    }
    for (const [position, semitones] of curve) bend(Math.min(off - 1, mainOn + Math.round((off - mainOn) * position)), semitones);
    events.push({ tick: off, order: 3, data: [0xe0 | channel, 0, 64] });
  }
  const vibrato = pitchEffect?.vibrato;
  if (vibrato) {
    const modDepth = Math.max(32, Math.min(110, Math.round(vibrato[1] * 180)));
    const delayTick = Math.min(off - 1, mainOn + Math.round((off - mainOn) * Math.max(0, Math.min(0.6, vibrato[2]))));
    events.push({ tick: delayTick, order: 4, data: [0xb0 | channel, 1, modDepth] }, { tick: off, order: 3, data: [0xb0 | channel, 1, 0] });
  }
}

function buildExpressiveTabTrack(title: string, bpm: number, tone: GuitarTone,
  steps: TabMidiStep[], sharedChannel?: number): number[] {
  const program = { steel: 25, nylon: 24, electric: 27, overdrive: 29 }[toneCategoryForKey(tone)];
  const name = utf8(title);
  const events: RawEvent[] = [{ tick: 0, order: 0, data: [0xff, 0x03, ...vlq(name.length), ...name] }];
  const channels = sharedChannel === undefined ? [0, 1, 2, 3, 4, 5] : [sharedChannel];
  for (const ch of channels) events.push({ tick: 0, order: 1, data: [0xc0 | ch, program] });
  const ties = new Map<number, { pitch: number; off: RawEvent }>();
  const rings = new Map<number, RawEvent>();
  // Same-string attacks, rests and mutes can shorten a ringing note later.
  const expressions: (() => void)[] = [];
  const incomingLegato = new Set<number>();
  let beats = 0;
  for (const step of steps) {
    const start = Math.round(beats * TPQN);
    beats += step.quarterBeats;
    const end = Math.round(beats * TPQN);
    if (step.isRest || step.strike === "Mute") {
      for (const off of rings.values()) off.tick = Math.min(off.tick, Math.max(start, 1));
      rings.clear(); ties.clear(); incomingLegato.clear();
      if (step.isRest) continue;
    }
    const dead = step.deadStrings ?? 0;
    for (let s = 0; dead && s < 6; s++) if (dead & (1 << s)) {
      const ringOff = rings.get(s);
      if (ringOff) { ringOff.tick = Math.min(ringOff.tick, Math.max(start, 1)); rings.delete(s); }
      ties.delete(s); incomingLegato.delete(s);
    }
    const stagger = Math.round(step.strumIntervalMs * bpm * TPQN / 60_000);
    const duration = Math.max(1, end - start);
    if (step.strike && step.strike !== "None") {
      const drum = step.strike === "Slap" ? 39 : 37;
      events.push({ tick: start, order: 5, data: [0x99, drum, step.accent ? 108 : 82] },
        { tick: Math.max(start + 1, Math.min(end, start + 40)), order: 2, data: [0x89, drum, 0] });
    }
    for (const [index, note] of step.notes.entries()) {
      const channel = sharedChannel ?? note.string;
      const canBend = sharedChannel === undefined || step.notes.length === 1;
      const on = start + Math.min(duration - 1, stagger * index);
      const prevRing = rings.get(note.string);
      if (prevRing) { prevRing.tick = Math.min(prevRing.tick, Math.max(on, 1)); rings.delete(note.string); }
      const sustainTicks = step.letRing && !step.palmMute ? Math.max(duration, TPQN * 2) : Math.round(duration * (step.palmMute ? .58 : .94));
      const off = step.letRing && !step.palmMute ? on + sustainTicks : Math.min(end, Math.max(on + 1, start + sustainTicks));
      const tied = ties.get(note.string);
      const continued = tied?.pitch === note.pitch;
      const legatoAttack = incomingLegato.delete(note.string);
      const offEvent: RawEvent = continued ? tied.off : { tick: off, order: 2, data: [0x80 | channel, note.pitch, 0] };
      offEvent.tick = off;
      let mainOn = on;
      let slideGrace = 0;
      if (!continued) {
        if (note.grace && off - on > 2) {
          const [pitch, link] = note.grace;
          const ms = link === "Slide" ? 65 : link === "Tie" ? 32 : 18;
          mainOn += Math.max(1, Math.min(Math.floor((off - on) / 2), Math.round(ms * bpm * TPQN / 60_000)));
          if (canBend && link === "Slide" && Math.abs(pitch - note.pitch) <= 2) slideGrace = pitch - note.pitch;
          else events.push({ tick: on, order: 5, data: [0x90 | channel, pitch, 72] }, { tick: mainOn, order: 2, data: [0x80 | channel, pitch, 0] });
        }
        const velocity = step.accent ? 112 : legatoAttack ? 70 : 86;
        events.push({ tick: slideGrace ? on : mainOn, order: 5, data: [0x90 | channel, note.pitch, velocity] }, offEvent);
      }
      ties.delete(note.string);
      if (note.linkToNext === "Tie") ties.set(note.string, { pitch: note.pitch, off: offEvent });
      else if (["HammerOn", "PullOff", "Slide"].includes(note.linkToNext)) incomingLegato.add(note.string);
      if (step.letRing && !step.palmMute) rings.set(note.string, offEvent);
      if (canBend && (slideGrace || note.pitchEffect)) {
        expressions.push(() => emitMidiExpression(events, channel, on, mainOn, Math.min(off, offEvent.tick), slideGrace, note.pitchEffect));
      }
    }
  }
  for (const emit of expressions) emit();
  return encodeTrack(events, Math.max(Math.round(beats * TPQN), ...events.map((ev) => ev.tick)));
}
