export const BACKING_MIN_BPM = 24;
export const BACKING_MAX_BPM = 240;
export const SCORE_MIN_BPM = 30;
export const SCORE_MAX_BPM = 240;
export const BACKING_MIN_SPEED = 0.5;
export const BACKING_MAX_SPEED = 1.5;

export function clampScoreBpm(bpm: number): number {
  if (!Number.isFinite(bpm)) return 92;
  return Math.min(SCORE_MAX_BPM, Math.max(SCORE_MIN_BPM, Math.round(bpm)));
}

export function isValidBackingBpm(bpm: number): boolean {
  return Number.isInteger(bpm) && bpm >= BACKING_MIN_BPM && bpm <= BACKING_MAX_BPM;
}

export function normalizeScoreBpm(scoreBpm: number | undefined | null): number | null {
  if (typeof scoreBpm !== "number" || !Number.isFinite(scoreBpm)) return null;
  const rounded = Math.round(scoreBpm);
  return isValidBackingBpm(rounded) ? rounded : null;
}

export function roundBackingSpeed(speed: number): number {
  return Math.round(speed * 1000) / 1000;
}

export function effectiveBackingBpm(baseBpm: number, speed: number): number | null {
  if (
    !isValidBackingBpm(baseBpm) ||
    !Number.isFinite(speed) ||
    speed < BACKING_MIN_SPEED ||
    speed > BACKING_MAX_SPEED
  ) {
    return null;
  }
  return Math.round(baseBpm * speed);
}

export function backingBpmBounds(baseBpm: number): { min: number; max: number } | null {
  if (!isValidBackingBpm(baseBpm)) return null;
  return {
    min: Math.round(baseBpm * BACKING_MIN_SPEED),
    max: Math.round(baseBpm * BACKING_MAX_SPEED),
  };
}

export interface CoupledBackingSpeed {
  speed: number;
  effectiveBpm: number;
  clamped: boolean;
  minBpm: number;
  maxBpm: number;
}

export function computeCoupledBackingSpeed(
  baseBpm: number,
  targetBpm: number,
): CoupledBackingSpeed | null {
  const bounds = backingBpmBounds(baseBpm);
  if (!bounds || !Number.isFinite(targetBpm) || targetBpm <= 0) return null;
  const raw = targetBpm / baseBpm;
  const clampedRatio = Math.min(BACKING_MAX_SPEED, Math.max(BACKING_MIN_SPEED, raw));
  const speed = roundBackingSpeed(clampedRatio);
  const effectiveBpm = Math.round(baseBpm * speed);
  const clamped = targetBpm < bounds.min || targetBpm > bounds.max;
  return { speed, effectiveBpm, clamped, minBpm: bounds.min, maxBpm: bounds.max };
}

export function scoreBaseBpmMismatch(
  baseBpm: number,
  scoreBpm: number | undefined | null,
): number | null {
  const normalized = normalizeScoreBpm(scoreBpm);
  if (normalized === null || !isValidBackingBpm(baseBpm)) return null;
  return normalized !== baseBpm ? normalized : null;
}

export function isBackingAlignDirty(
  offsetDraft: string,
  bpmDraft: string,
  committedOffset: number,
  committedBpm: number,
): boolean {
  const cleanOffset = offsetDraft.trim();
  const cleanBpm = bpmDraft.trim();
  if (!cleanOffset || !cleanBpm) return true;
  const parsedOffset = Number(cleanOffset);
  const parsedBpm = Number(cleanBpm);
  if (!Number.isFinite(parsedOffset) || !Number.isFinite(parsedBpm)) return true;
  return Math.abs(parsedOffset - committedOffset) > 0.0005 || parsedBpm !== committedBpm;
}

export function parseBackingAlignDraft(
  offsetDraft: string,
  bpmDraft: string,
): { ok: true; syncOffset: number; bpm: number } | { ok: false; error: string } {
  const cleanBpm = bpmDraft.trim();
  const parsedBpm = Number(cleanBpm);
  if (!cleanBpm || !isValidBackingBpm(parsedBpm)) {
    return { ok: false, error: "伴奏原速须在 24 至 240 BPM 之间。" };
  }
  const cleanOffset = offsetDraft.trim();
  const parsedOffset = Number(cleanOffset);
  if (!cleanOffset || !Number.isFinite(parsedOffset) || parsedOffset < -600 || parsedOffset > 36_000) {
    return { ok: false, error: "请填写有效的同步偏移（-600 至 36000 秒），不能留空。" };
  }
  return { ok: true, syncOffset: Math.round(parsedOffset * 1000) / 1000, bpm: parsedBpm };
}

/** Compact M:SS display for loop A/B buttons to prevent Row 2 width jump when marking points. */
export function formatCompactLoopTime(value: number): string {
  const totalSeconds = Math.max(0, Math.round(Number.isFinite(value) ? value : 0));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export interface PracticeVolumeState {
  audition: number;
  backing: number;
  metronome: number;
}

export interface PracticeVolumeChannels {
  audition?: boolean;
  backing?: boolean;
  metronome?: boolean;
}

export function hasMutedPracticeChannel(
  volumes: PracticeVolumeState,
  channels: PracticeVolumeChannels,
): boolean {
  if (channels.backing && volumes.backing <= 0) return true;
  if (channels.audition && volumes.audition <= 0) return true;
  if (channels.metronome && volumes.metronome <= 0) return true;
  return false;
}

export function formatPracticeVolumeSummary(
  volumes: PracticeVolumeState,
  channels: PracticeVolumeChannels,
): string {
  const parts: string[] = [];
  if (channels.backing) parts.push(`伴奏 ${volumes.backing}%${volumes.backing <= 0 ? "（静音）" : ""}`);
  if (channels.audition) parts.push(`吉他 ${volumes.audition}%${volumes.audition <= 0 ? "（静音）" : ""}`);
  if (channels.metronome) parts.push(`节拍 ${volumes.metronome}%${volumes.metronome <= 0 ? "（静音）" : ""}`);
  return parts.join(" · ");
}

/** Non-modal practice dock popovers allow Space/R/[/]/\ hotkeys unless an input or true modal is active. */
export const PRACTICE_MODAL_BLOCKER_SELECTOR =
  'dialog[open], [role="dialog"]:not([data-dock-popover="nonmodal"]), [role="menu"], [role="listbox"]';

export function isPracticeHotkeyBlocked(
  root: { querySelector(selector: string): unknown },
  targetIsInteractive: boolean,
): boolean {
  if (targetIsInteractive) return true;
  return Boolean(root.querySelector(PRACTICE_MODAL_BLOCKER_SELECTOR));
}

export interface GuideVisitRange {
  section: number;
  bar: number;
  start: number;
  end: number;
}

/** Finds the active (or nearest preceding) TAB section/bar at a playback timestamp for quick-edit jumps. */
export function findActiveGuideBar(
  visits: readonly GuideVisitRange[] | undefined,
  seconds: number | null,
): { section: number; bar: number } | null {
  if (!visits?.length || seconds === null || !Number.isFinite(seconds)) return null;
  let low = 0;
  let high = visits.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (visits[mid].end <= seconds) low = mid + 1;
    else high = mid;
  }
  const hit = visits[low];
  if (hit && hit.start <= seconds) {
    return { section: hit.section, bar: hit.bar };
  }
  const fallback = visits[Math.max(0, Math.min(visits.length - 1, low - 1))];
  return fallback ? { section: fallback.section, bar: fallback.bar } : null;
}

export interface PracticeTabCursor {
  id: string;
  revision: number;
  section: number;
  bar: number;
  column: number;
}

export function resolvePracticeEditTarget(options: {
  scoreId: string;
  revision: number;
  hasBacking: boolean;
  tabSectionCount: number;
  showTabs: boolean;
  hasLyricContent: boolean;
  defaultTabSection: number;
  guideVisits?: readonly GuideVisitRange[];
  clockSeconds: number | null;
  tabCursor: PracticeTabCursor | null;
  primaryMode?: "scroll" | "tab";
}): { kind: "tab"; section: number; bar: number } | { kind: "compose" } {
  if (!options.showTabs || options.tabSectionCount <= 0) {
    return { kind: "compose" };
  }
  if (options.hasBacking) {
    const hit = findActiveGuideBar(options.guideVisits, options.clockSeconds);
    if (hit && hit.section >= 0 && hit.section < options.tabSectionCount) {
      return { kind: "tab", section: hit.section, bar: Math.max(0, hit.bar) };
    }
  } else if (
    options.tabCursor
    && options.tabCursor.id === options.scoreId
    && options.tabCursor.revision === options.revision
    && options.tabCursor.section >= 0
    && options.tabCursor.section < options.tabSectionCount
  ) {
    return {
      kind: "tab",
      section: options.tabCursor.section,
      bar: Math.max(0, options.tabCursor.bar),
    };
  }
  if (!options.hasLyricContent || (!options.hasBacking && options.primaryMode === "tab")) {
    const section = Math.max(0, Math.min(options.tabSectionCount - 1, options.defaultTabSection));
    return { kind: "tab", section, bar: 0 };
  }
  return { kind: "compose" };
}

export function resolvePracticeTransportKind(options: {
  hasBacking: boolean;
  hasLyricContent: boolean;
  hasVisibleTabs: boolean;
  preferredMixedMode: "scroll" | "tab";
}): { kind: "backing" | "tab" | "scroll"; canChooseMixedMode: boolean } {
  if (options.hasBacking) {
    return { kind: "backing", canChooseMixedMode: false };
  }
  if (options.hasLyricContent && options.hasVisibleTabs) {
    return { kind: options.preferredMixedMode, canChooseMixedMode: true };
  }
  if (options.hasVisibleTabs) {
    return { kind: "tab", canChooseMixedMode: false };
  }
  return { kind: "scroll", canChooseMixedMode: false };
}

export interface BackingClockAnchor {
  audioSeconds: number;
  perfMs: number;
  speed: number;
  loopRange: readonly [number, number] | null;
  duration: number;
}

/**
 * Interpolates visual playback position at 60 FPS between authoritative audio-clock IPC polls.
 * Never accumulates drift because every IPC poll replaces the anchor from the real audio sink clock.
 */
export function interpolateBackingSeconds(anchor: BackingClockAnchor, nowPerfMs: number): number {
  const dt = Math.max(0, (nowPerfMs - anchor.perfMs) / 1000);
  const raw = anchor.audioSeconds + dt * anchor.speed;
  if (anchor.loopRange) {
    const [start, end] = anchor.loopRange;
    const span = end - start;
    if (span > 0) {
      const offset = (((raw - start) % span) + span) % span;
      return start + offset;
    }
  }
  if (anchor.duration > 0) {
    return Math.min(anchor.duration, raw);
  }
  return raw;
}

const SONG_TONE_STORAGE_KEY = "stringnote.songTones";
const MAX_REMEMBERED_SONG_TONES = 100;

export function readSongTone<T extends string>(
  scoreId: string,
  validTones: readonly T[] | ((tone: string) => tone is T),
): T | undefined {
  try {
    const raw = localStorage.getItem(SONG_TONE_STORAGE_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const candidate = parsed?.[scoreId];
    if (typeof candidate !== "string") return undefined;
    if (typeof validTones === "function") return validTones(candidate) ? candidate : undefined;
    return validTones.includes(candidate as T) ? (candidate as T) : undefined;
  } catch {
    return undefined;
  }
}

export function rememberSongTone(scoreId: string, tone: string): void {
  try {
    const raw = localStorage.getItem(SONG_TONE_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, string>) : {};
    const entries = Object.entries(parsed).filter(([id]) => id !== scoreId);
    entries.push([scoreId, tone]);
    const trimmed = entries.slice(-MAX_REMEMBERED_SONG_TONES);
    localStorage.setItem(SONG_TONE_STORAGE_KEY, JSON.stringify(Object.fromEntries(trimmed)));
  } catch {
    // Ignore quota or storage unavailability errors.
  }
}

