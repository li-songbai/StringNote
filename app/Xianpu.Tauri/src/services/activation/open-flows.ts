import type { OpenScore } from "../../api/score-types";
import { normalizeIpcError } from "../../api/ipc-types";
import {
  isConfirmedScoreNotFoundError,
  isStaleActivationError,
  type ActivateImportedOptions,
  type ActivationAuthority,
  type ActivationOutcome,
  type ClearForRestoreOptions,
  type OpenScoreOptions,
  type RestoreStartupOptions,
} from "./types";

type ReconcileFn = (expectedSeq: number | null, originalError?: unknown, silentError?: boolean) => Promise<ActivationOutcome>;

export async function executeOpenScore(
  authority: ActivationAuthority,
  reconcileNative: ReconcileFn,
  id: string,
  options: OpenScoreOptions = {},
): Promise<ActivationOutcome> {
  if (authority.isRestoring()) return { status: "stale" };
  const startRestoreEpoch = authority.getRestoreEpoch();
  const reason = options.reason ?? "library";
  const recordRecent = options.recordRecent ?? true;
  const draft = await authority.runDraftCheck(reason, id, options.skipDraftCheck);
  if (!draft.ok) return draft.cancelled ? { status: "cancelled" } : { status: "stale" };
  if (authority.isRestoring() || startRestoreEpoch !== authority.getRestoreEpoch()) return { status: "stale" };
  authority.setHasExplicitActivation(true);

  return authority.trackSwitch(async () => {
    if (authority.isRestoring() || startRestoreEpoch !== authority.getRestoreEpoch()) return { status: "stale" };
    if (!authority.isNativeSeqSynced()) {
      await authority.ensureNativeSeqSynced();
      if (authority.isRestoring() || startRestoreEpoch !== authority.getRestoreEpoch()
        || draft.token !== authority.getLatestCommittedIntent()) return { status: "stale" };
    }
    const seq = authority.nextNativeSeq(true);
    try {
      const opened = await authority.ports.openLibraryScore(id, seq);
      if (authority.isRestoring() || startRestoreEpoch !== authority.getRestoreEpoch() || seq !== authority.getLatestSeq()) {
        return { status: "stale" };
      }
      if (opened.activated === false) {
        return await reconcileNative(seq, new Error("曲谱切换未生效，已重新核对当前曲谱。"), options.silentError);
      }
      authority.commitOpened(opened, reason, recordRecent, options.onCommitted);
      if (options.successMessage) {
        authority.ports.message(typeof options.successMessage === "function" ? options.successMessage(opened) : options.successMessage);
      }
      return { status: "activated", score: opened };
    } catch (error) {
      if (authority.isRestoring() || startRestoreEpoch !== authority.getRestoreEpoch() || seq !== authority.getLatestSeq()) {
        return { status: "stale" };
      }
      return await reconcileNative(seq, error, options.silentError);
    }
  });
}

async function runStartupCandidates(
  authority: ActivationAuthority,
  reconcileNative: ReconcileFn,
  unique: string[],
  startRestoreEpoch: number,
  options: RestoreStartupOptions,
): Promise<ActivationOutcome> {
  const isStale = () =>
    authority.isRestoring() || startRestoreEpoch !== authority.getRestoreEpoch()
    || authority.hasExplicitActivation() || Boolean(authority.ports.session.getState().current);
  let retriedStaleSync = false;
  for (let index = 0; index < unique.length; index += 1) {
    if (isStale()) return { status: "stale" };
    const candidateId = unique[index];
    const seq = authority.nextNativeSeq(false);
    try {
      const opened = await authority.ports.openLibraryScore(candidateId, seq);
      if (isStale() || seq !== authority.getLatestSeq() || opened.activated === false) return { status: "stale" };
      authority.commitOpened(opened, "startup", true, options.onCommitted);
      return { status: "activated", score: opened };
    } catch (error) {
      const normalizedError = normalizeIpcError(error);
      if (authority.isRestoring() || startRestoreEpoch !== authority.getRestoreEpoch()
        || authority.hasExplicitActivation() || seq !== authority.getLatestSeq()) return { status: "stale" };
      if (isConfirmedScoreNotFoundError(normalizedError)) {
        options.onInvalidCandidate?.(candidateId);
        if (index + 1 < unique.length) continue;
        return await reconcileNative(seq, normalizedError, true);
      }
      if (isStaleActivationError(normalizedError) && !retriedStaleSync) {
        retriedStaleSync = true;
        const resync = await authority.syncNativeSeqOnce();
        if (isStale() || seq !== authority.getLatestSeq()) return { status: "stale" };
        if (resync.synced && authority.getNativeSeq() > seq) { index -= 1; continue; }
        if (!resync.synced) return { status: "failed", error: normalizedError };
      }
      if (index + 1 < unique.length) continue;
      return await reconcileNative(seq, normalizedError, true);
    }
  }
  return { status: "stale" };
}

export async function executeRestoreStartup(
  authority: ActivationAuthority,
  reconcileNative: ReconcileFn,
  candidates: string[],
  options: RestoreStartupOptions = {},
): Promise<ActivationOutcome> {
  const unique = [...new Set(candidates.filter(Boolean))];
  if (!unique.length || authority.isRestoring() || authority.hasExplicitActivation()
    || authority.isStartupAttempted() || authority.isStartupInFlight() || authority.ports.session.getState().current) {
    return { status: "stale" };
  }
  const startRestoreEpoch = authority.getRestoreEpoch();
  authority.setStartupAttempted(true);
  authority.setStartupInFlight(true);
  try {
    return await authority.trackSwitch(async () => {
      if (!authority.isNativeSeqSynced()) {
        const sync = await authority.ensureNativeSeqSynced();
        if (authority.isRestoring() || startRestoreEpoch !== authority.getRestoreEpoch()
          || authority.hasExplicitActivation() || authority.ports.session.getState().current) return { status: "stale" };
        if (!sync.synced) return { status: "failed", error: sync.error };
      }
      return await runStartupCandidates(authority, reconcileNative, unique, startRestoreEpoch, options);
    });
  } finally {
    authority.setStartupInFlight(false);
  }
}

export async function executeActivateImported(
  authority: ActivationAuthority,
  reconcileNative: ReconcileFn,
  runImport: (activationSeq: number) => Promise<OpenScore | null>,
  options: ActivateImportedOptions = {},
): Promise<ActivationOutcome> {
  if (authority.isRestoring()) return { status: "stale" };
  const startRestoreEpoch = authority.getRestoreEpoch();
  const reason = options.reason ?? "import";
  const recordRecent = options.recordRecent ?? true;
  const draft = await authority.runDraftCheck(reason, undefined, options.skipDraftCheck);
  if (!draft.ok) return draft.cancelled ? { status: "cancelled" } : { status: "stale" };
  if (authority.isRestoring() || startRestoreEpoch !== authority.getRestoreEpoch()) return { status: "stale" };
  authority.setHasExplicitActivation(true);

  return authority.trackSwitch(async () => {
    if (authority.isRestoring() || startRestoreEpoch !== authority.getRestoreEpoch()) return { status: "stale" };
    if (!authority.isNativeSeqSynced()) {
      await authority.ensureNativeSeqSynced();
      if (authority.isRestoring() || startRestoreEpoch !== authority.getRestoreEpoch()
        || draft.token !== authority.getLatestCommittedIntent()) return { status: "stale" };
    }
    const seq = authority.nextNativeSeq(true);
    try {
      const result = await runImport(seq);
      if (!result) return { status: "cancelled" };
      if (authority.isRestoring() || startRestoreEpoch !== authority.getRestoreEpoch()) return { status: "stale" };
      (options.onRefreshLibrary ?? authority.ports.onRefreshLibrary)?.();
      if (seq !== authority.getLatestSeq() || result.activated === false) {
        const title = result.score.Title?.trim() || "未命名曲谱";
        options.onSavedNotActivated?.(result);
        const notice = options.savedNotActivatedMessage
          ? (typeof options.savedNotActivatedMessage === "function" ? options.savedNotActivatedMessage(result) : options.savedNotActivatedMessage)
          : `《${title}》已存入曲库，但未切换当前曲谱，可在曲库中重新打开（无需重复导入）。`;
        if (seq === authority.getLatestSeq() && result.activated === false) await reconcileNative(seq, undefined, true);
        authority.ports.message(notice);
        return { status: "saved_not_activated", score: result };
      }
      authority.commitOpened(result, reason, recordRecent, options.onCommitted);
      if (options.successMessage) {
        authority.ports.message(typeof options.successMessage === "function" ? options.successMessage(result) : options.successMessage);
      }
      return { status: "activated", score: result };
    } catch (error) {
      if (authority.isRestoring() || startRestoreEpoch !== authority.getRestoreEpoch() || seq !== authority.getLatestSeq()) {
        return { status: "stale" };
      }
      return await reconcileNative(seq, error);
    }
  });
}

export async function executeClearForRestore<T>(
  authority: ActivationAuthority,
  runRestore: (activationSeq: number) => Promise<T>,
  options: ClearForRestoreOptions = {},
): Promise<T | undefined> {
  if (authority.isRestoring()) return undefined;
  authority.setRestoreInFlight(true);
  try {
    if (!options.skipDraftCheck && authority.ports.beforeSwitch) {
      const ok = await authority.ports.beforeSwitch({ current: authority.ports.session.getState().current, reason: "restore" });
      if (!ok) return undefined;
    }
    authority.claimIntent();
    authority.setHasExplicitActivation(true);
    return await authority.trackSwitch(async () => {
      if (!authority.isNativeSeqSynced()) await authority.ensureNativeSeqSynced();
      const seq = authority.nextNativeSeq(true);
      const result = await runRestore(seq);
      authority.bumpRestoreEpoch();
      authority.clearSessionState("restore");
      if (options.allowStartupRestore) {
        authority.setHasExplicitActivation(false);
        authority.setStartupAttempted(false);
      }
      return result;
    });
  } finally {
    authority.setRestoreInFlight(false);
  }
}
