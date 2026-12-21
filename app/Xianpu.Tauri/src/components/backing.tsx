import { usePlatform } from "@/platform";
import { acquireAndroidAudio, releaseAndroidAudio } from "@/platform/android";
import { BeatStrip } from "@/components/metronome";
import { invoke } from "@tauri-apps/api/core";
import { SkipBack, Square, ChevronDown, Link2Off, Pause, Play, Repeat2, Volume2, VolumeX, X } from "lucide-react";
import { ButtonGroup } from "@/components/ui/button-group";
import { createPortal } from "react-dom";
import { useEffect, useEffectEvent, useId, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { StudioSelect } from "@/components/studio-select";
import { guitarTones, practiceVolumeDefaults, readPracticeGain, savePracticeVolume, usePlaybackClock, usePracticeVolumes, volumePercentToGain, type BackingInfo, type GuideAction, type GuideVisit, type GuitarTone, type Message } from "@/session";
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

export function Backing({ compactAndroid = false, compactOptionsOpen = false, onCompactOptionsChange, info, message, saveSettings, exportPack, exportDisabled, scoreId, revision, sections, onDetach, autoClick, volumePortal, meterPortal, meterButtonPortal, songTitle, defaultTone = "steel" }: {
  compactAndroid?: boolean;
  compactOptionsOpen?: boolean;
  onCompactOptionsChange?: (open: boolean) => void;
  info: BackingInfo; message: Message; exportPack: () => void; exportDisabled: boolean;
  saveSettings: (bpm: number, syncOffset: number, loopRange: [number, number] | null, speedRatio?: number) => Promise<void>;
  scoreId: string; revision: number; sections: TabSection[];
  volumePortal?: HTMLElement | null; meterPortal?: HTMLElement | null; meterButtonPortal?: HTMLElement | null; songTitle?: string; defaultTone?: GuitarTone; onDetach: () => void; autoClick?: boolean;
}) {
  const { androidPractice } = usePlatform();
  const [backgroundPlayback, setBackgroundPlayback] = useState(false);
  const backgroundTitle = androidPractice && backgroundPlayback ? songTitle?.trim() || "弦笺练琴伴奏" : undefined;
  const [options, setOptions] = useState<"sync" | "offset" | "speed" | "segments" | null>(null);
  const [volumeOpen, setVolumeOpen] = useState(false);
  const optionsRef = useRef<HTMLDivElement>(null);
  const speedRef = useRef<HTMLDivElement>(null);
  const volumeRef = useRef<HTMLDivElement>(null);
  const segmentsRef = useRef<HTMLDivElement>(null);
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
  const offsetButton = useRef<HTMLButtonElement>(null);
  const clickVolume = usePracticeVolumes(value => value.metronome);
  const volume = usePracticeVolumes((value) => value.backing);
  const [loop, setLoop] = useState(info.loopA !== null && info.loopB !== null && info.loopB > info.loopA);
  const [start, setStart] = useState(info.loopA === null ? "" : String(info.loopA));
  const [end, setEnd] = useState(info.loopB === null ? "" : String(info.loopB));
  const [bpm, setBpm] = useState(String(info.bpm));
  const [offset, setOffset] = useState(String(info.syncOffset));
  const [tempoDraft, setTempoDraft] = useState("");
  const baseBpm = Number(bpm);
  const baseIsValid = Number.isInteger(baseBpm) && baseBpm >= 24 && baseBpm <= 240;
  const effectiveBpm = baseIsValid ? Math.round(baseBpm * speed) : null;
  const [guideFirstNote, setGuideFirstNote] = useState<number | null>(null);
  const [follow, setFollow] = useState<BackingFollow>({
    enabled: true, click: Boolean(autoClick), meter: initialMeter(sections),
    section: "all", tone: defaultTone,
  });
  const trackLabel = songTitle?.trim() || "未命名曲谱";
  const guideSections = sections.flatMap((section, index) => section.Bars.length ? [{ section, index }] : []);
  const canFollowSection = (section: string) => section === "all"
    ? guideSections.length > 0
    : section !== "" && guideSections.some((item) => item.index === Number(section));
  const guideEnabled = canFollowSection(follow.section);
  const following = follow.enabled && guideEnabled;
  const [duration, setDuration] = useState<number>();
  const [activeLoop, setActiveLoop] = useState<[number, number] | null>(null);
  const guideAction = usePlaybackClock((state) => state.guideAction);
  const mounted = useRef(false);
  const statusRef = useRef(status);
  statusRef.current = status;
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
  const goalMin = Math.ceil(baseBpm * 0.5);
  const goalMax = Math.floor(baseBpm * 1.5);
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
    if (!playing || busy) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      if (cancelled) return;
      if (changing.current) { timer = setTimeout(poll, 100); return; }
      const requestedRevision = transportRevision.current;
      try {
        const progress = await invoke<{ position: number; finished: boolean }>("backing_position");
        if (cancelled) return;
        if (requestedRevision !== transportRevision.current) { timer = setTimeout(poll, 100); return; }
        usePlaybackClock.setState({ seconds: progress.position });
        if (progress.finished) {
          cuedPosition.current = null;
          setHasCued(false);
          rememberedCueByScore.delete(scoreId);
          usePlaybackClock.setState({ guide: null });
          setStatus("stopped");
        }
        else timer = setTimeout(poll, 100);
      } catch (error) {
        if (cancelled) return;
        if (requestedRevision !== transportRevision.current) { timer = setTimeout(poll, 100); return; }
        usePlaybackClock.setState({ guide: null });
        setStatus("stopped");
        message(String(error), true);
      }
    }
    timer = setTimeout(poll, 100);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [playing, busy, message]);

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
      bpm: bpmOverride = Number(bpm), follow: config = follow } = options;
    const generation = await claimPlayback(operation, status === "playing");
    if (!paused) await acquireAndroidAudio("backing", backgroundTitle);
    requireCurrent(operation);
    const offsetValue = offsetOverride ?? Number(offset);
    const canSync = Number.isInteger(bpmOverride) && bpmOverride >= 24 && bpmOverride <= 240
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
        if (stillCurrent(operation)) usePlaybackClock.setState({ seconds });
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
        await saveSettings(Number(bpm), Number(offset), range);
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
          if (range || storedLoop) await saveSettings(Number(bpm), Number(offset), range);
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
          await saveSettings(Number(bpm), Number(offset), range);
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
        if (range || activeLoop) await saveSettings(Number(bpm), Number(offset), range);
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
      await saveSettings(Number(bpm), Number(offset), range);
      message(`已开启 A–B 循环：${formatTime(a)} → ${formatTime(b)}。`);
    });
  }

  function adjustVolume(nextVolume: number) {
    savePracticeVolume("backing", nextVolume);
  }

  function settingsRange(): [number, number] | null {
    if (status !== "stopped") return activeLoop;
    if (!loop) return null;
    if (!start.trim() || !end.trim()) throw new Error("请填写循环的 A 点和 B 点。");
    return [Number(start), Number(end)];
  }

  async function resumeAt(operation: number, position: number, nextOffset: number, nextSpeed: number, nextBpm = Number(bpm), config = follow) {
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
      setOptions("sync");
      message("请先设置有效的伴奏 BPM 和对齐偏移。", true);
      return;
    }
    void change(async () => {
      if (status !== "stopped") await invoke("set_backing_click_gain", { volume: next ? volumePercentToGain(clickVolume) : 0 });
      if (!mounted.current) return;

      setFollow((previous) => ({ ...previous, click: next }));
    });
  }

  function applySpeed(value: number, nextBpm = baseBpm) {
    if (busy || exportDisabled) return;
    void change(async (operation) => {
      if (!Number.isFinite(value) || value < 0.5 || value > 1.5) throw new Error("伴奏倍率须在 0.50x 至 1.50x 之间。");
      if (!Number.isInteger(nextBpm) || nextBpm < 24 || nextBpm > 240) throw new Error("原速须在 24 至 240 BPM 之间。");
      const next = Math.round(value * 1000) / 1000;
      if (next === speed && nextBpm === info.bpm && next === (info.speedRatio ?? 1)) return;
      const range = settingsRange();
      if (status !== "stopped" && (next !== speed || nextBpm !== baseBpm)) {
        const { position } = await invoke<{ position: number }>("backing_position");
        await resumeAt(operation, position, Number(offset), next, nextBpm);
      }
      if (!mounted.current) return;
      setSpeed(next);
      setSpeedDraft(String(next));
      setBpm(String(nextBpm));
      await saveSettings(nextBpm, Number(offset), range, next);
      if (mounted.current) {
        setTempoDraft("");
        message(nextBpm !== info.bpm ? `已将 ${nextBpm} BPM 标定为伴奏原速。` : `伴奏速度已设为 ${next.toFixed(2)}x。`);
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
      await saveSettings(Number(bpm), next, range);
      if (mounted.current) message(`伴奏对齐偏移：${next.toFixed(2)} 秒。`);
    });
  }

  function alignToPosition(firstNote: boolean) {
    if (status === "stopped" || (firstNote && guideFirstNote === null)) return;
    updateOffset(0, firstNote);
  }

  const nudgeOffset = useEffectEvent((delta: number) => updateOffset(Number(offset) + delta));
  useEffect(() => {
    const button = offsetButton.current;
    const onWheel = (event: WheelEvent) => {
      if (!event.deltaY) return;
      event.preventDefault();
      nudgeOffset(-Math.sign(event.deltaY) * (event.shiftKey ? 0.1 : 0.02));
    };
    button?.addEventListener("wheel", onWheel, { passive: false });
    return () => button?.removeEventListener("wheel", onWheel);
  }, []);

  function persistSettings() {
    if (!bpm || !offset || (loop && (!start || !end))) {
      message("请填写节拍、同步偏移和启用的循环点。", true);
      return;
    }
    void change(() => saveSettings(Number(bpm), Number(offset), loop ? [Number(start), Number(end)] : null));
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
      if (stillCurrent(operation)) usePlaybackClock.setState({ seconds: target });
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
      if (document.querySelector("dialog[open], [role=dialog], [role=menu], [role=listbox]")) return;
      if (event.target instanceof Element && event.target.closest("input, textarea, select, button, [contenteditable], [role=slider]")) return;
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
    if (!compactAndroid || !options) return;
    function dismissOnEscape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented ||
        (event.target instanceof Element && event.target.closest("[role=listbox]"))) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const panel = options === "segments" ? segmentsRef.current : options === "speed" ? speedRef.current : optionsRef.current;
      setOptions(null);
      (panel?.querySelector<HTMLElement>("button[aria-expanded=true]") ?? panel?.querySelector("button"))?.focus();
    }
    document.addEventListener("keydown", dismissOnEscape, true);
    return () => {
      document.removeEventListener("keydown", dismissOnEscape, true);
    };
  }, [compactAndroid, options]);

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
      await saveSettings(Number(bpm), Number(offset), null);
      message("已清除 A–B 循环。");
    });
  }

  const prevChannelVol = useRef<{ backing: number; click: number }>({ backing: practiceVolumeDefaults.backing, click: practiceVolumeDefaults.metronome });
  const backingVolumeEntry = <div className="flex items-center gap-2 text-xs">
    <Button type="button" size="xs" variant="ghost" className="h-6 w-6 shrink-0 p-0"
      disabled={busy || exportDisabled} aria-label={volume === 0 ? "取消伴奏静音" : "静音伴奏"}
      onClick={() => {
        if (volume > 0) {
          prevChannelVol.current.backing = volume;
          adjustVolume(0);
        } else {
          adjustVolume(prevChannelVol.current.backing || practiceVolumeDefaults.backing);
        }
      }}>
      {volume === 0 ? <VolumeX className="size-3.5 text-muted-foreground" aria-hidden="true" /> : <Volume2 className="size-3.5" aria-hidden="true" />}
    </Button>
    <span className="w-10 shrink-0">伴奏</span>
    <Slider id="backing-volume" className="w-24 flex-1" aria-label="伴奏音量" min={0} max={100} value={[volume]} disabled={busy || exportDisabled}
      onValueChange={([next]) => {
        if (typeof next === "number") {
          if (next > 0) prevChannelVol.current.backing = next;
          adjustVolume(next);
        }
      }} />
    <output className="w-8 text-right font-mono text-[11px] tabular-nums text-muted-foreground">{volume}%</output>
  </div>;

  const meterButton = <Button type="button" className="practice-dock-button" aria-pressed={follow.click} variant="outline"
    disabled={busy || exportDisabled} onClick={() => setClick(!follow.click)}
    title="只跟随伴奏播放，暂停和循环与伴奏同步">
    {follow.click && status === "playing" && <BackingBeat beats={follow.meter} bpm={baseBpm} offset={Number(offset)} />}
    {follow.click ? `节拍器 · ${status === "playing" ? effectiveBpm + " BPM" : "跟拍"}` : "节拍器"}
  </Button>;
  const meterVolumeEntry = <div className="flex items-center gap-2 text-xs">
    <Button type="button" size="xs" variant="ghost" className="h-6 w-6 shrink-0 p-0"
      disabled={busy || exportDisabled} aria-label={clickVolume === 0 ? "取消节拍器静音" : "静音节拍器"}
      onClick={() => {
        if (clickVolume > 0) {
          prevChannelVol.current.click = clickVolume;
          savePracticeVolume("metronome", 0);
        } else {
          savePracticeVolume("metronome", prevChannelVol.current.click || practiceVolumeDefaults.metronome);
        }
      }}>
      {clickVolume === 0 ? <VolumeX className="size-3.5 text-muted-foreground" aria-hidden="true" /> : <Volume2 className="size-3.5" aria-hidden="true" />}
    </Button>
    <span className="w-10 shrink-0">节拍器</span>
    <Slider id="backing-meter-volume" className="w-24 flex-1" aria-label="节拍器音量" min={0} max={100} value={[clickVolume]} disabled={busy || exportDisabled}
      onValueChange={([next]) => {
        if (typeof next === "number") {
          if (next > 0) prevChannelVol.current.click = next;
          savePracticeVolume("metronome", next);
        }
      }} />
    <output className="w-8 text-right font-mono text-[11px] tabular-nums text-muted-foreground">{clickVolume}%</output>
  </div>;

  const volumeEntry = <Popover open={volumeOpen} onOpenChange={setVolumeOpen}>
    <PopoverAnchor asChild>
      <div ref={volumeRef} className="relative flex items-center">
        <Button type="button" size="xs" variant="outline" aria-expanded={volumeOpen}
          onClick={() => setVolumeOpen((open) => !open)}><Volume2 aria-hidden="true" />音量</Button>
      </div>
    </PopoverAnchor>
    <PopoverContent side="top" align="start" sideOffset={8} collisionPadding={12} data-dock-popover=""
      onPointerDownOutside={(event) => { if (volumeRef.current?.contains(event.target as Node)) event.preventDefault(); }}
      className="grid w-[min(248px,calc(100vw-24px))] gap-2.5 rounded-xl border-border bg-popover p-3 text-popover-foreground shadow-xl">
      {backingVolumeEntry}
      {meterVolumeEntry}
    </PopoverContent>
  </Popover>;

  const speedPanelBody = (
    <>
      <strong className="text-xs font-semibold">伴奏速度</strong>
      <div className="flex flex-wrap gap-1">
        {[1, 0.9, 0.85, 0.8, 0.75, 0.7, 0.6, 0.5].map((value) => {
          const active = Math.abs(speed - value) < 0.001;
          return <Button key={value} type="button" size="xs" variant={active ? "secondary" : "outline"}
            aria-pressed={active} disabled={busy || exportDisabled} onClick={() => applySpeed(value)}>{value.toFixed(2)}x</Button>;
        })}
      </div>
      <div className="flex gap-1">
        <Button type="button" size="xs" variant="outline" disabled={busy || exportDisabled || speed <= 0.5}
          onClick={() => applySpeed(Math.max(0.5, speed - 0.05))}>−0.05x</Button>
        <Button type="button" size="xs" variant="outline" disabled={busy || exportDisabled || speed >= 1.5}
          onClick={() => applySpeed(Math.min(1.5, speed + 0.05))}>+0.05x</Button>
      </div>
      <form className="flex items-center gap-1" onSubmit={(event) => { event.preventDefault(); applySpeed(Number(speedDraft)); }}>
        <Input aria-label="自定义伴奏倍率" className="h-8 text-xs" type="number" min="0.5" max="1.5" step="0.001" required
          value={speedDraft} onChange={(event) => setSpeedDraft(event.currentTarget.value)} />
        <Button type="submit" size="xs" variant="outline" disabled={busy || exportDisabled}>应用</Button>
      </form>
      <div className="w-full border-t border-border pt-2">
        <small className="text-muted-foreground">原速 {baseIsValid ? baseBpm : "未设"} BPM · 当前约 {effectiveBpm ?? "—"} BPM</small>
        <form className="mt-1.5 flex items-center gap-1" onSubmit={(event) => {
          event.preventDefault();
          if (baseIsValid) applySpeed(Number(tempoDraft || effectiveBpm) / baseBpm);
        }}>
          <Input aria-label="目标练习 BPM" className="h-8 text-xs" type="number" step="1"
            min={baseIsValid ? Math.ceil(baseBpm * 0.5) : undefined}
            max={baseIsValid ? Math.floor(baseBpm * 1.5) : undefined}
            placeholder={String(effectiveBpm ?? "")} value={tempoDraft}
            onChange={(event) => setTempoDraft(event.currentTarget.value)}
            disabled={!baseIsValid} />
          <Button type="submit" size="xs" variant="outline" disabled={busy || exportDisabled || !tempoDraft.trim() || !baseIsValid}>按 BPM 变速</Button>
        </form>
        <Button className="mt-1.5" type="button" size="xs" variant="outline"
          disabled={busy || exportDisabled || effectiveBpm === null || effectiveBpm < 24 || effectiveBpm > 240 || speed === 1}
          title="将当前练习 BPM 作为 1.00x 的联动基准，不修改曲谱的 BPM"
          onClick={() => { if (effectiveBpm !== null) applySpeed(1, effectiveBpm); }}>
          将当前 BPM 标定为原速
        </Button>
      </div>
    </>
  );

  const segmentsPanelBody = (
    <>
      <div className="flex items-center justify-between gap-2">
        <strong className="text-xs font-semibold">分段练习</strong><small className="text-muted-foreground">仅本机</small>
      </div>
      {segment && baseIsValid ? <form className="grid gap-2" onSubmit={event => { event.preventDefault(); savePracticeSegment(); }}>
        <div className="text-xs break-words">{segment.label} · 当前约 {effectiveBpm} BPM</div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex shrink-0 items-center gap-1.5 text-xs">目标 BPM <Input aria-label="分段目标 BPM" type="number" min={goalMin} max={goalMax} step={1}
            className="h-7 w-16 text-xs" value={segmentTarget} placeholder={String(savedSegment?.targetBpm ?? effectiveBpm ?? "")}
            onChange={event => setSegmentTarget(event.currentTarget.value)} /></label>
          <Button type="submit" size="xs" disabled={busy || exportDisabled}>{savedSegment ? "更新进度" : "保存当前段"}</Button>
        </div>
      </form> : <p className="m-0 text-xs text-muted-foreground">{androidPractice ? "点谱面上方的「选小节循环」，先点起点，再点终点，就能保存这一段。" : "在六线谱上拖选或 Shift＋点击圈出小节，再保存这一段。"}</p>}
      {practiceSegments.length > 0 && <ul className="m-0 grid list-none gap-1 border-t border-border p-0 pt-2">
        {practiceSegments.map(entry => {
          const available = following && entry.scope === segmentScope && !!duration && entry.range[1] <= duration;
          return <li key={entry.key} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-1.5 rounded-md bg-secondary/70 px-2 py-1.5">
            <div className="min-w-0">
              <div className="break-words text-xs font-medium">{entry.label}</div>
              <small className="text-muted-foreground">{available ? `当前 ${Math.round(baseBpm * entry.speed)} / 目标 ${entry.targetBpm} BPM` : "谱面或伴奏设置已变化"}</small>
            </div>
            <Button type="button" size="xs" variant="outline" disabled={!available || status !== "stopped" || busy || exportDisabled}
              title={status !== "stopped" ? "先停止伴奏再切换练习段" : undefined} onClick={() => resumePracticeSegment(entry)}>续练</Button>
            <Button type="button" size="icon-xs" variant="ghost" aria-label={`移除练习段 ${entry.label}`}
              onClick={() => removePracticeSegment(entry)}><X aria-hidden="true" /></Button>
          </li>;
        })}
      </ul>}
    </>
  );

  const syncOrOffsetPanelBody = (
    <>
      <strong className="text-xs font-semibold">{options === "sync" ? "联动谱面与练琴设置" : "伴奏对齐"}</strong>
      <label className="flex items-center gap-2 text-xs">同步偏移（秒）<Input className="h-8 w-24 text-xs" type="number" min="-600" max="36000" step="0.001"
        value={offset} disabled={settingsDisabled} onChange={(event) => setOffset(event.target.value)} /></label>
      <label className="flex items-center gap-2 text-xs">节拍（BPM）<Input className="h-8 w-24 text-xs" type="number" min="24" max="240" step="1"
        value={bpm} disabled={settingsDisabled} onChange={(event) => setBpm(event.target.value)} /></label>
      {options === "sync" && <>
        <label className="flex cursor-pointer items-center gap-2 text-xs">
          <Switch id="backing-loop" checked={loop} disabled={settingsDisabled}
            onCheckedChange={(checked) => setLoop(checked)} />
          <span>A/B 循环</span>
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="grid gap-1 text-xs">A（秒）<Input id="backing-a" className="h-8 text-xs" type="number" step="0.001" min="0" max={duration}
            value={start} disabled={settingsDisabled || !loop} onChange={(event) => setStart(event.target.value)} /></label>
          <label className="grid gap-1 text-xs">B（秒）<Input id="backing-b" className="h-8 text-xs" type="number" step="0.001" min="0" max={duration}
            value={end} disabled={settingsDisabled || !loop} onChange={(event) => setEnd(event.target.value)} /></label>
        </div>
        <label className="flex cursor-pointer items-center gap-2 text-xs">
          <Switch checked={follow.click} disabled={busy || exportDisabled}
            onCheckedChange={(checked) => setClick(checked)} />
          <span>伴奏跟拍</span>
        </label>
        {follow.click && <>
          <label className="flex items-center gap-2 text-xs">跟拍拍号
            <StudioSelect label="跟拍拍号" value={follow.meter} disabled={busy || exportDisabled}
              options={[[2, "2/4"], [3, "3/4"], [4, "4/4"], [6, "6/8"]]}
              onChange={(value) => updateFollow({ meter: Number(value) })} />
          </label>
          <div className="flex w-full items-center gap-2 text-xs">
            <span className="shrink-0">跟拍音量</span>
            <Slider className="flex-1" aria-label="跟拍音量" min={0} max={100} value={[clickVolume]} disabled={busy || exportDisabled}
              onValueChange={([next]) => { if (typeof next === "number") savePracticeVolume("metronome", next); }} />
            <span className="w-8 text-right font-mono text-[11px] tabular-nums text-muted-foreground">{clickVolume}%</span>
          </div>
        </>}
        {guideSections.length > 0 && <label className="flex items-center gap-2 text-xs">联动六线谱
          <StudioSelect label="联动六线谱" value={following ? follow.section : "off"} disabled={busy || exportDisabled}
            options={[["off", "关闭"], ["all", "整份六线谱（按谱面顺序）"], ...guideSections.map(({ section, index }) => [index, tabTitle(section)] as const)]}
            onChange={(value) => updateFollow(value === "off" ? { enabled: false } : { enabled: true, section: value })} />
        </label>}
        {follow.section === "all" && guideEnabled && <small className="text-muted-foreground">只串联六线谱；未标时值的歌词不计入联动。</small>}
        {following && guideEnabled && guideFirstNote !== null && Number.isFinite(previewOffset) && <small className="text-muted-foreground">
          首个合成音在伴奏 {formatTime(Math.max(0, guideFirstNote + previewOffset))} 附近（保留谱头休止和对齐偏移）。
        </small>}
        {guideEnabled && <>
          <label className="flex items-center gap-2 text-xs">合成吉他音色
            <StudioSelect label="合成吉他音色" value={follow.tone} disabled={busy || exportDisabled}
              options={guitarTones.map(({ value, label }) => [value, label])}
              onChange={(value) => updateFollow({ tone: value as GuitarTone })} />
          </label>
          <small className="text-muted-foreground">在「音量」中调节吉他，静音后仍可跟随光标。</small>
        </>}
      </>}
      {options === "offset" && <div className="flex flex-wrap gap-1">
        <Button type="button" size="xs" variant="outline" disabled={busy || exportDisabled}
          onClick={() => updateOffset(Number(offset) - 0.02)}>−0.02s</Button>
        <Button type="button" size="xs" variant="outline" disabled={busy || exportDisabled}
          onClick={() => updateOffset(Number(offset) + 0.02)}>+0.02s</Button>
        <Button type="button" size="xs" variant="outline" disabled={busy || exportDisabled || status === "stopped"}
          onClick={() => alignToPosition(false)}>当前位置对齐首小节</Button>
        <Button type="button" size="xs" variant="outline" disabled={busy || exportDisabled || status === "stopped" || guideFirstNote === null}
          onClick={() => alignToPosition(true)}>当前位置对齐首音</Button>
      </div>}
      <div className="flex w-full flex-wrap items-center gap-1.5 border-t border-border pt-2">
        <Button variant="outline" size="xs" type="button" disabled={settingsDisabled} onClick={persistSettings}>保存练琴设置</Button>
        <Button id="backing-detach" type="button" size="xs" variant="outline" disabled={busy || exportDisabled}
          title="解除本曲的伴奏绑定" aria-label="解除本曲的伴奏绑定" onClick={() => { rememberedCueByScore.delete(scoreId); onDetach(); }}><Link2Off aria-hidden="true" />解除绑定</Button>
        <Button type="button" size="xs" variant="outline" disabled={exportDisabled} onClick={exportPack}>导出练琴包</Button>
      </div>
    </>
  );

  return (
    <section id="backing" className="practice-backing" data-android-backing={compactAndroid || undefined} aria-label="伴奏">
      {meterButtonPortal ? createPortal(meterButton, meterButtonPortal) : meterButtonPortal === undefined ? meterButton : null}
      {meterPortal && createPortal(<>
        <label>原速 BPM <Input type="number" min={24} max={240} step={1} value={bpm}
          disabled={settingsDisabled} onChange={(event) => setBpm(event.currentTarget.value)} /></label>
        <label>跟拍拍号<NativeSelect value={follow.meter} disabled={busy || exportDisabled}
          onChange={(event) => updateFollow({ meter: Number(event.currentTarget.value) })}>
          <NativeSelectOption value={2}>2/4</NativeSelectOption><NativeSelectOption value={3}>3/4</NativeSelectOption>
          <NativeSelectOption value={4}>4/4</NativeSelectOption><NativeSelectOption value={6}>6/8</NativeSelectOption>
        </NativeSelect></label>
      </>, meterPortal)}
      {volumePortal ? createPortal(
        <>
        {backingVolumeEntry}
        {meterVolumeEntry}
        </>, volumePortal) : volumePortal === undefined ? volumeEntry : null}
      <div className="practice-backing-main">
        <div className="practice-transport" role="group" aria-label="伴奏播放">
          <Button id="backing-restart" type="button" size="icon-xs" aria-label="回到起点" variant="outline"
              disabled={busy || exportDisabled || status === "stopped"} title="R / Home 回到循环起点"
              onClick={() => restartLoopHotkey()}><SkipBack aria-hidden="true" /></Button>
          <Button id="backing-play" size="xs" type="button" disabled={busy || exportDisabled}
          onClick={togglePlayback} title={playLabel + "伴奏（空格）"}>
          {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}{status === "stopped" ? (hasCued ? "继续" : "播放") : playLabel}
        </Button>
          <Button id="backing-stop" type="button" size="icon-xs" variant="outline" disabled={!busy && status === "stopped" && !hasCued}
        title="停止伴奏并回到起点" aria-label="停止伴奏" onClick={stopPlayback}><Square aria-hidden="true" /></Button>
        </div>
        <span className="practice-backing-name" title={trackLabel}>{trackLabel}</span>
      <Progress canSeek={!busy && !exportDisabled}
        loopRange={shownLoop} restrictLoop={status !== "stopped"}
        seek={(seconds) => change(async (operation) => {
          if (status === "stopped") {
            cuedPosition.current = seconds > 0 ? seconds : null;
            setHasCued(seconds > 0);
          } else await invoke("seek_backing", { scoreId, owner: transportOwner, seconds });
          if (stillCurrent(operation)) usePlaybackClock.setState({ seconds });
        })} />
      </div>
      {compactAndroid && <div className="flex shrink-0 items-center gap-1">
        {!compactOptionsOpen && segmentButtonLabel === "保存练习段" &&
          <Button type="button" size="xs" variant="outline" className="android-backing-more whitespace-nowrap"
            disabled={busy || exportDisabled} aria-controls={segmentsPanelId} onClick={() => {
              setSegmentTarget("");
              onCompactOptionsChange?.(true);
              setOptions("segments");
            }}>保存练习段</Button>}
        <Button type="button" size="xs" variant="outline" className="android-backing-more whitespace-nowrap"
          aria-expanded={compactOptionsOpen} onClick={() => { onCompactOptionsChange?.(!compactOptionsOpen); setOptions(null); }}>伴奏设置</Button>
      </div>}
      <div className="practice-backing-actions" hidden={compactAndroid && !compactOptionsOpen} aria-label="速度、循环与联动">
        {compactAndroid && <div className="flex flex-wrap gap-1">
          <Button type="button" size="xs" variant="outline" disabled={busy || exportDisabled || status === "stopped"}
            onClick={restartLoopHotkey}><SkipBack aria-hidden="true" />回到起点</Button>
          <Button type="button" size="xs" variant="outline" disabled={!busy && status === "stopped" && !hasCued}
            onClick={stopPlayback}><Square aria-hidden="true" />停止伴奏</Button>
        </div>}
      <Popover open={!compactAndroid && options === "speed"} onOpenChange={(open) => { if (!open && options === "speed") setOptions(null); }}>
        <PopoverAnchor asChild>
          <div ref={speedRef} className="practice-backing-pair">
            <Button size="xs" variant="outline" type="button" id="backing-speed" aria-label="伴奏速度"
              aria-expanded={options === "speed"} disabled={busy || exportDisabled}
              title="左键切换速度；右键打开预设和自定义倍率"
              onClick={() => applySpeed([1, 0.9, 0.8, 0.7, 0.6, 0.5].find((value) => value < speed - 0.025) ?? 1)}
              onContextMenu={(event) => { event.preventDefault(); setOptions("speed"); }}
              onKeyDown={(event) => { if (event.key === "ArrowUp") { event.preventDefault(); setOptions("speed"); } }}>
              {speed.toFixed(2)}x</Button>
            <Button size="icon-xs" variant="outline" type="button" aria-label="伴奏速度预设" aria-expanded={options === "speed"}
              disabled={busy || exportDisabled} onClick={() => setOptions((open) => open === "speed" ? null : "speed")}>
              <ChevronDown aria-hidden="true" />
            </Button>
            {compactAndroid && options === "speed" && (
              <div data-dock-popover="" className="mt-1 flex w-full flex-col gap-2 rounded-xl border border-border bg-card p-3 text-foreground">
                {speedPanelBody}
              </div>
            )}
          </div>
        </PopoverAnchor>
        <PopoverContent side="top" align="start" sideOffset={8} collisionPadding={12} data-dock-popover=""
          onPointerDownOutside={(event) => { if (speedRef.current?.contains(event.target as Node)) event.preventDefault(); }}
          className="flex max-h-[min(65dvh,460px)] w-[min(264px,calc(100vw-24px))] flex-col gap-2 overflow-y-auto rounded-xl border-border bg-popover p-3 text-popover-foreground shadow-xl">
          {speedPanelBody}
        </PopoverContent>
      </Popover>
      {androidPractice && <Button size="xs" type="button" variant="outline"
        className="practice-background-toggle" aria-pressed={backgroundPlayback} disabled={busy || playing || exportDisabled}
        title="开启后下一次播放可在锁屏或切到其他应用时继续"
        onClick={() => setBackgroundPlayback((enabled) => !enabled)}>后台续播</Button>}
      <Popover open={!compactAndroid && options === "segments"} onOpenChange={(open) => { if (!open && options === "segments") setOptions(null); }}>
        <PopoverAnchor asChild>
          <div ref={segmentsRef} className="practice-backing-loop relative" data-loop-active={shownLoop ? "" : undefined}>
            <span className="practice-backing-loop-state" role="status" title={shownLoop ? "A–B 循环已开启" : "A–B 循环未开启"}>
              <Repeat2 aria-hidden="true" />A–B<span className="sr-only">{shownLoop ? "循环已开启" : "循环未开启"}</span>
            </span>
            <ButtonGroup aria-label="设置 A–B 循环">
              <Button size="xs" variant="outline" type="button" disabled={busy || exportDisabled || !duration}
                aria-label={start ? `设置 A 点，当前 ${formatTime(Number(start))}` : "设置循环起点 A"}
                title="将当前位置设为循环起点（快捷键 [）" onClick={() => markLoopPoint("A")}>{start ? `A ${formatTime(Number(start))}` : "设 A"}</Button>
              <Button size="xs" variant="outline" type="button" disabled={busy || exportDisabled || !duration || (status === "stopped" && !start.trim())}
                aria-label={end ? `设置 B 点，当前 ${formatTime(Number(end))}` : "设置循环终点 B"}
                title={status === "stopped" ? "设置 B 点，等按播放后再循环（快捷键 ]）" : "将当前位置设为 B 点并立即循环（快捷键 ]）"} onClick={() => markLoopPoint("B")}>{end ? `B ${formatTime(Number(end))}` : "设 B"}</Button>
              <Button size="icon-xs" variant="outline" type="button" aria-label="清除 A–B 循环" title="清除 A–B 循环（快捷键 \）"
                disabled={busy || exportDisabled || !(start !== "" || end !== "" || loop || shownLoop)}
                onClick={clearLoop}><X aria-hidden="true" /></Button>
            </ButtonGroup>
            {guideSections.length > 0 && <Button size="xs" variant="outline" type="button"
              aria-expanded={options === "segments"} aria-controls={segmentsPanelId}
              title={segmentButtonLabel === "保存练习段" ? "保存当前完整小节范围，并设置目标 BPM" : "查看和续练已保存的小节"}
              onClick={() => { setSegmentTarget(""); setOptions(open => open === "segments" ? null : "segments"); }}>
              {segmentButtonLabel}
            </Button>}
            {compactAndroid && options === "segments" && (
              <section id={segmentsPanelId} data-dock-popover="" aria-label="分段练习"
                className="practice-segment-panel mt-1 grid w-full gap-2 rounded-xl border border-border bg-card p-3 text-foreground">
                {segmentsPanelBody}
              </section>
            )}
          </div>
        </PopoverAnchor>
        <PopoverContent id={segmentsPanelId} side="top" align="end" sideOffset={8} collisionPadding={12} data-dock-popover=""
          onPointerDownOutside={(event) => { if (segmentsRef.current?.contains(event.target as Node)) event.preventDefault(); }}
          aria-label="分段练习"
          className="practice-segment-panel grid max-h-[min(60dvh,420px)] w-[min(320px,calc(100vw-24px))] gap-2 overflow-y-auto rounded-xl border-border bg-popover p-3 text-popover-foreground shadow-xl">
          {segmentsPanelBody}
        </PopoverContent>
      </Popover>
      <Popover open={!compactAndroid && (options === "sync" || options === "offset")}
        onOpenChange={(open) => { if (!open && (options === "sync" || options === "offset")) setOptions(null); }}>
        <PopoverAnchor asChild>
          <div ref={optionsRef} className="practice-backing-pair">
            <Button id="backing-follow" size="xs" variant={following ? "default" : "outline"} type="button"
              aria-pressed={following} disabled={busy || exportDisabled}
              title="左键切换联动；右键选择跟拍和六线谱"
              onClick={() => updateFollow({ enabled: !following })}
              onContextMenu={(event) => { event.preventDefault(); setOptions("sync"); }}>联动谱面{following ? " ✓" : ""}</Button>
            <Button size="icon-xs" variant="outline" type="button" aria-label="联动谱面设置" aria-expanded={options === "sync"}
              onClick={() => setOptions((open) => open === "sync" ? null : "sync")}><ChevronDown aria-hidden="true" /></Button>
            <Button ref={offsetButton} size="xs" variant="outline" type="button" disabled={busy || exportDisabled}
              title="播放时点击对齐首小节；用旁边的下拉微调，也可滚轮微调"
              onClick={() => status === "stopped" ? setOptions("offset") : alignToPosition(false)}
              onContextMenu={(event) => { event.preventDefault(); setOptions("offset"); }}
              onKeyDown={(event) => { if (event.key === "ArrowUp") { event.preventDefault(); setOptions("offset"); } }}>
              对齐 {Number(offset || 0).toFixed(2)}s</Button>
            <Button size="icon-xs" variant="outline" type="button" aria-label="伴奏对齐设置"
              aria-expanded={options === "offset"} disabled={busy || exportDisabled}
              onClick={() => setOptions((open) => open === "offset" ? null : "offset")}>
              <ChevronDown aria-hidden="true" />
            </Button>
            {compactAndroid && (options === "sync" || options === "offset") && (
              <div data-dock-popover="" className="mt-1 flex w-full flex-col items-start gap-2 rounded-xl border border-border bg-card p-3 text-foreground">
                {syncOrOffsetPanelBody}
              </div>
            )}
          </div>
        </PopoverAnchor>
        <PopoverContent side="top" align="end" sideOffset={8} collisionPadding={12} data-dock-popover=""
          onPointerDownOutside={(event) => { if (optionsRef.current?.contains(event.target as Node)) event.preventDefault(); }}
          className="flex max-h-[min(65dvh,460px)] w-[min(320px,calc(100vw-24px))] flex-col items-start gap-2 overflow-y-auto rounded-xl border-border bg-popover p-3 text-popover-foreground shadow-xl">
          {syncOrOffsetPanelBody}
        </PopoverContent>
      </Popover>
      </div>
    </section>
  );
}

function BackingBeat({ beats, bpm, offset }: { beats: number; bpm: number; offset: number }) {
  const active = usePlaybackClock(({ seconds }) => seconds === null || seconds < offset ? -1
    : Math.floor((seconds - offset) * bpm / (beats === 6 ? 30 : 60)) % beats);
  return <BeatStrip active={active} beats={beats} />;
}
