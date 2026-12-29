import {
  drawScore,
  layoutScore,
  scoreEditRows,
  type Score,
  type ScoreLayout,
} from "../src/score";
import {
  BENCH_VOICINGS,
  makeFixedSeedBenchmarkScore,
  summarizeDistribution,
} from "./perf-fixtures";

function instrumentCanvasContext(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2d context unavailable");
  let measureTextCalls = 0;
  const origMeasure = ctx.measureText.bind(ctx);
  ctx.measureText = ((text: string) => {
    measureTextCalls += 1;
    return origMeasure(text);
  }) as typeof ctx.measureText;
  return {
    reset() {
      measureTextCalls = 0;
    },
    getCalls() {
      return measureTextCalls;
    },
  };
}

function layoutSignature(layout: ScoreLayout) {
  return {
    paperWidth: layout.paperWidth,
    continuousHeight: Math.round(layout.continuousHeight * 100) / 100,
    blockCount: layout.blocks.length,
    pageCount: layout.pages.length,
    pageHeights: layout.pages.map((p) => p.map((b) => Math.round(b.height * 100) / 100)),
    editRowCount: scoreEditRows(layout, 0, true).length,
  };
}

function runEditScenario(
  measureCanvas: HTMLCanvasElement,
  probe: ReturnType<typeof instrumentCanvasContext>,
  base: Score,
  baseOpts: NonNullable<Parameters<typeof layoutScore>[2]>,
  makeNext: (iter: number) => { score: Score; opts: NonNullable<Parameters<typeof layoutScore>[2]> },
  iterations = 30,
) {
  let prev = layoutScore(measureCanvas, base, baseOpts);
  const fullCallsProbe = (() => {
    probe.reset();
    layoutScore(measureCanvas, makeNext(0).score, makeNext(0).opts);
    return probe.getCalls();
  })();

  // Warmup 3 iterations
  for (let w = 0; w < 3; w += 1) {
    const { score, opts } = makeNext(w);
    prev = layoutScore(measureCanvas, score, opts, prev);
  }

  const times: number[] = [];
  let lastMeasureCalls = 0;
  let lastStats = { lyricHits: 0, lyricMisses: 0, tabHits: 0, tabMisses: 0 };
  let equivalent = true;
  for (let iter = 0; iter < iterations; iter += 1) {
    const { score, opts } = makeNext(iter + 3);
    probe.reset();
    const t0 = performance.now();
    const inc = layoutScore(measureCanvas, score, opts, prev);
    times.push(performance.now() - t0);
    lastMeasureCalls = probe.getCalls();
    if (inc._stats) lastStats = inc._stats;
    const full = layoutScore(measureCanvas, score, opts);
    equivalent &&= JSON.stringify(layoutSignature(inc)) === JSON.stringify(layoutSignature(full));
    prev = inc;
  }

  const totalLines = lastStats.lyricHits + lastStats.lyricMisses;
  const reuseRatio = totalLines > 0 ? lastStats.lyricHits / totalLines : 1;
  return {
    timing: summarizeDistribution(times),
    measureTextCalls: lastMeasureCalls,
    fullMeasureTextCalls: fullCallsProbe,
    lyricCacheHits: lastStats.lyricHits,
    lyricCacheMisses: lastStats.lyricMisses,
    tabCacheHits: lastStats.tabHits,
    tabCacheMisses: lastStats.tabMisses,
    cacheHitRatio: Number(reuseRatio.toFixed(4)),
    equivalent,
  };
}

export async function runBrowserLayoutBenchmark() {
  if (document.fonts?.ready) {
    await document.fonts.ready;
  }
  const tiers = [100, 500, 1000] as const;
  const coldFirstOpen: Record<string, unknown> = {};
  const incrementalEdits: Record<string, Record<string, unknown>> = {};

  for (const lineCount of tiers) {
    const score = makeFixedSeedBenchmarkScore(lineCount);
    const baseOpts = {
      voicings: BENCH_VOICINGS,
      mode: "first-diagram" as const,
      overview: true,
      columnMode: 0,
    };

    // 5 independent cold runs (fresh canvas per run, no previous layout cache)
    const coldRuns: number[] = [];
    const drawRuns: number[] = [];
    let coldMeasureCalls = 0;
    let pageCount = 0;
    let continuousHeight = 0;
    let canvasPixels = 0;
    for (let run = 0; run < 5; run += 1) {
      const c = document.createElement("canvas");
      const probe = instrumentCanvasContext(c);
      const t0 = performance.now();
      const layout = layoutScore(c, score, baseOpts);
      const layoutMs = performance.now() - t0;
      coldRuns.push(Number(layoutMs.toFixed(3)));
      coldMeasureCalls = probe.getCalls();
      pageCount = layout.pages.length;
      continuousHeight = Math.round(layout.continuousHeight);

      const paintCanvas = document.createElement("canvas");
      const targetPage = layout.fitsPng ? undefined : 0;
      const d0 = performance.now();
      drawScore(paintCanvas, layout, targetPage);
      drawRuns.push(Number((performance.now() - d0).toFixed(3)));
      canvasPixels = paintCanvas.width * paintCanvas.height;
    }

    const sortedCold = [...coldRuns].sort((a, b) => a - b);
    const sortedDraw = [...drawRuns].sort((a, b) => a - b);
    coldFirstOpen[`${lineCount}lines`] = {
      runsMs: coldRuns,
      medianMs: sortedCold[Math.floor(sortedCold.length / 2)],
      drawRunsMs: drawRuns,
      drawMedianMs: sortedDraw[Math.floor(sortedDraw.length / 2)],
      measureTextCalls: coldMeasureCalls,
      pageCount,
      continuousHeight,
      canvasPixels,
    };

    // 30 warmed incremental edit scenarios
    const measureCanvas = document.createElement("canvas");
    const probe = instrumentCanvasContext(measureCanvas);
    const iters = 30;
    incrementalEdits[`${lineCount}lines`] = {
      editFirstLine: runEditScenario(
        measureCanvas,
        probe,
        score,
        baseOpts,
        (i) => ({
          score: {
            ...score,
            Lines: score.Lines.map((line, idx) => idx === 0 ? { ...line, Text: `${line.Text}字${i}` } : line),
          },
          opts: baseOpts,
        }),
        iters,
      ),
      editLastLine: runEditScenario(
        measureCanvas,
        probe,
        score,
        baseOpts,
        (i) => ({
          score: {
            ...score,
            Lines: score.Lines.map((line, idx) => idx === score.Lines.length - 1 ? { ...line, Text: `${line.Text}尾${i}` } : line),
          },
          opts: baseOpts,
        }),
        iters,
      ),
      insertChordMid: runEditScenario(
        measureCanvas,
        probe,
        score,
        baseOpts,
        (i) => ({
          score: {
            ...score,
            Lines: score.Lines.map((line, idx) => idx === Math.floor(lineCount / 2)
              ? { ...line, Chords: [...line.Chords, { Name: i % 2 === 0 ? "Dm" : "Em", Position: 3, BeforeChar: false }] }
              : line),
          },
          opts: baseOpts,
        }),
        iters,
      ),
      reflowNarrow390: runEditScenario(
        measureCanvas,
        probe,
        score,
        { ...baseOpts, columnMode: 1, screenWidth: 390 },
        (i) => ({
          score: {
            ...score,
            Lines: score.Lines.map((line, idx) => idx === 2 ? { ...line, Text: `${line.Text}窄${i}` } : line),
          },
          opts: { ...baseOpts, columnMode: 1, screenWidth: 390 },
        }),
        iters,
      ),
    };
  }

  return { coldFirstOpen, incrementalEdits };
}
