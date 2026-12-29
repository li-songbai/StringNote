import { MAX_FRET, pitchClass, pitchNames } from "./theory";

export type DrillNote = { string: number; fret: number; midi: number };
export type DrillLink = "HammerOn" | "PullOff" | "Slide";
export type DrillPickDirection = "down" | "up" | "hammer" | "pull";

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

export type LickEvent =
  | null
  | (LickExpression & {
    semi: number | readonly [number, number];
    link?: DrillLink;
    palmMute?: boolean;
    pick?: DrillPickDirection;
    accent?: boolean;
    keyOffset?: number;
    nextKeyOffset?: number;
  });

export type BackingChordDef = {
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

export type CompiledLickStep = LickExpression & {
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
};

export function formatLickBackingLabel(root: number, def: BackingChordDef): string {
  return pitchNames[pitchClass(root + def.rootOffset)] + def.suffix;
}

export function buildLickBackingBars(def: LickDefinition | undefined, root: number): LickBackingBar[] {
  if (!def) return [];
  return def.backing.map((chord) => {
    const chordRootPc = pitchClass(root + chord.rootOffset);
    // Bass root sits warmly in E2..E3 (MIDI 40..51), voicing sits in C3..C5 (48..72)
    const rootMidi = 40 + pitchClass(chordRootPc - 4);
    const voiceBase = 48 + chordRootPc;
    const chordMidis = chord.intervals.map((semi) => voiceBase + semi);
    return {
      chordName: formatLickBackingLabel(root, chord),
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

function clampMidiRange(midi: number, lowMidi: number, highMidi: number): number {
  let value = midi;
  while (value < lowMidi) value += 12;
  while (value > highMidi) value -= 12;
  return value;
}

function resolveLickBaseMidi(
  def: LickDefinition,
  root: number,
  tuning: number[],
  lowMidi: number,
  highMidi: number,
): number {
  const allSemis = def.events.flatMap((item) => (!item ? [] : typeof item.semi === "number" ? [item.semi] : [...item.semi]));
  const minSemi = Math.min(0, ...allSemis);
  const maxSemi = Math.max(0, ...allSemis);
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
  if (baseMidi + minSemi < lowMidi) baseMidi += 12;
  if (baseMidi + maxSemi > highMidi) baseMidi -= 12;
  return baseMidi;
}

interface CompileContext {
  def: LickDefinition;
  root: number;
  tuning: number[];
  lowMidi: number;
  highMidi: number;
  baseMidi: number;
  strictWindow?: readonly [number, number];
  prevNote?: DrillNote;
  forceNextNote?: DrillNote;
  previousPair?: [DrillNote, DrillNote];
}

function compileDoubleStopEvent(
  item: NonNullable<LickEvent> & { semi: readonly [number, number] },
  index: number,
  barMarker: string | undefined,
  ctx: CompileContext,
): CompiledLickStep {
  ctx.forceNextNote = undefined;
  const { def, tuning, lowMidi, highMidi, baseMidi } = ctx;
  const [sLo, sHi] = item.semi;
  const loCands = candidatesForMidi(clampMidiRange(baseMidi + sLo, lowMidi, highMidi), tuning);
  const hiCands = candidatesForMidi(clampMidiRange(baseMidi + sHi, lowMidi, highMidi), tuning);
  let pair: [DrillNote, DrillNote] | undefined;
  let bestPairScore = Infinity;

  const previous = def.events[index - 1];
  const following = def.events[index + 1];
  const fromPair = !!previous?.link && Array.isArray(previous.semi);
  const toPair = !!item.link && following && Array.isArray(following.semi);

  for (const a of loCands) {
    for (const b of hiCands) {
      if (b.string <= a.string) continue;
      const fretSpan = Math.abs(b.fret - a.fret);
      if (fretSpan > 4) continue;
      const anchorDist = ctx.prevNote
        ? Math.abs(a.fret - ctx.prevNote.fret) + Math.abs(a.string - ctx.prevNote.string) * 1.4
        : Math.abs(a.fret - def.preferMinFret);
      const canLink = !toPair || (following.semi as readonly number[]).every((offset, i) => {
        const fret = baseMidi + offset - tuning[i ? b.string : a.string];
        return fret >= 0 && fret <= MAX_FRET;
      });
      const samePair = !fromPair || (ctx.previousPair?.[0].string === a.string && ctx.previousPair[1].string === b.string);
      const score = fretSpan * 3 + (b.string - a.string) * 2 + anchorDist + (samePair ? 0 : 200) + (canLink ? 0 : 100);
      if (score < bestPairScore) { bestPairScore = score; pair = [a, b]; }
    }
  }
  if (!pair && loCands.length && hiCands.length) {
    for (const a of loCands) {
      for (const b of hiCands) {
        if (b.string === a.string) continue;
        const score = Math.abs(b.fret - a.fret) * 3 + Math.abs(b.string - a.string);
        if (score < bestPairScore) { bestPairScore = score; pair = a.string < b.string ? [a, b] : [b, a]; }
      }
    }
  }

  ctx.previousPair = pair;
  const chosen: DrillNote[] = pair ?? (loCands[0] ? [loCands[0]] : hiCands[0] ? [hiCands[0]] : []);
  if (chosen[0]) ctx.prevNote = chosen[0];
  const { span, velocity, gate, bend, release, vibrato } = item;
  return {
    span, velocity, gate, bend, release, vibrato, notes: chosen,
    key: item.keyOffset !== undefined ? pitchClass(ctx.root + item.keyOffset) : undefined,
    nextKey: item.nextKeyOffset !== undefined ? pitchClass(ctx.root + item.nextKeyOffset) : undefined,
    link: item.link, slide: item.link === "Slide" ? true : undefined,
    palmMute: item.palmMute, pick: item.pick, accent: item.accent, marker: barMarker,
  };
}

function chooseSingleNoteCandidates(
  item: NonNullable<LickEvent> & { semi: number },
  eventKey: number | undefined,
  ctx: CompileContext,
): DrillNote[] {
  if (ctx.strictWindow && eventKey !== undefined) {
    const targetPc = pitchClass(eventKey + item.semi);
    const windowed = candidatesForPitchClass(targetPc, ctx.tuning, ctx.strictWindow[0], ctx.strictWindow[1]);
    return windowed.length ? windowed : candidatesForPitchClass(targetPc, ctx.tuning, 0, MAX_FRET);
  }
  return candidatesForMidi(clampMidiRange(ctx.baseMidi + item.semi, ctx.lowMidi, ctx.highMidi), ctx.tuning);
}

function compileSingleNoteEvent(
  item: NonNullable<LickEvent> & { semi: number },
  index: number,
  barMarker: string | undefined,
  ctx: CompileContext,
): CompiledLickStep {
  const eventKey = item.keyOffset !== undefined ? pitchClass(ctx.root + item.keyOffset) : undefined;
  const eventNextKey = item.nextKeyOffset !== undefined ? pitchClass(ctx.root + item.nextKeyOffset) : undefined;
  let chosen: DrillNote | undefined = ctx.forceNextNote;
  ctx.forceNextNote = undefined;

  if (!chosen || item.link) {
    let cands = chooseSingleNoteCandidates(item, eventKey, ctx);
    const nextEv = ctx.def.events[index + 1];
    if (item.link && nextEv && typeof nextEv.semi === "number" && !ctx.strictWindow) {
      const nextMidi = clampMidiRange(ctx.baseMidi + nextEv.semi, ctx.lowMidi, ctx.highMidi);
      let bestPair: [DrillNote, DrillNote] | undefined;
      let bestScore = Infinity;
      for (const a of chosen ? [chosen] : cands) {
        const nextFret = nextMidi - ctx.tuning[a.string];
        if (nextFret < 0 || nextFret > MAX_FRET || Math.abs(nextFret - a.fret) > 6) continue;
        const b: DrillNote = { string: a.string, fret: nextFret, midi: nextMidi };
        let score = ctx.prevNote
          ? Math.abs(a.fret - ctx.prevNote.fret) * 1.4 + Math.abs(a.string - ctx.prevNote.string) * 2
          : Math.abs(a.fret - ctx.def.preferMinFret) + Math.abs(a.string - ctx.def.preferLowString) * 1.2;
        for (let j = index + 1; ctx.def.events[j]?.link; j++) {
          const target = ctx.def.events[j + 1]?.semi;
          if (typeof target !== "number") break;
          const fret = ctx.baseMidi + target - ctx.tuning[a.string];
          if (fret < 0 || fret > MAX_FRET) { score += 100; break; }
        }
        if (score < bestScore) { bestScore = score; bestPair = [a, b]; }
      }
      if (bestPair) { chosen = bestPair[0]; ctx.forceNextNote = bestPair[1]; }
    }
    if (item.bend && cands.some((n) => n.fret > 0)) cands = cands.filter((n) => n.fret > 0);
    if (!chosen && cands.length) {
      chosen = cands.reduce((best, cand) => {
        const scoreOf = (n: DrillNote) => ctx.prevNote
          ? Math.abs(n.fret - ctx.prevNote.fret) * 1.4 + Math.abs(n.string - ctx.prevNote.string) * 2 + (n.fret === 0 && ctx.def.preferMinFret >= 3 ? 2 : 0)
          : Math.abs(n.fret - ctx.def.preferMinFret) + Math.abs(n.string - ctx.def.preferLowString) * 1.5;
        return scoreOf(cand) < scoreOf(best) ? cand : best;
      });
    }
  }

  if (!chosen) return { notes: [], marker: barMarker };
  ctx.prevNote = chosen;
  const effectiveLink = item.link && ctx.forceNextNote && ctx.forceNextNote.string === chosen.string ? item.link : undefined;
  const { span, velocity, gate, bend, release, vibrato } = item;
  return {
    span, velocity, gate, bend, release, vibrato, notes: [chosen],
    key: eventKey, nextKey: eventNextKey, link: effectiveLink,
    slide: effectiveLink === "Slide" ? true : undefined,
    palmMute: item.palmMute, pick: item.pick, accent: item.accent, marker: barMarker,
  };
}

function normalizeCompiledLinks(steps: CompiledLickStep[]) {
  for (const [index, step] of steps.entries()) {
    const next = steps[index + 1];
    if (step.link && !step.notes.every((n) => next?.notes.some((m) => m.string === n.string))) {
      step.link = undefined;
      step.slide = undefined;
    }
    if ((step.pick === "hammer" || step.pick === "pull") && !steps[index - 1]?.link) {
      step.pick = undefined;
    }
  }
}

/**
 * Compile a relative Boss Lick definition into playable fretboard coordinates for any key & tuning.
 * Guarantees 0 <= fret <= MAX_FRET and keeps H/P/S articulated pairs on the same string when playable.
 */
export function compileLickDefinition(
  def: LickDefinition | undefined,
  root: number,
  tuning: number[],
  fixedStartFret?: number,
): CompiledLickStep[] {
  if (!def) return [];
  const clampedStart = def.fixedWindow ? Math.max(0, Math.min(MAX_FRET - 3, fixedStartFret ?? def.fixedWindow[0])) : 0;
  const strictWindow: readonly [number, number] | undefined = def.fixedWindow
    ? [clampedStart, Math.min(MAX_FRET, clampedStart + 3)]
    : undefined;
  const lowMidi = Math.min(...tuning);
  const highMidi = Math.max(...tuning) + MAX_FRET;
  const baseMidi = resolveLickBaseMidi(def, root, tuning, lowMidi, highMidi);
  const backingBars = buildLickBackingBars(def, root);
  const stepsPerBar = Math.max(1, Math.round(def.events.length / Math.max(1, backingBars.length)));

  const ctx: CompileContext = { def, root, tuning, lowMidi, highMidi, baseMidi, strictWindow };
  let attack = -1;
  const steps: CompiledLickStep[] = def.events.map((item, index) => {
    const barMarker = index % stepsPerBar === 0 ? backingBars[Math.floor(index / stepsPerBar)]?.chordName : undefined;
    if (!item) {
      ctx.forceNextNote = undefined;
      return { notes: [], marker: barMarker, heldFrom: index < attack + (def.events[attack]?.span ?? 1) ? index - attack : undefined };
    }
    attack = index;
    if (typeof item.semi !== "number") {
      return compileDoubleStopEvent(item as NonNullable<LickEvent> & { semi: readonly [number, number] }, index, barMarker, ctx);
    }
    return compileSingleNoteEvent(item as NonNullable<LickEvent> & { semi: number }, index, barMarker, ctx);
  });
  normalizeCompiledLinks(steps);
  return steps;
}
