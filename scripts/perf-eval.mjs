/**
 * B8 Performance & Resource Regression Evaluator.
 *
 * Separates deterministic structural/resource invariants (safe for CI without
 * wall-clock flakiness) from environment-dependent latency comparisons (advisory
 * by default; `--strict-perf` turns latency regressions into errors).
 */

export const DEFAULT_PERF_INVARIANTS = Object.freeze({
  minIncrementalLineReuseRatio: 0.95,
  maxPlaybackUnrelatedCommits: 0,
  maxTypingUnrelatedCommits: 0,
  maxSearchCallsPerSongSwitch: 0,
  maxBackingIpcPerSecond: 8,
  maxTabPreviewIpcPerSecond: 18,
  maxLeakedAudioContexts: 0,
  maxLeakedIntervals: 0,
  maxLeakedListeners: 0,
  maxCanvasNodesAfterSettle: 3,
  maxHeapGrowthRatioRound2: 0.25,
  maxHeapGrowthBytesFloor: 4 * 1024 * 1024,
  latencyRegressionFactor: 1.5,
  latencyMinDeltaMs: 10,
});

function missingEvidence(report) {
  const missing = [];
  const requireValue = (key, valid) => { if (!valid) missing.push(key); };
  const positive = n => Number.isFinite(n) && n > 0;
  const nonnegative = n => Number.isFinite(n) && n >= 0;
  const fiveRuns = v => Array.isArray(v?.runsMs) && v.runsMs.length >= 5 && v.runsMs.every(positive);
  const b1 = report?.b1;
  for (const op of ["lyricTyping", "chordInsert", "songSwitch"]) {
    const sample = b1?.[op];
    requireValue("b1." + op, sample?.timing?.count === 30 && positive(sample.timing.p95Ms));
  }
  requireValue("b1.lyricTyping.commits", positive(b1?.lyricTyping?.commits?.PaperEditor?.updates));
  requireValue("b1.chordInsert.ipc", b1?.chordInsert?.ipc?.edit_chord === 30);
  requireValue("b1.songSwitch.search", nonnegative(b1?.songSwitch?.searchLibraryCallsPerSwitch));
  requireValue("b1.playbackFollow", positive(b1?.playbackFollow?.frameTiming?.count)
    && positive(b1.playbackFollow.commits?.BackingProgress?.updates));
  for (const tier of ["100lines", "500lines", "1000lines"]) {
    requireValue("b2.cold." + tier, fiveRuns(report?.b2?.coldFirstOpen?.[tier]));
    for (const op of ["editFirstLine", "editLastLine", "insertChordMid", "reflowNarrow390"]) {
      const stat = report?.b2?.incrementalEdits?.[tier]?.[op];
      requireValue("b2." + tier + "." + op, typeof stat?.equivalent === "boolean"
        && nonnegative(stat.cacheHitRatio) && stat.cacheHitRatio <= 1 && stat.timing?.count === 30);
    }
  }
  for (const key of ["backingIpcPerSec", "tabPreviewIpcPerSec"]) requireValue("b3." + key, positive(report?.b3?.[key]));
  requireValue("b5.chunks", Array.isArray(report?.b5?.leakedOptionalChunks));
  for (const key of ["startupEmpty", "startupPopulated", "startupTray"]) requireValue("b5." + key, fiveRuns(report?.b5?.[key]));
  for (const key of ["leakedAudioContexts", "leakedIntervals", "leakedListeners", "canvasNodesAfterSettle"]) {
    requireValue("b7." + key, nonnegative(report?.b7?.[key]));
  }
  for (const round of ["round1", "round2"]) {
    requireValue("b7." + round, report?.b7?.[round]?.completedSwitches === 100 && positive(report.b7[round + "HeapBytes"]));
  }
  return missing;
}

export function evaluatePerfReport(report, { baseline = null, invariants = DEFAULT_PERF_INVARIANTS } = {}) {
  const structuralFailures = [];
  const latencyWarnings = [];
  const missing = missingEvidence(report);
  for (const key of Object.keys(baseline?.latencies ?? {})) {
    if (!Number.isFinite(report?.latencies?.[key])) missing.push("latencies." + key);
  }
  if (missing.length) {
    for (const key of missing) structuralFailures.push({ id: "missing:" + key, area: "B8", detail: "Missing or invalid evidence: " + key });
    return { passed: false, structuralFailures, latencyWarnings };
  }

  // 1. B2 Incremental layout cache reuse check
  if (report.b2?.incrementalEdits) {
    for (const [tier, editStats] of Object.entries(report.b2.incrementalEdits)) {
      for (const [opName, stat] of Object.entries(editStats)) {
        if (typeof stat.cacheHitRatio === "number" && stat.cacheHitRatio < invariants.minIncrementalLineReuseRatio) {
          structuralFailures.push({
            id: `b2-cache-reuse:${tier}:${opName}`,
            area: "B2",
            detail: `Incremental layout reuse fell to ${(stat.cacheHitRatio * 100).toFixed(1)}% (< ${(invariants.minIncrementalLineReuseRatio * 100).toFixed(0)}%) on ${tier} ${opName}`,
            actual: stat.cacheHitRatio,
            limit: invariants.minIncrementalLineReuseRatio,
          });
        }
        if (stat.equivalent === false) {
          structuralFailures.push({
            id: `b2-equivalence:${tier}:${opName}`,
            area: "B2",
            detail: `Incremental layout diverged from full layout on ${tier} ${opName}`,
            actual: false,
            limit: true,
          });
        }
      }
    }
  }

  // 2. B1/B4 Unrelated React commits during steady playback & inline typing
  const playbackCommits = report.b1?.playbackFollow?.commits;
  if (playbackCommits) {
    for (const comp of ["App", "LibrarySidebar", "ScorePaperStage", "PaperHitLayer", "PracticeDock"]) {
      const updates = playbackCommits[comp]?.updates ?? 0;
      if (updates > invariants.maxPlaybackUnrelatedCommits) {
        structuralFailures.push({
          id: `b1-playback-commits:${comp}`,
          area: "B1",
          detail: `Component '${comp}' committed ${updates} updates during steady playback (limit ${invariants.maxPlaybackUnrelatedCommits})`,
          actual: updates,
          limit: invariants.maxPlaybackUnrelatedCommits,
        });
      }
    }
  }

  const typingCommits = report.b1?.lyricTyping?.commits;
  if (typingCommits) {
    for (const comp of ["LibrarySidebar", "PracticeDock", "PaperHitLayer"]) {
      const updates = typingCommits[comp]?.updates ?? 0;
      if (updates > invariants.maxTypingUnrelatedCommits) {
        structuralFailures.push({
          id: `b1-typing-commits:${comp}`,
          area: "B1",
          detail: `Component '${comp}' committed ${updates} updates during lyric typing (limit ${invariants.maxTypingUnrelatedCommits})`,
          actual: updates,
          limit: invariants.maxTypingUnrelatedCommits,
        });
      }
    }
  }

  // 3. B4/B6 Redundant library search IPC during song switch
  const switchSearchCalls = report.b1?.songSwitch?.searchLibraryCallsPerSwitch;
  if (typeof switchSearchCalls === "number" && switchSearchCalls > invariants.maxSearchCallsPerSongSwitch) {
    structuralFailures.push({
      id: "b4-switch-redundant-search",
      area: "B4/B6",
      detail: `Song switch triggered ${switchSearchCalls.toFixed(2)} search_library IPC calls per switch (limit ${invariants.maxSearchCallsPerSongSwitch})`,
      actual: switchSearchCalls,
      limit: invariants.maxSearchCallsPerSongSwitch,
    });
  }

  // 4. B3 Audio polling IPC rate budget
  if (typeof report.b3?.backingIpcPerSec === "number" && report.b3.backingIpcPerSec > invariants.maxBackingIpcPerSecond) {
    structuralFailures.push({
      id: "b3-backing-ipc-rate",
      area: "B3",
      detail: `Backing playback issued ${report.b3.backingIpcPerSec.toFixed(1)} IPC/s (limit ${invariants.maxBackingIpcPerSecond}/s)`,
      actual: report.b3.backingIpcPerSec,
      limit: invariants.maxBackingIpcPerSecond,
    });
  }
  if (typeof report.b3?.tabPreviewIpcPerSec === "number" && report.b3.tabPreviewIpcPerSec > invariants.maxTabPreviewIpcPerSecond) {
    structuralFailures.push({
      id: "b3-tab-preview-ipc-rate",
      area: "B3",
      detail: `Tab preview playhead issued ${report.b3.tabPreviewIpcPerSec.toFixed(1)} IPC/s (limit ${invariants.maxTabPreviewIpcPerSecond}/s)`,
      actual: report.b3.tabPreviewIpcPerSec,
      limit: invariants.maxTabPreviewIpcPerSecond,
    });
  }

  // 5. B5 Cold entry lazy chunk isolation
  if (Array.isArray(report.b5?.leakedOptionalChunks) && report.b5.leakedOptionalChunks.length > 0) {
    structuralFailures.push({
      id: "b5-eager-optional-chunk",
      area: "B5",
      detail: `Optional chunks leaked into cold entry graph: ${report.b5.leakedOptionalChunks.join(", ")}`,
      actual: report.b5.leakedOptionalChunks,
      limit: [],
    });
  }

  // 6. B6 SQLite query plan regression check
  if (Array.isArray(report.b6?.planRegressions) && report.b6.planRegressions.length > 0) {
    for (const reg of report.b6.planRegressions) {
      structuralFailures.push({
        id: `b6-query-plan:${reg.query}`,
        area: "B6",
        detail: `SQLite query '${reg.query}' regressed to inefficient plan: ${reg.plan}`,
        actual: reg.plan,
        limit: reg.expected,
      });
    }
  }

  // 7. B7 Resource & heap leak checks after settle
  const b7 = report.b7;
  if (b7) {
    if (typeof b7.leakedAudioContexts === "number" && b7.leakedAudioContexts > invariants.maxLeakedAudioContexts) {
      structuralFailures.push({
        id: "b7-audio-context-leak",
        area: "B7",
        detail: `Leaked ${b7.leakedAudioContexts} unclosed AudioContext instances after settle`,
        actual: b7.leakedAudioContexts,
        limit: invariants.maxLeakedAudioContexts,
      });
    }
    if (typeof b7.leakedIntervals === "number" && b7.leakedIntervals > invariants.maxLeakedIntervals) {
      structuralFailures.push({
        id: "b7-interval-leak",
        area: "B7",
        detail: `Leaked ${b7.leakedIntervals} active setInterval timers after settle`,
        actual: b7.leakedIntervals,
        limit: invariants.maxLeakedIntervals,
      });
    }
    if (typeof b7.leakedListeners === "number" && b7.leakedListeners > invariants.maxLeakedListeners) {
      structuralFailures.push({
        id: "b7-listener-leak",
        area: "B7",
        detail: `Leaked ${b7.leakedListeners} window/document event listeners between Round 1 and Round 2`,
        actual: b7.leakedListeners,
        limit: invariants.maxLeakedListeners,
      });
    }
    if (typeof b7.canvasNodesAfterSettle === "number" && b7.canvasNodesAfterSettle > invariants.maxCanvasNodesAfterSettle) {
      structuralFailures.push({
        id: "b7-canvas-nodes",
        area: "B7",
        detail: `Active <canvas> nodes grew to ${b7.canvasNodesAfterSettle} (limit ${invariants.maxCanvasNodesAfterSettle})`,
        actual: b7.canvasNodesAfterSettle,
        limit: invariants.maxCanvasNodesAfterSettle,
      });
    }
    if (typeof b7.round1HeapBytes === "number" && typeof b7.round2HeapBytes === "number" && b7.round1HeapBytes > 0) {
      const growthBytes = b7.round2HeapBytes - b7.round1HeapBytes;
      const growthRatio = growthBytes / b7.round1HeapBytes;
      if (growthBytes > invariants.maxHeapGrowthBytesFloor && growthRatio > invariants.maxHeapGrowthRatioRound2) {
        structuralFailures.push({
          id: "b7-heap-growth",
          area: "B7",
          detail: `Round-2 settled JS heap grew by ${(growthBytes / (1024 * 1024)).toFixed(2)} MiB (+${(growthRatio * 100).toFixed(1)}%) over Round-1`,
          actual: growthBytes,
          limit: invariants.maxHeapGrowthBytesFloor,
        });
      }
    }
  }

  // 8. Advisory latency comparison against calibrated baseline (if provided)
  if (baseline?.latencies && report.latencies) {
    for (const [metric, baseMs] of Object.entries(baseline.latencies)) {
      const currentMs = report.latencies[metric];
      if (typeof baseMs !== "number" || typeof currentMs !== "number") continue;
      const delta = currentMs - baseMs;
      if (delta >= invariants.latencyMinDeltaMs && currentMs > baseMs * invariants.latencyRegressionFactor) {
        latencyWarnings.push({
          id: `latency:${metric}`,
          metric,
          baselineMs: baseMs,
          actualMs: currentMs,
          detail: `Latency '${metric}' regressed from ${baseMs.toFixed(1)}ms -> ${currentMs.toFixed(1)}ms`,
        });
      }
    }
  }

  return {
    passed: structuralFailures.length === 0,
    structuralFailures,
    latencyWarnings,
  };
}
