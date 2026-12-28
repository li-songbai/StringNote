/**
 * Pure, React-free and WebView-free LAN transfer receiver session controller.
 *
 * Guarantees:
 * - Serializes native `lan_start` / `lan_stop` transitions so an older stop
 *   cannot race ahead of its own in-flight start.
 * - Cancelling, hiding, or disposing mid-`acquireMulticast` or mid-`lan_start`
 *   immediately releases the newly acquired multicast lock, stops the native
 *   receiver if it started, and revokes any temporary QR ObjectURL.
 */

export interface LanInviteSession {
  invite: string;
  device_id: string;
  bind_ip?: string;
  discovery_available?: boolean;
}

export type ReleaseMulticastLock = () => Promise<void>;

export interface LanSessionPorts {
  lanStart: (bindIp: string) => Promise<LanInviteSession>;
  lanStop: () => Promise<void>;
  acquireMulticast?: () => Promise<ReleaseMulticastLock | undefined>;
  revokeObjectUrl?: (url: string) => void;
  /** Optional cross-mount serializer so a reopened sheet's start waits for an old sheet's stop. */
  serialize?: <T>(action: () => Promise<T>) => Promise<T>;
}

export function createLanReceiverSessionController(ports: LanSessionPorts) {
  let localQueue: Promise<void> = Promise.resolve();
  let wantsReceiver = false;
  let generation = 0;
  let multicastRelease: ReleaseMulticastLock | undefined;
  let activeObjectUrl: string | undefined;

  function enqueue<T>(action: () => Promise<T>): Promise<T> {
    if (ports.serialize) return ports.serialize(action);
    const next = localQueue.then(action);
    localQueue = next.then(() => undefined, () => undefined);
    return next;
  }

  function revokeTrackedUrl() {
    const url = activeObjectUrl;
    activeObjectUrl = undefined;
    if (url) {
      try { ports.revokeObjectUrl?.(url); } catch { /* ignore */ }
    }
  }

  function trackQrObjectUrl(url: string | undefined) {
    revokeTrackedUrl();
    activeObjectUrl = url;
  }

  async function releaseMulticast() {
    const release = multicastRelease;
    multicastRelease = undefined;
    if (release) {
      await release().catch(() => {});
    }
  }

  async function stopNativeInternal() {
    try {
      await ports.lanStop();
    } finally {
      await releaseMulticast();
    }
  }

  function nextGeneration(): number {
    generation += 1;
    return generation;
  }

  async function start(
    bindIp: string,
    expectedGeneration: number,
  ): Promise<{ status: "started"; session: LanInviteSession } | { status: "cancelled" }> {
    wantsReceiver = true;
    const session = await enqueue(async () => {
      if (!wantsReceiver || expectedGeneration !== generation) return undefined;
      if (ports.acquireMulticast) {
        const lease = await ports.acquireMulticast();
        if (!wantsReceiver || expectedGeneration !== generation) {
          // Crucial cleanup: if user cancelled while multicast lock was being acquired,
          // release the newly obtained lock immediately so Android doesn't leak it.
          await lease?.().catch(() => {});
          return undefined;
        }
        multicastRelease = lease;
      }
      if (!wantsReceiver || expectedGeneration !== generation) {
        await releaseMulticast();
        return undefined;
      }
      const started = await ports.lanStart(bindIp);
      if (!wantsReceiver || expectedGeneration !== generation) {
        await stopNativeInternal().catch(() => {});
        return undefined;
      }
      return started;
    });
    if (!session || expectedGeneration !== generation || !wantsReceiver) {
      return { status: "cancelled" };
    }
    return { status: "started", session };
  }

  async function stop(options: { restoreFlagOnError?: boolean } = {}): Promise<boolean> {
    revokeTrackedUrl();
    if (!wantsReceiver) {
      await releaseMulticast();
      return false;
    }
    wantsReceiver = false;
    generation += 1;
    try {
      await enqueue(stopNativeInternal);
      return true;
    } catch (error) {
      if (options.restoreFlagOnError) wantsReceiver = true;
      throw error;
    }
  }

  function cancelAndCleanup() {
    revokeTrackedUrl();
    const hadSession = wantsReceiver || Boolean(multicastRelease);
    wantsReceiver = false;
    generation += 1;
    if (hadSession) {
      void enqueue(stopNativeInternal).catch(() => {});
    }
  }

  return {
    get wantsReceiver() { return wantsReceiver; },
    get generation() { return generation; },
    get hasMulticastLease() { return Boolean(multicastRelease); },
    get trackedQrUrl() { return activeObjectUrl; },
    nextGeneration,
    trackQrObjectUrl,
    revokeTrackedUrl,
    start,
    stop,
    cancelAndCleanup,
  };
}

export type LanReceiverSessionController = ReturnType<typeof createLanReceiverSessionController>;
