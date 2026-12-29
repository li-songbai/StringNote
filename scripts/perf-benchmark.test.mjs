import test from "node:test";
import assert from "node:assert/strict";
import { evaluatePerfReport } from "./perf-eval.mjs";

function makeCleanReport() {
  const timing = { count: 30, p95Ms: 20 };
  const fiveRuns = { runsMs: [10, 10, 10, 10, 10] };
  const tiers = ["100lines", "500lines", "1000lines"];
  return {
    b1: {
      playbackFollow: {
        frameTiming: { count: 120 },
        commits: {
          BackingProgress: { updates: 100 },
          App: { commits: 0, mounts: 0, updates: 0 },
          LibrarySidebar: { commits: 0, mounts: 0, updates: 0 },
          ScorePaperStage: { commits: 0, mounts: 0, updates: 0 },
          PaperHitLayer: { commits: 0, mounts: 0, updates: 0 },
          PracticeDock: { commits: 0, mounts: 0, updates: 0 },
          BackingProgress: { commits: 60, mounts: 0, updates: 60 },
        },
      },
      lyricTyping: {
        timing,
        commits: {
          PaperEditor: { updates: 30 },
          LibrarySidebar: { commits: 0, mounts: 0, updates: 0 },
          PracticeDock: { commits: 0, mounts: 0, updates: 0 },
          PaperHitLayer: { commits: 0, mounts: 0, updates: 0 },
        },
      },
      chordInsert: { timing, ipc: { edit_chord: 30 } },
      songSwitch: {
        timing,
        searchLibraryCallsPerSwitch: 0,
      },
    },
    b2: {
      coldFirstOpen: Object.fromEntries(tiers.map(tier => [tier, fiveRuns])),
      incrementalEdits: Object.fromEntries(tiers.map(tier => [tier, Object.fromEntries(
        ["editFirstLine", "editLastLine", "insertChordMid", "reflowNarrow390"].map(op =>
          [op, { timing, cacheHitRatio: 0.99, equivalent: true }]),
      )])),
    },
    b3: {
      backingIpcPerSec: 5.0,
      tabPreviewIpcPerSec: 12.0,
    },
    b5: {
      startupEmpty: fiveRuns, startupTray: fiveRuns, startupPopulated: fiveRuns,
      leakedOptionalChunks: [],
    },
    b6: {
      planRegressions: [],
    },
    b7: {
      round1: { completedSwitches: 100 }, round2: { completedSwitches: 100 },
      leakedAudioContexts: 0,
      leakedIntervals: 0,
      leakedListeners: 0,
      canvasNodesAfterSettle: 1,
      round1HeapBytes: 24 * 1024 * 1024,
      round2HeapBytes: 25 * 1024 * 1024,
    },
    latencies: {
      lyricInputP95Ms: 14.2,
      chordInsertP95Ms: 18.5,
      songSwitchP95Ms: 42.0,
      layout500ColdMedianMs: 180.0,
    },
  };
}

test("clean perf report passes all B8 structural and latency checks", () => {
  const report = makeCleanReport();
  const result = evaluatePerfReport(report, {
    baseline: { latencies: { ...report.latencies } },
  });
  assert.equal(result.passed, true);
  assert.deepEqual(result.structuralFailures, []);
  assert.deepEqual(result.latencyWarnings, []);
});

test("missing samples, invalid timings and incomplete switch rounds cannot pass", () => {
  assert.equal(evaluatePerfReport({}).passed, false);
  for (const damage of [
    r => delete r.b1.lyricTyping.commits,
    r => { r.b1.songSwitch.timing.p95Ms = NaN; },
    r => delete r.b2.incrementalEdits["500lines"],
    r => { r.b3.tabPreviewIpcPerSec = 0; },
    r => { r.b7.round2.completedSwitches = 99; },
  ]) {
    const report = makeCleanReport();
    damage(report);
    assert.equal(evaluatePerfReport(report).passed, false);
  }
});

test("detects injected full-relayout regression and equivalence mismatch", () => {
  const report = makeCleanReport();
  Object.assign(report.b2.incrementalEdits["100lines"].editFirstLine, { cacheHitRatio: 0.12, equivalent: false });
  const result = evaluatePerfReport(report);
  assert.equal(result.passed, false);
  const ids = result.structuralFailures.map((f) => f.id);
  assert.ok(ids.includes("b2-cache-reuse:100lines:editFirstLine"));
  assert.ok(ids.includes("b2-equivalence:100lines:editFirstLine"));
});

test("detects injected redundant React commits and redundant switch search IPC", () => {
  const report = makeCleanReport();
  report.b1.playbackFollow.commits.LibrarySidebar.updates = 58;
  report.b1.lyricTyping.commits.PaperHitLayer.updates = 30;
  report.b1.songSwitch.searchLibraryCallsPerSwitch = 1;
  const result = evaluatePerfReport(report);
  assert.equal(result.passed, false);
  const ids = result.structuralFailures.map((f) => f.id);
  assert.ok(ids.includes("b1-playback-commits:LibrarySidebar"));
  assert.ok(ids.includes("b1-typing-commits:PaperHitLayer"));
  assert.ok(ids.includes("b4-switch-redundant-search"));
});

test("detects injected SQLite plan regression, audio IPC storm, lazy chunk leak, and resource leaks", () => {
  const report = makeCleanReport();
  report.b3.tabPreviewIpcPerSec = 29.4;
  report.b5.leakedOptionalChunks = ["vendor-alphatab", "theory-drill-presets"];
  report.b6.planRegressions = [{ query: "emptyRecent", plan: "SCAN songs", expected: "USING INTEGER PRIMARY KEY" }];
  report.b7.leakedAudioContexts = 2;
  report.b7.leakedIntervals = 1;
  report.b7.leakedListeners = 3;
  report.b7.round2HeapBytes = 42 * 1024 * 1024;
  const result = evaluatePerfReport(report, {
    baseline: { latencies: { lyricInputP95Ms: 12.0 } },
  });
  assert.equal(result.passed, false);
  const ids = result.structuralFailures.map((f) => f.id);
  assert.ok(ids.includes("b3-tab-preview-ipc-rate"));
  assert.ok(ids.includes("b5-eager-optional-chunk"));
  assert.ok(ids.includes("b6-query-plan:emptyRecent"));
  assert.ok(ids.includes("b7-audio-context-leak"));
  assert.ok(ids.includes("b7-interval-leak"));
  assert.ok(ids.includes("b7-listener-leak"));
  assert.ok(ids.includes("b7-heap-growth"));
});

test("flags advisory latency regressions without hiding structural pass status", () => {
  const report = makeCleanReport();
  report.latencies.layout500ColdMedianMs = 420.0;
  const result = evaluatePerfReport(report, {
    baseline: { latencies: { layout500ColdMedianMs: 180.0 } },
  });
  assert.equal(result.passed, true);
  assert.equal(result.latencyWarnings.length, 1);
  assert.equal(result.latencyWarnings[0].id, "latency:layout500ColdMedianMs");
});
