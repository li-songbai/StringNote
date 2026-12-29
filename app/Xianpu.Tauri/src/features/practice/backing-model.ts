import type {
  BackingPositionResponse,
  BackingStartRequestPayload,
  BackingStartResponse,
  BackingSyncRequest,
} from "@/api/ipc-types";
import type { AndroidAudioPause, AndroidAudioResumed } from "@/platform/android";
import type { GuideVisit, GuitarTone } from "@/session";
import type { TabSection } from "@/tab";
import { isValidBackingBpm } from "@/backing-tempo";

export interface BackingClockPatch {
  seconds?: number | null;
  duration?: number;
  guide?: { visits: GuideVisit[]; loop: [number, number] | null; idle?: boolean } | null;
  guideAction?: null;
}

export interface BackingControllerPorts {
  beginBacking: (scoreId: string, owner: string, expectedGeneration: number | null) => Promise<number>;
  startBacking: (request: BackingStartRequestPayload) => Promise<BackingStartResponse>;
  pauseBacking: (paused: boolean, generation: number) => Promise<void>;
  stopBacking: (scoreId: string, owner: string) => Promise<void>;
  seekBacking: (scoreId: string, owner: string, seconds: number, generation?: number) => Promise<void>;
  backingPosition: (scoreId: string, generation?: number) => Promise<BackingPositionResponse>;
  backingDuration: (scoreId: string) => Promise<number>;
  acquireAudio: (backgroundTitle?: string) => Promise<void>;
  releaseAudio: () => void;
  readMetronomeGain: () => number;
  nowMs: () => number;
  getClockSeconds: () => number | null;
  setClock: (patch: BackingClockPatch | ((prev: { guide: { visits: GuideVisit[]; loop: [number, number] | null; idle?: boolean } | null }) => BackingClockPatch)) => void;
  notify: (text: string, isError?: boolean) => void;
  cueStore?: Map<string, number>;
}

export interface BackingControllerSnapshot {
  status: BackingStatus;
  busy: boolean;
  transientFocusPaused: boolean;
  hasCued: boolean;
  duration?: number;
  backingError: string | null;
  activeLoop: [number, number] | null;
  guideFirstNote: number | null;
}

export interface BackingStartParams {
  revision: number;
  loopRange: [number, number] | null;
  speed: number;
  bpm: number;
  offset: number;
  volumePercent: number;
  follow: BackingFollow;
  canFollow: boolean;
  backgroundTitle?: string;
  paused?: boolean;
  position?: number;
}

export type BackingStatus = "stopped" | "playing" | "paused";
export type BackingPanelKey = "sync" | "align" | "speed" | "segments";
export type AndroidBackingTab = "speed" | "sound" | "align";

export type BackingFollow = {
  enabled: boolean;
  click: boolean;
  meter: number;
  section: string;
  tone: GuitarTone;
};

export type StartOptions = {
  paused?: boolean;
  position?: number;
  offset?: number;
  speed?: number;
  bpm?: number;
  follow?: BackingFollow;
};

export function formatTime(value: number): string {
  const centiseconds = Math.max(0, Math.round(value * 100));
  return `${Math.floor(centiseconds / 6000)}:${((centiseconds % 6000) / 100).toFixed(2).padStart(5, "0")}`;
}

export function seekableTime(seconds: number, duration: number, loopRange: [number, number] | null): number {
  const min = loopRange?.[0] ?? 0;
  const end = loopRange?.[1] ?? duration;
  const max = Math.max(min, end - Math.min(0.001, (end - min) / 2));
  return Math.max(min, Math.min(seconds, max));
}

export function initialMeter(sections: TabSection[]): number {
  const meter = sections[0]?.Bars[0]?.TimeSignature || sections[0]?.TimeSignature;
  return meter === "6/8" ? 6 : meter === "3/4" ? 3 : meter === "2/4" ? 2 : 4;
}

export const MAX_REMEMBERED_CUES = 64;
export const rememberedCueByScore = new Map<string, number>();

export function rememberBackingCue(
  cues: Map<string, number>,
  scoreId: string,
  pos: number | null,
  maxEntries = MAX_REMEMBERED_CUES,
): void {
  cues.delete(scoreId);
  if (pos === null || !Number.isFinite(pos) || pos <= 0) return;
  cues.set(scoreId, pos);
  while (cues.size > maxEntries) {
    const oldest = cues.keys().next().value;
    if (oldest === undefined) break;
    cues.delete(oldest);
  }
}

export function isValidBackingOffset(offset: number): boolean {
  return Number.isFinite(offset) && offset >= -600 && offset <= 36_000;
}

export function canFollowTabSection(section: string, guideSections: { index: number }[]): boolean {
  return section === "all"
    ? guideSections.length > 0
    : section !== "" && guideSections.some((item) => item.index === Number(section));
}

export function resolvePlaybackStartPosition(
  cued: number | null,
  loopRange: [number, number] | null,
): number | undefined {
  if (cued !== null && loopRange && (cued < loopRange[0] || cued >= loopRange[1])) {
    return loopRange[0];
  }
  return cued ?? undefined;
}

export function buildBackingSyncPayload(params: {
  scoreId: string;
  revision: number;
  bpm: number;
  offset: number;
  follow: BackingFollow;
  canFollow: boolean;
  metronomeGain: number;
}): { sync: BackingSyncRequest | null; warnMissingSync: boolean } {
  const { scoreId, revision, bpm, offset, follow, canFollow, metronomeGain } = params;
  const canSync = isValidBackingBpm(bpm) && isValidBackingOffset(offset);
  const wantsClick = follow.click;
  const wantsGuide = follow.enabled && canFollow;
  if (!canSync) {
    return { sync: null, warnMissingSync: wantsGuide || wantsClick };
  }
  // Keep a silent click lane so toggling it never restarts the stream.
  return {
    sync: {
      bpm,
      offset,
      click: [follow.meter, wantsClick ? metronomeGain : 0],
      guide: wantsGuide
        ? {
            scoreId,
            revision,
            section: follow.section === "all" ? null : Number(follow.section),
            tone: follow.tone,
          }
        : null,
    },
    warnMissingSync: false,
  };
}

export type StoppedLoopMarkOutcome =
  | {
      ok: true;
      nextStart?: string;
      nextEnd?: string;
      nextLoop: boolean;
      range: [number, number] | null;
      cueSeconds: number;
      shouldSave: boolean;
      notice: string;
    }
  | { ok: false; error: string };

export function computeStoppedLoopMark(params: {
  point: "A" | "B";
  cue: number;
  duration: number;
  startText: string;
  endText: string;
  hadStoredLoop: boolean;
}): StoppedLoopMarkOutcome {
  const { point, cue, duration, startText, endText, hadStoredLoop } = params;
  const here = Math.round(Math.max(0, Math.min(duration, cue)) * 1000) / 1000;
  const previousA = startText.trim() ? Number(startText) : undefined;
  const previousB = endText.trim() ? Number(endText) : undefined;
  if (point === "A") {
    const range: [number, number] | null = previousB !== undefined && previousB - here >= 0.1
      ? [here, previousB]
      : null;
    return {
      ok: true,
      nextStart: String(here),
      nextEnd: range ? undefined : "",
      nextLoop: range !== null,
      range,
      cueSeconds: here,
      shouldSave: Boolean(range || hadStoredLoop),
      notice: `已标记 A：${formatTime(here)}。拖动进度条再设 B，播放不会自动开始。`,
    };
  }
  if (previousA === undefined) {
    return { ok: false, error: "请先在进度条上定位并设置 A 点。" };
  }
  if (here - previousA < 0.1) {
    return { ok: false, error: "B 点需在 A 点之后至少 0.1 秒。" };
  }
  const range: [number, number] = [previousA, here];
  return {
    ok: true,
    nextEnd: String(here),
    nextLoop: true,
    range,
    cueSeconds: previousA,
    shouldSave: true,
    notice: `循环已就绪：${formatTime(previousA)} → ${formatTime(here)}。按播放开始。`,
  };
}

export type ActiveLoopMarkOutcome =
  | {
      ok: true;
      nextStart?: string;
      nextEnd?: string;
      nextLoop: boolean;
      range: [number, number] | null;
      restartPosition?: number;
      shouldRestart: boolean;
      shouldSave: boolean;
      notice: string;
    }
  | { ok: false; error: string };

export function computeActiveLoopMark(params: {
  point: "A" | "B";
  position: number;
  duration?: number;
  startText: string;
  endText: string;
  hadActiveLoop: boolean;
}): ActiveLoopMarkOutcome {
  const { point, position, duration, startText, endText, hadActiveLoop } = params;
  const here = Math.floor(position * 1000) / 1000;
  const previousA = startText.trim() ? Number(startText) : Number.NaN;
  const previousB = endText.trim() ? Number(endText) : Number.NaN;
  if (point === "A") {
    const keepB = Number.isFinite(previousB) && previousB > here + 0.4;
    const range: [number, number] | null = keepB ? [here, previousB] : null;
    return {
      ok: true,
      nextStart: String(here),
      nextEnd: keepB ? undefined : "",
      nextLoop: keepB,
      range,
      restartPosition: here,
      shouldRestart: Boolean(range || hadActiveLoop),
      shouldSave: Boolean(range || hadActiveLoop),
      notice: `已设置循环起点 A：${formatTime(here)}。`,
    };
  }
  const b = Math.min(duration ?? Math.max(0.5, here), Math.max(0.5, here));
  if (b < 0.1) return { ok: false, error: "伴奏太短，无法设置循环。" };
  const a = Number.isFinite(previousA) && b > previousA + 0.4 ? previousA : Math.max(0, b - 8);
  return {
    ok: true,
    nextStart: String(a),
    nextEnd: String(b),
    nextLoop: true,
    range: [a, b],
    shouldRestart: true,
    shouldSave: true,
    notice: `已开启 A–B 循环：${formatTime(a)} → ${formatTime(b)}。`,
  };
}

export function computeNextFollowConfig(
  current: BackingFollow,
  patch: Partial<BackingFollow>,
  guideSections: { index: number }[],
): { next: BackingFollow; nextActive: boolean; blockedNoSections: boolean } {
  const next = { ...current, ...patch };
  if (next.enabled && !canFollowTabSection(next.section, guideSections) && guideSections.length) {
    next.section = "all";
  }
  const nextActive = next.enabled && canFollowTabSection(next.section, guideSections);
  if (next.enabled && !nextActive) {
    next.enabled = false;
    return { next, nextActive: false, blockedNoSections: Boolean(patch.enabled) };
  }
  return { next, nextActive, blockedNoSections: false };
}

export interface BackingFocusGuardState {
  mounted: boolean;
  scoreId: string;
  playbackGeneration: number | null;
  status: BackingStatus;
  transientFocusPaused: boolean;
  changing: boolean;
}

export function isResumableAndroidPause(detail?: AndroidAudioPause): boolean {
  if (!detail?.resumable) return false;
  return detail.reason !== "device-disconnected" && detail.reason !== "focus-permanent";
}

export function shouldAcceptAndroidResume(
  state: BackingFocusGuardState,
  detail: AndroidAudioResumed,
): boolean {
  return (
    state.mounted
    && state.scoreId === detail.scoreId
    && state.playbackGeneration !== null
    && state.playbackGeneration === detail.generation
    && state.status === "paused"
    && state.transientFocusPaused
    && !state.changing
  );
}

export function shouldAcceptBackingPoll(
  progress: BackingPositionResponse,
  expected: {
    requestedRevision: number;
    currentRevision: number;
    scoreId: string;
    requestedGeneration: number | null;
  },
): boolean {
  if (expected.requestedRevision !== expected.currentRevision) return false;
  if (progress.scoreId !== undefined && progress.scoreId !== null && progress.scoreId !== expected.scoreId) {
    return false;
  }
  if (
    expected.requestedGeneration !== null
    && progress.generation !== undefined
    && progress.generation !== expected.requestedGeneration
  ) {
    return false;
  }
  return true;
}
