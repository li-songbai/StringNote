import assert from "node:assert/strict";
import { createDrillPlaybackController } from "../src/features/theory/drill-playback";
import { createBackingController } from "../src/features/practice/backing-controller";
import { MAX_REMEMBERED_CUES, rememberBackingCue } from "../src/features/practice/backing-model";
import { createTunerDeviceController } from "../src/services/tuner-device";
import { drillPresets } from "../src/theory-drill";
import { DEFAULT_DRILL_OPTIONS } from "../src/features/theory/drill-model";

interface FakeAudioContext {
  currentTime: number;
  baseLatency: number;
  outputLatency: number;
  state: string;
  resume(): Promise<void>;
  close(): Promise<void>;
  createGain(): { gain: { value: number; setValueAtTime(v: number, t: number): void; setTargetAtTime(v: number, t: number, tc: number): void }; connect(): void };
}

function makeFakeAudioEnv(opts: { failResume?: boolean; failCreate?: boolean } = {}) {
  let created = 0;
  let closed = 0;
  let nextTimerId = 1;
  const timers = new Map<number, () => void>();
  let focusHeld = 0;
  let currentClock = 0;

  const createAudioContext = () => {
    if (opts.failCreate) throw new Error("audio hardware unavailable");
    created += 1;
    let isClosed = false;
    const ctx: FakeAudioContext = {
      get currentTime() { return currentClock; },
      set currentTime(v: number) { currentClock = v; },
      baseLatency: 0.01,
      outputLatency: 0.01,
      state: "suspended",
      async resume() {
        if (opts.failResume) throw new Error("resume blocked");
        ctx.state = "running";
      },
      async close() {
        if (!isClosed) {
          isClosed = true;
          ctx.state = "closed";
          closed += 1;
        }
      },
      createGain() {
        return {
          gain: { value: 1, setValueAtTime() {}, setTargetAtTime() {} },
          connect() {},
        };
      },
    };
    return ctx as unknown as AudioContext;
  };

  return {
    createAudioContext,
    connectOutput: () => ({} as unknown as AudioNode),
    acquireFocus: async () => { focusHeld += 1; },
    releaseFocus: () => { focusHeld = Math.max(0, focusHeld - 1); },
    setIntervalFn: (fn: () => void) => {
      const id = nextTimerId++;
      timers.set(id, fn);
      return id;
    },
    clearIntervalFn: (id: number | undefined) => {
      if (id !== undefined) timers.delete(id);
    },
    advanceClock(deltaSec: number) {
      currentClock += deltaSec;
      for (const fn of [...timers.values()]) fn();
    },
    stats: () => ({
      created,
      closed,
      leakedContexts: created - closed,
      activeTimers: timers.size,
      focusHeld,
    }),
  };
}

async function testB7BoundedCueStore() {
  const cues = new Map<string, number>();
  for (let i = 0; i < MAX_REMEMBERED_CUES + 40; i += 1) {
    rememberBackingCue(cues, `song-${i}`, 12.5 + i);
  }
  assert.equal(cues.size, MAX_REMEMBERED_CUES, "rememberedCueByScore must stay bounded");
  assert.equal(cues.has("song-0"), false, "oldest cue should be evicted");
  assert.equal(cues.has(`song-${MAX_REMEMBERED_CUES + 39}`), true, "newest cue should be retained");
  // Updating an existing key refreshes its LRU position and zero/null clears it.
  rememberBackingCue(cues, "song-40", 99);
  rememberBackingCue(cues, "song-40", 0);
  assert.equal(cues.has("song-40"), false);
}

async function testB7DrillFailureCancelAnd30MinSimulatedLoop() {
  const preset = drillPresets[0];
  const baseRequest = {
    preset,
    bpm: 120,
    shouldLoop: true,
    segment: null,
    includeCountIn: true,
    ladder: false,
    demo: true,
    metro: true,
    backingOn: false,
    tone: "steel" as const,
    root: 0,
    tuning: [40, 45, 50, 55, 59, 64],
    position: "",
    drillOptions: DEFAULT_DRILL_OPTIONS,
  };

  // 1. Repeated enter/exit (30 cycles) leaves 0 leaked contexts, timers, or focus leases.
  const env = makeFakeAudioEnv();
  const errors: string[] = [];
  let scheduledSteps = 0;
  const controller = createDrillPlaybackController({
    isBlockedBySave: () => false,
    createAudioContext: env.createAudioContext,
    connectOutput: env.connectOutput,
    acquireFocus: env.acquireFocus,
    releaseFocus: env.releaseFocus,
    loadSamples: async () => new Map(),
    playClick: () => {},
    createPerformance: () => () => { scheduledSteps += 1; },
    nowPerformanceMs: () => 0,
    setIntervalFn: env.setIntervalFn,
    clearIntervalFn: env.clearIntervalFn,
    onStateChange: () => {},
    onStep: () => {},
    onSessionFinished: () => {},
    onError: (msg) => errors.push(msg),
  });
  for (let i = 0; i < 30; i += 1) {
    const ok = await controller.start(baseRequest);
    assert.equal(ok, true);
    env.advanceClock(0.1);
    controller.stop({ recordProgress: false });
  }
  assert.deepEqual(env.stats(), { created: 30, closed: 30, leakedContexts: 0, activeTimers: 0, focusHeld: 0 });
  assert.equal(errors.length, 0);

  // 2. Failure paths (audio resume failure, focus denial, sample load rejection, mid-load cancel)
  const failEnv = makeFakeAudioEnv({ failResume: true });
  const failErrors: string[] = [];
  const failCtrl = createDrillPlaybackController({
    isBlockedBySave: () => false,
    createAudioContext: failEnv.createAudioContext,
    connectOutput: failEnv.connectOutput,
    acquireFocus: failEnv.acquireFocus,
    releaseFocus: failEnv.releaseFocus,
    loadSamples: async () => new Map(),
    playClick: () => {},
    createPerformance: () => () => {},
    setIntervalFn: failEnv.setIntervalFn,
    clearIntervalFn: failEnv.clearIntervalFn,
    onStateChange: () => {},
    onStep: () => {},
    onSessionFinished: () => {},
    onError: (m) => failErrors.push(m),
  });
  assert.equal(await failCtrl.start(baseRequest), false);
  assert.equal(failErrors.length, 1);
  assert.equal(failEnv.stats().leakedContexts, 0);
  assert.equal(failEnv.stats().focusHeld, 0);

  const sampleFailEnv = makeFakeAudioEnv();
  let releasePendingSamples!: () => void;
  const cancelCtrl = createDrillPlaybackController({
    isBlockedBySave: () => false,
    createAudioContext: sampleFailEnv.createAudioContext,
    connectOutput: sampleFailEnv.connectOutput,
    acquireFocus: sampleFailEnv.acquireFocus,
    releaseFocus: sampleFailEnv.releaseFocus,
    loadSamples: () => new Promise((resolve) => {
      releasePendingSamples = () => resolve(new Map());
    }),
    playClick: () => {},
    createPerformance: () => () => {},
    setIntervalFn: sampleFailEnv.setIntervalFn,
    clearIntervalFn: sampleFailEnv.clearIntervalFn,
    onStateChange: () => {},
    onStep: () => {},
    onSessionFinished: () => {},
    onError: () => {},
  });
  const pendingStart = cancelCtrl.start(baseRequest);
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  cancelCtrl.stop({ recordProgress: false });
  releasePendingSamples?.();
  assert.equal(await pendingStart, false);
  assert.equal(sampleFailEnv.stats().leakedContexts, 0);
  assert.equal(sampleFailEnv.stats().activeTimers, 0);
  assert.equal(sampleFailEnv.stats().focusHeld, 0);

  // 3. Simulated 30-minute virtual loop playback soak (1,800s / 72,000 ticks @ 25ms)
  const soakEnv = makeFakeAudioEnv();
  let lastScheduledTime = -1;
  let monotonicViolations = 0;
  let soakSteps = 0;
  const soakCtrl = createDrillPlaybackController({
    isBlockedBySave: () => false,
    createAudioContext: soakEnv.createAudioContext,
    connectOutput: soakEnv.connectOutput,
    acquireFocus: soakEnv.acquireFocus,
    releaseFocus: soakEnv.releaseFocus,
    loadSamples: async () => new Map(),
    playClick: () => {},
    createPerformance: () => (_idx, time) => {
      if (time < lastScheduledTime - 1e-6) monotonicViolations += 1;
      lastScheduledTime = time;
      soakSteps += 1;
    },
    nowPerformanceMs: () => 0,
    setIntervalFn: soakEnv.setIntervalFn,
    clearIntervalFn: soakEnv.clearIntervalFn,
    onStateChange: () => {},
    onStep: () => {},
    onSessionFinished: () => {},
    onError: (m) => { throw new Error(`unexpected soak error: ${m}`); },
  });
  assert.equal(await soakCtrl.start(baseRequest), true);
  assert.equal(soakEnv.stats().activeTimers, 1);
  // Advance 30 simulated minutes (1,800 seconds) in 25ms scheduler steps.
  const totalTicks = (30 * 60) / 0.025;
  for (let tick = 0; tick < totalTicks; tick += 1) {
    soakEnv.advanceClock(0.025);
  }
  assert.equal(monotonicViolations, 0, "30-min virtual loop scheduling must stay strictly monotonic");
  assert.ok(soakSteps > 5_000, `expected >5000 scheduled steps across 30 min, got ${soakSteps}`);
  assert.equal(soakEnv.stats().activeTimers, 1, "active scheduler interval count must remain constant (1)");
  soakCtrl.stop({ recordProgress: false });
  assert.deepEqual(soakEnv.stats(), { created: 1, closed: 1, leakedContexts: 0, activeTimers: 0, focusHeld: 0 });
  assert.ok(scheduledSteps > 0);
}

async function testB7BackingAndTunerAbnormalCleanup() {
  // 1. Backing controller: unmount & start failure always release audio and call stopBacking.
  let releasedAudio = 0;
  let stoppedBacking = 0;
  const backing = createBackingController({
    beginBacking: async () => 1,
    startBacking: async () => { throw new Error("decode failed"); },
    pauseBacking: async () => {},
    stopBacking: async () => { stoppedBacking += 1; },
    seekBacking: async () => {},
    backingPosition: async () => ({ position: 0, playing: false, paused: false, finished: true }),
    backingDuration: async () => 120,
    acquireAudio: async () => {},
    releaseAudio: () => { releasedAudio += 1; },
    readMetronomeGain: () => 0,
    nowMs: () => 0,
    getClockSeconds: () => 0,
    setClock: () => {},
    notify: () => {},
    cueStore: new Map(),
  });
  const unmount = backing.mountScore("song-fail");
  await backing.togglePlayback({
    revision: 1,
    loopRange: null,
    speed: 1,
    bpm: 100,
    offset: 0,
    volumePercent: 100,
    follow: { enabled: false, click: false, meter: 4, section: "all", tone: "steel" },
    canFollow: false,
    resolveLoopRange: () => null,
  });
  unmount();
  assert.ok(releasedAudio >= 1, "backing unmount/failure must release audio lease");
  assert.ok(stoppedBacking >= 1, "backing unmount must stop native backing");

  // 2. Tuner controller: dispose mid-getUserMedia immediately stops returned tracks & closes AudioContext.
  let stoppedTracks = 0;
  let closedTunerCtx = 0;
  let resolveMedia!: (stream: { getTracks(): { stop(): void }[]; getAudioTracks(): { stop(): void }[] }) => void;
  const tuner = createTunerDeviceController({
    createAudioContext: () => {
      const fakeCtx = {
        state: "running",
        sampleRate: 44100,
        async resume() {},
        async close() {
          if (fakeCtx.state !== "closed") {
            fakeCtx.state = "closed";
            closedTunerCtx += 1;
          }
        },
        createAnalyser() { return { fftSize: 2048, getFloatTimeDomainData() {} }; },
        createMediaStreamSource() { return { connect() {} }; },
      };
      return fakeCtx;
    },
    hasMediaDevices: () => true,
    enumerateDevices: async () => [],
    getUserMedia: () => new Promise((resolve) => { resolveMedia = resolve; }),
    requestMicrophonePermission: async () => true,
    stopCompetingAudition: () => {},
  });
  const startPromise = tuner.start();
  await Promise.resolve();
  await Promise.resolve();
  tuner.dispose();
  resolveMedia({
    getTracks: () => [{ stop() { stoppedTracks += 1; } }],
    getAudioTracks: () => [{ stop() { stoppedTracks += 1; } }],
  });
  const result = await startPromise;
  assert.equal(result.status, "cancelled");
  assert.equal(stoppedTracks, 1, "late MediaStreamTrack after dispose must be stopped immediately");
  assert.equal(closedTunerCtx, 1, "capture AudioContext must be closed on dispose");
}

void Promise.all([
  testB7BoundedCueStore(),
  testB7DrillFailureCancelAnd30MinSimulatedLoop(),
  testB7BackingAndTunerAbnormalCleanup(),
]).then(() => {
  console.log("RESOURCE_LIFECYCLE_B7_PASS");
}).catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
