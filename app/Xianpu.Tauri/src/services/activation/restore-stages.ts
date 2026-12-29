import type { ActiveScoreSnapshot } from "../../api/score-types";
import { NativeCommandError, normalizeIpcError } from "../../api/ipc-types";
import {
  isConfirmedNativeCommitPayload,
  isConfirmedPreCommitRestoreError,
  isConfirmedScoreNotFoundError,
  type ActivationAuthority,
  type LibraryRestoreOutcome,
  type NativeRestoreCommitPayload,
  type RestoreAuxiliaryTask,
  type RestoreRefreshFailure,
  type RunLibraryRestoreOptions,
} from "./types";

export async function runAuxiliaryRefreshBatch(
  tasks: RestoreAuxiliaryTask[],
): Promise<RestoreRefreshFailure[]> {
  const failures: RestoreRefreshFailure[] = [];
  for (const task of tasks) {
    try {
      await task.refresh();
    } catch (error) {
      failures.push({ key: task.key, label: task.label, error: normalizeIpcError(error) });
    }
  }
  return failures;
}

export function buildRetryFailedRefreshes(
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

interface UncertainRestoreContext {
  restoreSeq: number;
  preRestoreSnapshot: ActiveScoreSnapshot | null;
  preRestoreScoreId: string | null;
  preRestoreRevision: number | null;
  preRestoreTitle: string | null;
  originalError: NativeCommandError;
  auxiliaryTasks: RestoreAuxiliaryTask[];
  onRefreshLibrary?: () => void;
  onRefreshSnapshots?: () => void;
}

async function finishUncertainReconciled<T extends NativeRestoreCommitPayload>(
  ctx: UncertainRestoreContext,
  nativeChanged: boolean,
): Promise<LibraryRestoreOutcome<T>> {
  const failedRefreshes = await runAuxiliaryRefreshBatch(ctx.auxiliaryTasks);
  return {
    status: "uncertain_reconciled",
    committed: "unknown",
    nativeChanged,
    error: ctx.originalError,
    failedRefreshes,
    retryFailedRefreshes: buildRetryFailedRefreshes(ctx.auxiliaryTasks, failedRefreshes),
  };
}

async function reconcileReloadedScore<T extends NativeRestoreCommitPayload>(
  authority: ActivationAuthority,
  ctx: UncertainRestoreContext,
  snap: ActiveScoreSnapshot & { scoreId: string },
  nativePlaybackChanged: boolean,
  reconcile: () => Promise<LibraryRestoreOutcome<T>>,
): Promise<LibraryRestoreOutcome<T>> {
  // Even if native active score ID still matches the old ID, reload from the live database
  // to verify content/revision and establish a fresh session generation.
  const reconcileSeq = authority.nextNativeSeq(false);
  try {
    const reloaded = await authority.ports.openLibraryScore(snap.scoreId, reconcileSeq);
    if (reloaded.activated === false || !reloaded.score || reloaded.id !== snap.scoreId) {
      throw new Error("Restore reconciliation superseded");
    }
    const changedInDb =
      nativePlaybackChanged
      || reloaded.id !== ctx.preRestoreScoreId
      || reloaded.revision !== ctx.preRestoreRevision
      || reloaded.score.Title !== ctx.preRestoreTitle;
    authority.ports.session.open(reloaded);
    try { authority.ports.onCommitted?.(reloaded, { reason: "reconcile", recordRecent: false }); } catch { /* matched */ }
    return await finishUncertainReconciled(ctx, changedInDb);
  } catch (reopenError) {
    if (isConfirmedScoreNotFoundError(reopenError)) {
      authority.clearSessionState("restore");
      return await finishUncertainReconciled(ctx, true);
    }
    authority.ports.session.setWritePaused(true);
    return { status: "uncertain_pending", committed: "unknown", writePaused: true, error: ctx.originalError, reconcile };
  }
}

export async function handleUncertainRestore<T extends NativeRestoreCommitPayload>(
  authority: ActivationAuthority,
  ctx: UncertainRestoreContext,
): Promise<LibraryRestoreOutcome<T>> {
  const pendingEpoch = authority.bumpRestoreEpoch();
  authority.ports.session.setWritePaused(true);
  for (const task of ctx.auxiliaryTasks) task.invalidateCache();
  authority.claimIntent();
  authority.nextNativeSeq(true);

  const reconcile = async (): Promise<LibraryRestoreOutcome<T>> => {
    if (pendingEpoch !== authority.getRestoreEpoch() || !authority.ports.session.getState().writePaused) {
      return { status: "cancelled", committed: false, reason: "in_flight" };
    }
    (ctx.onRefreshLibrary ?? authority.ports.onRefreshLibrary)?.();
    ctx.onRefreshSnapshots?.();
    let snap: ActiveScoreSnapshot;
    try {
      snap = await authority.ports.getActiveScore();
      authority.adoptNativeSeqFloor(snap?.activationSeq);
      authority.setNativeSeqSynced(true);
    } catch {
      authority.ports.session.setWritePaused(true);
      return { status: "uncertain_pending", committed: "unknown", writePaused: true, error: ctx.originalError, reconcile };
    }
    const nativePlaybackChanged =
      snap.scoreId === null
      || snap.activationSeq >= ctx.restoreSeq
      || (ctx.preRestoreSnapshot !== null && snap.nativeEpoch !== ctx.preRestoreSnapshot.nativeEpoch)
      || snap.scoreId !== ctx.preRestoreScoreId;
    if (snap.scoreId === null) {
      authority.clearSessionState("restore");
      return await finishUncertainReconciled(ctx, nativePlaybackChanged);
    }
    return await reconcileReloadedScore(authority, ctx, { ...snap, scoreId: snap.scoreId }, nativePlaybackChanged, reconcile);
  };

  return await reconcile();
}

async function prepareRestoreBeforeCommit<T extends NativeRestoreCommitPayload>(
  authority: ActivationAuthority,
  auxiliaryTasks: RestoreAuxiliaryTask[],
  preparedTasks: RestoreAuxiliaryTask[],
  prepareBeforeCommit?: () => Promise<void>,
): Promise<{ ok: true; snapshot: ActiveScoreSnapshot | null } | { ok: false; outcome: LibraryRestoreOutcome<T> }> {
  try {
    for (const task of auxiliaryTasks) {
      await task.prepare();
      preparedTasks.push(task);
    }
    if (prepareBeforeCommit) await prepareBeforeCommit();
  } catch (error) {
    return {
      ok: false,
      outcome: { status: "pre_commit_failed", committed: false, phase: "prepare", error: normalizeIpcError(error) },
    };
  }
  let snapshot: ActiveScoreSnapshot | null = null;
  try {
    snapshot = await authority.ports.getActiveScore();
    authority.adoptNativeSeqFloor(snapshot?.activationSeq);
    authority.setNativeSeqSynced(true);
  } catch {
    if (!authority.isNativeSeqSynced()) await authority.ensureNativeSeqSynced();
  }
  return { ok: true, snapshot };
}

async function commitAndRefreshRestore<T extends NativeRestoreCommitPayload>(
  authority: ActivationAuthority,
  options: RunLibraryRestoreOptions<T>,
  auxiliaryTasks: RestoreAuxiliaryTask[],
  preRestoreSnapshot: ActiveScoreSnapshot | null,
): Promise<LibraryRestoreOutcome<T>> {
  const preRestoreCurrent = authority.ports.session.getState().current;
  const baseline = {
    preRestoreSnapshot,
    preRestoreScoreId: preRestoreCurrent?.id ?? null,
    preRestoreRevision: preRestoreCurrent?.revision ?? null,
    preRestoreTitle: preRestoreCurrent?.score.Title ?? null,
    auxiliaryTasks,
    onRefreshLibrary: options.onRefreshLibrary,
    onRefreshSnapshots: options.onRefreshSnapshots,
  };
  const prevHasExplicit = authority.hasExplicitActivation();
  authority.claimIntent();
  const seq = authority.nextNativeSeq(true);

  let rawResult: T;
  try {
    rawResult = await options.commitRestore(seq);
  } catch (error) {
    const normalized = normalizeIpcError(error);
    if (isConfirmedPreCommitRestoreError(normalized)) {
      authority.setHasExplicitActivation(prevHasExplicit);
      return { status: "pre_commit_failed", committed: false, phase: "commit", error: normalized };
    }
    return await handleUncertainRestore<T>(authority, { ...baseline, restoreSeq: seq, originalError: normalized });
  }
  if (!isConfirmedNativeCommitPayload(rawResult)) {
    return await handleUncertainRestore<T>(authority, {
      ...baseline, restoreSeq: seq,
      originalError: normalizeIpcError("原生恢复回包缺少提交确认标志，无法确认是否已提交。"),
    });
  }

  authority.bumpRestoreEpoch();
  for (const task of auxiliaryTasks) task.invalidateCache();
  authority.claimIntent();
  authority.clearSessionState("restore");
  if (options.allowStartupRestore) {
    authority.setHasExplicitActivation(false);
    authority.setStartupAttempted(false);
  }
  (options.onRefreshLibrary ?? authority.ports.onRefreshLibrary)?.();
  options.onRefreshSnapshots?.();
  const failedRefreshes = await runAuxiliaryRefreshBatch(auxiliaryTasks);
  const playbackCleared = rawResult.playbackCleared !== false;
  const playbackCleanupWarning =
    typeof rawResult.playbackCleanupWarning === "string" && rawResult.playbackCleanupWarning.trim()
      ? rawResult.playbackCleanupWarning.trim()
      : playbackCleared ? null : "曲库已恢复，但清理旧播放状态失败。";
  return {
    status: "committed", committed: true, result: rawResult, playbackCleared, playbackCleanupWarning,
    failedRefreshes, retryFailedRefreshes: buildRetryFailedRefreshes(auxiliaryTasks, failedRefreshes),
  };
}

export async function executeLibraryRestore<T extends NativeRestoreCommitPayload>(
  authority: ActivationAuthority,
  options: RunLibraryRestoreOptions<T>,
): Promise<LibraryRestoreOutcome<T>> {
  if (authority.isRestoring()) return { status: "cancelled", committed: false, reason: "in_flight" };
  authority.setRestoreInFlight(true);
  const auxiliaryTasks = options.auxiliaryTasks ?? [];
  const preparedTasks: RestoreAuxiliaryTask[] = [];
  const runCleanups = () => {
    for (let i = preparedTasks.length - 1; i >= 0; i -= 1) {
      try { preparedTasks[i].cleanup?.(); } catch { /* best-effort unlock */ }
    }
    preparedTasks.length = 0;
  };
  try {
    // Phase 0 (R8): Draft protection runs BEFORE `trackSwitch` so lyric drafts flush cleanly.
    if (!options.skipDraftCheck && authority.ports.beforeSwitch) {
      let draftOk: boolean;
      try {
        draftOk = await authority.ports.beforeSwitch({ current: authority.ports.session.getState().current, reason: "restore" });
      } catch (error) {
        return { status: "pre_commit_failed", committed: false, phase: "prepare", error: normalizeIpcError(error) };
      }
      if (!draftOk) return { status: "cancelled", committed: false, reason: "draft_blocked" };
    }
    return await authority.trackSwitch(async () => {
      try {
        const prepared = await prepareRestoreBeforeCommit<T>(authority, auxiliaryTasks, preparedTasks, options.prepareBeforeCommit);
        if (!prepared.ok) return prepared.outcome;
        return await commitAndRefreshRestore(authority, options, auxiliaryTasks, prepared.snapshot);
      } finally {
        runCleanups();
      }
    });
  } finally {
    authority.setRestoreInFlight(false);
  }
}
