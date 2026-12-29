import { useCallback, useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";
import { desktopBeforeSave, desktopSaveInProgress } from "@/desktop-save";
import { recordDrillEvent, snapshotPendingDrillProgress } from "@/drill-progress-store";
import { acquireAndroidAudio, releaseAndroidAudio, subscribeAndroidBeforePause } from "@/platform/android";
import type { DrillStep } from "@/theory-drill";
import { createDrillPlaybackController, type DrillPlaybackPorts, type DrillPlaybackRequest } from "./drill-playback";
import type { WorkoutState } from "./drill-model";

export interface UseDrillPlaybackOptions {
  demoVolume: number;
  metroVolume: number;
  backingVolume: number;
  onStep: (step: DrillStep | null, next?: DrillStep | null, meta?: { preRoll?: boolean; highSpeed?: boolean }) => void;
  onBpmAutoChange: (bpm: number) => void;
  onWorkoutChange: (updater: WorkoutState | null | ((prev: WorkoutState | null) => WorkoutState | null)) => void;
  onTimeLeftReset: () => void;
  onMessage: (text: string, error?: boolean) => void;
}

function buildDrillPlaybackPorts(
  callbacksRef: RefObject<Pick<UseDrillPlaybackOptions, "onStep" | "onBpmAutoChange" | "onWorkoutChange" | "onTimeLeftReset" | "onMessage">>,
  setState: {
    setRunning: (v: boolean) => void;
    setPreparingAudio: (v: boolean) => void;
    setCurrent: (v: number) => void;
    setCountBeat: (v: number) => void;
  },
): DrillPlaybackPorts {
  return {
    isBlockedBySave: () => desktopSaveInProgress(),
    acquireFocus: () => acquireAndroidAudio("drill"),
    releaseFocus: () => releaseAndroidAudio("drill"),
    onStateChange: (patch) => {
      if (patch.running !== undefined) setState.setRunning(patch.running);
      if (patch.preparingAudio !== undefined) setState.setPreparingAudio(patch.preparingAudio);
      if (patch.current !== undefined) setState.setCurrent(patch.current);
      if (patch.countBeat !== undefined) setState.setCountBeat(patch.countBeat);
      if (patch.bpm !== undefined) callbacksRef.current.onBpmAutoChange(patch.bpm);
    },
    onStep: (step, next, meta) => callbacksRef.current.onStep(step, next, meta),
    onStationPlaying: (stationIndex) => {
      callbacksRef.current.onWorkoutChange((prev) =>
        prev?.index === stationIndex && prev.phase === "preparing" ? { index: stationIndex, phase: "playing" } : prev,
      );
    },
    onInvalidStation: (msg) => {
      callbacksRef.current.onWorkoutChange(null);
      callbacksRef.current.onTimeLeftReset();
      callbacksRef.current.onMessage(msg, true);
    },
    onFocusDenied: (station) => {
      if (station) { callbacksRef.current.onWorkoutChange(null); callbacksRef.current.onTimeLeftReset(); }
    },
    onSessionFinished: (event) => {
      void recordDrillEvent(event).catch((error) =>
        callbacksRef.current.onMessage("练功记录尚未保存，可重试：" + String(error), true),
      );
    },
    onError: (msg, station) => {
      if (station) { callbacksRef.current.onWorkoutChange(null); callbacksRef.current.onTimeLeftReset(); }
      callbacksRef.current.onMessage(msg, true);
    },
  };
}

export function useDrillPlayback({
  demoVolume, metroVolume, backingVolume, onStep, onBpmAutoChange, onWorkoutChange, onTimeLeftReset, onMessage,
}: UseDrillPlaybackOptions) {
  const [running, setRunning] = useState(false);
  const [preparingAudio, setPreparingAudio] = useState(false);
  const [current, setCurrent] = useState(-1);
  const [countBeat, setCountBeat] = useState(0);

  const callbacksRef = useRef({ onStep, onBpmAutoChange, onWorkoutChange, onTimeLeftReset, onMessage });
  callbacksRef.current = { onStep, onBpmAutoChange, onWorkoutChange, onTimeLeftReset, onMessage };

  const controllerRef = useRef<ReturnType<typeof createDrillPlaybackController> | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = createDrillPlaybackController(
      buildDrillPlaybackPorts(callbacksRef, { setRunning, setPreparingAudio, setCurrent, setCountBeat }),
    );
  }
  const controller = controllerRef.current;

  useEffect(() => { controller.setChannelVolume("demo", demoVolume); }, [controller, demoVolume]);
  useEffect(() => { controller.setChannelVolume("metro", metroVolume); }, [controller, metroVolume]);
  useEffect(() => { controller.setChannelVolume("backing", backingVolume); }, [controller, backingVolume]);

  const stopForInterrupt = useEffectEvent(() => {
    controller.stop();
    callbacksRef.current.onWorkoutChange(null);
  });
  useEffect(() => {
    const unsubAndroid = subscribeAndroidBeforePause(() => stopForInterrupt());
    const beforeSave = () => stopForInterrupt();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") stopForInterrupt();
    };
    const onPageHide = () => {
      stopForInterrupt();
      snapshotPendingDrillProgress();
    };
    window.addEventListener(desktopBeforeSave, beforeSave);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      unsubAndroid();
      window.removeEventListener(desktopBeforeSave, beforeSave);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, []);

  const start = useCallback((request: DrillPlaybackRequest) => controller.start(request), [controller]);
  const stop = useCallback(() => controller.stop(), [controller]);
  const getActiveRun = useCallback(() => controller.getActiveRun(), [controller]);

  return { running, preparingAudio, current, countBeat, start, stop, getActiveRun };
}
