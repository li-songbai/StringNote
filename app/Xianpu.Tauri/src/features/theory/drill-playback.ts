import { audibleAudioTime, drillElapsedSeconds, drillStartTimes } from "@/audio-output-clock";
import { createDrillAudioLease, type DrillAudioLease } from "@/drill-audio-focus";
import { createDrillPerformance } from "@/drill-performance";
import { loadGuitarSamples, playWoodblockClick } from "@/guitar-sample-bank";
import {
  drillBackingBars,
  drillPlaybackRange,
  generateDrill,
  type DrillOptions,
  type DrillPositionBounds,
  type DrillStep,
} from "@/theory-drill";
import { appendDrillSession } from "@/theory-drill-log";
import { readPracticeGain, volumePercentToGain, type GuitarTone } from "@/session";
import { webAudioOutput } from "@/web-audio-output";
import {
  DEFAULT_DRILL_OPTIONS,
  resolveDrillPlaybackCursor,
  type BarRange,
  type DrillBackingBar,
  type DrillPreset,
  type DrillSessionEvent,
} from "./drill-model";

export interface PreparedDrillPlayback {
  preset: DrillPreset;
  bpm: number;
  perBar: number;
  first: number;
  sequence: DrillStep[];
  repeating: boolean;
  includeCountIn: boolean;
  ladder: boolean;
  demo: boolean;
  metro: boolean;
  tone: GuitarTone;
  backingBars: DrillBackingBar[];
  station?: { index: number; seconds: number };
}

export interface ActiveDrillRun {
  runId: number;
  audio: AudioContext;
  focus: DrillAudioLease;
  channels: Record<"demo" | "metro" | "backing", GainNode>;
  interval?: number;
  musicStart?: number;
  musicEnd?: number;
  audible: number;
  presetId: string;
  title: string;
  bpm: number;
  settled: boolean;
}

export interface DrillPlaybackRequest {
  preset: DrillPreset;
  bpm: number;
  shouldLoop: boolean;
  segment: BarRange | null;
  includeCountIn: boolean;
  ladder: boolean;
  demo: boolean;
  metro: boolean;
  backingOn: boolean;
  tone: GuitarTone;
  root: number;
  tuning: number[];
  position: string;
  positionBounds?: DrillPositionBounds;
  drillOptions: Required<DrillOptions>;
  cachedTimeline?: DrillStep[];
  station?: { index: number; seconds: number };
}

export interface DrillPlaybackPorts {
  isBlockedBySave: () => boolean;
  waitForReady?: (runId: number, isCurrent: () => boolean) => Promise<boolean>;
  createAudioContext?: () => AudioContext;
  connectOutput?: (audio: AudioContext) => AudioNode;
  acquireFocus: () => Promise<void>;
  releaseFocus: () => void;
  loadSamples?: (audio: AudioContext, midis: number[], tone: GuitarTone) => Promise<Map<number, AudioBuffer>>;
  playClick?: (audio: AudioContext, destination: AudioNode, time: number, accent: boolean, gain: number) => void;
  createPerformance?: typeof createDrillPerformance;
  nowPerformanceMs?: () => number;
  setIntervalFn?: (fn: () => void, ms: number) => number;
  clearIntervalFn?: (id: number | undefined) => void;
  onStateChange: (patch: { running?: boolean; preparingAudio?: boolean; current?: number; countBeat?: number; bpm?: number }) => void;
  onStep: (step: DrillStep | null, next?: DrillStep | null, meta?: { preRoll?: boolean; highSpeed?: boolean }) => void;
  onStationPlaying?: (stationIndex: number) => void;
  onInvalidStation?: (message: string) => void;
  onFocusDenied?: (station?: { index: number; seconds: number }) => void;
  onSessionFinished: (event: DrillSessionEvent) => void;
  onError: (message: string, station?: { index: number; seconds: number }) => void;
}

/** Step 1: Prepare immutable playback data for the requested exercise/station. */
export function prepareDrillPlaybackData(request: DrillPlaybackRequest): PreparedDrillPlayback | null {
  if (!Number.isInteger(request.bpm) || request.bpm < 30 || request.bpm > 240) return null;
  const full = request.cachedTimeline ?? generateDrill(
    request.preset, request.root, request.tuning, request.position, request.positionBounds,
    request.station ? DEFAULT_DRILL_OPTIONS : request.drillOptions,
  );
  const { perBar, first, sequence } = drillPlaybackRange(request.preset, full, request.segment);
  if (!sequence.length) return null;
  return {
    preset: request.preset, bpm: request.bpm, perBar, first, sequence,
    repeating: request.shouldLoop || Boolean(request.segment) || request.ladder,
    includeCountIn: request.includeCountIn, ladder: request.ladder,
    demo: request.demo, metro: request.metro, tone: request.tone,
    backingBars: request.backingOn ? drillBackingBars(request.preset, request.root) : [],
    station: request.station,
  };
}

function teardownAudioResources(run: ActiveDrillRun, ports: DrillPlaybackPorts, recordProgress: boolean) {
  if (run.settled) return;
  run.settled = true;
  (ports.clearIntervalFn ?? ((id) => window.clearInterval(id)))(run.interval);
  run.interval = undefined;
  const seconds = drillElapsedSeconds(run.audible, run.musicStart, run.musicEnd);
  run.focus.release();
  void run.audio.close().catch(() => {});
  if (recordProgress) {
    const [event] = appendDrillSession([], run.presetId, run.title, run.bpm, seconds);
    if (event) ports.onSessionFinished(event);
  }
}

function openDrillAudioRun(
  runId: number,
  prepared: PreparedDrillPlayback,
  ports: DrillPlaybackPorts,
  isActiveAudio: () => boolean,
): ActiveDrillRun {
  const audio = (ports.createAudioContext ?? (() => new AudioContext({ latencyHint: "interactive" })))();
  try {
    const output = (ports.connectOutput ?? webAudioOutput)(audio);
    const channels = { demo: audio.createGain(), metro: audio.createGain(), backing: audio.createGain() };
    channels.demo.gain.value = readPracticeGain("audition");
    channels.metro.gain.value = readPracticeGain("metronome");
    channels.backing.gain.value = readPracticeGain("backing") * 0.52;
    channels.demo.connect(output);
    channels.metro.connect(output);
    channels.backing.connect(output);
    const focus = createDrillAudioLease(isActiveAudio, ports.acquireFocus, ports.releaseFocus);
    return { runId, audio, focus, channels, audible: 0, presetId: prepared.preset.id, title: prepared.preset.title, bpm: prepared.bpm, settled: false };
  } catch (error) {
    void audio.close().catch(() => {});
    throw error;
  }
}

function loadDrillAudioSamples(audio: AudioContext, prepared: PreparedDrillPlayback, ports: DrillPlaybackPorts) {
  const loadSamples = ports.loadSamples ?? loadGuitarSamples;
  return Promise.all([
    prepared.demo ? loadSamples(audio, prepared.sequence.flatMap((item) => item.notes.map((n) => n.midi)), prepared.tone) : Promise.resolve(new Map<number, AudioBuffer>()),
    prepared.backingBars.length > 0 ? loadSamples(audio, prepared.backingBars.flatMap((bar) => [bar.rootMidi, bar.rootMidi + 7, ...bar.chordMidis]), "electric") : Promise.resolve(new Map<number, AudioBuffer>()),
  ]);
}

function wirePlaybackScheduler(
  run: ActiveDrillRun,
  prepared: PreparedDrillPlayback,
  sampleMap: Map<number, AudioBuffer>,
  backingSampleMap: Map<number, AudioBuffer>,
  ports: DrillPlaybackPorts,
  isCurrentRun: () => boolean,
  stopActiveRun: () => void,
) {
  const { audio, channels } = run;
  const { preset, bpm, sequence, first, perBar, repeating, ladder, includeCountIn, demo, metro, backingBars, station } = prepared;
  const { origin, countBeats, firstNote } = drillStartTimes(audio.currentTime, bpm, includeCountIn);
  run.musicStart = firstNote;
  const musicEnd = station ? firstNote + station.seconds : Infinity;
  if (station) {
    run.musicEnd = musicEnd;
    for (const channel of Object.values(channels)) channel.gain.setValueAtTime(0, musicEnd);
  }
  ports.onStateChange({ preparingAudio: false });
  const scheduleParams = { firstNote, origin, activeBpm: bpm, subdivision: preset.subdivision, feel: preset.feel, sequenceLength: sequence.length, repeating, ladder };
  const playClick = ports.playClick ?? playWoodblockClick;
  const playStep = (ports.createPerformance ?? createDrillPerformance)(audio, channels, sampleMap, backingSampleMap, preset, sequence, first, demo, backingBars);
  countBeats.forEach((time, index) => playClick(audio, channels.metro, time, index === 0, 1.0));

  let nextAt = firstNote;
  let lastVisible = -2;
  let lastAudible = 0;
  let lastCountBeat = 0;

  const queueUntil = (now: number, horizon: number) => {
    while (nextAt <= horizon && nextAt < musicEnd) {
      const event = resolveDrillPlaybackCursor(scheduleParams, nextAt);
      if (event.done) break;
      const time = Math.max(now, nextAt);
      if (!event.count) {
        if (metro && sequence[event.index].beat) playClick(audio, channels.metro, time, event.index % perBar === 0, 0.92);
        playStep(event.index, time, event.tempo);
      }
      nextAt = event.end;
    }
  };
  queueUntil(audio.currentTime, firstNote + 0.35);

  const tick = () => {
    if (!isCurrentRun()) return;
    const now = audio.currentTime;
    const audible = audibleAudioTime(now, (ports.nowPerformanceMs ?? (() => performance.now()))(), audio.getOutputTimestamp?.(), audio.baseLatency, audio.outputLatency);
    const previousAudible = lastAudible;
    lastAudible = Math.min(now, Math.max(lastAudible, audible));
    run.audible = lastAudible;
    if (station && previousAudible < firstNote && lastAudible >= firstNote) ports.onStationPlaying?.(station.index);
    if (lastAudible >= musicEnd) return;
    const display = resolveDrillPlaybackCursor(scheduleParams, lastAudible);
    if (display.done) { stopActiveRun(); return; }
    const beat = display.count && lastAudible >= origin ? Math.floor(display.index / preset.subdivision) + 1 : 0;
    if (beat !== lastCountBeat) { lastCountBeat = beat; ports.onStateChange({ countBeat: beat }); }
    const visible = lastAudible < origin || display.count ? -1 : first + display.index;
    if (visible !== lastVisible) {
      lastVisible = visible;
      ports.onStateChange({ current: visible });
      const next = visible < 0 ? sequence[0] : sequence[display.index + 1] ?? (repeating ? sequence[0] : null);
      ports.onStep(visible < 0 ? null : sequence[Math.max(0, display.index - (sequence[display.index]?.heldFrom ?? 0))], next, { preRoll: display.count, highSpeed: display.tempo * preset.subdivision > 540 });
    }
    if (display.tempo !== run.bpm) { run.bpm = display.tempo; ports.onStateChange({ bpm: display.tempo }); }
    if (nextAt < now - 0.004) nextAt = resolveDrillPlaybackCursor(scheduleParams, now).end;
    queueUntil(now, now + 0.35);
  };
  run.interval = (ports.setIntervalFn ?? ((fn, ms) => window.setInterval(fn, ms)))(tick, 25);
  tick();
}

export function createDrillPlaybackController(ports: DrillPlaybackPorts) {
  let latestRunId = 0;
  let activeRun: ActiveDrillRun | null = null;

  function stop(options: { recordProgress?: boolean } = {}) {
    latestRunId += 1;
    const current = activeRun;
    activeRun = null;
    if (current) teardownAudioResources(current, ports, options.recordProgress ?? true);
    ports.onStateChange({ preparingAudio: false, running: false, current: -1, countBeat: 0 });
    ports.onStep(null);
  }

  async function start(request: DrillPlaybackRequest): Promise<boolean> {
    if (ports.isBlockedBySave()) return false;
    const prepared = prepareDrillPlaybackData(request);
    if (!prepared) {
      if (request.station) ports.onInvalidStation?.("这站没有可播放的练习音，日课已停止。");
      return false;
    }
    if (activeRun) stop({ recordProgress: true });
    const runId = ++latestRunId;
    const isCurrent = () => runId === latestRunId;
    ports.onStateChange({ running: true, preparingAudio: prepared.demo || prepared.backingBars.length > 0 });
    let run: ActiveDrillRun | undefined;
    try {
      if (ports.waitForReady) {
        const ready = await ports.waitForReady(runId, isCurrent);
        if (!isCurrent()) return false;
        if (!ready) {
          stop({ recordProgress: false });
          if (prepared.station) ports.onInvalidStation?.("练习未就绪，日课已停止。");
          return false;
        }
      }
      run = openDrillAudioRun(runId, prepared, ports, () => activeRun?.runId === runId);
      activeRun = run;
      await run.audio.resume();
      if (!isCurrent()) { teardownAudioResources(run, ports, false); return false; }
      const acquired = await run.focus.acquire();
      if (!isCurrent()) { teardownAudioResources(run, ports, false); return false; }
      if (!acquired) { stop({ recordProgress: false }); ports.onFocusDenied?.(prepared.station); return false; }
      const [sampleMap, backingSampleMap] = await loadDrillAudioSamples(run.audio, prepared, ports);
      if (!isCurrent() || activeRun !== run) { teardownAudioResources(run, ports, false); return false; }
      wirePlaybackScheduler(run, prepared, sampleMap, backingSampleMap, ports, isCurrent, () => stop({ recordProgress: true }));
      return true;
    } catch (error) {
      if (!isCurrent()) return false; // stop or replacement already disposed the previous run.
      stop({ recordProgress: false });
      ports.onError(`练功试听失败：${String(error)}`, prepared.station);
      return false;
    }
  }

  return {
    start, stop, getActiveRun: () => activeRun, isRunning: () => activeRun !== null,
    setChannelVolume(channel: "demo" | "metro" | "backing", percent: number) {
      if (!activeRun) return;
      const gain = channel === "backing" ? volumePercentToGain(percent) * 0.52 : volumePercentToGain(percent);
      activeRun.channels[channel].gain.setTargetAtTime(gain, activeRun.audio.currentTime, channel === "backing" ? 0.01 : 0.008);
    },
  };
}
