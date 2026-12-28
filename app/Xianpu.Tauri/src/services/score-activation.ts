import type { ActiveScoreSnapshot, Message, OpenScore } from "../api/score-types";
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
}

export interface RefreshActiveOptions {
  successMessage?: string | ((updated: OpenScore) => string);
  onRefreshed?: (updated: OpenScore) => void;
  onRefreshLibrary?: () => void;
}

export function createScoreActivation(ports: ScoreActivationPorts) {
  let intentCounter = 0;
  let latestCommittedIntent = 0;
  let nativeSeq = 0;
  let latestSeq = 0;
  let hasExplicitActivation = false;
  let startupAttempted = false;
  let startupInFlight = false;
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
    if (expectedSeq !== null && expectedSeq !== latestSeq) return { status: "stale" };
    try {
      const snapshot = await ports.getActiveScore();
      if (expectedSeq !== null && expectedSeq !== latestSeq) return { status: "stale" };
      const currentId = ports.session.getState().current?.id ?? null;
      if (snapshot.scoreId === currentId) {
        if (originalError !== undefined && !silentError) {
          ports.message(String(originalError), true);
        }
        return originalError !== undefined
          ? { status: "failed", error: originalError }
          : { status: "reconciled", activeId: currentId, error: undefined };
      }
      if (snapshot.scoreId === null) {
        clearSessionState("reconcile");
        if (!silentError) {
          ports.message(
            originalError !== undefined
              ? `切曲未完成，已同步清空当前曲谱：${String(originalError)}`
              : "当前播放曲谱已清空，界面已同步重置。",
            true,
          );
        }
        return { status: "reconciled", activeId: null, error: originalError };
      }
      const reconcileSeq = nextNativeSeq(true);
      const synced = await ports.openLibraryScore(snapshot.scoreId, reconcileSeq);
      if (reconcileSeq !== latestSeq) return { status: "stale" };
      if (synced.activated === false) {
        clearSessionState("reconcile");
        if (!silentError) {
          ports.message("未能同步原生播放曲谱，已重置当前界面，请重新打开曲谱。", true);
        }
        return { status: "reconciled", activeId: null, error: originalError };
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
    } catch {
      if (expectedSeq !== null && expectedSeq !== latestSeq) return { status: "stale" };
      clearSessionState("reconcile");
      if (!silentError) {
        ports.message(
          originalError !== undefined
            ? `切曲核对失败，已重置当前曲谱，请重新打开：${String(originalError)}`
            : "无法核对当前播放曲谱，已重置界面，请重新打开。",
          true,
        );
      }
      return { status: "reconciled", activeId: null, error: originalError };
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
    return { ok: true as const };
  }

  async function openScore(id: string, options: OpenScoreOptions = {}): Promise<ActivationOutcome> {
    const reason = options.reason ?? "library";
    const recordRecent = options.recordRecent ?? true;
    const draft = await runDraftCheck(reason, id, options.skipDraftCheck);
    if (!draft.ok) return draft.cancelled ? { status: "cancelled" } : { status: "stale" };

    return trackSwitch(async () => {
      const seq = nextNativeSeq(true);
      try {
        const opened = await ports.openLibraryScore(id, seq);
        if (seq !== latestSeq) return { status: "stale" };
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
        if (seq !== latestSeq) return { status: "stale" };
        return await reconcileNative(seq, error, options.silentError);
      }
    });
  }

  async function restoreStartup(
    candidates: string[],
    options: RestoreStartupOptions = {},
  ): Promise<ActivationOutcome> {
    const unique = [...new Set(candidates.filter(Boolean))];
    if (!unique.length || hasExplicitActivation || startupAttempted || startupInFlight || ports.session.getState().current) {
      return { status: "stale" };
    }
    startupAttempted = true;
    startupInFlight = true;
    try {
      return await trackSwitch(async () => {
        for (let index = 0; index < unique.length; index += 1) {
          if (hasExplicitActivation || ports.session.getState().current) {
            return { status: "stale" };
          }
          const candidateId = unique[index];
          const seq = nextNativeSeq(false);
          try {
            const opened = await ports.openLibraryScore(candidateId, seq);
            if (
              hasExplicitActivation
              || ports.session.getState().current
              || seq !== latestSeq
              || opened.activated === false
            ) {
              return { status: "stale" };
            }
            commitOpened(opened, "startup", true, options.onCommitted);
            return { status: "activated", score: opened };
          } catch (error) {
            if (hasExplicitActivation || seq !== latestSeq) {
              return { status: "stale" };
            }
            if (index + 1 < unique.length) {
              options.onInvalidCandidate?.(candidateId);
              continue;
            }
            return await reconcileNative(seq, error, true);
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
    const reason = options.reason ?? "import";
    const recordRecent = options.recordRecent ?? true;
    const draft = await runDraftCheck(reason, undefined, options.skipDraftCheck);
    if (!draft.ok) return draft.cancelled ? { status: "cancelled" } : { status: "stale" };

    return trackSwitch(async () => {
      const seq = nextNativeSeq(true);
      try {
        const result = await runImport(seq);
        if (!result) {
          return { status: "cancelled" };
        }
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
        if (seq !== latestSeq) return { status: "stale" };
        return await reconcileNative(seq, error);
      }
    });
  }

  async function deleteScore(
    target: { id: string; revision: number; title?: string },
    options: DeleteScoreOptions,
  ): Promise<DeleteOutcome> {
    const title = target.title?.trim() || "未命名歌曲";
    const wasCurrent = ports.session.getState().current?.id === target.id;
    const deleteSeq = wasCurrent ? nextNativeSeq(true) : null;

    return trackSwitch(async () => {
      try {
        await ports.deleteLibraryScore(target.id, target.revision);
      } catch (error) {
        ports.message(String(error), true);
        return { status: "failed", error };
      }

      options.onDeleted?.(target.id);
      ports.onRefreshLibrary?.();

      const activeAfterDelete = ports.session.getState().current;
      const deletingActive = wasCurrent || activeAfterDelete?.id === target.id;
      if (!deletingActive) {
        ports.message(options.successMessage ?? `已删除曲谱《${title}》。`);
        return { status: "deleted_background" };
      }

      const activeDeleteSeq = deleteSeq ?? nextNativeSeq(true);
      if (activeAfterDelete?.id === target.id) {
        clearSessionState("delete");
      }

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
        const detail = "error" in fallback && fallback.error !== undefined ? `：${String(fallback.error)}` : "。";
        ports.message(`已删除曲谱《${title}》，但打开下一首曲谱失败${detail}`, true);
      }
      return { status: "deleted_active_fallback", fallback };
    });
  }

  async function clearForRestore<T>(
    runRestore: (activationSeq: number) => Promise<T>,
    options: ClearForRestoreOptions = {},
  ): Promise<T> {
    return trackSwitch(async () => {
      const seq = nextNativeSeq(true);
      const result = await runRestore(seq);
      clearSessionState("restore");
      if (options.allowStartupRestore) {
        hasExplicitActivation = false;
        startupAttempted = false;
      }
      return result;
    });
  }

  async function refreshActiveScore(
    base: OpenScore,
    runRefresh: (activationSeq: number) => Promise<OpenScore>,
    options: RefreshActiveOptions = {},
  ): Promise<RefreshOutcome> {
    if (ports.session.getState().current !== base) {
      ports.message("曲谱或版本已切换，未刷新原曲。", true);
      return { status: "saved_not_activated", score: base };
    }
    const seq = nextNativeSeq(true);
    try {
      const updated = await runRefresh(seq);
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
      if (seq !== latestSeq) return { status: "failed", error };
      ports.message(String(error), true);
      return { status: "failed", error };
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
    refreshActiveScore,
    reconcileWithNative: () => reconcileNative(null),
    markExplicitActivation,
    resetStartupRestore,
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
