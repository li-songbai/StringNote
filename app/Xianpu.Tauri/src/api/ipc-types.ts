/**
 * Grouped TypeScript IPC contracts (requests, responses, errors, and pure
 * payload builders) across the four core native domains:
 * 1. Score Activation & Library Queries
 * 2. Import, Export & Binary Uploads
 * 3. Backing Binding & Practice Settings
 * 4. Audio Playback Coordination (Backing, Tab Preview, Metronome, Audition)
 *
 * Pure module: zero React or Tauri runtime imports so business services and
 * Rust<->TS bidirectional contract tests can execute in plain Node.
 */

import type {
  ActiveScoreSnapshot,
  BackingInfo,
  HeaderScoreState,
  HistoryAction,
  OpenScore,
  PracticeSettings,
  ScoreHeaderEdit,
  ScoreRevision,
  ScoreState,
} from "./score-types";
import type {
  LibraryCategoryCount,
  LibraryScoreMeta,
  LibrarySort,
  LibrarySummary,
  SongNavigation,
} from "./studio-types";

export type {
  ActiveScoreSnapshot,
  BackingInfo,
  HeaderScoreState,
  HistoryAction,
  OpenScore,
  PracticeSettings,
  ScoreHeaderEdit,
  ScoreRevision,
  ScoreState,
  LibraryCategoryCount,
  LibraryScoreMeta,
  LibrarySort,
  LibrarySummary,
  SongNavigation,
};

export type {
  ActivationHeaders,
  AndroidBinaryEnvelope,
  AttachBackingHeaders,
  DeckBridgeHeader,
  DeckBridgeTarget,
} from "./binary-framing";

export const IPC_ERROR_CODES = {
  SCORE_NOT_FOUND: "SCORE_NOT_FOUND",
  STALE_ACTIVATION: "STALE_ACTIVATION",
  CANCELLED: "CANCELLED",
  VERSION_CONFLICT: "VERSION_CONFLICT",
  FILE_ERROR: "FILE_ERROR",
  DEVICE_UNAVAILABLE: "DEVICE_UNAVAILABLE",
  VALIDATION: "VALIDATION",
  RESTORE_REJECTED: "RESTORE_REJECTED",
  INTERNAL: "INTERNAL",
} as const;

export type KnownIpcErrorCode = (typeof IPC_ERROR_CODES)[keyof typeof IPC_ERROR_CODES];

export interface StructuredIpcErrorPayload {
  code: string;
  message: string;
}

/** Legacy commands return localized strings; migrated commands return `{ code, message }`. */
export type NativeIpcError = string | StructuredIpcErrorPayload;

const DEFAULT_IPC_ERROR_MESSAGE = "操作失败，请稍后重试。";

export class NativeCommandError extends Error {
  readonly code: string | null;

  constructor(message: string, code: string | null = null) {
    super(message);
    this.name = "NativeCommandError";
    this.code = code;
  }

  override toString(): string {
    return this.message;
  }
}

export function isKnownIpcErrorCode(code: unknown): code is KnownIpcErrorCode {
  return typeof code === "string" && Object.values(IPC_ERROR_CODES).includes(code as KnownIpcErrorCode);
}

/**
 * Parse a Tauri IPC rejection into a `NativeCommandError`.
 *
 * Only a complete `{ code, message }` payload with non-empty strings for BOTH fields
 * keeps its machine-readable `code`. Legacy strings, incomplete/missing-field payloads,
 * and unexpected values degrade safely to `code = null` with a readable message so
 * callers never misinterpret ambiguous errors or render `[object Object]`.
 */
export function normalizeIpcError(
  raw: unknown,
  fallbackMessage = DEFAULT_IPC_ERROR_MESSAGE,
): NativeCommandError {
  if (raw instanceof NativeCommandError) {
    return raw;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return new NativeCommandError(trimmed || fallbackMessage, null);
  }
  if (raw instanceof Error) {
    const maybeCode = (raw as { code?: unknown }).code;
    const hasValidCode = typeof maybeCode === "string" && maybeCode.trim().length > 0;
    const trimmed = raw.message.trim();
    if (hasValidCode && trimmed.length > 0) {
      return new NativeCommandError(trimmed, maybeCode.trim());
    }
    return new NativeCommandError(trimmed || fallbackMessage, null);
  }
  if (raw && typeof raw === "object") {
    const record = raw as Record<string, unknown>;
    const hasValidCode = typeof record.code === "string" && record.code.trim().length > 0;
    const hasValidMessage = typeof record.message === "string" && record.message.trim().length > 0;
    if (hasValidCode && hasValidMessage) {
      return new NativeCommandError((record.message as string).trim(), (record.code as string).trim());
    }
    const safeMessage = hasValidMessage ? (record.message as string).trim() : fallbackMessage;
    return new NativeCommandError(safeMessage, null);
  }
  return new NativeCommandError(fallbackMessage, null);
}

export function formatIpcErrorMessage(
  raw: unknown,
  fallbackMessage = DEFAULT_IPC_ERROR_MESSAGE,
): string {
  return normalizeIpcError(raw, fallbackMessage).message;
}

// ---------------------------------------------------------------------------
// Group 1: Score Activation, Edits & Library Queries
// ---------------------------------------------------------------------------

export interface OpenLibraryScoreRequest {
  id: string;
  activationSeq?: number;
}

export interface CreateScoreRequest {
  category: string;
  activationSeq?: number;
}

export interface DuplicateLibraryScoreRequest extends ScoreRevision {
  activationSeq?: number;
}

export type DeleteLibraryScoreRequest = ScoreRevision;

export interface EditScoreHeaderRequest extends ScoreRevision {
  edit: ScoreHeaderEdit;
}

export interface MoveScoreHistoryRequest extends ScoreRevision {
  action: HistoryAction;
}

export interface SearchLibraryRequest {
  query: string;
  favoritesOnly?: boolean;
  backingOnly?: boolean;
  category?: string | null;
  sort?: LibrarySort;
}

export interface LibrarySongNavigationRequest extends SearchLibraryRequest {
  currentId?: string | null;
}

export interface LibraryCategoryChange {
  affected: number;
  current: ScoreState | null;
}

// ---------------------------------------------------------------------------
// Group 2: Import & Export
// ---------------------------------------------------------------------------

export interface ImportPlatformOpenRequest {
  id: number;
  activationSeq?: number;
}

export interface AndroidImportIncomingRequest {
  token: string;
  accept: boolean;
  activationSeq?: number;
}

export type ExportScoreRequest = ScoreRevision;
export type ExportPracticePackRequest = ScoreRevision;

export interface TabMidiStepsRequest extends ScoreRevision {
  section: number;
}

export type LyricMidiPitchesRequest = ScoreRevision;

export interface LegacyLibraryImportResult {
  added: number;
  skipped: number;
  backing_tracks: number;
  first_added_id: string | null;
  wal_mode: boolean;
}

export interface LegacyBackingImportRequest {
  dbPath: string;
  sourceDirectory: string;
  songId: string | null;
}

export interface LegacyBackingImportResult {
  boundIds: string[];
  alreadyBound: number;
  unmatched: number;
  unavailable: number;
  independentAdded: number;
  independentExisting: number;
}

export interface BackupSummary {
  songs: number;
  assets: number;
  notebook_cards: number;
  drill_records: number;
  real_songs: number;
}

export interface LibraryRestoreSnapshotResult {
  committed: boolean;
  playbackCleared: boolean;
  playbackCleanupWarning: string | null;
}

export interface LibraryRestoreBackupResult extends BackupSummary {
  committed: boolean;
  playbackCleared: boolean;
  playbackCleanupWarning: string | null;
}

// ---------------------------------------------------------------------------
// Group 3: Backing Binding & Practice Settings
// ---------------------------------------------------------------------------

export type DetachBackingRequest = ScoreRevision;

export interface SavePracticeSettingsPayload extends ScoreRevision, PracticeSettings {}

export interface SavePracticeSettingsArgs {
  request: SavePracticeSettingsPayload;
}

export type SavePracticeSettingsResponse = [number, BackingInfo];

// ---------------------------------------------------------------------------
// Group 4: Audio Playback Coordination
// ---------------------------------------------------------------------------

export interface GuideVisit {
  section: number;
  bar: number;
  start: number;
  end: number;
  columns: [number, number, number, number][];
}

export interface BackingGuideRequest {
  scoreId: string;
  revision: number;
  section: number | null;
  tone: string;
}

export interface BackingSyncRequest {
  bpm: number;
  offset: number;
  click: [number, number] | null;
  guide: BackingGuideRequest | null;
}

export interface BackingStartRequestPayload {
  generation: number;
  speed: number;
  loopRange: [number, number] | null;
  volume: number;
  sync: BackingSyncRequest | null;
  paused: boolean;
  position?: number | null;
}

export interface StartBackingArgs {
  request: BackingStartRequestPayload;
}

export interface BackingStartResponse {
  duration: number;
  position: number;
  guideVisits: GuideVisit[];
  guideFirstNote: number | null;
}

export interface BeginBackingRequest {
  scoreId: string;
  owner: string;
  expectedGeneration?: number | null;
}

export interface BackingDurationRequest {
  scoreId?: string;
}

export interface BackingPositionRequest {
  scoreId?: string;
  generation?: number;
}

export interface BackingPositionResponse {
  scoreId: string | null;
  generation: number;
  position: number;
  finished: boolean;
  paused: boolean;
}

export interface SeekBackingRequest {
  scoreId: string;
  owner: string;
  generation?: number;
  seconds: number;
}

export interface PauseBackingRequest {
  paused: boolean;
  generation: number;
}

export interface StopBackingRequest {
  scoreId: string;
  owner: string;
}

export interface PreviewBackingGuideRequest {
  scoreId: string;
  revision: number;
  section: number | null;
  bpm: number;
  offset: number;
}

export interface BackingGuidePreviewResponse {
  guideVisits: GuideVisit[];
  guideFirstNote: number | null;
}

export interface StartTabPreviewPayload extends ScoreRevision {
  section: number;
  bpm: number;
  tone?: string | null;
  loopBars?: [number, number] | null;
  countIn?: boolean | null;
  fromEditor?: boolean | null;
  editorSession?: string | null;
  clickVolume?: number | null;
  startBar?: number | null;
}

export interface StartTabPreviewArgs {
  generation: number;
  request: StartTabPreviewPayload;
}

export interface PrewarmTabPreviewPayload extends ScoreRevision {
  section: number;
  bpm: number;
  tone?: string | null;
}

export interface PrewarmTabPreviewArgs {
  request: PrewarmTabPreviewPayload;
}

export type TabPreviewStatus =
  | { kind: "countIn"; beat: number; total: number; paused: boolean }
  | { kind: "playing"; bar: number; column: number; revision: number }
  | { kind: "paused"; bar: number; column: number; revision: number }
  | { kind: "finished" };

export interface MetronomeStatus {
  bpm: number;
  beats: number;
  volume: number;
  playing: boolean;
  tray_preset: boolean;
}

export interface StartMetronomeRequest {
  bpm: number;
  beats: number;
  volume: number;
}

// ---------------------------------------------------------------------------
// Pure Payload Builders (shared by command adapters & Rust<->TS contract tests)
// ---------------------------------------------------------------------------

export function buildOpenLibraryScoreArgs(id: string, activationSeq?: number): OpenLibraryScoreRequest {
  return activationSeq === undefined ? { id } : { id, activationSeq };
}

export function buildEditScoreHeaderArgs(
  target: ScoreRevision,
  edit: ScoreHeaderEdit,
): EditScoreHeaderRequest {
  return { id: target.id, revision: target.revision, edit };
}

export function buildMoveScoreHistoryArgs(
  target: ScoreRevision,
  action: HistoryAction,
): MoveScoreHistoryRequest {
  return { id: target.id, revision: target.revision, action };
}

export function buildSavePracticeSettingsArgs(
  request: SavePracticeSettingsPayload,
): SavePracticeSettingsArgs {
  return { request };
}

export function buildBeginBackingArgs(
  scoreId: string,
  owner: string,
  expectedGeneration: number | null = null,
): BeginBackingRequest {
  return { scoreId, owner, expectedGeneration };
}

export function buildStartBackingArgs(request: BackingStartRequestPayload): StartBackingArgs {
  return { request };
}

export function buildBackingPositionArgs(
  scoreId?: string,
  generation?: number,
): BackingPositionRequest {
  return {
    ...(scoreId === undefined ? {} : { scoreId }),
    ...(generation === undefined ? {} : { generation }),
  };
}

export function buildSeekBackingArgs(
  scoreId: string,
  owner: string,
  seconds: number,
  generation?: number,
): SeekBackingRequest {
  return {
    scoreId,
    owner,
    seconds,
    ...(generation === undefined ? {} : { generation }),
  };
}

export function buildPreviewBackingGuideArgs(
  request: PreviewBackingGuideRequest,
): PreviewBackingGuideRequest {
  return request;
}

export function buildStartTabPreviewArgs(
  generation: number,
  request: StartTabPreviewPayload,
): StartTabPreviewArgs {
  return { generation, request };
}

export function buildPrewarmTabPreviewArgs(
  request: PrewarmTabPreviewPayload,
): PrewarmTabPreviewArgs {
  return { request };
}
