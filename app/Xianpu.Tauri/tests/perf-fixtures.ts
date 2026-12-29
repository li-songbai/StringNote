import type { Voicings } from "../src/chord-diagram";
import type { Line, Score } from "../src/score";

export const PERF_FIXTURE_SEED = 20261229;

export const BENCH_VOICINGS: Voicings = {
  C: [{ id: "c-open", frets: [null, 3, 2, 0, 1, 0], fingers: [0, 3, 2, 0, 1, 0] }],
  G: [{ id: "g-open", frets: [3, 2, 0, 0, 0, 3], fingers: [2, 1, 0, 0, 0, 3] }],
  Am: [{ id: "am-open", frets: [null, 0, 2, 2, 1, 0], fingers: [0, 0, 2, 3, 1, 0] }],
  F: [{ id: "f-barre", frets: [1, 3, 3, 2, 1, 1], fingers: [1, 3, 4, 2, 1, 1] }],
  Em: [{ id: "em-open", frets: [0, 2, 2, 0, 0, 0], fingers: [0, 2, 3, 0, 0, 0] }],
  Dm: [{ id: "dm-open", frets: [null, null, 0, 2, 3, 1], fingers: [0, 0, 0, 2, 3, 1] }],
  G7: [{ id: "g7-open", frets: [3, 2, 0, 0, 0, 1], fingers: [3, 2, 0, 0, 0, 1] }],
  Cmaj7: [{ id: "cmaj7-open", frets: [null, 3, 2, 0, 0, 0], fingers: [0, 3, 2, 0, 0, 0] }],
};

function mulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PHRASES = [
  "风穿过老街的木窗照亮了琴弦",
  "夜色落在屋檐下听见远方的回声",
  "指尖轻拨起六根弦上的微光",
  "山谷里飘过一阵细雨和木香",
  "星河缓慢转动照见走过的长路",
  "海面升起薄雾像一首未完的歌",
  "夕阳把影子拉长在安静的石阶",
  "清晨的露水停留在青草叶尖",
];

const CHORD_POOL = ["C", "G", "Am", "F", "Em", "Dm", "G7", "Cmaj7"] as const;

function buildSyntheticLine(index: number, nextRand: () => number): Line {
  if (index > 0 && index % 17 === 0) {
    return { Text: "", AltLyrics: [], Chords: [{ Name: "G", Position: 0, BeforeChar: false }] };
  }
  const baseText = PHRASES[Math.floor(nextRand() * PHRASES.length)];
  const suffix = index % 9 === 0 ? `第${index + 1}段回旋延长句` : `（${index + 1}）`;
  const text = `${baseText}${suffix}`;
  const midPos = Math.min(text.length - 1, Math.max(2, Math.floor(text.length * 0.45)));
  const chords = [
    { Name: CHORD_POOL[index % CHORD_POOL.length], Position: 0, BeforeChar: index % 4 === 0 },
    { Name: CHORD_POOL[(index + 2) % CHORD_POOL.length], Position: midPos, BeforeChar: false },
  ];
  if (index % 5 === 0) {
    chords.push({
      Name: CHORD_POOL[(index + 4) % CHORD_POOL.length],
      Position: text.length,
      BeforeChar: index % 10 === 0,
    });
  }
  return {
    Text: text,
    AltLyrics: index % 12 === 0 ? [`第二遍叠行：${baseText}`] : [],
    PartTitle: index % 20 === 0 ? `段落 ${Math.floor(index / 20) + 1}` : undefined,
    RepeatCount: index % 20 === 0 ? 2 : undefined,
    Chords: chords,
  };
}

function buildSyntheticTabSections(lineCount: number, tabCount: number): Score["TabSections"] {
  return Array.from({ length: tabCount }, (_, sec) => ({
    Title: sec === 0 ? "前奏" : sec === tabCount - 1 ? "尾奏" : `间奏 ${sec}`,
    Kind: sec === 0 ? "intro" : sec === tabCount - 1 ? "outro" : "interlude",
    InsertAfterLineIndex: sec === 0
      ? -1
      : sec === tabCount - 1
        ? lineCount
        : Math.min(lineCount - 1, Math.floor((lineCount * sec) / tabCount)),
    TimeSignature: "4/4",
    ColumnsPerBar: 8,
    Bars: Array.from({ length: 8 }, (_, bar) => ({
      Notes: [
        { Column: 0, StringIndex: bar % 6, Fret: String((bar + sec) % 12), Technique: bar % 4 === 1 ? "HammerOn" : undefined },
        { Column: 2, StringIndex: (bar + 1) % 6, Fret: String((bar + 2) % 12) },
        { Column: 4, StringIndex: (bar + 2) % 6, Fret: String((bar + 4) % 12), Technique: bar % 4 === 2 ? "Slide" : undefined },
        { Column: 6, StringIndex: 0, Fret: "0" },
      ],
      ColumnMetas: [
        { Column: 0, Duration: "Eighth" as const },
        { Column: 2, Duration: "Eighth" as const },
        { Column: 4, Duration: "Eighth" as const },
        { Column: 6, Duration: "Eighth" as const },
      ],
      ChordMarks: bar % 2 === 0 ? [{ Column: 0, Text: CHORD_POOL[(bar + sec) % CHORD_POOL.length] }] : [],
    })),
  }));
}

/**
 * Fixed-seed synthetic score generator for B1/B2/B7/B8 benchmarks (100 / 500 / 1000 lines).
 * Contains Chinese text, blank lines, multi-verse AltLyrics, end-of-line chords,
 * repeat sections, and intro/interlude/outro TAB sections.
 */
export function makeFixedSeedBenchmarkScore(
  lineCount: number,
  seed = PERF_FIXTURE_SEED,
  tabCount = lineCount >= 500 ? 6 : 4,
): Score {
  const nextRand = mulberry32(seed + lineCount);
  const lines = Array.from({ length: lineCount }, (_, index) => buildSyntheticLine(index, nextRand));
  return {
    Title: `合成基准曲-${lineCount}行`,
    Artist: "StringNote Benchmark",
    Category: "弹唱",
    Bpm: 96,
    OriginalKey: "C",
    SelectedKey: "C",
    Capo: "0",
    ShowTabSections: true,
    ChordDisplayMode: "first-diagram",
    ShowChordGuide: true,
    ColumnMode: 0,
    Lines: lines,
    TabSections: buildSyntheticTabSections(lineCount, tabCount),
  };
}

export function summarizeDistribution(samples: number[]) {
  if (!samples.length) return { count: 0, medianMs: 0, p95Ms: 0, maxMs: 0, meanMs: 0 };
  const sorted = [...samples].sort((a, b) => a - b);
  const pick = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * q))];
  const mean = samples.reduce((sum, v) => sum + v, 0) / samples.length;
  return {
    count: samples.length,
    medianMs: Number(pick(0.5).toFixed(3)),
    p95Ms: Number(pick(0.95).toFixed(3)),
    maxMs: Number(sorted[sorted.length - 1].toFixed(3)),
    meanMs: Number(mean.toFixed(3)),
  };
}
