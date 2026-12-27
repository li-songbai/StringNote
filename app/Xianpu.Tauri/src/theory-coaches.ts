import { pitchClass, pitchNames, scales, type ScaleId } from "./theory";
import { chordDegreeName } from "./harmony";
import type { ProgressionStep, Shape } from "./theory-groove";

export type VoicingLensKind = "all" | "open" | "movable" | "triads123" | "triads234" | "triads345" | "shells";

export type LensVoicing = {
  frets: Shape;
  badge: string;
  label: string;
  positionHint: string;
  color: string;
};

export type VoiceLedStep = {
  chord: string;
  voicing: LensVoicing;
  shift: number;
};

export type ChordReharmSuggestion = {
  label: string;
  formulaBadge: string;
  reason: string;
  targetIndex: number;
  replacementSteps: ProgressionStep[];
  fullSteps: ProgressionStep[];
};

export type ProgressionUpgrade = {
  kind: "smooth" | "rich";
  title: string;
  summary: string;
  steps: ProgressionStep[];
};

export type JamTargetPitchClasses = {
  chord: string;
  roots: number[];
  chordTones: number[];
  colorTones: number[];
};

export type ParsedChordInfo = {
  symbol: string;
  rootPitch: number;
  bassPitch: number;
  hasSlashBass: boolean;
  quality: string;
  isMinor: boolean;
  isPower: boolean;
  thirdInterval: number | null;
  fifthInterval: number | null;
  allPitches: number[];
};

const noteToPc: Record<string, number> = {
  C: 0, "C#": 1, Db: 1, D: 2, "D#": 3, Eb: 3, E: 4, F: 5,
  "F#": 6, Gb: 6, G: 7, "G#": 8, Ab: 8, A: 9, "A#": 10, Bb: 10, B: 11,
};

const flatNames = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];
const sharpNames = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

export function preferFlatsForTonic(pc: number): boolean {
  const n = pitchClass(pc);
  return n === 5 || n === 10 || n === 3 || n === 8 || n === 1;
}

export function noteLabel(pc: number, useFlats: boolean): string {
  return (useFlats ? flatNames : sharpNames)[pitchClass(pc)];
}

export function normalizeChordSymbol(raw: string): string {
  const clean = raw.trim().replaceAll("♯", "#").replaceAll("♭", "b").replace(/\s+/g, "");
  const normLead = (part: string) => {
    const prefix = /^(#([A-Ga-g])|b([A-G]))(.*)$/.exec(part);
    if (!prefix) return part;
    return `${(prefix[2] ?? prefix[3]).toUpperCase()}${part[0] === "#" ? "#" : "b"}${prefix[4]}`;
  };
  const slash = clean.lastIndexOf("/");
  if (slash > 0) {
    const tail = clean.slice(slash + 1);
    if (/^(?:[A-Ga-g][#b]?|#[A-Ga-g]|b[A-G])$/.test(tail)) {
      return `${normLead(clean.slice(0, slash))}/${normLead(tail)}`;
    }
  }
  return normLead(clean);
}

export function parseChordPitches(raw: string): ParsedChordInfo | null {
  const cleaned = normalizeChordSymbol(raw);
  const match = /^([A-G][#b]?)([^/]*?)(?:\/([A-G][#b]?))?$/.exec(cleaned);
  if (!match) return null;
  const rootPitch = noteToPc[match[1]];
  if (rootPitch === undefined) return null;
  const quality = match[2] ?? "";
  const bassToken = match[3];
  const bassPitch = bassToken ? noteToPc[bassToken] : rootPitch;
  if (bassPitch === undefined) return null;

  const qLower = quality.toLowerCase();
  const isPower = qLower === "5";
  const isHalfDim = qLower === "m7b5" || qLower === "ø" || qLower === "ø7" || qLower === "m7-5";
  const isDim = !isHalfDim && (qLower.startsWith("dim") || qLower.startsWith("°"));
  const isAug = qLower.startsWith("aug") || qLower.startsWith("+");
  const isSus2 = qLower.includes("sus2");
  const isSus4 = qLower.includes("sus4") || (qLower.endsWith("sus") && !isSus2);
  const isMinor = !isDim && !isHalfDim && /^m(?!aj)/i.test(quality);

  let thirdInterval: number | null = 4;
  if (isPower) thirdInterval = null;
  else if (isSus2) thirdInterval = 2;
  else if (isSus4) thirdInterval = 5;
  else if (isMinor || isDim || isHalfDim) thirdInterval = 3;

  let fifthInterval: number | null = 7;
  if (isDim || isHalfDim || qLower.includes("b5") || qLower.includes("-5")) fifthInterval = 6;
  else if (isAug || qLower.includes("#5") || qLower.includes("+5")) fifthInterval = 8;

  const intervals = new Set<number>([0]);
  if (thirdInterval !== null) intervals.add(thirdInterval);
  if (fifthInterval !== null) intervals.add(fifthInterval);

  if (qLower.includes("maj7") || qLower.includes("maj9") || qLower.includes("maj11") || qLower.includes("maj13")) intervals.add(11);
  else if (qLower.includes("dim7") || qLower.includes("°7")) intervals.add(9);
  else if (qLower.includes("7") || (!qLower.includes("add") && (qLower.includes("9") || qLower.includes("11") || qLower.includes("13"))) || isHalfDim) intervals.add(10);

  if (qLower.includes("6")) intervals.add(9);
  if (qLower.includes("add9") || (!qLower.includes("6/9") && qLower.includes("9")) || qLower.includes("6/9") || qLower.includes("add2")) intervals.add(2);
  if (qLower.includes("11") || qLower.includes("add4") || qLower.includes("7-4")) intervals.add(5);
  if (qLower.includes("13")) intervals.add(9);

  const allPitches = [...intervals].map((iv) => pitchClass(rootPitch + iv));
  if (!allPitches.includes(bassPitch)) allPitches.push(bassPitch);

  return {
    symbol: cleaned,
    rootPitch,
    bassPitch,
    hasSlashBass: Boolean(bassToken && bassPitch !== rootPitch),
    quality,
    isMinor: isMinor || isHalfDim || isDim,
    isPower,
    thirdInterval,
    fifthInterval,
    allPitches,
  };
}

function formatPositionHint(frets: Shape): string {
  const pos = frets.filter((f): f is number => f !== null && f > 0);
  if (!pos.length) return "空弦把位";
  const min = Math.min(...pos);
  const max = Math.max(...pos);
  return min === max ? `${min} 品` : `${min}–${max} 品`;
}

export function computeCloseVoiceTriads(
  chordName: string,
  tuning: number[],
  capo = 0,
  stringSet: "123" | "234" | "345" = "234",
): LensVoicing[] {
  const parsed = parseChordPitches(chordName);
  if (!parsed || parsed.isPower || parsed.thirdInterval === null || tuning.length < 6) return [];

  const [sLow, sMid, sHigh, setLabel] = stringSet === "123"
    ? [3, 4, 5, "1-2-3弦"] as const
    : stringSet === "234"
      ? [2, 3, 4, "2-3-4弦"] as const
      : [1, 2, 3, "3-4-5弦"] as const;

  const rPc = parsed.rootPitch;
  const tPc = pitchClass(rPc + parsed.thirdInterval);
  const fPc = pitchClass(rPc + (parsed.fifthInterval ?? 7));
  const maxRelFret = Math.max(4, Math.min(15, 17 - capo));
  const maxLowFret = Math.min(13, maxRelFret);

  const inversions: [string, string, string, [number, number, number]][] = [
    ["原位 (1-3-5)", "根音在底", "#E26224", [rPc, tPc, fPc]],
    ["第一转位", "3音在底", "#7C4DE0", [tPc, fPc, rPc]],
    ["第二转位", "5音在底", "#267E55", [fPc, rPc, tPc]],
  ];

  const list: { voicing: LensVoicing; sortKey: number }[] = [];
  const seen = new Set<string>();

  for (const [badge, sub, color, pcs] of inversions) {
    for (let f0 = 0; f0 <= maxLowFret; f0++) {
      const m0 = tuning[sLow] + capo + f0;
      if (pitchClass(m0) !== pcs[0]) continue;
      for (let f1 = 0; f1 <= maxRelFret; f1++) {
        const m1 = tuning[sMid] + capo + f1;
        if (m1 <= m0 || m1 - m0 > 6 || pitchClass(m1) !== pcs[1]) continue;
        for (let f2 = 0; f2 <= maxRelFret; f2++) {
          const m2 = tuning[sHigh] + capo + f2;
          if (m2 <= m1 || m2 - m1 > 6 || pitchClass(m2) !== pcs[2]) continue;

          const triadFrets = [f0, f1, f2];
          const pos = triadFrets.filter((x) => x > 0);
          if (pos.length > 0) {
            const hasOpen = triadFrets.some((x) => x === 0);
            if (hasOpen && Math.max(...pos) > 4) continue;
            if (Math.max(...pos) - Math.min(...pos) > 3) continue;
          }

          const frets: Shape = [null, null, null, null, null, null];
          frets[sLow] = f0;
          frets[sMid] = f1;
          frets[sHigh] = f2;
          const fp = frets.map((x) => x ?? "x").join(",");
          if (seen.has(fp)) continue;
          seen.add(fp);

          list.push({
            voicing: {
              frets,
              badge,
              label: `${setLabel} · ${badge} (${sub})`,
              positionHint: formatPositionHint(frets),
              color,
            },
            sortKey: pos.length > 0 ? Math.min(...pos) : 0,
          });
        }
      }
    }
  }

  return list.sort((a, b) => a.sortKey - b.sortKey).map((item) => item.voicing);
}

export function computeShellVoicings(chordName: string, tuning: number[], capo = 0): LensVoicing[] {
  const parsed = parseChordPitches(chordName);
  if (!parsed || parsed.isPower || parsed.thirdInterval === null || tuning.length < 6) return [];

  const rPc = parsed.rootPitch;
  const thirdIv = parsed.thirdInterval;
  const guide3 = pitchClass(rPc + thirdIv);
  const g3Label = thirdIv === 3 ? "b3" : thirdIv === 4 ? "3" : thirdIv === 5 ? "4" : thirdIv === 2 ? "2" : "3";

  const guide7 = parsed.allPitches.includes(pitchClass(rPc + 10)) ? pitchClass(rPc + 10)
    : parsed.allPitches.includes(pitchClass(rPc + 11)) ? pitchClass(rPc + 11)
    : parsed.allPitches.includes(pitchClass(rPc + 9)) ? pitchClass(rPc + 9)
    : pitchClass(rPc + (parsed.fifthInterval ?? 7));

  const g7Iv = pitchClass(guide7 - rPc);
  const g7Label = g7Iv === 10 ? "b7" : g7Iv === 11 ? "7" : g7Iv === 9 ? "6" : "5";

  const maxRelFret = Math.max(4, Math.min(14, 17 - capo));
  const sets: [number, number, number, string][] = [
    [0, 2, 3, "6弦根音壳和弦"],
    [1, 2, 3, "5弦根音壳和弦"],
  ];

  const list: { voicing: LensVoicing; sortKey: number }[] = [];
  const seen = new Set<string>();

  for (const [sR, sA, sB, setName] of sets) {
    const orders: [string, string, number, number][] = [
      [`R-${g3Label}-${g7Label}`, "#2563EB", guide3, guide7],
      [`R-${g7Label}-${g3Label}`, "#0891B2", guide7, guide3],
    ];
    for (const [tag, color, pA, pB] of orders) {
      for (let fR = 0; fR <= Math.min(12, maxRelFret); fR++) {
        const mR = tuning[sR] + capo + fR;
        if (pitchClass(mR) !== rPc) continue;
        for (let fA = 0; fA <= Math.min(13, maxRelFret); fA++) {
          const mA = tuning[sA] + capo + fA;
          if (mA <= mR || pitchClass(mA) !== pA) continue;
          for (let fB = 0; fB <= maxRelFret; fB++) {
            const mB = tuning[sB] + capo + fB;
            if (mB <= mA || pitchClass(mB) !== pB) continue;

            const shellFrets = [fR, fA, fB];
            const pos = shellFrets.filter((x) => x > 0);
            if (pos.length > 0) {
              const hasOpen = shellFrets.some((x) => x === 0);
              if (hasOpen && Math.max(...pos) > 4) continue;
              if (Math.max(...pos) - Math.min(...pos) > 3) continue;
            }

            const frets: Shape = [null, null, null, null, null, null];
            frets[sR] = fR;
            frets[sA] = fA;
            frets[sB] = fB;
            const fp = frets.map((x) => x ?? "x").join(",");
            if (seen.has(fp)) continue;
            seen.add(fp);

            list.push({
              voicing: {
                frets,
                badge: tag,
                label: `${setName} (${tag})`,
                positionHint: formatPositionHint(frets),
                color,
              },
              sortKey: pos.length > 0 ? Math.min(...pos) : 0,
            });
          }
        }
      }
    }
  }

  return list.sort((a, b) => a.sortKey - b.sortKey).map((item) => item.voicing);
}

export function computeVoiceLedProgression(
  chords: string[],
  tuning: number[],
  capo = 0,
  anchorFret = 5,
  lens: "triads123" | "triads234" | "triads345" | "shells" = "triads234",
): VoiceLedStep[] {
  const steps: VoiceLedStep[] = [];
  let prevCenter = anchorFret;

  for (let i = 0; i < chords.length; i++) {
    const sym = normalizeChordSymbol(chords[i]);
    if (!sym) continue;
    let pool = lens === "shells"
      ? computeShellVoicings(sym, tuning, capo)
      : computeCloseVoiceTriads(sym, tuning, capo, lens === "triads123" ? "123" : lens === "triads234" ? "234" : "345");
    if (!pool.length) pool = computeCloseVoiceTriads(sym, tuning, capo, "234");
    if (!pool.length) continue;

    let best = pool[0];
    let bestCost = Number.POSITIVE_INFINITY;
    let bestCenter = prevCenter;

    for (const cand of pool) {
      const sounding = cand.frets.filter((f): f is number => f !== null);
      if (!sounding.length) continue;
      const center = sounding.reduce((sum, f) => sum + f, 0) / sounding.length;
      const cost = i === 0
        ? Math.abs(center - anchorFret)
        : Math.abs(center - prevCenter) + 0.28 * Math.abs(center - anchorFret);
      if (cost < bestCost) {
        bestCost = cost;
        best = cand;
        bestCenter = center;
      }
    }

    const shift = i === 0 ? 0 : Math.round(Math.abs(bestCenter - prevCenter) * 10) / 10;
    steps.push({ chord: sym, voicing: best, shift });
    prevCenter = bestCenter;
  }

  return steps;
}

function circularDist(a: number, b: number): number {
  const diff = Math.abs(pitchClass(a) - pitchClass(b));
  return Math.min(diff, 12 - diff);
}

export function resolveDefaultTemporaryKey(
  steps: ProgressionStep[],
  targetIndex: number,
  songTonicPitch: number,
  songIsMinor: boolean,
): { tempTonicPitch: number; tempIsMinor: boolean; targetChordLabel: string } {
  if (!steps.length || targetIndex < 0 || targetIndex >= steps.length) {
    return { tempTonicPitch: pitchClass(songTonicPitch), tempIsMinor: songIsMinor, targetChordLabel: "" };
  }
  const curStep = steps[targetIndex];
  const curParsed = parseChordPitches(curStep.chord);

  if (steps.length >= 2) {
    const nextStep = steps[(targetIndex + 1) % steps.length];
    const nextParsed = parseChordPitches(nextStep.chord);
    if (nextParsed && (!curParsed || nextParsed.rootPitch !== curParsed.rootPitch)) {
      return { tempTonicPitch: nextParsed.rootPitch, tempIsMinor: nextParsed.isMinor, targetChordLabel: nextStep.chord };
    }
  }
  if (curParsed) {
    return { tempTonicPitch: curParsed.rootPitch, tempIsMinor: curParsed.isMinor, targetChordLabel: curStep.chord };
  }
  return { tempTonicPitch: pitchClass(songTonicPitch), tempIsMinor: songIsMinor, targetChordLabel: curStep.chord };
}

export function suggestChordReharmonizations(
  steps: ProgressionStep[],
  targetIndex: number,
  songTonicPitch: number,
  songIsMinor: boolean,
  tempTonicPitch: number,
  tempIsMinor: boolean,
): ChordReharmSuggestion[] {
  if (!steps.length || targetIndex < 0 || targetIndex >= steps.length) return [];

  const cur = steps[targetIndex];
  const beats = Math.max(1, Math.min(8, cur.beats));
  const halfA = Math.max(1, Math.floor((beats + 1) / 2));
  const halfB = Math.max(1, beats - halfA);

  const tPc = pitchClass(tempTonicPitch);
  const pfTemp = preferFlatsForTonic(tPc);
  const tempRootName = noteLabel(tPc, pfTemp);
  const tempKeyTag = tempIsMinor ? `${tempRootName}m` : tempRootName;

  const iiPc = pitchClass(tPc + 2);
  const vPc = pitchClass(tPc + 7);
  const bIIPc = pitchClass(tPc + 1);
  const viiPc = pitchClass(tPc + 11);
  const ivPc = pitchClass(tPc + 5);
  const bVIIPc = pitchClass(tPc + 10);

  const iiName = noteLabel(iiPc, pfTemp) + (tempIsMinor ? "m7b5" : "m7");
  const v7Name = noteLabel(vPc, pfTemp) + "7";
  const bII7Name = noteLabel(bIIPc, true) + "7";
  const viiDim7Name = noteLabel(viiPc, pfTemp) + "dim7";
  const ivm7Name = noteLabel(ivPc, true) + "m7";
  const bVII7Name = noteLabel(bVIIPc, true) + "7";

  const songKeyName = noteLabel(songTonicPitch, preferFlatsForTonic(songTonicPitch)) + (songIsMinor ? "m" : "");
  const curNorm = normalizeChordSymbol(cur.chord);
  const curParsed = parseChordPitches(curNorm);

  const results: ChordReharmSuggestion[] = [];
  const seen = new Set<string>();

  const addOption = (label: string, formulaBadge: string, reason: string, replacementSteps: ProgressionStep[]) => {
    const sig = replacementSteps.map((s) => `${s.chord}:${s.beats}`).join("|").toLowerCase();
    if (seen.has(sig)) return;
    seen.add(sig);
    const fullSteps: ProgressionStep[] = [];
    for (let i = 0; i < steps.length; i++) {
      if (i === targetIndex) fullSteps.push(...replacementSteps);
      else fullSteps.push(steps[i]);
    }
    results.push({ label, formulaBadge, reason, targetIndex, replacementSteps, fullSteps });
  };

  // 1. Secondary II-V-I
  if (beats >= 2) {
    const iiRoman = tempIsMinor ? `iiø7/${tempKeyTag}` : `ii7/${tempKeyTag}`;
    const vRoman = `V7/${tempKeyTag}`;
    addOption(
      tempIsMinor ? `小调离调 2–5–1（向 ${tempKeyTag} 解决）` : `离调 2–5–1 拆拍（以 ${tempKeyTag} 为临时首调）`,
      `${iiRoman} → ${vRoman} → ${tempKeyTag}`,
      tempIsMinor
        ? `把 ${curNorm} 拆成半减七 ${iiName} + 属七 ${v7Name}，强烈牵引并落入小调目标 ${tempKeyTag}。`
        : `将 ${tempKeyTag} 视作临时 1 级，把 ${curNorm} 拆成 ${iiName}(${halfA}拍) → ${v7Name}(${halfB}拍)，最经典的丝滑离调推进。`,
      [{ chord: iiName, roman: iiRoman, beats: halfA }, { chord: v7Name, roman: vRoman, beats: halfB }],
    );
  }

  // 2. Secondary Dominant Push
  if (beats >= 2 && curNorm.toLowerCase() !== v7Name.toLowerCase()) {
    addOption(
      `副属属七推进（保留原和弦 + 牵引 ${tempKeyTag}）`,
      `${cur.roman} → V7/${tempKeyTag}`,
      `前半小节保留 ${curNorm} 稳定听感，后半小节挂入 ${v7Name}，立刻拉出指向 ${tempKeyTag} 的强烈推进感。`,
      [{ chord: curNorm, roman: cur.roman, beats: halfA }, { chord: v7Name, roman: `V7/${tempKeyTag}`, beats: halfB }],
    );
  }

  // 3. Tritone Substitution
  if (beats >= 2) {
    const iiRoman = tempIsMinor ? `iiø7/${tempKeyTag}` : `ii7/${tempKeyTag}`;
    addOption(
      `爵士三全音代理（半音低音滑落至 ${tempKeyTag}）`,
      `${iiRoman} → bII7/${tempKeyTag} → ${tempKeyTag}`,
      `用 ${bII7Name} 替代 ${v7Name}（共享核心三全音），低音形成 ${noteLabel(iiPc, pfTemp)} → ${noteLabel(bIIPc, true)} → ${tempRootName} 的半音下行。`,
      [{ chord: iiName, roman: iiRoman, beats: halfA }, { chord: bII7Name, roman: `bII7/${tempKeyTag}`, beats: halfB }],
    );
  }

  // 4. Chromatic Passing Diminished 7th
  if (beats >= 2) {
    addOption(
      `经过减七半音爬升（指向 ${tempKeyTag}）`,
      `${cur.roman} → vii°7/${tempKeyTag} → ${tempKeyTag}`,
      `后半小节插入半音低音减七和弦 ${viiDim7Name}，低音贴着 ${noteLabel(viiPc, pfTemp)} → ${tempRootName} 丝滑爬进目标和弦。`,
      [{ chord: curNorm, roman: cur.roman, beats: halfA }, { chord: viiDim7Name, roman: `vii°7/${tempKeyTag}`, beats: halfB }],
    );
  }

  // 5. Smooth Slash-Bass Inversion
  if (curParsed && !curParsed.hasSlashBass && curParsed.thirdInterval !== null) {
    const thirdPc = pitchClass(curParsed.rootPitch + curParsed.thirdInterval);
    const fifthPc = pitchClass(curParsed.rootPitch + (curParsed.fifthInterval ?? 7));
    const curDist = circularDist(curParsed.rootPitch, tPc);
    const thirdDist = circularDist(thirdPc, tPc);
    const fifthDist = circularDist(fifthPc, tPc);

    let bestBass: number | null = null;
    if ((thirdDist === 1 || thirdDist === 2) && thirdDist < curDist) bestBass = thirdPc;
    else if ((fifthDist === 1 || fifthDist === 2) && fifthDist < curDist) bestBass = fifthPc;

    if (bestBass !== null) {
      const bassName = noteLabel(bestBass, pfTemp);
      addOption(
        `斜杠转位低音衔接（${bassName} → ${tempRootName}）`,
        `${cur.roman} (转位) → ${tempKeyTag}`,
        `不改变和声功能，仅把 ${curNorm} 低音换为 ${bassName}，让贝斯线与目标 ${tempRootName} 仅差 ${circularDist(bestBass, tPc)} 个半音。`,
        [{ chord: `${curNorm}/${bassName}`, roman: cur.roman, beats }],
      );
    }
  }

  // 6. Backdoor II-V (iv7 -> bVII7 -> I)
  if (!tempIsMinor && beats >= 2) {
    addOption(
      `后门进行 Backdoor（柔情 R&B 落回 ${tempKeyTag}）`,
      `iv7/${tempKeyTag} → bVII7/${tempKeyTag} → ${tempKeyTag}`,
      `借用同主音小调 ${ivm7Name} → ${bVII7Name} 温柔滑回 ${tempKeyTag}，极具都会 R&B / 抒情电影感。`,
      [{ chord: ivm7Name, roman: `iv7/${tempKeyTag}`, beats: halfA }, { chord: bVII7Name, roman: `bVII7/${tempKeyTag}`, beats: halfB }],
    );
  }

  // 7. Parallel Minor Borrow (Major IV -> iv)
  if (curParsed && (curParsed.quality === "" || curParsed.quality === "maj7" || curParsed.quality === "add9") && beats >= 2) {
    const curRoot = noteLabel(curParsed.rootPitch, preferFlatsForTonic(songTonicPitch));
    const minorBorrow = `${curRoot}m`;
    addOption(
      `同主音小调借用（${curNorm} → ${minorBorrow} 催泪色彩）`,
      `${cur.roman} → ${chordDegreeName(minorBorrow, songKeyName)}`,
      `前半小节明亮大三 ${curNorm}，后半小节降三音切入 ${minorBorrow}，带出华语抒情经典催泪感。`,
      [
        { chord: curNorm, roman: cur.roman, beats: halfA },
        { chord: minorBorrow, roman: chordDegreeName(minorBorrow, songKeyName), beats: halfB },
      ],
    );
  }

  return results;
}

export function buildCustomChordReharm(
  steps: ProgressionStep[],
  targetIndex: number,
  rawInput: string,
  songTonicPitch: number,
  songIsMinor: boolean,
  tempTonicPitch: number,
  tempIsMinor: boolean,
): ChordReharmSuggestion | null {
  if (!steps.length || targetIndex < 0 || targetIndex >= steps.length || !rawInput.trim()) return null;
  const tokens = rawInput
    .split(/[,，\s→\-;；]+/)
    .map(normalizeChordSymbol)
    .filter((token) => Boolean(token) && parseChordPitches(token) !== null)
    .slice(0, 4);
  if (!tokens.length) return null;

  const totalBeats = Math.max(1, Math.min(8, steps[targetIndex].beats));
  const songKeyName = noteLabel(songTonicPitch, preferFlatsForTonic(songTonicPitch)) + (songIsMinor ? "m" : "");
  const tempRoot = noteLabel(tempTonicPitch, preferFlatsForTonic(tempTonicPitch));
  const tempKeyTag = tempIsMinor ? `${tempRoot}m` : tempRoot;

  const baseBeats = Math.max(1, Math.floor(totalBeats / tokens.length));
  const remainder = Math.max(0, totalBeats - baseBeats * tokens.length);
  const replacementSteps: ProgressionStep[] = tokens.map((chord, idx) => {
    const beats = baseBeats + (idx < remainder ? 1 : 0);
    const degSong = chordDegreeName(chord, songKeyName);
    const degTemp = chordDegreeName(chord, tempKeyTag);
    const roman = degSong.includes("#") || degSong.includes("b") || degSong.includes("♭")
      ? `${degTemp}/${tempKeyTag}`
      : degSong;
    return { chord, roman, beats };
  });

  const fullSteps: ProgressionStep[] = [];
  for (let i = 0; i < steps.length; i++) {
    if (i === targetIndex) fullSteps.push(...replacementSteps);
    else fullSteps.push(steps[i]);
  }

  return {
    label: `自定义离调编配（以 ${tempKeyTag} 为参照）`,
    formulaBadge: replacementSteps.map((r) => `${r.chord}(${r.beats}拍)`).join(" → "),
    reason: "自定义替换/拆拍方案，可先点「试听衔接」确认效果再应用到主走向。",
    targetIndex,
    replacementSteps,
    fullSteps,
  };
}

export function suggestProgressionUpgrades(steps: ProgressionStep[], songTonicPitch: number): ProgressionUpgrade[] {
  if (steps.length < 2) return [];
  const pf = preferFlatsForTonic(songTonicPitch);
  const upgrades: ProgressionUpgrade[] = [];

  // 1. Smoother slash-bass walk
  let smoothChanges = 0;
  const smoothSteps = steps.map((step, index) => {
    const cur = parseChordPitches(step.chord);
    const next = parseChordPitches(steps[(index + 1) % steps.length].chord);
    if (!cur || !next || cur.hasSlashBass || cur.thirdInterval === null || cur.rootPitch === next.rootPitch) return step;
    const thirdPc = pitchClass(cur.rootPitch + cur.thirdInterval);
    const fifthPc = pitchClass(cur.rootPitch + (cur.fifthInterval ?? 7));
    const curDist = circularDist(cur.rootPitch, next.rootPitch);
    const thirdDist = circularDist(thirdPc, next.rootPitch);
    const fifthDist = circularDist(fifthPc, next.rootPitch);
    const bestBass = (thirdDist === 1 || thirdDist === 2) && thirdDist < curDist ? thirdPc
      : (fifthDist === 1 || fifthDist === 2) && fifthDist < curDist ? fifthPc : null;
    if (bestBass === null) return step;
    smoothChanges++;
    return { ...step, chord: `${cur.symbol}/${noteLabel(bestBass, pf)}`, voicing: undefined };
  });
  if (smoothChanges > 0) {
    upgrades.push({
      kind: "smooth",
      title: `更顺滑 · 低音阶梯连接（优化 ${smoothChanges} 处）`,
      summary: "通过斜杠第一/二转位收窄相邻和弦低音跨度，形成级进贝斯线。",
      steps: smoothSteps,
    });
  }

  // 2. Richer color extensions (maj7 / m7 / add9 / 7)
  let richChanges = 0;
  const richSteps = steps.map((step) => {
    const cur = parseChordPitches(step.chord);
    if (!cur || cur.hasSlashBass) return step;
    const roman = step.roman.replace(/[0-9]+/g, "");
    let upgraded = step.chord;
    if (cur.quality === "") {
      if (roman === "V") upgraded = `${cur.symbol}7`;
      else if (roman === "I" || roman === "IV") upgraded = `${cur.symbol}maj7`;
      else upgraded = `${cur.symbol}add9`;
    } else if (cur.quality === "m") {
      upgraded = `${cur.symbol}7`;
    }
    if (upgraded !== step.chord) richChanges++;
    return upgraded !== step.chord ? { ...step, chord: upgraded, voicing: undefined } : step;
  });
  if (richChanges > 0) {
    upgrades.push({
      kind: "rich",
      title: `更丰富 · 现代七和弦/加九色彩（升级 ${richChanges} 处）`,
      summary: "按级数将大三/小三和弦润色为 maj7 / m7 / 7 / add9，提升流行与都会氛围。",
      steps: richSteps,
    });
  }

  return upgrades;
}

export function getJamTargetPitchClasses(
  chordSymbol: string,
  tonicPitch: number,
  scaleId: ScaleId,
): JamTargetPitchClasses {
  const parsed = parseChordPitches(chordSymbol);
  if (!parsed) return { chord: chordSymbol, roots: [pitchClass(tonicPitch)], chordTones: [], colorTones: [] };
  const scaleSet = new Set(scales[scaleId].intervals.map((iv) => pitchClass(tonicPitch + iv)));
  const roots = [parsed.rootPitch];
  const chordTones = [...new Set(parsed.allPitches.filter((p) => p !== parsed.rootPitch))];
  const colorTones = [...scaleSet].filter((pc) => pc !== parsed.rootPitch && !chordTones.includes(pc));
  return { chord: parsed.symbol, roots, chordTones, colorTones };
}

export function jamPitchName(pc: number, useFlats = false): string {
  return useFlats ? flatNames[pitchClass(pc)] : pitchNames[pitchClass(pc)];
}
