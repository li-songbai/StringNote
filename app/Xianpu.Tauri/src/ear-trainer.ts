import { pitchClass, pitchNames } from "./theory";
import { parseKeyName } from "./harmony";
import { noteLabel, parseChordPitches, preferFlatsForTonic } from "./theory-coaches";
import type { Score } from "./score";

export type EarStage = "key_find" | "degree" | "interval" | "chord_color" | "non_diatonic" | "progression";
export type EarDifficulty = "beginner" | "intermediate" | "advanced";
export type BassFilterMode = "full" | "bass_boost" | "bass_only";

export type EarProgressionBar = {
  roman: string;
  chord: string;
  midis: number[];
};

export type EarQuestion = {
  stage: EarStage;
  prompt: string;
  hint: string;
  answerId: string;
  answerLabel: string;
  options: { id: string; label: string }[];
  /** Sequence of chord/note groups (each group is MIDI notes sounded together). */
  sequence: number[][];
  /** Optional tendency resolution MIDI path (for degree stage). */
  resolution?: number[];
  /** Anchor tonic MIDI for reference playback. */
  tonicMidi: number;
  /** Target pitch class (0-11) for degree stage fretboard click answering. */
  targetPitchClass?: number;
  /** Optional A/B diatonic vs non-diatonic comparison (for non_diatonic stage). */
  abCompare?: { diatonic: number[][]; colored: number[][]; diatonicLabel: string; coloredLabel: string };
  /** 4-bar chord breakdown for slot-by-slot transcription and export to groove. */
  progressionBars?: EarProgressionBar[];
  /** The clip may be in a different mode from the fretboard. */
  progressionMinor?: boolean;
  /** Optional real song title when extracted from user library. */
  sourceTitle?: string;
};

export type LibraryBlindClip = {
  title: string;
  artist: string;
  root: number;
  minor: boolean;
  bars: EarProgressionBar[];
};

export type EarStageStats = { right: number; total: number };
export type EarStatsState = {
  right: number;
  total: number;
  streak: number;
  bestStreak: number;
  byStage: Partial<Record<EarStage, EarStageStats>>;
};

const EAR_STATS_KEY = "stringnote.earStats.v1";

export function loadEarStats(): EarStatsState {
  try {
    const raw = localStorage.getItem(EAR_STATS_KEY);
    if (!raw) return { right: 0, total: 0, streak: 0, bestStreak: 0, byStage: {} };
    const parsed = JSON.parse(raw) as Partial<EarStatsState>;
    return {
      right: Number(parsed.right) || 0,
      total: Number(parsed.total) || 0,
      streak: Number(parsed.streak) || 0,
      bestStreak: Number(parsed.bestStreak) || 0,
      byStage: parsed.byStage && typeof parsed.byStage === "object" ? parsed.byStage : {},
    };
  } catch {
    return { right: 0, total: 0, streak: 0, bestStreak: 0, byStage: {} };
  }
}

export function saveEarStats(state: EarStatsState): void {
  try { localStorage.setItem(EAR_STATS_KEY, JSON.stringify(state)); } catch { /* ignore */ }
}

export function recordEarAnswer(prev: EarStatsState, stage: EarStage, correct: boolean): EarStatsState {
  const streak = correct ? prev.streak + 1 : 0;
  const stagePrev = prev.byStage[stage] ?? { right: 0, total: 0 };
  return {
    right: prev.right + (correct ? 1 : 0),
    total: prev.total + 1,
    streak,
    bestStreak: Math.max(prev.bestStreak, streak),
    byStage: {
      ...prev.byStage,
      [stage]: { right: stagePrev.right + (correct ? 1 : 0), total: stagePrev.total + 1 },
    },
  };
}

const nonDiatonicBank: {
  id: string;
  label: string;
  tier: EarDifficulty;
  diatonicLabel: string;
  coloredLabel: string;
  diatonic: [number, number[]][];
  colored: [number, number[]][];
}[] = [
  {
    id: "iv_borrow", label: "iv 同主音小四级（催泪借用）", tier: "beginner",
    diatonicLabel: "I - IV - IV - I", coloredLabel: "I - IV - iv - I",
    diatonic: [[0, [0, 4, 7]], [5, [0, 4, 7]], [5, [0, 4, 7]], [0, [0, 4, 7]]],
    colored: [[0, [0, 4, 7]], [5, [0, 4, 7]], [5, [0, 3, 7]], [0, [0, 4, 7]]],
  },
  {
    id: "v7_vi", label: "V7/vi 副属和弦（推向六级）", tier: "beginner",
    diatonicLabel: "I - iii - vi - IV", coloredLabel: "I - V7/vi - vi - IV",
    diatonic: [[0, [0, 4, 7]], [4, [0, 3, 7]], [9, [0, 3, 7]], [5, [0, 4, 7]]],
    colored: [[0, [0, 4, 7]], [4, [0, 4, 7, 10]], [9, [0, 3, 7]], [5, [0, 4, 7]]],
  },
  {
    id: "bvii_borrow", label: "♭VII 调式借用（摇滚/后门色彩）", tier: "beginner",
    diatonicLabel: "I - V - IV - I", coloredLabel: "I - ♭VII - IV - I",
    diatonic: [[0, [0, 4, 7]], [7, [0, 4, 7]], [5, [0, 4, 7]], [0, [0, 4, 7]]],
    colored: [[0, [0, 4, 7]], [10, [0, 4, 7]], [5, [0, 4, 7]], [0, [0, 4, 7]]],
  },
  {
    id: "v7_v", label: "V7/V 重属和弦（明亮推向属和弦）", tier: "intermediate",
    diatonicLabel: "I - ii - V - I", coloredLabel: "I - V7/V - V - I",
    diatonic: [[0, [0, 4, 7]], [2, [0, 3, 7]], [7, [0, 4, 7]], [0, [0, 4, 7]]],
    colored: [[0, [0, 4, 7]], [2, [0, 4, 7, 10]], [7, [0, 4, 7]], [0, [0, 4, 7]]],
  },
  {
    id: "v7_iv", label: "V7/IV 主属七（强推向下属 IV）", tier: "intermediate",
    diatonicLabel: "I - I - IV - V", coloredLabel: "I - V7/IV - IV - V",
    diatonic: [[0, [0, 4, 7]], [0, [0, 4, 7]], [5, [0, 4, 7]], [7, [0, 4, 7]]],
    colored: [[0, [0, 4, 7]], [0, [0, 4, 7, 10]], [5, [0, 4, 7]], [7, [0, 4, 7]]],
  },
  {
    id: "bvi_borrow", label: "♭VI 平行小调借用（史诗抬升）", tier: "advanced",
    diatonicLabel: "I - vi - V - I", coloredLabel: "I - ♭VI - ♭VII - I",
    diatonic: [[0, [0, 4, 7]], [9, [0, 3, 7]], [7, [0, 4, 7]], [0, [0, 4, 7]]],
    colored: [[0, [0, 4, 7]], [8, [0, 4, 7]], [10, [0, 4, 7]], [0, [0, 4, 7]]],
  },
];

// Score labels use numbers in the relative major. Ear training instead asks
// for Roman numerals relative to the actual tonic, retaining chord quality.
const romanRoots = ["I", "♭II", "II", "♭III", "III", "IV", "♯IV", "V", "♭VI", "VI", "♭VII", "VII"];
function earRoman(semitones: number, quality: string, minor: boolean): string {
  const degree = romanRoots[pitchClass(semitones)];
  const suffix = quality.replace(/^(m7b5|m7-5|ø7?)$/i, "ø7").replace(/^dim/i, "°").replace(/^m(?!aj)/i, "");
  return (minor ? degree.toLowerCase() : degree) + suffix;
}

export function progressionChoices(question: EarQuestion): string[] {
  const base = question.progressionMinor
    ? ["i", "ii°", "♭III", "iv", "v", "V", "♭VI", "♭VII"]
    : ["I", "ii", "iii", "IV", "V", "vi", "vii°", "iv", "♭VII", "V7/vi", "V7/V"];
  // Don't reveal the order of extensions by listing them in playback order.
  const extras = question.progressionBars?.map((bar) => bar.roman).sort() ?? [];
  return [...new Set([...base, ...extras])];
}

export function matchesProgression(bars: EarProgressionBar[], picks: string[]): boolean {
  // Choices come directly from the buttons, so IV/iv and V/V7 must stay distinct.
  return bars.length > 0 && bars.length === picks.length && bars.every((bar, index) => bar.roman === picks[index]);
}

export function extractLibraryBlindClips(scores: Score[]): LibraryBlindClip[] {
  const clips: LibraryBlindClip[] = [];
  for (const song of scores) {
    if (!song?.Lines?.length) continue;
    const keyText = song.SelectedKey?.trim() || song.OriginalKey?.trim() || "";
    if (!keyText) continue;
    const { root, minor } = parseKeyName(keyText);
    const dedup: string[] = [];
    for (const line of song.Lines) {
      if (line.IsReferenceLine || !line.Chords?.length) continue;
      const sorted = [...line.Chords].sort((a, b) => a.Position - b.Position);
      for (const cp of sorted) {
        const name = (cp.Name ?? "").trim();
        if (!name) continue;
        if (!dedup.length || dedup[dedup.length - 1].toLowerCase() !== name.toLowerCase()) {
          dedup.push(name);
        }
      }
    }
    if (dedup.length < 4) continue;
    let bestWindow: string[] | null = null;
    let bestScore = -1;
    const maxStart = Math.min(dedup.length - 4, 24);
    for (let start = 0; start <= maxStart; start++) {
      const win = dedup.slice(start, start + 4);
      const distinct = new Set(win.map((c) => c.toLowerCase())).size;
      if (distinct < 3) continue;
      if (win.some((c) => !parseChordPitches(c))) continue;
      const scoreVal = distinct * 10 + (start > 0 ? 2 : 0);
      if (scoreVal > bestScore) {
        bestScore = scoreVal;
        bestWindow = win;
      }
    }
    if (!bestWindow) continue;
    const tonicMidi = 48 + pitchClass(root);
    const bars: EarProgressionBar[] = bestWindow.map((sym) => {
      const parsed = parseChordPitches(sym)!;
      const rootSemi = pitchClass(parsed.rootPitch - root);
      const ivs = parsed.allPitches.map((pc) => pitchClass(pc - parsed.rootPitch)).sort((a, b) => a - b);
      return {
        roman: earRoman(rootSemi, parsed.quality, parsed.isMinor),
        chord: sym,
        midis: ivs.map((iv) => tonicMidi + rootSemi + iv),
      };
    });
    clips.push({
      title: song.Title?.trim() || "未命名歌曲",
      artist: song.Artist?.trim() || "",
      root,
      minor,
      bars,
    });
  }
  return clips;
}

export function buildLibraryClipQuestion(clip: LibraryBlindClip): EarQuestion {
  const tonicMidi = 48 + pitchClass(clip.root);
  const label = clip.bars.map((b) => b.roman).join(" - ");
  return {
    stage: "progression",
    prompt: `曲库真歌盲扒：《${clip.title}》${clip.artist ? ` (${clip.artist})` : ""} · ${pitchNames[clip.root]} ${clip.minor ? "小调" : "大调"}`,
    hint: "使用下方 4 小节逐格盲扒器还原真实和弦级数，答完可一键导入进行工坊！",
    answerId: label,
    answerLabel: `${label}（${clip.bars.map((b) => b.chord).join(" → ")}）`,
    options: [],
    sequence: clip.bars.map((b) => b.midis),
    tonicMidi,
    progressionBars: clip.bars,
    progressionMinor: clip.minor,
    sourceTitle: clip.title,
  };
}

const chordIntervals: Record<string, { label: string; intervals: number[] }> = {
  maj: { label: "大三和弦 (Maj)", intervals: [0, 4, 7] },
  min: { label: "小三和弦 (Min)", intervals: [0, 3, 7] },
  dom7: { label: "属七和弦 (7)", intervals: [0, 4, 7, 10] },
  maj7: { label: "大七和弦 (Maj7)", intervals: [0, 4, 7, 11] },
  min7: { label: "小七和弦 (m7)", intervals: [0, 3, 7, 10] },
  sus4: { label: "挂四和弦 (sus4)", intervals: [0, 5, 7] },
  dim: { label: "减三和弦 (dim)", intervals: [0, 3, 6] },
};

const intervalCatalog: { semi: number; label: string; tier: EarDifficulty }[] = [
  { semi: 2, label: "大二度 (M2)", tier: "beginner" },
  { semi: 4, label: "大三度 (M3)", tier: "beginner" },
  { semi: 5, label: "纯四度 (P4)", tier: "beginner" },
  { semi: 7, label: "纯五度 (P5)", tier: "beginner" },
  { semi: 12, label: "纯八度 (P8)", tier: "beginner" },
  { semi: 3, label: "小三度 (m3)", tier: "intermediate" },
  { semi: 9, label: "大六度 (M6)", tier: "intermediate" },
  { semi: 10, label: "小七度 (m7)", tier: "intermediate" },
  { semi: 11, label: "大七度 (M7)", tier: "intermediate" },
  { semi: 1, label: "小二度 (m2)", tier: "advanced" },
  { semi: 6, label: "三全音 (♯4/♭5)", tier: "advanced" },
  { semi: 8, label: "小六度 (m6)", tier: "advanced" },
];

const progressionBank: { id: string; label: string; minor?: boolean; tier: EarDifficulty; chords: [number, number[]][] }[] = [
  { id: "1564", label: "I - V - vi - IV (流行万能)", tier: "beginner", chords: [[0, [0, 4, 7]], [7, [0, 4, 7]], [9, [0, 3, 7]], [5, [0, 4, 7]]] },
  { id: "1451", label: "I - IV - V - I (正三终止)", tier: "beginner", chords: [[0, [0, 4, 7]], [5, [0, 4, 7]], [7, [0, 4, 7]], [0, [0, 4, 7]]] },
  { id: "1645", label: "I - vi - IV - V (50年代经典)", tier: "beginner", chords: [[0, [0, 4, 7]], [9, [0, 3, 7]], [5, [0, 4, 7]], [7, [0, 4, 7]]] },
  { id: "4536", label: "IV - V - iii - vi (华语黄金)", tier: "intermediate", chords: [[5, [0, 4, 7]], [7, [0, 4, 7]], [4, [0, 3, 7]], [9, [0, 3, 7]]] },
  { id: "m1671", label: "i - ♭VI - ♭VII - i (小调抒情)", minor: true, tier: "intermediate", chords: [[0, [0, 3, 7]], [8, [0, 4, 7]], [10, [0, 4, 7]], [0, [0, 3, 7]]] },
  { id: "2516", label: "ii7 - V7 - Imaj7 - vi7 (爵士 2-5-1)", tier: "advanced", chords: [[2, [0, 3, 7, 10]], [7, [0, 4, 7, 10]], [0, [0, 4, 7, 11]], [9, [0, 3, 7, 10]]] },
  { id: "14m41", label: "I - IV - iv - I (小四级借用)", tier: "advanced", chords: [[0, [0, 4, 7]], [5, [0, 4, 7]], [5, [0, 3, 7]], [0, [0, 4, 7]]] },
];

const pick = <T,>(items: T[], rng: () => number) => items[Math.floor(rng() * items.length)];

export function degreeResolutionMidis(targetMidi: number, tonicPitch: number, minor: boolean): number[] {
  const semi = pitchClass(targetMidi - tonicPitch);
  const third = minor ? 3 : 4;
  switch (semi) {
    case 0: return [targetMidi];
    case 1: return [targetMidi, targetMidi - 1];
    case 2: return [targetMidi, targetMidi - 2];
    case 3: return minor ? [targetMidi, targetMidi - 1, targetMidi - 3] : [targetMidi, targetMidi + 1, targetMidi - 3];
    case 4: return [targetMidi, targetMidi - 2, targetMidi - 4];
    case 5: return [targetMidi, targetMidi - (5 - third), targetMidi - 5];
    case 6: return [targetMidi, targetMidi + 1, targetMidi + 6];
    case 7: return [targetMidi, targetMidi - 7];
    case 8: return [targetMidi, targetMidi - 1, targetMidi + 4];
    case 9: return [targetMidi, targetMidi - 2, targetMidi + 3];
    case 10: return [targetMidi, targetMidi + 2];
    case 11: return [targetMidi, targetMidi + 1];
    default: return [targetMidi];
  }
}

function tierAllowed(itemTier: EarDifficulty, level: EarDifficulty): boolean {
  if (level === "advanced") return true;
  if (level === "intermediate") return itemTier !== "advanced";
  return itemTier === "beginner";
}

function chordMidi(baseMidi: number, semi: number, intervals: number[]): number[] {
  return intervals.map((iv) => baseMidi + semi + iv);
}

export function buildEarQuestion(
  stage: EarStage,
  root: number,
  minor: boolean,
  difficulty: EarDifficulty,
  rng = Math.random,
): EarQuestion {
  const tonicMidi = 48 + pitchClass(root);

  if (stage === "key_find") {
    const keyPool = difficulty === "beginner" ? [0, 2, 4, 5, 7, 9] : Array.from({ length: 12 }, (_, i) => i);
    const targetKey = pick(keyPool, rng);
    const targetBase = 48 + targetKey;
    const sequence = minor
      ? [chordMidi(targetBase, 0, [0, 3, 7]), chordMidi(targetBase, 5, [0, 3, 7]), chordMidi(targetBase, 7, [0, 4, 7]), chordMidi(targetBase, 0, [0, 3, 7])]
      : [chordMidi(targetBase, 0, [0, 4, 7]), chordMidi(targetBase, 5, [0, 4, 7]), chordMidi(targetBase, 7, [0, 4, 7]), chordMidi(targetBase, 0, [0, 4, 7])];
    const distractors = keyPool.filter((k) => k !== targetKey).sort(() => rng() - 0.5).slice(0, 3);
    const choices = [targetKey, ...distractors].sort((a, b) => a - b);
    const label = `${pitchNames[targetKey]} ${minor ? "小调" : "大调"}`;
    return {
      stage,
      prompt: "听一段四和弦进行，找出最有“回家感”的主调音：",
      hint: "提示：可先哼出最稳定的那个归宿音，再对照选项确认调名。",
      answerId: String(targetKey),
      answerLabel: label,
      options: choices.map((k) => ({ id: String(k), label: `${pitchNames[k]} ${minor ? "小调" : "大调"}` })),
      sequence,
      tonicMidi: targetBase,
    };
  }

  if (stage === "degree") {
    const scale = minor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
    const labels = minor ? ["1", "2", "♭3", "4", "5", "♭6", "♭7"] : ["1", "2", "3", "4", "5", "6", "7"];
    const allowedIdx = difficulty === "beginner" ? [0, 2, 4] : [0, 1, 2, 3, 4, 5, 6];
    const chosenIdx = pick(allowedIdx, rng);
    const targetMidi = tonicMidi + 12 + scale[chosenIdx];
    const anchor = chordMidi(tonicMidi, 0, minor ? [0, 3, 7] : [0, 4, 7]);
    return {
      stage,
      prompt: `先听 ${pitchNames[root]} ${minor ? "小调" : "大调"}主和弦锚定，判断随后单音的音级（也可直接点击上方指板找音作答）：`,
      hint: "提示：答完后可点击「听倾向解决」，感受该音如何回落到主音 1。",
      answerId: labels[chosenIdx],
      answerLabel: `${labels[chosenIdx]} 级 (${pitchNames[pitchClass(targetMidi)]})`,
      options: allowedIdx.map((idx) => ({ id: labels[idx], label: `${labels[idx]} 级` })),
      sequence: [anchor, [targetMidi]],
      resolution: degreeResolutionMidis(targetMidi, root, minor),
      tonicMidi,
      targetPitchClass: pitchClass(targetMidi),
    };
  }

  if (stage === "interval") {
    const pool = intervalCatalog.filter((item) => tierAllowed(item.tier, difficulty));
    const target = pick(pool, rng);
    const base = 52 + Math.floor(rng() * 12);
    return {
      stage,
      prompt: "听先后响起的两个音，辨别它们的音程距离：",
      hint: "提示：可先在脑中对比纯五度 (7 半音) 与大三度 (4 半音) 的参考锚点。",
      answerId: String(target.semi),
      answerLabel: target.label,
      options: pool.map((item) => ({ id: String(item.semi), label: item.label })),
      sequence: [[base], [base + target.semi], [base, base + target.semi]],
      tonicMidi: base,
    };
  }

  if (stage === "chord_color") {
    const keys = difficulty === "beginner" ? ["maj", "min", "dom7"]
      : difficulty === "intermediate" ? ["maj", "min", "dom7", "maj7", "min7"]
      : ["maj", "min", "dom7", "maj7", "min7", "sus4", "dim"];
    const targetKey = pick(keys, rng);
    const base = 48 + Math.floor(rng() * 12);
    const target = chordIntervals[targetKey];
    return {
      stage,
      prompt: "听一个和弦的整体色彩，分辨它的和弦性质：",
      hint: "提示：大三明亮、小三柔和忧伤、属七带强烈推进张力、大七梦幻舒展。",
      answerId: targetKey,
      answerLabel: target.label,
      options: keys.map((key) => ({ id: key, label: chordIntervals[key].label })),
      sequence: [chordMidi(base, 0, target.intervals)],
      tonicMidi: base,
    };
  }

  if (stage === "non_diatonic") {
    const pool = nonDiatonicBank.filter((item) => tierAllowed(item.tier, difficulty));
    const target = pick(pool, rng);
    const diatonicSeq = target.diatonic.map(([semi, ivs]) => chordMidi(tonicMidi, semi, ivs));
    const coloredSeq = target.colored.map(([semi, ivs]) => chordMidi(tonicMidi, semi, ivs));
    return {
      stage: "non_diatonic",
      prompt: `离调色彩雷达（${pitchNames[root]} 大调）：分辨段落中埋入的离调/借用和弦色彩：`,
      hint: "提示：可反复点「A 顺阶原版」与「B 离调色彩」做 A/B 对比，捕捉张力突变的第 2 或第 3 小节。",
      answerId: target.id,
      answerLabel: `${target.label}（${target.coloredLabel}）`,
      options: pool.map((item) => ({ id: item.id, label: item.label })),
      sequence: coloredSeq,
      tonicMidi,
      abCompare: {
        diatonic: diatonicSeq,
        colored: coloredSeq,
        diatonicLabel: target.diatonicLabel,
        coloredLabel: target.coloredLabel,
      },
    };
  }

  // progression
  const pool = progressionBank.filter((item) => tierAllowed(item.tier, difficulty));
  const target = pick(pool, rng);
  const sequence = target.chords.map(([semi, ivs]) => chordMidi(tonicMidi, semi, ivs));
  const pf = preferFlatsForTonic(root);
  const romans = target.label.split(" (")[0].split(" - ").map((s) => s.trim());
  const progressionBars: EarProgressionBar[] = target.chords.map(([semi, ivs], idx) => {
    const chordRoot = noteLabel(pitchClass(root + semi), pf);
    const suffix = ivs.includes(3) ? (ivs.includes(10) ? "m7" : "m")
      : ivs.includes(11) ? "maj7"
      : ivs.includes(10) ? "7" : "";
    return { roman: romans[idx] ?? `Bar${idx + 1}`, chord: chordRoot + suffix, midis: sequence[idx] };
  });
  return {
    stage: "progression",
    prompt: `在 ${pitchNames[root]} 调下盲听四和弦进行，识别级数走向：`,
    hint: "提示：可开启「贝斯滤镜」紧盯低音根音，或切换「4 格逐格盲扒」亲手还原四小节。",
    answerId: target.id,
    answerLabel: target.label,
    options: pool.map((item) => ({ id: item.id, label: item.label })),
    sequence,
    tonicMidi,
    progressionBars,
    progressionMinor: !!target.minor,
  };
}

// ─── Real-song Audio Key Detection (Albrecht-Shanahan + Sha'ath + K-S ensemble) ───

const albrechtMajor = [0.238, 0.006, 0.111, 0.006, 0.137, 0.094, 0.016, 0.214, 0.009, 0.080, 0.008, 0.081];
const albrechtMinor = [0.220, 0.006, 0.104, 0.123, 0.019, 0.103, 0.012, 0.214, 0.062, 0.022, 0.061, 0.052];
const shaathMajor = [6.6, 2.0, 3.5, 2.3, 4.6, 4.0, 2.5, 5.2, 2.4, 3.7, 2.3, 3.4];
const shaathMinor = [6.5, 2.7, 3.5, 5.4, 2.6, 3.5, 2.5, 5.2, 4.0, 2.7, 4.3, 3.2];
const ksMajor = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const ksMinor = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

export type AudioKeyCandidate = {
  root: number;
  minor: boolean;
  label: string;
  score: number;
  confidence: number;
};

export type AudioKeyResult = {
  candidates: AudioKeyCandidate[];
  chroma: number[];
  analyzedSeconds: number;
  ambiguousRelative: boolean;
};

function pearson(a: number[], b: number[], shift: number): number {
  let meanA = 0;
  let meanB = 0;
  for (let i = 0; i < 12; i++) {
    meanA += a[(i + shift) % 12];
    meanB += b[i];
  }
  meanA /= 12;
  meanB /= 12;
  let num = 0;
  let denA = 0;
  let denB = 0;
  for (let i = 0; i < 12; i++) {
    const da = a[(i + shift) % 12] - meanA;
    const db = b[i] - meanB;
    num += da * db;
    denA += da * da;
    denB += db * db;
  }
  return denA > 1e-12 && denB > 1e-12 ? num / Math.sqrt(denA * denB) : 0;
}

export function detectKeyFromPcm(samples: Float32Array, sampleRate: number): AudioKeyResult {
  const step = Math.max(1, Math.round(sampleRate / 5512));
  const fs = sampleRate / step;
  const maxSamples = Math.min(samples.length, Math.floor(sampleRate * 90));
  const startOffset = samples.length > maxSamples ? Math.floor((samples.length - maxSamples) * 0.3) : 0;
  const decimatedLen = Math.floor(maxSamples / step);
  const frameLen = 2048;
  const hop = 1024;
  const chroma = new Array<number>(12).fill(0);

  // Precompute Goertzel coefficients for MIDI 40 (E2 ~82Hz) .. 84 (C6 ~1046Hz)
  const bins: { pc: number; coeff: number; weight: number }[] = [];
  for (let midi = 40; midi <= 84; midi++) {
    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    if (freq >= fs * 0.45) continue;
    const omega = (2 * Math.PI * freq) / fs;
    bins.push({ pc: pitchClass(midi), coeff: 2 * Math.cos(omega), weight: midi < 55 ? 1.25 : 1.0 });
  }

  const win = new Float32Array(frameLen);
  for (let i = 0; i < frameLen; i++) win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (frameLen - 1)));
  const frame = new Float32Array(frameLen);

  for (let pos = 0; pos + frameLen <= decimatedLen; pos += hop) {
    let energy = 0;
    for (let i = 0; i < frameLen; i++) {
      const s = samples[startOffset + (pos + i) * step] * win[i];
      frame[i] = s;
      energy += s * s;
    }
    if (energy < 1e-5) continue;

    for (const bin of bins) {
      let s1 = 0;
      let s2 = 0;
      const c = bin.coeff;
      for (let i = 0; i < frameLen; i++) {
        const s0 = frame[i] + c * s1 - s2;
        s2 = s1;
        s1 = s0;
      }
      const power = s1 * s1 + s2 * s2 - c * s1 * s2;
      if (power > 0) chroma[bin.pc] += Math.sqrt(power) * bin.weight;
    }
  }

  const maxChroma = Math.max(...chroma, 1e-9);
  const norm = chroma.map((v) => v / maxChroma);

  const scored: AudioKeyCandidate[] = [];
  for (let root = 0; root < 12; root++) {
    const maj = 0.45 * pearson(norm, albrechtMajor, root) + 0.35 * pearson(norm, shaathMajor, root) + 0.20 * pearson(norm, ksMajor, root);
    const min = 0.45 * pearson(norm, albrechtMinor, root) + 0.35 * pearson(norm, shaathMinor, root) + 0.20 * pearson(norm, ksMinor, root);
    scored.push({ root, minor: false, label: `${pitchNames[root]} 大调`, score: maj, confidence: 0 });
    scored.push({ root, minor: true, label: `${pitchNames[root]} 小调`, score: min, confidence: 0 });
  }
  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, 3);
  const expSum = top.reduce((sum, item) => sum + Math.exp(item.score * 6), 0) || 1;
  top.forEach((item) => { item.confidence = Math.round((Math.exp(item.score * 6) / expSum) * 100); });

  const ambiguousRelative = top.length >= 2
    && top[0].minor !== top[1].minor
    && Math.abs(top[0].score - top[1].score) < 0.08
    && pitchClass((top[0].minor ? top[0].root + 3 : top[0].root) - (top[1].minor ? top[1].root + 3 : top[1].root)) === 0;

  return {
    candidates: top,
    chroma: norm,
    analyzedSeconds: Math.round((maxSamples / sampleRate) * 10) / 10,
    ambiguousRelative,
  };
}
