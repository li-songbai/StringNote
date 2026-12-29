/**
 * B8 Opt-in Performance & Resource Telemetry (DEFAULT OFF).
 *
 * Privacy & overhead guarantees:
 * - Zero overhead in normal production usage: disabled unless
 *   `globalThis.__XIANPU_PERF_ENABLED__ === true`.
 * - Never records lyrics, audio bytes, song titles, or user filesystem paths —
 *   only component IDs, command names, numeric counts, and durations.
 */

export interface PerfCommitBucket {
  commits: number;
  mounts: number;
  updates: number;
  totalActualMs: number;
  maxActualMs: number;
}

export interface PerfLayoutSample {
  mode: "print" | "screen";
  lineCount: number;
  tabCount: number;
  pageCount: number;
  continuousHeight: number;
  lyricCacheHits: number;
  lyricCacheMisses: number;
  tabCacheHits: number;
  tabCacheMisses: number;
  measureTextCalls: number;
  measureCacheHits: number;
  durationMs: number;
}

export interface PerfSnapshot {
  enabled: boolean;
  commits: Record<string, PerfCommitBucket>;
  layouts: PerfLayoutSample[];
  ipcCounts: Record<string, number>;
  audioStages: Record<string, { count: number; totalMs: number; maxMs: number }>;
  startupMarks: Record<string, number>;
}

interface PerfRuntimeState {
  commits: Record<string, PerfCommitBucket>;
  layouts: PerfLayoutSample[];
  ipcCounts: Record<string, number>;
  audioStages: Record<string, { count: number; totalMs: number; maxMs: number }>;
  startupMarks: Record<string, number>;
}

declare global {
  var __XIANPU_PERF_ENABLED__: boolean | undefined;
  var __XIANPU_PERF_API__: {
    snapshot: () => PerfSnapshot;
    reset: () => void;
  } | undefined;
}

const MAX_LAYOUT_SAMPLES = 256;

const state: PerfRuntimeState = {
  commits: {},
  layouts: [],
  ipcCounts: {},
  audioStages: {},
  startupMarks: {},
};

export function isPerfTracingEnabled(): boolean {
  return globalThis.__XIANPU_PERF_ENABLED__ === true;
}

export function resetPerfTelemetry(): void {
  state.commits = {};
  state.layouts = [];
  state.ipcCounts = {};
  state.audioStages = {};
  state.startupMarks = {};
}

export function recordPerfCommit(
  id: string,
  phase: "mount" | "update" | "nested-update",
  actualDuration: number,
): void {
  if (!isPerfTracingEnabled()) return;
  let bucket = state.commits[id];
  if (!bucket) {
    bucket = { commits: 0, mounts: 0, updates: 0, totalActualMs: 0, maxActualMs: 0 };
    state.commits[id] = bucket;
  }
  bucket.commits += 1;
  if (phase === "mount") bucket.mounts += 1;
  else bucket.updates += 1;
  bucket.totalActualMs += actualDuration;
  if (actualDuration > bucket.maxActualMs) bucket.maxActualMs = actualDuration;
}

export function recordPerfLayout(sample: PerfLayoutSample): void {
  if (!isPerfTracingEnabled()) return;
  if (state.layouts.length >= MAX_LAYOUT_SAMPLES) state.layouts.shift();
  state.layouts.push(sample);
}

export function recordPerfIpc(command: string): void {
  if (!isPerfTracingEnabled()) return;
  state.ipcCounts[command] = (state.ipcCounts[command] ?? 0) + 1;
}

export function recordPerfAudioStage(stage: string, durationMs: number): void {
  if (!isPerfTracingEnabled()) return;
  let bucket = state.audioStages[stage];
  if (!bucket) {
    bucket = { count: 0, totalMs: 0, maxMs: 0 };
    state.audioStages[stage] = bucket;
  }
  bucket.count += 1;
  bucket.totalMs += durationMs;
  if (durationMs > bucket.maxMs) bucket.maxMs = durationMs;
}

export function markPerfStartup(phase: string): void {
  if (!isPerfTracingEnabled()) return;
  if (state.startupMarks[phase] === undefined) {
    state.startupMarks[phase] = typeof performance !== "undefined" ? performance.now() : Date.now();
  }
}

export function getPerfSnapshot(): PerfSnapshot {
  return {
    enabled: isPerfTracingEnabled(),
    commits: structuredClone(state.commits),
    layouts: state.layouts.slice(),
    ipcCounts: { ...state.ipcCounts },
    audioStages: structuredClone(state.audioStages),
    startupMarks: { ...state.startupMarks },
  };
}

if (typeof globalThis !== "undefined") {
  globalThis.__XIANPU_PERF_API__ = {
    snapshot: getPerfSnapshot,
    reset: resetPerfTelemetry,
  };
}
