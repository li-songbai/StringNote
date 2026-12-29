import { useEffect, useEffectEvent, useRef, type RefObject } from "react";
import { backingPositionCommand, previewBackingGuideCommand, seekBackingCommand } from "@/api/score-commands";
import { interpolateBackingSeconds, isPracticeHotkeyBlocked } from "@/backing-tempo";
import { usePlaybackClock, type GuideAction, type GuideVisit, type Message } from "@/session";
import type { BackingController } from "./backing-controller";
import type { AndroidBackingTab, BackingFollow, BackingStatus } from "./backing-model";

export interface UseBackingClockOptions {
  controller: BackingController;
  scoreId: string;
  revision: number;
  status: BackingStatus;
  busy: boolean;
  exportDisabled: boolean;
  speed: number;
  baseBpm: number;
  committedOffset: number;
  previewOffset: number;
  follow: BackingFollow;
  idlePreview: boolean;
  storedLoop: [number, number] | null;
  activeLoop: [number, number] | null;
  duration?: number;
  androidPractice: boolean;
  message: Message;
  startPlaybackWithLoop: (operation: number, range: [number, number] | null, paused: boolean) => Promise<void>;
  onApplyLoopSelection: (range: [number, number]) => void;
  saveSettings: (bpm: number, syncOffset: number, loopRange: [number, number] | null, speedRatio?: number) => Promise<void>;
}

function useBackingPositionPolling(
  controller: BackingController,
  scoreId: string,
  playing: boolean,
  busy: boolean,
  speed: number,
  activeLoop: [number, number] | null,
  duration?: number,
) {
  useEffect(() => {
    if (!playing || busy) {
      controller.setAudioAnchor(null);
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let rafId = 0;
    const authoritativeDuration = duration ?? 0;
    if (!controller.getAudioAnchor()) {
      const seeded = usePlaybackClock.getState().seconds;
      if (seeded !== null && Number.isFinite(seeded)) {
        controller.setAudioAnchor({
          audioSeconds: seeded,
          perfMs: performance.now(),
          speed,
          loopRange: activeLoop,
          duration: authoritativeDuration,
        });
      }
    }
    function tick() {
      if (cancelled) return;
      const anchor = controller.getAudioAnchor();
      if (anchor && !controller.isChanging()) {
        const interpolated = interpolateBackingSeconds(anchor, performance.now());
        const current = usePlaybackClock.getState().seconds;
        if (current === null || Math.abs(interpolated - current) >= 0.002) {
          usePlaybackClock.setState({ seconds: interpolated });
        }
      }
      rafId = requestAnimationFrame(tick);
    }
    rafId = requestAnimationFrame(tick);
    async function poll() {
      if (cancelled) return;
      if (controller.isChanging()) { timer = setTimeout(poll, 120); return; }
      const requestedRevision = controller.getTransportRevision();
      const requestedGeneration = controller.getPlaybackGeneration();
      try {
        const progress = await backingPositionCommand(scoreId, requestedGeneration ?? undefined);
        if (cancelled) return;
        const outcome = controller.applyPollProgress(
          requestedRevision, requestedGeneration, progress, speed, authoritativeDuration,
        );
        if (outcome === "stale") timer = setTimeout(poll, 120);
        else if (outcome === "active") timer = setTimeout(poll, 200);
      } catch (error) {
        if (cancelled) return;
        if (!controller.handlePollError(requestedRevision, error)) timer = setTimeout(poll, 120);
      }
    }
    timer = setTimeout(poll, 40);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      cancelAnimationFrame(rafId);
    };
  }, [controller, playing, busy, speed, activeLoop, duration, scoreId]);
}

function useIdleGuidePreview(options: UseBackingClockOptions) {
  const { controller, status, busy, idlePreview, scoreId, revision, follow, baseBpm, previewOffset, storedLoop, duration } = options;
  const previewRef = useRef<{ key: string; visits: GuideVisit[]; firstNote: number | null } | null>(null);
  const idleA = storedLoop?.[0];
  const idleB = storedLoop?.[1];
  useEffect(() => {
    if (status !== "stopped" || busy) return;
    if (!idlePreview) {
      usePlaybackClock.setState({ guide: null });
      return;
    }
    const key = JSON.stringify([scoreId, revision, follow.section, baseBpm, previewOffset]);
    const previewLoop: [number, number] | null = idleA !== undefined && idleB !== undefined ? [idleA, idleB] : null;
    const show = (visits: GuideVisit[], firstNote: number | null) => {
      controller.setGuideFirstNote(firstNote);
      const current = usePlaybackClock.getState().seconds;
      const seconds = controller.getCuedPosition()
        ?? (current !== null && current < (duration ?? Infinity) ? current : idleA ?? 0);
      usePlaybackClock.setState({
        seconds,
        guide: visits.length ? { visits, loop: previewLoop, idle: true } : null,
      });
    };
    if (previewRef.current?.key === key) {
      show(previewRef.current.visits, previewRef.current.firstNote);
      return;
    }
    let cancelled = false;
    void previewBackingGuideCommand({
      scoreId,
      revision,
      section: follow.section === "all" ? null : Number(follow.section),
      bpm: baseBpm,
      offset: previewOffset,
    }).then(({ guideVisits, guideFirstNote }) => {
      if (cancelled || controller.isChanging()) return;
      previewRef.current = { key, visits: guideVisits, firstNote: guideFirstNote };
      show(guideVisits, guideFirstNote);
    }).catch(() => {
      if (!cancelled && !controller.isChanging()) usePlaybackClock.setState({ guide: null });
    });
    return () => { cancelled = true; };
  }, [controller, status, idlePreview, scoreId, revision, follow.section, baseBpm, previewOffset, idleA, idleB, duration, busy]);
}

export function useBackingPlaybackClock(options: UseBackingClockOptions, transportOwner: string) {
  const {
    controller, scoreId, status, busy, exportDisabled, speed, baseBpm, committedOffset,
    storedLoop, activeLoop, duration, androidPractice, message,
    startPlaybackWithLoop, onApplyLoopSelection, saveSettings,
  } = options;
  useBackingPositionPolling(controller, scoreId, status === "playing", busy, speed, activeLoop, duration);
  useIdleGuidePreview(options);

  const guideAction = usePlaybackClock((state) => state.guideAction);
  const handleGuideAction = useEffectEvent((action: GuideAction) => {
    usePlaybackClock.setState({ guideAction: null });
    if (busy || exportDisabled || !duration) return;
    const stopped = status === "stopped";
    void controller.runSerialized(async (operation) => {
      if (action.kind === "seek") {
        const seconds = Math.max(0, action.seconds);
        const [min, max] = (stopped ? storedLoop : activeLoop) ?? [0, duration];
        if (seconds < min || seconds >= max) {
          throw new Error(androidPractice
            ? "该小节起点超出当前播放范围。请点「选小节循环」重设范围。"
            : "该小节起点超出当前播放范围，可拖选或用 Shift + 点击重设循环。");
        }
        if (stopped) controller.setCuedPosition(seconds > 0 ? seconds : null);
        else await seekBackingCommand(scoreId, transportOwner, seconds, controller.getPlaybackGeneration() ?? undefined);
        if (controller.stillCurrent(operation)) {
          const anchor = controller.getAudioAnchor();
          if (anchor) controller.setAudioAnchor({ ...anchor, audioSeconds: seconds, perfMs: performance.now() });
          usePlaybackClock.setState({ seconds });
        }
        return;
      }
      const range: [number, number] = [Math.max(0, action.range[0]), Math.min(duration, action.range[1])];
      if (range[1] - range[0] < 0.1) throw new Error("所选小节与伴奏重叠不足 0.1 秒。");
      if (stopped) {
        controller.setCuedPosition(range[0] > 0 ? range[0] : null);
        usePlaybackClock.setState(({ guide }) => ({ seconds: range[0], guide: guide ? { ...guide, loop: range } : null }));
      } else {
        await startPlaybackWithLoop(operation, range, status === "paused");
      }
      if (!controller.isMounted()) return;
      onApplyLoopSelection(range);
      await saveSettings(baseBpm, committedOffset, range, speed);
      message("已按所选小节设置循环。");
    });
  });

  useEffect(() => {
    if (guideAction) handleGuideAction(guideAction);
  }, [guideAction]);
}

export function useBackingHotkeys(params: {
  rootRef: RefObject<HTMLElement | null>;
  compactAndroid: boolean;
  androidTab: AndroidBackingTab | null;
  setAndroidTab: (next: AndroidBackingTab | null) => void;
  consumePostDialogSpaceGuard: (target: EventTarget | null) => boolean;
  onToggle: () => void;
  onRestart: () => void;
  onLoopAction: (action: "A" | "B" | "clear") => void;
}) {
  const {
    rootRef, compactAndroid, androidTab, setAndroidTab,
    consumePostDialogSpaceGuard, onToggle, onRestart, onLoopAction,
  } = params;
  const handleToggle = useEffectEvent(onToggle);
  const handleRestart = useEffectEvent(onRestart);
  const handleLoop = useEffectEvent(onLoopAction);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.isComposing) return;
      if (event.code === "Space" && !isPracticeHotkeyBlocked(document, false) && consumePostDialogSpaceGuard(event.target)) {
        event.preventDefault();
        if (event.target instanceof HTMLElement) event.target.blur();
        if (!event.repeat) handleToggle();
        return;
      }
      const targetIsInteractive =
        event.target instanceof Element
        && Boolean(event.target.closest("input, textarea, select, button, [contenteditable], [role=slider]"));
      if (isPracticeHotkeyBlocked(document, targetIsInteractive)) return;
      if (event.code === "Space") { event.preventDefault(); if (!event.repeat) handleToggle(); }
      else if (event.key === "Home" || event.key.toLowerCase() === "r") { event.preventDefault(); handleRestart(); }
      else if (event.key === "[") { event.preventDefault(); handleLoop("A"); }
      else if (event.key === "]") { event.preventDefault(); handleLoop("B"); }
      else if (event.key === "\\") { event.preventDefault(); handleLoop("clear"); }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (!compactAndroid || !androidTab) return;
    const dismissOutside = (event: PointerEvent) => {
      if (
        event.target instanceof Element
        && !rootRef.current?.contains(event.target)
        && !event.target.closest("[data-radix-popper-content-wrapper], [role=listbox]")
      ) {
        setAndroidTab(null);
      }
    };
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape"
        || event.defaultPrevented
        || (event.target instanceof Element && event.target.closest("[role=listbox]"))
      ) {
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      setAndroidTab(null);
    };
    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("keydown", dismissOnEscape, true);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("keydown", dismissOnEscape, true);
    };
  }, [compactAndroid, androidTab, rootRef, setAndroidTab]);
}
