import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  editableScoreLayout,
  hitTestScore,
  layoutScore,
  paintScore,
  scoreEditRows,
  scoreOverviewTargets,
  tabPreviewBoxes,
  type Score,
  type ScoreLayout,
} from "../src/score";
import type { ScorePaint } from "../src/score-paint";
import type { Voicings } from "../src/chord-diagram";
import { retryDynamicImport } from "../src/services/lazy-module";
import { computeDirtyBand } from "../src/score-paint-cache";
import { BENCH_VOICINGS, makeFixedSeedBenchmarkScore } from "./perf-fixtures";

const MOCK_VOICINGS: Voicings = {
  C: [{ id: "c-open", frets: [null, 3, 2, 0, 1, 0], fingers: [0, 3, 2, 0, 1, 0] }],
  G: [{ id: "g-open", frets: [3, 2, 0, 0, 0, 3], fingers: [2, 1, 0, 0, 0, 3] }],
  Am: [{ id: "am-open", frets: [null, 0, 2, 2, 1, 0], fingers: [0, 0, 2, 3, 1, 0] }],
  F: [{ id: "f-barre", frets: [1, 3, 3, 2, 1, 1], fingers: [1, 3, 4, 2, 1, 1] }],
  Em: [{ id: "em-open", frets: [0, 2, 2, 0, 0, 0], fingers: [0, 2, 3, 0, 0, 0] }],
  Dm: [{ id: "dm-open", frets: [null, null, 0, 2, 3, 1], fingers: [0, 0, 0, 2, 3, 1] }],
};

function makeProbeCanvas(charScale = 1) {
  let calls = 0;
  let font = "";
  const ctx = {
    get font() { return font; },
    set font(value: string) { font = value; },
    measureText(text: string) {
      calls += 1;
      const sizeMatch = /(\d+(?:\.\d+)?)px/.exec(font);
      const size = (sizeMatch ? Number(sizeMatch[1]) : 18) * charScale;
      let width = 0;
      for (const ch of text) {
        width += (ch.codePointAt(0) ?? 0) > 0x024f ? size : size * 0.56;
      }
      return { width };
    },
  };
  const canvas = { getContext: () => ctx } as unknown as HTMLCanvasElement;
  return {
    canvas,
    resetCalls() { calls = 0; },
    getCalls() { return calls; },
  };
}

function recordPaintStream(layout: ScoreLayout, pageIndex?: number): string[] {
  const ops: string[] = [];
  let font = "";
  const r = (n: number) => Math.round(n * 100) / 100;
  const paint: ScorePaint = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    get font() { return font; },
    set font(v: string) { font = v; },
    textAlign: "start",
    save() { ops.push("save"); },
    restore() { ops.push("restore"); },
    translate(x, y) { ops.push(`tr:${r(x)},${r(y)}`); },
    beginPath() { ops.push("bp"); },
    moveTo(x, y) { ops.push(`mt:${r(x)},${r(y)}`); },
    lineTo(x, y) { ops.push(`lt:${r(x)},${r(y)}`); },
    quadraticCurveTo(cx, cy, x, y) { ops.push(`qt:${r(cx)},${r(cy)},${r(x)},${r(y)}`); },
    rect(x, y, w, h) { ops.push(`rc:${r(x)},${r(y)},${r(w)},${r(h)}`); },
    arc(x, y, rad, s, e) { ops.push(`arc:${r(x)},${r(y)},${r(rad)},${r(s)},${r(e)}`); },
    fill() { ops.push(`f:${String(this.fillStyle)}`); },
    stroke() { ops.push(`s:${String(this.strokeStyle)}:${r(this.lineWidth)}`); },
    clip() { ops.push("clip"); },
    fillRect(x, y, w, h) { ops.push(`fr:${r(x)},${r(y)},${r(w)},${r(h)}:${String(this.fillStyle)}`); },
    fillText(text, x, y) { ops.push(`ft:${text}@${r(x)},${r(y)}:${font}:${this.textAlign}`); },
    measureText(text) {
      let width = 0;
      for (const ch of text) width += (ch.codePointAt(0) ?? 0) > 0x024f ? 14 : 8;
      return { width };
    },
  };
  paintScore(paint, layout, pageIndex);
  return ops;
}

function makeSyntheticScore(lineCount: number, tabCount = 4): Score {
  const chords = ["C", "G", "Am", "F", "Em", "Dm"];
  const lines = Array.from({ length: lineCount }, (_, i) => ({
    Text: i === 4 || i === 5
      ? "重复两行完全相同的歌词测试分页分组隔离"
      : `第${i + 1}句合成测试歌词随时随地等待你的出现`,
    AltLyrics: i % 10 === 0 ? [`第${i + 1}句二遍叠行歌词随时随地等待回应`] : [],
    PartTitle: i % 15 === 0 ? `段落 ${Math.floor(i / 15) + 1}` : undefined,
    RepeatCount: i % 15 === 0 ? 2 : undefined,
    Chords: [
      { Name: chords[i % chords.length], Position: 1, BeforeChar: false },
      { Name: chords[(i + 2) % chords.length], Position: 8, BeforeChar: i % 3 === 0 },
    ],
  }));
  const tabSections = Array.from({ length: tabCount }, (_, s) => ({
    Title: `六线谱段 ${s + 1}`,
    Kind: s === 0 ? "intro" : s === tabCount - 1 ? "outro" : "interlude",
    InsertAfterLineIndex: s === 0 ? -1 : s === tabCount - 1 ? lineCount : Math.min(lineCount - 1, s * 12),
    TimeSignature: "4/4",
    ColumnsPerBar: 8,
    Bars: Array.from({ length: 8 }, (_, b) => ({
      Notes: [
        { Column: 0, StringIndex: 0, Fret: String(b % 7) },
        { Column: 4, StringIndex: 2, Fret: "2" },
      ],
      ColumnMetas: [
        { Column: 0, Duration: "Quarter" as const },
        { Column: 4, Duration: "Quarter" as const },
      ],
      ChordMarks: b === 0 ? [{ Column: 0, Text: "Am" }] : [],
    })),
  }));
  return {
    Title: `合成基准曲 (${lineCount}行)`,
    Artist: "StringNote Bench",
    Bpm: 92,
    OriginalKey: "C",
    SelectedKey: "C",
    Capo: "0",
    ShowTabSections: true,
    ChordDisplayMode: "first-diagram",
    ShowChordGuide: true,
    ColumnMode: 0,
    Lines: lines,
    TabSections: tabSections,
  };
}

function snapshotLayoutGeometry(layout: ScoreLayout) {
  return {
    title: layout.title,
    paperWidth: layout.paperWidth,
    margin: layout.margin,
    isReflow: layout.isReflow,
    continuousHeight: layout.continuousHeight,
    fitsPng: layout.fitsPng,
    blockCount: layout.blocks.length,
    pageCounts: layout.pages.map((p) => p.length),
    pageHeights: layout.pages.map((p) => p.map((b) => b.height)),
    editRowsContinuous: scoreEditRows(layout, undefined, true),
    editRowsPage0: scoreEditRows(layout, 0, true),
    overview: scoreOverviewTargets(layout),
    tab0Boxes: tabPreviewBoxes(layout, 0),
    editableHeight: editableScoreLayout(layout).continuousHeight,
    hitTop: hitTestScore(layout, 0.25),
    hitMid: hitTestScore(layout, 0.65),
  };
}

function assertExactEquivalence(
  label: string,
  canvas: HTMLCanvasElement,
  nextScore: Score,
  nextOpts: NonNullable<Parameters<typeof layoutScore>[2]>,
  previous: ScoreLayout,
) {
  const full = layoutScore(canvas, nextScore, nextOpts);
  const inc = layoutScore(canvas, nextScore, nextOpts, previous);
  assert.deepEqual(snapshotLayoutGeometry(inc), snapshotLayoutGeometry(full), `${label}: geometry mismatch`);
  assert.deepEqual(recordPaintStream(inc), recordPaintStream(full), `${label}: continuous paint mismatch`);
  assert.deepEqual(recordPaintStream(inc, 0), recordPaintStream(full, 0), `${label}: page 0 paint mismatch`);
  if (full.pages.length > 1) {
    const lastPage = full.pages.length - 1;
    assert.deepEqual(recordPaintStream(inc, lastPage), recordPaintStream(full, lastPage), `${label}: last page paint mismatch`);
  }
  return inc;
}

function testIncrementalLayoutEquivalenceAndInvalidation() {
  const probe = makeProbeCanvas();
  const base = makeSyntheticScore(36, 3);
  const baseOpts = {
    voicings: MOCK_VOICINGS,
    mode: "first-diagram" as const,
    overview: true,
    columnMode: 0 as number | undefined,
  };
  let prev = layoutScore(probe.canvas, base, baseOpts);

  // 1. Single chord edit that shifts first-diagram placement from line 5 to line 0!
  const shiftedFirstDiagram: Score = {
    ...base,
    Lines: base.Lines.map((line, i) => i === 0
      ? { ...line, Chords: [...line.Chords, { Name: "Dm", Position: 4, BeforeChar: false }] }
      : line),
  };
  prev = assertExactEquivalence("first-diagram shift", probe.canvas, shiftedFirstDiagram, baseOpts, prev);

  // 2. Single lyric + stacked verse edit + surrogate pair emoji
  const editedLyric: Score = {
    ...shiftedFirstDiagram,
    Lines: shiftedFirstDiagram.Lines.map((line, i) => i === 10
      ? { ...line, Text: "新改词😀测试字符偏移对齐", AltLyrics: ["新二遍叠行歌词对齐"] }
      : line),
  };
  prev = assertExactEquivalence("stacked lyric edit", probe.canvas, editedLyric, baseOpts, prev);

  // 3. RepeatCount & PartTitle change
  const editedRepeat: Score = {
    ...editedLyric,
    Lines: editedLyric.Lines.map((line, i) => i === 15
      ? { ...line, PartTitle: "副歌升调", RepeatCount: 4 }
      : line),
  };
  prev = assertExactEquivalence("repeat & part edit", probe.canvas, editedRepeat, baseOpts, prev);

  // 4. Insert bar into TabSection 0 (triggers cross-page reflow)
  const insertedBar: Score = {
    ...editedRepeat,
    TabSections: editedRepeat.TabSections.map((sec, i) => i === 0
      ? {
          ...sec,
          Bars: [
            ...sec.Bars,
            { Notes: [{ Column: 0, StringIndex: 1, Fret: "5" }], ColumnMetas: [{ Column: 0, Duration: "Whole" as const }] },
            { Notes: [{ Column: 0, StringIndex: 2, Fret: "7" }], ColumnMetas: [{ Column: 0, Duration: "Whole" as const }] },
          ],
        }
      : sec),
  };
  prev = assertExactEquivalence("tab bar insertion", probe.canvas, insertedBar, baseOpts, prev);

  // 5. BPM change: must reuse ALL lyric lines & tab sections (near-zero measureText)
  probe.resetCalls();
  const editedBpm: Score = { ...insertedBar, Bpm: 118 };
  const bpmInc = assertExactEquivalence("bpm edit", probe.canvas, editedBpm, baseOpts, prev);
  // Check measureText count specifically on the incremental call alone
  probe.resetCalls();
  layoutScore(probe.canvas, { ...editedBpm, Bpm: 120 }, baseOpts, bpmInc);
  assert.ok(probe.getCalls() <= 6, `BPM edit should only measure header runs, got ${probe.getCalls()} calls`);
  prev = bpmInc;

  // 6. Column mode switch (0 -> 2 -> 1), degree key switch, voicing frets change, and screen reflow width switch
  prev = assertExactEquivalence("columnMode 2", probe.canvas, editedBpm, { ...baseOpts, columnMode: 2 }, prev);
  prev = assertExactEquivalence("columnMode 1", probe.canvas, editedBpm, { ...baseOpts, columnMode: 1 }, prev);
  const degreeC = assertExactEquivalence("degree mode C", probe.canvas, editedBpm, { ...baseOpts, mode: "degree" }, prev);
  assertExactEquivalence("degree key C->G", probe.canvas, { ...editedBpm, SelectedKey: "G" }, { ...baseOpts, mode: "degree" }, degreeC);
  const alteredVoicings: Voicings = {
    ...MOCK_VOICINGS,
    C: [{ id: "c-open", frets: [3, 3, 2, 0, 1, 0], fingers: [3, 4, 2, 0, 1, 0] }],
  };
  assertExactEquivalence("same shape id with updated frets", probe.canvas, editedBpm, { ...baseOpts, voicings: alteredVoicings }, prev);
  prev = assertExactEquivalence("reflow 480px", probe.canvas, editedBpm, { ...baseOpts, columnMode: 1, screenWidth: 480 }, prev);
  prev = assertExactEquivalence("reflow 390px", probe.canvas, editedBpm, { ...baseOpts, columnMode: 1, screenWidth: 390 }, prev);

  // 7. Different Canvas / font measurement scale MUST bypass cache completely
  const wideFontProbe = makeProbeCanvas(1.35);
  assertExactEquivalence("different font metrics canvas", wideFontProbe.canvas, editedBpm, baseOpts, prev);
}

async function testLazyModuleRetryAndRecovery() {
  // 1. Transient failure recovers automatically within retry budget
  let attempts = 0;
  const retries: number[] = [];
  const loaded = await retryDynamicImport(
    async () => {
      attempts += 1;
      if (attempts < 3) throw new Error(`transient chunk error #${attempts}`);
      return { ok: true };
    },
    { retries: 2, delayMs: 1, sleep: async () => {}, onRetry: (n) => retries.push(n) },
  );
  assert.deepEqual(loaded, { ok: true });
  assert.equal(attempts, 3);
  assert.deepEqual(retries, [1, 2]);

  // 2. Exhausting retries rejects cleanly, and a subsequent user-triggered retry succeeds without stale rejection cache
  let offline = true;
  const loader = async () => {
    if (offline) throw new Error("chunk load failed");
    return { recovered: true };
  };
  await assert.rejects(
    retryDynamicImport(loader, { retries: 1, delayMs: 0, sleep: async () => {} }),
    /chunk load failed/,
  );
  offline = false;
  assert.deepEqual(
    await retryDynamicImport(loader, { retries: 1, delayMs: 0, sleep: async () => {} }),
    { recovered: true },
  );
}

function testOfflineFirstUseAndLazyEntryAudit() {
  const appRoot = existsSync(path.join(process.cwd(), "index.html"))
    ? process.cwd()
    : path.join(process.cwd(), "app/Xianpu.Tauri");
  const indexHtml = readFileSync(path.join(appRoot, "index.html"), "utf8");
  assert.equal(/https?:\/\//.test(indexHtml), false, "index.html must not depend on external network URLs");

  const distIndexPath = path.join(appRoot, "dist/index.html");
  if (existsSync(distIndexPath)) {
    const distHtml = readFileSync(distIndexPath, "utf8");
    for (const heavyChunk of ["vendor-alphatab", "theory-studio", "share-card", "midi-export", "guitar-pro", "print-"]) {
      assert.equal(
        distHtml.includes(heavyChunk),
        false,
        `cold entry dist/index.html must not eagerly preload optional chunk ${heavyChunk}`,
      );
    }
    const manifestPath = path.join(appRoot, "dist/.vite/manifest.json");
    if (existsSync(manifestPath)) {
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, { file?: string; imports?: string[] }>;
      const appEntry = Object.values(manifest).find((entry) => entry.file?.includes("assets/app-") && entry.file.endsWith(".js"));
      if (appEntry?.file) {
        const appJs = readFileSync(path.join(appRoot, "dist", appEntry.file), "utf8");
        assert.equal(
          appJs.includes("spider-alt"),
          false,
          "B5 regression: theory-drill-presets leaked into startup app chunk",
        );
      }
    }
  }
}

function summarize(times: number[]) {
  const cold = times[0];
  const warmed = times.slice(1).sort((a, b) => a - b);
  const median = warmed[Math.floor(warmed.length / 2)] ?? cold;
  const max = warmed[warmed.length - 1] ?? cold;
  return {
    coldMs: Number(cold.toFixed(3)),
    medianMs: Number(median.toFixed(3)),
    maxMs: Number(max.toFixed(3)),
  };
}

function runBenchSuite(lineCount: number) {
  const probe = makeProbeCanvas();
  const base = makeSyntheticScore(lineCount);
  const baseOpts = {
    voicings: MOCK_VOICINGS,
    mode: "first-diagram" as const,
    overview: true,
    columnMode: 0 as number | undefined,
  };

  function measureScenario(
    name: string,
    makeNext: (iter: number) => { score: Score; opts: typeof baseOpts & { screenWidth?: number } },
    useIncremental: boolean,
  ) {
    const startMem = process.memoryUsage().heapUsed;
    let prev = layoutScore(probe.canvas, base, baseOpts);
    const times: number[] = [];
    let lastCalls = 0;
    let peakMem = startMem;
    for (let iter = 0; iter < 15; iter += 1) {
      const { score: nextScore, opts: nextOpts } = makeNext(iter);
      probe.resetCalls();
      const t0 = performance.now();
      const next = useIncremental
        ? layoutScore(probe.canvas, nextScore, nextOpts, prev)
        : layoutScore(probe.canvas, nextScore, nextOpts);
      times.push(performance.now() - t0);
      lastCalls = probe.getCalls();
      const nowMem = process.memoryUsage().heapUsed;
      if (nowMem > peakMem) peakMem = nowMem;
      prev = next;
    }
    return {
      scenario: name,
      ...summarize(times),
      measureTextCalls: lastCalls,
      heapDeltaMiB: Number(((peakMem - startMem) / 1024 / 1024).toFixed(2)),
    };
  }

  const mid = Math.floor(lineCount / 2);
  const scenarios: Array<[string, (iter: number) => { score: Score; opts: typeof baseOpts & { screenWidth?: number } }]> = [
    ["1. editSingleChord", (iter) => ({
      score: {
        ...base,
        Lines: base.Lines.map((line, i) => i === mid
          ? { ...line, Chords: [{ Name: iter % 2 === 0 ? "Dm" : "Em", Position: 2, BeforeChar: false }, line.Chords[1]] }
          : line),
      },
      opts: baseOpts,
    })],
    ["2. editSingleLyric", (iter) => ({
      score: {
        ...base,
        Lines: base.Lines.map((line, i) => i === mid
          ? { ...line, Text: `${line.Text}改动${iter}` }
          : line),
      },
      opts: baseOpts,
    })],
    ["3. insertTabBar", (iter) => ({
      score: {
        ...base,
        TabSections: base.TabSections.map((sec, i) => i === 0
          ? {
              ...sec,
              Bars: [
                ...sec.Bars,
                { Notes: [{ Column: 0, StringIndex: 0, Fret: String(iter % 5) }], ColumnMetas: [{ Column: 0, Duration: "Whole" as const }] },
              ],
            }
          : sec),
      },
      opts: baseOpts,
    })],
    ["4. editBpm", (iter) => ({
      score: { ...base, Bpm: 92 + (iter % 10) + 1 },
      opts: baseOpts,
    })],
    ["5a. switchColumnMode(0<->2)", (iter) => ({
      score: base,
      opts: { ...baseOpts, columnMode: iter % 2 === 0 ? 2 : 0 },
    })],
    ["5b. switchReflow(480px)", (iter) => ({
      score: base,
      opts: { ...baseOpts, columnMode: 1, screenWidth: iter % 2 === 0 ? 480 : undefined },
    })],
  ];

  console.log(`\n=== Frontend Layout Profile (${lineCount} lines + 4x8-bar tabs, simulated canvas) ===`);
  for (const [name, factory] of scenarios) {
    const full = measureScenario(name, factory, false);
    const inc = measureScenario(name, factory, true);
    console.log(
      `  ${name.padEnd(28)} FULL: cold=${full.coldMs}ms med=${full.medianMs}ms max=${full.maxMs}ms calls=${full.measureTextCalls} heap+${full.heapDeltaMiB}MiB | INC: cold=${inc.coldMs}ms med=${inc.medianMs}ms max=${inc.maxMs}ms calls=${inc.measureTextCalls} heap+${inc.heapDeltaMiB}MiB`,
    );
  }
  const mem = process.memoryUsage();
  console.log("  6. zoom(100%->120%)          0ms layout (viewport CSS width & canvas redraw only; layoutScore not invoked)");
  console.log(`  Process memory after suite:  rss=${(mem.rss / 1024 / 1024).toFixed(1)}MiB heapUsed=${(mem.heapUsed / 1024 / 1024).toFixed(1)}MiB`);
}

function testB2WidthCacheAndDirtyBandRepaint() {
  // 1. Verify computeDirtyBand handles identical, narrow dirty band, and >45% full fallback
  const makeBlocks = (count: number, changedIdx = -1) =>
    Array.from({ length: count }, (_, i) => ({
      height: 50,
      paintKey: i === changedIdx ? `changed:${i}` : `same:${i}`,
    }));
  const baseBlocks = makeBlocks(20);
  assert.deepEqual(computeDirtyBand(baseBlocks, baseBlocks, 26, 1050), { kind: "none" });
  const singleBand = computeDirtyBand(baseBlocks, makeBlocks(20, 5), 26, 1050);
  assert.equal(singleBand.kind, "band");
  if (singleBand.kind === "band") {
    assert.ok(singleBand.top <= 26 + 5 * 50 && singleBand.bottom >= 26 + 6 * 50);
  }
  const shiftedMany = computeDirtyBand(
    baseBlocks,
    baseBlocks.map((b, i) => (i >= 2 ? { ...b, paintKey: `shift:${i}` } : b)),
    26,
    1050,
  );
  assert.deepEqual(shiftedMany, { kind: "full" });

  // 2. Verify exact _stats cache reuse on 100-line & 500-line fixed-seed synthetic scores
  for (const tier of [100, 500]) {
    const probe = makeProbeCanvas();
    const score = makeFixedSeedBenchmarkScore(tier);
    const opts = { voicings: BENCH_VOICINGS, mode: "first-diagram" as const, overview: true, columnMode: 0 };
    const initial = layoutScore(probe.canvas, score, opts);
    assert.equal((initial._stats?.lyricHits ?? 0) + (initial._stats?.lyricMisses ?? 0), tier);
    assert.ok((initial._stats?.lyricMisses ?? 0) >= Math.floor(tier * 0.9));
    const edited: Score = {
      ...score,
      Lines: score.Lines.map((line, i) => (i === tier - 1 ? { ...line, Text: `${line.Text}改` } : line)),
    };
    const inc = assertExactEquivalence(`B2 ${tier}L tail edit`, probe.canvas, edited, opts, initial);
    assert.ok(inc._stats && inc._stats.lyricHits >= tier - 1, `expected >= ${tier - 1} lyric cache hits, got ${inc._stats?.lyricHits}`);
    assert.equal(inc._stats?.lyricMisses, 1, "single tail lyric edit must only relayout 1 line");
    assert.equal(inc._stats?.tabMisses, 0, "tail lyric edit must reuse 100% of TAB sections");
  }
}

function testC2DensityWrappingPaginationAndPrintParity() {
  const probe = makeProbeCanvas();
  const c2Score: Score = {
    Title: "C2 排版与分页合成样谱",
    Artist: "弦笺验收",
    Bpm: 96,
    OriginalKey: "C",
    SelectedKey: "C",
    Capo: "0",
    ShowTabSections: true,
    ChordDisplayMode: "first-diagram",
    ShowChordGuide: true,
    ColumnMode: 0,
    Lines: [
      { PartTitle: "主歌 A", Text: "短句一", AltLyrics: [], Chords: [{ Name: "C", Position: 0, BeforeChar: false }] },
      { Text: "短句二", AltLyrics: [], Chords: [{ Name: "G", Position: 0, BeforeChar: false }] },
      {
        Text: "这是一句非常长非常长的中文歌词用来验证密集和弦与自动换行在单栏双栏和手机窄屏重排下的对齐与无遮挡表现",
        AltLyrics: [],
        Chords: [
          { Name: "C", Position: 0, BeforeChar: false },
          { Name: "G", Position: 2, BeforeChar: false },
          { Name: "Am", Position: 4, BeforeChar: false },
          { Name: "Em", Position: 6, BeforeChar: false },
          { Name: "F", Position: 8, BeforeChar: false },
          { Name: "Dm", Position: 10, BeforeChar: false },
          { Name: "G", Position: 45, BeforeChar: false },
        ],
      },
      // Dual same-char chords (BeforeChar=true + BeforeChar=false) + end-of-line diagram
      {
        Text: "同字前后双和弦与行尾指法图",
        AltLyrics: [],
        Chords: [
          { Name: "Cmaj7", Position: 0, BeforeChar: true },
          { Name: "G", Position: 0, BeforeChar: false },
          { Name: "F", Position: 13, BeforeChar: false },
        ],
      },
      // Stacked multi-verse AltLyrics + RepeatCount
      {
        PartTitle: "副歌",
        RepeatCount: 2,
        Text: "第一遍副歌歌词带着和弦走过长夜",
        AltLyrics: ["第二遍副歌歌词对齐主歌节拍与停顿", "第三遍副歌叠行验证多段对齐"],
        Chords: [
          { Name: "Am", Position: 0, BeforeChar: false },
          { Name: "F", Position: 6, BeforeChar: false },
          { Name: "C", Position: 12, BeforeChar: false },
        ],
      },
      // Manual blank line boundary
      { Text: "", AltLyrics: [], Chords: [] },
      { Text: "空行之后的新句", AltLyrics: [], Chords: [{ Name: "G", Position: 0, BeforeChar: false }] },
    ],
    TabSections: [
      {
        Title: "跨行连奏间奏",
        Kind: "Interlude",
        InsertAfterLineIndex: 3,
        TimeSignature: "4/4",
        ColumnsPerBar: 8,
        Bars: Array.from({ length: 6 }, (_, b) => ({
          ColumnCount: 8,
          Notes: [
            { Column: 0, StringIndex: 0, Fret: "7", LinkToNext: b < 5 ? "Tie" : "None" },
            { Column: 6, StringIndex: 0, Fret: "7", LinkToNext: b < 5 ? "HammerOn" : "None" },
          ],
          ColumnMetas: [],
          ChordMarks: [{ Column: 0, Text: b % 2 === 0 ? "Am" : "G" }],
        })),
      },
    ],
  };
  const voicings: Voicings = {
    ...MOCK_VOICINGS,
    Cmaj7: [{ id: "cmaj7-open", frets: [null, 3, 2, 0, 0, 0], fingers: [0, 3, 2, 0, 0, 0] }],
  };

  // 1. Check density, wrapping, non-overlapping chords, right-edge containment & dual same-char alignment across modes.
  const variants: Array<{ label: string; opts: NonNullable<Parameters<typeof layoutScore>[2]> }> = [
    { label: "auto-packed", opts: { voicings, mode: "first-diagram", overview: true, columnMode: 0 } },
    { label: "single-col", opts: { voicings, mode: "first-diagram", overview: true, columnMode: 1 } },
    { label: "two-col", opts: { voicings, mode: "first-diagram", overview: true, columnMode: 2 } },
    { label: "narrow-390", opts: { voicings, mode: "first-diagram", overview: true, columnMode: 1, screenWidth: 390 } },
    { label: "narrow-480", opts: { voicings, mode: "diagram", overview: true, columnMode: 1, screenWidth: 480 } },
  ];
  for (const { label, opts } of variants) {
    const lay = layoutScore(probe.canvas, c2Score, opts);
    const rows = scoreEditRows(lay, undefined, false);
    assert.ok(rows.length >= c2Score.Lines.length, `${label}: every lyric line must have editable rows`);
    for (const row of rows) {
      // Group primary boxes (non-caption, i.e. largest height per chord index) and verify zero horizontal overlap.
      const primaryByIdx = new Map<number, (typeof row.chords)[number]>();
      for (const box of row.chords) {
        const cur = primaryByIdx.get(box.index);
        if (!cur || box.heightPx > cur.heightPx) primaryByIdx.set(box.index, box);
      }
      const ordered = [...primaryByIdx.values()].sort((a, b) => a.x - b.x);
      for (let i = 1; i < ordered.length; i += 1) {
        const prev = ordered[i - 1];
        const next = ordered[i];
        assert.ok(
          prev.x + prev.width <= next.x + 0.35,
          `${label} line ${row.line}: chord boxes overlap (${prev.x}+${prev.width} > ${next.x})`,
        );
      }
      for (const box of ordered) {
        assert.ok(box.x >= 0 && box.x + box.width <= 100.5, `${label} line ${row.line}: chord box overflows paper`);
      }
    }
    // Dual same-char line (line 3): BeforeChar=true Cmaj7 must sit to the left of char 0, and BeforeChar=false G near char 0.
    const dualRow = rows.find((r) => r.line === 3);
    assert.ok(dualRow && dualRow.slots.length > 0, `${label}: dual same-char row present`);
    const slot0 = dualRow.slots[0];
    const gBox = dualRow.chords.find((c) => c.index === 1);
    const cmaj7Box = dualRow.chords.find((c) => c.index === 0);
    assert.ok(cmaj7Box && gBox, `${label}: both dual chords present`);
    assert.ok(cmaj7Box.x + cmaj7Box.width <= gBox.x + 0.35, `${label}: dual chords must not overlap`);
    const slot0Center = slot0.x + slot0.width / 2;
    const gCenter = gBox.x + gBox.width / 2;
    assert.ok(Math.abs(gCenter - slot0Center) < 12, `${label}: on-char chord G drifted from char 0 (${gCenter} vs ${slot0Center})`);
  }

  // 2. Orphan PartTitle protection in A4 pagination (heading-only line placed right before page boundary)
  // Find exact filler line count where heading-only line would land at bottom of page 1 without keepWithNext.
  const headingIndex = 18;
  const orphanScore: Score = {
    Title: "C2 孤立段标题分页测试",
    SelectedKey: "C",
    ShowChordGuide: false,
    ColumnMode: 1,
    TabSections: [],
    Lines: [
      ...Array.from({ length: headingIndex }, (_, i) => ({
        Text: `铺垫测试句 ${i + 1} 用于推到页尾边界`,
        AltLyrics: [],
        Chords: [{ Name: "C", Position: 0, BeforeChar: false }],
      })),
      { PartTitle: "副歌（不可孤立）", Text: "", AltLyrics: [], Chords: [] },
      {
        Text: "副歌第一句紧跟段标题且带叠行",
        AltLyrics: ["副歌第二遍叠行"],
        Chords: [{ Name: "G", Position: 0, BeforeChar: false }],
      },
      { Text: "副歌第二句", AltLyrics: [], Chords: [{ Name: "Am", Position: 0, BeforeChar: false }] },
    ],
  };
  for (let fill = 12; fill <= 22; fill += 1) {
    const testScore: Score = {
      ...orphanScore,
      Lines: [
        ...orphanScore.Lines.slice(0, fill),
        ...orphanScore.Lines.slice(headingIndex),
      ],
    };
    const lay = layoutScore(probe.canvas, testScore, { voicings, mode: "name", overview: false, columnMode: 1 });
    for (let p = 0; p < lay.pages.length - 1; p += 1) {
      const lastBlock = lay.pages[p].at(-1);
      assert.notEqual(
        lastBlock?.lineIndex,
        fill,
        `fill=${fill}: heading-only PartTitle line must never be stranded at bottom of page ${p + 1}`,
      );
    }
    // Check heading-only line & its following stacked verse land on the SAME page!
    const headingPage = lay.pages.findIndex((pg) => pg.some((b) => b.lineIndex === fill));
    const lyricPage = lay.pages.findIndex((pg) => pg.some((b) => b.lineIndex === fill + 1));
    assert.equal(headingPage, lyricPage, `fill=${fill}: heading-only PartTitle must stay on same page as following lyric`);
  }

  // 3. Cross-row TAB string-0 incoming link draws incoming caption and preserves row height headroom.
  const tabLay = layoutScore(probe.canvas, c2Score, { voicings, mode: "name", overview: false, columnMode: 1 });
  const tabOps = recordPaintStream(tabLay);
  assert.ok(tabOps.some((op) => op.includes("ft:H›") || op.includes("ft:›H")), "cross-row HammerOn must emit edge indicator");

  // 4. Narrow reflow must NEVER alter printLayout pagination!
  const printBefore = layoutScore(probe.canvas, c2Score, { voicings, mode: "first-diagram", overview: true, columnMode: 0 });
  const narrow = layoutScore(probe.canvas, c2Score, { voicings, mode: "first-diagram", overview: true, columnMode: 1, screenWidth: 390 });
  const printAfter = layoutScore(probe.canvas, c2Score, { voicings, mode: "first-diagram", overview: true, columnMode: 0 });
  assert.equal(narrow.isReflow, true);
  assert.equal(printBefore.isReflow, false);
  assert.equal(printBefore.pages.length, printAfter.pages.length);
  assert.deepEqual(recordPaintStream(printBefore, 0), recordPaintStream(printAfter, 0));
}

testIncrementalLayoutEquivalenceAndInvalidation();
testB2WidthCacheAndDirtyBandRepaint();
testC2DensityWrappingPaginationAndPrintParity();
testOfflineFirstUseAndLazyEntryAudit();
void testLazyModuleRetryAndRecovery().then(() => {
  if (process.env.STRINGNOTE_LAYOUT_BENCH === "1") {
    runBenchSuite(60);
    runBenchSuite(1000);
  }
  console.log("LAYOUT_PERF_AND_LAZY_RETRY_P14_PASS");
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
