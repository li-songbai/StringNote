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
import {
  applyBarSelection,
  createDrillPlaybackController,
  createTheoryAuditionController,
  DEFAULT_DRILL_OPTIONS,
  DRILL_WORKOUT_PLANS,
  drillBoardSpotlight,
  drillPresets,
  freezeDrillExportSnapshot,
  generateDrill,
  resolveDrillPlaybackCursor,
  resolveNextStationStep,
  resolveStationLaunch,
  type DrillSessionEvent,
} from "../src/features/theory";
import { compileLickSteps, getLickBackingBars, isLickPattern, lickDefinitions } from "../src/theory-licks";
import { MAX_FRET, pitchClass } from "../src/theory";
import { gradeLessonPick, theoryLessons } from "../src/theory-lessons";
import {
  formatStorageBytes,
  resolveSettingsActionGuards,
} from "../src/hooks/use-settings-updates";
import {
  buildBackingSyncPayload,
  computeActiveLoopMark,
  computeStoppedLoopMark,
  createBackingController,
  resolvePracticeTransportKind,
  type BackingControllerPorts,
  type BackingFollow,
} from "../src/features/practice";
import {
  computeNextGridCell,
  computeNextMarkLoop,
  extractZoomLineChars,
  parseDraggedChordPayload,
  remapLoopAfterSingleBarEdit,
  resolveArmedConnection,
  resolveChordDropAction,
  resolveTypedFretInput,
} from "../src/features/compose";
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

async function testDrillFlowAndPlaybackLifecycleA2() {
  const standardTuning = [40, 45, 50, 55, 59, 64];
  const presetA = drillPresets[0];
  const presetB = drillPresets[1];

  // 1. Station switching & bar selection state machines
  const plan = DRILL_WORKOUT_PLANS[0];
  const firstLaunch = resolveStationLaunch(plan, 0);
  assert.equal(firstLaunch.kind, "launch");
  const doneLaunch = resolveStationLaunch(plan, plan.stations.length);
  assert.equal(doneLaunch.kind, "completed");
  const nextStep = resolveNextStationStep(plan, { index: 0, phase: "playing" }, 1000, 8);
  assert.equal(nextStep.kind, "rest");
  if (nextStep.kind === "rest") {
    assert.equal(nextStep.nextIndex, 1);
    assert.equal(nextStep.workout.phase, "rest");
  }

  let sel = applyBarSelection({ barRange: null, anchor: undefined, touchRange: "off" }, 1, { extend: false, androidPractice: false, locked: false });
  assert.deepEqual(sel.barRange, [1, 1]);
  sel = applyBarSelection(sel, 3, { extend: true, androidPractice: false, locked: false });
  assert.deepEqual(sel.barRange, [1, 3]);
  const locked = applyBarSelection(sel, 0, { extend: false, androidPractice: false, locked: true });
  assert.deepEqual(locked.barRange, [1, 3], "bar selection must ignore clicks during workout");
  assert.equal(locked.rangeChanged, false);

  // 2. Speed ladder mid-loop tempo change + count-in cursor timing
  const preRollEvent = resolveDrillPlaybackCursor(
    { firstNote: 2.0, origin: 0.0, activeBpm: 120, subdivision: 4, sequenceLength: 16, repeating: true, ladder: true },
    0.5,
  );
  assert.equal(preRollEvent.count, true);
  assert.equal(preRollEvent.tempo, 120);
  const firstNoteEvent = resolveDrillPlaybackCursor(
    { firstNote: 2.0, origin: 0.0, activeBpm: 120, subdivision: 4, sequenceLength: 16, repeating: true, ladder: true },
    2.0,
  );
  assert.equal(firstNoteEvent.count, false);
  assert.equal(firstNoteEvent.index, 0);
  assert.equal(firstNoteEvent.tempo, 120);
  // After 1 full 4-beat cycle at 120 BPM (2.0s), tempo steps up +4 to 124 BPM
  const secondCycleEvent = resolveDrillPlaybackCursor(
    { firstNote: 2.0, origin: 0.0, activeBpm: 120, subdivision: 4, sequenceLength: 16, repeating: true, ladder: true },
    4.05,
  );
  assert.equal(secondCycleEvent.count, false);
  assert.equal(secondCycleEvent.tempo, 124);

  // 3. 4-step DrillPlaybackController: rapid station switch, stop during count-in, single progress write
  const makeFakeAudio = () => {
    let closed = false;
    let currentTime = 0;
    const makeGain = () => ({
      gain: { value: 1, setValueAtTime() {}, setTargetAtTime() {} },
      connect() {},
    });
    const ctx = {
      get currentTime() { return currentTime; },
      set currentTime(v: number) { currentTime = v; },
      baseLatency: 0,
      outputLatency: 0,
      createGain: makeGain,
      resume: async () => {},
      close: async () => { closed = true; },
      isClosed: () => closed,
    };
    return ctx;
  };

  const createdAudios: ReturnType<typeof makeFakeAudio>[] = [];
  let focusAcquiredCount = 0;
  let focusReleasedCount = 0;
  const recordedEvents: DrillSessionEvent[] = [];
  const emittedSteps: Array<{ idx: number | null; preRoll?: boolean }> = [];
  const sampleGates: Array<ReturnType<typeof makeDeferred<Map<number, AudioBuffer>>>> = [];
  let activeTick: (() => void) | null = null;
  let clearedIntervals = 0;

  const drillPorts: Parameters<typeof createDrillPlaybackController>[0] = {
    isBlockedBySave: () => false,
    createAudioContext: () => {
      const a = makeFakeAudio();
      createdAudios.push(a);
      return a as unknown as AudioContext;
    },
    connectOutput: () => ({} as AudioNode),
    acquireFocus: async () => { focusAcquiredCount += 1; },
    releaseFocus: () => { focusReleasedCount += 1; },
    loadSamples: () => {
      const gate = makeDeferred<Map<number, AudioBuffer>>();
      sampleGates.push(gate);
      return gate.promise;
    },
    playClick: () => {},
    createPerformance: () => () => {},
    setIntervalFn: (fn) => { activeTick = fn; return 77; },
    clearIntervalFn: (id) => { if (id !== undefined) clearedIntervals += 1; activeTick = null; },
    onStateChange: () => {},
    onStep: (step, _next, meta) => { emittedSteps.push({ idx: step ? 1 : null, preRoll: meta?.preRoll }); },
    onSessionFinished: (event) => { recordedEvents.push(event); },
    onError: (msg) => { throw new Error(`unexpected error: ${msg}`); },
  };
  const ctrl = createDrillPlaybackController(drillPorts);
  const request = {
    preset: presetA, bpm: 90, shouldLoop: true, segment: null, includeCountIn: true,
    ladder: false, demo: true, metro: true, backingOn: false, tone: "steel",
    root: 0, tuning: standardTuning, position: "Open", drillOptions: DEFAULT_DRILL_OPTIONS,
  } as const;
  for (const failure of ["cancel", "reject", "output"]) {
    const state = { running: false, preparingAudio: false };
    let closes = 0;
    let errors = 0;
    const failing = createDrillPlaybackController({
      ...drillPorts,
      waitForReady: async () => {
        if (failure === "reject") throw new Error("readiness");
        return failure === "output";
      },
      createAudioContext: () => ({ close: async () => { closes++; } } as unknown as AudioContext),
      connectOutput: () => { throw new Error("output"); },
      onStateChange: patch => Object.assign(state, patch),
      onStep: () => {},
      onError: () => { errors++; },
    });
    assert.equal(await failing.start(request), false);
    assert.equal(state.running || state.preparingAudio, false);
    assert.equal(failing.getActiveRun(), null);
    assert.equal(closes, failure === "output" ? 1 : 0);
    assert.equal(errors, failure === "cancel" ? 0 : 1);
  }

  // Rapid station switch: start A hangs in loadSamples, then start B supersedes it!
  const startA = ctrl.start({
    preset: presetA, bpm: 90, shouldLoop: true, segment: null, includeCountIn: true,
    ladder: false, demo: true, metro: true, backingOn: false, tone: "steel",
    root: 0, tuning: standardTuning, position: "Open", drillOptions: DEFAULT_DRILL_OPTIONS,
  });
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  const startB = ctrl.start({
    preset: presetB, bpm: 100, shouldLoop: true, segment: null, includeCountIn: true,
    ladder: false, demo: true, metro: true, backingOn: false, tone: "steel",
    root: 0, tuning: standardTuning, position: "Open", drillOptions: DEFAULT_DRILL_OPTIONS,
  });
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();

  // Resolve superseded A first, then active B
  sampleGates[0].resolve(new Map());
  sampleGates[1].resolve(new Map());
  const [okA, okB] = await Promise.all([startA, startB]);
  assert.equal(okA, false, "superseded start A must abort cleanly");
  assert.equal(okB, true, "only latest start B may become active");
  assert.equal(createdAudios[0].isClosed(), true, "superseded start A must close its AudioContext");
  assert.equal(createdAudios[1].isClosed(), false);
  assert.equal(ctrl.getActiveRun()?.presetId, presetB.id);

  // Stop during count-in (currentTime still before firstNote) -> 0 progress recorded
  ctrl.stop();
  assert.equal(createdAudios[1].isClosed(), true);
  assert.equal(recordedEvents.length, 0, "stopping during count-in must record zero progress");

  // Start again, advance past count-in + 12 seconds, then call stop() TWICE (exit + cleanup) -> strictly 1 progress record
  const startC = ctrl.start({
    preset: presetB, bpm: 100, shouldLoop: true, segment: null, includeCountIn: false,
    ladder: false, demo: true, metro: true, backingOn: false, tone: "steel",
    root: 0, tuning: standardTuning, position: "Open", drillOptions: DEFAULT_DRILL_OPTIONS,
  });
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  sampleGates[2].resolve(new Map());
  assert.equal(await startC, true);
  const runC = ctrl.getActiveRun();
  assert.ok(runC);
  createdAudios[2].currentTime = (runC.musicStart ?? 0) + 12;
  activeTick?.();
  ctrl.stop();
  ctrl.stop();
  assert.equal(recordedEvents.length, 1, "duplicate stop/unmount must record progress strictly once");
  assert.equal(recordedEvents[0].presetId, presetB.id);
  assert.equal(recordedEvents[0].seconds, 12);

  // C5-2: Workout station overrun beyond musicEnd must clamp to station duration & settle strictly once
  const startStation = ctrl.start({
    preset: presetA, bpm: 100, shouldLoop: true, segment: null, includeCountIn: true,
    ladder: false, demo: true, metro: true, backingOn: false, tone: "steel",
    root: 0, tuning: standardTuning, position: "Open", drillOptions: DEFAULT_DRILL_OPTIONS,
    station: { index: 0, seconds: 15 },
  });
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  sampleGates[3].resolve(new Map());
  assert.equal(await startStation, true);
  const runStation = ctrl.getActiveRun();
  assert.ok(runStation?.musicStart !== undefined && runStation.musicEnd !== undefined);
  // Advance past count-in + 22s (7s past 15s station cap) -> elapsed must clamp to 15s, excluding count-in & overrun
  createdAudios[3].currentTime = runStation.musicStart + 22;
  activeTick?.();
  ctrl.stop();
  ctrl.stop();
  assert.equal(recordedEvents.length, 2, "station settlement must emit strictly once");
  assert.equal(recordedEvents[1].seconds, 15, "station duration must exclude count-in and clamp at musicEnd");
  assert.equal(focusAcquiredCount, focusReleasedCount, "every acquired audio focus lease must be released");
  assert.ok(clearedIntervals >= 1);

  // 4. Frozen export snapshot isolates PNG & PDF from later mutations without altering spotlight/range
  const liveDrill = generateDrill(presetA, 0, standardTuning, "Open", undefined, DEFAULT_DRILL_OPTIONS);
  const spotlightBefore = drillBoardSpotlight(presetA, 0, standardTuning, "Open", undefined, DEFAULT_DRILL_OPTIONS, liveDrill);
  const liveRecipes: Record<string, { subdivision?: number }> = {};
  const snapshot = freezeDrillExportSnapshot({
    preset: presetA,
    root: 0,
    tuning: standardTuning,
    position: "Open",
    bpm: 92,
    validBpm: true,
    drill: liveDrill,
    workbookIds: [presetA.id, presetB.id],
    workbookContext: { boardScale: "major", recipes: liveRecipes, optionsByPreset: {} },
  });
  const beforeTitle = snapshot.singleScore.Title;
  const beforeWorkbookSections = snapshot.workbookScore.TabSections.length;
  liveRecipes[presetA.id] = { subdivision: 6 };
  const spotlightAfter = drillBoardSpotlight(presetA, 0, standardTuning, "Open", undefined, DEFAULT_DRILL_OPTIONS, liveDrill);
  assert.equal(snapshot.singleScore.Title, beforeTitle);
  assert.equal(snapshot.workbookScore.TabSections.length, beforeWorkbookSections);
  assert.deepEqual(spotlightAfter, spotlightBefore, "exporting frozen drill snapshot must not mutate fretboard spotlight");
}

async function testTheoryStudioAuditionAndLickCompilerA3() {
  // 1. Audition cancellation clears all visual timers, stops native audio, and ignores late resolves
  const nativeGate = makeDeferred<void>();
  let stopNativeCalls = 0;
  let clearedTimers = 0;
  const scheduled = new Map<number, () => void>();
  let nextTimerId = 1;
  const animatedLog: Array<{ string: number; fret: number } | undefined> = [];

  const auditionCtrl = createTheoryAuditionController({
    invokeNativeAudition: () => nativeGate.promise,
    stopNativeAudition: async () => { stopNativeCalls += 1; },
    setTimeoutFn: (fn) => { const id = nextTimerId++; scheduled.set(id, fn); return id; },
    clearTimeoutFn: (id) => { if (scheduled.delete(id)) clearedTimers += 1; },
    onAnimated: (pt) => animatedLog.push(pt),
    onError: (msg) => { throw new Error(`unexpected audition error: ${msg}`); },
  });

  // Cancel while native invoke is in flight -> late resolve must NOT schedule timers
  const latePlay = auditionCtrl.play([60, 64, 67], {
    interval: 0.2,
    points: [{ string: 2, fret: 5 }, { string: 3, fret: 5 }, { string: 4, fret: 3 }],
    muted: false,
    tone: "steel",
  });
  auditionCtrl.cancel();
  nativeGate.resolve();
  assert.equal(await latePlay, false, "cancelled audition must discard late native resolve");
  assert.equal(scheduled.size, 0, "cancelled audition must schedule zero highlight timers");
  assert.equal(stopNativeCalls, 1);

  // Normal playback then stop clears every pending highlight timer immediately
  let fastInvokeCount = 0;
  const fastCtrl = createTheoryAuditionController({
    invokeNativeAudition: async () => { fastInvokeCount += 1; },
    stopNativeAudition: async () => { stopNativeCalls += 1; },
    setTimeoutFn: (fn) => { const id = nextTimerId++; scheduled.set(id, fn); return id; },
    clearTimeoutFn: (id) => { if (scheduled.delete(id)) clearedTimers += 1; },
    onAnimated: (pt) => animatedLog.push(pt),
    onError: (msg) => { throw new Error(msg); },
  });
  assert.equal(await fastCtrl.play([60, 64], {
    interval: 0.2,
    points: [{ string: 2, fret: 5 }, { string: 3, fret: 5 }],
    muted: false,
    tone: "steel",
  }), true);
  assert.equal(fastInvokeCount, 1);
  assert.equal(fastCtrl.getPendingTimerCount(), 3);
  fastCtrl.cancel();
  assert.equal(fastCtrl.getPendingTimerCount(), 0);
  assert.equal(scheduled.size, 0, "stopping audition must clear all pending timers");
  assert.ok(clearedTimers >= 3);
  assert.equal(animatedLog.at(-1), undefined, "stopping audition must clear fretboard highlight");

  // 2. 12-key synthetic verification across ALL declarative lick definitions
  const standardTuning = [40, 45, 50, 55, 59, 64];
  const patterns = Object.keys(lickDefinitions);
  assert.ok(patterns.length >= 30, "all lick catalog IDs must remain intact");

  for (const pattern of patterns) {
    assert.equal(isLickPattern(pattern), true);
    const def = lickDefinitions[pattern];
    const pitchClassesByKey: number[][] = [];
    for (let root = 0; root < 12; root += 1) {
      const backing = getLickBackingBars(pattern, root);
      assert.equal(backing.length, def.backing.length);
      const steps = compileLickSteps(pattern, root, standardTuning);
      assert.equal(steps.length, def.events.length, `${pattern} root=${root} step count must match events`);

      const firstNotes: number[] = [];
      for (let i = 0; i < steps.length; i += 1) {
        const step = steps[i];
        const next = steps[i + 1];
        for (const note of step.notes) {
          assert.ok(note.string >= 0 && note.string < 6, `${pattern} invalid string`);
          assert.ok(note.fret >= 0 && note.fret <= MAX_FRET, `${pattern} fret out of bounds`);
          assert.equal(note.midi, standardTuning[note.string] + note.fret, `${pattern} MIDI/TAB mismatch`);
        }
        if (step.notes.length) firstNotes.push(pitchClass(step.notes[0].midi - root));
        if (step.link) {
          assert.ok(
            step.notes.every((n) => next?.notes.some((m) => m.string === n.string)),
            `${pattern} root=${root} step=${i} link must keep string continuity`,
          );
        }
        if (step.pick === "hammer" || step.pick === "pull") {
          assert.ok(steps[i - 1]?.link, `${pattern} hammer/pull pick requires preceding link`);
        }
        if (!def.events[i] && step.heldFrom !== undefined) {
          const originEv = def.events[i - step.heldFrom];
          assert.ok(originEv && (originEv.span ?? 1) > step.heldFrom, `${pattern} heldFrom must stay within origin span`);
        }
      }
      pitchClassesByKey.push(firstNotes);
    }
    // Across all 12 keys, relative pitch classes vs root must be identical
    for (let root = 1; root < 12; root += 1) {
      assert.deepEqual(pitchClassesByKey[root], pitchClassesByKey[0], `${pattern} key ${root} relative pitch contour drifted`);
    }
  }
}

async function testBackingPlaybackAndFocusGuardsA4() {
  const defaultFollow: BackingFollow = { enabled: true, click: true, meter: 4, section: "all", tone: "steel" };

  // 1. Sync payload pre-roll / click lane / invalid BPM warning
  const validSync = buildBackingSyncPayload({
    scoreId: "song-a", revision: 3, bpm: 120, offset: 0.75,
    follow: defaultFollow, canFollow: true, metronomeGain: 0.8,
  });
  assert.equal(validSync.warnMissingSync, false);
  assert.deepEqual(validSync.sync?.click, [4, 0.8]);
  assert.equal(validSync.sync?.guide?.scoreId, "song-a");
  assert.equal(validSync.sync?.guide?.section, null);

  const silentClickSync = buildBackingSyncPayload({
    scoreId: "song-a", revision: 3, bpm: 120, offset: 0.75,
    follow: { ...defaultFollow, click: false }, canFollow: true, metronomeGain: 0.8,
  });
  assert.deepEqual(silentClickSync.sync?.click, [4, 0], "silent click lane must stay allocated so toggling never restarts stream");

  const invalidBpmSync = buildBackingSyncPayload({
    scoreId: "song-a", revision: 3, bpm: 0, offset: 0,
    follow: defaultFollow, canFollow: true, metronomeGain: 0.8,
  });
  assert.equal(invalidBpmSync.sync, null);
  assert.equal(invalidBpmSync.warnMissingSync, true);

  // 2. AB loop boundary validation (stopped & active)
  const badB = computeStoppedLoopMark({ point: "B", cue: 5.0, duration: 60, startText: "", endText: "", hadStoredLoop: false });
  assert.equal(badB.ok, false);
  const narrowB = computeStoppedLoopMark({ point: "B", cue: 5.05, duration: 60, startText: "5", endText: "", hadStoredLoop: false });
  assert.equal(narrowB.ok, false);
  const okA = computeStoppedLoopMark({ point: "A", cue: 4.2, duration: 60, startText: "", endText: "", hadStoredLoop: false });
  assert.equal(okA.ok, true);
  if (okA.ok) assert.equal(okA.range, null);
  const okB = computeStoppedLoopMark({ point: "B", cue: 12.5, duration: 60, startText: "4.2", endText: "", hadStoredLoop: false });
  assert.equal(okB.ok, true);
  if (okB.ok) assert.deepEqual(okB.range, [4.2, 12.5]);

  const activeB = computeActiveLoopMark({ point: "B", position: 15.0, duration: 60, startText: "10", endText: "", hadActiveLoop: false });
  assert.equal(activeB.ok, true);
  if (activeB.ok) {
    assert.deepEqual(activeB.range, [10, 15]);
    assert.equal(activeB.shouldRestart, true);
  }
  const tooShort = computeActiveLoopMark({ point: "B", position: 0.02, duration: 0.05, startText: "", endText: "", hadActiveLoop: false });
  assert.equal(tooShort.ok, false);

  // 3. Controller: start, seek, rapid serialized ops & save failure, stale song drop, and R9 focus guards
  let nextGen = 1;
  let now = 1000;
  let clockSeconds: number | null = null;
  let clockDuration = 0;
  let audioAcquires = 0;
  let audioReleases = 0;
  const notices: { text: string; isError?: boolean }[] = [];
  const seeks: { scoreId: string; seconds: number; generation?: number }[] = [];
  const stops: string[] = [];
  const pauses: { paused: boolean; generation: number }[] = [];
  const cueStore = new Map<string, number>();
  let slowDurationA: ReturnType<typeof makeDeferred<number>> | null = null;
  let slowStartA: ReturnType<typeof makeDeferred<{ duration: number; position: number; guideVisits: []; guideFirstNote: number | null }>> | null = null;

  const ports: BackingControllerPorts = {
    beginBacking: async () => nextGen++,
    startBacking: async (req) => {
      if (slowStartA) {
        const pending = slowStartA;
        slowStartA = null;
        return pending.promise;
      }
      return { duration: 48, position: req.position ?? req.loopRange?.[0] ?? 0, guideVisits: [], guideFirstNote: 1.5 };
    },
    pauseBacking: async (paused, generation) => { pauses.push({ paused, generation }); },
    stopBacking: async (scoreId) => { stops.push(scoreId); },
    seekBacking: async (scoreId, _owner, seconds, generation) => { seeks.push({ scoreId, seconds, generation }); },
    backingPosition: async (scoreId, generation) => ({
      scoreId, generation: generation ?? 1, position: 8.5, finished: false, paused: false,
    }),
    backingDuration: async (scoreId) => {
      if (scoreId === "song-a" && slowDurationA) return slowDurationA.promise;
      return scoreId === "song-b" ? 32 : 48;
    },
    acquireAudio: async () => { audioAcquires += 1; },
    releaseAudio: () => { audioReleases += 1; },
    readMetronomeGain: () => 0.6,
    nowMs: () => now,
    getClockSeconds: () => clockSeconds,
    setClock: (patch) => {
      const resolved = typeof patch === "function" ? patch({ guide: null }) : patch;
      if (resolved.seconds !== undefined) clockSeconds = resolved.seconds;
      if (resolved.duration !== undefined) clockDuration = resolved.duration;
    },
    notify: (text, isError) => notices.push({ text, isError }),
    cueStore,
  };

  const flushMicrotasks = () => new Promise<void>((resolve) => setImmediate(resolve));
  const ctrl = createBackingController(ports, "song-a", "owner-1");
  slowDurationA = makeDeferred<number>();
  const unmountA = ctrl.mountScore("song-a");
  slowDurationA.resolve(48);
  await flushMicrotasks();
  assert.equal(ctrl.getSnapshot().duration, 48);
  assert.equal(ctrl.getSnapshot().backingError, null);
  assert.equal(clockDuration, 48);

  // C5-3: Missing/corrupted backing audio surfaces explicit backingError instead of failing silently
  const brokenBacking = createBackingController({
    ...ports,
    stopBacking: async () => {},
    releaseAudio: () => {},
    setClock: () => {},
    backingDuration: async () => { throw new Error("已保存的伴奏无法播放，可更换音频。"); },
  }, "song-missing", "owner-broken");
  const unmountBroken = brokenBacking.mountScore("song-missing");
  await flushMicrotasks();
  assert.equal(brokenBacking.getSnapshot().duration, undefined);
  assert.match(brokenBacking.getSnapshot().backingError ?? "", /无法播放/);
  unmountBroken();

  // Start with AB loop + pre-roll guideFirstNote
  await ctrl.togglePlayback({
    revision: 1, speed: 1, bpm: 120, offset: 0.5, volumePercent: 80,
    follow: defaultFollow, canFollow: true, loopRange: null,
    resolveLoopRange: () => [4, 12],
  });
  assert.equal(ctrl.getSnapshot().status, "playing");
  assert.equal(ctrl.getSnapshot().guideFirstNote, 1.5);
  assert.deepEqual(ctrl.getSnapshot().activeLoop, [4, 12]);
  assert.equal(clockSeconds, 4);
  assert.equal(audioAcquires, 1);
  const genA = ctrl.getPlaybackGeneration()!;

  // Seek updates clock + audio anchor
  now = 2500;
  await ctrl.seek(7.25);
  assert.equal(seeks.at(-1)?.seconds, 7.25);
  assert.equal(clockSeconds, 7.25);
  assert.equal(ctrl.getAudioAnchor()?.audioSeconds, 7.25);

  // Rapid serialized save failure surfaces error and clears busy cleanly
  await ctrl.runSerialized(async () => { throw new Error("保存失败：磁盘已满"); });
  assert.equal(ctrl.getSnapshot().busy, false);
  assert.match(notices.at(-1)?.text ?? "", /磁盘已满/);
  assert.equal(notices.at(-1)?.isError, true);

  // R9-A: Genuine transient focus loss -> focus gain resumes cleanly
  ctrl.handleAndroidPause(8.0, { position: 8.0, keepBacking: false, reason: "focus-transient", resumable: true });
  assert.equal(ctrl.getSnapshot().status, "paused");
  assert.equal(ctrl.getSnapshot().transientFocusPaused, true);
  assert.equal(ctrl.handleAndroidResume({ scoreId: "song-a", generation: genA, position: 8.0 }), true);
  assert.equal(ctrl.getSnapshot().status, "playing");
  assert.equal(ctrl.getSnapshot().transientFocusPaused, false);

  // R9-B: Transient focus loss -> user manually pauses/seeks -> late focus gain MUST NOT mis-resume
  ctrl.handleAndroidPause(9.0, { position: 9.0, keepBacking: false, reason: "focus-transient", resumable: true });
  assert.equal(ctrl.getSnapshot().transientFocusPaused, true);
  await ctrl.seek(9.5); // user interaction clears transientFocusPaused
  assert.equal(ctrl.getSnapshot().status, "paused");
  assert.equal(ctrl.getSnapshot().transientFocusPaused, false);
  assert.equal(
    ctrl.handleAndroidResume({ scoreId: "song-a", generation: genA, position: 9.5 }),
    false,
    "manual interaction during transient focus pause must block late focus-gain auto-resume",
  );
  assert.equal(ctrl.getSnapshot().status, "paused");

  // Resume playback manually so we can test headphone unplug & song switch
  await ctrl.togglePlayback({
    revision: 1, speed: 1, bpm: 120, offset: 0.5, volumePercent: 80,
    follow: defaultFollow, canFollow: true, loopRange: null, resolveLoopRange: () => null,
  });
  assert.equal(ctrl.getSnapshot().status, "playing");
  const genA2 = ctrl.getPlaybackGeneration()!;

  // R9-C: Headphone unplug (device-disconnected) -> late focus gain MUST NOT resume
  ctrl.handleAndroidPause(10.2, { position: 10.2, keepBacking: false, reason: "device-disconnected", resumable: false });
  assert.equal(ctrl.getSnapshot().status, "paused");
  assert.equal(ctrl.getSnapshot().transientFocusPaused, false);
  assert.equal(
    ctrl.handleAndroidResume({ scoreId: "song-a", generation: genA2, position: 10.2 }),
    false,
    "headphone unplug must block any late focus-gain resume",
  );

  // R9-D: Transient focus loss on song A + in-flight start on song A -> switch to song B -> stale results dropped!
  const delayedStartA = makeDeferred<{ duration: number; position: number; guideVisits: []; guideFirstNote: number | null }>();
  slowStartA = delayedStartA;
  const noticesBeforeSwitch = notices.length;
  const staleStartPromise = ctrl.runSerialized((op) =>
    ctrl.startPlayback(op, {
      revision: 1, loopRange: null, speed: 1, bpm: 120, offset: 0, volumePercent: 80,
      follow: defaultFollow, canFollow: true,
    }),
  );
  await flushMicrotasks();
  const stalePollRev = ctrl.getTransportRevision();
  unmountA();
  const unmountB = ctrl.mountScore("song-b");
  await flushMicrotasks();
  assert.equal(ctrl.getScoreId(), "song-b");
  assert.equal(ctrl.getSnapshot().duration, 32);

  // Resolve song A's stale start reply after switching to song B -> MUST be ignored without error!
  delayedStartA.resolve({ duration: 99, position: 20, guideVisits: [], guideFirstNote: 2 });
  await staleStartPromise;
  assert.equal(ctrl.getSnapshot().duration, 32, "stale song start reply must not overwrite new song duration");
  assert.equal(ctrl.getSnapshot().status, "stopped", "stale song start reply must not start playback on new song");
  assert.equal(notices.length, noticesBeforeSwitch, "cancelled stale start must not surface false error toast");
  assert.equal(
    ctrl.applyPollProgress(stalePollRev, genA2, { scoreId: "song-a", generation: genA2, position: 11, finished: false, paused: false }, 1, 48),
    "stale",
    "stale song poll must be rejected after song switch",
  );
  assert.equal(
    ctrl.handleAndroidResume({ scoreId: "song-a", generation: genA2, position: 10.2 }),
    false,
    "late focus-gain for previous song must never resume new song",
  );
  assert.ok(stops.includes("song-a"));
  assert.ok(audioReleases >= 1);
  unmountB();
}

function testPaperAndTabEditorsA5() {
  // 1. Synthetic score with Chinese lyrics, empty line, end-of-line BeforeChar/on-char chords, and complex tab techniques
  const syntheticScore: Score = {
    Title: "A5 合成测试谱",
    Artist: "测试乐手",
    OriginalKey: "G",
    SelectedKey: "G",
    Capo: 2,
    Bpm: 96,
    ColumnMode: 1,
    Lines: [
      {
        Text: "晚风吹过老吉他",
        AltLyrics: ["夜色落在琴弦上"],
        PartTitle: "主歌",
        Chords: [
          { Name: "G", Position: 0, BeforeChar: false },
          { Name: "D/F#", Position: 4, BeforeChar: true },
          { Name: "Em7", Position: 7, BeforeChar: false }, // end-of-line chord
        ],
      },
      {
        Text: "", // empty line with chord at position 0
        AltLyrics: [],
        Chords: [{ Name: "Cadd9", Position: 0, BeforeChar: false }],
      },
      {
        Text: "一串揉弦滑音过",
        AltLyrics: [],
        Chords: [{ Name: "D7", Position: 6, BeforeChar: true }],
      },
    ],
    TabSections: [
      {
        Title: "前奏",
        Kind: "Intro",
        TimeSignature: "4/4",
        ShowRhythmStems: true,
        Bars: [
          {
            ColumnCount: 4,
            Notes: [
              { StringIndex: 2, Column: 0, Fret: "7", GraceFret: "5", GraceLink: 1, Technique: 1 },
              { StringIndex: 1, Column: 2, Fret: "12", Technique: 2 },
            ],
            ColumnMetas: [{ Column: 0, Duration: 8, Dotted: true, IsRest: false }],
          },
          {
            ColumnCount: 4,
            Notes: [{ StringIndex: 0, Column: 0, Fret: "x" }],
            ColumnMetas: [],
          },
        ],
      },
    ],
  };

  // 2. Zoomed character slot extraction (Chinese chars + empty line + end-of-line slot)
  const zhSlots = extractZoomLineChars(syntheticScore.Lines[0].Text);
  assert.equal(zhSlots.length, 8, "7 Chinese chars + 1 end-of-line slot");
  assert.equal(zhSlots[0].position, 0);
  assert.equal(zhSlots[0].text, "晚");
  assert.equal(zhSlots[7].position, 7);
  assert.equal(zhSlots[7].text, "");
  const emptySlots = extractZoomLineChars(syntheticScore.Lines[1].Text);
  assert.deepEqual(emptySlots, [{ position: 0, text: "" }], "empty line still exposes position 0 slot");

  // 3. Drag-and-drop chord resolution preserves BeforeChar on moves and clears it on palette copies
  const movePayload = parseDraggedChordPayload(JSON.stringify({ line: 0, index: 1 }));
  assert.deepEqual(movePayload, { line: 0, index: 1 });
  const moved = resolveChordDropAction(movePayload!, { line: 2, position: 3 }, syntheticScore);
  assert.deepEqual(moved, {
    kind: "move", fromLine: 0, index: 1, position: 3, beforeChar: true, targetLine: 2,
  }, "moving a BeforeChar chord across lines must preserve BeforeChar");
  const sameSlot = resolveChordDropAction(movePayload!, { line: 0, position: 4 }, syntheticScore);
  assert.equal(sameSlot.kind, "noop", "dropping onto the same line & position is a no-op");
  const paletteDrop = resolveChordDropAction({ name: "Am7" }, { line: 1, position: 0 }, syntheticScore);
  assert.deepEqual(paletteDrop, {
    kind: "set", line: 1, name: "Am7", position: 0, beforeChar: false,
  });
  assert.equal(parseDraggedChordPayload("{invalid"), null);

  // 4. TabEditor multi-digit fret input, grace/slide-in arming, dead note x, cross-bar nav, and loop remapping
  const firstDigit = resolveTypedFretInput({
    key: "1", nowMs: 1000, gridCell: "0/0/1/2", section: 0, bar: 0, column: 1, stringIndex: 2,
  });
  assert.deepEqual(firstDigit.edit, { kind: "setFret", section: 0, bar: 0, column: 1, stringIndex: 2, fret: "1" });
  const secondDigit = resolveTypedFretInput({
    key: "2", nowMs: 1400, gridCell: "0/0/1/2", section: 0, bar: 0, column: 1, stringIndex: 2, previous: firstDigit.nextRecent,
  });
  assert.deepEqual(secondDigit.edit, { kind: "setFret", section: 0, bar: 0, column: 1, stringIndex: 2, fret: "12" },
    "digits within 900ms join into two-digit fret <= 36");
  const armedHammer = resolveArmedConnection({
    key: "h", link: 1, gridCell: "0/0/1/2", previous: secondDigit.nextRecent,
  });
  assert.deepEqual(armedHammer, { cell: "0/0/1/2", connection: { kind: "grace", fret: "12", link: 1 } });
  const hammered = resolveTypedFretInput({
    key: "1", nowMs: 1800, gridCell: "0/0/1/2", section: 0, bar: 0, column: 1, stringIndex: 2, armed: armedHammer!,
  });
  assert.deepEqual(hammered.edit, {
    kind: "setConnectedFret", section: 0, bar: 0, column: 1, stringIndex: 2, fret: 1,
    grace: { fret: "12", link: 1 },
  });
  const slideIn = resolveArmedConnection({ key: "/", link: 3, gridCell: "0/0/2/0", savedFret: "" });
  assert.deepEqual(slideIn, { cell: "0/0/2/0", connection: { kind: "slideIn" } });
  const deadCleared = resolveTypedFretInput({
    key: "x", nowMs: 2000, gridCell: "0/0/2/0", section: 0, bar: 0, column: 2, stringIndex: 0, armed: slideIn!,
  });
  assert.deepEqual(deadCleared.edit, { kind: "setFret", section: 0, bar: 0, column: 2, stringIndex: 0, fret: "x" },
    "dead note x must clear armed slide-in connection");

  const nextBarCell = computeNextGridCell({
    key: "ArrowRight", backwards: false, track: syntheticScore.TabSections[0],
    selectedBar: 0, selectedColumn: 3, columns: 4, stringIndex: 2,
  });
  assert.deepEqual(nextBarCell, { bar: 1, column: 0, stringIndex: 2 }, "ArrowRight crosses bar boundary cleanly");
  const prevBarCell = computeNextGridCell({
    key: "ArrowLeft", backwards: false, track: syntheticScore.TabSections[0],
    selectedBar: 1, selectedColumn: 0, columns: 4, stringIndex: 2,
  });
  assert.deepEqual(prevBarCell, { bar: 0, column: 3, stringIndex: 2 }, "ArrowLeft returns to last column of previous bar");

  const marked1 = computeNextMarkLoop(undefined, 0, 4, 1);
  assert.deepEqual(marked1?.bars, [1, 1]);
  const marked2 = computeNextMarkLoop(marked1?.bars, 0, 4, 3);
  assert.deepEqual(marked2?.bars, [1, 3]);
  assert.deepEqual(remapLoopAfterSingleBarEdit([1, 3], 0, 4, 1, true)?.bars, [2, 4]);
  assert.equal(remapLoopAfterSingleBarEdit([2, 2], 0, 4, 2, false), undefined);

  // 5. Screen editable layout vs static PNG / A4 PDF export layout parity (zero editor controls in static export)
  const ctx = {
    font: "",
    measureText: (text: string) => ({ width: Array.from(text).reduce((sum, ch) => sum + (ch.charCodeAt(0) > 127 ? 14 : 8), 0) }),
  };
  const canvas = { getContext: () => ctx } as unknown as HTMLCanvasElement;
  const printLayout = layoutScore(canvas, syntheticScore, { voicings: {}, mode: "name", overview: true, columnMode: 1 });
  const editableLayout = editableScoreLayout(printLayout);
  const reflowLayout = layoutScore(canvas, syntheticScore, { voicings: {}, mode: "name", overview: true, columnMode: 1, screenWidth: 420 });
  assert.equal(printLayout.pages.length, editableLayout.pages.length, "screen and static PNG/A4 PDF export must preserve page count");
  assert.equal(printLayout.pages[0].length, editableLayout.pages[0].length, "screen and static export must preserve wrapped blocks per page");
  assert.equal(printLayout.isReflow, false, "static export layout must never be reflow");
  assert.equal(reflowLayout.isReflow, true, "narrow reflow screen layout stays flagged away from static export");
  const exportTarget = buildExportTarget({ id: "a5-synth", revision: 1, score: syntheticScore, backing: null }, { printLayout });
  assert.equal(exportTarget?.kind, "full");
  assert.equal(exportTarget && exportTarget.kind === "full" ? exportTarget.printLayout : undefined, printLayout);
}

function testSettingsGuardsAndPracticeDockStatesA7() {
  // 1. Settings pending-reconcile guards: reconcile stays enabled while destructive ops stay disabled
  assert.deepEqual(resolveSettingsActionGuards(false, "恢复结果尚未核对"), {
    canReconcileRestore: true,
    destructiveDisabled: true,
    retryRefreshesDisabled: true,
  });
  assert.deepEqual(resolveSettingsActionGuards(true, "恢复结果尚未核对"), {
    canReconcileRestore: false,
    destructiveDisabled: true,
    retryRefreshesDisabled: true,
  });
  assert.deepEqual(resolveSettingsActionGuards(false, null), {
    canReconcileRestore: false,
    destructiveDisabled: false,
    retryRefreshesDisabled: false,
  });
  assert.equal(formatStorageBytes(512), "512 B");
  assert.equal(formatStorageBytes(2048), "2.0 KB");
  assert.equal(formatStorageBytes(3 * 1024 * 1024), "3.00 MB");

  // 2. PracticeDock transport modes across no-score/lyric-only, tab-only, mixed, and backing states
  const lyricOnly = resolvePracticeTransportKind({
    hasBacking: false, hasLyricContent: true, hasVisibleTabs: false, preferredMixedMode: "tab",
  });
  assert.equal(lyricOnly.kind, "scroll");
  assert.equal(lyricOnly.canChooseMixedMode, false);

  const tabOnly = resolvePracticeTransportKind({
    hasBacking: false, hasLyricContent: false, hasVisibleTabs: true, preferredMixedMode: "scroll",
  });
  assert.equal(tabOnly.kind, "tab");
  assert.equal(tabOnly.canChooseMixedMode, false);

  const mixedScroll = resolvePracticeTransportKind({
    hasBacking: false, hasLyricContent: true, hasVisibleTabs: true, preferredMixedMode: "scroll",
  });
  assert.equal(mixedScroll.kind, "scroll");
  assert.equal(mixedScroll.canChooseMixedMode, true);

  const mixedTab = resolvePracticeTransportKind({
    hasBacking: false, hasLyricContent: true, hasVisibleTabs: true, preferredMixedMode: "tab",
  });
  assert.equal(mixedTab.kind, "tab");
  assert.equal(mixedTab.canChooseMixedMode, true);

  const withBacking = resolvePracticeTransportKind({
    hasBacking: true, hasLyricContent: true, hasVisibleTabs: true, preferredMixedMode: "tab",
  });
  assert.equal(withBacking.kind, "backing");
  assert.equal(withBacking.canChooseMixedMode, false);
}

testDomainBarrelAndTransitionalExports();
testComposeExportLayoutBoundary();
testPreferencesMigrationAndPlatformFallbacks();
testPaperAndTabEditorsA5();
testSettingsGuardsAndPracticeDockStatesA7();
void Promise.all([
  testTunerDeviceLifecycleAndCleanup(),
  testTheorySessionQuizGradingProgressAndStaleTasks(),
  testLanTransferSessionCleanupAndRaces(),
  testDrillFlowAndPlaybackLifecycleA2(),
  testTheoryStudioAuditionAndLickCompilerA3(),
  testBackingPlaybackAndFocusGuardsA4(),
]).then(() => {
  console.log("FEATURE_DOMAINS_P15_PASS");
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
