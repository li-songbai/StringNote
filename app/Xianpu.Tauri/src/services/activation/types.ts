import type { ActiveScoreSnapshot, Message, OpenScore } from "../../api/score-types";
import { IPC_ERROR_CODES, NativeCommandError, normalizeIpcError } from "../../api/ipc-types";
import type { ScoreSession } from "../score-session";

export type ActivationReason =
  | "library" | "startup" | "navigation" | "rehearsal" | "command" | "create" | "duplicate"
  | "import" | "externalOpen" | "deleteFallback" | "legacyImport" | "restore" | "reconcile";

export type ActivationOutcome =
  | { status: "activated"; score: OpenScore }
  | { status: "saved_not_activated"; score: OpenScore }
  | { status: "cancelled" }
  | { status: "stale" }
  | { status: "reconciled"; activeId: string | null; error: unknown }
  | { status: "failed"; error: unknown };

export type DeleteOutcome =
  | { status: "deleted_background" }
  | { status: "deleted_active" }
  | { status: "deleted_active_fallback"; fallback: ActivationOutcome }
  | { status: "failed"; error: unknown };

export type RefreshOutcome =
  | { status: "refreshed"; score: OpenScore }
  | { status: "saved_not_activated"; score: OpenScore }
  | { status: "failed"; error: unknown };

export type ScoreActivationPorts = {
  session: ScoreSession;
  openLibraryScore: (id: string, activationSeq: number) => Promise<OpenScore>;
  deleteLibraryScore: (id: string, revision: number) => Promise<void>;
  getActiveScore: () => Promise<ActiveScoreSnapshot>;
  beforeSwitch?: (context: { current: OpenScore | null; targetId?: string; reason: ActivationReason }) => Promise<boolean>;
  onValidateCommit?: (opened: OpenScore, context: { reason: ActivationReason }) => void;
  onCommitted?: (opened: OpenScore, context: { reason: ActivationReason; recordRecent: boolean }) => void;
  onCleared?: (context: { reason: "delete" | "restore" | "reconcile" }) => void;
  onRefreshLibrary?: () => void;
  message: Message;
};

export interface OpenScoreOptions {
  skipDraftCheck?: boolean;
  reason?: ActivationReason;
  recordRecent?: boolean;
  successMessage?: string | ((opened: OpenScore) => string);
  silentError?: boolean;
  onCommitted?: (opened: OpenScore) => void;
}

export interface RestoreStartupOptions {
  onInvalidCandidate?: (id: string) => void;
  onCommitted?: (opened: OpenScore) => void;
}

export interface ActivateImportedOptions {
  skipDraftCheck?: boolean;
  reason?: ActivationReason;
  recordRecent?: boolean;
  successMessage?: string | ((opened: OpenScore) => string);
  savedNotActivatedMessage?: string | ((saved: OpenScore) => string);
  onCommitted?: (opened: OpenScore) => void;
  onSavedNotActivated?: (saved: OpenScore) => void;
  onRefreshLibrary?: () => void;
}

export interface DeleteScoreOptions {
  fallbackIds: () => string[];
  onDeleted?: (id: string) => void;
  onFallbackCommitted?: (opened: OpenScore) => void;
  successMessage?: string;
}

export interface ClearForRestoreOptions {
  allowStartupRestore?: boolean;
  skipDraftCheck?: boolean;
}

export interface RestoreAuxiliaryTask {
  key: string;
  label: string;
  prepare: () => Promise<void>;
  invalidateCache: () => void;
  refresh: () => Promise<void>;
  cleanup?: () => void;
}

export interface RestoreRefreshFailure {
  key: string;
  label: string;
  error: NativeCommandError;
}

export interface NativeRestoreCommitPayload {
  committed: boolean;
  playbackCleared?: boolean;
  playbackCleanupWarning?: string | null;
}

export interface RunLibraryRestoreOptions<T extends NativeRestoreCommitPayload> {
  skipDraftCheck?: boolean;
  prepareBeforeCommit?: () => Promise<void>;
  auxiliaryTasks?: RestoreAuxiliaryTask[];
  commitRestore: (activationSeq: number) => Promise<T>;
  allowStartupRestore?: boolean;
  onRefreshLibrary?: () => void;
  onRefreshSnapshots?: () => void;
}

export type LibraryRestoreOutcome<T extends NativeRestoreCommitPayload> =
  | {
      status: "committed";
      committed: true;
      result: T;
      playbackCleared: boolean;
      playbackCleanupWarning: string | null;
      failedRefreshes: RestoreRefreshFailure[];
      retryFailedRefreshes: () => Promise<RestoreRefreshFailure[]>;
    }
  | { status: "cancelled"; committed: false; reason: "draft_blocked" | "in_flight" }
  | { status: "pre_commit_failed"; committed: false; phase: "prepare" | "commit"; error: NativeCommandError }
  | {
      status: "uncertain_reconciled";
      committed: "unknown";
      nativeChanged: boolean;
      error: NativeCommandError;
      failedRefreshes: RestoreRefreshFailure[];
      retryFailedRefreshes: () => Promise<RestoreRefreshFailure[]>;
    }
  | {
      status: "uncertain_pending";
      committed: "unknown";
      writePaused: true;
      error: NativeCommandError;
      reconcile: () => Promise<LibraryRestoreOutcome<T>>;
    };

export interface RefreshActiveOptions {
  successMessage?: string | ((updated: OpenScore) => string);
  onRefreshed?: (updated: OpenScore) => void;
  onRefreshLibrary?: () => void;
}

export type NativeSeqSyncResult = { synced: true } | { synced: false; error: unknown };

/**
 * Explicit allowed state transitions for the four orchestrated flows (A6).
 * Every transition executes against the single authority inside `createScoreActivation`.
 */
export const ACTIVATION_ALLOWED_TRANSITIONS = {
  open: {
    idle: ["checking_draft", "stale"],
    checking_draft: ["syncing_seq", "cancelled", "stale"],
    syncing_seq: ["opening", "stale"],
    opening: ["activated", "reconciling", "stale"],
    reconciling: ["reconciled", "failed", "stale"],
  },
  deleteCurrent: {
    active: ["deleting", "failed"],
    deleting: ["deleted_background", "deleted_active", "opening_fallback", "failed"],
    opening_fallback: ["deleted_active_fallback"],
  },
  libraryRestore: {
    idle: ["checking_draft_unlocked", "cancelled"],
    checking_draft_unlocked: ["preparing_aux", "cancelled", "pre_commit_failed"],
    preparing_aux: ["committing_db", "pre_commit_failed"],
    committing_db: ["committed_clearing_session", "pre_commit_failed", "uncertain_pending"],
    committed_clearing_session: ["refreshing_aux"],
    refreshing_aux: ["committed"],
    uncertain_pending: ["uncertain_reconciled", "uncertain_pending", "cancelled"],
  },
  nativeReconcile: {
    ready: ["querying_native", "stale"],
    querying_native: ["synced", "cleared", "reloading", "failed", "stale"],
    reloading: ["reconciled", "cleared", "stale"],
  },
} as const;

/**
 * Single authoritative coordinator interface owned exclusively by `createScoreActivation`.
 * Sub-modules operate solely through this handle and never instantiate separate locks,
 * sequence counters, or restore epochs.
 */
export interface ActivationAuthority {
  ports: ScoreActivationPorts;
  isRestoring: () => boolean;
  setRestoreInFlight: (inFlight: boolean) => void;
  getRestoreEpoch: () => number;
  bumpRestoreEpoch: () => number;
  getLatestSeq: () => number;
  getNativeSeq: () => number;
  isNativeSeqSynced: () => boolean;
  setNativeSeqSynced: (synced: boolean) => void;
  adoptNativeSeqFloor: (floor: unknown) => void;
  syncNativeSeqOnce: () => Promise<NativeSeqSyncResult>;
  ensureNativeSeqSynced: (maxAttempts?: number) => Promise<NativeSeqSyncResult>;
  nextNativeSeq: (explicit: boolean) => number;
  getLatestCommittedIntent: () => number;
  claimIntent: () => number;
  nextIntentToken: () => number;
  hasExplicitActivation: () => boolean;
  setHasExplicitActivation: (value: boolean) => void;
  isStartupAttempted: () => boolean;
  setStartupAttempted: (value: boolean) => void;
  isStartupInFlight: () => boolean;
  setStartupInFlight: (value: boolean) => void;
  trackSwitch: <T>(task: () => Promise<T>) => Promise<T>;
  clearSessionState: (reason: "delete" | "restore" | "reconcile") => void;
  commitOpened: (opened: OpenScore, reason: ActivationReason, recordRecent: boolean, onCommitted?: (opened: OpenScore) => void) => void;
  runDraftCheck: (reason: ActivationReason, targetId?: string, skipDraftCheck?: boolean) => Promise<
    { ok: true; token: number } | { ok: false; cancelled: boolean }
  >;
}

const CONFIRMED_PRE_COMMIT_RESTORE_CODES = new Set<string>([
  IPC_ERROR_CODES.RESTORE_REJECTED,
  IPC_ERROR_CODES.VALIDATION,
  IPC_ERROR_CODES.FILE_ERROR,
  IPC_ERROR_CODES.CANCELLED,
  IPC_ERROR_CODES.VERSION_CONFLICT,
]);

export function isConfirmedPreCommitRestoreError(error: unknown): boolean {
  const code = normalizeIpcError(error).code;
  return code !== null && CONFIRMED_PRE_COMMIT_RESTORE_CODES.has(code);
}

export function isConfirmedNativeCommitPayload(value: unknown): value is NativeRestoreCommitPayload {
  return Boolean(value && typeof value === "object" && (value as { committed?: unknown }).committed === true);
}

export function isConfirmedScoreNotFoundError(error: unknown): boolean {
  return normalizeIpcError(error).code === IPC_ERROR_CODES.SCORE_NOT_FOUND;
}

export function isStaleActivationError(error: unknown): boolean {
  return normalizeIpcError(error).code === IPC_ERROR_CODES.STALE_ACTIVATION;
}
