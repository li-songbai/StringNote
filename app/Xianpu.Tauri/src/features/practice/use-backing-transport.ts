import { useEffect, useEffectEvent, useId, useMemo, useRef, useSyncExternalStore } from "react";
import {
  backingDurationCommand,
  backingPositionCommand,
  beginBackingCommand,
  pauseBackingCommand,
  seekBackingCommand,
  setBackingClickGainCommand,
  startBackingCommand,
  stopBackingCommand,
} from "@/api/score-commands";
import {
  acquireAndroidAudio,
  releaseAndroidAudio,
  subscribeAndroidAudioPause,
  subscribeAndroidAudioResume,
} from "@/platform/android";
import { readPracticeGain, usePlaybackClock, volumePercentToGain, type Message } from "@/session";
import {
  createBackingController,
  type BackingController,
  type BackingControllerPorts,
  type BackingStartParams,
} from "./backing-controller";
import {
  canFollowTabSection,
  computeActiveLoopMark,
  computeStoppedLoopMark,
  type BackingFollow,
} from "./backing-model";

export interface UseBackingTransportParams {
  scoreId: string;
  revision: number;
  baseBpm: number;
  committedOffset: number;
  speed: number;
  volume: number;
  clickVolume: number;
  follow: BackingFollow;
  guideSections: { index: number }[];
  backgroundTitle?: string;
  loop: boolean;
  start: string;
  end: string;
  setLoop: (value: boolean) => void;
  setStart: (value: string) => void;
  setEnd: (value: string) => void;
  saveSettings: (bpm: number, syncOffset: number, loopRange: [number, number] | null, speedRatio?: number) => Promise<void>;
  message: Message;
}

function createTauriBackingPorts(messageRef: { current: Message }): BackingControllerPorts {
  return {
    beginBacking: beginBackingCommand,
    startBacking: startBackingCommand,
    pauseBacking: pauseBackingCommand,
    stopBacking: stopBackingCommand,
    seekBacking: seekBackingCommand,
    backingPosition: backingPositionCommand,
    backingDuration: backingDurationCommand,
    acquireAudio: (backgroundTitle) => acquireAndroidAudio("backing", backgroundTitle),
    releaseAudio: () => releaseAndroidAudio("backing"),
    readMetronomeGain: () => readPracticeGain("metronome"),
    nowMs: () => performance.now(),
    getClockSeconds: () => usePlaybackClock.getState().seconds,
    setClock: (patch) => {
      if (typeof patch === "function") {
        usePlaybackClock.setState((prev) => patch({ guide: prev.guide }));
      } else {
        usePlaybackClock.setState(patch);
      }
    },
    notify: (text, isError) => messageRef.current(text, isError),
  };
}

function buildStartParams(
  params: UseBackingTransportParams,
  loopRange: [number, number] | null,
  overrides: {
    paused?: boolean;
    position?: number;
    offset?: number;
    speed?: number;
    bpm?: number;
    follow?: BackingFollow;
  } = {},
): BackingStartParams {
  const follow = overrides.follow ?? params.follow;
  return {
    revision: params.revision,
    loopRange,
    speed: overrides.speed ?? params.speed,
    bpm: overrides.bpm ?? params.baseBpm,
    offset: overrides.offset ?? params.committedOffset,
    volumePercent: params.volume,
    follow,
    canFollow: canFollowTabSection(follow.section, params.guideSections),
    backgroundTitle: params.backgroundTitle,
    paused: overrides.paused,
    position: overrides.position,
  };
}

async function runMarkLoopPoint(
  controller: BackingController,
  params: UseBackingTransportParams,
  storedLoop: [number, number] | null,
  point: "A" | "B",
  operation: number,
) {
  const snapshot = controller.getSnapshot();
  if (snapshot.status === "stopped") {
    if (!snapshot.duration) return;
    const cue = controller.getCuedPosition()
      ?? usePlaybackClock.getState().seconds
      ?? storedLoop?.[0]
      ?? 0;
    const outcome = computeStoppedLoopMark({
      point, cue, duration: snapshot.duration,
      startText: params.start, endText: params.end, hadStoredLoop: Boolean(storedLoop),
    });
    if (!outcome.ok) throw new Error(outcome.error);
    if (outcome.shouldSave) {
      await params.saveSettings(params.baseBpm, params.committedOffset, outcome.range, params.speed);
    }
    if (!controller.isMounted()) return;
    if (outcome.nextStart !== undefined) params.setStart(outcome.nextStart);
    if (outcome.nextEnd !== undefined) params.setEnd(outcome.nextEnd);
    params.setLoop(outcome.nextLoop);
    controller.setIdleCue(outcome.cueSeconds, outcome.range);
    params.message(outcome.notice);
    return;
  }
  const { position } = await backingPositionCommand(params.scoreId, controller.getPlaybackGeneration() ?? undefined);
  if (!controller.isMounted()) return;
  const outcome = computeActiveLoopMark({
    point, position, duration: snapshot.duration,
    startText: params.start, endText: params.end, hadActiveLoop: Boolean(snapshot.activeLoop),
  });
  if (!outcome.ok) throw new Error(outcome.error);
  if (outcome.shouldRestart) {
    await controller.startPlayback(
      operation,
      buildStartParams(params, outcome.range, {
        paused: snapshot.status === "paused",
        position: outcome.restartPosition,
      }),
    );
  }
  if (!controller.isMounted()) return;
  if (outcome.nextStart !== undefined) params.setStart(outcome.nextStart);
  if (outcome.nextEnd !== undefined) params.setEnd(outcome.nextEnd);
  params.setLoop(outcome.nextLoop);
  if (outcome.shouldSave) await params.saveSettings(params.baseBpm, params.committedOffset, outcome.range, params.speed);
  params.message(outcome.notice);
}

function resolveStoredLoop(
  loop: boolean,
  start: string,
  end: string,
  duration?: number,
): [number, number] | null {
  if (!loop || !start.trim() || !end.trim()) return null;
  const a = Number(start);
  const b = Number(end);
  return a >= 0 && b - a >= 0.1 && b <= (duration ?? 0) ? [a, b] : null;
}

async function runClearLoop(
  controller: BackingController,
  params: UseBackingTransportParams,
  operation: number,
) {
  const snapshot = controller.getSnapshot();
  if (snapshot.status !== "stopped" && snapshot.activeLoop) {
    const { position } = await backingPositionCommand(params.scoreId, controller.getPlaybackGeneration() ?? undefined);
    await controller.startPlayback(
      operation,
      buildStartParams(params, null, { paused: snapshot.status === "paused", position }),
    );
  }
  if (!controller.isMounted()) return;
  params.setLoop(false);
  params.setStart("");
  params.setEnd("");
  await params.saveSettings(params.baseBpm, params.committedOffset, null, params.speed);
  params.message("已清除 A–B 循环。");
}

export function useBackingTransport(params: UseBackingTransportParams) {
  const transportOwner = useId();
  const messageRef = useRef(params.message);
  messageRef.current = params.message;
  const controller = useMemo(
    () => createBackingController(createTauriBackingPorts(messageRef), params.scoreId, transportOwner),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [transportOwner],
  );
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const storedLoop = resolveStoredLoop(params.loop, params.start, params.end, snapshot.duration);

  useEffect(() => controller.mountScore(params.scoreId), [controller, params.scoreId]);
  useEffect(() => {
    if (snapshot.status !== "playing" && !snapshot.busy && !snapshot.transientFocusPaused) {
      releaseAndroidAudio("backing");
    }
  }, [snapshot.status, snapshot.busy, snapshot.transientFocusPaused]);
  useEffect(() => subscribeAndroidAudioPause(controller.handleAndroidPause), [controller]);
  useEffect(() => subscribeAndroidAudioResume((detail) => { controller.handleAndroidResume(detail); }), [controller]);

  const applyClickVolume = useEffectEvent(() => {
    if (snapshot.status === "stopped" || !params.follow.click) return;
    void setBackingClickGainCommand(volumePercentToGain(params.clickVolume))
      .catch((error) => { if (controller.isMounted()) params.message(String(error), true); });
  });
  useEffect(() => { applyClickVolume(); }, [params.clickVolume]);

  const settingsRange = (): [number, number] | null => {
    if (snapshot.status !== "stopped") return snapshot.activeLoop;
    if (!params.loop) return null;
    if (!params.start.trim() || !params.end.trim()) throw new Error("请填写循环的 A 点和 B 点。");
    return [Number(params.start), Number(params.end)];
  };

  return {
    controller,
    transportOwner,
    snapshot,
    storedLoop,
    settingsRange,
    resumeAt: (
      operation: number,
      position: number,
      nextOffset: number,
      nextSpeed: number,
      nextBpm = params.baseBpm,
      config = params.follow,
    ) => controller.startPlayback(
      operation,
      buildStartParams(params, snapshot.activeLoop, {
        paused: snapshot.status === "paused", position, offset: nextOffset, speed: nextSpeed, bpm: nextBpm, follow: config,
      }),
    ),
    startPlaybackWithLoop: (operation: number, range: [number, number] | null, paused: boolean) =>
      controller.startPlayback(operation, buildStartParams(params, range, { paused })),
    togglePlayback: () => void controller.togglePlayback({
      ...buildStartParams(params, null), resolveLoopRange: settingsRange,
    }),
    stopPlayback: () => void controller.stopPlayback(storedLoop),
    seekTo: (seconds: number) => controller.seek(seconds),
    restartLoop: () => controller.restartLoop(storedLoop),
    markLoopPoint: (point: "A" | "B") =>
      void controller.runSerialized((op) => runMarkLoopPoint(controller, params, storedLoop, point, op)),
    clearLoop: () => void controller.runSerialized((op) => runClearLoop(controller, params, op)),
  };
}
