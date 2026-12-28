import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { createTunerDeviceController, type TunerAudioContextLike, type TunerStreamLike, type TunerTrackLike } from "../src/services/tuner-device";
import {
  applyEarQuizOutcome,
  createTheoryTaskGate,
  EAR_WARMUP_STAGES,
  generateEarQuizQuestion,
  gradeEarFretPick,
  gradeEarOption,
  gradeEarSlotSubmission,
  summarizeDrillProgress,
} from "../src/services/theory-session";
import { createLanReceiverSessionController } from "../src/services/lan-session";
import {
  parseTunerA4,
  PREFERENCE_KEYS,
  readAutoTabClickPreference,
  readComposeTonePreference,
  readDrillCountInPreference,
  readLibrarySortPreference,
  readNearbyDeviceNamePreference,
  readNearbyOptInPreference,
  readPracticePrimaryModePreference,
  readTunerA4Preference,
  readTunerA4StringPreference,
  readTunerPresetPreference,
  resolvePlatformCapabilities,
  saveAutoTabClickPreference,
  saveComposeTonePreference,
  saveDrillCountInPreference,
  saveLibrarySortPreference,
  saveNearbyDeviceNamePreference,
  saveNearbyOptInPreference,
  savePracticePrimaryModePreference,
  saveTunerA4Preference,
  saveTunerPresetPreference,
  type StorageLike,
} from "../src/services/preferences";
import { drillPresets } from "../src/theory-drill";
import { gradeLessonPick, theoryLessons } from "../src/theory-lessons";
import { buildExportTarget } from "../src/services/score-export";
import { editableScoreLayout, layoutScore, type Score } from "../src/score";

function makeMemoryStorage(initial: Record<string, string> = {}): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
    removeItem: (key) => { data.delete(key); },
  };
}

function makeDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function testDomainBarrelAndTransitionalExports() {
  const appRoot = existsSync(path.join(process.cwd(), "src/app.tsx"))
    ? process.cwd()
    : path.join(process.cwd(), "app/Xianpu.Tauri");
  const expectedFiles = [
    "src/features/library/index.ts",
    "src/features/library/use-library-catalog.ts",
    "src/features/library/use-library-maintenance.ts",
    "src/features/library/use-library-actions.ts",
    "src/features/compose/index.ts",
    "src/features/compose/use-compose-voicings.ts",
    "src/features/practice/index.ts",
    "src/features/theory/index.ts",
    "src/features/share/index.ts",
    "src/features/settings/index.ts",
    // Transitional facades must remain intact
    "src/hooks/use-library-admin.ts",
    "src/hooks/use-score-layout.ts",
    "src/hooks/use-workspace-drafts.ts",
    "src/hooks/use-score-io.ts",
  ];
  for (const rel of expectedFiles) {
    assert.equal(existsSync(path.join(appRoot, rel)), true, `missing expected P1-5 module: ${rel}`);
  }
}

function testComposeExportLayoutBoundary() {
  const ctx = {
    font: "",
    measureText: (text: string) => ({ width: text.length * 10 }),
  };
  const canvas = { getContext: () => ctx } as unknown as HTMLCanvasElement;
  const score: Score = {
    Title: "域边界校验曲",
    Bpm: 96,
    OriginalKey: "C",
    SelectedKey: "C",
    Lines: [{ Text: "一二三四五六七八", AltLyrics: [], Chords: [{ Name: "C", Position: 0, BeforeChar: false }] }],
    TabSections: [],
  };
  const printLayout = layoutScore(canvas, score, { voicings: {}, mode: "name", overview: false, columnMode: 0 });
  const editable = editableScoreLayout(printLayout);
  const reflow = layoutScore(canvas, score, { voicings: {}, mode: "name", overview: false, columnMode: 1, screenWidth: 420 });

  // Static export target freezes printLayout; live editable layout & screen reflow are rejected by contract.
  const openScore = { id: "s-1", revision: 3, score, backing: null };
  const target = buildExportTarget(openScore, { printLayout });
  assert.equal(target?.kind, "full");
  assert.equal(target && target.kind === "full" ? target.printLayout : undefined, printLayout);
  assert.notEqual(editable.blocks[0], editable.pages[0]?.[0], "editable layout must remain distinguishable from static printLayout");
  assert.equal(reflow.isReflow, true, "reflow layout must stay flagged so static PNG/PDF never uses it");
}

async function testTunerDeviceLifecycleAndCleanup() {
  const createdContexts: Array<{ closed: boolean; closeCalls: number; ctx: TunerAudioContextLike }> = [];
  const createdTracks: Array<{ stopped: boolean; stopCalls: number; triggerEnded: () => void; track: TunerTrackLike }> = [];
  let deviceChangeListeners = 0;
  let interruptionListeners = 0;
  let triggerInterruption: (() => void) | undefined;
  let stopCompetingCalls = 0;

  function makeFakeContext() {
    const rec = {
      closed: false,
      closeCalls: 0,
      ctx: null as unknown as TunerAudioContextLike,
    };
    rec.ctx = {
      get state() { return rec.closed ? "closed" : "running"; },
      sampleRate: 48_000,
      async resume() {},
      async close() { rec.closed = true; rec.closeCalls += 1; },
      createAnalyser() {
        return { fftSize: 2048, getFloatTimeDomainData() {} };
      },
      createMediaStreamSource() {
        return { connect() {} };
      },
    };
    createdContexts.push(rec);
    return rec.ctx;
  }

  function makeFakeStream(): TunerStreamLike {
    let onEnded: (() => void) | undefined;
    const rec = {
      stopped: false,
      stopCalls: 0,
      triggerEnded: () => onEnded?.(),
      track: null as unknown as TunerTrackLike,
    };
    rec.track = {
      stop() { rec.stopped = true; rec.stopCalls += 1; },
      addEventListener(_type, listener) { onEnded = listener; },
    };
    createdTracks.push(rec);
    return {
      getTracks: () => [rec.track],
      getAudioTracks: () => [rec.track],
    };
  }

  // 1. Normal start -> replacement -> track ended -> interruption -> dispose
  let pendingStream: ReturnType<typeof makeDeferred<TunerStreamLike>> | null = null;
  const controller = createTunerDeviceController({
    createAudioContext: makeFakeContext,
    hasMediaDevices: () => true,
    enumerateDevices: async () => [{ deviceId: "mic-1", kind: "audioinput", label: "USB Mic" }],
    getUserMedia: async () => pendingStream ? pendingStream.promise : makeFakeStream(),
    requestMicrophonePermission: async () => true,
    stopCompetingAudition: () => { stopCompetingCalls += 1; },
    subscribeDeviceChange: () => {
      deviceChangeListeners += 1;
      return () => { deviceChangeListeners -= 1; };
    },
    subscribeInterruption: (listener) => {
      interruptionListeners += 1;
      triggerInterruption = listener;
      return () => { interruptionListeners -= 1; triggerInterruption = undefined; };
    },
  });

  let receivedDevices = 0;
  let interruptedCount = 0;
  controller.attachSubscriptions({
    onDevices: (inputs) => { receivedDevices = inputs.length; },
    onInterrupted: () => { interruptedCount += 1; },
  });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(deviceChangeListeners, 1);
  assert.equal(interruptionListeners, 1);
  assert.equal(receivedDevices, 1);

  const started1 = await controller.start("mic-1");
  assert.equal(started1.status, "listening");
  assert.equal(stopCompetingCalls, 1);

  // Starting a second capture MUST stop the first stream and close its context.
  let endedNotified = false;
  const started2 = await controller.start("mic-1", () => { endedNotified = true; });
  assert.equal(started2.status, "listening");
  assert.equal(createdTracks[0].stopped, true, "previous mic track must stop before starting next capture");
  assert.equal(createdContexts[0].closed, true, "previous AudioContext must close before starting next capture");

  // Track ended auto-stops active capture
  createdTracks[1].triggerEnded();
  assert.equal(endedNotified, true);
  assert.equal(controller.activeCapture, null);
  assert.equal(createdTracks[1].stopped, true);
  assert.equal(createdContexts[1].closed, true);

  // Reference tone context + Android interruption stops both capture & reference tone
  const started3 = await controller.start("");
  assert.equal(started3.status, "listening");
  controller.replaceReferenceContext(makeFakeContext());
  assert.ok(controller.referenceContext);
  triggerInterruption?.();
  assert.equal(interruptedCount, 1);
  assert.equal(controller.activeCapture, null);
  assert.equal(controller.referenceContext, null);
  assert.equal(createdTracks[2].stopped, true);
  assert.equal(createdContexts[2].closed, true);
  assert.equal(createdContexts[3].closed, true);

  // Adversarial race: dispose() while getUserMedia() is still pending MUST release the late stream!
  pendingStream = makeDeferred<TunerStreamLike>();
  const lateStart = controller.start("mic-1");
  await new Promise((r) => setTimeout(r, 0));
  controller.dispose();
  assert.equal(deviceChangeListeners, 0, "dispose must remove devicechange subscription");
  assert.equal(interruptionListeners, 0, "dispose must remove Android interruption subscription");

  const lateStream = makeFakeStream();
  pendingStream.resolve(lateStream);
  const lateResult = await lateStart;
  assert.equal(lateResult.status, "cancelled");
  assert.equal(createdTracks[3].stopped, true, "late-resolving MediaStreamTrack must be stopped immediately on cancel/dispose");
  assert.equal(createdContexts[4].closed, true, "AudioContext from cancelled start must be closed");

  // Unavailable mediaDevices returns clean status without throwing
  const noMicController = createTunerDeviceController({
    createAudioContext: makeFakeContext,
    hasMediaDevices: () => false,
    enumerateDevices: async () => [],
    getUserMedia: async () => makeFakeStream(),
    requestMicrophonePermission: async () => true,
    stopCompetingAudition: () => {},
  });
  assert.deepEqual(await noMicController.start(""), { status: "unavailable" });
}

async function testTheorySessionQuizGradingProgressAndStaleTasks() {
  // 1. Standalone ear question generation + grading + stats accumulation
  assert.equal(EAR_WARMUP_STAGES.length, 6);
  const degreeQ = generateEarQuizQuestion({ stage: "degree", root: 0, minor: false, difficulty: "beginner" });
  assert.equal(degreeQ.stage, "degree");
  const rightChoice = gradeEarOption(degreeQ, degreeQ.answerId);
  assert.equal(rightChoice.correct, true);
  const wrongChoice = gradeEarOption(degreeQ, "__wrong__");
  assert.equal(wrongChoice.correct, false);

  assert.ok(degreeQ.targetPitchClass !== undefined);
  assert.equal(gradeEarFretPick(degreeQ, degreeQ.targetPitchClass!)?.correct, true);
  assert.equal(gradeEarFretPick(degreeQ, (degreeQ.targetPitchClass! + 1) % 12)?.correct, false);

  const progQ = generateEarQuizQuestion({ stage: "progression", root: 0, minor: false, difficulty: "beginner" });
  assert.ok(progQ.progressionBars?.length);
  const rightSlots = gradeEarSlotSubmission(progQ, progQ.progressionBars!.map((bar) => bar.roman));
  assert.equal(rightSlots?.correct, true);
  const wrongSlots = gradeEarSlotSubmission(progQ, ["", "", "", ""]);
  assert.equal(wrongSlots?.correct, false);

  const stats0 = { total: 0, right: 0, streak: 0, bestStreak: 0, byStage: {} };
  const stats1 = applyEarQuizOutcome(stats0, degreeQ, rightChoice);
  assert.equal(stats1.right, 1);
  assert.equal(stats1.streak, 1);
  const stats2 = applyEarQuizOutcome(stats1, degreeQ, wrongChoice);
  assert.equal(stats2.total, 2);
  assert.equal(stats2.streak, 0);
  assert.equal(stats2.bestStreak, 1);

  // 2. Standalone lesson quiz grading (including stale stepKey isolation)
  const quizStep = theoryLessons.flatMap((lesson) => lesson.steps).find((step) => step.quiz);
  assert.ok(quizStep?.quiz, "expected at least one lesson step with interactive quiz");
  const stdTuning = [40, 45, 50, 55, 59, 64];
  assert.equal(gradeLessonPick("lesson-1:0:1", quizStep.quiz, undefined, stdTuning), "idle");
  const targetString = quizStep.quiz.requiredString ?? 0;
  const minFret = quizStep.quiz.minFret ?? 0;
  const maxFret = quizStep.quiz.maxFret ?? 12;
  let matchingFret = -1;
  for (let fret = minFret; fret <= maxFret; fret += 1) {
    if ((stdTuning[targetString] + fret) % 12 === ((quizStep.quiz.targetPitchClass % 12) + 12) % 12) {
      matchingFret = fret;
      break;
    }
  }
  assert.ok(matchingFret >= 0, "expected reachable fret for lesson quiz");
  assert.equal(
    gradeLessonPick("lesson-1:0:1", quizStep.quiz, { string: targetString, fret: matchingFret, stepKey: "lesson-1:0:1" }, stdTuning),
    "pass",
  );
  assert.equal(
    gradeLessonPick("lesson-1:0:2", quizStep.quiz, { string: targetString, fret: matchingFret, stepKey: "lesson-1:0:1" }, stdTuning),
    "idle",
    "stale click from previous stepKey must not grade the new lesson step",
  );

  // 3. Stale async task after switching course/stage MUST NOT overwrite newer result
  const gate = createTheoryTaskGate();
  const lessonADeferred = makeDeferred<string>();
  const lessonBDeferred = makeDeferred<string>();
  const runA = gate.run(() => lessonADeferred.promise);
  const runB = gate.run(() => lessonBDeferred.promise);
  lessonBDeferred.resolve("lesson-B-shapes");
  lessonADeferred.resolve("lesson-A-stale-shapes");
  const [resA, resB] = await Promise.all([runA, runB]);
  assert.equal(resA.stale, true, "stale task from previous lesson must be discarded");
  assert.equal(resB.stale, false);
  if (!resB.stale && resB.ok) assert.equal(resB.value, "lesson-B-shapes");

  // Explicit invalidation (switching panel away) also drops in-flight tasks
  const lateC = makeDeferred<string>();
  const runC = gate.run(() => lateC.promise);
  gate.invalidate();
  lateC.resolve("late-after-leave");
  assert.equal((await runC).stale, true);

  // 4. Drill progress reads BOTH new session records AND legacy drill logs
  const firstPreset = drillPresets[0];
  const secondPreset = drillPresets[1];
  const progress = summarizeDrillProgress(
    [{ date: "2026-12-28", presetId: firstPreset.id, title: firstPreset.title, bpm: 108, seconds: 90 }],
    {
      bests: [{ presetId: secondPreset.id, bpm: 96 }],
      speeds: [{ date: "2026-01-01", presetId: firstPreset.id, title: firstPreset.title, bpm: 120 }],
      days: ["2026-01-01"],
    },
    drillPresets,
  );
  assert.equal(progress.bestBpms[firstPreset.id], 120, "must preserve higher legacy BPM");
  assert.equal(progress.bestBpms[secondPreset.id], 96, "must read legacy best BPM");
  assert.equal(progress.practicedIds.has(firstPreset.id.toLowerCase()), true);
  assert.equal(progress.practicedIds.has(secondPreset.id.toLowerCase()), true);
  const firstGroupMeta = progress.partMetaByGroup.get(firstPreset.group);
  assert.ok(firstGroupMeta && firstGroupMeta.doneDrills >= 1);
}

async function testLanTransferSessionCleanupAndRaces() {
  let stopCount = 0;
  let startCount = 0;
  let multicastAcquired = 0;
  let multicastReleased = 0;
  const revokedUrls: string[] = [];

  // 1. Normal start -> QR ObjectURL -> stop cleans up native receiver, multicast lock & QR URL
  const ctrl = createLanReceiverSessionController({
    lanStart: async (bindIp) => {
      startCount += 1;
      return { invite: "SNLAN1:test", device_id: "dev-1", bind_ip: bindIp };
    },
    lanStop: async () => { stopCount += 1; },
    acquireMulticast: async () => {
      multicastAcquired += 1;
      return async () => { multicastReleased += 1; };
    },
    revokeObjectUrl: (url) => { revokedUrls.push(url); },
  });

  const gen1 = ctrl.nextGeneration();
  const started = await ctrl.start("192.168.1.10", gen1);
  assert.equal(started.status, "started");
  assert.equal(ctrl.hasMulticastLease, true);
  ctrl.trackQrObjectUrl("blob:qr-1");
  await ctrl.stop();
  assert.equal(stopCount, 1);
  assert.equal(multicastAcquired, 1);
  assert.equal(multicastReleased, 1);
  assert.deepEqual(revokedUrls, ["blob:qr-1"]);
  assert.equal(ctrl.hasMulticastLease, false);

  // 2. Adversarial race: cancel while acquireMulticast() is awaiting MUST release the late multicast lock!
  const pendingMulticast = makeDeferred<() => Promise<void>>();
  let lateLockReleased = 0;
  let lateStartCalls = 0;
  const ctrl2 = createLanReceiverSessionController({
    lanStart: async (bindIp) => {
      lateStartCalls += 1;
      return { invite: "SNLAN1:never", device_id: "dev-2", bind_ip: bindIp };
    },
    lanStop: async () => {},
    acquireMulticast: () => pendingMulticast.promise,
    revokeObjectUrl: (url) => { revokedUrls.push(url); },
  });
  const gen2 = ctrl2.nextGeneration();
  const startPromise2 = ctrl2.start("192.168.1.20", gen2);
  await Promise.resolve();
  ctrl2.cancelAndCleanup();
  pendingMulticast.resolve(async () => { lateLockReleased += 1; });
  const res2 = await startPromise2;
  assert.equal(res2.status, "cancelled");
  assert.equal(lateStartCalls, 0, "lan_start must not execute after cancel during acquireMulticast");
  assert.equal(lateLockReleased, 1, "late multicast lock must be released immediately on cancel");

  // 3. Adversarial race: cancel while lanStart() is awaiting MUST trigger lanStop + release multicast!
  const pendingStart = makeDeferred<{ invite: string; device_id: string }>();
  let lateStopCalls = 0;
  let lateLockReleased3 = 0;
  const ctrl3 = createLanReceiverSessionController({
    lanStart: () => pendingStart.promise,
    lanStop: async () => { lateStopCalls += 1; },
    acquireMulticast: async () => async () => { lateLockReleased3 += 1; },
  });
  const gen3 = ctrl3.nextGeneration();
  const startPromise3 = ctrl3.start("192.168.1.30", gen3);
  await Promise.resolve();
  await Promise.resolve();
  ctrl3.cancelAndCleanup();
  pendingStart.resolve({ invite: "SNLAN1:late", device_id: "dev-3" });
  const res3 = await startPromise3;
  assert.equal(res3.status, "cancelled");
  // Wait for queued cleanup microtasks
  await new Promise((r) => setTimeout(r, 5));
  assert.ok(lateStopCalls >= 1, "lan_stop must run when start finishes after cancellation");
  assert.equal(lateLockReleased3, 1, "multicast lock must be released exactly once");
  assert.equal(startCount, 1);

  // 4. Shared cross-remount serializer guarantees old sheet's stop completes before reopened sheet's start
  let sharedQueue: Promise<void> = Promise.resolve();
  const serialize = <T,>(action: () => Promise<T>): Promise<T> => {
    const next = sharedQueue.then(action);
    sharedQueue = next.then(() => undefined, () => undefined);
    return next;
  };
  const order: string[] = [];
  const slowStop = makeDeferred<void>();
  const oldSheet = createLanReceiverSessionController({
    lanStart: async () => ({ invite: "SNLAN1:old", device_id: "old" }),
    lanStop: async () => {
      order.push("old-stop-begin");
      await slowStop.promise;
      order.push("old-stop-end");
    },
    serialize,
  });
  const newSheet = createLanReceiverSessionController({
    lanStart: async () => {
      order.push("new-start");
      return { invite: "SNLAN1:new", device_id: "new" };
    },
    lanStop: async () => {},
    serialize,
  });
  await oldSheet.start("10.0.0.1", oldSheet.nextGeneration());
  const stoppingOld = oldSheet.stop();
  const startingNew = newSheet.start("10.0.0.1", newSheet.nextGeneration());
  await Promise.resolve();
  assert.deepEqual(order, ["old-stop-begin"], "new sheet start must wait for old sheet stop");
  slowStop.resolve();
  await Promise.all([stoppingOld, startingNew]);
  assert.deepEqual(order, ["old-stop-begin", "old-stop-end", "new-start"]);
}

function testPreferencesMigrationAndPlatformFallbacks() {
  // 1. Legacy v1 drill count-in migration & defaults
  const legacyOn = makeMemoryStorage({ [PREFERENCE_KEYS.drillCountInLegacy]: "on" });
  assert.equal(readDrillCountInPreference(legacyOn), true);
  assert.equal(legacyOn.data.get(PREFERENCE_KEYS.drillCountIn), "on", "legacy v1 'on' migrates to v2 key");

  // Legacy v1 wrote "off" by default without user choice -> v2 defaults to true
  const legacyDefaultOff = makeMemoryStorage({ [PREFERENCE_KEYS.drillCountInLegacy]: "off" });
  assert.equal(readDrillCountInPreference(legacyDefaultOff), true);

  // Explicit v2 "off" is respected
  const v2Off = makeMemoryStorage({ [PREFERENCE_KEYS.drillCountIn]: "off" });
  assert.equal(readDrillCountInPreference(v2Off), false);
  saveDrillCountInPreference(true, v2Off);
  assert.equal(readDrillCountInPreference(v2Off), true);

  // 2. Unified A4 calibration bounds across tuner & settings (410..470)
  const store = makeMemoryStorage();
  assert.equal(parseTunerA4("432"), 432);
  assert.equal(parseTunerA4("409"), null);
  assert.equal(parseTunerA4("471"), null);
  assert.equal(saveTunerA4Preference(432, store), true);
  assert.equal(readTunerA4Preference(store), 432);
  assert.equal(readTunerA4StringPreference(store), "432");
  assert.equal(saveTunerA4Preference(999, store), false);
  assert.equal(readTunerA4Preference(store), 432, "invalid write must not overwrite valid preference");

  // 3. Round-trip other device preferences + invalid fallback
  saveLibrarySortPreference("titleAsc", store);
  assert.equal(readLibrarySortPreference(store), "titleAsc");
  saveComposeTonePreference("electric", store);
  assert.equal(readComposeTonePreference(["steel", "nylon", "electric"] as const, "steel", store), "electric");
  saveAutoTabClickPreference(true, store);
  assert.equal(readAutoTabClickPreference(store), true);
  savePracticePrimaryModePreference("tab", store);
  assert.equal(readPracticePrimaryModePreference(store), "tab");
  saveTunerPresetPreference("chromatic", store);
  assert.equal(readTunerPresetPreference(["standard", "chromatic"] as const, "standard", store), "chromatic");
  saveNearbyOptInPreference(true, store);
  assert.equal(readNearbyOptInPreference(store), true);
  saveNearbyDeviceNamePreference("  排练室电脑  ", store);
  assert.equal(readNearbyDeviceNamePreference(store), "排练室电脑");

  // 4. Throwing storage never crashes and yields safe defaults
  const brokenStorage: StorageLike = {
    getItem() { throw new Error("SecurityError"); },
    setItem() { throw new Error("QuotaExceededError"); },
  };
  assert.equal(readTunerA4Preference(brokenStorage), 440);
  assert.equal(readLibrarySortPreference(brokenStorage), "recent");
  assert.equal(saveTunerA4Preference(442, brokenStorage), false);

  // 5. Platform capability fallbacks when native features are unavailable
  const macFallback = resolvePlatformCapabilities({
    androidPractice: false,
    windowsShell: false,
    macosShell: true,
    desktopUpdates: false,
    hasMediaDevices: false,
    hasClipboardApi: false,
  });
  assert.equal(macFallback.canUseNativeTray, false);
  assert.equal(macFallback.canUseAutoUpdate, false);
  assert.equal(macFallback.canUseCameraScan, false);
  assert.equal(macFallback.canUseMicrophoneTuner, false);
  assert.match(macFallback.updateFallbackLabel, /macOS Beta/);
  assert.match(macFallback.shareFallbackHint, /导出曲谱文件/);
  assert.ok(macFallback.tunerFallbackHint && macFallback.tunerFallbackHint.includes("标准音参考"));

  const androidCaps = resolvePlatformCapabilities({
    androidPractice: true,
    windowsShell: false,
    macosShell: false,
    desktopUpdates: false,
    hasMediaDevices: true,
    hasClipboardApi: true,
  });
  assert.equal(androidCaps.canUseCameraScan, true);
  assert.equal(androidCaps.canUseNativeTray, false);
  assert.equal(androidCaps.tunerFallbackHint, null);
}

testDomainBarrelAndTransitionalExports();
testComposeExportLayoutBoundary();
testPreferencesMigrationAndPlatformFallbacks();
void Promise.all([
  testTunerDeviceLifecycleAndCleanup(),
  testTheorySessionQuizGradingProgressAndStaleTasks(),
  testLanTransferSessionCleanupAndRaces(),
]).then(() => {
  console.log("FEATURE_DOMAINS_P15_PASS");
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
