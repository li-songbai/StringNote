import type { OpenScore } from "../api/score-types";
import {
  ACTIVATION_ALLOWED_TRANSITIONS,
  type ActivateImportedOptions,
  type ActivationAuthority,
  type ActivationOutcome,
  type ActivationReason,
  type ClearForRestoreOptions,
  type DeleteOutcome,
  type DeleteScoreOptions,
  type LibraryRestoreOutcome,
  type NativeRestoreCommitPayload,
  type NativeSeqSyncResult,
  type OpenScoreOptions,
  type RefreshActiveOptions,
  type RefreshOutcome,
  type RestoreAuxiliaryTask,
  type RestoreRefreshFailure,
  type RestoreStartupOptions,
  type RunLibraryRestoreOptions,
  type ScoreActivationPorts,
} from "./activation/types";
import {
  executeActivateImported,
  executeClearForRestore,
  executeOpenScore,
  executeRestoreStartup,
} from "./activation/open-flows";
import {
  executeDeleteScore,
  executeReconcileNative,
  executeRefreshActiveScore,
} from "./activation/reconcile-and-delete";
import { executeLibraryRestore } from "./activation/restore-stages";

export {
  ACTIVATION_ALLOWED_TRANSITIONS,
  type ActivateImportedOptions,
  type ActivationOutcome,
  type ActivationReason,
  type ClearForRestoreOptions,
  type DeleteOutcome,
  type DeleteScoreOptions,
  type LibraryRestoreOutcome,
  type NativeRestoreCommitPayload,
  type OpenScoreOptions,
  type RefreshActiveOptions,
  type RefreshOutcome,
  type RestoreAuxiliaryTask,
  type RestoreRefreshFailure,
  type RestoreStartupOptions,
  type RunLibraryRestoreOptions,
  type ScoreActivationPorts,
};

const MAX_NATIVE_SYNC_ATTEMPTS = 2;

interface AuthorityMutableState {
  intentCounter: number;
  latestCommittedIntent: number;
  nativeSeq: number;
  latestSeq: number;
  nativeSeqSynced: boolean;
  nativeSeqSyncPromise: Promise<NativeSeqSyncResult> | null;
  hasExplicitActivation: boolean;
  startupAttempted: boolean;
  startupInFlight: boolean;
  restoreInFlight: boolean;
  restoreEpoch: number;
  inFlightSwitches: number;
}

function buildNativeSeqHelpers(ports: ScoreActivationPorts, s: AuthorityMutableState) {
  const adoptNativeSeqFloor = (floor: unknown) => {
    if (typeof floor !== "number" || !Number.isFinite(floor) || floor <= 0) return;
    const normalized = Math.floor(floor);
    if (normalized > s.nativeSeq) s.nativeSeq = normalized;
  };
  const syncNativeSeqOnce = async (): Promise<NativeSeqSyncResult> => {
    try {
      const snapshot = await ports.getActiveScore();
      adoptNativeSeqFloor(snapshot?.activationSeq);
      s.nativeSeqSynced = true;
      return { synced: true };
    } catch (error) {
      return { synced: false, error };
    }
  };
  const ensureNativeSeqSynced = async (maxAttempts = MAX_NATIVE_SYNC_ATTEMPTS): Promise<NativeSeqSyncResult> => {
    if (s.nativeSeqSynced) return { synced: true };
    if (!s.nativeSeqSyncPromise) {
      s.nativeSeqSyncPromise = (async (): Promise<NativeSeqSyncResult> => {
        let lastError: unknown;
        try {
          for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
            const res = await syncNativeSeqOnce();
            if (res.synced) return res;
            lastError = res.error;
          }
          return { synced: false, error: lastError };
        } finally {
          s.nativeSeqSyncPromise = null;
        }
      })();
    }
    return await s.nativeSeqSyncPromise;
  };
  return { adoptNativeSeqFloor, syncNativeSeqOnce, ensureNativeSeqSynced };
}

function createAuthorityCore(ports: ScoreActivationPorts, emitSwitching: () => void) {
  const s: AuthorityMutableState = {
    intentCounter: 0, latestCommittedIntent: 0, nativeSeq: 0, latestSeq: 0,
    nativeSeqSynced: false, nativeSeqSyncPromise: null, hasExplicitActivation: false,
    startupAttempted: false, startupInFlight: false, restoreInFlight: false,
    restoreEpoch: 0, inFlightSwitches: 0,
  };
  const seqHelpers = buildNativeSeqHelpers(ports, s);
  const authority: ActivationAuthority = {
    ports,
    ...seqHelpers,
    isRestoring: () => s.restoreInFlight || ports.session.getState().writePaused,
    setRestoreInFlight: (value) => { s.restoreInFlight = value; },
    getRestoreEpoch: () => s.restoreEpoch,
    bumpRestoreEpoch: () => ++s.restoreEpoch,
    getLatestSeq: () => s.latestSeq,
    getNativeSeq: () => s.nativeSeq,
    isNativeSeqSynced: () => s.nativeSeqSynced,
    setNativeSeqSynced: (value) => { s.nativeSeqSynced = value; },
    nextNativeSeq: (explicit) => {
      s.nativeSeq += 1;
      s.latestSeq = s.nativeSeq;
      if (explicit) s.hasExplicitActivation = true;
      return s.nativeSeq;
    },
    getLatestCommittedIntent: () => s.latestCommittedIntent,
    claimIntent: () => { s.latestCommittedIntent = ++s.intentCounter; return s.latestCommittedIntent; },
    nextIntentToken: () => ++s.intentCounter,
    hasExplicitActivation: () => s.hasExplicitActivation,
    setHasExplicitActivation: (value) => { s.hasExplicitActivation = value; },
    isStartupAttempted: () => s.startupAttempted,
    setStartupAttempted: (value) => { s.startupAttempted = value; },
    isStartupInFlight: () => s.startupInFlight,
    setStartupInFlight: (value) => { s.startupInFlight = value; },
    trackSwitch: <T>(task: () => Promise<T>) => {
      s.inFlightSwitches += 1; emitSwitching();
      return task().finally(() => { s.inFlightSwitches -= 1; emitSwitching(); });
    },
    clearSessionState: (reason) => { ports.session.clear(); ports.onCleared?.({ reason }); },
    commitOpened: (opened, reason, recordRecent, onCommitted) => {
      if (!opened || typeof opened.id !== "string" || !opened.score) throw new Error("曲谱回包无效，无法加载到界面。");
      ports.onValidateCommit?.(opened, { reason });
      ports.session.open(opened);
      ports.onCommitted?.(opened, { reason, recordRecent });
      onCommitted?.(opened);
    },
    runDraftCheck: async (reason, targetId, skipDraftCheck = false) => {
      const token = ++s.intentCounter;
      if (!skipDraftCheck && ports.beforeSwitch) {
        const ok = await ports.beforeSwitch({ current: ports.session.getState().current, targetId, reason });
        if (!ok) return { ok: false, cancelled: true };
      }
      if (token < s.latestCommittedIntent) return { ok: false, cancelled: false };
      s.latestCommittedIntent = token;
      return { ok: true, token };
    },
  };
  return { authority, isSwitching: () => s.inFlightSwitches > 0 };
}

export function createScoreActivation(ports: ScoreActivationPorts) {
  const listeners = new Set<() => void>();
  const emitSwitching = () => { for (const listener of listeners) listener(); };
  const { authority, isSwitching } = createAuthorityCore(ports, emitSwitching);

  const reconcileNative = (expectedSeq: number | null, originalError?: unknown, silentError = false) =>
    executeReconcileNative(authority, expectedSeq, originalError, silentError);
  const openScore = (id: string, options?: OpenScoreOptions) =>
    executeOpenScore(authority, reconcileNative, id, options);

  return {
    openScore,
    restoreStartup: (candidates: string[], options?: RestoreStartupOptions) =>
      executeRestoreStartup(authority, reconcileNative, candidates, options),
    activateImported: (runImport: (activationSeq: number) => Promise<OpenScore | null>, options?: ActivateImportedOptions) =>
      executeActivateImported(authority, reconcileNative, runImport, options),
    deleteScore: (target: { id: string; revision: number; title?: string }, options: DeleteScoreOptions) =>
      executeDeleteScore(authority, openScore, target, options),
    clearForRestore: <T>(runRestore: (activationSeq: number) => Promise<T>, options?: ClearForRestoreOptions) =>
      executeClearForRestore(authority, runRestore, options),
    runLibraryRestore: <T extends NativeRestoreCommitPayload>(options: RunLibraryRestoreOptions<T>) =>
      executeLibraryRestore(authority, options),
    refreshActiveScore: (base: OpenScore, runRefresh: (activationSeq: number) => Promise<OpenScore>, options?: RefreshActiveOptions) =>
      executeRefreshActiveScore(authority, base, runRefresh, options),
    reconcileWithNative: async (): Promise<ActivationOutcome> =>
      authority.isRestoring() ? { status: "stale" } : reconcileNative(null),
    markExplicitActivation: () => authority.setHasExplicitActivation(true),
    resetStartupRestore: () => {
      authority.setHasExplicitActivation(false);
      authority.setStartupAttempted(false);
    },
    isRestoring: authority.isRestoring,
    isSwitching,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export type ScoreActivation = ReturnType<typeof createScoreActivation>;
