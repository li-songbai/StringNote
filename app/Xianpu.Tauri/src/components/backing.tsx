import { usePlatform } from "@/platform";
import {
  acquireAndroidAudio,
  releaseAndroidAudio,
  subscribeAndroidAudioPause,
  subscribeAndroidAudioResume,
} from "@/platform/android";
import { BeatStrip } from "@/components/metronome";
import {
  backingDurationCommand,
  backingPositionCommand,
  beginBackingCommand,
  pauseBackingCommand,
  previewBackingGuideCommand,
  seekBackingCommand,
  setBackingClickGainCommand,
  startBackingCommand,
  stopBackingCommand,
} from "@/api/score-commands";
import { ArrowDownToLine, ChevronDown, Link2Off, Package, Pause, Play, Repeat2, SkipBack, SlidersHorizontal, Square, Upload, Volume2, VolumeX, X } from "lucide-react";
import { ButtonGroup } from "@/components/ui/button-group";
import { useEffect, useEffectEvent, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { consumePostDialogSpaceGuard } from "@/components/studio-dialog";
import { Button } from "@/components/ui/button";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { readPracticeGain, usePlaybackClock, usePracticeVolumes, volumePercentToGain, type BackingInfo, type GuideAction, type GuideVisit, type GuitarTone, type Message } from "@/session";
import { backingBpmBounds, computeCoupledBackingSpeed, effectiveBackingBpm, formatCompactLoopTime, formatPracticeVolumeSummary, hasMutedPracticeChannel, interpolateBackingSeconds, isBackingAlignDirty, isPracticeHotkeyBlocked, isValidBackingBpm, parseBackingAlignDraft, roundBackingSpeed, scoreBaseBpmMismatch, type BackingClockAnchor } from "@/backing-tempo";
import { tabTitle, type TabSection } from "@/tab";
import { practiceSegmentBounds, practiceSegmentKey, practiceSegmentScoreKey, readPracticeSegments, updatePracticeSegment, writePracticeSegments, type PracticeSegment } from "@/practice-segments";
import { BackingProgress } from "@/components/backing/backing-progress";
import { BackingAlignPanel, BackingExactLoopEditor, BackingSegmentsPanel, BackingSoundPanel, BackingSpeedPanel, BackingSyncPanel } from "@/components/backing/backing-panels";
import { formatTime, initialMeter, rememberedCueByScore, type BackingFollow, type StartOptions } from "@/components/backing/backing-utils";

export function Backing({
  compactAndroid = false,
  info,
  scoreBpm,
  message,
  saveSettings,
  exportPack,
  exportDisabled,
  scoreId,
  revision,
  sections,
  onDetach,
  onReplaceBacking,
  autoClick,
  mixerOpen = false,
  onMixerOpenChange,
  sceneControls,
  practiceScroll = false,
  onTogglePracticeScroll,
  androidSceneTools,
  songTitle,
  defaultTone = "steel",
  onToneChange,
}: {
  compactAndroid?: boolean;
  info: BackingInfo;
  scoreBpm?: number;
  message: Message;
  exportPack: () => void;
  exportDisabled: boolean;
  saveSettings: (bpm: number, syncOffset: number, loopRange: [number, number] | null, speedRatio?: number) => Promise<void>;
  scoreId: string;
  revision: number;
  sections: TabSection[];
  onDetach: () => void;
  onReplaceBacking?: () => void;
  autoClick?: boolean;
  mixerOpen?: boolean;
  onMixerOpenChange?: (open: boolean) => void;
  sceneControls?: ReactNode;
  practiceScroll?: boolean;
  onTogglePracticeScroll?: () => void;
  androidSceneTools?: ReactNode;
  songTitle?: string;
  defaultTone?: GuitarTone;
  onToneChange?: (tone: GuitarTone) => void;
}) {
  const { androidPractice } = usePlatform();
  const [backgroundPlayback, setBackgroundPlayback] = useState(false);
  const backgroundTitle = androidPractice && backgroundPlayback ? songTitle?.trim() || "弦笺练琴伴奏" : undefined;
  const [options, setOptions] = useState<"sync" | "align" | "speed" | "segments" | null>(null);
  const [androidTab, setAndroidTab] = useState<"speed" | "sound" | "align" | null>(null);
  const rootRef = useRef<HTMLElement>(null);
  const speedRef = useRef<HTMLDivElement>(null);
  const segmentsRef = useRef<HTMLDivElement>(null);
  const syncRef = useRef<HTMLDivElement>(null);
  const alignRef = useRef<HTMLDivElement>(null);
  const soundRef = useRef<HTMLDivElement>(null);
  const segmentsPanelId = useId();
  const [practiceSegments, setPracticeSegments] = useState(() => readPracticeSegments(scoreId));
  const [segmentTarget, setSegmentTarget] = useState("");
  useEffect(() => setPracticeSegments(readPracticeSegments(scoreId)), [scoreId]);
  const segmentScoreKey = useMemo(() => practiceSegmentScoreKey(sections), [sections]);
  const segmentVisits = usePlaybackClock(state => state.guide?.visits);
  const [status, setStatus] = useState<"stopped" | "playing" | "paused">("stopped");
  const [transientFocusPaused, setTransientFocusPaused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [speed, setSpeed] = useState(() => info.speedRatio ?? 1);
  const [speedDraft, setSpeedDraft] = useState(() => String(info.speedRatio ?? 1));
  const changing = useRef<number | null>(null);
  const transportOwner = useId();
  const transportRevision = useRef(0);
  const playbackGeneration = useRef<number | null>(null);
  const volumes = usePracticeVolumes();
  const clickVolume = volumes.metronome;
  const volume = volumes.backing;
  const [loop, setLoop] = useState(info.loopA !== null && info.loopB !== null && info.loopB > info.loopA);
  const [start, setStart] = useState(info.loopA === null ? "" : String(info.loopA));
  const [end, setEnd] = useState(info.loopB === null ? "" : String(info.loopB));
  const [bpmDraft, setBpmDraft] = useState(String(info.bpm));
  const [offset, setOffset] = useState(String(info.syncOffset));
  const [tempoDraft, setTempoDraft] = useState("");
  const baseBpm = info.bpm;
  const committedOffset = info.syncOffset;
  const baseIsValid = isValidBackingBpm(baseBpm);
  const effectiveBpm = effectiveBackingBpm(baseBpm, speed);
  const bpmBounds = backingBpmBounds(baseBpm);
  const mismatchedScoreBpm = scoreBaseBpmMismatch(baseBpm, scoreBpm);
  useEffect(() => { setBpmDraft(String(info.bpm)); }, [info.bpm]);
  useEffect(() => { setOffset(String(info.syncOffset)); }, [info.syncOffset]);
  useEffect(() => {
    const next = info.speedRatio ?? 1;
    setSpeed(next);
    setSpeedDraft(String(next));
  }, [info.speedRatio]);
  const [guideFirstNote, setGuideFirstNote] = useState<number | null>(null);
  const [follow, setFollow] = useState<BackingFollow>({
    enabled: true, click: Boolean(autoClick), meter: initialMeter(sections),
    section: "all", tone: defaultTone,
  });
  const guideSections = sections.flatMap((section, index) => section.Bars.length ? [{ section, index }] : []);
  const canFollowSection = (section: string) => section === "all"
    ? guideSections.length > 0
    : section !== "" && guideSections.some((item) => item.index === Number(section));
  const guideEnabled = canFollowSection(follow.section);
  const following = follow.enabled && guideEnabled;
  const activeSyncTitle = !following
    ? "关"
    : follow.section === "all"
      ? "整谱"
      : (sections[Number(follow.section)] ? tabTitle(sections[Number(follow.section)]) : "六线谱");
  const alignDirty = isBackingAlignDirty(offset, bpmDraft, committedOffset, baseBpm);
  const soundChannels = { audition: guideSections.length > 0, backing: true, metronome: true };
  const soundHasMuted = hasMutedPracticeChannel(volumes, soundChannels);
  const soundSummary = formatPracticeVolumeSummary(volumes, soundChannels);

  function openPanel(next: "sync" | "align" | "speed" | "segments" | null) {
    setOptions(next);
    if (next !== null) onMixerOpenChange?.(false);
  }

  function setMixer(open: boolean) {
    if (open) setOptions(null);
    onMixerOpenChange?.(open);
  }
  const [duration, setDuration] = useState<number>();
  const [activeLoop, setActiveLoop] = useState<[number, number] | null>(null);
  const guideAction = usePlaybackClock((state) => state.guideAction);
  const mounted = useRef(false);
  const statusRef = useRef(status);
  statusRef.current = status;
  const audioAnchorRef = useRef<BackingClockAnchor | null>(null);
  const cuedPosition = useRef<number | null>(null);
  const [hasCued, setHasCued] = useState(false);
  const storedLoop = loop && start.trim() && end.trim() && Number(start) >= 0
    && Number(end) - Number(start) >= 0.1 && Number(end) <= (duration ?? 0)
    ? [Number(start), Number(end)] as [number, number] : null;
  const settingsDisabled = busy || exportDisabled || status !== "stopped";
  const playing = status === "playing";
  const shownLoop = status === "stopped" ? storedLoop : activeLoop;
  const segmentScope = JSON.stringify([info.trackName ?? "", duration === undefined ? null : Math.round(duration * 1000),
    segmentScoreKey, follow.section, baseBpm, committedOffset]);
  const segment = shownLoop && segmentVisits
    ? practiceSegmentBounds(segmentVisits, shownLoop, index => sections[index] ? tabTitle(sections[index]) : "六线谱")
    : null;
  const segmentKey = segment && practiceSegmentKey(segmentScope, segment.range);
  const savedSegment = practiceSegments.find(row => row.key === segmentKey);
  const segmentButtonLabel = segment && baseIsValid && effectiveBpm !== null && !savedSegment
    ? "保存练习段" : "分段练习";
  const goalMin = bpmBounds?.min ?? Math.ceil(baseBpm * 0.5);
  const goalMax = bpmBounds?.max ?? Math.floor(baseBpm * 1.5);
  const playLabel = playing ? "暂停" : status === "paused" || hasCued ? "继续播放" : "播放";

  useEffect(() => {
    mounted.current = true;
    setTransientFocusPaused(false);
    const saved = rememberedCueByScore.get(scoreId) ?? null;
    const initialCue = saved !== null && Number.isFinite(saved) && saved > 0 ? saved : null;
    cuedPosition.current = initialCue;
    setHasCued(initialCue !== null);
    usePlaybackClock.setState({ seconds: initialCue, duration: 0, guide: null, guideAction: null });
    let cancelled = false;
    void backingDurationCommand(scoreId).then((length) => {
      if (!cancelled) {
        setDuration(length);
        if (cuedPosition.current !== null && cuedPosition.current >= length) {
          cuedPosition.current = null;
          setHasCued(false);
          rememberedCueByScore.delete(scoreId);
          usePlaybackClock.setState({ duration: length, seconds: null });
        } else {
          usePlaybackClock.setState({ duration: length });
        }
      }
    }).catch(() => {
      // Playback still reports decoding errors if the user attempts to play.
    });
    return () => {
      cancelled = true;
      mounted.current = false;
      transportRevision.current += 1;
      const latest = usePlaybackClock.getState().seconds;
      const pos = statusRef.current !== "stopped" ? (latest ?? cuedPosition.current) : cuedPosition.current;
      if (pos !== null && Number.isFinite(pos) && pos > 0) {
        rememberedCueByScore.set(scoreId, pos);
      } else {
        rememberedCueByScore.delete(scoreId);
      }
      void stopBackingCommand(scoreId, transportOwner).catch(() => undefined);
      releaseAndroidAudio("backing");
      usePlaybackClock.setState({ guide: null, guideAction: null });
    };
  }, [scoreId, transportOwner]);

  useEffect(() => {
    if (!playing && !busy && !transientFocusPaused) releaseAndroidAudio("backing");
  }, [playing, busy, transientFocusPaused]);

  useEffect(() => subscribeAndroidAudioPause((position, detail) => {
    transportRevision.current += 1;
    if (position === null) return;
    setTransientFocusPaused(Boolean(detail?.resumable));
    audioAnchorRef.current = null;
    usePlaybackClock.setState({ seconds: position });
    statusRef.current = "paused";
    setStatus("paused");
  }), []);

  useEffect(() => subscribeAndroidAudioResume(({ scoreId: resumedScoreId, generation, position }) => {
    if (
      !mounted.current
      || resumedScoreId !== scoreId
      || playbackGeneration.current !== generation
      || statusRef.current !== "paused"
      || changing.current !== null
    ) {
      return;
    }
    setTransientFocusPaused(false);
    audioAnchorRef.current = null;
    usePlaybackClock.setState({ seconds: position });
    statusRef.current = "playing";
    setStatus("playing");
  }), [scoreId]);

  useEffect(() => {
    if (!playing || busy) {
      audioAnchorRef.current = null;
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let rafId = 0;
    const authoritativeDuration = duration ?? 0;
    if (!audioAnchorRef.current) {
      const seeded = usePlaybackClock.getState().seconds;
      if (seeded !== null && Number.isFinite(seeded)) {
        audioAnchorRef.current = {
          audioSeconds: seeded,
          perfMs: performance.now(),
          speed,
          loopRange: activeLoop,
          duration: authoritativeDuration,
        };
      }
    }
    function tick() {
      if (cancelled) return;
      const anchor = audioAnchorRef.current;
      if (anchor && !changing.current) {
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
      if (changing.current) { timer = setTimeout(poll, 120); return; }
      const requestedRevision = transportRevision.current;
      const requestedGeneration = playbackGeneration.current;
      try {
        const progress = await backingPositionCommand(scoreId, requestedGeneration ?? undefined);
        if (cancelled) return;
        if (
          requestedRevision !== transportRevision.current
          || (progress.scoreId !== undefined && progress.scoreId !== scoreId)
          || (requestedGeneration !== null && progress.generation !== undefined && progress.generation !== requestedGeneration)
        ) {
          timer = setTimeout(poll, 120);
          return;
        }
        audioAnchorRef.current = {
          audioSeconds: progress.position,
          perfMs: performance.now(),
          speed,
          loopRange: activeLoop,
          duration: authoritativeDuration,
        };
        usePlaybackClock.setState({ seconds: progress.position });
        if (progress.finished) {
          audioAnchorRef.current = null;
          cuedPosition.current = null;
          setHasCued(false);
          rememberedCueByScore.delete(scoreId);
          usePlaybackClock.setState({ guide: null });
          setStatus("stopped");
        } else {
          timer = setTimeout(poll, 200);
        }
      } catch (error) {
        if (cancelled) return;
        if (requestedRevision !== transportRevision.current) { timer = setTimeout(poll, 120); return; }
        audioAnchorRef.current = null;
        usePlaybackClock.setState({ guide: null });
        setStatus("stopped");
        message(String(error), true);
      }
    }
    // Sync right away on resume so the interpolation anchor locks to the audio clock immediately.
    timer = setTimeout(poll, 40);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      cancelAnimationFrame(rafId);
    };
  }, [playing, busy, speed, activeLoop, duration, scoreId, message]);

  function stillCurrent(operation: number) {
    return mounted.current && operation === transportRevision.current;
  }

  function requireCurrent(operation: number) {
    if (!stillCurrent(operation)) throw new Error("播放操作已取消。");
  }

  async function change(action: (operation: number) => Promise<void>, supersede = false) {
    if (changing.current !== null && !supersede) return;
    const operation = ++transportRevision.current;
    changing.current = operation;
    setTransientFocusPaused(false);
    setBusy(true);
    try {
      await action(operation);
    } catch (error) {
      if (stillCurrent(operation)) message(String(error), true);
    } finally {
      if (changing.current === operation) {
        changing.current = null;
        if (mounted.current) setBusy(false);
      }
    }
  }

  async function claimPlayback(operation: number, continuePlaying: boolean) {
    requireCurrent(operation);
    const expectedGeneration = continuePlaying ? playbackGeneration.current : null;
    if (continuePlaying && expectedGeneration === null) throw new Error("伴奏尚未开始播放。");
    const generation = await beginBackingCommand(scoreId, transportOwner, expectedGeneration);
    requireCurrent(operation);
    playbackGeneration.current = generation;
    return generation;
  }

  async function startPlayback(operation: number, loopRange: [number, number] | null, options: StartOptions = {}) {
    const { paused = false, position, offset: offsetOverride, speed: speedOverride = speed,
      bpm: bpmOverride = baseBpm, follow: config = follow } = options;
    const generation = await claimPlayback(operation, status === "playing");
    if (!paused) await acquireAndroidAudio("backing", backgroundTitle);
    requireCurrent(operation);
    const offsetValue = offsetOverride ?? committedOffset;
    const canSync = isValidBackingBpm(bpmOverride)
      && Number.isFinite(offsetValue) && offsetValue >= -600 && offsetValue <= 36_000;
    const wantsClick = config.click;
    const wantsGuide = config.enabled && canFollowSection(config.section);
    const hasGuide = canSync && wantsGuide;
    // Keep a silent click lane so toggling it never restarts the stream.
    const sync = canSync ? {
      bpm: bpmOverride, offset: offsetValue,
      click: [config.meter, wantsClick ? readPracticeGain("metronome") : 0] as [number, number],
      guide: hasGuide ? {
        scoreId, revision, section: config.section === "all" ? null : Number(config.section),
        tone: config.tone,
      } : null,
    } : null;
    if (!canSync && (wantsGuide || wantsClick)) message("伴奏仍可播放；请设置有效 BPM 和对齐偏移以启用联动。", true);
    const started = await startBackingCommand({
      generation,
      speed: speedOverride,
      loopRange,
      volume: volumePercentToGain(volume),
      sync,
      paused,
      position,
    });
    requireCurrent(operation);
    setDuration(started.duration);
    setGuideFirstNote(started.guideFirstNote);
    setActiveLoop(loopRange);
    audioAnchorRef.current = paused ? null : {
      audioSeconds: started.position,
      perfMs: performance.now(),
      speed: speedOverride,
      loopRange,
      duration: started.duration,
    };
    usePlaybackClock.setState({
      duration: started.duration, seconds: started.position,
      guide: started.guideVisits.length ? { visits: started.guideVisits, loop: loopRange } : null,
    });
    statusRef.current = paused ? "paused" : "playing";
    setStatus(statusRef.current);
  }

  const previewRef = useRef<{ key: string; visits: GuideVisit[]; firstNote: number | null } | null>(null);
  const alignPanelVisible = options === "align" || (compactAndroid && androidTab === "align");
  const draftOffsetNum = Number(offset);
  const previewOffset = alignPanelVisible && offset.trim() !== "" && Number.isFinite(draftOffsetNum)
    ? draftOffsetNum : committedOffset;
  const idlePreview = status === "stopped" && following && guideEnabled
    && baseIsValid && Number.isFinite(previewOffset) && previewOffset >= -600 && previewOffset <= 36_000;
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
      setGuideFirstNote(firstNote);
      const current = usePlaybackClock.getState().seconds;
      const seconds = cuedPosition.current ?? (current !== null && current < (duration ?? Infinity) ? current : idleA ?? 0);
      usePlaybackClock.setState({
        seconds, guide: visits.length ? { visits, loop: previewLoop, idle: true } : null,
      });
    };
    if (previewRef.current?.key === key) {
      show(previewRef.current.visits, previewRef.current.firstNote);
      return;
    }
    let cancelled = false;
    void previewBackingGuideCommand({
      scoreId, revision, section: follow.section === "all" ? null : Number(follow.section),
      bpm: baseBpm, offset: previewOffset,
    }).then(({ guideVisits, guideFirstNote: firstNote }) => {
      if (cancelled || changing.current) return;
      previewRef.current = { key, visits: guideVisits, firstNote };
      show(guideVisits, firstNote);
    }).catch(() => {
      if (!cancelled && !changing.current) usePlaybackClock.setState({ guide: null });
    });
    return () => { cancelled = true; };
  }, [status, idlePreview, scoreId, revision, follow.section, baseBpm, previewOffset, idleA, idleB, duration, busy]);

  const handleGuideAction = useEffectEvent((guideAction: GuideAction) => {
    usePlaybackClock.setState({ guideAction: null });
    if (busy || exportDisabled || !duration) return;
    const stopped = status === "stopped";
    void change(async (operation) => {
      if (guideAction.kind === "seek") {
        const seconds = Math.max(0, guideAction.seconds);
        const [min, max] = (stopped ? storedLoop : activeLoop) ?? [0, duration];
        if (seconds < min || seconds >= max) throw new Error(androidPractice ? "该小节起点超出当前播放范围。请点「选小节循环」重设范围。" : "该小节起点超出当前播放范围，可拖选或用 Shift + 点击重设循环。");
        if (stopped) {
          cuedPosition.current = seconds > 0 ? seconds : null;
          setHasCued(seconds > 0);
        }
        else await seekBackingCommand(scoreId, transportOwner, seconds, playbackGeneration.current ?? undefined);
        if (stillCurrent(operation)) {
          if (audioAnchorRef.current) {
            audioAnchorRef.current = { ...audioAnchorRef.current, audioSeconds: seconds, perfMs: performance.now() };
          }
          usePlaybackClock.setState({ seconds });
        }
      } else {
        const range: [number, number] = [
          Math.max(0, guideAction.range[0]), Math.min(duration, guideAction.range[1]),
        ];
        if (range[1] - range[0] < 0.1) throw new Error("所选小节与伴奏重叠不足 0.1 秒。");
        if (stopped) {
          cuedPosition.current = range[0] > 0 ? range[0] : null;
          setHasCued(range[0] > 0);
          usePlaybackClock.setState(({ guide }) => ({
            seconds: range[0], guide: guide ? { ...guide, loop: range } : null,
          }));
        } else {
          await startPlayback(operation, range, { paused: status === "paused" });
        }
        if (!mounted.current) return;
        setStart(String(range[0]));
        setEnd(String(range[1]));
        setLoop(true);
        await saveSettings(baseBpm, Number(offset), range);
        message("已按所选小节设置循环。");
      }
    });
  });
  useEffect(() => {
    if (guideAction) handleGuideAction(guideAction);
  }, [guideAction]);

  function savePracticeSegment() {
    if (!segment || !segmentKey || busy || exportDisabled || !baseIsValid || effectiveBpm === null) return;
    const targetBpm = Number(segmentTarget.trim() || savedSegment?.targetBpm || effectiveBpm);
    if (!Number.isInteger(targetBpm) || targetBpm < goalMin || targetBpm > goalMax) {
      message(`目标 BPM 须在 ${goalMin}–${goalMax} 之间。`, true);
      return;
    }
    const next = updatePracticeSegment(practiceSegments, {
      key: segmentKey, scope: segmentScope, ...segment, speed, targetBpm,
    });
    try {
      writePracticeSegments(scoreId, next);
      setPracticeSegments(next);
      setSegmentTarget(String(targetBpm));
      message("已记录这个小节范围、当前速度与目标 BPM。");
    } catch (error) { message(String(error), true); }
  }

  function resumePracticeSegment(entry: PracticeSegment) {
    if (busy || exportDisabled || changing.current || status !== "stopped" || !duration) return;
    if (!following || !baseIsValid || entry.scope !== segmentScope || entry.range[1] > duration) {
      message("伴奏、谱面或联动设置已改变，请重新圈选小节后保存。", true);
      return;
    }
    void change(async () => {
      const range = entry.range;
      await saveSettings(baseBpm, committedOffset, range, entry.speed);
      if (!mounted.current) return;
      setStart(String(range[0]));
      setEnd(String(range[1]));
      setLoop(true);
      setSpeed(entry.speed);
      setSpeedDraft(String(entry.speed));
      setSegmentTarget(String(entry.targetBpm));
      cuedPosition.current = range[0];
      setHasCued(true);
      usePlaybackClock.setState(({ guide }) => ({
        seconds: range[0], guide: guide ? { ...guide, loop: range } : null,
      }));
      setOptions(null);
      message(`已恢复练习段 · 当前约 ${Math.round(baseBpm * entry.speed)} / 目标 ${entry.targetBpm} BPM。按播放继续。`);
    });
  }

  function removePracticeSegment(entry: PracticeSegment) {
    try {
      const next = practiceSegments.filter(row => row.key !== entry.key);
      writePracticeSegments(scoreId, next);
      setPracticeSegments(next);
    } catch (error) { message(String(error), true); }
  }

  function togglePlayback() {
    void change(async (operation) => {
      if (status === "stopped") {
        const loopRange = settingsRange();
        const from = cuedPosition.current;
        const position = from !== null && loopRange && (from < loopRange[0] || from >= loopRange[1])
          ? loopRange[0] : from ?? undefined;
        await startPlayback(operation, loopRange, { position });
        cuedPosition.current = null;
        setHasCued(false);
      } else {
        const generation = playing ? playbackGeneration.current : await claimPlayback(operation, false);
        if (!playing) await acquireAndroidAudio("backing", backgroundTitle);
        requireCurrent(operation);
        if (generation === null) return;
        await pauseBackingCommand(playing, generation);
        requireCurrent(operation);
        statusRef.current = playing ? "paused" : "playing";
        setStatus(statusRef.current);
      }
    });
  }

  function setIdleCue(seconds: number, range: [number, number] | null) {
    cuedPosition.current = seconds;
    setHasCued(seconds > 0);
    usePlaybackClock.setState(({ guide }) => ({ seconds, guide: guide ? { ...guide, loop: range } : null }));
  }

  function markLoopPoint(point: "A" | "B") {
    void change(async (operation) => {
      if (status === "stopped") {
        if (!duration) return;
        const cue = cuedPosition.current ?? usePlaybackClock.getState().seconds ?? storedLoop?.[0] ?? 0;
        const here = Math.round(Math.max(0, Math.min(duration, cue)) * 1000) / 1000;
        const previousA = start.trim() ? Number(start) : undefined;
        const previousB = end.trim() ? Number(end) : undefined;
        if (point === "A") {
          const range: [number, number] | null = previousB !== undefined && previousB - here >= 0.1
            ? [here, previousB] : null;
          if (range || storedLoop) await saveSettings(baseBpm, committedOffset, range);
          if (!mounted.current) return;
          setStart(String(here));
          if (!range) setEnd("");
          setLoop(range !== null);
          setIdleCue(here, range);
          message(`已标记 A：${formatTime(here)}。拖动进度条再设 B，播放不会自动开始。`);
        } else {
          if (previousA === undefined) throw new Error("请先在进度条上定位并设置 A 点。");
          if (here - previousA < 0.1) throw new Error("B 点需在 A 点之后至少 0.1 秒。");
          const range: [number, number] = [previousA, here];
          await saveSettings(baseBpm, committedOffset, range);
          if (!mounted.current) return;
          setEnd(String(here));
          setLoop(true);
          setIdleCue(previousA, range);
          message(`循环已就绪：${formatTime(previousA)} → ${formatTime(here)}。按播放开始。`);
        }
        return;
      }
      const { position } = await backingPositionCommand(scoreId, playbackGeneration.current ?? undefined);
      if (!mounted.current) return;
      const here = Math.floor(position * 1000) / 1000;
      const previousA = start.trim() ? Number(start) : Number.NaN;
      const previousB = end.trim() ? Number(end) : Number.NaN;
      const paused = status === "paused";

      if (point === "A") {
        const keepB = Number.isFinite(previousB) && previousB > here + 0.4;
        const range: [number, number] | null = keepB ? [here, previousB] : null;
        if (range || activeLoop) {
          await startPlayback(operation, range, { paused, position: here });
        }
        setStart(String(here));
        if (!keepB) setEnd("");
        setLoop(keepB);
        if (range || activeLoop) await saveSettings(baseBpm, committedOffset, range);
        message(`已设置循环起点 A：${formatTime(here)}。`);
        return;
      }

      const b = Math.min(duration ?? Math.max(0.5, here), Math.max(0.5, here));
      if (b < 0.1) throw new Error("伴奏太短，无法设置循环。");
      const a = Number.isFinite(previousA) && b > previousA + 0.4 ? previousA : Math.max(0, b - 8);
      const range: [number, number] = [a, b];
      await startPlayback(operation, range, { paused });
      if (!mounted.current) return;
      setStart(String(a));
      setEnd(String(b));
      setLoop(true);
      await saveSettings(baseBpm, committedOffset, range);
      message(`已开启 A–B 循环：${formatTime(a)} → ${formatTime(b)}。`);
    });
  }

  function settingsRange(): [number, number] | null {
    if (status !== "stopped") return activeLoop;
    if (!loop) return null;
    if (!start.trim() || !end.trim()) throw new Error("请填写循环的 A 点和 B 点。");
    return [Number(start), Number(end)];
  }

  async function resumeAt(operation: number, position: number, nextOffset: number, nextSpeed: number, nextBpm = baseBpm, config = follow) {
    await startPlayback(operation, activeLoop, { paused: status === "paused", position, offset: nextOffset,
      speed: nextSpeed, bpm: nextBpm, follow: config });
  }

  function updateFollow(patch: Partial<BackingFollow>) {
    if (busy || exportDisabled) return;
    const next = { ...follow, ...patch };
    if (next.enabled && !canFollowSection(next.section) && guideSections.length) next.section = "all";
    const nextActive = next.enabled && canFollowSection(next.section);
    if (next.enabled && !nextActive) {
      next.enabled = false;
      if (patch.enabled) {
        setOptions("sync");
        message("当前没有可联动的六线谱。节拍器可单独开启同步跟拍。");
        return;
      }
    }
    void change(async (operation) => {
      if (status !== "stopped" && (following || nextActive || patch.meter !== undefined)) {
        const { position } = await backingPositionCommand(scoreId, playbackGeneration.current ?? undefined);
        await resumeAt(operation, position, committedOffset, speed, baseBpm, next);
      }
      if (!mounted.current) return;
      setFollow(next);
      if (patch.tone) onToneChange?.(patch.tone);
      if (patch.enabled !== undefined) message(nextActive ? "已开启伴奏与谱面联动。" : "已关闭谱面联动。");
    });
  }

  // Mixer, settings and reset all write to the same channel.
  const applyClickVolume = useEffectEvent(() => {
    if (status === "stopped" || !follow.click) return;
    void setBackingClickGainCommand(volumePercentToGain(clickVolume))
      .catch(error => { if (mounted.current) message(String(error), true); });
  });
  useEffect(() => { applyClickVolume(); }, [clickVolume]);

  function setClick(next: boolean) {
    if (busy || exportDisabled) return;
    if (next && (!baseIsValid || !Number.isFinite(committedOffset) || committedOffset < -600 || committedOffset > 36_000)) {
      if (compactAndroid) setAndroidTab("align");
      else openPanel("align");
      message("请先设置有效的伴奏原速 BPM 和对齐偏移。", true);
      return;
    }
    void change(async () => {
      if (status !== "stopped") await setBackingClickGainCommand(next ? volumePercentToGain(clickVolume) : 0);
      if (!mounted.current) return;

      setFollow((previous) => ({ ...previous, click: next }));
    });
  }

  function applySpeed(value: number, feedback?: string) {
    if (busy || exportDisabled) return;
    void change(async (operation) => {
      if (!Number.isFinite(value) || value < 0.5 || value > 1.5) throw new Error("伴奏倍率须在 0.50x 至 1.50x 之间。");
      if (!baseIsValid) throw new Error("原速须在 24 至 240 BPM 之间。");
      const next = roundBackingSpeed(value);
      if (next === speed && next === (info.speedRatio ?? 1)) {
        if (feedback) message(feedback);
        return;
      }
      const range = settingsRange();
      if (status !== "stopped" && next !== speed) {
        const { position } = await backingPositionCommand(scoreId, playbackGeneration.current ?? undefined);
        await resumeAt(operation, position, committedOffset, next, baseBpm);
      }
      if (!mounted.current) return;
      setSpeed(next);
      setSpeedDraft(String(next));
      await saveSettings(baseBpm, committedOffset, range, next);
      if (mounted.current) {
        setTempoDraft("");
        message(feedback ?? `伴奏速度已设为 ${next.toFixed(2)}x（约 ${Math.round(baseBpm * next)} BPM）。`);
      }
    });
  }

  function applyTargetBpm(rawText: string, clearTempoDraft = false) {
    if (busy || exportDisabled || !baseIsValid) return false;
    const text = rawText.trim();
    if (!text) return false;
    const target = Number(text);
    if (!Number.isFinite(target) || target <= 0) {
      message("请输入有效的目标练习 BPM。", true);
      return false;
    }
    const coupled = computeCoupledBackingSpeed(baseBpm, Math.round(target));
    if (!coupled) return false;
    const feedback = coupled.clamped
      ? `伴奏变速范围为 0.50x–1.50x（对应 ${coupled.minBpm}–${coupled.maxBpm} BPM），已调整为 ${coupled.effectiveBpm} BPM（${coupled.speed.toFixed(2)}x）。`
      : `伴奏速度已设为 ${coupled.speed.toFixed(2)}x（约 ${coupled.effectiveBpm} BPM）。`;
    if (clearTempoDraft) setTempoDraft("");
    applySpeed(coupled.speed, feedback);
    return true;
  }

  function applyBaseBpm(nextBpm: number) {
    if (busy || exportDisabled) return;
    void change(async (operation) => {
      if (!isValidBackingBpm(nextBpm)) throw new Error("原速须在 24 至 240 BPM 之间。");
      if (nextBpm === baseBpm) {
        setBpmDraft(String(nextBpm));
        return;
      }
      const range = settingsRange();
      if (status !== "stopped") {
        const { position } = await backingPositionCommand(scoreId, playbackGeneration.current ?? undefined);
        await resumeAt(operation, position, committedOffset, speed, nextBpm);
      }
      if (!mounted.current) return;
      setBpmDraft(String(nextBpm));
      await saveSettings(nextBpm, committedOffset, range, speed);
      if (mounted.current) {
        setTempoDraft("");
        message(`已将伴奏原速恢复为 ${nextBpm} BPM（当前 ${speed.toFixed(2)}x · 约 ${Math.round(nextBpm * speed)} BPM）。`);
      }
    });
  }

  function updateOffset(value: number, firstNote?: boolean) {
    if (busy || exportDisabled) return;
    void change(async (operation) => {
      const position = status === "stopped" ? null
        : (await backingPositionCommand(scoreId, playbackGeneration.current ?? undefined)).position;
      if (firstNote !== undefined && position === null) return;
      const next = Math.round((firstNote === undefined ? value : (position ?? 0) - (firstNote ? guideFirstNote ?? 0 : 0)) * 1000) / 1000;
      if (!Number.isFinite(next) || next < -600 || next > 36_000) throw new Error("对齐偏移超出支持范围。");
      const range = settingsRange();
      if (position !== null && (following || autoClick)) await resumeAt(operation, position, next, speed);
      if (!mounted.current) return;
      setOffset(String(next));
      await saveSettings(baseBpm, next, range);
      if (mounted.current) message(`伴奏对齐偏移：${next.toFixed(2)} 秒。`);
    });
  }

  function alignToPosition(firstNote: boolean) {
    if (status === "stopped" || (firstNote && guideFirstNote === null)) return;
    updateOffset(0, firstNote);
  }

  function persistAlignSettings() {
    const parsed = parseBackingAlignDraft(offset, bpmDraft);
    if (!parsed.ok) {
      message(parsed.error, true);
      return;
    }
    if (loop && (!start.trim() || !end.trim())) {
      message("请填写启用的循环 A 点和 B 点。", true);
      return;
    }
    void change(async () => {
      await saveSettings(parsed.bpm, parsed.syncOffset, loop ? [Number(start), Number(end)] : null, speed);
      if (mounted.current) {
        setOffset(String(parsed.syncOffset));
        setBpmDraft(String(parsed.bpm));
      }
    });
  }

  function cancelAlignDraft() {
    setOffset(String(committedOffset));
    setBpmDraft(String(baseBpm));
    message("已还原未保存的对齐与原速修改。");
  }

  function persistLoopSettings() {
    if (!baseIsValid) {
      message("伴奏原速须在 24 至 240 BPM 之间。", true);
      return;
    }
    if (loop && (!start.trim() || !end.trim())) {
      message("请填写启用的循环 A 点和 B 点。", true);
      return;
    }
    void change(() => saveSettings(baseBpm, committedOffset, loop ? [Number(start), Number(end)] : null, speed));
  }

  const toggleHotkey = useEffectEvent(() => {
    if (!busy && !exportDisabled) togglePlayback();
  });

  const restartLoopHotkey = useEffectEvent(() => {
    if (busy || exportDisabled) return;
    if (status === "stopped") {
      const seconds = storedLoop?.[0] ?? 0;
      cuedPosition.current = seconds > 0 ? seconds : null;
      setHasCued(seconds > 0);
      if (seconds <= 0) rememberedCueByScore.delete(scoreId);
      usePlaybackClock.setState({ seconds });
      return;
    }
    const target = activeLoop?.[0] ?? 0;
    void change(async (operation) => {
      await seekBackingCommand(scoreId, transportOwner, target, playbackGeneration.current ?? undefined);
      if (stillCurrent(operation)) {
        if (audioAnchorRef.current) {
          audioAnchorRef.current = { ...audioAnchorRef.current, audioSeconds: target, perfMs: performance.now() };
        }
        usePlaybackClock.setState({ seconds: target });
      }
    });
  });

  const loopHotkey = useEffectEvent((action: "A" | "B" | "clear") => {
    if (busy || exportDisabled) return;
    if (action === "clear") {
      if (start !== "" || end !== "" || loop || shownLoop) clearLoop();
      return;
    }
    if (!duration) return;
    if (action === "B" && status === "stopped" && !start.trim()) return;
    markLoopPoint(action);
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.isComposing) return;
      if (event.code === "Space" && !isPracticeHotkeyBlocked(document, false) && consumePostDialogSpaceGuard(event.target)) {
        event.preventDefault();
        if (event.target instanceof HTMLElement) event.target.blur();
        if (!event.repeat) toggleHotkey();
        return;
      }
      const targetIsInteractive =
        event.target instanceof Element &&
        Boolean(event.target.closest("input, textarea, select, button, [contenteditable], [role=slider]"));
      if (isPracticeHotkeyBlocked(document, targetIsInteractive)) return;
      if (event.code === "Space") {
        event.preventDefault();
        if (!event.repeat) toggleHotkey();
      } else if (event.key === "Home" || event.key.toLowerCase() === "r") {
        event.preventDefault();
        restartLoopHotkey();
      } else if (event.key === "[") {
        event.preventDefault();
        loopHotkey("A");
      } else if (event.key === "]") {
        event.preventDefault();
        loopHotkey("B");
      } else if (event.key === "\\") {
        event.preventDefault();
        loopHotkey("clear");
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (!compactAndroid || !androidTab) return;
    function dismissOutside(event: PointerEvent) {
      if (
        event.target instanceof Element &&
        !rootRef.current?.contains(event.target) &&
        !event.target.closest("[data-radix-popper-content-wrapper], [role=listbox]")
      ) {
        setAndroidTab(null);
      }
    }
    function dismissOnEscape(event: KeyboardEvent) {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        (event.target instanceof Element && event.target.closest("[role=listbox]"))
      ) {
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      setAndroidTab(null);
    }
    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("keydown", dismissOnEscape, true);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("keydown", dismissOnEscape, true);
    };
  }, [compactAndroid, androidTab]);

  function stopPlayback() {
    void change(async () => {
      playbackGeneration.current = null;
      await stopBackingCommand(scoreId, transportOwner);
      if (!mounted.current) return;
      cuedPosition.current = null;
      setHasCued(false);
      rememberedCueByScore.delete(scoreId);
      statusRef.current = "stopped";
      setStatus("stopped");
      usePlaybackClock.setState({ seconds: storedLoop?.[0] ?? 0, guide: null, guideAction: null });
    }, true);
  }

  function clearLoop() {
    void change(async (operation) => {
      if (status !== "stopped" && activeLoop) {
        const { position } = await backingPositionCommand(scoreId, playbackGeneration.current ?? undefined);
        await startPlayback(operation, null, { paused: status === "paused", position });
      }
      if (!mounted.current) return;
      setLoop(false);
      setStart("");
      setEnd("");
      await saveSettings(baseBpm, committedOffset, null);
      message("已清除 A–B 循环。");
    });
  }

  const controlsDisabled = busy || exportDisabled;
  const exactLoopEditor = (
    <BackingExactLoopEditor
      loop={loop}
      setLoop={setLoop}
      start={start}
      setStart={setStart}
      end={end}
      setEnd={setEnd}
      duration={duration}
      settingsDisabled={settingsDisabled}
      persistSettings={persistLoopSettings}
    />
  );

  const speedPanelBody = (
    <BackingSpeedPanel
      baseBpm={baseBpm}
      baseIsValid={baseIsValid}
      effectiveBpm={effectiveBpm}
      speed={speed}
      speedDraft={speedDraft}
      setSpeedDraft={setSpeedDraft}
      tempoDraft={tempoDraft}
      setTempoDraft={setTempoDraft}
      bpmBounds={bpmBounds}
      mismatchedScoreBpm={mismatchedScoreBpm}
      disabled={controlsDisabled}
      applySpeed={applySpeed}
      applyTargetBpm={applyTargetBpm}
      applyBaseBpm={applyBaseBpm}
    />
  );

  const segmentsPanelBody = (
    <BackingSegmentsPanel
      androidPractice={androidPractice}
      segment={segment}
      baseBpm={baseBpm}
      baseIsValid={baseIsValid}
      effectiveBpm={effectiveBpm}
      goalMin={goalMin}
      goalMax={goalMax}
      segmentTarget={segmentTarget}
      setSegmentTarget={setSegmentTarget}
      savedSegment={savedSegment}
      practiceSegments={practiceSegments}
      following={following}
      segmentScope={segmentScope}
      duration={duration}
      status={status}
      disabled={controlsDisabled}
      savePracticeSegment={savePracticeSegment}
      resumePracticeSegment={resumePracticeSegment}
      removePracticeSegment={removePracticeSegment}
      exactLoopEditor={exactLoopEditor}
    />
  );

  const syncPanelBody = (
    <BackingSyncPanel
      guideSections={guideSections}
      following={following}
      follow={follow}
      guideEnabled={guideEnabled}
      guideFirstNote={guideFirstNote}
      previewOffset={previewOffset}
      disabled={controlsDisabled}
      updateFollow={updateFollow}
    />
  );

  const soundPanelBody = (
    <BackingSoundPanel
      hasGuideSections={guideSections.length > 0}
      follow={follow}
      disabled={controlsDisabled}
      message={message}
      updateFollow={updateFollow}
    />
  );

  const alignPanelBody = (
    <BackingAlignPanel
      status={status}
      playing={playing}
      disabled={controlsDisabled}
      settingsDisabled={settingsDisabled}
      guideFirstNote={guideFirstNote}
      committedOffset={committedOffset}
      offset={offset}
      setOffset={setOffset}
      bpmDraft={bpmDraft}
      setBpmDraft={setBpmDraft}
      mismatchedScoreBpm={mismatchedScoreBpm}
      alignDirty={alignDirty}
      hasGuideSections={guideSections.length > 0}
      restartLoopHotkey={restartLoopHotkey}
      togglePlayback={togglePlayback}
      alignToPosition={alignToPosition}
      updateOffset={updateOffset}
      applyBaseBpm={applyBaseBpm}
      persistAlignSettings={persistAlignSettings}
      cancelAlignDraft={cancelAlignDraft}
      exactLoopEditor={exactLoopEditor}
    />
  );

  const loopButtons = (
    <div className="practice-backing-loop" data-loop-active={shownLoop ? "" : undefined}>
      <ButtonGroup aria-label="设置 A–B 循环">
        <Button size="xs" variant="outline" type="button" disabled={busy || exportDisabled || !duration}
          aria-label={start ? `设置 A 点，当前 ${formatTime(Number(start))}` : "设置循环起点 A"}
          title={start ? `循环起点 A：${formatTime(Number(start))}（快捷键 [）` : "将当前位置设为循环起点（快捷键 [）"}
          onClick={() => markLoopPoint("A")}>
          <Repeat2 className="size-3 opacity-75" aria-hidden="true" />
          <span className="tabular-nums">{start ? `A ${formatCompactLoopTime(Number(start))}` : "设 A"}</span>
        </Button>
        <Button size="xs" variant="outline" type="button" disabled={busy || exportDisabled || !duration || (status === "stopped" && !start.trim())}
          aria-label={end ? `设置 B 点，当前 ${formatTime(Number(end))}` : "设置循环终点 B"}
          title={end
            ? `循环终点 B：${formatTime(Number(end))}（快捷键 ]）`
            : status === "stopped" ? "设置 B 点，等按播放后再循环（快捷键 ]）" : "将当前位置设为 B 点并立即循环（快捷键 ]）"}
          onClick={() => markLoopPoint("B")}>
          <span className="tabular-nums">{end ? `B ${formatCompactLoopTime(Number(end))}` : "设 B"}</span>
        </Button>
        <Button size="icon-xs" variant="outline" type="button" aria-label="清除 A–B 循环" title="清除 A–B 循环（快捷键 \）"
          disabled={busy || exportDisabled || !(start !== "" || end !== "" || loop || shownLoop)}
          onClick={clearLoop}>
          <X aria-hidden="true" />
        </Button>
      </ButtonGroup>
    </div>
  );

  const meterButton = (
    <Button type="button" size="xs" className="practice-dock-button" aria-pressed={follow.click} variant="outline"
      disabled={busy || exportDisabled} onClick={() => setClick(!follow.click)}
      title={`伴奏同步跟拍（${follow.meter === 6 ? "6/8" : `${follow.meter}/4`}），暂停和循环与伴奏同步`}>
      {follow.click && status === "playing" && <BackingBeat beats={follow.meter} bpm={baseBpm} offset={committedOffset} />}
      <span>{follow.click ? (status === "playing" ? `${follow.meter === 6 ? "6/8" : `${follow.meter}/4`}` : "跟拍 ✓") : "节拍器"}</span>
    </Button>
  );

  const speedButtonLabel = effectiveBpm !== null
    ? `${speed.toFixed(2)}x · ${effectiveBpm} BPM`
    : `${speed.toFixed(2)}x`;

  return (
    <section ref={rootRef} id="backing" className="practice-backing" data-android-backing={compactAndroid || undefined} aria-label="伴奏">
      <div className="practice-backing-main">
        <div className="practice-transport" role="group" aria-label="伴奏播放">
          <Button id="backing-restart" type="button" size="icon-xs" aria-label="回到起点" variant="outline"
            disabled={busy || exportDisabled || status === "stopped"} title="R / Home 回到循环起点"
            onClick={() => restartLoopHotkey()}><SkipBack aria-hidden="true" /></Button>
          <Button id="backing-play" size="xs" type="button" disabled={busy || exportDisabled}
            aria-pressed={playing}
            data-playing={playing || undefined}
            onClick={togglePlayback} title={playLabel + "伴奏（空格）"}>
            {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
            {busy && status === "stopped"
              ? "准备中…"
              : playing
                ? "暂停伴奏"
                : status === "paused" || hasCued
                  ? "继续伴奏"
                  : "播放伴奏"}
          </Button>
          <Button id="backing-stop" type="button" size="icon-xs" variant="outline" disabled={!busy && status === "stopped" && !hasCued}
            title="停止伴奏并回到起点" aria-label="停止伴奏" onClick={stopPlayback}><Square aria-hidden="true" /></Button>
        </div>
        <BackingProgress canSeek={!busy && !exportDisabled}
          loopRange={shownLoop} restrictLoop={status !== "stopped"}
          seek={(seconds) => change(async (operation) => {
            if (status === "stopped") {
              cuedPosition.current = seconds > 0 ? seconds : null;
              setHasCued(seconds > 0);
            } else await seekBackingCommand(scoreId, transportOwner, seconds, playbackGeneration.current ?? undefined);
            if (stillCurrent(operation)) {
              if (audioAnchorRef.current) {
                audioAnchorRef.current = { ...audioAnchorRef.current, audioSeconds: seconds, perfMs: performance.now() };
              }
              usePlaybackClock.setState({ seconds });
            }
          })} />
      </div>

      {compactAndroid ? (
        <>
          <div className="practice-android-strip" aria-label="常用练琴控制">
            <Button size="xs" variant="outline" type="button" id="backing-speed"
              className="practice-dock-button"
              aria-expanded={androidTab === "speed"} disabled={busy || exportDisabled}
              onClick={() => setAndroidTab((tab) => tab === "speed" ? null : "speed")}>
              <span className="tabular-nums">{speed.toFixed(2)}x{effectiveBpm !== null ? ` · ${effectiveBpm}` : ""}</span>
              {mismatchedScoreBpm !== null && <span className="practice-status-dot practice-status-dot-warn" aria-hidden="true" />}
              <ChevronDown className="size-3 opacity-75" aria-hidden="true" />
            </Button>
            {meterButton}
            {onTogglePracticeScroll && (
              <Button type="button" size="xs" variant="outline" className="practice-dock-button"
                aria-pressed={practiceScroll} onClick={onTogglePracticeScroll}>
                {practiceScroll ? <Pause aria-hidden="true" /> : <ArrowDownToLine aria-hidden="true" />}
                {practiceScroll ? "暂停" : "滚屏"}
              </Button>
            )}
            {segmentButtonLabel === "保存练习段" && androidTab !== "speed" && (
              <Button type="button" size="xs" variant="outline" className="practice-dock-button whitespace-nowrap"
                disabled={busy || exportDisabled} onClick={() => { setSegmentTarget(""); setAndroidTab("speed"); }}>
                保存练习段
              </Button>
            )}
            <Button type="button" size="xs" variant="outline" className="practice-dock-button android-backing-more whitespace-nowrap"
              aria-expanded={androidTab !== null}
              onClick={() => setAndroidTab((tab) => tab ? null : "speed")}>
              <SlidersHorizontal aria-hidden="true" />
              设置
            </Button>
          </div>

          {androidTab && (
            <div className="practice-android-sheet" data-dock-popover="nonmodal" aria-label="练琴控制面板">
              <div className="practice-android-tabs" role="tablist" aria-label="练琴设置分类">
                {([
                  ["speed", "速度与循环"],
                  ["sound", "声音与联动"],
                  ["align", "对齐与伴奏"],
                ] as const).map(([key, label]) => (
                  <button key={key} type="button" role="tab" aria-selected={androidTab === key}
                    className="practice-android-tab"
                    onClick={() => setAndroidTab(key)}>
                    {label}
                    {key === "speed" && mismatchedScoreBpm !== null && (
                      <span className="practice-status-dot practice-status-dot-warn" aria-hidden="true" />
                    )}
                    {key === "sound" && soundHasMuted && (
                      <span className="practice-status-dot practice-status-dot-muted" aria-hidden="true" />
                    )}
                  </button>
                ))}
              </div>
              <div className="practice-android-tab-body">
                {androidTab === "speed" && (
                  <div className="grid gap-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button type="button" size="xs" variant="outline" disabled={busy || exportDisabled || status === "stopped"}
                        onClick={restartLoopHotkey}><SkipBack aria-hidden="true" />回到起点</Button>
                      <Button type="button" size="xs" variant="outline" disabled={!busy && status === "stopped" && !hasCued}
                        onClick={stopPlayback}><Square aria-hidden="true" />停止伴奏</Button>
                      {loopButtons}
                    </div>
                    <div className="grid gap-2">{speedPanelBody}</div>
                    {guideSections.length > 0 && (
                      <div className="grid gap-2 border-t border-border pt-2.5">{segmentsPanelBody}</div>
                    )}
                    {guideSections.length === 0 && exactLoopEditor}
                  </div>
                )}
                {androidTab === "sound" && (
                  <div className="grid gap-3">
                    {soundPanelBody}
                    {guideSections.length > 0 && (
                      <div className="border-t border-border pt-2.5">{syncPanelBody}</div>
                    )}
                  </div>
                )}
                {androidTab === "align" && (
                  <div className="grid gap-3">
                    {alignPanelBody}
                    <div className="flex flex-wrap items-center gap-1.5 border-t border-border pt-2.5">
                      {androidPractice && (
                        <Button size="xs" type="button" variant="outline"
                          className="practice-background-toggle" aria-pressed={backgroundPlayback}
                          disabled={busy || playing || exportDisabled}
                          title="开启后下一次播放可在锁屏或切到其他应用时继续"
                          onClick={() => setBackgroundPlayback((enabled) => !enabled)}>
                          后台续播
                        </Button>
                      )}
                      {onReplaceBacking && (
                        <Button type="button" size="xs" variant="outline" disabled={busy || exportDisabled} onClick={onReplaceBacking}>
                          <Upload aria-hidden="true" />更换伴奏
                        </Button>
                      )}
                      <Button type="button" size="xs" variant="outline" disabled={exportDisabled} onClick={exportPack}>
                        <Package aria-hidden="true" />导出练琴包
                      </Button>
                      <Button id="backing-detach" type="button" size="xs" variant="outline" disabled={busy || exportDisabled}
                        onClick={() => { rememberedCueByScore.delete(scoreId); onDetach(); }}>
                        <Link2Off aria-hidden="true" />解除绑定
                      </Button>
                    </div>
                    {androidSceneTools}
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      ) : (
        <div className="practice-backing-controls" aria-label="速度、循环、联动与场景控制">
          <div className="practice-backing-core">
            <Popover open={options === "speed"} onOpenChange={(open) => { if (!open && options === "speed") openPanel(null); }}>
              <PopoverAnchor asChild>
                <div ref={speedRef} className="inline-flex items-center">
                  <Button size="xs" variant="outline" type="button" id="backing-speed"
                    aria-label="伴奏速度与练习 BPM" aria-expanded={options === "speed"}
                    disabled={busy || exportDisabled}
                    title={mismatchedScoreBpm !== null
                      ? `伴奏原速 ${baseBpm} BPM 与曲谱 ${mismatchedScoreBpm} BPM 不一致，点击调整或一键恢复`
                      : `伴奏原速 ${baseBpm} BPM · 点击调整倍速或目标练习 BPM`}
                    onClick={() => openPanel(options === "speed" ? null : "speed")}>
                    <span className="tabular-nums">{speedButtonLabel}</span>
                    {mismatchedScoreBpm !== null && <span className="practice-status-dot practice-status-dot-warn" aria-hidden="true" />}
                    <ChevronDown className="size-3 opacity-75" aria-hidden="true" />
                  </Button>
                </div>
              </PopoverAnchor>
              <PopoverContent side="top" align="start" sideOffset={8} collisionPadding={12} data-dock-popover="nonmodal"
                onPointerDownOutside={(event) => { if (speedRef.current?.contains(event.target as Node)) event.preventDefault(); }}
                className="flex max-h-[min(65dvh,420px)] w-[min(284px,calc(100vw-24px))] flex-col gap-2 overflow-y-auto rounded-xl border-border bg-popover p-3 text-popover-foreground shadow-xl">
                {speedPanelBody}
              </PopoverContent>
            </Popover>

            {loopButtons}

            {guideSections.length > 0 && (
              <Popover open={options === "segments"} onOpenChange={(open) => { if (!open && options === "segments") openPanel(null); }}>
                <PopoverAnchor asChild>
                  <div ref={segmentsRef} className="inline-flex items-center">
                    <Button size="xs" variant={segmentButtonLabel === "保存练习段" ? "default" : "outline"} type="button"
                      aria-expanded={options === "segments"} aria-controls={segmentsPanelId}
                      disabled={busy || exportDisabled}
                      title={segmentButtonLabel === "保存练习段" ? "保存当前完整小节范围，并设置目标 BPM" : "查看已保存练习段或微调 A/B 秒数"}
                      onClick={() => { setSegmentTarget(""); openPanel(options === "segments" ? null : "segments"); }}>
                      {segmentButtonLabel}
                    </Button>
                  </div>
                </PopoverAnchor>
                <PopoverContent id={segmentsPanelId} side="top" align="start" sideOffset={8} collisionPadding={12} data-dock-popover="nonmodal"
                  onPointerDownOutside={(event) => { if (segmentsRef.current?.contains(event.target as Node)) event.preventDefault(); }}
                  aria-label="分段练习"
                  className="practice-segment-panel grid max-h-[min(60dvh,420px)] w-[min(320px,calc(100vw-24px))] gap-2 overflow-y-auto rounded-xl border-border bg-popover p-3 text-popover-foreground shadow-xl">
                  {segmentsPanelBody}
                </PopoverContent>
              </Popover>
            )}

            <span className="practice-dock-divider" aria-hidden="true" />

            {guideSections.length > 0 && (
              <Popover open={options === "sync"} onOpenChange={(open) => { if (!open && options === "sync") openPanel(null); }}>
                <PopoverAnchor asChild>
                  <div ref={syncRef} className="inline-flex items-center">
                    <Button id="backing-follow" size="xs" variant={following ? "default" : "outline"} type="button"
                      aria-pressed={following} aria-expanded={options === "sync"} disabled={busy || exportDisabled}
                      title={following ? `当前联动：${activeSyncTitle}（点击选择联动谱段或关闭）` : "谱面联动已关闭（点击开启）"}
                      onClick={() => openPanel(options === "sync" ? null : "sync")}>
                      <span className="max-w-24 truncate">联动: {activeSyncTitle}</span>
                      <ChevronDown className="size-3 opacity-75" aria-hidden="true" />
                    </Button>
                  </div>
                </PopoverAnchor>
                <PopoverContent side="top" align="center" sideOffset={8} collisionPadding={12} data-dock-popover="nonmodal"
                  onPointerDownOutside={(event) => { if (syncRef.current?.contains(event.target as Node)) event.preventDefault(); }}
                  className="w-[min(280px,calc(100vw-24px))] rounded-xl border-border bg-popover p-3 text-popover-foreground shadow-xl">
                  {syncPanelBody}
                </PopoverContent>
              </Popover>
            )}

            {meterButton}

            <Popover open={mixerOpen} onOpenChange={setMixer}>
              <PopoverAnchor asChild>
                <div ref={soundRef} className="inline-flex items-center">
                  <Button type="button" size="xs" variant="outline"
                    aria-expanded={mixerOpen} disabled={busy || exportDisabled}
                    title={soundSummary}
                    onClick={() => setMixer(!mixerOpen)}>
                    {soundHasMuted ? <VolumeX aria-hidden="true" /> : <Volume2 aria-hidden="true" />}
                    声音
                    {soundHasMuted && <span className="practice-status-dot practice-status-dot-muted" aria-hidden="true" />}
                    <ChevronDown className="size-3 opacity-75" aria-hidden="true" />
                  </Button>
                </div>
              </PopoverAnchor>
              <PopoverContent side="top" align="center" sideOffset={8} collisionPadding={12} data-dock-popover="nonmodal"
                onPointerDownOutside={(event) => { if (soundRef.current?.contains(event.target as Node)) event.preventDefault(); }}
                className="w-[min(280px,calc(100vw-24px))] rounded-xl border-border bg-popover p-3 text-popover-foreground shadow-xl"
                aria-label="练琴声音与跟拍设置">
                {soundPanelBody}
              </PopoverContent>
            </Popover>

            <Popover open={options === "align"} onOpenChange={(open) => { if (!open && options === "align") openPanel(null); }}>
              <PopoverAnchor asChild>
                <div ref={alignRef} className="inline-flex items-center">
                  <Button size="xs" variant="outline" type="button"
                    aria-expanded={options === "align"} disabled={busy || exportDisabled}
                    title={`同步偏移 ${Number(offset || 0).toFixed(2)}s · 原速 ${baseBpm} BPM（点击调整对齐与原速）`}
                    onClick={() => openPanel(options === "align" ? null : "align")}>
                    对齐
                    {(Math.abs(Number(offset || 0)) > 0.001 || mismatchedScoreBpm !== null) && (
                      <span className={`practice-status-dot ${mismatchedScoreBpm !== null ? "practice-status-dot-warn" : "practice-status-dot-active"}`} aria-hidden="true" />
                    )}
                    <ChevronDown className="size-3 opacity-75" aria-hidden="true" />
                  </Button>
                </div>
              </PopoverAnchor>
              <PopoverContent side="top" align="end" sideOffset={8} collisionPadding={12} data-dock-popover="nonmodal"
                onPointerDownOutside={(event) => { if (alignRef.current?.contains(event.target as Node)) event.preventDefault(); }}
                className="w-[min(308px,calc(100vw-24px))] rounded-xl border-border bg-popover p-3 text-popover-foreground shadow-xl">
                {alignPanelBody}
              </PopoverContent>
            </Popover>
          </div>

          {sceneControls && (
            <>
              <span className="practice-dock-divider practice-scene-divider" aria-hidden="true" />
              {sceneControls}
            </>
          )}
        </div>
      )}
    </section>
  );
}

function BackingBeat({ beats, bpm, offset }: { beats: number; bpm: number; offset: number }) {
  const active = usePlaybackClock(({ seconds }) => seconds === null || seconds < offset ? -1
    : Math.floor((seconds - offset) * bpm / (beats === 6 ? 30 : 60)) % beats);
  return <BeatStrip active={active} beats={beats} />;
}
