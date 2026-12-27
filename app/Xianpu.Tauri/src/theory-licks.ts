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
  // === 4 Performance Studies ===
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

  // === Part 1: Left/Right Hand Foundation & Sync (3 Licks) ===

  // 1A: Hard-rock chromatic warmup riff (4/4, 16ths, 4 bars)
  LickPart1Warmup: {
    pattern: "LickPart1Warmup", preferMinFret: 5, preferLowString: 0,
    backing: [
      chord(0, "5", [0, 7, 12], "power"), chord(10, "5", [0, 7, 12], "power"),
      chord(8, "5", [0, 7, 12], "power"), chord(0, "5", [0, 7, 12], "power"),
    ],
    events: [
      ...phraseBar(16, {
        0: ev(0, { span: 2, accent: true, pick: "down" }),
        2: ev(0, { palmMute: true, velocity: 0.78, pick: "down" }),
        3: ev(0, { palmMute: true, velocity: 0.74, pick: "up" }),
        4: ev(1, { link: "HammerOn", pick: "down" }),
        5: ev(2, { link: "HammerOn", pick: "hammer" }),
        6: ev(3, { span: 2, accent: true, gate: 0.72, pick: "hammer" }),
        10: ev(5, { link: "HammerOn", accent: true, pick: "down" }),
        11: ev(6, { link: "PullOff", pick: "hammer" }),
        12: ev(5, { pick: "pull" }),
        13: ev(3, { gate: 0.62, pick: "up" }),
      }),
      ...phraseBar(16, {
        0: ev(0, { span: 2, accent: true, pick: "down" }),
        2: ev(0, { palmMute: true, velocity: 0.76, pick: "down" }),
        4: ev(2, { link: "PullOff", pick: "down" }),
        5: ev(1, { link: "PullOff", pick: "pull" }),
        6: ev(0, { span: 2, pick: "pull", gate: 0.75 }),
        10: ev(5, { velocity: 0.82, pick: "down" }),
        11: ev(6, { link: "Slide", pick: "up" }),
        12: ev(7, { span: 4, accent: true, vibrato: 20, pick: "down" }),
      }),
      ...phraseBar(16, {
        0: ev(8, { span: 2, accent: true, pick: "down" }),
        2: ev(7, { palmMute: true, pick: "up" }),
        3: ev(6, { palmMute: true, pick: "down" }),
        4: ev(5, { span: 2, gate: 0.7, pick: "down" }),
        8: ev(10, { span: 4, bend: 2, vibrato: 24, accent: true, pick: "down" }),
        12: ev(10, { link: "PullOff", pick: "down" }),
        13: ev(7, { pick: "pull" }),
        14: ev(6, { link: "PullOff", pick: "down" }),
        15: ev(5, { pick: "pull" }),
      }),
      ...phraseBar(16, {
        0: ev(3, { span: 2, bend: 1, accent: true, pick: "down" }),
        2: ev(0, { gate: 0.68, pick: "up" }),
        4: ev(5, { link: "HammerOn", pick: "down" }),
        5: ev(6, { link: "HammerOn", pick: "hammer" }),
        6: ev(7, { span: 2, accent: true, pick: "hammer" }),
        10: ev(11, { velocity: 0.84, link: "Slide", pick: "down" }),
        11: ev(12, { span: 5, accent: true, vibrato: 26, pick: "up" }),
      }),
    ],
  },

  // 1B: Four-finger legato engine phrase (4/4, triplets, 4 bars)
  LickPart1LegatoEngine: {
    pattern: "LickPart1LegatoEngine", preferMinFret: 5, preferLowString: 1,
    backing: [
      chord(0, "5", [0, 7, 12], "power"), chord(8, "5", [0, 7, 12], "power"),
      chord(10, "5", [0, 7, 12], "power"), chord(0, "5", [0, 7, 12], "power"),
    ],
    events: [
      ...phraseBar(12, {
        0: ev(0, { accent: true, link: "HammerOn", pick: "down" }),
        1: ev(1, { link: "HammerOn", pick: "hammer" }),
        2: ev(3, { span: 4, vibrato: 18, accent: true, pick: "hammer" }),
        7: ev(3, { link: "PullOff", pick: "down" }),
        8: ev(1, { link: "PullOff", pick: "pull" }),
        9: ev(0, { span: 3, gate: 0.72, pick: "pull" }),
      }),
      ...phraseBar(12, {
        0: ev(5, { accent: true, link: "HammerOn", pick: "down" }),
        1: ev(7, { link: "HammerOn", pick: "hammer" }),
        2: ev(8, { span: 4, vibrato: 20, accent: true, pick: "hammer" }),
        6: ev(8, { link: "PullOff", pick: "down" }),
        7: ev(7, { link: "PullOff", pick: "pull" }),
        8: ev(5, { pick: "pull" }),
        9: ev(7, { span: 3, accent: true, vibrato: 18, pick: "down" }),
      }),
      ...phraseBar(12, {
        0: ev(7, { accent: true, link: "HammerOn", pick: "down" }),
        1: ev(8, { link: "HammerOn", pick: "hammer" }),
        2: ev(10, { link: "HammerOn", pick: "hammer" }),
        3: ev(11, { span: 3, accent: true, vibrato: 20, pick: "hammer" }),
        6: ev(10, { span: 3, bend: 2, release: true, accent: true, pick: "down" }),
        9: ev(7, { span: 3, gate: 0.75, pick: "down" }),
      }),
      ...phraseBar(12, {
        0: ev(10, { accent: true, link: "PullOff", pick: "down" }),
        1: ev(8, { link: "PullOff", pick: "pull" }),
        2: ev(7, { pick: "pull" }),
        3: ev(10, { link: "Slide", pick: "down" }),
        4: ev(12, { span: 5, accent: true, vibrato: 28, pick: "up" }),
      }),
    ],
  },

  // 1C: Cross-finger Funk chromatic groove riff (4/4, 16ths, 4 bars)
  LickPart1SpiderGroove: {
    pattern: "LickPart1SpiderGroove", preferMinFret: 5, preferLowString: 0,
    backing: [
      chord(0, "m9", [3, 10, 14], "funk"), chord(5, "13", [4, 10, 21], "funk"),
      chord(0, "m9", [3, 10, 14], "funk"), chord(5, "9", [4, 10, 14], "funk"),
    ],
    events: [
      ...phraseBar(16, {
        0: ev(0, { accent: true, gate: 0.56, pick: "down" }),
        2: ev(2, { palmMute: true, velocity: 0.74, pick: "down" }),
        3: ev(1, { palmMute: true, velocity: 0.72, pick: "up" }),
        4: ev(3, { span: 2, accent: true, gate: 0.62, pick: "down" }),
        8: ev(5, { velocity: 0.82, pick: "down" }),
        9: ev(6, { link: "Slide", pick: "up" }),
        10: ev(7, { span: 3, accent: true, gate: 0.68, pick: "down" }),
        14: ev(5, { gate: 0.52, velocity: 0.78, pick: "up" }),
      }),
      ...phraseBar(16, {
        0: ev(5, { accent: true, gate: 0.58, pick: "down" }),
        2: ev(7, { palmMute: true, velocity: 0.74, pick: "down" }),
        3: ev(8, { link: "Slide", pick: "up" }),
        4: ev(9, { span: 3, accent: true, vibrato: 15, pick: "down" }),
        8: ev(7, { link: "PullOff", pick: "down" }),
        9: ev(5, { gate: 0.55, pick: "pull" }),
        12: ev(3, { span: 2, bend: 1, accent: true, pick: "down" }),
        15: ev(0, { velocity: 0.76, pick: "up" }),
      }),
      ...phraseBar(16, {
        2: ev(0, { velocity: 0.76, pick: "down" }),
        3: ev(3, { pick: "up" }),
        4: ev(2, { palmMute: true, pick: "down" }),
        5: ev(5, { accent: true, gate: 0.54, pick: "up" }),
        8: ev(7, { link: "HammerOn", accent: true, pick: "down" }),
        9: ev(8, { link: "PullOff", pick: "hammer" }),
        10: ev(7, { span: 2, pick: "pull" }),
        13: ev(10, { link: "Slide", pick: "down" }),
        14: ev(12, { span: 2, accent: true, pick: "up" }),
      }),
      ...phraseBar(16, {
        0: ev(10, { gate: 0.56, pick: "down" }),
        2: ev(12, { accent: true, gate: 0.52, pick: "down" }),
        4: ev(11, { palmMute: true, velocity: 0.75, pick: "down" }),
        5: ev(10, { link: "PullOff", pick: "up" }),
        6: ev(7, { span: 2, pick: "pull" }),
        10: ev(10, { velocity: 0.82, pick: "down" }),
        11: ev(11, { link: "HammerOn", pick: "up" }),
        12: ev(12, { span: 4, accent: true, vibrato: 18, pick: "hammer" }),
      }),
    ],
  },

  // === Part 2: Pentatonic & Blues-Rock (3 Catalog Licks + AfterHours Study) ===

  // 2A: Classic Blues-Rock Shuffle Solo (4/4, 8ths shuffle 2:1, 4 bars)
  // Flow-inspired Call & Response: sparse 3-note pickup into soaring vibrato bend, generous pocket rests, motif repeat & climax.
  LickPart2BluesRock: {
    pattern: "LickPart2BluesRock", preferMinFret: 5, preferLowString: 2,
    backing: [
      chord(0, "m7", [3, 7, 10], "shuffle"), chord(5, "m7", [3, 7, 10], "shuffle"),
      chord(0, "m7", [3, 7, 10], "shuffle"), chord(7, "7", [4, 7, 10], "shuffle"),
    ],
    events: [
      // Bar 1 (i7): Iconic 3-note singing call + huge pocket silence on beat 4
      ...phraseBar(8, {
        0: ev(3, { velocity: 0.78, pick: "down" }),
        1: ev(5, { velocity: 0.86, pick: "up" }),
        2: ev(10, { span: 4, bend: 2, vibrato: 28, accent: true, pick: "down" }),
      }),
      // Bar 2 (iv7): Soft vocal response landing squarely on 4 (root of iv7), leaving breathing space
      ...phraseBar(8, {
        1: ev(10, { velocity: 0.80, pick: "up" }),
        2: ev(7, { link: "PullOff", velocity: 0.84, pick: "down" }),
        3: ev(5, { span: 3, accent: true, vibrato: 24, pick: "pull" }),
        6: ev(3, { gate: 0.56, velocity: 0.78, pick: "down" }),
      }),
      // Bar 3 (i7): Exact opening hook callback, then climbs into soaring high blues cry
      ...phraseBar(8, {
        0: ev(3, { velocity: 0.80, pick: "down" }),
        1: ev(5, { velocity: 0.86, pick: "up" }),
        2: ev(10, { span: 3, bend: 2, vibrato: 24, accent: true, pick: "down" }),
        5: ev(12, { velocity: 0.88, pick: "up" }),
        6: ev(15, { span: 2, bend: 2, vibrato: 28, accent: true, pick: "down" }),
      }),
      // Bar 4 (V7 -> i7): Crisp descent locking onto 5 (root of V7), b5 blue-note pull-off, warm root resolution + breath
      ...phraseBar(8, {
        0: ev(12, { link: "PullOff", accent: true, pick: "down" }),
        1: ev(10, { pick: "pull" }),
        2: ev(7, { link: "PullOff", accent: true, pick: "down" }),
        3: ev(6, { gate: 0.62, velocity: 0.82, pick: "pull" }),
        4: ev(3, { bend: 1, velocity: 0.88, pick: "down" }),
        5: ev(0, { span: 2, accent: true, vibrato: 28, pick: "down" }),
      }),
    ],
  },

  // 2B: Straight-16th hard rock minor pentatonic burst (4/4, 16ths, 4 bars)
  LickPart2ClassicRock: {
    pattern: "LickPart2ClassicRock", preferMinFret: 5, preferLowString: 2,
    backing: [
      chord(0, "5", [0, 7, 12], "power"), chord(10, "5", [0, 7, 12], "power"),
      chord(8, "5", [0, 7, 12], "power"), chord(10, "5", [0, 7, 12], "power"),
    ],
    events: [
      ...phraseBar(16, {
        0: ev(10, { span: 4, bend: 2, vibrato: 24, accent: true, pick: "down" }),
        6: ev(10, { link: "PullOff", pick: "down" }),
        7: ev(7, { pick: "pull" }),
        8: ev(10, { accent: true, link: "PullOff", pick: "down" }),
        9: ev(7, { pick: "pull" }),
        10: ev(5, { link: "Slide", pick: "down" }),
        11: ev(7, { span: 3, accent: true, vibrato: 18, pick: "up" }),
      }),
      ...phraseBar(16, {
        2: ev(7, { velocity: 0.82, link: "Slide", pick: "down" }),
        3: ev(10, { pick: "up" }),
        4: ev(12, { span: 4, accent: true, vibrato: 22, pick: "down" }),
        10: ev(10, { link: "HammerOn", pick: "down" }),
        11: ev(12, { pick: "hammer" }),
        12: ev(15, { span: 4, bend: 2, vibrato: 26, accent: true, pick: "down" }),
      }),
      ...phraseBar(16, {
        0: ev(15, { accent: true, link: "PullOff", pick: "down" }),
        1: ev(12, { pick: "pull" }),
        2: ev(10, { link: "PullOff", pick: "down" }),
        3: ev(7, { pick: "pull" }),
        4: ev(10, { accent: true, link: "PullOff", pick: "down" }),
        5: ev(7, { pick: "pull" }),
        6: ev(5, { link: "PullOff", pick: "down" }),
        7: ev(3, { pick: "pull" }),
        8: ev(5, { span: 4, bend: 2, release: true, accent: true, pick: "down" }),
        12: ev(3, { span: 2, gate: 0.72, pick: "down" }),
        15: ev(5, { velocity: 0.82, pick: "up" }),
      }),
      ...phraseBar(16, {
        0: ev(7, { span: 3, accent: true, vibrato: 18, pick: "down" }),
        4: ev(10, { link: "HammerOn", pick: "down" }),
        5: ev(12, { pick: "hammer" }),
        6: ev(15, { span: 2, gate: 0.7, accent: true, pick: "down" }),
        10: ev(10, { span: 6, bend: 2, vibrato: 30, accent: true, pick: "down" }),
      }),
    ],
  },

  // 2C: Bright major pentatonic Southern-Rock solo (4/4, 8ths, 4 bars)
  LickPart2MajPent: {
    pattern: "LickPart2MajPent", preferMinFret: 5, preferLowString: 2,
    backing: [
      chord(0, "add9", [4, 7, 14], "pad"), chord(7, "", [4, 7, 12], "pad"),
      chord(9, "m7", [3, 7, 10], "pad"), chord(5, "add9", [4, 7, 14], "pad"),
    ],
    events: [
      ...phraseBar(8, {
        1: ev(0, { velocity: 0.82, link: "HammerOn", pick: "down" }),
        2: ev(2, { link: "Slide", pick: "hammer" }),
        3: ev(4, { span: 3, accent: true, vibrato: 18, pick: "down" }),
        6: ev(7, { link: "Slide", pick: "down" }),
        7: ev(9, { pick: "up" }),
      }),
      ...phraseBar(8, {
        0: ev(12, { span: 3, accent: true, vibrato: 20, pick: "down" }),
        4: ev(9, { link: "PullOff", pick: "down" }),
        5: ev(7, { pick: "pull" }),
        6: ev(4, { span: 2, gate: 0.78, pick: "down" }),
      }),
      ...phraseBar(8, {
        0: ev(14, { span: 4, bend: 2, vibrato: 26, accent: true, pick: "down" }),
        4: ev(12, { link: "PullOff", pick: "down" }),
        5: ev(9, { pick: "pull" }),
        6: ev(7, { span: 2, vibrato: 16, pick: "down" }),
      }),
      ...phraseBar(8, {
        0: ev(2, { span: 2, bend: 2, release: true, accent: true, pick: "down" }),
        2: ev(0, { gate: 0.72, pick: "down" }),
        3: ev(9, { link: "Slide", velocity: 0.85, pick: "up" }),
        4: ev(12, { span: 4, accent: true, vibrato: 24, pick: "down" }),
      }),
    ],
  },

  // === Part 3: CAGED Five Shapes & Full-Neck Flow (3 Catalog Licks + FarShore Study) ===

  // 3A: CAGED singing cross-neck melodic line (4/4, 8ths, 4 bars)
  LickPart3CagedSinging: {
    pattern: "LickPart3CagedSinging", preferMinFret: 5, preferLowString: 2,
    backing: [
      chord(0, "maj9", [4, 11, 14], "pad"), chord(9, "m9", [3, 10, 14], "pad"),
      chord(5, "maj7", [4, 7, 11], "pad"), chord(7, "add9", [4, 7, 14], "pad"),
    ],
    events: [
      ...phraseBar(8, {
        1: ev(4, { velocity: 0.84, pick: "up" }),
        2: ev(7, { link: "Slide", pick: "down" }),
        3: ev(9, { span: 3, accent: true, vibrato: 18, pick: "up" }),
        6: ev(11, { link: "HammerOn", pick: "down" }),
        7: ev(12, { pick: "hammer" }),
      }),
      ...phraseBar(8, {
        0: ev(14, { link: "Slide", velocity: 0.86, pick: "down" }),
        1: ev(16, { span: 3, accent: true, vibrato: 22, pick: "up" }),
        5: ev(14, { link: "PullOff", pick: "down" }),
        6: ev(12, { span: 2, vibrato: 16, pick: "pull" }),
      }),
      ...phraseBar(8, {
        0: ev(11, { span: 4, bend: 1, vibrato: 26, accent: true, pick: "down" }),
        4: ev(9, { link: "HammerOn", pick: "down" }),
        5: ev(12, { pick: "hammer" }),
        6: ev(16, { span: 2, accent: true, pick: "down" }),
      }),
      ...phraseBar(8, {
        0: ev(14, { span: 2, bend: 2, release: true, accent: true, pick: "down" }),
        2: ev(11, { link: "PullOff", pick: "down" }),
        3: ev(9, { pick: "pull" }),
        4: ev(12, { span: 4, accent: true, vibrato: 24, pick: "down" }),
      }),
    ],
  },

  // 3B: Epic natural minor ballad solo climbing across CAGED boxes (4/4, 8ths, 4 bars)
  LickPart3MinorBallad: {
    pattern: "LickPart3MinorBallad", preferMinFret: 5, preferLowString: 2,
    backing: [
      chord(0, "m9", [3, 7, 10, 14], "pad"), chord(8, "maj7", [4, 7, 11], "pad"),
      chord(3, "add9", [4, 7, 14], "pad"), chord(10, "add9", [4, 7, 14], "pad"),
    ],
    events: [
      ...phraseBar(8, {
        0: ev(0, { span: 2, velocity: 0.84, pick: "down" }),
        2: ev(3, { link: "Slide", pick: "down" }),
        3: ev(7, { span: 4, accent: true, vibrato: 24, pick: "up" }),
      }),
      ...phraseBar(8, {
        0: ev(8, { span: 2, accent: true, vibrato: 18, pick: "down" }),
        2: ev(7, { link: "PullOff", pick: "down" }),
        3: ev(5, { pick: "pull" }),
        4: ev(8, { link: "Slide", pick: "down" }),
        5: ev(12, { span: 3, accent: true, vibrato: 22, pick: "up" }),
      }),
      ...phraseBar(8, {
        0: ev(14, { span: 4, bend: 1, vibrato: 30, accent: true, pick: "down" }),
        4: ev(15, { link: "PullOff", pick: "down" }),
        5: ev(14, { link: "PullOff", pick: "pull" }),
        6: ev(12, { span: 2, vibrato: 18, pick: "pull" }),
      }),
      ...phraseBar(8, {
        0: ev(10, { span: 2, bend: 2, release: true, accent: true, pick: "down" }),
        2: ev(7, { link: "PullOff", pick: "down" }),
        3: ev(5, { pick: "pull" }),
        4: ev(12, { span: 4, accent: true, vibrato: 28, pick: "down" }),
      }),
    ],
  },

  // 3C: Diagonal CAGED connector run with breath rests (4/4, 16ths, 4 bars)
  LickPart3CagedHighway: {
    pattern: "LickPart3CagedHighway", preferMinFret: 5, preferLowString: 1,
    backing: [
      chord(0, "maj9", [4, 11, 14], "fusion"), chord(5, "maj9", [4, 11, 14], "fusion"),
      chord(9, "m9", [3, 10, 14], "fusion"), chord(7, "13", [4, 10, 21], "fusion"),
    ],
    events: [
      ...phraseBar(16, {
        2: ev(0, { velocity: 0.78, pick: "down" }),
        3: ev(2, { pick: "up" }),
        4: ev(4, { link: "Slide", pick: "down" }),
        5: ev(7, { span: 3, accent: true, vibrato: 16, pick: "up" }),
        10: ev(9, { link: "Slide", pick: "down" }),
        11: ev(11, { pick: "up" }),
        12: ev(12, { span: 4, accent: true, vibrato: 18, pick: "down" }),
      }),
      ...phraseBar(16, {
        2: ev(11, { velocity: 0.8, link: "Slide", pick: "down" }),
        3: ev(14, { pick: "up" }),
        4: ev(16, { span: 4, accent: true, vibrato: 20, pick: "down" }),
        10: ev(17, { link: "PullOff", pick: "down" }),
        11: ev(16, { link: "PullOff", pick: "pull" }),
        12: ev(14, { span: 3, gate: 0.76, pick: "pull" }),
      }),
      ...phraseBar(16, {
        0: ev(12, { span: 2, accent: true, pick: "down" }),
        4: ev(9, { link: "HammerOn", pick: "down" }),
        5: ev(11, { link: "Slide", pick: "hammer" }),
        6: ev(12, { span: 2, pick: "up" }),
        10: ev(14, { span: 4, bend: 2, vibrato: 24, accent: true, pick: "down" }),
        14: ev(12, { span: 2, pick: "down" }),
      }),
      ...phraseBar(16, {
        0: ev(11, { link: "PullOff", accent: true, pick: "down" }),
        1: ev(9, { pick: "pull" }),
        2: ev(7, { span: 2, gate: 0.72, pick: "down" }),
        6: ev(9, { link: "Slide", velocity: 0.84, pick: "down" }),
        7: ev(11, { pick: "up" }),
        8: ev(12, { span: 6, accent: true, vibrato: 24, pick: "down" }),
      }),
    ],
  },

  // === Part 4: 3-Note Sequences & Cross-Beat Displacement (3 Licks) ===

  // 4A: Fusion 3-over-4 cross-beat displacement lick (4/4, 16ths, 4 bars)
  LickPart4Crossbeat: {
    pattern: "LickPart4Crossbeat", preferMinFret: 5, preferLowString: 2,
    backing: [
      chord(0, "m9", [3, 10, 14], "fusion"), chord(5, "13", [4, 10, 21], "fusion"),
      chord(0, "m9", [3, 10, 14], "fusion"), chord(5, "9", [4, 10, 14], "fusion"),
    ],
    events: [
      ...phraseBar(16, {
        0: ev(0, { accent: true, pick: "down" }), 1: ev(3, { pick: "up" }), 2: ev(5, { pick: "down" }),
        3: ev(3, { accent: true, pick: "up" }), 4: ev(5, { pick: "down" }), 5: ev(7, { pick: "up" }),
        6: ev(5, { accent: true, pick: "down" }), 7: ev(7, { pick: "up" }), 8: ev(10, { span: 4, accent: true, vibrato: 18, pick: "down" }),
        14: ev(7, { gate: 0.56, velocity: 0.8, pick: "up" }),
      }),
      ...phraseBar(16, {
        0: ev(10, { accent: true, pick: "down" }), 1: ev(7, { pick: "up" }), 2: ev(5, { pick: "down" }),
        3: ev(7, { accent: true, pick: "up" }), 4: ev(5, { pick: "down" }), 5: ev(3, { pick: "up" }),
        6: ev(5, { span: 3, bend: 2, release: true, accent: true, pick: "down" }),
        10: ev(3, { span: 2, gate: 0.65, pick: "down" }),
        13: ev(0, { span: 3, vibrato: 14, pick: "down" }),
      }),
      ...phraseBar(16, {
        2: ev(7, { accent: true, pick: "down" }), 3: ev(10, { pick: "up" }), 4: ev(12, { pick: "down" }),
        5: ev(10, { accent: true, pick: "up" }), 6: ev(12, { pick: "down" }), 7: ev(15, { pick: "up" }),
        8: ev(15, { span: 4, bend: 2, vibrato: 24, accent: true, pick: "down" }),
        13: ev(12, { link: "PullOff", pick: "down" }), 14: ev(10, { span: 2, pick: "pull" }),
      }),
      ...phraseBar(16, {
        0: ev(12, { accent: true, pick: "down" }), 1: ev(10, { pick: "up" }), 2: ev(7, { pick: "down" }),
        3: ev(10, { accent: true, pick: "up" }), 4: ev(7, { pick: "down" }), 5: ev(5, { pick: "up" }),
        6: ev(7, { accent: true, link: "Slide", pick: "down" }), 7: ev(10, { span: 2, pick: "up" }),
        10: ev(12, { span: 6, accent: true, vibrato: 22, pick: "down" }),
      }),
    ],
  },

  // 4B: Offbeat syncopated bounce phrase (4/4, 16ths, 4 bars)
  LickPart4OffbeatBounce: {
    pattern: "LickPart4OffbeatBounce", preferMinFret: 5, preferLowString: 2,
    backing: [
      chord(0, "maj9", [4, 11, 14], "funk"), chord(7, "13", [4, 10, 21], "funk"),
      chord(9, "m9", [3, 10, 14], "funk"), chord(5, "maj9", [4, 11, 14], "funk"),
    ],
    events: [
      ...phraseBar(16, {
        2: ev(4, { accent: true, gate: 0.56, pick: "down" }),
        4: ev(2, { velocity: 0.78, pick: "down" }),
        6: ev(4, { accent: true, link: "Slide", pick: "down" }),
        7: ev(7, { span: 3, vibrato: 16, pick: "up" }),
        12: ev(9, { gate: 0.52, accent: true, pick: "down" }),
        14: ev(12, { span: 2, pick: "down" }),
      }),
      ...phraseBar(16, {
        2: ev(14, { span: 3, bend: 2, accent: true, vibrato: 20, pick: "down" }),
        6: ev(12, { gate: 0.55, pick: "down" }),
        8: ev(9, { link: "PullOff", pick: "down" }),
        9: ev(7, { pick: "pull" }),
        10: ev(9, { span: 3, accent: true, vibrato: 15, pick: "down" }),
        14: ev(7, { gate: 0.54, velocity: 0.78, pick: "up" }),
      }),
      ...phraseBar(16, {
        2: ev(9, { accent: true, link: "HammerOn", pick: "down" }),
        3: ev(12, { pick: "hammer" }),
        6: ev(14, { accent: true, gate: 0.56, pick: "down" }),
        8: ev(12, { velocity: 0.8, pick: "down" }),
        10: ev(16, { span: 3, accent: true, vibrato: 18, pick: "down" }),
        14: ev(14, { link: "PullOff", pick: "down" }),
        15: ev(12, { pick: "pull" }),
      }),
      ...phraseBar(16, {
        0: ev(9, { span: 2, gate: 0.65, pick: "down" }),
        4: ev(2, { span: 2, bend: 2, release: true, accent: true, pick: "down" }),
        7: ev(4, { velocity: 0.82, pick: "up" }),
        8: ev(7, { link: "Slide", pick: "down" }),
        9: ev(9, { pick: "up" }),
        10: ev(12, { span: 6, accent: true, vibrato: 22, pick: "down" }),
      }),
    ],
  },

  // 4C: Driving rock triplet sequence solo (4/4, triplets, 4 bars)
  LickPart4TripletRock: {
    pattern: "LickPart4TripletRock", preferMinFret: 5, preferLowString: 2,
    backing: [
      chord(0, "5", [0, 7, 12], "power"), chord(10, "5", [0, 7, 12], "power"),
      chord(8, "5", [0, 7, 12], "power"), chord(7, "5", [0, 7, 12], "power"),
    ],
    events: [
      ...phraseBar(12, {
        0: ev(0, { accent: true, pick: "down" }), 1: ev(3, { pick: "up" }), 2: ev(5, { pick: "down" }),
        3: ev(7, { span: 4, accent: true, vibrato: 20, pick: "down" }),
        9: ev(3, { velocity: 0.84, pick: "down" }), 10: ev(5, { pick: "up" }), 11: ev(7, { pick: "down" }),
      }),
      ...phraseBar(12, {
        0: ev(5, { accent: true, pick: "down" }), 1: ev(7, { pick: "up" }), 2: ev(10, { pick: "down" }),
        3: ev(7, { accent: true, pick: "up" }), 4: ev(10, { pick: "down" }), 5: ev(12, { pick: "up" }),
        6: ev(10, { span: 6, bend: 2, vibrato: 26, accent: true, pick: "down" }),
      }),
      ...phraseBar(12, {
        0: ev(15, { span: 4, bend: 2, vibrato: 28, accent: true, pick: "down" }),
        6: ev(15, { accent: true, link: "PullOff", pick: "down" }), 7: ev(12, { pick: "pull" }), 8: ev(10, { pick: "up" }),
        9: ev(12, { accent: true, link: "PullOff", pick: "down" }), 10: ev(10, { pick: "pull" }), 11: ev(7, { pick: "up" }),
      }),
      ...phraseBar(12, {
        0: ev(10, { span: 3, bend: 2, release: true, accent: true, pick: "down" }),
        3: ev(7, { link: "PullOff", pick: "down" }), 4: ev(5, { pick: "pull" }), 5: ev(7, { pick: "up" }),
        6: ev(12, { span: 6, accent: true, vibrato: 28, pick: "down" }),
      }),
    ],
  },

  // === Part 5: 4/5-Note Sequences & Compound Rhythms (3 Licks) ===

  // 5A: Modern rock cascading 4-note sequence + 3+3+2 Tresillo hook (4/4, 16ths, 4 bars)
  LickPart5Cascade: {
    pattern: "LickPart5Cascade", preferMinFret: 5, preferLowString: 2,
    backing: [
      chord(0, "m7", [3, 7, 10], "power"), chord(10, "add9", [4, 7, 14], "power"),
      chord(8, "maj7", [4, 7, 11], "power"), chord(10, "", [4, 7, 12], "power"),
    ],
    events: [
      ...phraseBar(16, {
        0: ev(15, { span: 4, bend: 2, vibrato: 26, accent: true, pick: "down" }),
        4: ev(15, { accent: true, pick: "down" }), 5: ev(12, { pick: "up" }), 6: ev(10, { pick: "down" }), 7: ev(7, { pick: "up" }),
        8: ev(12, { accent: true, pick: "down" }), 9: ev(10, { pick: "up" }), 10: ev(7, { pick: "down" }), 11: ev(5, { pick: "up" }),
        12: ev(7, { span: 4, accent: true, vibrato: 20, pick: "down" }),
      }),
      ...phraseBar(16, {
        0: ev(7, { accent: true, gate: 0.65, pick: "down" }), 1: ev(10, { pick: "up" }), 2: ev(12, { pick: "down" }),
        3: ev(10, { accent: true, gate: 0.65, pick: "up" }), 4: ev(12, { pick: "down" }), 5: ev(15, { pick: "up" }),
        6: ev(12, { span: 4, accent: true, vibrato: 20, pick: "down" }),
        12: ev(10, { span: 4, bend: 2, accent: true, pick: "down" }),
      }),
      ...phraseBar(16, {
        0: ev(12, { accent: true, pick: "down" }), 1: ev(10, { pick: "up" }), 2: ev(7, { pick: "down" }), 3: ev(5, { pick: "up" }),
        4: ev(10, { accent: true, pick: "down" }), 5: ev(7, { pick: "up" }), 6: ev(5, { pick: "down" }), 7: ev(3, { pick: "up" }),
        8: ev(5, { span: 4, bend: 2, release: true, accent: true, pick: "down" }),
        12: ev(3, { span: 2, gate: 0.72, pick: "down" }),
        15: ev(5, { velocity: 0.82, pick: "up" }),
      }),
      ...phraseBar(16, {
        0: ev(7, { accent: true, pick: "down" }), 1: ev(10, { pick: "up" }), 2: ev(12, { pick: "down" }),
        3: ev(10, { accent: true, link: "HammerOn", pick: "up" }), 4: ev(12, { pick: "hammer" }), 5: ev(15, { pick: "down" }),
        6: ev(10, { span: 4, bend: 2, vibrato: 24, accent: true, pick: "down" }),
        10: ev(12, { span: 6, accent: true, vibrato: 26, pick: "down" }),
      }),
    ],
  },

  // 5B: Diatonic 4-note sequence heroic climb (4/4, 16ths, 4 bars)
  LickPart5DiatonicClimb: {
    pattern: "LickPart5DiatonicClimb", preferMinFret: 5, preferLowString: 2,
    backing: [
      chord(0, "maj9", [4, 11, 14], "pad"), chord(5, "maj9", [4, 11, 14], "pad"),
      chord(9, "m9", [3, 10, 14], "pad"), chord(7, "add9", [4, 7, 14], "pad"),
    ],
    events: [
      ...phraseBar(16, {
        0: ev(4, { span: 4, accent: true, vibrato: 18, pick: "down" }),
        4: ev(0, { accent: true, pick: "down" }), 5: ev(2, { pick: "up" }), 6: ev(4, { pick: "down" }), 7: ev(5, { pick: "up" }),
        8: ev(2, { accent: true, pick: "down" }), 9: ev(4, { pick: "up" }), 10: ev(5, { pick: "down" }), 11: ev(7, { pick: "up" }),
        12: ev(9, { span: 4, accent: true, vibrato: 20, pick: "down" }),
      }),
      ...phraseBar(16, {
        0: ev(5, { accent: true, pick: "down" }), 1: ev(7, { pick: "up" }), 2: ev(9, { pick: "down" }), 3: ev(11, { pick: "up" }),
        4: ev(7, { accent: true, pick: "down" }), 5: ev(9, { pick: "up" }), 6: ev(11, { pick: "down" }), 7: ev(12, { pick: "up" }),
        8: ev(16, { span: 5, accent: true, vibrato: 22, pick: "down" }),
        14: ev(14, { span: 2, velocity: 0.84, pick: "down" }),
      }),
      ...phraseBar(16, {
        0: ev(14, { span: 5, bend: 2, vibrato: 26, accent: true, pick: "down" }),
        6: ev(16, { link: "PullOff", pick: "down" }), 7: ev(14, { pick: "pull" }),
        8: ev(16, { accent: true, pick: "down" }), 9: ev(14, { pick: "up" }), 10: ev(12, { pick: "down" }), 11: ev(11, { pick: "up" }),
        12: ev(12, { span: 4, accent: true, vibrato: 20, pick: "down" }),
      }),
      ...phraseBar(16, {
        0: ev(14, { accent: true, pick: "down" }), 1: ev(12, { pick: "up" }), 2: ev(11, { pick: "down" }), 3: ev(9, { pick: "up" }),
        4: ev(11, { span: 4, bend: 1, vibrato: 24, accent: true, pick: "down" }),
        8: ev(12, { span: 8, accent: true, vibrato: 26, pick: "down" }),
      }),
    ],
  },

  // 5C: Modern 5-note grouping drifting phrase (4/4, 16ths, 4 bars)
  LickPart5Seq5Modern: {
    pattern: "LickPart5Seq5Modern", preferMinFret: 5, preferLowString: 2,
    backing: [
      chord(0, "maj9", [4, 11, 14], "fusion"), chord(5, "maj9", [4, 11, 14], "fusion"),
      chord(2, "m9", [3, 10, 14], "fusion"), chord(7, "13", [4, 10, 21], "fusion"),
    ],
    events: [
      ...phraseBar(16, {
        0: ev(0, { accent: true, pick: "down" }), 1: ev(2, { pick: "up" }), 2: ev(4, { pick: "down" }), 3: ev(5, { pick: "up" }), 4: ev(7, { pick: "down" }),
        5: ev(2, { accent: true, pick: "up" }), 6: ev(4, { pick: "down" }), 7: ev(5, { pick: "up" }), 8: ev(7, { pick: "down" }), 9: ev(9, { span: 4, accent: true, vibrato: 16, pick: "up" }),
        14: ev(11, { span: 2, velocity: 0.82, pick: "down" }),
      }),
      ...phraseBar(16, {
        0: ev(5, { accent: true, pick: "down" }), 1: ev(7, { pick: "up" }), 2: ev(9, { pick: "down" }), 3: ev(11, { pick: "up" }), 4: ev(12, { pick: "down" }),
        5: ev(16, { span: 5, accent: true, vibrato: 20, pick: "up" }),
        11: ev(14, { link: "PullOff", pick: "down" }), 12: ev(12, { span: 3, gate: 0.78, pick: "pull" }),
      }),
      ...phraseBar(16, {
        0: ev(14, { accent: true, pick: "down" }), 1: ev(12, { pick: "up" }), 2: ev(11, { pick: "down" }), 3: ev(9, { pick: "up" }), 4: ev(7, { pick: "down" }),
        5: ev(12, { accent: true, pick: "up" }), 6: ev(11, { pick: "down" }), 7: ev(9, { pick: "up" }), 8: ev(7, { pick: "down" }), 9: ev(5, { span: 3, gate: 0.72, pick: "up" }),
        13: ev(7, { link: "HammerOn", pick: "down" }), 14: ev(9, { span: 2, pick: "hammer" }),
      }),
      ...phraseBar(16, {
        0: ev(11, { span: 3, bend: 1, accent: true, vibrato: 20, pick: "down" }),
        4: ev(9, { link: "PullOff", pick: "down" }), 5: ev(7, { pick: "pull" }),
        6: ev(11, { link: "Slide", pick: "down" }), 7: ev(14, { span: 3, accent: true, vibrato: 18, pick: "up" }),
        10: ev(12, { span: 6, accent: true, vibrato: 22, pick: "down" }),
      }),
    ],
  },

  // === Part 6: Wide Interval Leaps (3 Licks) ===

  // 6A: Modern Fusion 3rds & 4ths wide-interval melody (4/4, 8ths, 4 bars)
  LickPart6Intervals: {
    pattern: "LickPart6Intervals", preferMinFret: 5, preferLowString: 2,
    backing: [
      chord(0, "maj9", [4, 11, 14], "fusion"), chord(5, "maj9", [4, 11, 14], "fusion"),
      chord(2, "m9", [3, 10, 14], "fusion"), chord(7, "13", [4, 10, 21], "fusion"),
    ],
    events: [
      ...phraseBar(8, {
        1: ev(0, { velocity: 0.82, pick: "up" }),
        2: ev(4, { pick: "down" }),
        3: ev(9, { span: 3, accent: true, vibrato: 18, pick: "up" }),
        6: ev(7, { gate: 0.68, pick: "down" }),
        7: ev(11, { pick: "up" }),
      }),
      ...phraseBar(8, {
        0: ev(16, { span: 3, accent: true, vibrato: 20, pick: "down" }),
        3: ev(12, { pick: "up" }),
        4: ev(7, { pick: "down" }),
        5: ev(14, { span: 3, accent: true, vibrato: 18, pick: "up" }),
      }),
      ...phraseBar(8, {
        0: ev(17, { accent: true, pick: "down" }),
        1: ev(12, { pick: "up" }),
        2: ev(14, { span: 2, vibrato: 16, pick: "down" }),
        4: ev(9, { pick: "down" }),
        5: ev(11, { link: "PullOff", pick: "up" }),
        6: ev(7, { span: 2, pick: "pull" }),
      }),
      ...phraseBar(8, {
        0: ev(9, { accent: true, pick: "down" }),
        1: ev(4, { gate: 0.65, pick: "up" }),
        2: ev(7, { pick: "down" }),
        3: ev(11, { velocity: 0.88, pick: "up" }),
        4: ev(12, { span: 4, accent: true, vibrato: 22, pick: "down" }),
      }),
    ],
  },

  // 6B: Fusion quartal 4th leaps solo (4/4, 16ths, 4 bars)
  // Syncopated 16th-note quartal motif (A-B-A'-C): stacked 4ths locking against the snare pocket with crisp breathing space.
  LickPart6QuartalFusion: {
    pattern: "LickPart6QuartalFusion", preferMinFret: 5, preferLowString: 2,
    backing: [
      chord(0, "m9", [3, 10, 14], "fusion"), chord(5, "m9", [3, 10, 14], "fusion"),
      chord(10, "add9", [4, 7, 14], "fusion"), chord(0, "m9", [3, 10, 14], "fusion"),
    ],
    events: [
      // Bar 1 (im9): Syncopated 1-4-b7 stacked 4ths motif A -> short high stab -> quartal slide answer
      ...phraseBar(16, {
        2: ev(0, { velocity: 0.80, pick: "down" }),
        3: ev(5, { pick: "up" }),
        4: ev(10, { span: 3, accent: true, vibrato: 16, pick: "down" }),
        8: ev(12, { gate: 0.54, velocity: 0.82, pick: "down" }),
        10: ev(7, { link: "Slide", velocity: 0.84, pick: "down" }),
        11: ev(10, { span: 3, accent: true, vibrato: 16, pick: "up" }),
      }),
      // Bar 2 (ivm9): Stacked 4ths lifted onto 4-b7-b3' (chord tones of ivm9) -> crisp cascading tail
      ...phraseBar(16, {
        2: ev(5, { velocity: 0.82, pick: "down" }),
        3: ev(10, { pick: "up" }),
        4: ev(15, { span: 3, accent: true, vibrato: 18, pick: "down" }),
        8: ev(17, { link: "PullOff", accent: true, pick: "down" }),
        9: ev(15, { pick: "pull" }),
        10: ev(10, { gate: 0.58, pick: "down" }),
        12: ev(12, { span: 2, velocity: 0.84, gate: 0.72, pick: "down" }),
      }),
      // Bar 3 (bVIIadd9): Motif A' callback on 5-1'-4' -> snappy 16th quartal burst landing on b7 (root of bVII)
      ...phraseBar(16, {
        2: ev(7, { velocity: 0.82, pick: "down" }),
        3: ev(12, { pick: "up" }),
        4: ev(17, { span: 3, accent: true, vibrato: 20, pick: "down" }),
        8: ev(15, { accent: true, pick: "down" }),
        9: ev(10, { pick: "up" }),
        10: ev(12, { pick: "down" }),
        11: ev(7, { pick: "up" }),
        12: ev(10, { span: 4, accent: true, vibrato: 20, pick: "down" }),
      }),
      // Bar 4 (im9): Sleek quartal fusion turnaround -> smooth pull-off home to warm root 0 + breath
      ...phraseBar(16, {
        0: ev(7, { span: 2, accent: true, vibrato: 16, pick: "down" }),
        2: ev(12, { gate: 0.56, velocity: 0.82, pick: "down" }),
        4: ev(5, { span: 2, accent: true, gate: 0.70, pick: "down" }),
        6: ev(10, { velocity: 0.84, pick: "down" }),
        7: ev(7, { link: "PullOff", pick: "up" }),
        8: ev(5, { gate: 0.58, pick: "pull" }),
        10: ev(3, { link: "PullOff", velocity: 0.84, pick: "down" }),
        11: ev(0, { span: 4, accent: true, vibrato: 20, pick: "pull" }),
      }),
    ],
  },

  // 6C: Sweet pop ballad alternating 3rds intro (4/4, 8ths, 4 bars)
  LickPart6SweetThirds: {
    pattern: "LickPart6SweetThirds", preferMinFret: 5, preferLowString: 2,
    backing: [
      chord(0, "maj9", [4, 11, 14], "pad"), chord(9, "m9", [3, 10, 14], "pad"),
      chord(5, "maj7", [4, 7, 11], "pad"), chord(7, "add9", [4, 7, 14], "pad"),
    ],
    events: [
      ...phraseBar(8, {
        0: ev(0, { velocity: 0.84, pick: "down" }),
        1: ev(4, { pick: "up" }),
        2: ev(2, { pick: "down" }),
        3: ev(7, { span: 3, accent: true, vibrato: 18, pick: "up" }),
        7: ev(9, { velocity: 0.8, pick: "up" }),
      }),
      ...phraseBar(8, {
        0: ev(12, { span: 2, accent: true, vibrato: 16, pick: "down" }),
        2: ev(9, { pick: "down" }),
        3: ev(16, { span: 3, accent: true, vibrato: 20, pick: "up" }),
        6: ev(14, { span: 2, pick: "down" }),
      }),
      ...phraseBar(8, {
        0: ev(14, { span: 4, bend: 2, vibrato: 24, accent: true, pick: "down" }),
        4: ev(12, { pick: "down" }),
        5: ev(16, { pick: "up" }),
        6: ev(14, { link: "PullOff", pick: "down" }),
        7: ev(11, { pick: "pull" }),
      }),
      ...phraseBar(8, {
        0: ev(12, { span: 2, accent: true, pick: "down" }),
        2: ev(9, { pick: "down" }),
        3: ev(11, { link: "Slide", pick: "up" }),
        4: ev(12, { span: 4, accent: true, vibrato: 24, pick: "down" }),
      }),
    ],
  },

  // === Part 7: Wide Intervals & String Skipping (3 Licks) ===

  // 7A: Instrumental Rock wide string-skipping solo lick (4/4, 16ths, 4 bars)
  LickPart7StringSkip: {
    pattern: "LickPart7StringSkip", preferMinFret: 5, preferLowString: 1,
    backing: [
      chord(0, "m7", [3, 7, 10], "power"), chord(10, "add9", [4, 7, 14], "power"),
      chord(8, "maj7", [4, 7, 11], "power"), chord(10, "", [4, 7, 12], "power"),
    ],
    events: [
      ...phraseBar(16, {
        0: ev(0, { accent: true, link: "HammerOn", pick: "down" }), 1: ev(3, { pick: "hammer" }),
        2: ev(10, { accent: true, link: "HammerOn", pick: "down" }), 3: ev(12, { span: 3, vibrato: 18, pick: "hammer" }),
        8: ev(3, { link: "HammerOn", pick: "down" }), 9: ev(5, { pick: "hammer" }),
        10: ev(12, { accent: true, link: "HammerOn", pick: "down" }), 11: ev(15, { span: 5, accent: true, vibrato: 22, pick: "hammer" }),
      }),
      ...phraseBar(16, {
        0: ev(5, { link: "HammerOn", accent: true, pick: "down" }), 1: ev(7, { pick: "hammer" }),
        2: ev(15, { accent: true, link: "HammerOn", pick: "down" }), 3: ev(17, { span: 3, vibrato: 20, pick: "hammer" }),
        8: ev(15, { span: 4, bend: 2, vibrato: 26, accent: true, pick: "down" }),
        13: ev(12, { link: "PullOff", pick: "down" }), 14: ev(10, { span: 2, pick: "pull" }),
      }),
      ...phraseBar(16, {
        0: ev(17, { accent: true, link: "PullOff", pick: "down" }), 1: ev(15, { pick: "pull" }),
        2: ev(7, { link: "PullOff", pick: "down" }), 3: ev(5, { pick: "pull" }),
        4: ev(15, { accent: true, link: "PullOff", pick: "down" }), 5: ev(12, { pick: "pull" }),
        6: ev(5, { link: "PullOff", pick: "down" }), 7: ev(3, { pick: "pull" }),
        8: ev(12, { span: 4, accent: true, vibrato: 20, pick: "down" }),
        14: ev(10, { span: 2, velocity: 0.84, pick: "down" }),
      }),
      ...phraseBar(16, {
        0: ev(10, { span: 4, bend: 2, release: true, accent: true, pick: "down" }),
        4: ev(7, { gate: 0.68, pick: "down" }),
        6: ev(10, { link: "Slide", pick: "down" }),
        7: ev(12, { span: 9, accent: true, vibrato: 28, pick: "up" }),
      }),
    ],
  },

  // 7B: Country / Soul singing 6th interval melody (4/4, 8ths, 4 bars)
  LickPart7SixthBallad: {
    pattern: "LickPart7SixthBallad", preferMinFret: 5, preferLowString: 2,
    backing: [
      chord(0, "add9", [4, 7, 14], "pad"), chord(5, "maj7", [4, 7, 11], "pad"),
      chord(9, "m7", [3, 7, 10], "pad"), chord(7, "add9", [4, 7, 14], "pad"),
    ],
    events: [
      ...phraseBar(8, {
        0: ev(0, { velocity: 0.84, pick: "down" }),
        1: ev(9, { span: 3, accent: true, vibrato: 18, pick: "up" }),
        5: ev(7, { pick: "down" }),
        6: ev(4, { span: 2, gate: 0.78, pick: "up" }),
      }),
      ...phraseBar(8, {
        0: ev(5, { pick: "down" }),
        1: ev(14, { span: 3, accent: true, vibrato: 20, pick: "up" }),
        4: ev(12, { pick: "down" }),
        5: ev(9, { pick: "up" }),
        6: ev(7, { span: 2, vibrato: 16, pick: "down" }),
      }),
      ...phraseBar(8, {
        0: ev(9, { accent: true, pick: "down" }),
        1: ev(17, { span: 2, pick: "up" }),
        3: ev(16, { pick: "down" }),
        4: ev(14, { span: 4, bend: 2, release: true, accent: true, vibrato: 24, pick: "down" }),
      }),
      ...phraseBar(8, {
        0: ev(7, { pick: "down" }),
        1: ev(16, { span: 2, accent: true, pick: "up" }),
        3: ev(14, { link: "Slide", pick: "down" }),
        4: ev(12, { span: 4, accent: true, vibrato: 24, pick: "up" }),
      }),
    ],
  },

  // 7C: Wide string-skipped triad triplet flourish (4/4, triplets, 4 bars)
  LickPart7SkipArp: {
    pattern: "LickPart7SkipArp", preferMinFret: 5, preferLowString: 1,
    backing: [
      chord(0, "maj9", [4, 11, 14], "pad"), chord(9, "m9", [3, 10, 14], "pad"),
      chord(5, "maj9", [4, 11, 14], "pad"), chord(7, "add9", [4, 7, 14], "pad"),
    ],
    events: [
      ...phraseBar(12, {
        0: ev(0, { accent: true, pick: "down" }), 1: ev(7, { pick: "up" }), 2: ev(16, { span: 4, accent: true, vibrato: 20, pick: "down" }),
        6: ev(2, { pick: "down" }), 7: ev(9, { pick: "up" }), 8: ev(17, { span: 4, accent: true, vibrato: 20, pick: "down" }),
      }),
      ...phraseBar(12, {
        0: ev(4, { accent: true, pick: "down" }), 1: ev(11, { pick: "up" }), 2: ev(19, { span: 4, accent: true, vibrato: 24, pick: "down" }),
        6: ev(16, { link: "PullOff", pick: "down" }), 7: ev(12, { pick: "pull" }), 8: ev(9, { span: 4, vibrato: 18, pick: "down" }),
      }),
      ...phraseBar(12, {
        0: ev(5, { accent: true, pick: "down" }), 1: ev(12, { pick: "up" }), 2: ev(17, { span: 4, accent: true, vibrato: 22, pick: "down" }),
        6: ev(7, { pick: "down" }), 7: ev(14, { pick: "up" }), 8: ev(19, { span: 4, accent: true, vibrato: 24, pick: "down" }),
      }),
      ...phraseBar(12, {
        0: ev(14, { span: 3, bend: 2, release: true, accent: true, pick: "down" }),
        3: ev(11, { pick: "down" }), 4: ev(7, { pick: "up" }), 5: ev(11, { pick: "down" }),
        6: ev(12, { span: 6, accent: true, vibrato: 26, pick: "down" }),
      }),
    ],
  },

  // === Part 8: Double-Stops & Triad Grids (3 Catalog Licks + SideStreet Study) ===

  // 8A: Neo-Soul / John Mayer double-stop hammer & slide fill (4/4, 16ths, 4 bars)
  // Gospel-soul A-B-A'-C phrasing: double-stop hammer embellishments, snare-beat pocket air, and silky single-note fills.
  LickPart8NeoSoul: {
    pattern: "LickPart8NeoSoul", preferMinFret: 5, preferLowString: 2,
    backing: [
      chord(0, "maj9", [4, 11, 14], "funk"), chord(9, "m9", [3, 10, 14], "funk"),
      chord(2, "m9", [3, 10, 14], "funk"), chord(7, "13", [4, 10, 21], "funk"),
    ],
    events: [
      // Bar 1 (Imaj9): Gospel double-stop hammer hook A -> snare breath -> sweet R&B pull-off into warm I dyad
      ...phraseBar(16, {
        0: ev([4, 7], { link: "HammerOn", accent: true }),
        1: ev([4, 9], { span: 3, vibrato: 14 }),
        6: ev([4, 7], { gate: 0.52, velocity: 0.80 }),
        8: ev(9, { link: "PullOff", velocity: 0.84, pick: "down" }),
        9: ev(7, { pick: "pull" }),
        10: ev([0, 4], { span: 4, accent: true, vibrato: 14 }),
      }),
      // Bar 2 (vim9): Syncopated 3rd slide into vi -> sparkling high melody drop -> warm vi chord stop
      ...phraseBar(16, {
        2: ev([7, 11], { link: "Slide", velocity: 0.84 }),
        3: ev([9, 12], { span: 3, accent: true, vibrato: 16 }),
        7: ev(16, { velocity: 0.82, pick: "up" }),
        8: ev(14, { link: "PullOff", accent: true, pick: "down" }),
        9: ev(12, { pick: "pull" }),
        10: ev([4, 9], { span: 3, gate: 0.72, accent: true }),
      }),
      // Bar 3 (iim9): Parallel gospel hammer callback A' on ii -> warm upward slide -> gentle turnaround
      ...phraseBar(16, {
        0: ev([5, 9], { link: "HammerOn", accent: true }),
        1: ev([5, 11], { span: 3, vibrato: 14 }),
        6: ev([5, 9], { gate: 0.52, velocity: 0.82 }),
        8: ev([7, 11], { link: "Slide", velocity: 0.86 }),
        9: ev([9, 12], { span: 3, accent: true, vibrato: 14 }),
        13: ev(11, { velocity: 0.78, pick: "down" }),
        14: ev(9, { gate: 0.60, pick: "up" }),
      }),
      // Bar 4 (V13): Soulful tritone guide-tone suspension -> parallel 3rd slide into warm V / Imaj9 shimmer
      ...phraseBar(16, {
        0: ev([5, 11], { span: 3, accent: true, vibrato: 14 }),
        4: ev([4, 9], { gate: 0.54, velocity: 0.82 }),
        6: ev(7, { link: "HammerOn", velocity: 0.82, pick: "down" }),
        7: ev(9, { pick: "hammer" }),
        8: ev([5, 9], { link: "Slide", velocity: 0.86 }),
        9: ev([7, 11], { span: 5, accent: true, vibrato: 18 }),
      }),
    ],
  },

  // 8B: Hendrix / R&B double-stop chord embellishment fill (4/4, 8ths, 4 bars)
  LickPart8HendrixFill: {
    pattern: "LickPart8HendrixFill", preferMinFret: 5, preferLowString: 2,
    backing: [
      chord(0, "add9", [4, 7, 14], "funk"), chord(7, "", [4, 7, 12], "funk"),
      chord(9, "m7", [3, 7, 10], "funk"), chord(5, "add9", [4, 7, 14], "funk"),
    ],
    events: [
      ...phraseBar(8, {
        0: ev([4, 7], { accent: true, link: "HammerOn" }),
        1: ev([4, 9], { span: 2 }),
        3: ev([4, 7], { gate: 0.58 }),
        5: ev([2, 5], { link: "Slide", velocity: 0.85 }),
        6: ev([4, 7], { span: 2, accent: true }),
      }),
      ...phraseBar(8, {
        0: ev([7, 11], { accent: true, link: "HammerOn" }),
        1: ev([7, 12], { span: 2 }),
        3: ev([7, 11], { gate: 0.6 }),
        5: ev([4, 9], { link: "Slide" }),
        6: ev([7, 11], { span: 2, accent: true }),
      }),
      ...phraseBar(8, {
        0: ev([9, 12], { accent: true, link: "HammerOn" }),
        1: ev([9, 14], { span: 2 }),
        3: ev([9, 12], { gate: 0.6 }),
        5: ev(12, { link: "PullOff", pick: "down" }),
        6: ev(9, { span: 2, vibrato: 16, pick: "pull" }),
      }),
      ...phraseBar(8, {
        0: ev([5, 9], { accent: true, link: "HammerOn" }),
        1: ev([5, 11], { span: 2 }),
        3: ev([5, 9], { gate: 0.6 }),
        4: ev([4, 7], { span: 4, accent: true, vibrato: 18 }),
      }),
    ],
  },

  // 8C: Gospel / Blackbird open 10ths & 6ths ballad intro (4/4, 8ths, 4 bars)
  LickPart8GospelTenths: {
    pattern: "LickPart8GospelTenths", preferMinFret: 3, preferLowString: 0,
    backing: [
      chord(0, "maj9", [4, 11, 14], "pad"), chord(9, "m9", [3, 10, 14], "pad"),
      chord(5, "maj7", [4, 7, 11], "pad"), chord(7, "add9", [4, 7, 14], "pad"),
    ],
    events: [
      ...phraseBar(8, {
        0: ev([0, 16], { span: 2, accent: true }),
        2: ev([2, 17], { velocity: 0.84 }),
        3: ev([4, 19], { span: 3, accent: true, vibrato: 16 }),
        6: ev([2, 17], { span: 2 }),
      }),
      ...phraseBar(8, {
        0: ev([9, 12], { span: 2, accent: true }),
        2: ev([7, 16], {}),
        3: ev([9, 17], { span: 3, accent: true, vibrato: 16 }),
        6: ev([7, 16], { span: 2 }),
      }),
      ...phraseBar(8, {
        0: ev([5, 14], { span: 2, accent: true }),
        2: ev([7, 16], {}),
        3: ev([9, 17], { span: 3, accent: true, vibrato: 16 }),
        6: ev([7, 16], {}),
        7: ev([5, 14], {}),
      }),
      ...phraseBar(8, {
        0: ev([7, 11], { span: 2, accent: true }),
        2: ev([9, 14], {}),
        3: ev([11, 16], { velocity: 0.88 }),
        4: ev([12, 16], { span: 4, accent: true, vibrato: 20 }),
      }),
    ],
  },

  // === Part 9: Diatonic Arpeggios & Sweep Picking (3 Licks) ===

  // 9A: Neoclassical sweep-picking climax lick (4/4, triplets, 4 bars)
  LickPart9Sweep: {
    pattern: "LickPart9Sweep", preferMinFret: 5, preferLowString: 3,
    backing: [
      chord(0, "m", [3, 7, 12], "neoclassical"), chord(8, "", [4, 7, 12], "neoclassical"),
      chord(5, "m", [3, 7, 12], "neoclassical"), chord(7, "7", [4, 7, 10], "neoclassical"),
    ],
    events: [
      ...phraseBar(12, {
        0: ev(0, { accent: true, pick: "down" }), 1: ev(3, { pick: "down" }), 2: ev(7, { link: "HammerOn", pick: "down" }),
        3: ev(12, { accent: true, link: "PullOff", pick: "hammer" }), 4: ev(7, { pick: "pull" }), 5: ev(3, { pick: "up" }),
        6: ev(0, { accent: true, pick: "down" }), 7: ev(3, { pick: "down" }), 8: ev(7, { pick: "down" }),
        9: ev(12, { span: 3, accent: true, vibrato: 24, pick: "down" }),
      }),
      ...phraseBar(12, {
        0: ev(0, { accent: true, pick: "down" }), 1: ev(3, { pick: "down" }), 2: ev(8, { link: "HammerOn", pick: "down" }),
        3: ev(12, { accent: true, link: "PullOff", pick: "hammer" }), 4: ev(8, { pick: "pull" }), 5: ev(3, { pick: "up" }),
        6: ev(8, { span: 6, accent: true, vibrato: 26, pick: "down" }),
      }),
      ...phraseBar(12, {
        0: ev(0, { accent: true, pick: "down" }), 1: ev(5, { pick: "down" }), 2: ev(8, { link: "HammerOn", pick: "down" }),
        3: ev(12, { accent: true, link: "PullOff", pick: "hammer" }), 4: ev(8, { pick: "pull" }), 5: ev(5, { pick: "up" }),
        6: ev(0, { accent: true, pick: "down" }), 7: ev(5, { pick: "down" }), 8: ev(8, { pick: "down" }),
        9: ev(12, { span: 3, accent: true, vibrato: 22, pick: "down" }),
      }),
      ...phraseBar(12, {
        0: ev(2, { accent: true, pick: "down" }), 1: ev(5, { pick: "down" }), 2: ev(11, { link: "HammerOn", pick: "down" }),
        3: ev(14, { accent: true, link: "PullOff", pick: "hammer" }), 4: ev(11, { pick: "pull" }), 5: ev(8, { pick: "up" }),
        6: ev(11, { span: 6, bend: 1, vibrato: 30, accent: true, pick: "down" }),
      }),
    ],
  },

  // 9B: Bright prog-rock major/minor 3-string sweep arpeggios (4/4, triplets, 4 bars)
  LickPart9MajorSweep: {
    pattern: "LickPart9MajorSweep", preferMinFret: 5, preferLowString: 3,
    backing: [
      chord(0, "maj9", [4, 11, 14], "pad"), chord(9, "m9", [3, 10, 14], "pad"),
      chord(5, "maj9", [4, 11, 14], "pad"), chord(7, "add9", [4, 7, 14], "pad"),
    ],
    events: [
      ...phraseBar(12, {
        0: ev(0, { accent: true, pick: "down" }), 1: ev(4, { pick: "down" }), 2: ev(7, { link: "HammerOn", pick: "down" }),
        3: ev(12, { accent: true, link: "PullOff", pick: "hammer" }), 4: ev(7, { pick: "pull" }), 5: ev(4, { pick: "up" }),
        6: ev(7, { span: 6, accent: true, vibrato: 20, pick: "down" }),
      }),
      ...phraseBar(12, {
        0: ev(0, { accent: true, pick: "down" }), 1: ev(4, { pick: "down" }), 2: ev(9, { link: "HammerOn", pick: "down" }),
        3: ev(12, { accent: true, link: "PullOff", pick: "hammer" }), 4: ev(9, { pick: "pull" }), 5: ev(4, { pick: "up" }),
        6: ev(9, { span: 6, accent: true, vibrato: 20, pick: "down" }),
      }),
      ...phraseBar(12, {
        0: ev(0, { accent: true, pick: "down" }), 1: ev(5, { pick: "down" }), 2: ev(9, { link: "HammerOn", pick: "down" }),
        3: ev(12, { accent: true, link: "PullOff", pick: "hammer" }), 4: ev(9, { pick: "pull" }), 5: ev(5, { pick: "up" }),
        6: ev(14, { span: 6, bend: 2, vibrato: 26, accent: true, pick: "down" }),
      }),
      ...phraseBar(12, {
        0: ev(2, { accent: true, pick: "down" }), 1: ev(7, { pick: "down" }), 2: ev(11, { link: "HammerOn", pick: "down" }),
        3: ev(14, { accent: true, link: "PullOff", pick: "hammer" }), 4: ev(11, { pick: "pull" }), 5: ev(7, { pick: "up" }),
        6: ev(12, { span: 6, accent: true, vibrato: 24, pick: "down" }),
      }),
    ],
  },

  // 9C: Modern R&B / Jazz alternating 7th-chord arpeggio line (4/4, 16ths, 4 bars)
  LickPart9Jazz7thArp: {
    pattern: "LickPart9Jazz7thArp", preferMinFret: 5, preferLowString: 2,
    backing: [
      chord(0, "maj9", [4, 11, 14], "fusion"), chord(9, "m9", [3, 10, 14], "fusion"),
      chord(2, "m9", [3, 10, 14], "fusion"), chord(7, "13", [4, 10, 21], "fusion"),
    ],
    events: [
      ...phraseBar(16, {
        2: ev(0, { velocity: 0.8, pick: "down" }), 3: ev(4, { pick: "up" }),
        4: ev(7, { accent: true, pick: "down" }), 5: ev(11, { span: 3, vibrato: 16, pick: "up" }),
        10: ev(14, { accent: true, pick: "down" }), 11: ev(11, { pick: "up" }),
        12: ev(7, { span: 3, gate: 0.72, pick: "down" }),
      }),
      ...phraseBar(16, {
        0: ev(9, { accent: true, pick: "down" }), 1: ev(12, { pick: "up" }), 2: ev(16, { pick: "down" }), 3: ev(19, { span: 3, accent: true, vibrato: 18, pick: "up" }),
        8: ev(16, { pick: "down" }), 9: ev(12, { pick: "up" }), 10: ev(9, { span: 3, gate: 0.72, pick: "down" }),
        14: ev(7, { span: 2, velocity: 0.82, pick: "down" }),
      }),
      ...phraseBar(16, {
        0: ev(2, { accent: true, pick: "down" }), 1: ev(5, { pick: "up" }), 2: ev(9, { pick: "down" }), 3: ev(12, { pick: "up" }),
        4: ev(16, { span: 4, accent: true, vibrato: 18, pick: "down" }),
        10: ev(14, { link: "PullOff", pick: "down" }), 11: ev(12, { pick: "pull" }),
        12: ev(9, { span: 3, gate: 0.72, pick: "down" }),
      }),
      ...phraseBar(16, {
        0: ev(17, { accent: true, pick: "down" }), 1: ev(14, { pick: "up" }), 2: ev(11, { pick: "down" }), 3: ev(7, { pick: "up" }),
        6: ev(9, { link: "HammerOn", pick: "down" }), 7: ev(11, { pick: "hammer" }),
        8: ev(14, { span: 2, accent: true, pick: "down" }),
        10: ev(12, { span: 6, accent: true, vibrato: 22, pick: "down" }),
      }),
    ],
  },

  // === Part 10: 3NPS Shred, Legato & Metal Rhythm (3 Licks) ===

  // 10A: Metal Palm-Mute Gallop + 3NPS Legato Shred Burst (4/4, 16ths, 4 bars)
  LickPart10ShredCombo: {
    pattern: "LickPart10ShredCombo", preferMinFret: 5, preferLowString: 0,
    backing: [
      chord(0, "5", [0, 7, 12], "power"), chord(10, "5", [0, 7, 12], "power"),
      chord(8, "5", [0, 7, 12], "power"), chord(0, "5", [0, 7, 12], "power"),
    ],
    events: [
      ...phraseBar(16, {
        0: ev(0, { accent: true, palmMute: true, pick: "down" }),
        2: ev(0, { palmMute: true, velocity: 0.8, pick: "down" }),
        3: ev(0, { palmMute: true, velocity: 0.78, pick: "up" }),
        4: ev(7, { span: 2, accent: true, pick: "down" }),
        6: ev(0, { palmMute: true, pick: "down" }),
        7: ev(0, { palmMute: true, pick: "up" }),
        8: ev(8, { accent: true, pick: "down" }),
        9: ev(7, { span: 2, pick: "up" }),
        12: ev(5, { span: 2, accent: true, gate: 0.72, pick: "down" }),
        14: ev(0, { palmMute: true, pick: "down" }),
        15: ev(0, { palmMute: true, pick: "up" }),
      }),
      ...phraseBar(16, {
        0: ev(0, { accent: true, palmMute: true, pick: "down" }),
        2: ev(0, { palmMute: true, pick: "down" }),
        3: ev(0, { palmMute: true, pick: "up" }),
        4: ev(10, { span: 3, accent: true, vibrato: 18, pick: "down" }),
        8: ev(7, { link: "PullOff", pick: "down" }),
        9: ev(5, { pick: "pull" }),
        10: ev(3, { span: 2, gate: 0.72, pick: "down" }),
        12: ev(5, { span: 4, bend: 2, vibrato: 22, accent: true, pick: "down" }),
      }),
      ...phraseBar(16, {
        0: ev(3, { accent: true, link: "HammerOn", pick: "down" }), 1: ev(5, { link: "HammerOn", pick: "hammer" }), 2: ev(7, { pick: "hammer" }),
        3: ev(5, { link: "HammerOn", pick: "down" }), 4: ev(7, { accent: true, link: "HammerOn", pick: "hammer" }), 5: ev(8, { pick: "hammer" }),
        6: ev(7, { link: "HammerOn", pick: "down" }), 7: ev(8, { link: "HammerOn", pick: "hammer" }), 8: ev(10, { accent: true, pick: "hammer" }),
        9: ev(8, { link: "HammerOn", pick: "down" }), 10: ev(10, { link: "HammerOn", pick: "hammer" }), 11: ev(12, { accent: true, pick: "hammer" }),
        12: ev(14, { span: 4, bend: 1, vibrato: 28, accent: true, pick: "down" }),
      }),
      ...phraseBar(16, {
        0: ev(15, { link: "PullOff", accent: true, pick: "down" }), 1: ev(14, { link: "PullOff", pick: "pull" }), 2: ev(12, { pick: "pull" }),
        3: ev(10, { span: 3, vibrato: 18, pick: "down" }),
        8: ev(14, { span: 3, bend: 1, release: true, accent: true, pick: "down" }),
        11: ev(12, { span: 5, accent: true, vibrato: 28, pick: "down" }),
      }),
    ],
  },

  // 10B: Satriani-style 3NPS sextuplet legato flight (4/4, sextuplets 6, 2 bars = 48 steps)
  LickPart10LegatoFlight: {
    pattern: "LickPart10LegatoFlight", preferMinFret: 5, preferLowString: 2,
    backing: [
      chord(0, "maj9", [4, 11, 14], "pad"), chord(5, "maj9", [4, 11, 14], "pad"),
    ],
    events: [
      // Bar 1: singing melody hold -> 1-beat silky 6-tuplet legato burst -> soaring bend
      ...phraseBar(24, {
        0: ev(4, { span: 6, accent: true, vibrato: 20, pick: "down" }),
        6: ev(7, { accent: true, link: "HammerOn", pick: "down" }),
        7: ev(9, { link: "HammerOn", pick: "hammer" }),
        8: ev(11, { pick: "hammer" }),
        9: ev(12, { link: "HammerOn", pick: "down" }),
        10: ev(14, { link: "HammerOn", pick: "hammer" }),
        11: ev(16, { pick: "hammer" }),
        12: ev(14, { span: 9, bend: 2, vibrato: 28, accent: true, pick: "down" }),
      }),
      // Bar 2: cascading 6-tuplet legato descent -> warm singing root resolution
      ...phraseBar(24, {
        0: ev(19, { accent: true, link: "PullOff", pick: "down" }),
        1: ev(17, { link: "PullOff", pick: "pull" }),
        2: ev(16, { pick: "pull" }),
        3: ev(14, { link: "PullOff", pick: "down" }),
        4: ev(12, { link: "PullOff", pick: "pull" }),
        5: ev(11, { pick: "pull" }),
        6: ev(12, { span: 6, accent: true, vibrato: 22, pick: "down" }),
        12: ev(11, { span: 3, bend: 1, pick: "down" }),
        15: ev(12, { span: 9, accent: true, vibrato: 26, pick: "down" }),
      }),
    ],
  },

  // 10C: Heavy metal twin-guitar gallop main riff (4/4, 16ths, 4 bars)
  LickPart10MetalGallop: {
    pattern: "LickPart10MetalGallop", preferMinFret: 5, preferLowString: 0,
    backing: [
      chord(0, "5", [0, 7, 12], "power"), chord(8, "5", [0, 7, 12], "power"),
      chord(10, "5", [0, 7, 12], "power"), chord(0, "5", [0, 7, 12], "power"),
    ],
    events: [
      ...phraseBar(16, {
        0: ev(0, { accent: true, palmMute: true, pick: "down" }),
        2: ev(0, { palmMute: true, pick: "down" }), 3: ev(0, { palmMute: true, pick: "up" }),
        4: ev(3, { span: 2, accent: true, pick: "down" }),
        6: ev(0, { palmMute: true, pick: "down" }), 7: ev(0, { palmMute: true, pick: "up" }),
        8: ev(5, { span: 2, accent: true, pick: "down" }),
        10: ev(0, { palmMute: true, pick: "down" }), 11: ev(0, { palmMute: true, pick: "up" }),
        12: ev(7, { accent: true, link: "HammerOn", pick: "down" }), 13: ev(8, { link: "PullOff", pick: "hammer" }),
        14: ev(7, { pick: "pull" }), 15: ev(5, { pick: "up" }),
      }),
      ...phraseBar(16, {
        0: ev(8, { accent: true, palmMute: true, pick: "down" }),
        2: ev(8, { palmMute: true, pick: "down" }), 3: ev(8, { palmMute: true, pick: "up" }),
        4: ev(12, { span: 3, accent: true, vibrato: 18, pick: "down" }),
        8: ev(8, { accent: true, palmMute: true, pick: "down" }),
        10: ev(8, { palmMute: true, pick: "down" }), 11: ev(8, { palmMute: true, pick: "up" }),
        12: ev(10, { span: 2, accent: true, pick: "down" }),
        14: ev(8, { link: "PullOff", pick: "down" }), 15: ev(7, { pick: "pull" }),
      }),
      ...phraseBar(16, {
        0: ev(10, { accent: true, palmMute: true, pick: "down" }),
        2: ev(10, { palmMute: true, pick: "down" }), 3: ev(10, { palmMute: true, pick: "up" }),
        4: ev(14, { span: 3, bend: 1, accent: true, vibrato: 22, pick: "down" }),
        8: ev(12, { accent: true, pick: "down" }), 9: ev(10, { pick: "up" }),
        10: ev(8, { pick: "down" }), 11: ev(7, { pick: "up" }),
        12: ev(10, { span: 4, accent: true, vibrato: 20, pick: "down" }),
      }),
      ...phraseBar(16, {
        0: ev(7, { accent: true, link: "PullOff", pick: "down" }), 1: ev(5, { pick: "pull" }),
        2: ev(3, { span: 2, gate: 0.72, pick: "down" }),
        4: ev(5, { span: 3, bend: 2, release: true, accent: true, pick: "down" }),
        8: ev(0, { span: 8, accent: true, vibrato: 26, pick: "down" }),
      }),
    ],
  },

  // === Part 11: Modern Modes & Jazz Enclosures (3 Catalog Licks + NightTrain Study) ===

  // 11A: Modern Fusion Dorian + Jazz Chromatic Enclosure Lick (4/4, 16ths, 4 bars)
  LickPart11DorianJazz: {
    pattern: "LickPart11DorianJazz", preferMinFret: 5, preferLowString: 2,
    backing: [
      chord(0, "m9", [3, 10, 14], "fusion"), chord(5, "13", [4, 10, 21], "fusion"),
      chord(0, "m9", [3, 10, 14], "fusion"), chord(5, "9", [4, 10, 14], "fusion"),
    ],
    events: [
      // Non-accented notes may be chromatic approaches; accented notes lock cleanly onto Dorian tones.
      ...phraseBar(16, {
        1: ev(5, { velocity: 0.78, pick: "down" }), 2: ev(4, { velocity: 0.76, pick: "up" }), 3: ev(2, { velocity: 0.8, pick: "down" }),
        4: ev(3, { span: 3, accent: true, vibrato: 14, pick: "up" }),
        8: ev(7, { pick: "down" }),
        9: ev(9, { span: 4, accent: true, vibrato: 18, pick: "up" }),
        14: ev(10, { span: 2, velocity: 0.82, pick: "down" }),
      }),
      ...phraseBar(16, {
        1: ev(11, { velocity: 0.76, pick: "down" }), 2: ev(10, { velocity: 0.78, pick: "up" }), 3: ev(8, { velocity: 0.8, pick: "down" }),
        4: ev(9, { span: 4, accent: true, vibrato: 18, pick: "up" }),
        9: ev(7, { link: "PullOff", pick: "down" }), 10: ev(5, { span: 2, pick: "pull" }),
        13: ev(3, { span: 3, accent: true, gate: 0.7, pick: "down" }),
      }),
      ...phraseBar(16, {
        0: ev(7, { accent: true, pick: "down" }), 1: ev(9, { pick: "up" }), 2: ev(10, { pick: "down" }), 3: ev(12, { pick: "up" }),
        4: ev(14, { span: 4, accent: true, vibrato: 18, pick: "down" }),
        9: ev(16, { velocity: 0.78, pick: "down" }), 10: ev(14, { pick: "up" }), 11: ev(13, { velocity: 0.78, pick: "down" }),
        12: ev(12, { span: 4, accent: true, vibrato: 16, pick: "up" }),
      }),
      ...phraseBar(16, {
        1: ev(11, { velocity: 0.76, pick: "down" }), 2: ev(8, { velocity: 0.78, pick: "up" }),
        3: ev(9, { span: 3, accent: true, vibrato: 16, pick: "down" }),
        7: ev(7, { pick: "up" }), 8: ev(5, { link: "PullOff", pick: "down" }), 9: ev(3, { pick: "pull" }),
        10: ev(11, { velocity: 0.78, pick: "down" }), 11: ev(13, { velocity: 0.78, pick: "up" }),
        12: ev(12, { span: 4, accent: true, vibrato: 20, pick: "down" }),
      }),
    ],
  },

  // 11B: Mixolydian Southern-Rock / Blues-Funk shuffle solo (4/4, 8ths shuffle 2:1, 4 bars)
  LickPart11Mixolydian: {
    pattern: "LickPart11Mixolydian", preferMinFret: 5, preferLowString: 2,
    backing: [
      chord(0, "7", [4, 7, 10], "shuffle"), chord(10, "add9", [4, 7, 14], "shuffle"),
      chord(5, "add9", [4, 7, 14], "shuffle"), chord(0, "7", [4, 7, 10], "shuffle"),
    ],
    events: [
      ...phraseBar(8, {
        1: ev(0, { velocity: 0.82, pick: "up" }),
        2: ev(2, { span: 2, bend: 2, accent: true, vibrato: 18, pick: "down" }),
        4: ev(7, { link: "HammerOn", pick: "down" }),
        5: ev(9, { pick: "hammer" }),
        6: ev(10, { span: 2, accent: true, vibrato: 18, pick: "down" }),
      }),
      ...phraseBar(8, {
        0: ev(10, { span: 2, accent: true, pick: "down" }),
        2: ev(12, { link: "Slide", pick: "down" }),
        3: ev(14, { pick: "up" }),
        4: ev(16, { span: 2, accent: true, vibrato: 20, pick: "down" }),
        6: ev(14, { link: "PullOff", pick: "down" }),
        7: ev(12, { pick: "pull" }),
      }),
      ...phraseBar(8, {
        0: ev(10, { span: 2, bend: 2, release: true, accent: true, vibrato: 22, pick: "down" }),
        2: ev(9, { link: "PullOff", pick: "down" }),
        3: ev(7, { pick: "pull" }),
        4: ev(5, { gate: 0.68, pick: "down" }),
        5: ev(4, { pick: "up" }),
        6: ev(2, { span: 2, bend: 2, accent: true, pick: "down" }),
      }),
      ...phraseBar(8, {
        0: ev(4, { link: "HammerOn", accent: true, pick: "down" }),
        1: ev(7, { pick: "hammer" }),
        2: ev(10, { span: 2, bend: 2, vibrato: 22, accent: true, pick: "down" }),
        4: ev(12, { span: 4, accent: true, vibrato: 26, pick: "down" }),
      }),
    ],
  },

  // 11C: Lydian #4 dreamy instrumental rock theme (4/4, 8ths, 4 bars)
  // Singable A-B-A'-C cinematic theme (Satriani/Vai): 3-#4-5 floating hook, #4 target on II, soaring #4->5 half-step bend.
  LickPart11LydianDream: {
    pattern: "LickPart11LydianDream", preferMinFret: 5, preferLowString: 2,
    backing: [
      chord(0, "maj9", [4, 11, 14], "pad"), chord(2, "add9", [4, 7, 14], "pad"),
      chord(0, "maj9", [4, 11, 14], "pad"), chord(2, "add9", [4, 7, 14], "pad"),
    ],
    events: [
      // Bar 1 (Imaj9): Pure 3-note singing hook (3 -> #4 slide -> 5) blooming with warm vibrato + breath rest
      ...phraseBar(8, {
        0: ev(4, { span: 2, velocity: 0.84, pick: "down" }),
        2: ev(6, { link: "Slide", velocity: 0.86, pick: "down" }),
        3: ev(7, { span: 4, accent: true, vibrato: 22, pick: "up" }),
      }),
      // Bar 2 (IIadd9): Echoes opening 3 -> climbs to 7 -> gracefully resolves onto #4 (major 3rd of IIadd9!)
      ...phraseBar(8, {
        0: ev(4, { span: 2, velocity: 0.84, pick: "down" }),
        2: ev(7, { pick: "down" }),
        3: ev(11, { span: 2, accent: true, vibrato: 18, pick: "up" }),
        5: ev(9, { link: "PullOff", velocity: 0.84, pick: "down" }),
        6: ev(6, { span: 2, accent: true, vibrato: 22, pick: "pull" }),
      }),
      // Bar 3 (Imaj9): Soars into upper register -> signature Lydian #4->5 half-step bend climax!
      ...phraseBar(8, {
        0: ev(11, { span: 2, velocity: 0.88, accent: true, pick: "down" }),
        2: ev(14, { link: "Slide", velocity: 0.88, pick: "down" }),
        3: ev(16, { span: 2, accent: true, vibrato: 22, pick: "up" }),
        5: ev(18, { span: 3, bend: 1, vibrato: 28, accent: true, pick: "down" }),
      }),
      // Bar 4 (IIadd9): Seamless release off the 5' peak onto #4' (major 3rd of II) -> settles warmly onto 9' (root of II)
      ...phraseBar(8, {
        0: ev(19, { link: "PullOff", accent: true, pick: "down" }),
        1: ev(18, { span: 2, vibrato: 18, pick: "pull" }),
        3: ev(16, { link: "PullOff", velocity: 0.84, pick: "down" }),
        4: ev(14, { span: 3, accent: true, vibrato: 24, pick: "pull" }),
      }),
    ],
  },

  // === Part 12: Fixed 5-8 Fret Circle of 5ths / 4ths Live Modulation (3 Licks) ===

  // 12A: Fixed 5-8 fret Circle-of-4ths jazz-fusion modulation solo (4/4, 8ths, 4 bars)
  LickPart12Modulate: {
    pattern: "LickPart12Modulate", preferMinFret: 5, fixedWindow: [5, 8], preferLowString: 1,
    backing: [
      chord(0, "maj9", [4, 11, 14], "fusion"), chord(5, "maj9", [4, 11, 14], "fusion"),
      chord(10, "maj9", [4, 11, 14], "fusion"), chord(3, "maj9", [4, 11, 14], "fusion"),
    ],
    events: [
      ...phraseBar(8, {
        1: ev(0, { keyOffset: 0, nextKeyOffset: 5, velocity: 0.82, pick: "up" }),
        2: ev(4, { keyOffset: 0, nextKeyOffset: 5, pick: "down" }),
        3: ev(11, { span: 3, keyOffset: 0, nextKeyOffset: 5, accent: true, vibrato: 16, pick: "up" }),
        6: ev(9, { keyOffset: 0, nextKeyOffset: 5, pick: "down" }),
        7: ev(7, { keyOffset: 0, nextKeyOffset: 5, pick: "up" }),
      }),
      ...phraseBar(8, {
        0: ev(4, { span: 2, keyOffset: 5, nextKeyOffset: 10, accent: true, pick: "down" }),
        2: ev(7, { keyOffset: 5, nextKeyOffset: 10, pick: "down" }),
        3: ev(14, { span: 3, keyOffset: 5, nextKeyOffset: 10, accent: true, vibrato: 18, pick: "up" }),
        6: ev(11, { span: 2, keyOffset: 5, nextKeyOffset: 10, gate: 0.74, pick: "down" }),
      }),
      ...phraseBar(8, {
        0: ev(4, { keyOffset: 10, nextKeyOffset: 3, accent: true, pick: "down" }),
        1: ev(7, { keyOffset: 10, nextKeyOffset: 3, pick: "up" }),
        2: ev(11, { span: 3, keyOffset: 10, nextKeyOffset: 3, accent: true, vibrato: 18, pick: "down" }),
        5: ev(9, { keyOffset: 10, nextKeyOffset: 3, pick: "up" }),
        6: ev(7, { span: 2, keyOffset: 10, nextKeyOffset: 3, pick: "down" }),
      }),
      ...phraseBar(8, {
        0: ev(4, { keyOffset: 3, nextKeyOffset: 0, accent: true, pick: "down" }),
        1: ev(7, { keyOffset: 3, nextKeyOffset: 0, pick: "up" }),
        2: ev(11, { span: 2, keyOffset: 3, nextKeyOffset: 0, accent: true, pick: "down" }),
        4: ev(12, { span: 4, keyOffset: 3, nextKeyOffset: 0, accent: true, vibrato: 22, pick: "down" }),
      }),
    ],
  },

  // 12B: Fixed 5-8 fret clockwise Circle-of-5ths rock pentatonic modulation (4/4, 8ths, 4 bars)
  LickPart12Cof5Rock: {
    pattern: "LickPart12Cof5Rock", preferMinFret: 5, fixedWindow: [5, 8], preferLowString: 1,
    backing: [
      chord(0, "add9", [4, 7, 14], "power"), chord(7, "add9", [4, 7, 14], "power"),
      chord(2, "add9", [4, 7, 14], "power"), chord(9, "add9", [4, 7, 14], "power"),
    ],
    events: [
      ...phraseBar(8, {
        0: ev(0, { keyOffset: 0, nextKeyOffset: 7, accent: true, pick: "down" }),
        1: ev(2, { keyOffset: 0, nextKeyOffset: 7, pick: "up" }),
        2: ev(4, { span: 2, keyOffset: 0, nextKeyOffset: 7, accent: true, vibrato: 18, pick: "down" }),
        4: ev(7, { keyOffset: 0, nextKeyOffset: 7, pick: "down" }),
        5: ev(9, { span: 3, keyOffset: 0, nextKeyOffset: 7, accent: true, vibrato: 20, pick: "up" }),
      }),
      ...phraseBar(8, {
        0: ev(4, { span: 2, keyOffset: 7, nextKeyOffset: 2, accent: true, vibrato: 18, pick: "down" }),
        2: ev(7, { keyOffset: 7, nextKeyOffset: 2, pick: "down" }),
        3: ev(9, { keyOffset: 7, nextKeyOffset: 2, pick: "up" }),
        4: ev(12, { span: 4, keyOffset: 7, nextKeyOffset: 2, accent: true, vibrato: 22, pick: "down" }),
      }),
      ...phraseBar(8, {
        1: ev(4, { keyOffset: 2, nextKeyOffset: 9, velocity: 0.84, pick: "up" }),
        2: ev(7, { keyOffset: 2, nextKeyOffset: 9, pick: "down" }),
        3: ev(9, { span: 3, keyOffset: 2, nextKeyOffset: 9, accent: true, vibrato: 20, pick: "up" }),
        6: ev(7, { keyOffset: 2, nextKeyOffset: 9, pick: "down" }),
        7: ev(4, { keyOffset: 2, nextKeyOffset: 9, pick: "up" }),
      }),
      ...phraseBar(8, {
        0: ev(2, { span: 2, keyOffset: 9, nextKeyOffset: 0, accent: true, pick: "down" }),
        2: ev(4, { keyOffset: 9, nextKeyOffset: 0, pick: "down" }),
        3: ev(7, { keyOffset: 9, nextKeyOffset: 0, pick: "up" }),
        4: ev(0, { span: 4, keyOffset: 9, nextKeyOffset: 0, accent: true, vibrato: 24, pick: "down" }),
      }),
    ],
  },

  // 12C: Fixed 5-8 fret minor Circle-of-4ths Fusion jam (4/4, 8ths, 4 bars)
  LickPart12CofMinor: {
    pattern: "LickPart12CofMinor", preferMinFret: 5, fixedWindow: [5, 8], preferLowString: 1,
    backing: [
      chord(0, "m9", [3, 10, 14], "funk"), chord(5, "m9", [3, 10, 14], "funk"),
      chord(10, "m9", [3, 10, 14], "funk"), chord(3, "m9", [3, 10, 14], "funk"),
    ],
    events: [
      ...phraseBar(8, {
        1: ev(0, { keyOffset: 0, nextKeyOffset: 5, velocity: 0.82, pick: "up" }),
        2: ev(3, { span: 2, keyOffset: 0, nextKeyOffset: 5, accent: true, gate: 0.68, pick: "down" }),
        4: ev(7, { keyOffset: 0, nextKeyOffset: 5, pick: "down" }),
        5: ev(10, { span: 3, keyOffset: 0, nextKeyOffset: 5, accent: true, vibrato: 18, pick: "up" }),
      }),
      ...phraseBar(8, {
        0: ev(3, { keyOffset: 5, nextKeyOffset: 10, accent: true, gate: 0.62, pick: "down" }),
        2: ev(7, { keyOffset: 5, nextKeyOffset: 10, pick: "down" }),
        3: ev(8, { span: 2, keyOffset: 5, nextKeyOffset: 10, accent: true, pick: "up" }),
        5: ev(7, { keyOffset: 5, nextKeyOffset: 10, pick: "up" }),
        6: ev(3, { span: 2, keyOffset: 5, nextKeyOffset: 10, gate: 0.72, pick: "down" }),
      }),
      ...phraseBar(8, {
        1: ev(0, { keyOffset: 10, nextKeyOffset: 3, velocity: 0.82, pick: "up" }),
        2: ev(5, { keyOffset: 10, nextKeyOffset: 3, pick: "down" }),
        3: ev(7, { span: 3, keyOffset: 10, nextKeyOffset: 3, accent: true, vibrato: 18, pick: "up" }),
        6: ev(10, { span: 2, keyOffset: 10, nextKeyOffset: 3, gate: 0.65, pick: "down" }),
      }),
      ...phraseBar(8, {
        0: ev(3, { keyOffset: 3, nextKeyOffset: 0, accent: true, pick: "down" }),
        1: ev(7, { keyOffset: 3, nextKeyOffset: 0, pick: "up" }),
        2: ev(10, { span: 2, keyOffset: 3, nextKeyOffset: 0, accent: true, vibrato: 16, pick: "down" }),
        4: ev(0, { span: 4, keyOffset: 3, nextKeyOffset: 0, accent: true, vibrato: 22, pick: "down" }),
      }),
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
