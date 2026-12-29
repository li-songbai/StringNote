import type { OpenScore } from "../../api/score-types";
import { formatIpcErrorMessage, normalizeIpcError } from "../../api/ipc-types";
import type {
  ActivationAuthority,
  ActivationOutcome,
  DeleteOutcome,
  DeleteScoreOptions,
  OpenScoreOptions,
  RefreshActiveOptions,
  RefreshOutcome,
} from "./types";

async function finishReconcileReload(
  authority: ActivationAuthority,
  scoreId: string,
  isSuperseded: () => boolean,
  originalError: unknown,
  silentError: boolean,
  onNewSeq: (seq: number) => void,
): Promise<ActivationOutcome> {
  const reconcileSeq = authority.nextNativeSeq(false);
  onNewSeq(reconcileSeq);
  const synced = await authority.ports.openLibraryScore(scoreId, reconcileSeq);
  if (isSuperseded()) return { status: "stale" };
  if (synced.activated === false) {
    authority.clearSessionState("reconcile");
    if (!silentError) authority.ports.message("未能同步原生播放曲谱，已重置当前界面，请重新打开曲谱。", true);
    return { status: "reconciled", activeId: null, error: originalError };
  }
  if (!synced || typeof synced.id !== "string" || !synced.score) {
    throw new Error("曲谱回包无效，无法同步到界面。");
  }
  authority.ports.session.open(synced);
  try { authority.ports.onCommitted?.(synced, { reason: "reconcile", recordRecent: false }); } catch { /* synced */ }
  if (!silentError) {
    authority.ports.message(`原生播放对象已切换，界面已核对并同步为《${synced.score.Title || "未命名曲谱"}》。`, true);
  }
  return { status: "reconciled", activeId: synced.id, error: originalError };
}

export async function executeReconcileNative(
  authority: ActivationAuthority,
  expectedSeq: number | null,
  originalError?: unknown,
  silentError = false,
): Promise<ActivationOutcome> {
  let activeSeq = expectedSeq ?? authority.getLatestSeq();
  const baselineIntent = authority.getLatestCommittedIntent();
  const isSuperseded = () => activeSeq !== authority.getLatestSeq() || authority.getLatestCommittedIntent() !== baselineIntent;
  if (isSuperseded()) return { status: "stale" };
  try {
    const snapshot = await authority.ports.getActiveScore();
    authority.adoptNativeSeqFloor(snapshot?.activationSeq);
    authority.setNativeSeqSynced(true);
    if (isSuperseded()) return { status: "stale" };
    const currentId = authority.ports.session.getState().current?.id ?? null;
    if (snapshot.scoreId === currentId) {
      if (originalError !== undefined && !silentError) authority.ports.message(formatIpcErrorMessage(originalError), true);
      return originalError !== undefined
        ? { status: "failed", error: normalizeIpcError(originalError) }
        : { status: "reconciled", activeId: currentId, error: undefined };
    }
    if (snapshot.scoreId === null) {
      authority.clearSessionState("reconcile");
      if (!silentError) {
        authority.ports.message(
          originalError !== undefined
            ? `切曲未完成，已同步清空当前曲谱：${formatIpcErrorMessage(originalError)}`
            : "当前播放曲谱已清空，界面已同步重置。",
          true,
        );
      }
      return { status: "reconciled", activeId: null, error: originalError !== undefined ? normalizeIpcError(originalError) : undefined };
    }
    return await finishReconcileReload(authority, snapshot.scoreId, isSuperseded, originalError, silentError, (seq) => { activeSeq = seq; });
  } catch (reconcileError) {
    if (isSuperseded()) return { status: "stale" };
    authority.clearSessionState("reconcile");
    const reportedError = normalizeIpcError(originalError !== undefined ? originalError : reconcileError);
    if (!silentError) {
      authority.ports.message(
        originalError !== undefined
          ? `切曲核对失败，已重置当前曲谱，请重新打开：${formatIpcErrorMessage(originalError)}`
          : "无法核对当前播放曲谱，已重置界面，请重新打开。",
        true,
      );
    }
    return { status: "reconciled", activeId: null, error: reportedError };
  }
}

async function resolveDeleteFallback(
  authority: ActivationAuthority,
  openScore: (id: string, options?: OpenScoreOptions) => Promise<ActivationOutcome>,
  targetId: string,
  title: string,
  deleteSeq: number | null,
  supersededBeforeDelete: boolean,
  options: DeleteScoreOptions,
): Promise<DeleteOutcome> {
  const successNotice = options.successMessage ?? `已删除曲谱《${title}》。`;
  if (supersededBeforeDelete) {
    authority.ports.message(successNotice);
    return { status: "deleted_active" };
  }
  if (!authority.isNativeSeqSynced()) await authority.ensureNativeSeqSynced();
  const activeDeleteSeq = deleteSeq ?? authority.nextNativeSeq(true);
  if (activeDeleteSeq !== authority.getLatestSeq()) {
    authority.ports.message(successNotice);
    return { status: "deleted_active" };
  }
  const nextId = options.fallbackIds().find((candidate) => Boolean(candidate) && candidate !== targetId);
  if (!nextId) {
    authority.ports.message(successNotice);
    return { status: "deleted_active" };
  }
  const fallback = await openScore(nextId, {
    skipDraftCheck: true, reason: "deleteFallback", recordRecent: true, silentError: true,
    onCommitted: options.onFallbackCommitted,
  });
  if (fallback.status === "activated" || fallback.status === "stale") {
    authority.ports.message(successNotice);
  } else {
    const detail = "error" in fallback && fallback.error !== undefined ? `：${formatIpcErrorMessage(fallback.error)}` : "。";
    authority.ports.message(`已删除曲谱《${title}》，但打开下一首曲谱失败${detail}`, true);
  }
  return { status: "deleted_active_fallback", fallback };
}

export async function executeDeleteScore(
  authority: ActivationAuthority,
  openScore: (id: string, options?: OpenScoreOptions) => Promise<ActivationOutcome>,
  target: { id: string; revision: number; title?: string },
  options: DeleteScoreOptions,
): Promise<DeleteOutcome> {
  const failRestoring = (): DeleteOutcome => {
    const error = normalizeIpcError("曲库正在恢复，请稍后再删除曲谱。");
    authority.ports.message(error.message, true);
    return { status: "failed", error };
  };
  if (authority.isRestoring()) return failRestoring();
  const startRestoreEpoch = authority.getRestoreEpoch();
  const title = target.title?.trim() || "未命名歌曲";
  const wasCurrent = authority.ports.session.getState().current?.id === target.id;
  const intentToken = wasCurrent ? authority.claimIntent() : null;
  if (intentToken !== null) authority.setHasExplicitActivation(true);

  return authority.trackSwitch(async () => {
    if (authority.isRestoring() || startRestoreEpoch !== authority.getRestoreEpoch()) return failRestoring();
    if (wasCurrent && !authority.isNativeSeqSynced()) await authority.ensureNativeSeqSynced();
    if (authority.isRestoring() || startRestoreEpoch !== authority.getRestoreEpoch()) return failRestoring();
    const supersededBeforeDelete = wasCurrent && intentToken !== authority.getLatestCommittedIntent();
    const deleteSeq = wasCurrent && !supersededBeforeDelete ? authority.nextNativeSeq(true) : null;
    try {
      await authority.ports.deleteLibraryScore(target.id, target.revision);
    } catch (error) {
      const normalizedError = normalizeIpcError(error);
      if (!authority.isRestoring() && startRestoreEpoch === authority.getRestoreEpoch()) {
        authority.ports.message(normalizedError.message, true);
      }
      return { status: "failed", error: normalizedError };
    }
    if (authority.isRestoring() || startRestoreEpoch !== authority.getRestoreEpoch()) {
      return { status: wasCurrent ? "deleted_active" : "deleted_background" };
    }
    options.onDeleted?.(target.id);
    authority.ports.onRefreshLibrary?.();
    const activeAfterDelete = authority.ports.session.getState().current;
    const deletingActive = wasCurrent || activeAfterDelete?.id === target.id;
    if (!deletingActive) {
      authority.ports.message(options.successMessage ?? `已删除曲谱《${title}》。`);
      return { status: "deleted_background" };
    }
    if (activeAfterDelete?.id === target.id) authority.clearSessionState("delete");
    return await resolveDeleteFallback(authority, openScore, target.id, title, deleteSeq, supersededBeforeDelete, options);
  });
}

export async function executeRefreshActiveScore(
  authority: ActivationAuthority,
  base: OpenScore,
  runRefresh: (activationSeq: number) => Promise<OpenScore>,
  options: RefreshActiveOptions = {},
): Promise<RefreshOutcome> {
  if (authority.isRestoring() || authority.ports.session.getState().current !== base) {
    authority.ports.message("曲谱或版本已切换，未刷新原曲。", true);
    return { status: "saved_not_activated", score: base };
  }
  const startRestoreEpoch = authority.getRestoreEpoch();
  const baselineIntent = authority.getLatestCommittedIntent();
  if (!authority.isNativeSeqSynced()) {
    await authority.ensureNativeSeqSynced();
    if (authority.isRestoring() || startRestoreEpoch !== authority.getRestoreEpoch()
      || authority.ports.session.getState().current !== base || authority.getLatestCommittedIntent() !== baselineIntent) {
      authority.ports.message("曲谱或版本已切换，未刷新原曲。", true);
      return { status: "saved_not_activated", score: base };
    }
  }
  const seq = authority.nextNativeSeq(true);
  try {
    const updated = await runRefresh(seq);
    if (authority.isRestoring() || startRestoreEpoch !== authority.getRestoreEpoch()) {
      return { status: "saved_not_activated", score: updated };
    }
    (options.onRefreshLibrary ?? authority.ports.onRefreshLibrary)?.();
    if (seq !== authority.getLatestSeq() || updated.activated === false || updated.id !== base.id
      || authority.ports.session.getState().current !== base) {
      authority.ports.message("改动已写入原曲，但当前已切换到其他曲谱，请重新打开原曲核对。", true);
      return { status: "saved_not_activated", score: updated };
    }
    authority.ports.session.replaceCurrent(base, updated);
    options.onRefreshed?.(updated);
    if (options.successMessage) {
      authority.ports.message(typeof options.successMessage === "function" ? options.successMessage(updated) : options.successMessage);
    }
    return { status: "refreshed", score: updated };
  } catch (error) {
    const normalizedError = normalizeIpcError(error);
    if (seq !== authority.getLatestSeq()) return { status: "failed", error: normalizedError };
    authority.ports.message(normalizedError.message, true);
    return { status: "failed", error: normalizedError };
  }
}
