import type {
  AbMode,
  StudioSessionKey,
  TonePresetSpec,
  ToneStudioStartRequest,
} from "@/api/tone-types";
import { clonePreset, isAudioSpecChanged, isDspAssetsChanged, isStage1Changed } from "./tone-service";

let fallbackClientCounter = 0;

function generateClientId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return uuid;
  fallbackClientCounter += 1;
  return `ts-${Date.now()}-${fallbackClientCounter}-${Math.random().toString(36).slice(2, 10)}`;
}

export interface ToneStudioPlaybackState {
  playing: boolean;
  paused: boolean;
  loopLoading: boolean;
  lastError: string | null;
}

export interface ToneStudioSessionPorts {
  startLoop: (request: ToneStudioStartRequest) => Promise<boolean | void>;
  updateDsp: (
    draft: TonePresetSpec,
    assetsChanged: boolean,
    draftVersion: number,
    session?: StudioSessionKey,
  ) => Promise<void>;
  updateStage1: (
    draft: TonePresetSpec,
    draftVersion: number,
    session?: StudioSessionKey,
  ) => Promise<void>;
  setAb: (mode: AbMode, session?: StudioSessionKey) => Promise<boolean | void>;
  setPaused: (paused: boolean, session?: StudioSessionKey) => Promise<boolean | void>;
  stopLoop: (session?: StudioSessionKey) => Promise<void>;
  onStateChange: (state: ToneStudioPlaybackState) => void;
  onError: (err: unknown) => void;
  clientId?: string;
  dspThrottleMs?: number;
  nowMs?: () => number;
  scheduleTimer?: (fn: () => void, ms: number) => number;
  clearTimer?: (id: number) => void;
}

/**
 * Pure, React-free Tone Studio preview controller enforcing:
 * - Unique `clientId` per controller instance + per-controller monotonic `seq` (P1-1 / P1-2 / P2-1):
 *   - Survives WebView reloads cleanly (fresh `clientId` never collides with prior page's `seq`).
 *   - Tracks BOTH `playingSeq` (currently audible) and `pendingSeq` (in-flight switch) so `stop()`
 *     or `dispose()` sends `{ clientId, seq: maxSeq }` cancelling both on the backend, while never
 *     disturbing a newly opened controller instance.
 * - Automatic reconciliation of A/B, EQ, asset, and Stage 1 tweaks made while `startLoop` is loading.
 * - Clean `playing=false / paused=false / loopLoading=false` reset with `lastError` on start failure.
 * - Unified `restartIfActive` / `switchPreset` helpers covering template, loop-range, import, and delete.
 */
export class ToneStudioSession {
  private readonly ports: ToneStudioSessionPorts;
  private readonly clientId: string;
  private readonly schedule: (fn: () => void, ms: number) => number;
  private readonly cancelTimer: (id: number) => void;
  private readonly nowMs: () => number;
  private readonly dspThrottleMs: number;
  private state: ToneStudioPlaybackState = {
    playing: false,
    paused: false,
    loopLoading: false,
    lastError: null,
  };
  private loopSeq = 0;
  private playingSeq: number | null = null;
  private pendingSeq: number | null = null;
  private draftVersion = 0;
  private disposed = false;
  private latestDraft: TonePresetSpec | null = null;
  private latestAb: AbMode = "draft_b";
  private stage1TimerId: number | null = null;
  private dspTimerId: number | null = null;
  private lastDspSentMs = -Infinity;

  constructor(ports: ToneStudioSessionPorts) {
    this.ports = ports;
    this.clientId = ports.clientId ?? generateClientId();
    this.schedule = ports.scheduleTimer ?? ((fn, ms) => globalThis.setTimeout(fn, ms) as unknown as number);
    this.cancelTimer = ports.clearTimer ?? ((id) => globalThis.clearTimeout(id));
    this.nowMs = ports.nowMs ?? (() => performance.now());
    this.dspThrottleMs = ports.dspThrottleMs ?? 45;
  }

  private emit(patch: Partial<ToneStudioPlaybackState>) {
    this.state = { ...this.state, ...patch };
    if (!this.disposed) this.ports.onStateChange(this.state);
  }

  private keyFor(seq: number): StudioSessionKey {
    return { clientId: this.clientId, seq };
  }

  private activeKey(): StudioSessionKey | undefined {
    return this.playingSeq !== null ? this.keyFor(this.playingSeq) : undefined;
  }

  getClientId(): string {
    return this.clientId;
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  getState(): ToneStudioPlaybackState {
    return this.state;
  }

  setLatestDraft(draft: TonePresetSpec | null) {
    this.latestDraft = draft ? clonePreset(draft) : null;
  }

  /** Restarts live preview when active or loading — shared by template & loop-range edits. */
  restartIfActive(buildStartRequest: () => ToneStudioStartRequest | null) {
    if (this.disposed || (!this.state.playing && !this.state.loopLoading)) return;
    const req = buildStartRequest();
    if (req) void this.startLoop(req);
  }

  /**
   * Unified preset transition used by sidebar selection, pack import, save, and preset deletion:
   * cancels pending Stage 1 timers, records the new draft, and restarts preview when active/loading.
   */
  switchPreset(
    preset: TonePresetSpec,
    syncPreview: boolean,
    buildStartRequest: (base: TonePresetSpec, draft: TonePresetSpec) => ToneStudioStartRequest | null,
  ) {
    this.cancelPendingStage1();
    const baseCopy = clonePreset(preset);
    const draftCopy = clonePreset(preset);
    this.latestDraft = clonePreset(draftCopy);
    if (syncPreview) {
      this.restartIfActive(() => buildStartRequest(baseCopy, draftCopy));
    }
  }

  cancelPendingStage1() {
    if (this.stage1TimerId !== null) {
      this.cancelTimer(this.stage1TimerId);
      this.stage1TimerId = null;
    }
    this.cancelPendingDsp();
  }

  private cancelPendingDsp() {
    if (this.dspTimerId !== null) {
      this.cancelTimer(this.dspTimerId);
      this.dspTimerId = null;
    }
  }

  async startLoop(request: ToneStudioStartRequest): Promise<void> {
    if (this.disposed) return;
    this.cancelPendingStage1();
    const seq = ++this.loopSeq;
    const session = this.keyFor(seq);
    this.pendingSeq = seq;
    const startedDraft = clonePreset(request.draft);
    const startedAb: AbMode = request.abMode ?? "draft_b";
    this.latestDraft = clonePreset(request.draft);
    this.latestAb = startedAb;
    this.draftVersion = 0;
    this.emit({ loopLoading: true, lastError: null });
    try {
      const started = await this.ports.startLoop({ ...request, session });
      if (this.disposed) {
        if (started !== false) void this.ports.stopLoop(session).catch(() => undefined);
        return;
      }
      if (this.loopSeq !== seq) return;
      if (started === false) {
        this.pendingSeq = null;
        this.playingSeq = null;
        this.emit({ playing: false, paused: false, loopLoading: false, lastError: null });
        return;
      }
      this.pendingSeq = null;
      this.playingSeq = seq;
      this.emit({ playing: true, paused: false, loopLoading: false, lastError: null });
      if (this.latestAb !== startedAb) {
        void this.ports.setAb(this.latestAb, session).catch(() => undefined);
      }
      if (this.latestDraft && isAudioSpecChanged(startedDraft, this.latestDraft)) {
        const nextDraft = clonePreset(this.latestDraft);
        const version = ++this.draftVersion;
        if (isStage1Changed(startedDraft, nextDraft)) {
          void this.ports.updateStage1(nextDraft, version, session).catch(() => undefined);
        } else {
          void this.ports
            .updateDsp(nextDraft, isDspAssetsChanged(startedDraft, nextDraft), version, session)
            .catch(() => undefined);
        }
      }
    } catch (err) {
      if (!this.disposed && this.loopSeq === seq) {
        const hadPlaying = this.playingSeq !== null;
        this.pendingSeq = null;
        this.playingSeq = null;
        this.emit({ playing: false, paused: false, loopLoading: false, lastError: String(err) });
        if (hadPlaying) void this.ports.stopLoop(session).catch(() => undefined);
        this.ports.onError(err);
      }
    }
  }

  onDraftChanged(prev: TonePresetSpec | null, next: TonePresetSpec) {
    this.latestDraft = clonePreset(next);
    if (this.disposed || this.state.loopLoading || !this.state.playing || !prev) return;
    if (!isAudioSpecChanged(prev, next)) return;
    if (isStage1Changed(prev, next)) {
      this.cancelPendingStage1();
      const seq = this.loopSeq;
      this.stage1TimerId = this.schedule(() => {
        this.stage1TimerId = null;
        if (
          this.disposed ||
          this.loopSeq !== seq ||
          !this.state.playing ||
          this.state.loopLoading ||
          !this.latestDraft
        ) {
          return;
        }
        const version = ++this.draftVersion;
        void this.ports
          .updateStage1(clonePreset(this.latestDraft), version, this.activeKey())
          .catch(() => undefined);
      }, 90);
      return;
    }
    const assetsChanged = isDspAssetsChanged(prev, next);
    if (assetsChanged) {
      this.cancelPendingDsp();
      this.lastDspSentMs = this.nowMs();
      const version = ++this.draftVersion;
      void this.ports.updateDsp(clonePreset(next), true, version, this.activeKey()).catch(() => undefined);
      return;
    }
    const elapsed = this.nowMs() - this.lastDspSentMs;
    if (elapsed >= this.dspThrottleMs) {
      this.cancelPendingDsp();
      this.lastDspSentMs = this.nowMs();
      const version = ++this.draftVersion;
      void this.ports.updateDsp(clonePreset(next), false, version, this.activeKey()).catch(() => undefined);
      return;
    }
    if (this.dspTimerId === null) {
      const seq = this.loopSeq;
      this.dspTimerId = this.schedule(() => {
        this.dspTimerId = null;
        if (this.disposed || this.loopSeq !== seq || !this.state.playing || this.state.loopLoading || !this.latestDraft) return;
        this.lastDspSentMs = this.nowMs();
        const version = ++this.draftVersion;
        void this.ports.updateDsp(clonePreset(this.latestDraft), false, version, this.activeKey()).catch(() => undefined);
      }, Math.max(10, this.dspThrottleMs - elapsed));
    }
  }

  /** Syncs UI state cleanly when another audio source (Backing/TabPreview/Metronome) stops Tone Studio on Rust. */
  handleHostStopped(stopped?: StudioSessionKey | null) {
    if (this.disposed) return;
    if (stopped && (stopped.clientId !== this.clientId || (stopped.seq !== this.playingSeq && stopped.seq !== this.pendingSeq))) {
      return;
    }
    if (!this.state.playing && !this.state.loopLoading) return;
    this.playingSeq = null;
    this.pendingSeq = null;
    this.loopSeq += 1;
    this.draftVersion += 1;
    this.cancelPendingStage1();
    this.emit({ playing: false, paused: false, loopLoading: false, lastError: null });
  }

  setAb(mode: AbMode, buildStartRequest?: () => ToneStudioStartRequest | null) {
    this.latestAb = mode;
    if (this.disposed) return;
    if (!this.state.playing && !this.state.loopLoading) {
      const req = buildStartRequest?.();
      if (req) void this.startLoop({ ...req, abMode: mode });
      return;
    }
    if (this.state.playing && !this.state.loopLoading) {
      const key = this.activeKey();
      const seq = this.playingSeq;
      const wasPaused = this.state.paused;
      if (wasPaused) {
        this.emit({ paused: false });
        void this.ports.setPaused(false, key).catch(() => undefined);
      }
      void this.ports
        .setAb(mode, key)
        .then((applied) => {
          if (applied === false && !this.disposed && this.playingSeq === seq) {
            this.handleHostStopped(key);
            const req = buildStartRequest?.();
            if (req) void this.startLoop({ ...req, abMode: mode });
          }
        })
        .catch((err) => {
          if (!this.disposed) this.ports.onError(err);
        });
    }
  }

  togglePause(buildStartRequest?: () => ToneStudioStartRequest | null) {
    if (this.disposed || !this.state.playing || this.state.loopLoading) return;
    const key = this.activeKey();
    const seq = this.playingSeq;
    const nextPaused = !this.state.paused;
    this.emit({ paused: nextPaused });
    void this.ports
      .setPaused(nextPaused, key)
      .then((applied) => {
        if (applied === false && !this.disposed && this.playingSeq === seq) {
          this.handleHostStopped(key);
          if (!nextPaused) {
            const req = buildStartRequest?.();
            if (req) void this.startLoop(req);
          }
        }
      })
      .catch((err) => {
        if (!this.disposed) this.ports.onError(err);
      });
  }

  stop() {
    const cancelSeq = Math.max(this.playingSeq ?? 0, this.pendingSeq ?? 0);
    this.playingSeq = null;
    this.pendingSeq = null;
    this.loopSeq += 1;
    this.draftVersion += 1;
    this.cancelPendingStage1();
    this.emit({ playing: false, paused: false, loopLoading: false, lastError: null });
    if (cancelSeq > 0) void this.ports.stopLoop(this.keyFor(cancelSeq)).catch(() => undefined);
  }

  dispose() {
    const cancelSeq = Math.max(this.playingSeq ?? 0, this.pendingSeq ?? 0);
    this.playingSeq = null;
    this.pendingSeq = null;
    this.disposed = true;
    this.loopSeq += 1;
    this.draftVersion += 1;
    this.cancelPendingStage1();
    if (cancelSeq > 0) void this.ports.stopLoop(this.keyFor(cancelSeq)).catch(() => undefined);
  }
}

export function createToneStudioSession(ports: ToneStudioSessionPorts): ToneStudioSession {
  return new ToneStudioSession(ports);
}
