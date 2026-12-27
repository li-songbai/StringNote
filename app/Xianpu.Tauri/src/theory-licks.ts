import { MAX_FRET, pitchClass, pitchNames } from "./theory";
import type { DrillLink, DrillNote, DrillPickDirection } from "./theory-drill";

export type LickBackingGroove = "pad" | "shuffle" | "power" | "funk" | "fusion" | "neoclassical";

export type LickBackingBar = {
  chordName: string;
  rootMidi: number;
  chordMidis: number[];
  groove: LickBackingGroove;
};

export type LickExpression = {
  span?: number;
  bend?: 1 | 2;
  release?: boolean;
  vibrato?: number; // peak depth in cents
  velocity?: number;
  gate?: number;
};

type LickEvent =
  | null
  | LickExpression & {
    semi: number | readonly [number, number];
    link?: DrillLink;
    palmMute?: boolean;
    pick?: DrillPickDirection;
    accent?: boolean;
    keyOffset?: number;
    nextKeyOffset?: number;
  };

type BackingChordDef = {
  rootOffset: number;
  suffix: string;
  intervals: readonly number[];
  groove: LickBackingGroove;
};

export type LickDefinition = {
  pattern: string;
  /** Preferred minimum fret for the lick's anchor pitch (0-12). */
  preferMinFret: number;
  /** Optional strict fret window (e.g. [5, 8] for Part 12 Circle of 4ths). */
  fixedWindow?: readonly [number, number];
  /** Preferred lowest string index (0 = 6th string .. 5 = 1st string). */
  preferLowString: number;
  /** Optional chord backing bars (one per 4/4 bar). */
  backing: readonly BackingChordDef[];
  /** Step sequence aligned to the preset's subdivision. */
  events: readonly LickEvent[];
};

const ev = (
  semi: number | readonly [number, number],
  opts: Partial<Omit<Exclude<LickEvent, null>, "semi">> = {},
): Exclude<LickEvent, null> => ({ semi, ...opts });

const backingLabel = (root: number, def: BackingChordDef) =>
  pitchNames[pitchClass(root + def.rootOffset)] + def.suffix;

// Cell numbers are zero-based. Unwritten cells are silent unless covered by a span.
function phraseBar(size: number, attacks: Record<number, NonNullable<LickEvent>>): LickEvent[] {
  return Array.from({ length: size }, (_, i) => attacks[i] ?? null);
}
const chord = (rootOffset: number, suffix: string, intervals: number[], groove: LickBackingGroove) =>
  ({ rootOffset, suffix, intervals, groove });

export const lickDefinitions: Record<string, LickDefinition> = {
  LickAfterHours: {
    pattern: "LickAfterHours", preferMinFret: 6, preferLowString: 2,
    backing: [
      chord(0, "7", [4, 7, 10], "shuffle"), chord(5, "7", [4, 7, 10], "shuffle"),
      chord(7, "7", [4, 7, 10], "shuffle"), chord(0, "7", [4, 7, 10], "shuffle"),
    ],
    events: [
      ...phraseBar(8, { 1: ev(3, { velocity: 0.8 }), 2: ev(5, { span: 3, bend: 2, vibrato: 24, accent: true }),
        5: ev(3, { bend: 1 }), 6: ev(0, { gate: 0.66 }) }),
      ...phraseBar(8, { 1: ev(3), 2: ev(5, { span: 2, accent: true }), 4: ev(8, { link: "Slide" }),
        5: ev(9), 6: ev(10, { span: 2, vibrato: 21 }) }),
      ...phraseBar(8, { 0: ev(12, { span: 3, bend: 2, release: true, accent: true }), 3: ev(11),
        4: ev(7, { gate: 0.65 }), 5: ev(5, { link: "PullOff" }), 6: ev(2, { pick: "pull" }), 7: ev(3, { velocity: 0.78 }) }),
      ...phraseBar(8, { 0: ev(5, { span: 2, bend: 2, release: true }), 2: ev(3, { bend: 1 }),
        3: ev(0, { span: 4, accent: true, vibrato: 30 }) }),
    ],
  },
  LickFarShore: {
    pattern: "LickFarShore", preferMinFret: 7, preferLowString: 2,
    backing: [
      chord(0, "m9", [3, 7, 10, 14], "pad"), chord(8, "maj7", [4, 7, 11], "pad"),
      chord(3, "add9", [4, 7, 14], "pad"), chord(0, "m", [3, 7, 12], "pad"),
    ],
    events: [
      ...phraseBar(8, { 0: ev(3, { span: 2, velocity: 0.85 }), 2: ev(5, { link: "Slide" }),
        3: ev(7, { span: 4, vibrato: 18, accent: true }) }),
      ...phraseBar(8, { 0: ev(3, { span: 2 }), 2: ev(5), 3: ev(7, { span: 2 }),
        5: ev(10, { velocity: 0.8 }), 6: ev(12, { span: 2, accent: true }) }),
      ...phraseBar(8, { 0: ev(14, { span: 5, bend: 1, vibrato: 31, accent: true }),
        5: ev(12, { link: "PullOff" }), 6: ev(10, { pick: "pull" }), 7: ev(7) }),
      ...phraseBar(8, { 0: ev(5, { span: 2, bend: 2, release: true }), 2: ev(3),
        3: ev(0, { span: 5, vibrato: 22, accent: true }) }),
    ],
  },
  LickSideStreet: {
    pattern: "LickSideStreet", preferMinFret: 5, preferLowString: 2,
    backing: [
      chord(0, "maj9", [4, 11, 14], "funk"), chord(9, "m7", [3, 7, 10], "funk"),
      chord(2, "m9", [3, 10, 14], "funk"), chord(7, "13", [4, 10, 21], "funk"),
    ],
    events: [
      ...phraseBar(16, { 2: ev([4, 11], { span: 3, accent: true }), 6: ev(7, { link: "Slide" }),
        7: ev(9, { span: 2 }), 10: ev([4, 7], { gate: 0.52 }), 13: ev([2, 5], { span: 2 }) }),
      ...phraseBar(16, { 0: ev([0, 4], { span: 4 }), 6: ev(4, { link: "HammerOn" }), 7: ev(7, { pick: "hammer" }),
        9: ev([7, 12], { span: 3, accent: true }), 14: ev(11, { velocity: 0.76 }) }),
      ...phraseBar(16, { 2: ev([5, 12], { span: 3, accent: true }), 6: ev(9, { link: "Slide" }),
        7: ev(11, { span: 2 }), 10: ev([5, 9], { gate: 0.6 }), 13: ev(7, { link: "PullOff" }), 14: ev(5, { pick: "pull" }) }),
      ...phraseBar(16, { 0: ev([2, 5], { span: 3 }), 5: ev([5, 11], { span: 2 }),
        8: ev(9, { velocity: 0.8 }), 10: ev([4, 7], { span: 4, accent: true }) }),
    ],
  },
  LickNightTrain: {
    pattern: "LickNightTrain", preferMinFret: 6, preferLowString: 2,
    backing: [
      chord(0, "m9", [3, 10, 14], "fusion"), chord(5, "13", [4, 10, 21], "fusion"),
      chord(0, "m9", [3, 10, 14], "fusion"), chord(5, "9", [4, 10, 14], "fusion"),
    ],
    events: [
      ...phraseBar(16, { 2: ev(5), 3: ev(2, { velocity: 0.76 }), 4: ev(3, { span: 3, accent: true }),
        7: ev(7), 9: ev(10, { span: 2 }), 12: ev(14, { span: 2, gate: 0.78 }) }),
      ...phraseBar(16, { 0: ev(10), 1: ev(8), 2: ev(9, { span: 4, vibrato: 13, accent: true }),
        7: ev(7), 8: ev(5, { span: 2 }), 11: ev(3), 12: ev(2, { span: 2 }), 15: ev(-1) }),
      ...phraseBar(16, { 0: ev(0, { span: 2 }), 2: ev(5), 3: ev(2), 4: ev(3, { span: 2, accent: true }),
        6: ev(7), 7: ev(10), 8: ev(14, { span: 2 }), 10: ev(16), 11: ev(14), 12: ev(15, { span: 3, accent: true }) }),
      ...phraseBar(16, { 0: ev(12, { span: 2 }), 3: ev(10), 4: ev(8), 5: ev(9, { span: 3 }),
        9: ev(7), 10: ev(5), 11: ev(3), 12: ev(0, { span: 4, vibrato: 17, accent: true }) }),
    ],
  },
  // Part 1: Hard-rock chromatic warmup riff (4/4, 16ths, 2 bars = 32 steps)
  LickPart1Warmup: {
    pattern: "LickPart1Warmup",
    preferMinFret: 5,
    preferLowString: 0,
    backing: [
      { rootOffset: 0, suffix: "5", intervals: [0, 7, 12], groove: "power" },
      { rootOffset: 10, suffix: "5", intervals: [0, 7, 12], groove: "power" },
    ],
    events: [
      // Bar 1: chromatic syncopated rock riff with palm mutes & hammer-ons
      ev(0, { accent: true, pick: "down" }),
      ev(0, { palmMute: true, pick: "up" }),
      ev(1, { link: "HammerOn", pick: "down" }),
      ev(2, { pick: "hammer" }),
      ev(3, { accent: true, pick: "down" }),
      null,
      ev(0, { palmMute: true, pick: "down" }),
      ev(0, { palmMute: true, pick: "up" }),
      ev(5, { accent: true, link: "HammerOn", pick: "down" }),
      ev(6, { link: "PullOff", pick: "hammer" }),
      ev(5, { pick: "pull" }),
      ev(3, { pick: "up" }),
      ev(2, { link: "PullOff", pick: "down" }),
      ev(1, { link: "PullOff", pick: "pull" }),
      ev(0, { pick: "pull", accent: true }),
      null,
      // Bar 2: climbing four-finger turnaround to high root
      ev(0, { palmMute: true, pick: "down" }),
      ev(1, { palmMute: true, pick: "up" }),
      ev(2, { palmMute: true, pick: "down" }),
      ev(3, { palmMute: true, pick: "up" }),
      ev(5, { accent: true, link: "HammerOn", pick: "down" }),
      ev(6, { pick: "hammer" }),
      ev(7, { accent: true, pick: "down" }),
      null,
      ev(10, { link: "HammerOn", pick: "down" }),
      ev(11, { link: "HammerOn", pick: "hammer" }),
      ev(12, { accent: true, pick: "hammer" }),
      null,
      ev(10, { link: "PullOff", pick: "down" }),
      ev(7, { pick: "pull" }),
      ev(12, { accent: true, pick: "down" }),
      null,
    ],
  },

  // Part 2: Blues-Rock minor blues shuffle solo (4/4, 8ths shuffle 2:1, 4 bars = 32 steps)
  LickPart2BluesRock: {
    pattern: "LickPart2BluesRock",
    preferMinFret: 5,
    preferLowString: 2,
    backing: [
      { rootOffset: 0, suffix: "m7", intervals: [0, 3, 7, 10], groove: "shuffle" },
      { rootOffset: 5, suffix: "m7", intervals: [0, 3, 7, 10], groove: "shuffle" },
      { rootOffset: 0, suffix: "m7", intervals: [0, 3, 7, 10], groove: "shuffle" },
      { rootOffset: 7, suffix: "7", intervals: [0, 4, 7, 10], groove: "shuffle" },
    ],
    events: [
      // Bar 1 (i7): pickup slide into minor 3rd + blue note pull-off
      ev(0, { pick: "down", accent: true }),
      ev(3, { link: "HammerOn", pick: "up" }),
      ev(5, { link: "Slide", pick: "hammer" }),
      ev(7, { accent: true, pick: "up" }),
      ev(10, { link: "PullOff", pick: "down" }),
      ev(7, { pick: "pull" }),
      ev(6, { link: "PullOff", pick: "down" }),
      ev(5, { pick: "pull" }),
      // Bar 2 (iv7): upper pentatonic roll & hold
      ev(7, { link: "Slide", accent: true, pick: "down" }),
      ev(10, { pick: "up" }),
      ev(12, { accent: true, link: "HammerOn", pick: "down" }),
      ev(15, { link: "PullOff", pick: "hammer" }),
      ev(12, { pick: "pull" }),
      ev(10, { pick: "up" }),
      ev(12, { accent: true, pick: "down", span: 2 }),
      null,
      // Bar 3 (i7): blue-note cascade descending
      ev(15, { accent: true, link: "PullOff", pick: "down" }),
      ev(12, { pick: "pull" }),
      ev(10, { link: "PullOff", pick: "down" }),
      ev(7, { pick: "pull" }),
      ev(6, { link: "PullOff", pick: "down" }),
      ev(5, { pick: "pull" }),
      ev(3, { link: "HammerOn", pick: "down" }),
      ev(5, { pick: "hammer" }),
      // Bar 4 (V7 -> i): classic rock-blues resolution
      ev(7, { accent: true, pick: "down" }),
      null,
      ev(5, { link: "PullOff", pick: "down" }),
      ev(3, { pick: "pull" }),
      ev(0, { accent: true, pick: "down" }),
      null,
      ev(10, { link: "Slide", pick: "up" }),
      ev(12, { accent: true, pick: "down" }),
    ],
  },

  // Part 3: CAGED singing cross-neck melodic line (4/4, 8ths, 4 bars = 32 steps)
  LickPart3CagedSinging: {
    pattern: "LickPart3CagedSinging",
    preferMinFret: 3,
    preferLowString: 2,
    backing: [
      { rootOffset: 0, suffix: "maj7", intervals: [0, 4, 7, 11], groove: "pad" },
      { rootOffset: 9, suffix: "m7", intervals: [0, 3, 7, 10], groove: "pad" },
      { rootOffset: 5, suffix: "maj7", intervals: [0, 4, 7, 11], groove: "pad" },
      { rootOffset: 7, suffix: "", intervals: [0, 4, 7], groove: "pad" },
    ],
    events: [
      // Bar 1 (Imaj7): lyrical climb from 3rd -> 5th -> 9th
      ev(4, { accent: true, pick: "down" }),
      ev(7, { link: "Slide", pick: "up" }),
      ev(9, { pick: "down" }),
      ev(11, { accent: true, pick: "up" }),
      ev(12, { pick: "down" }),
      null,
      ev(14, { link: "Slide", pick: "down" }),
      ev(16, { accent: true, pick: "up" }),
      // Bar 2 (vi7): shift into upper CAGED shape
      ev(16, { link: "PullOff", pick: "down" }),
      ev(14, { pick: "pull" }),
      ev(12, { accent: true, pick: "down" }),
      ev(9, { pick: "up" }),
      ev(12, { link: "Slide", pick: "down" }),
      ev(14, { pick: "up" }),
      ev(12, { accent: true, pick: "down" }),
      null,
      // Bar 3 (IVmaj7): bright Lydian-like 4th-to-6th contour
      ev(9, { accent: true, link: "HammerOn", pick: "down" }),
      ev(11, { pick: "hammer" }),
      ev(12, { pick: "down" }),
      ev(16, { accent: true, pick: "up" }),
      ev(17, { link: "PullOff", pick: "down" }),
      ev(16, { pick: "pull" }),
      ev(14, { pick: "down" }),
      ev(12, { pick: "up" }),
      // Bar 4 (V -> I): resolve gracefully to tonic
      ev(11, { accent: true, link: "HammerOn", pick: "down" }),
      ev(14, { pick: "hammer" }),
      ev(11, { link: "PullOff", pick: "down" }),
      ev(7, { pick: "pull" }),
      ev(9, { link: "Slide", pick: "down" }),
      ev(12, { accent: true, pick: "up" }),
      null,
      null,
    ],
  },

  // Part 4: Fusion 3-over-4 cross-beat displacement lick (4/4, 16ths, 2 bars = 32 steps)
  LickPart4Crossbeat: {
    pattern: "LickPart4Crossbeat",
    preferMinFret: 5,
    preferLowString: 2,
    backing: [
      { rootOffset: 0, suffix: "m7", intervals: [0, 3, 7, 10], groove: "funk" },
      { rootOffset: 5, suffix: "7", intervals: [0, 4, 7, 10], groove: "funk" },
    ],
    events: [
      // Bar 1: 3-note pentatonic groupings across 16th-note grid (> on every 3rd)
      ev(0, { accent: true, pick: "down" }),
      ev(3, { pick: "up" }),
      ev(5, { pick: "down" }),
      ev(3, { accent: true, pick: "up" }),
      ev(5, { pick: "down" }),
      ev(7, { pick: "up" }),
      ev(5, { accent: true, pick: "down" }),
      ev(7, { pick: "up" }),
      ev(10, { pick: "down" }),
      ev(7, { accent: true, pick: "up" }),
      ev(10, { pick: "down" }),
      ev(12, { pick: "up" }),
      ev(15, { accent: true, link: "PullOff", pick: "down" }),
      ev(12, { pick: "pull" }),
      ev(10, { pick: "down" }),
      null,
      // Bar 2: syncopated descending 3s into crisp pocket landing
      ev(12, { accent: true, pick: "down" }),
      ev(10, { pick: "up" }),
      ev(7, { pick: "down" }),
      ev(10, { accent: true, pick: "up" }),
      ev(7, { pick: "down" }),
      ev(5, { pick: "up" }),
      ev(7, { accent: true, pick: "down" }),
      ev(5, { pick: "up" }),
      ev(3, { pick: "down" }),
      ev(5, { accent: true, link: "Slide", pick: "up" }),
      ev(7, { pick: "down" }),
      null,
      ev(10, { link: "HammerOn", pick: "down" }),
      ev(12, { accent: true, pick: "hammer" }),
      null,
      null,
    ],
  },

  // Part 5: Modern rock cascading 4-note sequence + 3+3+2 Tresillo hook (4/4, 16ths, 2 bars = 32 steps)
  LickPart5Cascade: {
    pattern: "LickPart5Cascade",
    preferMinFret: 5,
    preferLowString: 2,
    backing: [
      { rootOffset: 0, suffix: "m7", intervals: [0, 3, 7, 10], groove: "power" },
      { rootOffset: 10, suffix: "", intervals: [0, 4, 7], groove: "power" },
    ],
    events: [
      // Bar 1: Eric Johnson style 4-note descending pentatonic cascades
      ev(15, { accent: true, pick: "down" }),
      ev(12, { pick: "up" }),
      ev(10, { pick: "down" }),
      ev(7, { pick: "up" }),
      ev(12, { accent: true, pick: "down" }),
      ev(10, { pick: "up" }),
      ev(7, { pick: "down" }),
      ev(5, { pick: "up" }),
      ev(10, { accent: true, pick: "down" }),
      ev(7, { pick: "up" }),
      ev(5, { pick: "down" }),
      ev(3, { pick: "up" }),
      ev(5, { accent: true, link: "Slide", pick: "down" }),
      ev(7, { pick: "up" }),
      null,
      null,
      // Bar 2: punchy 3+3+2 Tresillo rhythmic hook (>1 2 3 >4 5 6 >7 8)
      ev(7, { accent: true, pick: "down" }),
      ev(10, { pick: "up" }),
      ev(12, { pick: "down" }),
      ev(10, { accent: true, pick: "up" }),
      ev(12, { pick: "down" }),
      ev(15, { pick: "up" }),
      ev(12, { accent: true, pick: "down" }),
      null,
      ev(10, { accent: true, link: "HammerOn", pick: "down" }),
      ev(12, { pick: "hammer" }),
      ev(15, { pick: "down" }),
      ev(12, { accent: true, link: "PullOff", pick: "up" }),
      ev(10, { pick: "pull" }),
      ev(7, { pick: "down" }),
      ev(12, { accent: true, pick: "down" }),
      null,
    ],
  },

  // Part 6: Modern Fusion 3rds & 4ths wide-interval melody (4/4, 8ths, 4 bars = 32 steps)
  LickPart6Intervals: {
    pattern: "LickPart6Intervals",
    preferMinFret: 5,
    preferLowString: 2,
    backing: [
      { rootOffset: 0, suffix: "maj7", intervals: [0, 4, 7, 11], groove: "pad" },
      { rootOffset: 5, suffix: "maj7", intervals: [0, 4, 7, 11], groove: "pad" },
      { rootOffset: 2, suffix: "m7", intervals: [0, 3, 7, 10], groove: "pad" },
      { rootOffset: 7, suffix: "7", intervals: [0, 4, 7, 10], groove: "pad" },
    ],
    events: [
      // Bar 1 (Imaj7): ascending 3rds + 4th leap
      ev(0, { accent: true, pick: "down" }),
      ev(4, { pick: "up" }),
      ev(2, { pick: "down" }),
      ev(7, { accent: true, pick: "up" }),
      ev(4, { pick: "down" }),
      ev(9, { pick: "up" }),
      ev(11, { accent: true, pick: "down" }),
      null,
      // Bar 2 (IVmaj7): quartal leap (4ths) motif
      ev(5, { accent: true, pick: "down" }),
      ev(9, { pick: "up" }),
      ev(12, { pick: "down" }),
      ev(7, { pick: "up" }),
      ev(11, { accent: true, pick: "down" }),
      ev(16, { pick: "up" }),
      ev(14, { accent: true, pick: "down" }),
      null,
      // Bar 3 (ii7): reverse 3rds & 4ths descending
      ev(17, { accent: true, pick: "down" }),
      ev(14, { pick: "up" }),
      ev(16, { pick: "down" }),
      ev(12, { pick: "up" }),
      ev(14, { accent: true, pick: "down" }),
      ev(9, { pick: "up" }),
      ev(11, { pick: "down" }),
      ev(7, { pick: "up" }),
      // Bar 4 (V7 -> I): open 4th resolution to bright 3rd/root
      ev(9, { accent: true, pick: "down" }),
      ev(4, { pick: "up" }),
      ev(7, { pick: "down" }),
      ev(11, { pick: "up" }),
      ev(12, { accent: true, pick: "down" }),
      null,
      null,
      null,
    ],
  },

  // Part 7: Instrumental Rock wide string-skipping solo lick (4/4, 16ths, 2 bars = 32 steps)
  LickPart7StringSkip: {
    pattern: "LickPart7StringSkip",
    preferMinFret: 5,
    preferLowString: 1,
    backing: [
      { rootOffset: 0, suffix: "m7", intervals: [0, 3, 7, 10], groove: "power" },
      { rootOffset: 10, suffix: "", intervals: [0, 4, 7], groove: "power" },
    ],
    events: [
      // Bar 1: Paul Gilbert style wide octave/6th string-skipping phrases
      ev(0, { accent: true, link: "HammerOn", pick: "down" }),
      ev(3, { pick: "hammer" }),
      ev(10, { accent: true, link: "HammerOn", pick: "down" }),
      ev(12, { pick: "hammer" }),
      ev(3, { link: "HammerOn", pick: "down" }),
      ev(5, { pick: "hammer" }),
      ev(12, { accent: true, link: "HammerOn", pick: "down" }),
      ev(15, { pick: "hammer" }),
      ev(5, { link: "HammerOn", pick: "down" }),
      ev(7, { pick: "hammer" }),
      ev(15, { accent: true, link: "HammerOn", pick: "down" }),
      ev(17, { pick: "hammer" }),
      ev(19, { accent: true, link: "PullOff", pick: "down" }),
      ev(17, { pick: "pull" }),
      ev(15, { pick: "down" }),
      null,
      // Bar 2: wide descending skips back into power root
      ev(17, { accent: true, link: "PullOff", pick: "down" }),
      ev(15, { pick: "pull" }),
      ev(7, { link: "PullOff", pick: "down" }),
      ev(5, { pick: "pull" }),
      ev(15, { accent: true, link: "PullOff", pick: "down" }),
      ev(12, { pick: "pull" }),
      ev(5, { link: "PullOff", pick: "down" }),
      ev(3, { pick: "pull" }),
      ev(12, { accent: true, link: "PullOff", pick: "down" }),
      ev(10, { pick: "pull" }),
      ev(7, { pick: "down" }),
      ev(10, { link: "Slide", pick: "up" }),
      ev(12, { accent: true, pick: "down" }),
      null,
      null,
      null,
    ],
  },

  // Part 8: Neo-Soul / John Mayer double-stop slide & triad fill (4/4, 8ths, 4 bars = 32 steps)
  LickPart8NeoSoul: {
    pattern: "LickPart8NeoSoul",
    preferMinFret: 5,
    preferLowString: 2,
    backing: [
      { rootOffset: 0, suffix: "maj7", intervals: [0, 4, 7, 11], groove: "pad" },
      { rootOffset: 9, suffix: "m7", intervals: [0, 3, 7, 10], groove: "pad" },
      { rootOffset: 2, suffix: "m7", intervals: [0, 3, 7, 10], groove: "pad" },
      { rootOffset: 7, suffix: "9", intervals: [0, 4, 7, 10, 14], groove: "pad" },
    ],
    events: [
      // Bar 1 (Imaj7): lush 3rd & 6th double-stop slide
      ev([0, 4], { accent: true }),
      ev([2, 5], { link: "Slide" }),
      ev([4, 7], { accent: true }),
      null,
      ev([4, 12], {}),
      ev([7, 16], { accent: true }),
      ev([5, 14], {}),
      null,
      // Bar 2 (vi7): soulful upper double-stops + triad answer
      ev([9, 12], { accent: true, link: "Slide" }),
      ev([11, 14], {}),
      ev([12, 16], { accent: true }),
      null,
      ev(12, { pick: "down" }),
      ev(9, { pick: "up" }),
      ev([4, 9], { accent: true }),
      null,
      // Bar 3 (ii7): warm 6th double-stop walkup
      ev([2, 9], { accent: true }),
      ev([4, 11], { link: "Slide" }),
      ev([5, 12], { accent: true }),
      null,
      ev([7, 14], {}),
      ev([9, 16], { accent: true }),
      ev([7, 14], {}),
      ev([5, 12], {}),
      // Bar 4 (V9 -> I): gospel/R&B 3rd double-stop turnaround
      ev([7, 11], { accent: true, link: "Slide" }),
      ev([9, 12], {}),
      ev([11, 14], { accent: true }),
      null,
      ev([12, 16], { accent: true }),
      null,
      null,
      null,
    ],
  },

  // Part 9: Neoclassical sweep-picking climax lick (4/4, triplets, 4 bars = 48 steps)
  LickPart9Sweep: {
    pattern: "LickPart9Sweep",
    preferMinFret: 5,
    preferLowString: 3,
    backing: [
      { rootOffset: 0, suffix: "m", intervals: [0, 3, 7], groove: "neoclassical" },
      { rootOffset: 8, suffix: "", intervals: [0, 4, 7], groove: "neoclassical" },
      { rootOffset: 5, suffix: "m", intervals: [0, 3, 7], groove: "neoclassical" },
      { rootOffset: 7, suffix: "7", intervals: [0, 4, 7, 10], groove: "neoclassical" },
    ],
    events: [
      // Bar 1 (im): 3-string minor triad sweep x2
      ev(0, { accent: true, pick: "down" }), ev(3, { pick: "down" }), ev(7, { link: "HammerOn", pick: "down" }),
      ev(12, { accent: true, link: "PullOff", pick: "hammer" }), ev(7, { pick: "pull" }), ev(3, { pick: "up" }),
      ev(0, { accent: true, pick: "down" }), ev(3, { pick: "down" }), ev(7, { link: "HammerOn", pick: "down" }),
      ev(12, { accent: true, link: "PullOff", pick: "hammer" }), ev(7, { pick: "pull" }), ev(3, { pick: "up" }),
      // Bar 2 (bVI): major triad sweep up a half-step color
      ev(0, { accent: true, pick: "down" }), ev(3, { pick: "down" }), ev(8, { link: "HammerOn", pick: "down" }),
      ev(12, { accent: true, link: "PullOff", pick: "hammer" }), ev(8, { pick: "pull" }), ev(3, { pick: "up" }),
      ev(0, { accent: true, pick: "down" }), ev(3, { pick: "down" }), ev(8, { link: "HammerOn", pick: "down" }),
      ev(12, { accent: true, link: "PullOff", pick: "hammer" }), ev(8, { pick: "pull" }), ev(3, { pick: "up" }),
      // Bar 3 (ivm): subdominant minor sweep
      ev(0, { accent: true, pick: "down" }), ev(5, { pick: "down" }), ev(8, { link: "HammerOn", pick: "down" }),
      ev(12, { accent: true, link: "PullOff", pick: "hammer" }), ev(8, { pick: "pull" }), ev(5, { pick: "up" }),
      ev(0, { accent: true, pick: "down" }), ev(5, { pick: "down" }), ev(8, { link: "HammerOn", pick: "down" }),
      ev(12, { accent: true, link: "PullOff", pick: "hammer" }), ev(8, { pick: "pull" }), ev(5, { pick: "up" }),
      // Bar 4 (V7 / vii° -> i): diminished sweep climax landing on high root!
      ev(2, { accent: true, pick: "down" }), ev(5, { pick: "down" }), ev(11, { link: "HammerOn", pick: "down" }),
      ev(14, { accent: true, link: "PullOff", pick: "hammer" }), ev(11, { pick: "pull" }), ev(8, { pick: "up" }),
      ev(11, { accent: true, link: "Slide", pick: "down" }), ev(12, { accent: true, pick: "up" }), null,
      null, null, null,
    ],
  },

  // Part 10: Metal Palm-Mute Gallop + 3NPS Legato Shred Burst (4/4, 16ths, 2 bars = 32 steps)
  LickPart10ShredCombo: {
    pattern: "LickPart10ShredCombo",
    preferMinFret: 5,
    preferLowString: 0,
    backing: [
      { rootOffset: 0, suffix: "5", intervals: [0, 7, 12], groove: "power" },
      { rootOffset: 10, suffix: "5", intervals: [0, 7, 12], groove: "power" },
    ],
    events: [
      // Bar 1: heavy P.M. gallop driving riff
      ev(0, { accent: true, palmMute: true, pick: "down" }),
      null,
      ev(0, { palmMute: true, pick: "down" }),
      ev(0, { palmMute: true, pick: "up" }),
      ev(7, { accent: true, pick: "down" }),
      null,
      ev(0, { palmMute: true, pick: "down" }),
      ev(0, { palmMute: true, pick: "up" }),
      ev(8, { accent: true, pick: "down" }),
      ev(7, { pick: "up" }),
      ev(5, { palmMute: true, pick: "down" }),
      ev(3, { palmMute: true, pick: "up" }),
      ev(5, { accent: true, pick: "down" }),
      null,
      ev(0, { palmMute: true, pick: "down" }),
      ev(0, { palmMute: true, pick: "up" }),
      // Bar 2: 3NPS-style high-velocity legato shred run to climax
      ev(3, { accent: true, link: "HammerOn", pick: "down" }),
      ev(5, { link: "HammerOn", pick: "hammer" }),
      ev(7, { pick: "hammer" }),
      ev(5, { link: "HammerOn", pick: "down" }),
      ev(7, { accent: true, link: "HammerOn", pick: "hammer" }),
      ev(8, { pick: "hammer" }),
      ev(7, { link: "HammerOn", pick: "down" }),
      ev(8, { link: "HammerOn", pick: "hammer" }),
      ev(10, { accent: true, pick: "hammer" }),
      ev(8, { link: "HammerOn", pick: "down" }),
      ev(10, { link: "HammerOn", pick: "hammer" }),
      ev(12, { accent: true, pick: "hammer" }),
      ev(14, { link: "HammerOn", pick: "down" }),
      ev(15, { link: "Slide", pick: "hammer" }),
      ev(19, { accent: true, pick: "down" }),
      null,
    ],
  },

  // Part 11: Modern Fusion Dorian + Jazz Chromatic Enclosure Lick (4/4, 16ths, 2 bars = 32 steps)
  LickPart11DorianJazz: {
    pattern: "LickPart11DorianJazz",
    preferMinFret: 5,
    preferLowString: 2,
    backing: [
      { rootOffset: 0, suffix: "m7", intervals: [0, 3, 7, 10], groove: "funk" },
      { rootOffset: 5, suffix: "9", intervals: [0, 4, 7, 10, 14], groove: "funk" },
    ],
    events: [
      // Bar 1 (i7): chromatic enclosure into ♭3 (3) & Dorian ♮6 (9) spotlight
      ev(5, { pick: "down" }),
      ev(4, { pick: "up" }),
      ev(2, { pick: "down" }),
      ev(3, { accent: true, pick: "up" }),
      ev(7, { pick: "down" }),
      ev(9, { accent: true, link: "HammerOn", pick: "up" }),
      ev(10, { link: "PullOff", pick: "hammer" }),
      ev(9, { pick: "pull" }),
      ev(7, { accent: true, pick: "down" }),
      null,
      ev(9, { link: "HammerOn", pick: "down" }),
      ev(10, { pick: "hammer" }),
      ev(12, { accent: true, pick: "down" }),
      ev(14, { pick: "up" }),
      ev(12, { pick: "down" }),
      null,
      // Bar 2 (IV9): enclosure into ♮6 (9) -> 5 (7) -> root (12)
      ev(11, { pick: "down" }),
      ev(10, { pick: "up" }),
      ev(8, { pick: "down" }),
      ev(9, { accent: true, pick: "up" }),
      ev(7, { link: "PullOff", pick: "down" }),
      ev(5, { pick: "pull" }),
      ev(3, { accent: true, pick: "down" }),
      null,
      ev(14, { pick: "down" }),
      ev(13, { pick: "up" }),
      ev(11, { pick: "down" }),
      ev(12, { accent: true, pick: "up" }),
      ev(9, { accent: true, pick: "down" }),
      null,
      null,
      null,
    ],
  },

  // Part 12: Fixed 5-8 fret Circle-of-4ths live modulation solo (4/4, 8ths, 4 bars = 32 steps)
  LickPart12Modulate: {
    pattern: "LickPart12Modulate",
    preferMinFret: 5,
    fixedWindow: [5, 8],
    preferLowString: 1,
    backing: [
      { rootOffset: 0, suffix: "maj7", intervals: [0, 4, 7, 11], groove: "pad" },
      { rootOffset: 5, suffix: "maj7", intervals: [0, 4, 7, 11], groove: "pad" },
      { rootOffset: 10, suffix: "maj7", intervals: [0, 4, 7, 11], groove: "pad" },
      { rootOffset: 3, suffix: "maj7", intervals: [0, 4, 7, 11], groove: "pad" },
    ],
    events: [
      // Bar 1 (Key I): 1 - 3 - 5 - 7 - 6 - 5 - 3
      ev(0, { accent: true, keyOffset: 0, nextKeyOffset: 5, pick: "down" }),
      ev(4, { keyOffset: 0, nextKeyOffset: 5, pick: "up" }),
      ev(7, { keyOffset: 0, nextKeyOffset: 5, pick: "down" }),
      ev(11, { accent: true, keyOffset: 0, nextKeyOffset: 5, pick: "up" }),
      ev(9, { keyOffset: 0, nextKeyOffset: 5, pick: "down" }),
      ev(7, { keyOffset: 0, nextKeyOffset: 5, pick: "up" }),
      ev(4, { keyOffset: 0, nextKeyOffset: 5, pick: "down" }),
      null,
      // Bar 2 (Key IV, +5): stays in 5-8 frets, outlines IVmaj7 (1-3-5-9-7-5)
      ev(0, { accent: true, keyOffset: 5, nextKeyOffset: 10, pick: "down" }),
      ev(4, { keyOffset: 5, nextKeyOffset: 10, pick: "up" }),
      ev(7, { keyOffset: 5, nextKeyOffset: 10, pick: "down" }),
      ev(14, { accent: true, keyOffset: 5, nextKeyOffset: 10, pick: "up" }),
      ev(11, { keyOffset: 5, nextKeyOffset: 10, pick: "down" }),
      ev(7, { keyOffset: 5, nextKeyOffset: 10, pick: "up" }),
      ev(4, { keyOffset: 5, nextKeyOffset: 10, pick: "down" }),
      null,
      // Bar 3 (Key bVII, +10): stays in 5-8 frets, outlines bVIImaj7
      ev(0, { accent: true, keyOffset: 10, nextKeyOffset: 3, pick: "down" }),
      ev(4, { keyOffset: 10, nextKeyOffset: 3, pick: "up" }),
      ev(7, { keyOffset: 10, nextKeyOffset: 3, pick: "down" }),
      ev(11, { accent: true, keyOffset: 10, nextKeyOffset: 3, pick: "up" }),
      ev(9, { keyOffset: 10, nextKeyOffset: 3, pick: "down" }),
      ev(7, { keyOffset: 10, nextKeyOffset: 3, pick: "up" }),
      ev(2, { keyOffset: 10, nextKeyOffset: 3, pick: "down" }),
      null,
      // Bar 4 (Key bIII, +3): stays in 5-8 frets, resolves cleanly to root
      ev(4, { accent: true, keyOffset: 3, nextKeyOffset: 0, pick: "down" }),
      ev(7, { keyOffset: 3, nextKeyOffset: 0, pick: "up" }),
      ev(11, { keyOffset: 3, nextKeyOffset: 0, pick: "down" }),
      ev(12, { accent: true, keyOffset: 3, nextKeyOffset: 0, pick: "up" }),
      ev(9, { keyOffset: 3, nextKeyOffset: 0, pick: "down" }),
      ev(7, { keyOffset: 3, nextKeyOffset: 0, pick: "up" }),
      ev(0, { accent: true, keyOffset: 3, nextKeyOffset: 0, pick: "down" }),
      null,
    ],
  },

  // === Additional 24 Boss Licks (2 more per Part -> 3 Boss Licks per Part, 36 total) ===

  // Part 1B: Four-finger legato engine phrase (chromatic, triplets, 2 bars = 24 steps)
  LickPart1LegatoEngine: {
    pattern: "LickPart1LegatoEngine",
    preferMinFret: 5,
    preferLowString: 1,
    backing: [
      { rootOffset: 0, suffix: "5", intervals: [0, 7, 12], groove: "power" },
      { rootOffset: 8, suffix: "5", intervals: [0, 7, 12], groove: "power" },
    ],
    events: [
      ev(0, { accent: true, link: "HammerOn", pick: "down" }), ev(1, { link: "HammerOn", pick: "hammer" }), ev(3, { pick: "hammer" }),
      ev(3, { accent: true, link: "PullOff", pick: "down" }), ev(1, { link: "PullOff", pick: "pull" }), ev(0, { pick: "pull" }),
      ev(5, { accent: true, link: "HammerOn", pick: "down" }), ev(7, { link: "HammerOn", pick: "hammer" }), ev(8, { pick: "hammer" }),
      ev(7, { accent: true, pick: "down" }), null, ev(5, { pick: "up" }),
      ev(7, { accent: true, link: "HammerOn", pick: "down" }), ev(8, { link: "HammerOn", pick: "hammer" }), ev(10, { pick: "hammer" }),
      ev(10, { accent: true, link: "PullOff", pick: "down" }), ev(8, { link: "PullOff", pick: "pull" }), ev(7, { pick: "pull" }),
      ev(10, { accent: true, link: "Slide", pick: "down" }), ev(12, { accent: true, pick: "up" }), null,
      ev(11, { link: "HammerOn", pick: "down" }), ev(12, { accent: true, pick: "hammer" }), null,
    ],
  },

  // Part 1C: Cross-finger Funk chromatic groove riff (chromatic, 16ths, 2 bars = 32 steps)
  LickPart1SpiderGroove: {
    pattern: "LickPart1SpiderGroove",
    preferMinFret: 5,
    preferLowString: 0,
    backing: [
      { rootOffset: 0, suffix: "m7", intervals: [0, 3, 7, 10], groove: "funk" },
      { rootOffset: 0, suffix: "m7", intervals: [0, 3, 7, 10], groove: "funk" },
    ],
    events: [
      ev(0, { accent: true, pick: "down" }), ev(2, { palmMute: true, pick: "up" }), ev(1, { palmMute: true, pick: "down" }), ev(3, { accent: true, pick: "up" }),
      null, ev(0, { palmMute: true, pick: "down" }), ev(5, { accent: true, pick: "up" }), null,
      ev(5, { pick: "down" }), ev(7, { palmMute: true, pick: "up" }), ev(6, { palmMute: true, pick: "down" }), ev(8, { accent: true, pick: "up" }),
      ev(7, { link: "PullOff", pick: "down" }), ev(5, { pick: "pull" }), null, ev(3, { pick: "up" }),
      ev(0, { accent: true, pick: "down" }), ev(3, { pick: "up" }), ev(2, { palmMute: true, pick: "down" }), ev(5, { accent: true, pick: "up" }),
      ev(7, { link: "HammerOn", pick: "down" }), ev(8, { link: "PullOff", pick: "hammer" }), ev(7, { pick: "pull" }), null,
      ev(10, { accent: true, pick: "down" }), ev(12, { pick: "up" }), ev(11, { palmMute: true, pick: "down" }), ev(10, { pick: "up" }),
      ev(12, { accent: true, pick: "down" }), null, null, null,
    ],
  },

  // Part 2B: Classic straight-16th hard rock minor pentatonic burst (minor_pent, 16ths, 2 bars = 32 steps)
  LickPart2ClassicRock: {
    pattern: "LickPart2ClassicRock",
    preferMinFret: 5,
    preferLowString: 2,
    backing: [
      { rootOffset: 0, suffix: "5", intervals: [0, 7, 12], groove: "power" },
      { rootOffset: 10, suffix: "5", intervals: [0, 7, 12], groove: "power" },
    ],
    events: [
      ev(10, { accent: true, link: "PullOff", pick: "down" }), ev(7, { pick: "pull" }), ev(10, { pick: "down" }), ev(12, { accent: true, pick: "up" }),
      ev(10, { link: "PullOff", pick: "down" }), ev(7, { pick: "pull" }), ev(5, { pick: "down" }), ev(7, { pick: "up" }),
      ev(10, { accent: true, link: "Slide", pick: "down" }), ev(12, { pick: "up" }), ev(15, { accent: true, link: "PullOff", pick: "down" }), ev(12, { pick: "pull" }),
      ev(15, { accent: true, pick: "down" }), null, ev(12, { pick: "up" }), null,
      ev(15, { accent: true, link: "PullOff", pick: "down" }), ev(12, { pick: "pull" }), ev(10, { link: "PullOff", pick: "down" }), ev(7, { pick: "pull" }),
      ev(10, { accent: true, link: "PullOff", pick: "down" }), ev(7, { pick: "pull" }), ev(5, { link: "PullOff", pick: "down" }), ev(3, { pick: "pull" }),
      ev(5, { accent: true, link: "HammerOn", pick: "down" }), ev(7, { pick: "hammer" }), ev(10, { link: "Slide", pick: "down" }), ev(12, { accent: true, pick: "up" }),
      null, null, null, null,
    ],
  },

  // Part 2C: Bright major pentatonic Southern-Rock / melodic solo (major_pent, 8ths, 4 bars = 32 steps)
  LickPart2MajPent: {
    pattern: "LickPart2MajPent",
    preferMinFret: 5,
    preferLowString: 2,
    backing: [
      { rootOffset: 0, suffix: "", intervals: [0, 4, 7], groove: "pad" },
      { rootOffset: 7, suffix: "", intervals: [0, 4, 7], groove: "pad" },
      { rootOffset: 9, suffix: "m7", intervals: [0, 3, 7, 10], groove: "pad" },
      { rootOffset: 5, suffix: "", intervals: [0, 4, 7], groove: "pad" },
    ],
    events: [
      ev(0, { accent: true, link: "HammerOn", pick: "down" }), ev(2, { link: "Slide", pick: "hammer" }), ev(4, { accent: true, pick: "down" }), ev(7, { pick: "up" }),
      ev(9, { accent: true, link: "HammerOn", pick: "down" }), ev(12, { pick: "hammer" }), ev(9, { pick: "down" }), null,
      ev(12, { accent: true, link: "Slide", pick: "down" }), ev(14, { pick: "up" }), ev(16, { accent: true, link: "PullOff", pick: "down" }), ev(14, { pick: "pull" }),
      ev(12, { pick: "down" }), ev(9, { pick: "up" }), ev(7, { accent: true, pick: "down" }), null,
      ev(9, { accent: true, link: "Slide", pick: "down" }), ev(12, { pick: "up" }), ev(14, { link: "HammerOn", pick: "down" }), ev(16, { accent: true, pick: "hammer" }),
      ev(14, { link: "PullOff", pick: "down" }), ev(12, { pick: "pull" }), ev(9, { pick: "down" }), ev(7, { pick: "up" }),
      ev(4, { accent: true, link: "Slide", pick: "down" }), ev(7, { pick: "up" }), ev(9, { link: "HammerOn", pick: "down" }), ev(12, { accent: true, pick: "hammer" }),
      null, null, null, null,
    ],
  },

  // Part 3B: Epic natural minor ballad solo climbing across CAGED boxes (natural_minor, 8ths, 4 bars = 32 steps)
  LickPart3MinorBallad: {
    pattern: "LickPart3MinorBallad",
    preferMinFret: 5,
    preferLowString: 2,
    backing: [
      { rootOffset: 0, suffix: "m", intervals: [0, 3, 7], groove: "pad" },
      { rootOffset: 8, suffix: "maj7", intervals: [0, 4, 7, 11], groove: "pad" },
      { rootOffset: 3, suffix: "", intervals: [0, 4, 7], groove: "pad" },
      { rootOffset: 10, suffix: "", intervals: [0, 4, 7], groove: "pad" },
    ],
    events: [
      ev(0, { accent: true, pick: "down" }), ev(3, { pick: "up" }), ev(7, { accent: true, link: "Slide", pick: "down" }), ev(8, { pick: "up" }),
      ev(7, { link: "PullOff", pick: "down" }), ev(5, { pick: "pull" }), ev(3, { accent: true, pick: "down" }), null,
      ev(8, { accent: true, link: "HammerOn", pick: "down" }), ev(10, { pick: "hammer" }), ev(12, { accent: true, pick: "down" }), ev(15, { pick: "up" }),
      ev(14, { link: "PullOff", pick: "down" }), ev(12, { pick: "pull" }), ev(10, { accent: true, pick: "down" }), null,
      ev(15, { accent: true, link: "Slide", pick: "down" }), ev(17, { pick: "up" }), ev(15, { link: "PullOff", pick: "down" }), ev(14, { pick: "pull" }),
      ev(12, { accent: true, pick: "down" }), ev(10, { pick: "up" }), ev(8, { pick: "down" }), ev(7, { pick: "up" }),
      ev(10, { accent: true, link: "Slide", pick: "down" }), ev(12, { accent: true, pick: "up" }), null, null,
      ev(10, { link: "HammerOn", pick: "down" }), ev(12, { accent: true, pick: "hammer" }), null, null,
    ],
  },

  // Part 3C: Diagonal CAGED connector run with breath rests (major, 16ths, 2 bars = 32 steps)
  LickPart3CagedHighway: {
    pattern: "LickPart3CagedHighway",
    preferMinFret: 3,
    preferLowString: 1,
    backing: [
      { rootOffset: 0, suffix: "maj7", intervals: [0, 4, 7, 11], groove: "funk" },
      { rootOffset: 5, suffix: "maj7", intervals: [0, 4, 7, 11], groove: "funk" },
    ],
    events: [
      ev(0, { accent: true, pick: "down" }), ev(2, { pick: "up" }), ev(4, { link: "Slide", pick: "down" }), ev(5, { pick: "up" }),
      ev(7, { accent: true, pick: "down" }), ev(9, { pick: "up" }), ev(11, { link: "Slide", pick: "down" }), ev(12, { accent: true, pick: "up" }),
      null, ev(14, { pick: "down" }), ev(16, { accent: true, link: "PullOff", pick: "up" }), ev(14, { pick: "pull" }),
      ev(12, { accent: true, pick: "down" }), ev(11, { pick: "up" }), ev(9, { pick: "down" }), null,
      ev(9, { accent: true, link: "HammerOn", pick: "down" }), ev(11, { pick: "hammer" }), ev(12, { link: "Slide", pick: "down" }), ev(14, { pick: "up" }),
      ev(16, { accent: true, pick: "down" }), ev(17, { pick: "up" }), ev(16, { link: "PullOff", pick: "down" }), ev(14, { pick: "pull" }),
      ev(12, { accent: true, pick: "down" }), ev(11, { pick: "up" }), ev(9, { pick: "down" }), ev(7, { pick: "up" }),
      ev(12, { accent: true, pick: "down" }), null, null, null,
    ],
  },

  // Part 4B: Offbeat syncopated bounce phrase (major_pent, 16ths, 2 bars = 32 steps)
  LickPart4OffbeatBounce: {
    pattern: "LickPart4OffbeatBounce",
    preferMinFret: 5,
    preferLowString: 2,
    backing: [
      { rootOffset: 0, suffix: "maj7", intervals: [0, 4, 7, 11], groove: "funk" },
      { rootOffset: 7, suffix: "7", intervals: [0, 4, 7, 10], groove: "funk" },
    ],
    events: [
      ev(0, { pick: "down" }), ev(2, { pick: "up" }), ev(4, { accent: true, pick: "down" }), ev(2, { pick: "up" }),
      ev(4, { pick: "down" }), ev(7, { pick: "up" }), ev(9, { accent: true, pick: "down" }), null,
      ev(7, { pick: "down" }), ev(9, { pick: "up" }), ev(12, { accent: true, pick: "down" }), ev(9, { pick: "up" }),
      ev(12, { pick: "down" }), ev(14, { pick: "up" }), ev(16, { accent: true, pick: "down" }), null,
      ev(14, { pick: "down" }), ev(12, { pick: "up" }), ev(14, { accent: true, link: "PullOff", pick: "down" }), ev(12, { pick: "pull" }),
      ev(9, { pick: "down" }), ev(7, { pick: "up" }), ev(9, { accent: true, pick: "down" }), null,
      ev(4, { pick: "down" }), ev(7, { pick: "up" }), ev(9, { accent: true, link: "Slide", pick: "down" }), ev(12, { accent: true, pick: "up" }),
      null, null, null, null,
    ],
  },

  // Part 4C: Driving rock triplet sequence solo (minor_pent, triplets, 2 bars = 24 steps)
  LickPart4TripletRock: {
    pattern: "LickPart4TripletRock",
    preferMinFret: 5,
    preferLowString: 2,
    backing: [
      { rootOffset: 0, suffix: "5", intervals: [0, 7, 12], groove: "power" },
      { rootOffset: 10, suffix: "5", intervals: [0, 7, 12], groove: "power" },
    ],
    events: [
      ev(0, { accent: true, pick: "down" }), ev(3, { pick: "up" }), ev(5, { pick: "down" }),
      ev(3, { accent: true, pick: "up" }), ev(5, { pick: "down" }), ev(7, { pick: "up" }),
      ev(5, { accent: true, pick: "down" }), ev(7, { pick: "up" }), ev(10, { pick: "down" }),
      ev(7, { accent: true, pick: "up" }), ev(10, { pick: "down" }), ev(12, { pick: "up" }),
      ev(15, { accent: true, link: "PullOff", pick: "down" }), ev(12, { pick: "pull" }), ev(10, { pick: "up" }),
      ev(12, { accent: true, link: "PullOff", pick: "down" }), ev(10, { pick: "pull" }), ev(7, { pick: "up" }),
      ev(10, { accent: true, link: "Slide", pick: "down" }), ev(12, { accent: true, pick: "up" }), null,
      ev(15, { accent: true, pick: "down" }), null, null,
    ],
  },

  // Part 5B: Diatonic 4-note sequence heroic climb (major, 16ths, 2 bars = 32 steps)
  LickPart5DiatonicClimb: {
    pattern: "LickPart5DiatonicClimb",
    preferMinFret: 5,
    preferLowString: 2,
    backing: [
      { rootOffset: 0, suffix: "maj7", intervals: [0, 4, 7, 11], groove: "pad" },
      { rootOffset: 5, suffix: "maj7", intervals: [0, 4, 7, 11], groove: "pad" },
    ],
    events: [
      ev(0, { accent: true, pick: "down" }), ev(2, { pick: "up" }), ev(4, { pick: "down" }), ev(5, { pick: "up" }),
      ev(2, { accent: true, pick: "down" }), ev(4, { pick: "up" }), ev(5, { pick: "down" }), ev(7, { pick: "up" }),
      ev(4, { accent: true, pick: "down" }), ev(5, { pick: "up" }), ev(7, { pick: "down" }), ev(9, { pick: "up" }),
      ev(7, { accent: true, pick: "down" }), ev(9, { pick: "up" }), ev(11, { pick: "down" }), ev(12, { pick: "up" }),
      ev(16, { accent: true, pick: "down" }), ev(14, { pick: "up" }), ev(12, { pick: "down" }), ev(11, { pick: "up" }),
      ev(14, { accent: true, pick: "down" }), ev(12, { pick: "up" }), ev(11, { pick: "down" }), ev(9, { pick: "up" }),
      ev(11, { accent: true, link: "Slide", pick: "down" }), ev(12, { accent: true, pick: "up" }), null, null,
      ev(16, { accent: true, pick: "down" }), null, null, null,
    ],
  },

  // Part 5C: Modern 5-note grouping drifting phrase (major, 16ths, 2 bars = 32 steps)
  LickPart5Seq5Modern: {
    pattern: "LickPart5Seq5Modern",
    preferMinFret: 5,
    preferLowString: 2,
    backing: [
      { rootOffset: 0, suffix: "maj7", intervals: [0, 4, 7, 11], groove: "funk" },
      { rootOffset: 5, suffix: "maj7", intervals: [0, 4, 7, 11], groove: "funk" },
    ],
    events: [
      ev(0, { accent: true, pick: "down" }), ev(2, { pick: "up" }), ev(4, { pick: "down" }), ev(5, { pick: "up" }), ev(7, { pick: "down" }),
      ev(2, { accent: true, pick: "up" }), ev(4, { pick: "down" }), ev(5, { pick: "up" }), ev(7, { pick: "down" }), ev(9, { pick: "up" }),
      ev(4, { accent: true, pick: "down" }), ev(5, { pick: "up" }), ev(7, { pick: "down" }), ev(9, { pick: "up" }), ev(11, { pick: "down" }),
      null,
      ev(12, { accent: true, pick: "down" }), ev(11, { pick: "up" }), ev(9, { pick: "down" }), ev(7, { pick: "up" }), ev(5, { pick: "down" }),
      ev(11, { accent: true, pick: "up" }), ev(9, { pick: "down" }), ev(7, { pick: "up" }), ev(5, { pick: "down" }), ev(4, { pick: "up" }),
      ev(7, { accent: true, link: "HammerOn", pick: "down" }), ev(9, { pick: "hammer" }), ev(12, { accent: true, pick: "down" }), null,
      null, null,
    ],
  },

  // Part 6B: Fusion quartal 4th leaps solo (minor_pent, 8ths, 4 bars = 32 steps)
  LickPart6QuartalFusion: {
    pattern: "LickPart6QuartalFusion",
    preferMinFret: 5,
    preferLowString: 2,
    backing: [
      { rootOffset: 0, suffix: "m7", intervals: [0, 3, 7, 10], groove: "funk" },
      { rootOffset: 5, suffix: "m7", intervals: [0, 3, 7, 10], groove: "funk" },
      { rootOffset: 10, suffix: "", intervals: [0, 4, 7], groove: "funk" },
      { rootOffset: 0, suffix: "m7", intervals: [0, 3, 7, 10], groove: "funk" },
    ],
    events: [
      ev(0, { accent: true, pick: "down" }), ev(5, { pick: "up" }), ev(3, { pick: "down" }), ev(7, { accent: true, pick: "up" }),
      ev(5, { pick: "down" }), ev(10, { accent: true, pick: "up" }), ev(12, { pick: "down" }), null,
      ev(7, { accent: true, pick: "down" }), ev(12, { pick: "up" }), ev(10, { pick: "down" }), ev(15, { accent: true, pick: "up" }),
      ev(12, { pick: "down" }), ev(7, { pick: "up" }), ev(10, { accent: true, pick: "down" }), null,
      ev(15, { accent: true, pick: "down" }), ev(10, { pick: "up" }), ev(12, { pick: "down" }), ev(7, { pick: "up" }),
      ev(10, { accent: true, pick: "down" }), ev(5, { pick: "up" }), ev(7, { pick: "down" }), ev(3, { pick: "up" }),
      ev(5, { accent: true, link: "Slide", pick: "down" }), ev(7, { pick: "up" }), ev(12, { accent: true, pick: "down" }), null,
      null, null, null, null,
    ],
  },

  // Part 6C: Sweet pop ballad alternating 3rds intro (major, 8ths, 4 bars = 32 steps)
  LickPart6SweetThirds: {
    pattern: "LickPart6SweetThirds",
    preferMinFret: 5,
    preferLowString: 2,
    backing: [
      { rootOffset: 0, suffix: "maj7", intervals: [0, 4, 7, 11], groove: "pad" },
      { rootOffset: 9, suffix: "m7", intervals: [0, 3, 7, 10], groove: "pad" },
      { rootOffset: 5, suffix: "maj7", intervals: [0, 4, 7, 11], groove: "pad" },
      { rootOffset: 7, suffix: "", intervals: [0, 4, 7], groove: "pad" },
    ],
    events: [
      ev(0, { accent: true, pick: "down" }), ev(4, { pick: "up" }), ev(5, { pick: "down" }), ev(2, { pick: "up" }),
      ev(4, { accent: true, pick: "down" }), ev(7, { pick: "up" }), ev(9, { accent: true, pick: "down" }), null,
      ev(9, { accent: true, pick: "down" }), ev(12, { pick: "up" }), ev(14, { pick: "down" }), ev(11, { pick: "up" }),
      ev(12, { accent: true, pick: "down" }), ev(16, { pick: "up" }), ev(14, { accent: true, pick: "down" }), null,
      ev(17, { accent: true, pick: "down" }), ev(14, { pick: "up" }), ev(16, { pick: "down" }), ev(12, { pick: "up" }),
      ev(14, { accent: true, pick: "down" }), ev(11, { pick: "up" }), ev(12, { pick: "down" }), ev(9, { pick: "up" }),
      ev(11, { accent: true, pick: "down" }), ev(7, { pick: "up" }), ev(9, { link: "Slide", pick: "down" }), ev(12, { accent: true, pick: "up" }),
      null, null, null, null,
    ],
  },

  // Part 7B: Country / Soul singing 6th interval melody (major, 8ths, 4 bars = 32 steps)
  LickPart7SixthBallad: {
    pattern: "LickPart7SixthBallad",
    preferMinFret: 5,
    preferLowString: 2,
    backing: [
      { rootOffset: 0, suffix: "", intervals: [0, 4, 7], groove: "pad" },
      { rootOffset: 5, suffix: "", intervals: [0, 4, 7], groove: "pad" },
      { rootOffset: 9, suffix: "m7", intervals: [0, 3, 7, 10], groove: "pad" },
      { rootOffset: 7, suffix: "", intervals: [0, 4, 7], groove: "pad" },
    ],
    events: [
      ev(0, { accent: true, pick: "down" }), ev(9, { pick: "up" }), ev(7, { pick: "down" }), ev(4, { pick: "up" }),
      ev(2, { accent: true, pick: "down" }), ev(11, { pick: "up" }), ev(12, { accent: true, pick: "down" }), null,
      ev(5, { accent: true, pick: "down" }), ev(14, { pick: "up" }), ev(12, { pick: "down" }), ev(9, { pick: "up" }),
      ev(7, { accent: true, pick: "down" }), ev(16, { pick: "up" }), ev(14, { accent: true, pick: "down" }), null,
      ev(9, { accent: true, pick: "down" }), ev(17, { pick: "up" }), ev(16, { pick: "down" }), ev(12, { pick: "up" }),
      ev(14, { accent: true, pick: "down" }), ev(5, { pick: "up" }), ev(7, { pick: "down" }), ev(11, { pick: "up" }),
      ev(7, { accent: true, pick: "down" }), ev(16, { pick: "up" }), ev(14, { link: "Slide", pick: "down" }), ev(12, { accent: true, pick: "up" }),
      null, null, null, null,
    ],
  },

  // Part 7C: Wide string-skipped triad triplet flourish (major, triplets, 2 bars = 24 steps)
  LickPart7SkipArp: {
    pattern: "LickPart7SkipArp",
    preferMinFret: 5,
    preferLowString: 1,
    backing: [
      { rootOffset: 0, suffix: "maj7", intervals: [0, 4, 7, 11], groove: "neoclassical" },
      { rootOffset: 5, suffix: "maj7", intervals: [0, 4, 7, 11], groove: "neoclassical" },
    ],
    events: [
      ev(0, { accent: true, pick: "down" }), ev(7, { pick: "up" }), ev(16, { pick: "down" }),
      ev(2, { accent: true, pick: "up" }), ev(9, { pick: "down" }), ev(17, { pick: "up" }),
      ev(4, { accent: true, pick: "down" }), ev(11, { pick: "up" }), ev(19, { pick: "down" }),
      ev(16, { accent: true, link: "PullOff", pick: "up" }), ev(12, { pick: "pull" }), ev(7, { pick: "down" }),
      ev(5, { accent: true, pick: "down" }), ev(12, { pick: "up" }), ev(17, { pick: "down" }),
      ev(7, { accent: true, pick: "up" }), ev(14, { pick: "down" }), ev(19, { pick: "up" }),
      ev(16, { accent: true, pick: "down" }), ev(12, { pick: "up" }), ev(7, { pick: "down" }),
      ev(12, { accent: true, pick: "down" }), null, null,
    ],
  },

  // Part 8B: Hendrix / R&B double-stop chord embellishment fill (major, 8ths, 4 bars = 32 steps)
  LickPart8HendrixFill: {
    pattern: "LickPart8HendrixFill",
    preferMinFret: 5,
    preferLowString: 2,
    backing: [
      { rootOffset: 0, suffix: "", intervals: [0, 4, 7], groove: "funk" },
      { rootOffset: 7, suffix: "", intervals: [0, 4, 7], groove: "funk" },
      { rootOffset: 9, suffix: "m7", intervals: [0, 3, 7, 10], groove: "funk" },
      { rootOffset: 5, suffix: "", intervals: [0, 4, 7], groove: "funk" },
    ],
    events: [
      ev([4, 7], { accent: true, link: "HammerOn" }), ev([4, 9], {}), ev([4, 7], { accent: true }), null,
      ev([0, 4], {}), ev([2, 5], { link: "Slide" }), ev([4, 7], { accent: true }), null,
      ev([7, 11], { accent: true, link: "HammerOn" }), ev([7, 12], {}), ev([7, 11], { accent: true }), null,
      ev([2, 7], {}), ev([4, 9], { link: "Slide" }), ev([7, 11], { accent: true }), null,
      ev([9, 12], { accent: true, link: "HammerOn" }), ev([9, 14], {}), ev([9, 12], { accent: true }), null,
      ev([4, 9], {}), ev([7, 12], { accent: true }), ev([9, 14], {}), null,
      ev([5, 9], { accent: true, link: "HammerOn" }), ev([5, 11], {}), ev([5, 9], {}), ev([4, 7], { accent: true }),
      ev([0, 4], { accent: true }), null, null, null,
    ],
  },

  // Part 8C: Gospel / Blackbird open 10ths & 6ths ballad intro (major, 8ths, 4 bars = 32 steps)
  LickPart8GospelTenths: {
    pattern: "LickPart8GospelTenths",
    preferMinFret: 3,
    preferLowString: 0,
    backing: [
      { rootOffset: 0, suffix: "maj7", intervals: [0, 4, 7, 11], groove: "pad" },
      { rootOffset: 9, suffix: "m7", intervals: [0, 3, 7, 10], groove: "pad" },
      { rootOffset: 5, suffix: "maj7", intervals: [0, 4, 7, 11], groove: "pad" },
      { rootOffset: 7, suffix: "", intervals: [0, 4, 7], groove: "pad" },
    ],
    events: [
      ev([0, 16], { accent: true }), null, ev([2, 17], {}), ev([4, 19], { accent: true }),
      null, ev([4, 19], {}), ev([2, 17], {}), ev([0, 16], {}),
      ev([9, 12], { accent: true }), null, ev([7, 16], {}), ev([9, 17], { accent: true }),
      null, ev([7, 16], {}), ev([4, 12], {}), null,
      ev([5, 14], { accent: true }), null, ev([7, 16], {}), ev([9, 17], { accent: true }),
      null, ev([7, 16], {}), ev([5, 14], {}), ev([4, 12], {}),
      ev([7, 11], { accent: true }), ev([9, 14], {}), ev([11, 16], { accent: true }), null,
      ev([12, 16], { accent: true }), null, null, null,
    ],
  },

  // Part 9B: Bright prog-rock major/minor 3-string sweep arpeggios (major, triplets, 4 bars = 48 steps)
  LickPart9MajorSweep: {
    pattern: "LickPart9MajorSweep",
    preferMinFret: 5,
    preferLowString: 3,
    backing: [
      { rootOffset: 0, suffix: "maj7", intervals: [0, 4, 7, 11], groove: "pad" },
      { rootOffset: 9, suffix: "m7", intervals: [0, 3, 7, 10], groove: "pad" },
      { rootOffset: 5, suffix: "maj7", intervals: [0, 4, 7, 11], groove: "pad" },
      { rootOffset: 7, suffix: "", intervals: [0, 4, 7], groove: "pad" },
    ],
    events: [
      // Bar 1 (I)
      ev(0, { accent: true, pick: "down" }), ev(4, { pick: "down" }), ev(7, { link: "HammerOn", pick: "down" }),
      ev(12, { accent: true, link: "PullOff", pick: "hammer" }), ev(7, { pick: "pull" }), ev(4, { pick: "up" }),
      ev(0, { accent: true, pick: "down" }), ev(4, { pick: "down" }), ev(7, { link: "HammerOn", pick: "down" }),
      ev(12, { accent: true, link: "PullOff", pick: "hammer" }), ev(7, { pick: "pull" }), ev(4, { pick: "up" }),
      // Bar 2 (vi)
      ev(0, { accent: true, pick: "down" }), ev(4, { pick: "down" }), ev(9, { link: "HammerOn", pick: "down" }),
      ev(12, { accent: true, link: "PullOff", pick: "hammer" }), ev(9, { pick: "pull" }), ev(4, { pick: "up" }),
      ev(0, { accent: true, pick: "down" }), ev(4, { pick: "down" }), ev(9, { link: "HammerOn", pick: "down" }),
      ev(12, { accent: true, link: "PullOff", pick: "hammer" }), ev(9, { pick: "pull" }), ev(4, { pick: "up" }),
      // Bar 3 (IV)
      ev(0, { accent: true, pick: "down" }), ev(5, { pick: "down" }), ev(9, { link: "HammerOn", pick: "down" }),
      ev(12, { accent: true, link: "PullOff", pick: "hammer" }), ev(9, { pick: "pull" }), ev(5, { pick: "up" }),
      ev(0, { accent: true, pick: "down" }), ev(5, { pick: "down" }), ev(9, { link: "HammerOn", pick: "down" }),
      ev(12, { accent: true, link: "PullOff", pick: "hammer" }), ev(9, { pick: "pull" }), ev(5, { pick: "up" }),
      // Bar 4 (V -> I)
      ev(2, { accent: true, pick: "down" }), ev(7, { pick: "down" }), ev(11, { link: "HammerOn", pick: "down" }),
      ev(14, { accent: true, link: "PullOff", pick: "hammer" }), ev(11, { pick: "pull" }), ev(7, { pick: "up" }),
      ev(11, { accent: true, link: "Slide", pick: "down" }), ev(12, { accent: true, pick: "up" }), null,
      null, null, null,
    ],
  },

  // Part 9C: Modern R&B / Jazz alternating 7th-chord arpeggio line (major, 16ths, 2 bars = 32 steps)
  LickPart9Jazz7thArp: {
    pattern: "LickPart9Jazz7thArp",
    preferMinFret: 5,
    preferLowString: 2,
    backing: [
      { rootOffset: 0, suffix: "maj7", intervals: [0, 4, 7, 11], groove: "funk" },
      { rootOffset: 2, suffix: "m7", intervals: [0, 3, 7, 10], groove: "funk" },
    ],
    events: [
      // Bar 1: Imaj7 up -> vi7 down -> IVmaj7 up -> hold
      ev(0, { accent: true, pick: "down" }), ev(4, { pick: "up" }), ev(7, { pick: "down" }), ev(11, { pick: "up" }),
      ev(16, { accent: true, pick: "down" }), ev(12, { pick: "up" }), ev(9, { pick: "down" }), ev(7, { pick: "up" }),
      ev(5, { accent: true, pick: "down" }), ev(9, { pick: "up" }), ev(12, { pick: "down" }), ev(16, { accent: true, pick: "up" }),
      ev(14, { link: "PullOff", pick: "down" }), ev(12, { pick: "pull", span: 3 }), null, null,
      // Bar 2: ii7 up -> V7 down -> resolve Imaj7
      ev(2, { accent: true, pick: "down" }), ev(5, { pick: "up" }), ev(9, { pick: "down" }), ev(12, { pick: "up" }),
      ev(17, { accent: true, pick: "down" }), ev(14, { pick: "up" }), ev(11, { pick: "down" }), ev(7, { pick: "up" }),
      ev(9, { accent: true, link: "HammerOn", pick: "down" }), ev(11, { pick: "hammer" }), ev(14, { pick: "down" }), ev(12, { accent: true, pick: "up" }),
      null, null, null, null,
    ],
  },

  // Part 10B: Satriani-style 3NPS sextuplet legato flight (major, sextuplets 6, 2 bars = 48 steps)
  LickPart10LegatoFlight: {
    pattern: "LickPart10LegatoFlight",
    preferMinFret: 5,
    preferLowString: 2,
    backing: [
      { rootOffset: 0, suffix: "maj7", intervals: [0, 4, 7, 11], groove: "pad" },
      { rootOffset: 5, suffix: "maj7", intervals: [0, 4, 7, 11], groove: "pad" },
    ],
    events: [
      // Bar 1: silky 6-note legato waves
      ev(0, { accent: true, link: "HammerOn", pick: "down" }), ev(2, { link: "HammerOn", pick: "hammer" }), ev(4, { pick: "hammer" }),
      ev(5, { link: "HammerOn", pick: "down" }), ev(7, { link: "HammerOn", pick: "hammer" }), ev(9, { pick: "hammer" }),
      ev(7, { accent: true, link: "HammerOn", pick: "down" }), ev(9, { link: "HammerOn", pick: "hammer" }), ev(11, { pick: "hammer" }),
      ev(12, { link: "PullOff", pick: "down" }), ev(11, { link: "PullOff", pick: "pull" }), ev(9, { pick: "pull" }),
      ev(11, { accent: true, link: "HammerOn", pick: "down" }), ev(12, { link: "HammerOn", pick: "hammer" }), ev(14, { pick: "hammer" }),
      ev(16, { accent: true, pick: "down" }), null, null,
      ev(14, { accent: true, link: "PullOff", pick: "down" }), ev(12, { link: "PullOff", pick: "pull" }), ev(11, { pick: "pull" }),
      ev(9, { pick: "down" }), null, null,
      // Bar 2: soaring climax & smooth descent to 9th/root
      ev(9, { accent: true, link: "HammerOn", pick: "down" }), ev(11, { link: "HammerOn", pick: "hammer" }), ev(12, { pick: "hammer" }),
      ev(14, { link: "HammerOn", pick: "down" }), ev(16, { link: "HammerOn", pick: "hammer" }), ev(17, { pick: "hammer" }),
      ev(19, { accent: true, link: "PullOff", pick: "down" }), ev(17, { link: "PullOff", pick: "pull" }), ev(16, { pick: "pull" }),
      ev(14, { link: "PullOff", pick: "down" }), ev(12, { link: "PullOff", pick: "pull" }), ev(11, { pick: "pull" }),
      ev(12, { accent: true, link: "Slide", pick: "down" }), ev(14, { accent: true, pick: "up" }), null,
      null, null, null,
      ev(12, { accent: true, pick: "down" }), null, null,
      null, null, null,
    ],
  },

  // Part 10C: Heavy metal twin-guitar gallop main riff (natural_minor, 16ths, 2 bars = 32 steps)
  LickPart10MetalGallop: {
    pattern: "LickPart10MetalGallop",
    preferMinFret: 5,
    preferLowString: 0,
    backing: [
      { rootOffset: 0, suffix: "5", intervals: [0, 7, 12], groove: "power" },
      { rootOffset: 8, suffix: "5", intervals: [0, 7, 12], groove: "power" },
    ],
    events: [
      ev(0, { accent: true, palmMute: true, pick: "down" }), null, ev(0, { palmMute: true, pick: "down" }), ev(0, { palmMute: true, pick: "up" }),
      ev(3, { accent: true, pick: "down" }), null, ev(0, { palmMute: true, pick: "down" }), ev(0, { palmMute: true, pick: "up" }),
      ev(5, { accent: true, pick: "down" }), null, ev(0, { palmMute: true, pick: "down" }), ev(0, { palmMute: true, pick: "up" }),
      ev(7, { accent: true, link: "HammerOn", pick: "down" }), ev(8, { link: "PullOff", pick: "hammer" }), ev(7, { pick: "pull" }), ev(5, { pick: "up" }),
      ev(8, { accent: true, palmMute: true, pick: "down" }), null, ev(8, { palmMute: true, pick: "down" }), ev(8, { palmMute: true, pick: "up" }),
      ev(10, { accent: true, pick: "down" }), null, ev(10, { palmMute: true, pick: "down" }), ev(10, { palmMute: true, pick: "up" }),
      ev(12, { accent: true, pick: "down" }), ev(10, { pick: "up" }), ev(8, { pick: "down" }), ev(7, { pick: "up" }),
      ev(5, { link: "PullOff", pick: "down" }), ev(3, { pick: "pull" }), ev(0, { accent: true, pick: "down" }), null,
    ],
  },

  // Part 11B: Mixolydian Southern-Rock / Blues-Funk shuffle solo (mixolydian, 8ths shuffle 2:1, 4 bars = 32 steps)
  LickPart11Mixolydian: {
    pattern: "LickPart11Mixolydian",
    preferMinFret: 5,
    preferLowString: 2,
    backing: [
      { rootOffset: 0, suffix: "7", intervals: [0, 4, 7, 10], groove: "shuffle" },
      { rootOffset: 10, suffix: "", intervals: [0, 4, 7], groove: "shuffle" },
      { rootOffset: 5, suffix: "", intervals: [0, 4, 7], groove: "shuffle" },
      { rootOffset: 0, suffix: "7", intervals: [0, 4, 7, 10], groove: "shuffle" },
    ],
    events: [
      ev(0, { accent: true, pick: "down" }), ev(4, { pick: "up" }), ev(7, { accent: true, link: "HammerOn", pick: "down" }), ev(9, { pick: "hammer" }),
      ev(10, { accent: true, link: "PullOff", pick: "down" }), ev(9, { pick: "pull" }), ev(7, { pick: "down" }), null,
      ev(10, { accent: true, pick: "down" }), ev(12, { pick: "up" }), ev(14, { accent: true, link: "Slide", pick: "down" }), ev(16, { pick: "up" }),
      ev(14, { link: "PullOff", pick: "down" }), ev(12, { pick: "pull" }), ev(10, { accent: true, pick: "down" }), null,
      ev(9, { accent: true, link: "HammerOn", pick: "down" }), ev(12, { pick: "hammer" }), ev(10, { link: "PullOff", pick: "down" }), ev(9, { pick: "pull" }),
      ev(7, { accent: true, pick: "down" }), ev(5, { pick: "up" }), ev(4, { pick: "down" }), ev(2, { pick: "up" }),
      ev(4, { accent: true, link: "HammerOn", pick: "down" }), ev(7, { pick: "hammer" }), ev(10, { accent: true, link: "Slide", pick: "down" }), ev(12, { accent: true, pick: "up" }),
      null, null, null, null,
    ],
  },

  // Part 11C: Lydian #4 dreamy instrumental rock theme (lydian, 8ths, 4 bars = 32 steps)
  LickPart11LydianDream: {
    pattern: "LickPart11LydianDream",
    preferMinFret: 5,
    preferLowString: 2,
    backing: [
      { rootOffset: 0, suffix: "maj7", intervals: [0, 4, 7, 11], groove: "pad" },
      { rootOffset: 2, suffix: "", intervals: [0, 4, 7], groove: "pad" },
      { rootOffset: 0, suffix: "maj7", intervals: [0, 4, 7, 11], groove: "pad" },
      { rootOffset: 2, suffix: "", intervals: [0, 4, 7], groove: "pad" },
    ],
    events: [
      ev(0, { accent: true, pick: "down" }), ev(4, { pick: "up" }), ev(6, { accent: true, link: "Slide", pick: "down" }), ev(7, { pick: "up" }),
      ev(11, { accent: true, pick: "down" }), null, ev(9, { pick: "down" }), ev(6, { pick: "up" }),
      ev(7, { accent: true, link: "HammerOn", pick: "down" }), ev(9, { pick: "hammer" }), ev(14, { accent: true, pick: "down" }), null,
      ev(16, { link: "Slide", pick: "down" }), ev(18, { accent: true, pick: "up" }), ev(19, { accent: true, pick: "down" }), null,
      ev(18, { accent: true, link: "PullOff", pick: "down" }), ev(16, { pick: "pull" }), ev(14, { pick: "down" }), ev(11, { pick: "up" }),
      ev(12, { accent: true, pick: "down" }), ev(9, { pick: "up" }), ev(7, { pick: "down" }), ev(6, { accent: true, pick: "up" }),
      ev(7, { accent: true, link: "HammerOn", pick: "down" }), ev(11, { pick: "hammer" }), ev(12, { accent: true, pick: "down" }), null,
      null, null, null, null,
    ],
  },

  // Part 12B: Fixed 5-8 fret clockwise Circle-of-5ths rock pentatonic modulation (major_pent, 8ths, 4 bars = 32 steps)
  LickPart12Cof5Rock: {
    pattern: "LickPart12Cof5Rock",
    preferMinFret: 5,
    fixedWindow: [5, 8],
    preferLowString: 1,
    backing: [
      { rootOffset: 0, suffix: "", intervals: [0, 4, 7], groove: "power" },
      { rootOffset: 7, suffix: "", intervals: [0, 4, 7], groove: "power" },
      { rootOffset: 2, suffix: "", intervals: [0, 4, 7], groove: "power" },
      { rootOffset: 9, suffix: "", intervals: [0, 4, 7], groove: "power" },
    ],
    events: [
      // Bar 1 (I): 1-2-3-5-6-5-3
      ev(0, { accent: true, keyOffset: 0, nextKeyOffset: 7, pick: "down" }), ev(2, { keyOffset: 0, nextKeyOffset: 7, pick: "up" }),
      ev(4, { keyOffset: 0, nextKeyOffset: 7, pick: "down" }), ev(7, { accent: true, keyOffset: 0, nextKeyOffset: 7, pick: "up" }),
      ev(9, { keyOffset: 0, nextKeyOffset: 7, pick: "down" }), ev(7, { keyOffset: 0, nextKeyOffset: 7, pick: "up" }),
      ev(4, { keyOffset: 0, nextKeyOffset: 7, pick: "down" }), null,
      // Bar 2 (V, +7)
      ev(0, { accent: true, keyOffset: 7, nextKeyOffset: 2, pick: "down" }), ev(4, { keyOffset: 7, nextKeyOffset: 2, pick: "up" }),
      ev(7, { keyOffset: 7, nextKeyOffset: 2, pick: "down" }), ev(9, { accent: true, keyOffset: 7, nextKeyOffset: 2, pick: "up" }),
      ev(12, { keyOffset: 7, nextKeyOffset: 2, pick: "down" }), ev(9, { keyOffset: 7, nextKeyOffset: 2, pick: "up" }),
      ev(7, { keyOffset: 7, nextKeyOffset: 2, pick: "down" }), null,
      // Bar 3 (II, +2)
      ev(4, { accent: true, keyOffset: 2, nextKeyOffset: 9, pick: "down" }), ev(7, { keyOffset: 2, nextKeyOffset: 9, pick: "up" }),
      ev(9, { keyOffset: 2, nextKeyOffset: 9, pick: "down" }), ev(12, { accent: true, keyOffset: 2, nextKeyOffset: 9, pick: "up" }),
      ev(9, { keyOffset: 2, nextKeyOffset: 9, pick: "down" }), ev(7, { keyOffset: 2, nextKeyOffset: 9, pick: "up" }),
      ev(2, { keyOffset: 2, nextKeyOffset: 9, pick: "down" }), null,
      // Bar 4 (VI, +9)
      ev(0, { accent: true, keyOffset: 9, nextKeyOffset: 0, pick: "down" }), ev(2, { keyOffset: 9, nextKeyOffset: 0, pick: "up" }),
      ev(4, { keyOffset: 9, nextKeyOffset: 0, pick: "down" }), ev(7, { accent: true, keyOffset: 9, nextKeyOffset: 0, pick: "up" }),
      ev(9, { keyOffset: 9, nextKeyOffset: 0, pick: "down" }), ev(4, { keyOffset: 9, nextKeyOffset: 0, pick: "up" }),
      ev(0, { accent: true, keyOffset: 9, nextKeyOffset: 0, pick: "down" }), null,
    ],
  },

  // Part 12C: Fixed 5-8 fret minor Circle-of-4ths Fusion jam (natural_minor, 8ths, 4 bars = 32 steps)
  LickPart12CofMinor: {
    pattern: "LickPart12CofMinor",
    preferMinFret: 5,
    fixedWindow: [5, 8],
    preferLowString: 1,
    backing: [
      { rootOffset: 0, suffix: "m7", intervals: [0, 3, 7, 10], groove: "funk" },
      { rootOffset: 5, suffix: "m7", intervals: [0, 3, 7, 10], groove: "funk" },
      { rootOffset: 10, suffix: "m7", intervals: [0, 3, 7, 10], groove: "funk" },
      { rootOffset: 3, suffix: "m7", intervals: [0, 3, 7, 10], groove: "funk" },
    ],
    events: [
      // Bar 1 (i): 1-b3-5-b7-5-4-b3
      ev(0, { accent: true, keyOffset: 0, nextKeyOffset: 5, pick: "down" }), ev(3, { keyOffset: 0, nextKeyOffset: 5, pick: "up" }),
      ev(7, { keyOffset: 0, nextKeyOffset: 5, pick: "down" }), ev(10, { accent: true, keyOffset: 0, nextKeyOffset: 5, pick: "up" }),
      ev(7, { keyOffset: 0, nextKeyOffset: 5, pick: "down" }), ev(5, { keyOffset: 0, nextKeyOffset: 5, pick: "up" }),
      ev(3, { keyOffset: 0, nextKeyOffset: 5, pick: "down" }), null,
      // Bar 2 (iv, +5)
      ev(0, { accent: true, keyOffset: 5, nextKeyOffset: 10, pick: "down" }), ev(3, { keyOffset: 5, nextKeyOffset: 10, pick: "up" }),
      ev(7, { keyOffset: 5, nextKeyOffset: 10, pick: "down" }), ev(10, { accent: true, keyOffset: 5, nextKeyOffset: 10, pick: "up" }),
      ev(8, { keyOffset: 5, nextKeyOffset: 10, pick: "down" }), ev(7, { keyOffset: 5, nextKeyOffset: 10, pick: "up" }),
      ev(3, { keyOffset: 5, nextKeyOffset: 10, pick: "down" }), null,
      // Bar 3 (bvii, +10)
      ev(0, { accent: true, keyOffset: 10, nextKeyOffset: 3, pick: "down" }), ev(3, { keyOffset: 10, nextKeyOffset: 3, pick: "up" }),
      ev(5, { keyOffset: 10, nextKeyOffset: 3, pick: "down" }), ev(7, { accent: true, keyOffset: 10, nextKeyOffset: 3, pick: "up" }),
      ev(10, { keyOffset: 10, nextKeyOffset: 3, pick: "down" }), ev(7, { keyOffset: 10, nextKeyOffset: 3, pick: "up" }),
      ev(3, { keyOffset: 10, nextKeyOffset: 3, pick: "down" }), null,
      // Bar 4 (biii, +3)
      ev(3, { accent: true, keyOffset: 3, nextKeyOffset: 0, pick: "down" }), ev(7, { keyOffset: 3, nextKeyOffset: 0, pick: "up" }),
      ev(10, { keyOffset: 3, nextKeyOffset: 0, pick: "down" }), ev(12, { accent: true, keyOffset: 3, nextKeyOffset: 0, pick: "up" }),
      ev(10, { keyOffset: 3, nextKeyOffset: 0, pick: "down" }), ev(7, { keyOffset: 3, nextKeyOffset: 0, pick: "up" }),
      ev(0, { accent: true, keyOffset: 3, nextKeyOffset: 0, pick: "down" }), null,
    ],
  },
};

export function isLickPattern(pattern: string): boolean {
  return Object.hasOwn(lickDefinitions, pattern);
}

export function getLickBackingBars(pattern: string, root: number): LickBackingBar[] {
  const def = lickDefinitions[pattern];
  if (!def) return [];
  return def.backing.map((chord) => {
    const chordRootPc = pitchClass(root + chord.rootOffset);
    // Bass root sits warmly in E2..E3 (MIDI 40..51), voicing sits in C3..C5 (48..72)
    const rootMidi = 40 + pitchClass(chordRootPc - 4);
    const voiceBase = 48 + chordRootPc;
    const chordMidis = chord.intervals.map((semi) => voiceBase + semi);
    return {
      chordName: backingLabel(root, chord),
      rootMidi,
      chordMidis,
      groove: chord.groove,
    };
  });
}

function candidatesForMidi(midi: number, tuning: number[], minFret = 0, maxFret = MAX_FRET): DrillNote[] {
  const out: DrillNote[] = [];
  for (let string = 0; string < tuning.length; string++) {
    const fret = midi - tuning[string];
    if (fret >= minFret && fret <= maxFret) out.push({ string, fret, midi });
  }
  return out;
}

function candidatesForPitchClass(pc: number, tuning: number[], minFret: number, maxFret: number): DrillNote[] {
  const out: DrillNote[] = [];
  for (let string = 0; string < tuning.length; string++) {
    for (let fret = minFret; fret <= maxFret; fret++) {
      const midi = tuning[string] + fret;
      if (pitchClass(midi) === pc) out.push({ string, fret, midi });
    }
  }
  return out.sort((a, b) => a.midi - b.midi || a.string - b.string);
}

/**
 * Compile a relative Boss Lick into playable fretboard coordinates for any key & tuning.
 * Guarantees 0 <= fret <= MAX_FRET and keeps H/P/S articulated pairs on the same string when playable.
 */
export function compileLickSteps(
  pattern: string,
  root: number,
  tuning: number[],
  fixedStartFret?: number,
): (LickExpression & {
  heldFrom?: number;
  notes: DrillNote[];
  key?: number;
  nextKey?: number;
  slide?: boolean;
  link?: DrillLink;
  palmMute?: boolean;
  pick?: DrillPickDirection;
  accent?: boolean;
  marker?: string;
})[] {
  const def = lickDefinitions[pattern];
  if (!def) return [];

  const strictWindow: readonly [number, number] | undefined = def.fixedWindow
    ? [
      Math.max(0, Math.min(MAX_FRET - 3, fixedStartFret ?? def.fixedWindow[0])),
      Math.min(MAX_FRET, Math.max(0, Math.min(MAX_FRET - 3, fixedStartFret ?? def.fixedWindow[0])) + 3),
    ]
    : undefined;

  // Pick a comfortable anchor baseMidi so all lick notes land cleanly inside 0..17 frets.
  const allSemis = def.events.flatMap((item) => !item ? [] : typeof item.semi === "number" ? [item.semi] : [...item.semi]);
  const minSemi = Math.min(0, ...allSemis);
  const maxSemi = Math.max(0, ...allSemis);
  const lowMidi = Math.min(...tuning);
  const highMidi = Math.max(...tuning) + MAX_FRET;
  const targetStartMidi = tuning[Math.min(tuning.length - 1, def.preferLowString)] + def.preferMinFret;

  let baseMidi = 48 + root;
  let bestAnchorScore = Infinity;
  for (const octave of [24, 36, 48, 60, 72]) {
    const cand = octave + root;
    if (cand + minSemi < lowMidi || cand + maxSemi > highMidi) continue;
    const score = Math.abs(cand - targetStartMidi);
    if (score < bestAnchorScore) {
      bestAnchorScore = score;
      baseMidi = cand;
    }
  }
  // Clamp fallback if tuning is extreme
  if (baseMidi + minSemi < lowMidi) baseMidi += 12;
  if (baseMidi + maxSemi > highMidi) baseMidi -= 12;

  const backingBars = getLickBackingBars(pattern, root);
  const stepsPerBar = Math.max(1, Math.round(def.events.length / Math.max(1, backingBars.length)));
  let prevNote: DrillNote | undefined;
  let forceNextNote: DrillNote | undefined;

  let previousPair: [DrillNote, DrillNote] | undefined;
  let attack = -1;
  const steps: ReturnType<typeof compileLickSteps> = def.events.map((item, index) => {
    const barIndex = Math.floor(index / stepsPerBar);
    const barMarker = index % stepsPerBar === 0 ? backingBars[barIndex]?.chordName : undefined;
    if (!item) {
      forceNextNote = undefined;
      return { notes: [], marker: barMarker, heldFrom: index < attack + (def.events[attack]?.span ?? 1) ? index - attack : undefined };
    }
    attack = index;
    const { span, velocity, gate, bend, release, vibrato } = item;
    const expression = { span, velocity, gate, bend, release, vibrato };
    const eventKey = item.keyOffset !== undefined ? pitchClass(root + item.keyOffset) : undefined;
    const eventNextKey = item.nextKeyOffset !== undefined ? pitchClass(root + item.nextKeyOffset) : undefined;

    if (typeof item.semi !== "number") {
      // Double-stop pair
      forceNextNote = undefined;
      const [sLo, sHi] = item.semi;
      let mLo = baseMidi + sLo;
      while (mLo < lowMidi) mLo += 12;
      while (mLo > highMidi) mLo -= 12;
      let mHi = baseMidi + sHi;
      while (mHi < lowMidi) mHi += 12;
      while (mHi > highMidi) mHi -= 12;
      const loCands = candidatesForMidi(mLo, tuning);
      const hiCands = candidatesForMidi(mHi, tuning);
      let pair: [DrillNote, DrillNote] | undefined;
      let bestPairScore = Infinity;
      for (const a of loCands) {
        for (const b of hiCands) {
          if (b.string <= a.string) continue;
          const fretSpan = Math.abs(b.fret - a.fret);
          if (fretSpan > 4) continue;
          const anchorDist = prevNote ? Math.abs(a.fret - prevNote.fret) + Math.abs(a.string - prevNote.string) * 1.4 : Math.abs(a.fret - def.preferMinFret);
          const previous = def.events[index - 1];
          const following = def.events[index + 1];
          const fromPair = !!previous?.link && Array.isArray(previous.semi);
          const toPair = !!item.link && following && Array.isArray(following.semi);
          const canLink = !toPair || (following.semi as readonly number[]).every((offset, i) => {
            const fret = baseMidi + offset - tuning[i ? b.string : a.string];
            return fret >= 0 && fret <= MAX_FRET;
          });
          const samePair = !fromPair || (previousPair?.[0].string === a.string && previousPair[1].string === b.string);
          const score = fretSpan * 3 + (b.string - a.string) * 2 + anchorDist
            + (samePair ? 0 : 200) + (canLink ? 0 : 100);
          if (score < bestPairScore) {
            bestPairScore = score;
            pair = [a, b];
          }
        }
      }
      if (!pair && loCands.length && hiCands.length) {
        for (const a of loCands) {
          for (const b of hiCands) {
            if (b.string === a.string) continue;
            const score = Math.abs(b.fret - a.fret) * 3 + Math.abs(b.string - a.string);
            if (score < bestPairScore) {
              bestPairScore = score;
              pair = a.string < b.string ? [a, b] : [b, a];
            }
          }
        }
      }
      previousPair = pair;
      const chosen: DrillNote[] = pair ?? (loCands[0] ? [loCands[0]] : hiCands[0] ? [hiCands[0]] : []);
      if (chosen[0]) prevNote = chosen[0];
      return {
        ...expression,
        notes: chosen,
        key: eventKey,
        nextKey: eventNextKey,
        link: item.link,
        slide: item.link === "Slide" ? true : undefined,
        palmMute: item.palmMute,
        pick: item.pick,
        accent: item.accent,
        marker: barMarker,
      };
    }

    // Single-note event
    let chosen: DrillNote | undefined = forceNextNote;
    forceNextNote = undefined;

    if (!chosen || item.link) {
      let cands: DrillNote[];
      if (strictWindow && eventKey !== undefined) {
        const targetPc = pitchClass(eventKey + item.semi);
        cands = candidatesForPitchClass(targetPc, tuning, strictWindow[0], strictWindow[1]);
        if (!cands.length) cands = candidatesForPitchClass(targetPc, tuning, 0, MAX_FRET);
      } else {
        let targetMidi = baseMidi + item.semi;
        while (targetMidi < lowMidi) targetMidi += 12;
        while (targetMidi > highMidi) targetMidi -= 12;
        cands = candidatesForMidi(targetMidi, tuning);
      }

      // If this step links via H/P/S to the next single-note step, prefer a same-string pair!
      const nextEv = def.events[index + 1];
      if (item.link && nextEv && typeof nextEv.semi === "number" && !strictWindow) {
        let nextMidi = baseMidi + nextEv.semi;
        while (nextMidi < lowMidi) nextMidi += 12;
        while (nextMidi > highMidi) nextMidi -= 12;
        let bestPair: [DrillNote, DrillNote] | undefined;
        let bestScore = Infinity;
        // Keep an incoming link on its string. Prefer a position that fits the
        // entire run so the middle note can also start the next transition.
        for (const a of chosen ? [chosen] : cands) {
          const nextFret = nextMidi - tuning[a.string];
          if (nextFret < 0 || nextFret > MAX_FRET || Math.abs(nextFret - a.fret) > 6) continue;
          const b: DrillNote = { string: a.string, fret: nextFret, midi: nextMidi };
          const dist = prevNote
            ? Math.abs(a.fret - prevNote.fret) * 1.4 + Math.abs(a.string - prevNote.string) * 2
            : Math.abs(a.fret - def.preferMinFret) + Math.abs(a.string - def.preferLowString) * 1.2;
          let score = dist;
          for (let j = index + 1; def.events[j]?.link; j++) {
            const target = def.events[j + 1]?.semi;
            if (typeof target !== "number") break;
            const fret = baseMidi + target - tuning[a.string];
            if (fret < 0 || fret > MAX_FRET) { score += 100; break; }
          }
          if (score < bestScore) {
            bestScore = score;
            bestPair = [a, b];
          }
        }
        if (bestPair) {
          chosen = bestPair[0];
          forceNextNote = bestPair[1];
        }
      }

      if (item.bend && cands.some(n => n.fret > 0)) cands = cands.filter(n => n.fret > 0);
      if (!chosen && cands.length) {
        chosen = cands.reduce((best, cand) => {
          const scoreOf = (n: DrillNote) => prevNote
            ? Math.abs(n.fret - prevNote.fret) * 1.4 + Math.abs(n.string - prevNote.string) * 2 + (n.fret === 0 && def.preferMinFret >= 3 ? 2 : 0)
            : Math.abs(n.fret - def.preferMinFret) + Math.abs(n.string - def.preferLowString) * 1.5;
          return scoreOf(cand) < scoreOf(best) ? cand : best;
        });
      }
    }

    if (!chosen) return { notes: [], marker: barMarker };
    prevNote = chosen;
    const effectiveLink = item.link && forceNextNote && forceNextNote.string === chosen.string ? item.link : undefined;
    return {
      ...expression,
      notes: [chosen],
      key: eventKey,
      nextKey: eventNextKey,
      link: effectiveLink,
      slide: effectiveLink === "Slide" ? true : undefined,
      palmMute: item.palmMute,
      pick: item.pick,
      accent: item.accent,
      marker: barMarker,
    };
  });
  for (const [index, step] of steps.entries()) {
    const next = steps[index + 1];
    if (step.link && !step.notes.every(n => next?.notes.some(m => m.string === n.string))) {
      step.link = undefined;
      step.slide = undefined;
    }
    if ((step.pick === "hammer" || step.pick === "pull") && !steps[index - 1]?.link) {
      step.pick = undefined;
    }
  }
  return steps;
}
