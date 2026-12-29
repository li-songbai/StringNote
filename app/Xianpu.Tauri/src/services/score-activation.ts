import type { ActiveScoreSnapshot, Message, OpenScore } from "../api/score-types";
import {
  IPC_ERROR_CODES,
  NativeCommandError,
  formatIpcErrorMessage,
  normalizeIpcError,
} from "../api/ipc-types";
import type { ScoreSession } from "./score-session";

export type ActivationReason =
  | "library"
  | "startup"
  | "navigation"
  | "rehearsal"
  | "command"
  | "create"
  | "duplicate"
  | "import"
  | "externalOpen"
  | "deleteFallback"
  | "legacyImport"
  | "restore"
  | "reconcile";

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
  beforeSwitch?: (context: {
    current: OpenScore | null;
    targetId?: string;
    reason: ActivationReason;
  }) => Promise<boolean>;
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
  /** Flush pending local edits to the current DB BEFORE native restore starts. */
  prepare: () => Promise<void>;
  /** Mark local cache stale immediately after DB commit (or uncertain outcome) so stale data never auto-saves. */
  invalidateCache: () => void;
  /** Reload fresh state from the restored DB; only re-enables auto-save on success. */
  refresh: () => Promise<void>;
  /** Always-run cleanup (e.g. releasing temporary edit lock) after restore flow finishes. */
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
  /** Skip `ports.beforeSwitch` when the caller already protected & confirmed drafts outside the exclusive lock. */
  skipDraftCheck?: boolean;
  /** Optional pre-commit step (e.g. reading upload bytes) run before invoking native restore. */
  prepareBeforeCommit?: () => Promise<void>;
  /** Auxiliary stores flushed pre-commit, invalidated immediately on commit, and refreshed independently post-commit. */
  auxiliaryTasks?: RestoreAuxiliaryTask[];
  /** Single native DB restore invocation. */
  commitRestore: (activationSeq: number) => Promise<T>;
  /** Re-enable startup score auto-selection ONLY after DB commit is confirmed. */
  allowStartupRestore?: boolean;
  /** Refresh library catalog immediately on DB commit or uncertain reconciliation. */
  onRefreshLibrary?: () => void;
  /** Refresh snapshot list immediately on DB commit or uncertain reconciliation. */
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
  | {
      status: "cancelled";
      committed: false;
      reason: "draft_blocked" | "in_flight";
    }
  | {
      status: "pre_commit_failed";
      committed: false;
      phase: "prepare" | "commit";
      error: NativeCommandError;
    }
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

const MAX_NATIVE_SYNC_ATTEMPTS = 2;

const CONFIRMED_PRE_COMMIT_RESTORE_CODES = new Set<string>([
  IPC_ERROR_CODES.RESTORE_REJECTED,
  IPC_ERROR_CODES.VALIDATION,
  IPC_ERROR_CODES.FILE_ERROR,
  IPC_ERROR_CODES.CANCELLED,
  IPC_ERROR_CODES.VERSION_CONFLICT,
]);

function isConfirmedPreCommitRestoreError(error: unknown): boolean {
  const code = normalizeIpcError(error).code;
  return code !== null && CONFIRMED_PRE_COMMIT_RESTORE_CODES.has(code);
}

function isConfirmedNativeCommitPayload(value: unknown): value is NativeRestoreCommitPayload {
  return Boolean(
    value
    && typeof value === "object"
    && (value as { committed?: unknown }).committed === true,
  );
}

function isConfirmedScoreNotFoundError(error: unknown): boolean {
  return normalizeIpcError(error).code === IPC_ERROR_CODES.SCORE_NOT_FOUND;
}

function isStaleActivationError(error: unknown): boolean {
  return normalizeIpcError(error).code === IPC_ERROR_CODES.STALE_ACTIVATION;
}

type NativeSeqSyncResult = { synced: true } | { synced: false; error: unknown };

export function createScoreActivation(ports: ScoreActivationPorts) {
  let intentCounter = 0;
  let latestCommittedIntent = 0;
  let nativeSeq = 0;
  let latestSeq = 0;
  let nativeSeqSynced = false;
  let nativeSeqSyncPromise: Promise<NativeSeqSyncResult> | null = null;
  let hasExplicitActivation = false;
  let startupAttempted = false;
  let startupInFlight = false;
  let restoreInFlight = false;
  let restoreEpoch = 0;
  const isRestoring = () => restoreInFlight || ports.session.getState().writePaused;
  let inFlightSwitches = 0;
  const listeners = new Set<() => void>();

  function emitSwitching() {
    for (const listener of listeners) listener();
  }

  function trackSwitch<T>(task: () => Promise<T>): Promise<T> {
    inFlightSwitches += 1;
    emitSwitching();
    return task().finally(() => {
      inFlightSwitches -= 1;
      emitSwitching();
    });
  }

  function adoptNativeSeqFloor(floor: unknown) {
    if (typeof floor !== "number" || !Number.isFinite(floor) || floor <= 0) return;
    const normalized = Math.floor(floor);
    if (normalized > nativeSeq) {
      nativeSeq = normalized;
    }
  }

  async function syncNativeSeqOnce(): Promise<NativeSeqSyncResult> {
    try {
      const snapshot = await ports.getActiveScore();
      adoptNativeSeqFloor(snapshot?.activationSeq);
      nativeSeqSynced = true;
      return { synced: true };
    } catch (error) {
      return { synced: false, error };
    }
  }

  async function ensureNativeSeqSynced(maxAttempts = MAX_NATIVE_SYNC_ATTEMPTS): Promise<NativeSeqSyncResult> {
    if (nativeSeqSynced) return { synced: true };
    if (!nativeSeqSyncPromise) {
      nativeSeqSyncPromise = (async (): Promise<NativeSeqSyncResult> => {
        let lastError: unknown;
        try {
          for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
            const res = await syncNativeSeqOnce();
            if (res.synced) return res;
            lastError = res.error;
          }
          // Transient snapshot error leaves nativeSeqSynced false so later manual
          // activations or reconcileNative can still synchronize the native floor.
          return { synced: false, error: lastError };
        } finally {
          nativeSeqSyncPromise = null;
        }
      })();
    }
    return await nativeSeqSyncPromise;
  }

  function nextNativeSeq(explicit: boolean) {
    nativeSeq += 1;
    latestSeq = nativeSeq;
    if (explicit) hasExplicitActivation = true;
    return nativeSeq;
  }

  function clearSessionState(reason: "delete" | "restore" | "reconcile") {
    ports.session.clear();
    ports.onCleared?.({ reason });
  }

  function commitOpened(
    opened: OpenScore,
    reason: ActivationReason,
    recordRecent: boolean,
    onCommitted?: (opened: OpenScore) => void,
  ) {
    if (!opened || typeof opened.id !== "string" || !opened.score) {
      throw new Error("曲谱回包无效，无法加载到界面。");
    }
    ports.onValidateCommit?.(opened, { reason });
    ports.session.open(opened);
    ports.onCommitted?.(opened, { reason, recordRecent });
    onCommitted?.(opened);
  }

  async function reconcileNative(
    expectedSeq: number | null,
    originalError?: unknown,
    silentError = false,
  ): Promise<ActivationOutcome> {
    let activeSeq = expectedSeq ?? latestSeq;
    const baselineIntent = latestCommittedIntent;
    const isSuperseded = () => activeSeq !== latestSeq || latestCommittedIntent !== baselineIntent;
    if (isSuperseded()) return { status: "stale" };
    try {
      const snapshot = await ports.getActiveScore();
      adoptNativeSeqFloor(snapshot?.activationSeq);
      nativeSeqSynced = true;
      if (isSuperseded()) return { status: "stale" };
      const currentId = ports.session.getState().current?.id ?? null;
      if (snapshot.scoreId === currentId) {
        if (originalError !== undefined && !silentError) {
          ports.message(formatIpcErrorMessage(originalError), true);
        }
        return originalError !== undefined
          ? { status: "failed", error: normalizeIpcError(originalError) }
          : { status: "reconciled", activeId: currentId, error: undefined };
      }
      if (snapshot.scoreId === null) {
        clearSessionState("reconcile");
        if (!silentError) {
          ports.message(
            originalError !== undefined
              ? `切曲未完成，已同步清空当前曲谱：${formatIpcErrorMessage(originalError)}`
              : "当前播放曲谱已清空，界面已同步重置。",
            true,
          );
        }
        return {
          status: "reconciled",
          activeId: null,
          error: originalError !== undefined ? normalizeIpcError(originalError) : undefined,
        };
      }
      const reconcileSeq = nextNativeSeq(false);
      activeSeq = reconcileSeq;
      const synced = await ports.openLibraryScore(snapshot.scoreId, reconcileSeq);
      if (isSuperseded()) return { status: "stale" };
      if (synced.activated === false) {
        clearSessionState("reconcile");
        if (!silentError) {
          ports.message("未能同步原生播放曲谱，已重置当前界面，请重新打开曲谱。", true);
        }
        return { status: "reconciled", activeId: null, error: originalError };
      }
      if (!synced || typeof synced.id !== "string" || !synced.score) {
        throw new Error("曲谱回包无效，无法同步到界面。");
      }
      ports.session.open(synced);
      try {
        ports.onCommitted?.(synced, { reason: "reconcile", recordRecent: false });
      } catch {
        // Session already matches native's active score.
      }
      if (!silentError) {
        ports.message(
          `原生播放对象已切换，界面已核对并同步为《${synced.score.Title || "未命名曲谱"}》。`,
          true,
        );
      }
      return { status: "reconciled", activeId: synced.id, error: originalError };
    } catch (reconcileError) {
      if (isSuperseded()) return { status: "stale" };
      clearSessionState("reconcile");
      const reportedError = normalizeIpcError(
        originalError !== undefined ? originalError : reconcileError,
      );
      if (!silentError) {
        ports.message(
          originalError !== undefined
            ? `切曲核对失败，已重置当前曲谱，请重新打开：${formatIpcErrorMessage(originalError)}`
            : "无法核对当前播放曲谱，已重置界面，请重新打开。",
          true,
        );
      }
      return { status: "reconciled", activeId: null, error: reportedError };
    }
  }

  async function runDraftCheck(reason: ActivationReason, targetId?: string, skipDraftCheck = false) {
    const token = ++intentCounter;
    if (!skipDraftCheck && ports.beforeSwitch) {
      const ok = await ports.beforeSwitch({
        current: ports.session.getState().current,
        targetId,
        reason,
      });
      if (!ok) return { ok: false as const, cancelled: true as const };
    }
    if (token < latestCommittedIntent) {
      return { ok: false as const, cancelled: false as const };
    }
    latestCommittedIntent = token;
    return { ok: true as const, token };
  }

  async function openScore(id: string, options: OpenScoreOptions = {}): Promise<ActivationOutcome> {
    if (isRestoring()) return { status: "stale" };
    const startRestoreEpoch = restoreEpoch;
    const reason = options.reason ?? "library";
    const recordRecent = options.recordRecent ?? true;
    const draft = await runDraftCheck(reason, id, options.skipDraftCheck);
    if (!draft.ok) return draft.cancelled ? { status: "cancelled" } : { status: "stale" };
    if (isRestoring() || startRestoreEpoch !== restoreEpoch) return { status: "stale" };
    hasExplicitActivation = true;

    return trackSwitch(async () => {
      if (isRestoring() || startRestoreEpoch !== restoreEpoch) return { status: "stale" };
      if (!nativeSeqSynced) {
        await ensureNativeSeqSynced();
        if (isRestoring() || startRestoreEpoch !== restoreEpoch || draft.token !== latestCommittedIntent) return { status: "stale" };
      }
      const seq = nextNativeSeq(true);
      try {
        const opened = await ports.openLibraryScore(id, seq);
        if (isRestoring() || startRestoreEpoch !== restoreEpoch || seq !== latestSeq) return { status: "stale" };
        if (opened.activated === false) {
          return await reconcileNative(seq, new Error("曲谱切换未生效，已重新核对当前曲谱。"), options.silentError);
        }
        commitOpened(opened, reason, recordRecent, options.onCommitted);
        if (options.successMessage) {
          ports.message(
            typeof options.successMessage === "function"
              ? options.successMessage(opened)
              : options.successMessage,
          );
        }
        return { status: "activated", score: opened };
      } catch (error) {
        if (isRestoring() || startRestoreEpoch !== restoreEpoch || seq !== latestSeq) return { status: "stale" };
        return await reconcileNative(seq, error, options.silentError);
      }
    });
  }

  async function restoreStartup(
    candidates: string[],
    options: RestoreStartupOptions = {},
  ): Promise<ActivationOutcome> {
    const unique = [...new Set(candidates.filter(Boolean))];
    if (!unique.length || isRestoring() || hasExplicitActivation || startupAttempted || startupInFlight || ports.session.getState().current) {
      return { status: "stale" };
    }
    const startRestoreEpoch = restoreEpoch;
    startupAttempted = true;
    startupInFlight = true;
    try {
      return await trackSwitch(async () => {
        if (!nativeSeqSynced) {
          const sync = await ensureNativeSeqSynced();
          if (isRestoring() || startRestoreEpoch !== restoreEpoch || hasExplicitActivation || ports.session.getState().current) {
            return { status: "stale" };
          }
          if (!sync.synced) {
            // Snapshot sync failed even after bounded retry: exit safely without
            // sending unsynced opens or pruning any recent candidate.
            return { status: "failed", error: sync.error };
          }
        }
        let retriedStaleSync = false;
        for (let index = 0; index < unique.length; index += 1) {
          if (isRestoring() || startRestoreEpoch !== restoreEpoch || hasExplicitActivation || ports.session.getState().current) {
            return { status: "stale" };
          }
          const candidateId = unique[index];
          const seq = nextNativeSeq(false);
          try {
            const opened = await ports.openLibraryScore(candidateId, seq);
            if (
              isRestoring()
              || startRestoreEpoch !== restoreEpoch
              || hasExplicitActivation
              || ports.session.getState().current
              || seq !== latestSeq
              || opened.activated === false
            ) {
              return { status: "stale" };
            }
            commitOpened(opened, "startup", true, options.onCommitted);
            return { status: "activated", score: opened };
          } catch (error) {
            const normalizedError = normalizeIpcError(error);
            if (isRestoring() || startRestoreEpoch !== restoreEpoch || hasExplicitActivation || seq !== latestSeq) {
              return { status: "stale" };
            }
            if (isConfirmedScoreNotFoundError(normalizedError)) {
              // Only prune from recent list when native explicitly returns SCORE_NOT_FOUND.
              options.onInvalidCandidate?.(candidateId);
              if (index + 1 < unique.length) {
                continue;
              }
              return await reconcileNative(seq, normalizedError, true);
            }
            if (isStaleActivationError(normalizedError) && !retriedStaleSync) {
              retriedStaleSync = true;
              const resync = await syncNativeSeqOnce();
              if (isRestoring() || startRestoreEpoch !== restoreEpoch || hasExplicitActivation || ports.session.getState().current || seq !== latestSeq) {
                return { status: "stale" };
              }
              if (resync.synced && nativeSeq > seq) {
                index -= 1;
                continue;
              }
              if (!resync.synced) {
                return { status: "failed", error: normalizedError };
              }
            }
            // Legacy strings, unknown/incomplete error codes, cancellations, and transport failures:
            // NEVER prune the valid recent candidate; fall back to next candidate or reconcile safely.
            if (index + 1 < unique.length) {
              continue;
            }
            return await reconcileNative(seq, normalizedError, true);
          }
        }
        return { status: "stale" };
      });
    } finally {
      startupInFlight = false;
    }
  }

  async function activateImported(
    runImport: (activationSeq: number) => Promise<OpenScore | null>,
    options: ActivateImportedOptions = {},
  ): Promise<ActivationOutcome> {
    if (isRestoring()) return { status: "stale" };
    const startRestoreEpoch = restoreEpoch;
    const reason = options.reason ?? "import";
    const recordRecent = options.recordRecent ?? true;
    const draft = await runDraftCheck(reason, undefined, options.skipDraftCheck);
    if (!draft.ok) return draft.cancelled ? { status: "cancelled" } : { status: "stale" };
    if (isRestoring() || startRestoreEpoch !== restoreEpoch) return { status: "stale" };
    hasExplicitActivation = true;

    return trackSwitch(async () => {
      if (isRestoring() || startRestoreEpoch !== restoreEpoch) return { status: "stale" };
      if (!nativeSeqSynced) {
        await ensureNativeSeqSynced();
        if (isRestoring() || startRestoreEpoch !== restoreEpoch || draft.token !== latestCommittedIntent) return { status: "stale" };
      }
      const seq = nextNativeSeq(true);
      try {
        const result = await runImport(seq);
        if (!result) {
          return { status: "cancelled" };
        }
        if (isRestoring() || startRestoreEpoch !== restoreEpoch) return { status: "stale" };
        (options.onRefreshLibrary ?? ports.onRefreshLibrary)?.();
        if (seq !== latestSeq || result.activated === false) {
          const title = result.score.Title?.trim() || "未命名曲谱";
          options.onSavedNotActivated?.(result);
          const notice = options.savedNotActivatedMessage
            ? (typeof options.savedNotActivatedMessage === "function"
              ? options.savedNotActivatedMessage(result)
              : options.savedNotActivatedMessage)
            : `《${title}》已存入曲库，但未切换当前曲谱，可在曲库中重新打开（无需重复导入）。`;
          if (seq === latestSeq && result.activated === false) {
            await reconcileNative(seq, undefined, true);
          }
          ports.message(notice);
          return { status: "saved_not_activated", score: result };
        }
        commitOpened(result, reason, recordRecent, options.onCommitted);
        if (options.successMessage) {
          ports.message(
            typeof options.successMessage === "function"
              ? options.successMessage(result)
              : options.successMessage,
          );
        }
        return { status: "activated", score: result };
      } catch (error) {
        if (isRestoring() || startRestoreEpoch !== restoreEpoch || seq !== latestSeq) return { status: "stale" };
        return await reconcileNative(seq, error);
      }
    });
  }

  async function deleteScore(
    target: { id: string; revision: number; title?: string },
    options: DeleteScoreOptions,
  ): Promise<DeleteOutcome> {
    if (isRestoring()) {
      const error = normalizeIpcError("曲库正在恢复，请稍后再删除曲谱。");
      ports.message(error.message, true);
      return { status: "failed", error };
    }
    const startRestoreEpoch = restoreEpoch;
    const title = target.title?.trim() || "未命名歌曲";
    const wasCurrent = ports.session.getState().current?.id === target.id;
    const intentToken = wasCurrent ? ++intentCounter : null;
    if (intentToken !== null) {
      latestCommittedIntent = intentToken;
      hasExplicitActivation = true;
    }

    return trackSwitch(async () => {
      if (isRestoring() || startRestoreEpoch !== restoreEpoch) {
        const error = normalizeIpcError("曲库正在恢复，请稍后再删除曲谱。");
        ports.message(error.message, true);
        return { status: "failed", error };
      }
      if (wasCurrent && !nativeSeqSynced) {
        await ensureNativeSeqSynced();
      }
      if (isRestoring() || startRestoreEpoch !== restoreEpoch) {
        const error = normalizeIpcError("曲库正在恢复，请稍后再删除曲谱。");
        ports.message(error.message, true);
        return { status: "failed", error };
      }
      const supersededBeforeDelete = wasCurrent && intentToken !== latestCommittedIntent;
      const deleteSeq = wasCurrent && !supersededBeforeDelete ? nextNativeSeq(true) : null;

      try {
        await ports.deleteLibraryScore(target.id, target.revision);
      } catch (error) {
        if (isRestoring() || startRestoreEpoch !== restoreEpoch) {
          return { status: "failed", error: normalizeIpcError(error) };
        }
        const normalizedError = normalizeIpcError(error);
        ports.message(normalizedError.message, true);
        return { status: "failed", error: normalizedError };
      }

      if (isRestoring() || startRestoreEpoch !== restoreEpoch) {
        return { status: wasCurrent ? "deleted_active" : "deleted_background" };
      }

      options.onDeleted?.(target.id);
      ports.onRefreshLibrary?.();

      const activeAfterDelete = ports.session.getState().current;
      const deletingActive = wasCurrent || activeAfterDelete?.id === target.id;
      if (!deletingActive) {
        ports.message(options.successMessage ?? `已删除曲谱《${title}》。`);
        return { status: "deleted_background" };
      }

      if (activeAfterDelete?.id === target.id) {
        clearSessionState("delete");
      }

      if (supersededBeforeDelete) {
        ports.message(options.successMessage ?? `已删除曲谱《${title}》。`);
        return { status: "deleted_active" };
      }

      if (!nativeSeqSynced) {
        await ensureNativeSeqSynced();
      }
      const activeDeleteSeq = deleteSeq ?? nextNativeSeq(true);
      if (activeDeleteSeq !== latestSeq) {
        ports.message(options.successMessage ?? `已删除曲谱《${title}》。`);
        return { status: "deleted_active" };
      }

      const nextId = options.fallbackIds().find((candidate) => Boolean(candidate) && candidate !== target.id);
      if (!nextId) {
        ports.message(options.successMessage ?? `已删除曲谱《${title}》。`);
        return { status: "deleted_active" };
      }

      const fallback = await openScore(nextId, {
        skipDraftCheck: true,
        reason: "deleteFallback",
        recordRecent: true,
        silentError: true,
        onCommitted: options.onFallbackCommitted,
      });

      if (fallback.status === "activated" || fallback.status === "stale") {
        ports.message(options.successMessage ?? `已删除曲谱《${title}》。`);
      } else {
        const detail = "error" in fallback && fallback.error !== undefined
          ? `：${formatIpcErrorMessage(fallback.error)}`
          : "。";
        ports.message(`已删除曲谱《${title}》，但打开下一首曲谱失败${detail}`, true);
      }
      return { status: "deleted_active_fallback", fallback };
    });
  }

  async function clearForRestore<T>(
    runRestore: (activationSeq: number) => Promise<T>,
    options: ClearForRestoreOptions = {},
  ): Promise<T | undefined> {
    if (isRestoring()) {
      return undefined;
    }
    restoreInFlight = true;
    try {
      // Run draft protection BEFORE `trackSwitch` so `isSwitching()` stays false while
      // inline lyric drafts flush via `mutate(...)`, avoiding self-blocking deadlocks (R8).
      if (!options.skipDraftCheck && ports.beforeSwitch) {
        const ok = await ports.beforeSwitch({
          current: ports.session.getState().current,
          reason: "restore",
        });
        if (!ok) {
          return undefined;
        }
      }
      const token = ++intentCounter;
      latestCommittedIntent = token;
      hasExplicitActivation = true;
      return await trackSwitch(async () => {
        if (!nativeSeqSynced) {
          await ensureNativeSeqSynced();
        }
        const seq = nextNativeSeq(true);
        const result = await runRestore(seq);
        restoreEpoch += 1;
        clearSessionState("restore");
        if (options.allowStartupRestore) {
          hasExplicitActivation = false;
          startupAttempted = false;
        }
        return result;
      });
    } finally {
      restoreInFlight = false;
    }
  }

  async function runAuxiliaryRefreshBatch(
    tasks: RestoreAuxiliaryTask[],
  ): Promise<RestoreRefreshFailure[]> {
    const failures: RestoreRefreshFailure[] = [];
    for (const task of tasks) {
      try {
        await task.refresh();
      } catch (error) {
        failures.push({
          key: task.key,
          label: task.label,
          error: normalizeIpcError(error),
        });
      }
    }
    return failures;
  }

  function buildRetryFailedRefreshes(
    allTasks: RestoreAuxiliaryTask[],
    initialFailures: RestoreRefreshFailure[],
  ) {
    let pendingKeys = new Set(initialFailures.map((item) => item.key));
    return async (): Promise<RestoreRefreshFailure[]> => {
      const toRetry = allTasks.filter((task) => pendingKeys.has(task.key));
      if (!toRetry.length) return [];
      const nextFailures = await runAuxiliaryRefreshBatch(toRetry);
      pendingKeys = new Set(nextFailures.map((item) => item.key));
      return nextFailures;
    };
  }

  /**
   * Staged library restore (R7):
   * 1. Pre-commit preparation (auxiliary flushes + optional upload read). Any failure preserves
   *    the current library, active session, and caches with zero session clears.
   * 2. Single native DB restore commit. Confirmed pre-commit rejections (`RESTORE_REJECTED`, etc.)
   *    preserve current session; confirmed commits immediately invalidate old session, stale
   *    in-flight requests, and auxiliary caches, refresh library/snapshots, then refresh each
   *    auxiliary store independently with targeted retry (never re-running DB restore).
   * 3. Interrupted/uncertain native responses immediately pause old-session writes and invalidate
   *    stale auxiliary caches, then reconcile live library & native `active_playback_score` without
   *    blindly retrying restore or assuming the DB is unchanged.
   */
  async function runLibraryRestore<T extends NativeRestoreCommitPayload>(
    options: RunLibraryRestoreOptions<T>,
  ): Promise<LibraryRestoreOutcome<T>> {
    if (isRestoring()) {
      return {
        status: "cancelled",
        committed: false,
        reason: "in_flight",
      };
    }
    restoreInFlight = true;
    const auxiliaryTasks = options.auxiliaryTasks ?? [];
    const preparedTasks: RestoreAuxiliaryTask[] = [];
    const runCleanups = () => {
      for (let i = preparedTasks.length - 1; i >= 0; i -= 1) {
        try {
          preparedTasks[i].cleanup?.();
        } catch {
          // Best-effort unlock cleanup after restore stage completes or aborts.
        }
      }
      preparedTasks.length = 0;
    };

    try {
      // Phase 0 (R8): Draft protection runs BEFORE `trackSwitch` so `isSwitching()` does not
      // reject pending lyric-draft flushes while `isRestoring()` already isolates duplicate
      // restores and conflicting score switches/imports/deletes.
      if (!options.skipDraftCheck && ports.beforeSwitch) {
        let draftOk: boolean;
        try {
          draftOk = await ports.beforeSwitch({
            current: ports.session.getState().current,
            reason: "restore",
          });
        } catch (error) {
          return {
            status: "pre_commit_failed",
            committed: false,
            phase: "prepare",
            error: normalizeIpcError(error),
          };
        }
        if (!draftOk) {
          return {
            status: "cancelled",
            committed: false,
            reason: "draft_blocked",
          };
        }
      }

      return await trackSwitch(async () => {
        try {
          // Phase 1: Pre-commit preparation (preserve flush order across auxiliary stores).
          try {
            for (const task of auxiliaryTasks) {
              await task.prepare();
              preparedTasks.push(task);
            }
            if (options.prepareBeforeCommit) {
              await options.prepareBeforeCommit();
            }
          } catch (error) {
            return {
              status: "pre_commit_failed",
              committed: false,
              phase: "prepare",
              error: normalizeIpcError(error),
            };
          }

          // Snapshot baseline before invoking native commit for uncertain-response reconciliation.
          let preRestoreSnapshot: ActiveScoreSnapshot | null = null;
          try {
            preRestoreSnapshot = await ports.getActiveScore();
            adoptNativeSeqFloor(preRestoreSnapshot?.activationSeq);
            nativeSeqSynced = true;
          } catch {
            if (!nativeSeqSynced) {
              await ensureNativeSeqSynced();
            }
          }
          const preRestoreCurrent = ports.session.getState().current;
          const preRestoreScoreId = preRestoreCurrent?.id ?? null;
          const preRestoreRevision = preRestoreCurrent?.revision ?? null;
          const preRestoreTitle = preRestoreCurrent?.score.Title ?? null;

          const prevHasExplicit = hasExplicitActivation;
          const token = ++intentCounter;
          latestCommittedIntent = token;
          const seq = nextNativeSeq(true);

          // Phase 2: Single native DB commit invocation.
          let rawResult: T;
          try {
            rawResult = await options.commitRestore(seq);
          } catch (error) {
            const normalized = normalizeIpcError(error);
            if (isConfirmedPreCommitRestoreError(normalized)) {
              hasExplicitActivation = prevHasExplicit;
              return {
                status: "pre_commit_failed",
                committed: false,
                phase: "commit",
                error: normalized,
              };
            }
            // Phase 4: Interrupted / ambiguous native response — NEVER assume DB unchanged
            // and NEVER blindly retry DB restore.
            return await handleUncertainRestore<T>(
              seq,
              preRestoreSnapshot,
              preRestoreScoreId,
              preRestoreRevision,
              preRestoreTitle,
              normalized,
              auxiliaryTasks,
              options.onRefreshLibrary,
              options.onRefreshSnapshots,
            );
          }

          if (!isConfirmedNativeCommitPayload(rawResult)) {
            return await handleUncertainRestore<T>(
              seq,
              preRestoreSnapshot,
              preRestoreScoreId,
              preRestoreRevision,
              preRestoreTitle,
              normalizeIpcError("原生恢复回包缺少提交确认标志，无法确认是否已提交。"),
              auxiliaryTasks,
              options.onRefreshLibrary,
              options.onRefreshSnapshots,
            );
          }

          // Phase 3: DB is COMMITTED.
          // Immediately invalidate stale auxiliary caches, clear old session & advance intent/seq,
          // and refresh library + snapshots BEFORE awaiting independent auxiliary reloads.
          restoreEpoch += 1;
          for (const task of auxiliaryTasks) {
            task.invalidateCache();
          }
          latestCommittedIntent = ++intentCounter;
          clearSessionState("restore");
          if (options.allowStartupRestore) {
            hasExplicitActivation = false;
            startupAttempted = false;
          }
          (options.onRefreshLibrary ?? ports.onRefreshLibrary)?.();
          options.onRefreshSnapshots?.();

          const failedRefreshes = await runAuxiliaryRefreshBatch(auxiliaryTasks);
          const retryFailedRefreshes = buildRetryFailedRefreshes(auxiliaryTasks, failedRefreshes);
          const playbackCleared = rawResult.playbackCleared !== false;
          const playbackCleanupWarning =
            typeof rawResult.playbackCleanupWarning === "string" && rawResult.playbackCleanupWarning.trim()
              ? rawResult.playbackCleanupWarning.trim()
              : playbackCleared
                ? null
                : "曲库已恢复，但清理旧播放状态失败。";

          return {
            status: "committed",
            committed: true,
            result: rawResult,
            playbackCleared,
            playbackCleanupWarning,
            failedRefreshes,
            retryFailedRefreshes,
          };
        } finally {
          runCleanups();
        }
      });
    } finally {
      restoreInFlight = false;
    }
  }

  async function handleUncertainRestore<T extends NativeRestoreCommitPayload>(
    restoreSeq: number,
    preRestoreSnapshot: ActiveScoreSnapshot | null,
    preRestoreScoreId: string | null,
    preRestoreRevision: number | null,
    preRestoreTitle: string | null,
    originalError: NativeCommandError,
    auxiliaryTasks: RestoreAuxiliaryTask[],
    onRefreshLibrary?: () => void,
    onRefreshSnapshots?: () => void,
  ): Promise<LibraryRestoreOutcome<T>> {
    // Immediately pause writes depending on old session and block stale auxiliary auto-saves.
    const pendingEpoch = ++restoreEpoch;
    ports.session.setWritePaused(true);
    for (const task of auxiliaryTasks) {
      task.invalidateCache();
    }
    latestCommittedIntent = ++intentCounter;
    nextNativeSeq(true);

    const reconcile = async (): Promise<LibraryRestoreOutcome<T>> => {
      if (pendingEpoch !== restoreEpoch || !ports.session.getState().writePaused) {
        return { status: "cancelled", committed: false, reason: "in_flight" };
      }
      (onRefreshLibrary ?? ports.onRefreshLibrary)?.();
      onRefreshSnapshots?.();
      let snap: ActiveScoreSnapshot;
      try {
        snap = await ports.getActiveScore();
        adoptNativeSeqFloor(snap?.activationSeq);
        nativeSeqSynced = true;
      } catch {
        ports.session.setWritePaused(true);
        return {
          status: "uncertain_pending",
          committed: "unknown",
          writePaused: true,
          error: originalError,
          reconcile,
        };
      }

      const nativePlaybackChanged =
        snap.scoreId === null
        || snap.activationSeq >= restoreSeq
        || (preRestoreSnapshot !== null && snap.nativeEpoch !== preRestoreSnapshot.nativeEpoch)
        || snap.scoreId !== preRestoreScoreId;

      if (snap.scoreId === null) {
        clearSessionState("restore");
        const failedRefreshes = await runAuxiliaryRefreshBatch(auxiliaryTasks);
        return {
          status: "uncertain_reconciled",
          committed: "unknown",
          nativeChanged: nativePlaybackChanged,
          error: originalError,
          failedRefreshes,
          retryFailedRefreshes: buildRetryFailedRefreshes(auxiliaryTasks, failedRefreshes),
        };
      }

      // Even if native active score ID still matches the old ID, we MUST reload from the
      // live database to verify content/revision and establish a fresh session generation.
      const reconcileSeq = nextNativeSeq(false);
      try {
        const reloaded = await ports.openLibraryScore(snap.scoreId, reconcileSeq);
        if (reloaded.activated === false || !reloaded.score || reloaded.id !== snap.scoreId) {
          throw new Error("Restore reconciliation superseded");
        }
        const changedInDb =
          nativePlaybackChanged
          || reloaded.id !== preRestoreScoreId
          || reloaded.revision !== preRestoreRevision
          || reloaded.score.Title !== preRestoreTitle;
        ports.session.open(reloaded);
        try {
          ports.onCommitted?.(reloaded, { reason: "reconcile", recordRecent: false });
        } catch {
          // Session already reflects the reconciled native score.
        }
        const failedRefreshes = await runAuxiliaryRefreshBatch(auxiliaryTasks);
        return {
          status: "uncertain_reconciled",
          committed: "unknown",
          nativeChanged: changedInDb,
          error: originalError,
          failedRefreshes,
          retryFailedRefreshes: buildRetryFailedRefreshes(auxiliaryTasks, failedRefreshes),
        };
      } catch (reopenError) {
        if (isConfirmedScoreNotFoundError(reopenError)) {
          clearSessionState("restore");
          const failedRefreshes = await runAuxiliaryRefreshBatch(auxiliaryTasks);
          return {
            status: "uncertain_reconciled",
            committed: "unknown",
            nativeChanged: true,
            error: originalError,
            failedRefreshes,
            retryFailedRefreshes: buildRetryFailedRefreshes(auxiliaryTasks, failedRefreshes),
          };
        }
        ports.session.setWritePaused(true);
        return {
          status: "uncertain_pending",
          committed: "unknown",
          writePaused: true,
          error: originalError,
          reconcile,
        };
      }
    };

    return await reconcile();
  }

  async function refreshActiveScore(
    base: OpenScore,
    runRefresh: (activationSeq: number) => Promise<OpenScore>,
    options: RefreshActiveOptions = {},
  ): Promise<RefreshOutcome> {
    if (isRestoring() || ports.session.getState().current !== base) {
      ports.message("曲谱或版本已切换，未刷新原曲。", true);
      return { status: "saved_not_activated", score: base };
    }
    const startRestoreEpoch = restoreEpoch;
    const baselineIntent = latestCommittedIntent;
    if (!nativeSeqSynced) {
      await ensureNativeSeqSynced();
      if (isRestoring() || startRestoreEpoch !== restoreEpoch || ports.session.getState().current !== base || latestCommittedIntent !== baselineIntent) {
        ports.message("曲谱或版本已切换，未刷新原曲。", true);
        return { status: "saved_not_activated", score: base };
      }
    }
    const seq = nextNativeSeq(true);
    try {
      const updated = await runRefresh(seq);
      if (isRestoring() || startRestoreEpoch !== restoreEpoch) {
        return { status: "saved_not_activated", score: updated };
      }
      (options.onRefreshLibrary ?? ports.onRefreshLibrary)?.();
      if (
        seq !== latestSeq
        || updated.activated === false
        || updated.id !== base.id
        || ports.session.getState().current !== base
      ) {
        ports.message("改动已写入原曲，但当前已切换到其他曲谱，请重新打开原曲核对。", true);
        return { status: "saved_not_activated", score: updated };
      }
      ports.session.replaceCurrent(base, updated);
      options.onRefreshed?.(updated);
      if (options.successMessage) {
        ports.message(
          typeof options.successMessage === "function"
            ? options.successMessage(updated)
            : options.successMessage,
        );
      }
      return { status: "refreshed", score: updated };
    } catch (error) {
      const normalizedError = normalizeIpcError(error);
      if (seq !== latestSeq) return { status: "failed", error: normalizedError };
      ports.message(normalizedError.message, true);
      return { status: "failed", error: normalizedError };
    }
  }

  function markExplicitActivation() {
    hasExplicitActivation = true;
  }

  function resetStartupRestore() {
    hasExplicitActivation = false;
    startupAttempted = false;
  }

  return {
    openScore,
    restoreStartup,
    activateImported,
    deleteScore,
    clearForRestore,
    runLibraryRestore,
    refreshActiveScore,
    reconcileWithNative: async (): Promise<ActivationOutcome> => isRestoring() ? { status: "stale" } : reconcileNative(null),
    markExplicitActivation,
    resetStartupRestore,
    isRestoring,
    isSwitching: () => inFlightSwitches > 0,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type ScoreActivation = ReturnType<typeof createScoreActivation>;
