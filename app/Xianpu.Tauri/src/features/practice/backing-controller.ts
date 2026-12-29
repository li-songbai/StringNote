import type { BackingPositionResponse } from "@/api/ipc-types";
import type { BackingClockAnchor } from "@/backing-tempo";
import type { AndroidAudioPause, AndroidAudioResumed } from "@/platform/android";
import { volumePercentToGain } from "@/session";
import {
  buildBackingSyncPayload,
  isResumableAndroidPause,
  rememberBackingCue,
  rememberedCueByScore,
  resolvePlaybackStartPosition,
  shouldAcceptAndroidResume,
  shouldAcceptBackingPoll,
  type BackingClockPatch,
  type BackingControllerPorts,
  type BackingControllerSnapshot,
  type BackingStartParams,
} from "./backing-model";

export type {
  BackingClockPatch,
  BackingControllerPorts,
  BackingControllerSnapshot,
  BackingStartParams,
};

export interface BackingController {
  getSnapshot: () => BackingControllerSnapshot;
  subscribe: (listener: () => void) => () => void;
  mountScore: (scoreId: string) => () => void;
  isMounted: () => boolean;
  isChanging: () => boolean;
  getScoreId: () => string;
  getTransportRevision: () => number;
  getPlaybackGeneration: () => number | null;
  getCuedPosition: () => number | null;
  setCuedPosition: (seconds: number | null) => void;
  setIdleCue: (seconds: number, range: [number, number] | null) => void;
  setGuideFirstNote: (firstNote: number | null) => void;
  getAudioAnchor: () => BackingClockAnchor | null;
  setAudioAnchor: (anchor: BackingClockAnchor | null) => void;
  stillCurrent: (operation: number) => boolean;
  requireCurrent: (operation: number) => void;
  runSerialized: (action: (operation: number) => Promise<void>, supersede?: boolean) => Promise<void>;
  claimPlayback: (operation: number, continuePlaying: boolean) => Promise<number>;
  startPlayback: (operation: number, params: BackingStartParams) => Promise<void>;
  togglePlayback: (params: Omit<BackingStartParams, "paused" | "position"> & { resolveLoopRange: () => [number, number] | null }) => Promise<void>;
  stopPlayback: (storedLoop: [number, number] | null) => Promise<void>;
  seek: (seconds: number) => Promise<void>;
  restartLoop: (storedLoop: [number, number] | null) => void;
  handleAndroidPause: (position: number | null, detail?: AndroidAudioPause) => void;
  handleAndroidResume: (detail: AndroidAudioResumed) => boolean;
  applyPollProgress: (
    requestedRevision: number,
    requestedGeneration: number | null,
    progress: BackingPositionResponse,
    speed: number,
    authoritativeDuration: number,
  ) => "stale" | "finished" | "active";
  handlePollError: (requestedRevision: number, error: unknown) => boolean;
}

interface InternalBackingState {
  mounted: boolean;
  scoreId: string;
  owner: string;
  transportRevision: number;
  changingOp: number | null;
  playbackGeneration: number | null;
  cuedPosition: number | null;
  audioAnchor: BackingClockAnchor | null;
  snapshot: BackingControllerSnapshot;
}

function updateSnapshot(
  state: InternalBackingState,
  listeners: Set<() => void>,
  patch: Partial<BackingControllerSnapshot>,
) {
  state.snapshot = { ...state.snapshot, ...patch };
  listeners.forEach((listener) => listener());
}

function mountBackingScore(
  state: InternalBackingState,
  listeners: Set<() => void>,
  ports: BackingControllerPorts,
  scoreId: string,
): () => void {
  const cues = ports.cueStore ?? rememberedCueByScore;
  state.mounted = true;
  state.scoreId = scoreId;
  state.playbackGeneration = null;
  state.audioAnchor = null;
  const saved = cues.get(scoreId) ?? null;
  const initialCue = saved !== null && Number.isFinite(saved) && saved > 0 ? saved : null;
  state.cuedPosition = initialCue;
  updateSnapshot(state, listeners, {
    status: "stopped",
    busy: false,
    transientFocusPaused: false,
    hasCued: initialCue !== null,
    duration: undefined,
    backingError: null,
    activeLoop: null,
    guideFirstNote: null,
  });
  ports.setClock({ seconds: initialCue, duration: 0, guide: null, guideAction: null });
  let cancelled = false;
  void ports.backingDuration(scoreId).then((length) => {
    if (cancelled || !state.mounted || state.scoreId !== scoreId) return;
    if (state.cuedPosition !== null && state.cuedPosition >= length) {
      state.cuedPosition = null;
      cues.delete(scoreId);
      updateSnapshot(state, listeners, { duration: length, backingError: null, hasCued: false });
      ports.setClock({ duration: length, seconds: null });
    } else {
      updateSnapshot(state, listeners, { duration: length, backingError: null });
      ports.setClock({ duration: length });
    }
  }).catch((error) => {
    if (cancelled || !state.mounted || state.scoreId !== scoreId) return;
    updateSnapshot(state, listeners, { duration: undefined, backingError: String(error) || "伴奏音频无法读取，请更换音频或解除绑定。" });
  });

  return () => {
    cancelled = true;
    state.mounted = false;
    state.transportRevision += 1;
    state.changingOp = null;
    const latest = ports.getClockSeconds();
    const pos = state.snapshot.status !== "stopped"
      ? (latest ?? state.cuedPosition)
      : state.cuedPosition;
    rememberBackingCue(cues, scoreId, pos);
    state.playbackGeneration = null;
    state.audioAnchor = null;
    void ports.stopBacking(scoreId, state.owner).catch(() => undefined);
    ports.releaseAudio();
    ports.setClock({ guide: null, guideAction: null });
  };
}

function createCoreGuards(state: InternalBackingState) {
  const stillCurrent = (operation: number) =>
    state.mounted && operation === state.transportRevision;
  const requireCurrent = (operation: number) => {
    if (!stillCurrent(operation)) throw new Error("播放操作已取消。");
  };
  return { stillCurrent, requireCurrent };
}

async function executeStartPlayback(
  state: InternalBackingState,
  listeners: Set<() => void>,
  ports: BackingControllerPorts,
  claimPlayback: (op: number, continuePlaying: boolean) => Promise<number>,
  requireCurrent: (op: number) => void,
  operation: number,
  params: BackingStartParams,
) {
  const paused = Boolean(params.paused);
  const generation = await claimPlayback(operation, state.snapshot.status === "playing");
  if (!paused) await ports.acquireAudio(params.backgroundTitle);
  requireCurrent(operation);
  const { sync, warnMissingSync } = buildBackingSyncPayload({
    scoreId: state.scoreId,
    revision: params.revision,
    bpm: params.bpm,
    offset: params.offset,
    follow: params.follow,
    canFollow: params.canFollow,
    metronomeGain: ports.readMetronomeGain(),
  });
  if (warnMissingSync) {
    ports.notify("伴奏仍可播放；请设置有效 BPM 和对齐偏移以启用联动。", true);
  }
  const started = await ports.startBacking({
    generation,
    speed: params.speed,
    loopRange: params.loopRange,
    volume: volumePercentToGain(params.volumePercent),
    sync,
    paused,
    position: params.position,
  });
  requireCurrent(operation);
  state.audioAnchor = paused
    ? null
    : {
        audioSeconds: started.position,
        perfMs: ports.nowMs(),
        speed: params.speed,
        loopRange: params.loopRange,
        duration: started.duration,
      };
  ports.setClock({
    duration: started.duration,
    seconds: started.position,
    guide: started.guideVisits.length ? { visits: started.guideVisits, loop: params.loopRange } : null,
  });
  updateSnapshot(state, listeners, {
    duration: started.duration,
    backingError: null,
    guideFirstNote: started.guideFirstNote,
    activeLoop: params.loopRange,
    status: paused ? "paused" : "playing",
    transientFocusPaused: false,
  });
}

function buildFocusAndPollHandlers(
  state: InternalBackingState,
  listeners: Set<() => void>,
  ports: BackingControllerPorts,
) {
  const cues = ports.cueStore ?? rememberedCueByScore;
  const handleAndroidPause = (position: number | null, detail?: AndroidAudioPause) => {
    state.transportRevision += 1;
    if (position === null) return;
    state.audioAnchor = null;
    ports.setClock({ seconds: position });
    updateSnapshot(state, listeners, {
      transientFocusPaused: isResumableAndroidPause(detail),
      status: "paused",
    });
  };
  const handleAndroidResume = (detail: AndroidAudioResumed) => {
    const allowed = shouldAcceptAndroidResume(
      {
        mounted: state.mounted,
        scoreId: state.scoreId,
        playbackGeneration: state.playbackGeneration,
        status: state.snapshot.status,
        transientFocusPaused: state.snapshot.transientFocusPaused,
        changing: state.changingOp !== null,
      },
      detail,
    );
    if (!allowed) return false;
    state.audioAnchor = null;
    ports.setClock({ seconds: detail.position });
    updateSnapshot(state, listeners, { transientFocusPaused: false, status: "playing" });
    return true;
  };
  const applyPollProgress = (
    requestedRevision: number,
    requestedGeneration: number | null,
    progress: BackingPositionResponse,
    speed: number,
    authoritativeDuration: number,
  ): "stale" | "finished" | "active" => {
    const accepted = shouldAcceptBackingPoll(progress, {
      requestedRevision,
      currentRevision: state.transportRevision,
      scoreId: state.scoreId,
      requestedGeneration,
    });
    if (!accepted) return "stale";
    state.audioAnchor = {
      audioSeconds: progress.position,
      perfMs: ports.nowMs(),
      speed,
      loopRange: state.snapshot.activeLoop,
      duration: authoritativeDuration,
    };
    ports.setClock({ seconds: progress.position });
    if (progress.finished) {
      state.audioAnchor = null;
      state.cuedPosition = null;
      cues.delete(state.scoreId);
      ports.setClock({ guide: null });
      updateSnapshot(state, listeners, { hasCued: false, status: "stopped", transientFocusPaused: false });
      return "finished";
    }
    return "active";
  };
  const handlePollError = (requestedRevision: number, error: unknown): boolean => {
    if (requestedRevision !== state.transportRevision) return false;
    state.audioAnchor = null;
    ports.setClock({ guide: null });
    updateSnapshot(state, listeners, { status: "stopped", transientFocusPaused: false });
    ports.notify(String(error), true);
    return true;
  };
  return { handleAndroidPause, handleAndroidResume, applyPollProgress, handlePollError };
}

function buildTransportActions(
  state: InternalBackingState,
  listeners: Set<() => void>,
  ports: BackingControllerPorts,
  runSerialized: (action: (op: number) => Promise<void>, supersede?: boolean) => Promise<void>,
  claimPlayback: (op: number, continuePlaying: boolean) => Promise<number>,
  startPlayback: (op: number, params: BackingStartParams) => Promise<void>,
  stillCurrent: (op: number) => boolean,
  requireCurrent: (op: number) => void,
) {
  const cues = ports.cueStore ?? rememberedCueByScore;
  const togglePlayback: BackingController["togglePlayback"] = (params) =>
    runSerialized(async (operation) => {
      if (state.snapshot.status === "stopped") {
        const loopRange = params.resolveLoopRange();
        const position = resolvePlaybackStartPosition(state.cuedPosition, loopRange);
        await startPlayback(operation, { ...params, loopRange, position });
        state.cuedPosition = null;
        updateSnapshot(state, listeners, { hasCued: false });
      } else {
        const playing = state.snapshot.status === "playing";
        const generation = playing
          ? state.playbackGeneration
          : await claimPlayback(operation, false);
        if (!playing) await ports.acquireAudio(params.backgroundTitle);
        requireCurrent(operation);
        if (generation === null) return;
        await ports.pauseBacking(playing, generation);
        requireCurrent(operation);
        updateSnapshot(state, listeners, {
          status: playing ? "paused" : "playing",
          transientFocusPaused: false,
        });
      }
    });
  const stopPlayback = (storedLoop: [number, number] | null) =>
    runSerialized(async () => {
      state.playbackGeneration = null;
      await ports.stopBacking(state.scoreId, state.owner);
      if (!state.mounted) return;
      state.cuedPosition = null;
      state.audioAnchor = null;
      cues.delete(state.scoreId);
      updateSnapshot(state, listeners, { hasCued: false, status: "stopped", transientFocusPaused: false });
      ports.setClock({ seconds: storedLoop?.[0] ?? 0, guide: null, guideAction: null });
    }, true);
  const seek = (seconds: number) =>
    runSerialized(async (operation) => {
      if (state.snapshot.status === "stopped") {
        state.cuedPosition = seconds > 0 ? seconds : null;
        updateSnapshot(state, listeners, { hasCued: seconds > 0 });
      } else {
        await ports.seekBacking(state.scoreId, state.owner, seconds, state.playbackGeneration ?? undefined);
      }
      if (stillCurrent(operation)) {
        if (state.audioAnchor) {
          state.audioAnchor = { ...state.audioAnchor, audioSeconds: seconds, perfMs: ports.nowMs() };
        }
        ports.setClock({ seconds });
      }
    });
  const restartLoop = (storedLoop: [number, number] | null) => {
    if (state.snapshot.status === "stopped") {
      const seconds = storedLoop?.[0] ?? 0;
      state.cuedPosition = seconds > 0 ? seconds : null;
      if (seconds <= 0) cues.delete(state.scoreId);
      updateSnapshot(state, listeners, { hasCued: seconds > 0 });
      ports.setClock({ seconds });
      return;
    }
    const target = state.snapshot.activeLoop?.[0] ?? 0;
    void seek(target);
  };
  return { togglePlayback, stopPlayback, seek, restartLoop };
}

function createInitialBackingState(initialScoreId: string, owner: string): InternalBackingState {
  return {
    mounted: false,
    scoreId: initialScoreId,
    owner,
    transportRevision: 0,
    changingOp: null,
    playbackGeneration: null,
    cuedPosition: null,
    audioAnchor: null,
    snapshot: {
      status: "stopped",
      busy: false,
      transientFocusPaused: false,
      hasCued: false,
      duration: undefined,
      backingError: null,
      activeLoop: null,
      guideFirstNote: null,
    },
  };
}

function createSerializedRunner(
  state: InternalBackingState,
  listeners: Set<() => void>,
  ports: BackingControllerPorts,
  stillCurrent: (operation: number) => boolean,
  requireCurrent: (operation: number) => void,
) {
  const runSerialized = async (action: (operation: number) => Promise<void>, supersede = false) => {
    if (state.changingOp !== null && !supersede) return;
    const operation = ++state.transportRevision;
    state.changingOp = operation;
    updateSnapshot(state, listeners, { transientFocusPaused: false, busy: true });
    try {
      await action(operation);
    } catch (error) {
      if (stillCurrent(operation)) ports.notify(String(error), true);
    } finally {
      if (state.changingOp === operation) {
        state.changingOp = null;
        if (state.mounted) updateSnapshot(state, listeners, { busy: false });
      }
    }
  };
  const claimPlayback = async (operation: number, continuePlaying: boolean) => {
    requireCurrent(operation);
    const expectedGeneration = continuePlaying ? state.playbackGeneration : null;
    if (continuePlaying && expectedGeneration === null) throw new Error("伴奏尚未开始播放。");
    const generation = await ports.beginBacking(state.scoreId, state.owner, expectedGeneration);
    requireCurrent(operation);
    state.playbackGeneration = generation;
    return generation;
  };
  return { runSerialized, claimPlayback };
}

export function createBackingController(
  ports: BackingControllerPorts,
  initialScoreId: string,
  owner: string,
): BackingController {
  const listeners = new Set<() => void>();
  const state = createInitialBackingState(initialScoreId, owner);
  const { stillCurrent, requireCurrent } = createCoreGuards(state);
  const { runSerialized, claimPlayback } = createSerializedRunner(
    state, listeners, ports, stillCurrent, requireCurrent,
  );
  const startPlayback = (operation: number, params: BackingStartParams) =>
    executeStartPlayback(state, listeners, ports, claimPlayback, requireCurrent, operation, params);
  const focusAndPoll = buildFocusAndPollHandlers(state, listeners, ports);
  const transport = buildTransportActions(
    state, listeners, ports, runSerialized, claimPlayback, startPlayback, stillCurrent, requireCurrent,
  );
  return {
    getSnapshot: () => state.snapshot,
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    mountScore: (scoreId) => mountBackingScore(state, listeners, ports, scoreId),
    isMounted: () => state.mounted,
    isChanging: () => state.changingOp !== null,
    getScoreId: () => state.scoreId,
    getTransportRevision: () => state.transportRevision,
    getPlaybackGeneration: () => state.playbackGeneration,
    getCuedPosition: () => state.cuedPosition,
    setCuedPosition: (seconds) => {
      state.cuedPosition = seconds;
      updateSnapshot(state, listeners, { hasCued: seconds !== null && seconds > 0 });
    },
    setIdleCue: (seconds, range) => {
      state.cuedPosition = seconds;
      updateSnapshot(state, listeners, { hasCued: seconds > 0 });
      ports.setClock(({ guide }) => ({ seconds, guide: guide ? { ...guide, loop: range } : null }));
    },
    setGuideFirstNote: (guideFirstNote) => updateSnapshot(state, listeners, { guideFirstNote }),
    getAudioAnchor: () => state.audioAnchor,
    setAudioAnchor: (anchor) => { state.audioAnchor = anchor; },
    stillCurrent,
    requireCurrent,
    runSerialized,
    claimPlayback,
    startPlayback,
    ...transport,
    ...focusAndPoll,
  };
}
