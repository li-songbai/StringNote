/**
 * Scoped concurrency & stale-discarding query primitives for the workspace.
 *
 * Separates three concurrency classes so read-only queries and background
 * per-song metadata edits never lock unrelated panels or interrupt active playback:
 * 1. Read-only queries (`createLatestQuery`): local loading state + monotonic
 *    sequence discarding stale out-of-order responses.
 * 2. Scoped resource writes (`runScoped`): protects a specific resource key
 *    (e.g. `song-meta:<id>`) against concurrent writes to that same resource
 *    and against exclusive library-wide maintenance, without raising global busy.
 * 3. Exclusive library-wide barriers (`runExclusive`): reserved for restore,
 *    migration, directory scheduling, media cleanup, desktop exit, and
 *    exclusive score I/O transactions; always restores interactive state on
 *    failure or cancellation.
 */

export type LatestQueryResult<T> =
  | { stale: true }
  | { stale: false; ok: true; value: T }
  | { stale: false; ok: false; error: unknown };

export interface LatestQuery<T> {
  run: (task: () => Promise<T>) => Promise<LatestQueryResult<T>>;
  cancel: () => void;
  isLoading: () => boolean;
}

export function createLatestQuery<T>(
  onLoadingChange?: (loading: boolean) => void,
): LatestQuery<T> {
  let latestSeq = 0;
  let loading = false;

  const setLoading = (next: boolean) => {
    if (loading === next) return;
    loading = next;
    onLoadingChange?.(next);
  };

  return {
    async run(task: () => Promise<T>): Promise<LatestQueryResult<T>> {
      const seq = ++latestSeq;
      setLoading(true);
      try {
        const value = await task();
        if (seq !== latestSeq) return { stale: true };
        setLoading(false);
        return { stale: false, ok: true, value };
      } catch (error) {
        if (seq !== latestSeq) return { stale: true };
        setLoading(false);
        return { stale: false, ok: false, error };
      }
    },
    cancel() {
      latestSeq += 1;
      setLoading(false);
    },
    isLoading() {
      return loading;
    },
  };
}

export type ScopedRunResult<T> =
  | { ran: false; reason: "exclusive" | "resource-busy" }
  | { ran: true; value: T };

export type ExclusiveRunResult<T> =
  | { ran: false; reason: "exclusive" }
  | { ran: true; value: T };

export interface ResourceCoordinator {
  isExclusiveLocked: () => boolean;
  isResourceLocked: (resourceKey: string) => boolean;
  activeScopedCount: () => number;
  activeExclusiveReason: () => string | null;
  runScoped: <T>(resourceKey: string, action: () => Promise<T>) => Promise<ScopedRunResult<T>>;
  runExclusive: <T>(reason: string, action: () => Promise<T>) => Promise<ExclusiveRunResult<T>>;
}

export function createResourceCoordinator(options?: {
  onExclusiveChange?: (locked: boolean, reason: string | null) => void;
}): ResourceCoordinator {
  let exclusiveReason: string | null = null;
  const scopedLocks = new Map<string, Promise<unknown>>();

  const setExclusive = (reason: string | null) => {
    exclusiveReason = reason;
    options?.onExclusiveChange?.(reason !== null, reason);
  };

  return {
    isExclusiveLocked: () => exclusiveReason !== null,
    isResourceLocked: (resourceKey: string) => scopedLocks.has(resourceKey),
    activeScopedCount: () => scopedLocks.size,
    activeExclusiveReason: () => exclusiveReason,

    async runScoped<T>(
      resourceKey: string,
      action: () => Promise<T>,
    ): Promise<ScopedRunResult<T>> {
      if (exclusiveReason !== null) {
        return { ran: false, reason: "exclusive" };
      }
      if (scopedLocks.has(resourceKey)) {
        return { ran: false, reason: "resource-busy" };
      }
      let resolveDone!: () => void;
      const done = new Promise<void>((resolve) => {
        resolveDone = resolve;
      });
      scopedLocks.set(resourceKey, done);
      try {
        return { ran: true, value: await action() };
      } finally {
        scopedLocks.delete(resourceKey);
        resolveDone();
      }
    },

    async runExclusive<T>(
      reason: string,
      action: () => Promise<T>,
    ): Promise<ExclusiveRunResult<T>> {
      if (exclusiveReason !== null) {
        return { ran: false, reason: "exclusive" };
      }
      setExclusive(reason);
      try {
        // Drain already-started scoped writes before entering an exclusive library/exit barrier.
        if (scopedLocks.size > 0) {
          await Promise.allSettled([...scopedLocks.values()]);
        }
        return { ran: true, value: await action() };
      } finally {
        setExclusive(null);
      }
    },
  };
}
