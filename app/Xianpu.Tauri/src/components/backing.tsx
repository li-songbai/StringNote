import { usePlatform } from "@/platform";
import { acquireAndroidAudio, releaseAndroidAudio } from "@/platform/android";
import { BeatStrip } from "@/components/metronome";
import { PracticeVolumeMixer } from "@/components/practice-volume-mixer";
import { invoke } from "@tauri-apps/api/core";
import { ArrowDownToLine, ChevronDown, Link2Off, Package, Pause, Play, Repeat2, SkipBack, SlidersHorizontal, Square, Upload, Volume2, VolumeX, X } from "lucide-react";
import { ButtonGroup } from "@/components/ui/button-group";
import { useEffect, useEffectEvent, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { StudioSelect } from "@/components/studio-select";
import { guitarTones, readPracticeGain, usePlaybackClock, usePracticeVolumes, volumePercentToGain, type BackingInfo, type GuideAction, type GuideVisit, type GuitarTone, type Message } from "@/session";
import { backingBpmBounds, computeCoupledBackingSpeed, effectiveBackingBpm, formatCompactLoopTime, formatPracticeVolumeSummary, hasMutedPracticeChannel, interpolateBackingSeconds, isPracticeHotkeyBlocked, isValidBackingBpm, roundBackingSpeed, scoreBaseBpmMismatch, type BackingClockAnchor } from "@/backing-tempo";
import { tabTitle, type TabSection } from "@/tab";
import { subscribeAndroidAudioPause } from "@/platform/android";
import { practiceSegmentBounds, practiceSegmentKey, practiceSegmentScoreKey, readPracticeSegments, updatePracticeSegment, writePracticeSegments, type PracticeSegment } from "@/practice-segments";

function formatTime(value: number) {
  const centiseconds = Math.max(0, Math.round(value * 100));
  return `${Math.floor(centiseconds / 6000)}:${((centiseconds % 6000) / 100).toFixed(2).padStart(5, "0")}`;
}

function seekableTime(seconds: number, duration: number, loopRange: [number, number] | null) {
  const min = loopRange?.[0] ?? 0;
  const end = loopRange?.[1] ?? duration;
  const max = Math.max(min, end - Math.min(0.001, (end - min) / 2));
  return Math.max(min, Math.min(seconds, max));
}

type StartOptions = {
  paused?: boolean;
  position?: number;
  offset?: number;
  speed?: number;
  bpm?: number;
  follow?: BackingFollow;
};

function Progress({ canSeek, seek, loopRange, restrictLoop }: {
  canSeek: boolean;
  seek: (seconds: number) => Promise<void>;
  loopRange: [number, number] | null;
  restrictLoop: boolean;
}) {
  const seconds = usePlaybackClock((clock) => clock.seconds);
  const duration = usePlaybackClock((clock) => clock.duration);
  const [target, setTarget] = useState<number | null>(null);
  const pending = useRef<number | null>(null);
  const position = target ?? seconds ?? loopRange?.[0] ?? 0;
  const seekLimits = restrictLoop ? loopRange : null;

  function reset() {
    pending.current = null;
    setTarget(null);
  }
  function commit(fallback?: number) {
    const next = pending.current ?? fallback ?? null;
    reset();
    if (canSeek && next !== null) void seek(seekableTime(next, duration, seekLimits));
  }

  return <div className="practice-backing-progress">
    <div className="practice-backing-seek">
      <div className="practice-backing-track" aria-hidden="true">
        {duration > 0 && loopRange && <span className="practice-backing-loop-span"
          style={{ left: `${100 * loopRange[0] / duration}%`, width: `${100 * (loopRange[1] - loopRange[0]) / duration}%` }} />}
      </div>
      <Slider id="backing-seek"
        className="practice-backing-scrubber [&_[data-slot=slider-track]]:h-1 [&_[data-slot=slider-track]]:bg-transparent [&_[data-slot=slider-range]]:bg-emerald-400/75 [&_[data-slot=slider-thumb]]:size-3 [&_[data-slot=slider-thumb]]:border-emerald-200 [&_[data-slot=slider-thumb]]:bg-emerald-50"
        aria-label={seekLimits ? "在 A–B 循环内定位" : "伴奏播放位置"}
        aria-valuetext={formatTime(position) + " / " + formatTime(duration)}
        title={seekLimits ? "松开定位到循环内" : "松开定位；也可用方向键调整"}
        step={0.01} min={0} max={duration || 1} value={[position]}
        disabled={!canSeek || duration <= 0}
        onValueChange={([next]) => {
          if (typeof next !== "number") return;
          pending.current = seekableTime(next, duration, seekLimits);
          setTarget(pending.current);
        }}
        onValueCommit={([next]) => commit(next)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && pending.current !== null) {
            event.stopPropagation();
            reset();
          }
        }} />
    </div>
    <output id="backing-position" aria-label="伴奏进度" aria-live="off">
      {formatTime(position)} / {formatTime(duration)}
    </output>
  </div>;
}

function initialMeter(sections: TabSection[]) {
  const meter = sections[0]?.Bars[0]?.TimeSignature || sections[0]?.TimeSignature;
  return meter === "6/8" ? 6 : meter === "3/4" ? 3 : meter === "2/4" ? 2 : 4;
}

const rememberedCueByScore = new Map<string, number>();

type BackingFollow = {
  enabled: boolean;
  click: boolean;
  meter: number;
  section: string;
  tone: GuitarTone;
};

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
  const alignDirty =
    Math.abs(Number(offset) - info.syncOffset) > 0.0005 ||
    Number(bpmDraft) !== baseBpm;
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
    segmentScoreKey, follow.section, baseBpm, Number(offset)]);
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
    const saved = rememberedCueByScore.get(scoreId) ?? null;
    const initialCue = saved !== null && Number.isFinite(saved) && saved > 0 ? saved : null;
    cuedPosition.current = initialCue;
    setHasCued(initialCue !== null);
    usePlaybackClock.setState({ seconds: initialCue, duration: 0, guide: null, guideAction: null });
    let cancelled = false;
    void invoke<number>("backing_duration").then((length) => {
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
      void invoke("stop_backing", { scoreId, owner: transportOwner }).catch(() => undefined);
      releaseAndroidAudio("backing");
      usePlaybackClock.setState({ guide: null, guideAction: null });
    };
  }, [scoreId, transportOwner]);

  useEffect(() => {
    if (!playing && !busy) releaseAndroidAudio("backing");
  }, [playing, busy]);

  useEffect(() => subscribeAndroidAudioPause((position) => {
    transportRevision.current += 1;
    if (position === null) return;
    usePlaybackClock.setState({ seconds: position });
    statusRef.current = "paused";
    setStatus("paused");
  }), []);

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
      try {
        const progress = await invoke<{ position: number; finished: boolean }>("backing_position");
        if (cancelled) return;
        if (requestedRevision !== transportRevision.current) { timer = setTimeout(poll, 120); return; }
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
    const generation = await invoke<number>("begin_backing", { scoreId, owner: transportOwner, expectedGeneration });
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
    const offsetValue = offsetOverride ?? Number(offset);
    const canSync = isValidBackingBpm(bpmOverride)
      && (offsetOverride !== undefined || offset.trim() !== "") && Number.isFinite(offsetValue) && offsetValue >= -600 && offsetValue <= 36_000;
    const wantsClick = config.click;
    const wantsGuide = config.enabled && canFollowSection(config.section);
    const hasGuide = canSync && wantsGuide;
    // Keep a silent click lane so toggling it never restarts the stream.
    const sync = canSync ? {
      bpm: bpmOverride, offset: offsetValue,
      click: [config.meter, wantsClick ? readPracticeGain("metronome") : 0],
      guide: hasGuide ? {
        scoreId, revision, section: config.section === "all" ? null : Number(config.section),
        tone: config.tone,
      } : null,
    } : null;
    if (!canSync && (wantsGuide || wantsClick)) message("伴奏仍可播放；请设置有效 BPM 和对齐偏移以启用联动。", true);
    const started = await invoke<{ duration: number; position: number; guideVisits: GuideVisit[]; guideFirstNote: number | null }>(
      "start_backing", { request: { generation, speed: speedOverride, loopRange, volume: volumePercentToGain(volume), sync, paused, position } });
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
  const previewOffset = Number(offset);
  const idlePreview = status === "stopped" && following && guideEnabled
    && baseIsValid && offset.trim() !== "" && previewOffset >= -600 && previewOffset <= 36_000;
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
    void invoke<{ guideVisits: GuideVisit[]; guideFirstNote: number | null }>("preview_backing_guide", {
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
        else await invoke("seek_backing", { scoreId, owner: transportOwner, seconds });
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
      await saveSettings(baseBpm, Number(offset), range, entry.speed);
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
        await invoke("pause_backing", { paused: playing, generation });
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
          if (range || storedLoop) await saveSettings(baseBpm, Number(offset), range);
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
          await saveSettings(baseBpm, Number(offset), range);
          if (!mounted.current) return;
          setEnd(String(here));
          setLoop(true);
          setIdleCue(previousA, range);
          message(`循环已就绪：${formatTime(previousA)} → ${formatTime(here)}。按播放开始。`);
        }
        return;
      }
      const { position } = await invoke<{ position: number }>("backing_position");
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
        if (range || activeLoop) await saveSettings(baseBpm, Number(offset), range);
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
      await saveSettings(baseBpm, Number(offset), range);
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
        const { position } = await invoke<{ position: number }>("backing_position");
        await resumeAt(operation, position, Number(offset), speed, baseBpm, next);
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
    void invoke("set_backing_click_gain", { volume: volumePercentToGain(clickVolume) })
      .catch(error => { if (mounted.current) message(String(error), true); });
  });
  useEffect(() => { applyClickVolume(); }, [clickVolume]);

  function setClick(next: boolean) {
    if (busy || exportDisabled) return;
    if (next && (!baseIsValid || offset.trim() === "" || !Number.isFinite(previewOffset) || previewOffset < -600 || previewOffset > 36_000)) {
      if (compactAndroid) setAndroidTab("align");
      else openPanel("align");
      message("请先设置有效的伴奏原速 BPM 和对齐偏移。", true);
      return;
    }
    void change(async () => {
      if (status !== "stopped") await invoke("set_backing_click_gain", { volume: next ? volumePercentToGain(clickVolume) : 0 });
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
        const { position } = await invoke<{ position: number }>("backing_position");
        await resumeAt(operation, position, Number(offset), next, baseBpm);
      }
      if (!mounted.current) return;
      setSpeed(next);
      setSpeedDraft(String(next));
      await saveSettings(baseBpm, Number(offset), range, next);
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
        const { position } = await invoke<{ position: number }>("backing_position");
        await resumeAt(operation, position, Number(offset), speed, nextBpm);
      }
      if (!mounted.current) return;
      setBpmDraft(String(nextBpm));
      await saveSettings(nextBpm, Number(offset), range, speed);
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
        : (await invoke<{ position: number }>("backing_position")).position;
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

  function persistSettings() {
    const nextBpm = Number(bpmDraft);
    if (!bpmDraft.trim() || !isValidBackingBpm(nextBpm)) {
      message("伴奏原速须在 24 至 240 BPM 之间。", true);
      return;
    }
    if (!offset.trim() || !Number.isFinite(Number(offset)) || (loop && (!start.trim() || !end.trim()))) {
      message("请填写节拍、同步偏移和启用的循环点。", true);
      return;
    }
    void change(() => saveSettings(nextBpm, Number(offset), loop ? [Number(start), Number(end)] : null, speed));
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
      await invoke("seek_backing", { scoreId, owner: transportOwner, seconds: target });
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
      await invoke("stop_backing", { scoreId, owner: transportOwner });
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
        const { position } = await invoke<{ position: number }>("backing_position");
        await startPlayback(operation, null, { paused: status === "paused", position });
      }
      if (!mounted.current) return;
      setLoop(false);
      setStart("");
      setEnd("");
      await saveSettings(baseBpm, Number(offset), null);
      message("已清除 A–B 循环。");
    });
  }

  const speedPanelBody = (
    <>
      <div className="flex items-center justify-between gap-2">
        <strong className="text-xs font-semibold">伴奏速度</strong>
        <small className="text-muted-foreground tabular-nums">
          原速 {baseIsValid ? baseBpm : "未设"} · 当前约 {effectiveBpm ?? "—"} BPM
        </small>
      </div>
      <div className="grid grid-cols-4 gap-1">
        {[1, 0.9, 0.85, 0.8, 0.75, 0.7, 0.6, 0.5].map((value) => {
          const active = Math.abs(speed - value) < 0.001;
          return (
            <Button key={value} type="button" size="xs" variant={active ? "secondary" : "outline"}
              aria-pressed={active} disabled={busy || exportDisabled} onClick={() => applySpeed(value)}>
              {value.toFixed(2)}x
            </Button>
          );
        })}
      </div>
      <div className="flex items-center gap-1">
        <Button type="button" size="xs" variant="outline" disabled={busy || exportDisabled || speed <= 0.5}
          onClick={() => applySpeed(Math.max(0.5, speed - 0.05))}>−0.05x</Button>
        <Button type="button" size="xs" variant="outline" disabled={busy || exportDisabled || speed >= 1.5}
          onClick={() => applySpeed(Math.min(1.5, speed + 0.05))}>+0.05x</Button>
        <form className="flex min-w-0 flex-1 items-center gap-1" onSubmit={(event) => { event.preventDefault(); applySpeed(Number(speedDraft)); }}>
          <Input aria-label="自定义伴奏倍率" className="h-7 min-w-0 flex-1 text-xs tabular-nums" type="number" min="0.5" max="1.5" step="0.001" required
            value={speedDraft} onChange={(event) => setSpeedDraft(event.currentTarget.value)} />
          <Button type="submit" size="xs" variant="outline" disabled={busy || exportDisabled}>应用</Button>
        </form>
      </div>
      <div className="w-full border-t border-border pt-2">
        <form className="flex items-center gap-1" noValidate onSubmit={(event) => {
          event.preventDefault();
          applyTargetBpm(tempoDraft || String(effectiveBpm ?? ""), true);
        }}>
          <Input aria-label="目标练习 BPM" className="h-7 text-xs tabular-nums" type="number" step="1"
            min={bpmBounds?.min}
            max={bpmBounds?.max}
            placeholder={bpmBounds ? `目标 BPM（${bpmBounds.min}–${bpmBounds.max}）` : String(effectiveBpm ?? "")}
            value={tempoDraft}
            onChange={(event) => setTempoDraft(event.currentTarget.value)}
            disabled={!baseIsValid} />
          <Button type="submit" size="xs" variant="outline" disabled={busy || exportDisabled || !tempoDraft.trim() || !baseIsValid}>按 BPM 变速</Button>
        </form>
        {mismatchedScoreBpm !== null && (
          <div className="mt-2 grid gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2 text-xs">
            <span className="text-foreground">伴奏原速（{baseBpm} BPM）与曲谱（{mismatchedScoreBpm} BPM）不一致</span>
            <Button type="button" size="xs" variant="outline"
              disabled={busy || exportDisabled}
              onClick={() => applyBaseBpm(mismatchedScoreBpm)}>
              按曲谱原速恢复（{mismatchedScoreBpm} BPM）
            </Button>
          </div>
        )}
      </div>
    </>
  );

  const exactLoopEditor = (
    <div className="grid gap-2 border-t border-border pt-2">
      <div className="flex items-center justify-between gap-2">
        <label className="flex cursor-pointer items-center gap-2 text-xs">
          <Switch id="backing-loop" checked={loop} disabled={settingsDisabled}
            onCheckedChange={(checked) => setLoop(checked)} />
          <span>精确 A/B 秒数</span>
        </label>
        <Button type="button" size="xs" variant="outline" disabled={settingsDisabled} onClick={persistSettings}>
          保存循环
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <label className="grid gap-1 text-xs">A（秒）
          <Input id="backing-a" className="h-7 text-xs tabular-nums" type="number" step="0.001" min="0" max={duration}
            value={start} disabled={settingsDisabled || !loop} onChange={(event) => setStart(event.target.value)} />
        </label>
        <label className="grid gap-1 text-xs">B（秒）
          <Input id="backing-b" className="h-7 text-xs tabular-nums" type="number" step="0.001" min="0" max={duration}
            value={end} disabled={settingsDisabled || !loop} onChange={(event) => setEnd(event.target.value)} />
        </label>
      </div>
    </div>
  );

  const segmentsPanelBody = (
    <>
      <div className="flex items-center justify-between gap-2">
        <strong className="text-xs font-semibold">分段练习</strong>
        <small className="text-muted-foreground">仅本机</small>
      </div>
      {segment && baseIsValid ? (
        <form className="grid gap-2" onSubmit={event => { event.preventDefault(); savePracticeSegment(); }}>
          <div className="text-xs break-words">{segment.label} · 当前约 {effectiveBpm} BPM</div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex shrink-0 items-center gap-1.5 text-xs">目标 BPM
              <Input aria-label="分段目标 BPM" type="number" min={goalMin} max={goalMax} step={1}
                className="h-7 w-16 text-xs tabular-nums" value={segmentTarget}
                placeholder={String(savedSegment?.targetBpm ?? effectiveBpm ?? "")}
                onChange={event => setSegmentTarget(event.currentTarget.value)} />
            </label>
            <Button type="submit" size="xs" disabled={busy || exportDisabled}>{savedSegment ? "更新进度" : "保存当前段"}</Button>
          </div>
        </form>
      ) : (
        <p className="m-0 text-xs text-muted-foreground">
          {androidPractice ? "点谱面上方的「选小节循环」，先点起点，再点终点，就能保存这一段。" : "在六线谱上拖选或 Shift＋点击圈出小节，再保存这一段。"}
        </p>
      )}
      {practiceSegments.length > 0 && (
        <ul className="m-0 grid list-none gap-1 border-t border-border p-0 pt-2">
          {practiceSegments.map(entry => {
            const available = following && entry.scope === segmentScope && !!duration && entry.range[1] <= duration;
            return (
              <li key={entry.key} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-1.5 rounded-md bg-secondary/70 px-2 py-1.5">
                <div className="min-w-0">
                  <div className="break-words text-xs font-medium">{entry.label}</div>
                  <small className="text-muted-foreground">{available ? `当前 ${Math.round(baseBpm * entry.speed)} / 目标 ${entry.targetBpm} BPM` : "谱面或伴奏设置已变化"}</small>
                </div>
                <Button type="button" size="xs" variant="outline" disabled={!available || status !== "stopped" || busy || exportDisabled}
                  title={status !== "stopped" ? "先停止伴奏再切换练习段" : undefined} onClick={() => resumePracticeSegment(entry)}>续练</Button>
                <Button type="button" size="icon-xs" variant="ghost" aria-label={`移除练习段 ${entry.label}`}
                  onClick={() => removePracticeSegment(entry)}><X aria-hidden="true" /></Button>
              </li>
            );
          })}
        </ul>
      )}
      {exactLoopEditor}
    </>
  );

  const syncPanelBody = (
    <div className="grid w-full gap-2.5">
      <strong className="text-xs font-semibold">谱面联动</strong>
      {guideSections.length > 0 ? (
        <label className="grid gap-1 text-xs">
          <span>联动六线谱段</span>
          <StudioSelect label="联动六线谱" value={following ? follow.section : "off"} disabled={busy || exportDisabled}
            options={[["off", "关闭联动"], ["all", "整份六线谱（按谱面顺序）"], ...guideSections.map(({ section, index }) => [index, tabTitle(section)] as const)]}
            onChange={(value) => updateFollow(value === "off" ? { enabled: false } : { enabled: true, section: value })} />
        </label>
      ) : (
        <p className="m-0 text-xs text-muted-foreground">当前曲谱没有六线谱段落，可单独开启跟拍节拍器。</p>
      )}
      {follow.section === "all" && following && (
        <small className="text-muted-foreground">只串联六线谱；未标时值的歌词不计入联动。</small>
      )}
      {following && guideEnabled && guideFirstNote !== null && Number.isFinite(previewOffset) && (
        <small className="text-muted-foreground">
          首个合成音在伴奏 {formatTime(Math.max(0, guideFirstNote + previewOffset))} 附近（含谱头休止和对齐偏移）。
        </small>
      )}
    </div>
  );

  const soundPanelBody = (
    <PracticeVolumeMixer
      showAudition={guideSections.length > 0}
      showBacking
      showMetronome
      disabled={busy || exportDisabled}
      message={message}
      extraControls={
        <>
          <label className="flex items-center justify-between gap-2 text-xs">
            <span>跟拍拍号</span>
            <StudioSelect label="跟拍拍号" value={follow.meter} disabled={busy || exportDisabled}
              options={[[2, "2/4"], [3, "3/4"], [4, "4/4"], [6, "6/8"]]}
              onChange={(value) => updateFollow({ meter: Number(value) })} />
          </label>
          {guideSections.length > 0 && (
            <>
              <label className="flex items-center justify-between gap-2 text-xs">
                <span>合成吉他音色</span>
                <StudioSelect label="合成吉他音色" value={follow.tone} disabled={busy || exportDisabled}
                  options={guitarTones.map(({ value, label }) => [value, label])}
                  onChange={(value) => updateFollow({ tone: value as GuitarTone })} />
              </label>
              <small className="text-muted-foreground">吉他调至 0% 静音后仍可跟随光标。</small>
            </>
          )}
        </>
      }
    />
  );

  const alignPanelBody = (
    <div className="grid w-full gap-2.5">
      <div className="flex items-center justify-between gap-2">
        <strong className="text-xs font-semibold">伴奏对齐与原速</strong>
        <div className="flex items-center gap-1">
          <Button type="button" size="icon-xs" variant="outline" aria-label="回到起点"
            disabled={busy || exportDisabled || status === "stopped"} title="回到循环起点（R）"
            onClick={() => restartLoopHotkey()}>
            <SkipBack className="size-3.5" aria-hidden="true" />
          </Button>
          <Button type="button" size="xs" variant="outline" disabled={busy || exportDisabled}
            title="边播边对齐（空格）" onClick={togglePlayback}>
            {playing ? <Pause className="size-3" aria-hidden="true" /> : <Play className="size-3" aria-hidden="true" />}
            {playing ? "暂停" : "播放"}
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap gap-1">
        <Button type="button" size="xs" variant="outline" disabled={busy || exportDisabled || status === "stopped"}
          onClick={() => alignToPosition(false)}>当前位置对齐首小节</Button>
        {guideFirstNote !== null && (
          <Button type="button" size="xs" variant="outline" disabled={busy || exportDisabled || status === "stopped"}
            onClick={() => alignToPosition(true)}>当前位置对齐首音</Button>
        )}
      </div>
      <div className="grid grid-cols-4 gap-1">
        <Button type="button" size="xs" variant="outline" disabled={busy || exportDisabled}
          onClick={() => updateOffset(Number(offset) - 0.1)}>−0.10s</Button>
        <Button type="button" size="xs" variant="outline" disabled={busy || exportDisabled}
          onClick={() => updateOffset(Number(offset) - 0.02)}>−0.02s</Button>
        <Button type="button" size="xs" variant="outline" disabled={busy || exportDisabled}
          onClick={() => updateOffset(Number(offset) + 0.02)}>+0.02s</Button>
        <Button type="button" size="xs" variant="outline" disabled={busy || exportDisabled}
          onClick={() => updateOffset(Number(offset) + 0.1)}>+0.10s</Button>
      </div>
      <form className="grid gap-2 border-t border-border pt-2" onSubmit={(event) => { event.preventDefault(); persistSettings(); }}>
        <div className="grid grid-cols-2 gap-2">
          <label className="grid gap-1 text-xs">同步偏移（秒）
            <Input className="h-7 text-xs tabular-nums" type="number" min="-600" max="36000" step="0.001"
              value={offset} disabled={settingsDisabled} onChange={(event) => setOffset(event.target.value)} />
          </label>
          <label className="grid gap-1 text-xs">伴奏原速（1.00x BPM）
            <Input className="h-7 text-xs tabular-nums" type="number" min="24" max="240" step="1"
              value={bpmDraft} disabled={settingsDisabled} onChange={(event) => setBpmDraft(event.target.value)} />
          </label>
        </div>
        <small className="text-muted-foreground">
          仅当伴奏音频本身速度与曲谱不同时调整原速；停止后可手动修改并保存。
        </small>
        {mismatchedScoreBpm !== null && (
          <Button type="button" size="xs" variant="outline" disabled={busy || exportDisabled}
            onClick={() => applyBaseBpm(mismatchedScoreBpm)}>
            按曲谱原速恢复（{mismatchedScoreBpm} BPM）
          </Button>
        )}
        <div className="flex items-center justify-between gap-2">
          {alignDirty ? (
            <span className="text-[11px] font-medium text-amber-600 dark:text-amber-400">有未保存更改</span>
          ) : (
            <span className="text-[11px] text-muted-foreground">微调与一键对齐会自动保存</span>
          )}
          <Button variant="outline" size="xs" type="submit" disabled={settingsDisabled}>
            保存对齐与原速
          </Button>
        </div>
      </form>
      {guideSections.length === 0 && exactLoopEditor}
    </div>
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
      {follow.click && status === "playing" && <BackingBeat beats={follow.meter} bpm={baseBpm} offset={Number(offset)} />}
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
            onClick={togglePlayback} title={playLabel + "伴奏（空格）"}>
            {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
            {status === "stopped" ? (hasCued ? "继续" : "播放") : playLabel}
          </Button>
          <Button id="backing-stop" type="button" size="icon-xs" variant="outline" disabled={!busy && status === "stopped" && !hasCued}
            title="停止伴奏并回到起点" aria-label="停止伴奏" onClick={stopPlayback}><Square aria-hidden="true" /></Button>
        </div>
        <Progress canSeek={!busy && !exportDisabled}
          loopRange={shownLoop} restrictLoop={status !== "stopped"}
          seek={(seconds) => change(async (operation) => {
            if (status === "stopped") {
              cuedPosition.current = seconds > 0 ? seconds : null;
              setHasCued(seconds > 0);
            } else await invoke("seek_backing", { scoreId, owner: transportOwner, seconds });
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
