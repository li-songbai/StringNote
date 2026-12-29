import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { desktopSaveInProgress } from "@/desktop-save";
import type { Message } from "@/session";
import {
  DRILL_WORKOUT_PLANS,
  resolveNextStationStep,
  resolveStationLaunch,
  type DrillPreset,
  type WorkoutState,
} from "./drill-model";
import type { ActiveDrillRun } from "./drill-playback";

function handleDrillShortcutKey(
  event: KeyboardEvent,
  state: {
    running: boolean;
    workout: WorkoutState | null;
    volumeOpen: boolean;
    hasActiveRun: boolean;
    canStart: boolean;
    onStopAll: () => void;
    onTogglePractice: () => void;
  },
) {
  if (event.repeat || event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (event.key === "Escape") {
    if (!state.running && !state.workout) return;
    if (state.volumeOpen || document.querySelector("dialog[open],[role=dialog],[role=alertdialog],[role=menu][data-state=open],[role=listbox][data-state=open]")) return;
    event.preventDefault();
    event.stopPropagation();
    state.onStopAll();
    return;
  }
  if (event.code !== "Space" || state.workout) return;
  if (event.target instanceof Element && event.target.closest("input,textarea,select,button,a,[contenteditable=true],[role=menuitem],[role=tab],[role=option]")) return;
  if (document.querySelector("dialog[open],[role=dialog],[role=menu],[role=listbox]")) return;
  if (!state.hasActiveRun && !state.canStart) return;
  event.preventDefault();
  state.onTogglePractice();
}

export interface UseDrillWorkoutOptions {
  planIndex: number;
  preset: DrillPreset;
  workout: WorkoutState | null;
  setWorkout: (updater: WorkoutState | null | ((prev: WorkoutState | null) => WorkoutState | null)) => void;
  running: boolean;
  validBpm: boolean;
  hasDrillSteps: boolean;
  volumeOpen: boolean;
  boardDeps: readonly unknown[];
  getActiveRun: () => ActiveDrillRun | null;
  onStopPlayback: () => void;
  onStartPreparedStation: (index: number, seconds: number) => void;
  onApplyStationPreset: (entry: DrillPreset) => void;
  onTogglePractice: () => void;
  message: Message;
}

export function useDrillWorkout(options: UseDrillWorkoutOptions) {
  const {
    planIndex, preset, workout, setWorkout, running, validBpm, hasDrillSteps, volumeOpen, boardDeps,
    getActiveRun, onStopPlayback, onStartPreparedStation, onApplyStationPreset, onTogglePractice, message,
  } = options;
  const plan = DRILL_WORKOUT_PLANS[planIndex];
  const [timeLeft, setTimeLeft] = useState(0);
  const transition = useRef<() => void>(() => {});

  const launchStation = useCallback((index: number) => {
    const decision = resolveStationLaunch(plan, index);
    if (decision.kind !== "launch") {
      onStopPlayback(); setWorkout(null); message(decision.message, decision.error); return;
    }
    onStopPlayback(); onApplyStationPreset(decision.entry);
    setTimeLeft(decision.durationSeconds); setWorkout(decision.workout);
  }, [message, onApplyStationPreset, onStopPlayback, plan, setWorkout]);

  const playPreparedStation = useEffectEvent((index: number) => {
    const station = plan.stations[index];
    if (!station || station[0] !== preset.id || getActiveRun()) return;
    onStartPreparedStation(index, station[1]);
  });
  useEffect(() => {
    if (workout?.phase === "preparing") playPreparedStation(workout.index);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workout, ...boardDeps]);

  const nextStation = useCallback(() => {
    const decision = resolveNextStationStep(plan, workout, performance.now());
    if (decision.kind === "none") return;
    if (decision.kind === "complete") { launchStation(decision.nextIndex); return; }
    onStopPlayback(); setTimeLeft(decision.restSeconds); setWorkout(decision.workout);
  }, [launchStation, onStopPlayback, plan, setWorkout, workout]);

  useEffect(() => {
    transition.current = () => {
      if (!workout || desktopSaveInProgress()) return;
      if (workout.phase === "rest") launchStation(workout.index);
      else nextStation();
    };
  });

  useEffect(() => {
    if (!workout || workout.phase === "preparing") return;
    const timer = window.setInterval(() => {
      const active = getActiveRun();
      if (workout.phase === "playing" && (!active || active.musicEnd === undefined)) return;
      const seconds = workout.phase === "rest" ? (workout.deadline - performance.now()) / 1000 : (active?.musicEnd ?? 0) - (active?.audible ?? 0);
      const remaining = Math.max(0, Math.ceil(seconds));
      setTimeLeft(remaining);
      if (remaining === 0) { window.clearInterval(timer); transition.current(); }
    }, 250);
    return () => window.clearInterval(timer);
  }, [getActiveRun, workout]);

  const onPracticeKey = useEffectEvent((event: KeyboardEvent) => {
    handleDrillShortcutKey(event, {
      running, workout, volumeOpen, hasActiveRun: Boolean(getActiveRun()), canStart: validBpm && hasDrillSteps,
      onStopAll: () => { if (workout) setWorkout(null); onStopPlayback(); }, onTogglePractice,
    });
  });
  useEffect(() => {
    const handle = (event: KeyboardEvent) => onPracticeKey(event);
    window.addEventListener("keydown", handle, { capture: true });
    return () => window.removeEventListener("keydown", handle, { capture: true });
  }, []);

  return { plan, timeLeft, setTimeLeft, launchStation, nextStation };
}
