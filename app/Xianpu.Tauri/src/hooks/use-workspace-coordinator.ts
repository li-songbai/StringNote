import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  activePlaybackScoreCommand,
  deleteLibraryScoreCommand,
  openLibraryScoreCommand,
} from "@/api/score-commands";
import { createResourceCoordinator, type ScopedRunResult } from "@/services/concurrency";
import { createScoreActivation, type ActivationReason } from "@/services/score-activation";
import { scoreSession } from "@/services/score-session";
import type { OpenScore } from "@/session";

export interface ActivationPorts {
  beforeSwitch: (ctx: { current: OpenScore | null; targetId?: string; reason: ActivationReason }) => Promise<boolean>;
  onCommitted: (opened: OpenScore, ctx: { reason: ActivationReason; recordRecent: boolean }) => void;
  onCleared: () => void;
  onRefreshLibrary: () => void;
  message: (text: string, error?: boolean) => void;
}

export function useWorkspaceCoordinator(message: (text: string, error?: boolean) => void) {
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const resourceCoordinator = useMemo(() => createResourceCoordinator({
    onExclusiveChange: (locked) => { busyRef.current = locked; setBusy(locked); },
  }), []);

  const writesPaused = useCallback(() => {
    if (!scoreSession.getState().writePaused) return false;
    message("请先在设置中核对曲库状态。", true);
    return true;
  }, [message]);

  const perform = useCallback(async <T,>(
    action: () => Promise<T>,
    intent?: "reconcile-restore" | "stop-preview",
  ): Promise<T | undefined> => {
    if (!intent && writesPaused()) return undefined;
    const result = await resourceCoordinator.runExclusive("workspace-action", async () => {
      try { return await action(); }
      catch (error) { message(String(error), true); return undefined; }
    });
    return result.ran ? result.value : undefined;
  }, [message, resourceCoordinator, writesPaused]);

  const runExclusive = useCallback(async <T,>(
    action: () => Promise<T>,
  ): Promise<{ ran: false } | { ran: true; value: T }> => {
    if (writesPaused()) return { ran: false };
    const result = await resourceCoordinator.runExclusive("workspace-exclusive", action);
    return result.ran ? { ran: true, value: result.value } : { ran: false };
  }, [resourceCoordinator, writesPaused]);

  const runScoped = useCallback(async <T,>(
    resourceKey: string,
    action: () => Promise<T>,
  ): Promise<ScopedRunResult<T>> => {
    if (writesPaused()) return { ran: false, reason: "exclusive" };
    return resourceCoordinator.runScoped(resourceKey, action);
  }, [resourceCoordinator, writesPaused]);

  const activationPortsRef = useRef<ActivationPorts>({
    beforeSwitch: async () => true, onCommitted: () => {}, onCleared: () => {}, onRefreshLibrary: () => {}, message: () => {},
  });

  const scoreActivation = useMemo(() => createScoreActivation({
    session: scoreSession,
    openLibraryScore: (id, seq) => openLibraryScoreCommand(id, seq),
    deleteLibraryScore: (id, revision) => deleteLibraryScoreCommand(id, revision),
    getActiveScore: () => activePlaybackScoreCommand(),
    beforeSwitch: (ctx) => activationPortsRef.current.beforeSwitch(ctx),
    onCommitted: (opened, ctx) => activationPortsRef.current.onCommitted(opened, ctx),
    onCleared: () => activationPortsRef.current.onCleared(),
    onRefreshLibrary: () => activationPortsRef.current.onRefreshLibrary(),
    message: (text, error) => activationPortsRef.current.message(text, error),
  }), []);

  const isSwitchingScore = useSyncExternalStore(scoreActivation.subscribe, scoreActivation.isSwitching, () => false);
  return { busy, busyRef, resourceCoordinator, perform, runExclusive, runScoped, activationPortsRef, scoreActivation, isSwitchingScore };
}
