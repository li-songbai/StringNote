/**
 * Pure, React-free and WebView-free tuner audio & microphone device lifecycle controller.
 *
 * Guarantees:
 * - Starting a new capture releases any previous stream & AudioContext first.
 * - Cancelling, stopping, or disposing mid-permission / mid-getUserMedia immediately
 *   stops every returned MediaStreamTrack and closes the AudioContext (zero mic leaks).
 * - Disposing closes both capture and reference AudioContexts and removes all
 *   `devicechange` and platform interruption subscriptions.
 */

export interface TunerTrackLike {
  stop(): void;
  addEventListener?(type: "ended", listener: () => void, options?: { once?: boolean }): void;
  removeEventListener?(type: "ended", listener: () => void): void;
}

export interface TunerStreamLike {
  getTracks(): TunerTrackLike[];
  getAudioTracks(): TunerTrackLike[];
}

export interface TunerAnalyserLike {
  fftSize: number;
  getFloatTimeDomainData(array: Float32Array<ArrayBuffer>): void;
}

export interface TunerAudioContextLike<
  TStream extends TunerStreamLike = TunerStreamLike,
  TAnalyser extends TunerAnalyserLike = TunerAnalyserLike,
> {
  readonly state: string;
  readonly sampleRate: number;
  resume(): Promise<void>;
  close(): Promise<void>;
  createAnalyser(): TAnalyser;
  createMediaStreamSource(stream: TStream): { connect(dest: TAnalyser): unknown };
}

export interface TunerInputDevice {
  deviceId: string;
  kind: string;
  label: string;
}

export interface ActiveTunerCapture<
  TStream extends TunerStreamLike = TunerStreamLike,
  TAnalyser extends TunerAnalyserLike = TunerAnalyserLike,
  TCtx extends TunerAudioContextLike<TStream, TAnalyser> = TunerAudioContextLike<TStream, TAnalyser>,
> {
  context: TCtx;
  stream?: TStream;
  analyser?: TAnalyser;
  samples?: Float32Array<ArrayBuffer>;
}

export interface TunerDevicePorts<
  TStream extends TunerStreamLike = TunerStreamLike,
  TAnalyser extends TunerAnalyserLike = TunerAnalyserLike,
  TCtx extends TunerAudioContextLike<TStream, TAnalyser> = TunerAudioContextLike<TStream, TAnalyser>,
> {
  createAudioContext: () => TCtx;
  hasMediaDevices: () => boolean;
  enumerateDevices: () => Promise<TunerInputDevice[]>;
  getUserMedia: (deviceId?: string) => Promise<TStream>;
  requestMicrophonePermission: () => Promise<boolean>;
  stopCompetingAudition: () => void;
  subscribeDeviceChange?: (listener: () => void) => () => void;
  subscribeInterruption?: (listener: () => void) => () => void;
}

export type TunerStartResult<
  TStream extends TunerStreamLike = TunerStreamLike,
  TAnalyser extends TunerAnalyserLike = TunerAnalyserLike,
  TCtx extends TunerAudioContextLike<TStream, TAnalyser> = TunerAudioContextLike<TStream, TAnalyser>,
> =
  | { status: "listening"; capture: ActiveTunerCapture<TStream, TAnalyser, TCtx>; devices: TunerInputDevice[] }
  | { status: "unavailable" }
  | { status: "permission_denied" }
  | { status: "cancelled" }
  | { status: "error"; error: unknown; systemGranted: boolean };

function releaseCapture(capture: { context: { readonly state: string; close(): Promise<void> }; stream?: TunerStreamLike }) {
  try {
    capture.stream?.getTracks().forEach((track) => {
      try { track.stop(); } catch { /* ignore */ }
    });
  } catch { /* ignore */ }
  if (capture.context.state !== "closed") {
    void capture.context.close().catch(() => {});
  }
}

export function createTunerDeviceController<
  TStream extends TunerStreamLike = TunerStreamLike,
  TAnalyser extends TunerAnalyserLike = TunerAnalyserLike,
  TCtx extends TunerAudioContextLike<TStream, TAnalyser> = TunerAudioContextLike<TStream, TAnalyser>,
>(ports: TunerDevicePorts<TStream, TAnalyser, TCtx>) {
  let activeCapture: ActiveTunerCapture<TStream, TAnalyser, TCtx> | null = null;
  let referenceContext: TCtx | null = null;
  let sessionToken = 0;
  let disposed = false;
  let unsubDeviceChange: (() => void) | undefined;
  let unsubInterruption: (() => void) | undefined;

  function stopCapture(): boolean {
    sessionToken += 1;
    const current = activeCapture;
    activeCapture = null;
    if (!current) return false;
    releaseCapture(current);
    return true;
  }

  function closeReferenceTone(): boolean {
    const tone = referenceContext;
    referenceContext = null;
    if (!tone) return false;
    if (tone.state !== "closed") {
      void tone.close().catch(() => {});
    }
    return true;
  }

  function replaceReferenceContext(next: TCtx): TCtx {
    closeReferenceTone();
    referenceContext = next;
    return next;
  }

  async function listAudioInputs(): Promise<TunerInputDevice[]> {
    try {
      const items = await ports.enumerateDevices();
      return items.filter((item) => item.kind === "audioinput" && Boolean(item.deviceId));
    } catch {
      return [];
    }
  }

  function attachSubscriptions(handlers: {
    onDevices: (inputs: TunerInputDevice[]) => void;
    onInterrupted: () => void;
  }): () => void {
    detachSubscriptions();
    let mounted = true;
    const refresh = () => {
      void listAudioInputs().then((inputs) => {
        if (mounted && !disposed) handlers.onDevices(inputs);
      });
    };
    refresh();
    unsubDeviceChange = ports.subscribeDeviceChange?.(refresh);
    unsubInterruption = ports.subscribeInterruption?.(() => {
      stopCapture();
      closeReferenceTone();
      if (mounted && !disposed) handlers.onInterrupted();
    });
    return () => {
      mounted = false;
      detachSubscriptions();
    };
  }

  function detachSubscriptions() {
    unsubDeviceChange?.();
    unsubDeviceChange = undefined;
    unsubInterruption?.();
    unsubInterruption = undefined;
  }

  async function start(
    selectedDeviceId: string,
    onTrackEnded?: () => void,
  ): Promise<TunerStartResult<TStream, TAnalyser, TCtx>> {
    if (disposed) return { status: "cancelled" };
    if (!ports.hasMediaDevices()) return { status: "unavailable" };

    stopCapture();
    ports.stopCompetingAudition();

    const token = ++sessionToken;
    let next: ActiveTunerCapture<TStream, TAnalyser, TCtx> | undefined;
    let systemGranted = false;

    try {
      next = { context: ports.createAudioContext() };
      activeCapture = next;
      void next.context.resume().catch(() => {});

      const granted = await ports.requestMicrophonePermission();
      if (disposed || token !== sessionToken || activeCapture !== next) {
        releaseCapture(next);
        return { status: "cancelled" };
      }
      if (!granted) {
        stopCapture();
        return { status: "permission_denied" };
      }
      systemGranted = true;

      const stream = await ports.getUserMedia(selectedDeviceId || undefined);
      next.stream = stream;
      if (disposed || token !== sessionToken || activeCapture !== next) {
        releaseCapture(next);
        return { status: "cancelled" };
      }

      await next.context.resume();
      if (disposed || token !== sessionToken || activeCapture !== next) {
        releaseCapture(next);
        return { status: "cancelled" };
      }

      const analyser = next.context.createAnalyser();
      analyser.fftSize = next.context.sampleRate > 48_000 ? 16_384 : 8192;
      next.context.createMediaStreamSource(stream).connect(analyser);
      next.analyser = analyser;
      next.samples = new Float32Array(analyser.fftSize);

      for (const track of stream.getAudioTracks()) {
        track.addEventListener?.("ended", () => {
          if (disposed || activeCapture !== next) return;
          stopCapture();
          onTrackEnded?.();
        }, { once: true });
      }

      const devices = await listAudioInputs();
      if (disposed || token !== sessionToken || activeCapture !== next) {
        releaseCapture(next);
        return { status: "cancelled" };
      }
      return { status: "listening", capture: next, devices };
    } catch (error) {
      if (next && (disposed || token !== sessionToken || activeCapture !== next)) {
        releaseCapture(next);
        return { status: "cancelled" };
      }
      stopCapture();
      return { status: "error", error, systemGranted };
    }
  }

  function dispose() {
    disposed = true;
    detachSubscriptions();
    stopCapture();
    closeReferenceTone();
  }

  return {
    get activeCapture() { return activeCapture; },
    get referenceContext() { return referenceContext; },
    get disposed() { return disposed; },
    start,
    stop: stopCapture,
    closeReferenceTone,
    replaceReferenceContext,
    listAudioInputs,
    attachSubscriptions,
    dispose,
  };
}

export type TunerDeviceController<
  TStream extends TunerStreamLike = TunerStreamLike,
  TAnalyser extends TunerAnalyserLike = TunerAnalyserLike,
  TCtx extends TunerAudioContextLike<TStream, TAnalyser> = TunerAudioContextLike<TStream, TAnalyser>,
> = ReturnType<typeof createTunerDeviceController<TStream, TAnalyser, TCtx>>;
