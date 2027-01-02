import assert from "node:assert/strict";
import type { StudioSessionKey, ToneAssetMeta, ToneCatalog, TonePresetSpec } from "../src/api/tone-types";
import {
  applyImportedAssetToDraft,
  applyMacroToPreset,
  buildToneSelectGroups,
  categoryLabel,
  clonePreset,
  formatAssetSize,
  isDspAssetsChanged,
  isPresetDirty,
  isStage1Changed,
  preparePresetForSave,
  rebindDraftForDeletedAsset,
  resolveActiveToneKey,
  resolveProgramAfterSf2Inspect,
  sanitizePresetTitle,
  saveTonePackWithPorts,
  toneLabelForKey,
} from "../src/services/tone-service";
import { createToneStudioSession } from "../src/services/tone-studio-session";
import { isValidToneKey, toneCategoryForKey } from "../src/session";
import { readComposeTonePreference } from "../src/services/preferences";

function samplePreset(): TonePresetSpec {
  return {
    schemaVersion: 1,
    minEngineVersion: "2.2.0",
    id: "builtin:steel-warm-fingerstyle",
    name: "温暖指弹",
    author: "弦笺",
    category: "steel",
    favorite: false,
    builtin: true,
    source: {
      kind: "builtin",
      assetId: "builtin:steel",
      assetSha256: null,
      bank: 0,
      program: 25,
      sourceTrait: "acoustic_dry",
    },
    performance: {
      sustainMode: "natural_ring",
      pickIntensity: 0.44,
      velocitySpread: 0.65,
      strumTightness: 0.45,
      palmMuteDepth: 0.68,
      roundRobin: true,
      humanizeTimingMs: 2.2,
    },
    dsp: {
      bypass: false,
      legacyClassic: false,
      macro: { brightness: 0.5, body: 0.5, dynamics: 0.5, space: 0.25, drive: 0 },
      eq: { hpfHz: 70, lowDb: 0, midHz: 400, midDb: 0, highDb: 0, presenceDb: 0 },
      compressor: { amount: 0.25 },
      amp: { mode: "off", namAssetId: null, gain: 0, tone: 0.5 },
      cabinetIr: { assetId: "builtin:ir-dreadnought", mix: 0.34 },
      modulation: { chorusMix: 0, delayMix: 0, delaySubdivision: "dotted8" },
      reverb: { mix: 0.18, roomSize: 0.42, damping: 0.55 },
      stereoWidth: 0.35,
    },
  };
}

export async function runToneServiceTests() {
  const base = samplePreset();
  const bright = applyMacroToPreset(base, { brightness: 0.85, space: 0.6 });
  assert.ok(bright.dsp.eq.highDb > base.dsp.eq.highDb);
  assert.ok(bright.dsp.reverb.mix > base.dsp.reverb.mix);
  assert.equal(isStage1Changed(base, bright), false, "EQ/space changes stay on zero-latency Stage 2");
  assert.equal(isDspAssetsChanged(base, bright), false);
  assert.equal(isPresetDirty(base, bright), true);

  const harder = applyMacroToPreset(base, { dynamics: 0.9 });
  assert.equal(isStage1Changed(base, harder), true, "pickIntensity change triggers Stage 1 dry update");

  const withIr = clonePreset(base);
  withIr.dsp.cabinetIr.assetId = "asset:ir:deadbeef";
  assert.equal(isDspAssetsChanged(base, withIr), true);

  const electric = clonePreset(base);
  electric.category = "overdrive";
  const rock = applyMacroToPreset(electric, { drive: 0.9 });
  assert.equal(rock.dsp.amp.mode, "lead");

  assert.equal(categoryLabel("steel"), "民谣木吉他");
  assert.equal(formatAssetSize(512), "512 B");
  assert.equal(formatAssetSize(2048), "2.0 KiB");
  assert.equal(formatAssetSize(2 * 1024 * 1024), "2.00 MiB");
  assert.equal(sanitizePresetTitle("  \n老李的指弹\t "), "老李的指弹");
  assert.equal(sanitizePresetTitle("   "), "我的自定义音色");

  // T02: Importing SF2 / IR / NAM preserves unsaved EQ/DSP tweaks on draft
  const tuned = clonePreset(base);
  tuned.dsp.eq.lowDb = 6.0;
  tuned.dsp.reverb.mix = 0.42;

  const sf2Meta: ToneAssetMeta = {
    id: "asset:sf2:1111222233334444",
    kind: "sf2",
    name: "CustomAcoustic.sf2",
    sha256: "1111222233334444".repeat(4),
    bytes: 1_048_576,
    createdAt: 1,
    summary: "2 个预设",
  };
  const afterSf2 = applyImportedAssetToDraft(tuned, "sf2", sf2Meta, [
    {
      bank: 0,
      program: 25,
      name: "Steel",
      minKey: 36,
      maxKey: 88,
      missingGuitarNotes: 0,
      velocityLayers: 3,
      silent: false,
      recommendedCategory: "steel",
    },
  ]);
  assert.equal(afterSf2.dsp.eq.lowDb, 6.0, "T02: SF2 import must preserve unsaved EQ lowDb");
  assert.equal(afterSf2.dsp.reverb.mix, 0.42, "T02: SF2 import must preserve unsaved reverb");
  assert.equal(afterSf2.source.kind, "external");
  assert.equal(afterSf2.source.assetId, sf2Meta.id);

  const irMeta: ToneAssetMeta = {
    id: "asset:ir:aaaa222233334444",
    kind: "ir",
    name: "MartinBody.wav",
    sha256: "aaaa222233334444".repeat(4),
    bytes: 16_384,
    createdAt: 2,
    summary: "12.0 ms · 48 kHz",
  };
  const afterIr = applyImportedAssetToDraft(afterSf2, "ir", irMeta);
  assert.equal(afterIr.dsp.eq.lowDb, 6.0, "T02: IR import must preserve unsaved EQ");
  assert.equal(afterIr.dsp.cabinetIr.assetId, irMeta.id);
  assert.ok(afterIr.dsp.cabinetIr.mix >= 0.75);

  const namMeta: ToneAssetMeta = {
    id: "asset:nam:bbbb222233334444",
    kind: "nam",
    name: "TwinClean.nam",
    sha256: "bbbb222233334444".repeat(4),
    bytes: 65_536,
    createdAt: 3,
    summary: "WaveNet · 48000 Hz",
  };
  const afterNam = applyImportedAssetToDraft(afterIr, "nam", namMeta);
  assert.equal(afterNam.dsp.eq.lowDb, 6.0, "T02: NAM import must preserve unsaved EQ");
  assert.equal(afterNam.dsp.amp.mode, "nam");
  assert.equal(afterNam.dsp.amp.namAssetId, namMeta.id);

  // Rebinding a deleted asset keeps all unrelated unsaved tuning intact
  const rebound = rebindDraftForDeletedAsset(afterNam, namMeta.id);
  assert.equal(rebound.dsp.eq.lowDb, 6.0);
  assert.equal(rebound.dsp.amp.namAssetId, null);
  assert.equal(rebound.dsp.amp.mode, "edge");
  assert.equal(rebound.dsp.cabinetIr.assetId, irMeta.id);

  // P1-1: Stopping while a preset switch is in flight MUST immediately clear loopLoading & never freeze UI
  const deferredStarts: (() => void)[] = [];
  const startCalls: string[] = [];
  const dspCalls: { lowDb: number; assetsChanged: boolean; version: number }[] = [];
  const stage1Calls: { pickIntensity: number; lowDb: number; irAssetId: string | null; version: number }[] = [];
  const abCalls: string[] = [];
  let pendingTimer: (() => void) | null = null;
  let stopCount = 0;

  const session = createToneStudioSession({
    startLoop: (req) => {
      startCalls.push(req.draft.id);
      return new Promise<void>((resolve) => {
        deferredStarts.push(resolve);
      });
    },
    updateDsp: async (draft, assetsChanged, version) => {
      dspCalls.push({ lowDb: draft.dsp.eq.lowDb, assetsChanged, version });
    },
    updateStage1: async (draft, version) => {
      stage1Calls.push({
        pickIntensity: draft.performance.pickIntensity,
        lowDb: draft.dsp.eq.lowDb,
        irAssetId: draft.dsp.cabinetIr.assetId,
        version,
      });
    },
    setAb: async (mode) => {
      abCalls.push(mode);
    },
    setPaused: async () => {},
    stopLoop: async () => {
      stopCount += 1;
    },
    onStateChange: () => {},
    onError: (err) => {
      throw err;
    },
    scheduleTimer: (fn) => {
      pendingTimer = fn;
      return 1;
    },
    clearTimer: () => {
      pendingTimer = null;
    },
  });

  const makeReq = (preset: TonePresetSpec) => ({
    template: "arpeggio" as const,
    scoreId: null,
    revision: null,
    section: null,
    loopBars: null,
    bpm: 100,
    baseline: preset,
    draft: preset,
    abMode: "draft_b" as const,
  });

  const p1 = session.startLoop(makeReq(base));
  assert.equal(session.getState().loopLoading, true);
  deferredStarts[0]();
  await p1;
  assert.deepEqual(session.getState(), { playing: true, paused: false, loopLoading: false, lastError: null });

  // Switch to another preset (in flight), then click Stop BEFORE it finishes
  const other = clonePreset(base);
  other.id = "builtin:steel-crisp-strum";
  const p2 = session.startLoop(makeReq(other));
  assert.equal(session.getState().loopLoading, true);

  session.stop();
  assert.deepEqual(
    session.getState(),
    { playing: false, paused: false, loopLoading: false, lastError: null },
    "P1-1: stop during in-flight switch must immediately clear loopLoading",
  );
  assert.ok(stopCount >= 1);

  // Resolving the superseded switch MUST NOT re-enable playing or freeze loopLoading
  deferredStarts[1]();
  await p2;
  assert.deepEqual(session.getState(), { playing: false, paused: false, loopLoading: false, lastError: null });

  // P1-2: Adjust pickIntensity (Stage 1 debounce) then immediately lowDb = +6 dB (Stage 2)
  const p3 = session.startLoop(makeReq(base));
  deferredStarts[2]();
  await p3;
  const afterPick = clonePreset(base);
  afterPick.performance.pickIntensity = 0.85;
  session.onDraftChanged(base, afterPick);
  assert.ok(pendingTimer !== null, "Stage 1 debounce timer should be armed");

  const afterEq = clonePreset(afterPick);
  afterEq.dsp.eq.lowDb = 6.0;
  session.onDraftChanged(afterPick, afterEq);
  assert.equal(dspCalls.at(-1)?.lowDb, 6.0);

  // Fire debounced Stage 1 timer: MUST carry latest lowDb=6.0 and monotonic draftVersion
  pendingTimer?.();
  assert.equal(stage1Calls.length, 1);
  assert.equal(stage1Calls[0].pickIntensity, 0.85);
  assert.equal(stage1Calls[0].lowDb, 6.0, "P1-2: debounced Stage 1 must read latest draftRef, not stale lowDb=0");
  assert.ok(stage1Calls[0].version > (dspCalls.at(-1)?.version ?? 0));

  // P1-2 (round 3): Editing EQ + A/B mode WHILE startLoop is loading MUST reconcile upon resolve
  session.stop();
  const dspCountBeforeLoad = dspCalls.length;
  const abCountBeforeLoad = abCalls.length;
  const pLoad = session.startLoop(makeReq(base));
  assert.equal(session.getState().loopLoading, true);
  assert.equal(session.getState().playing, false);

  const editedDuringLoad = clonePreset(base);
  editedDuringLoad.dsp.eq.lowDb = 6.0;
  session.onDraftChanged(base, editedDuringLoad);
  session.setAb("baseline_a");
  assert.equal(dspCalls.length, dspCountBeforeLoad, "should wait for startLoop before sending live DSP");
  assert.equal(abCalls.length, abCountBeforeLoad, "should wait for startLoop before sending live A/B");

  deferredStarts.at(-1)?.();
  await pLoad;
  assert.deepEqual(session.getState(), { playing: true, paused: false, loopLoading: false, lastError: null });
  assert.equal(abCalls.at(-1), "baseline_a", "P1-2: A/B mode changed during loading must reconcile");
  assert.equal(dspCalls.at(-1)?.lowDb, 6.0, "P1-2: EQ changed during loading must reconcile");
  assert.equal(dspCalls.at(-1)?.assetsChanged, false);

  // P1-2 (round 3b): Editing Stage 1 + IR + EQ while switching presets (playing=true, loopLoading=true)
  const stage1CountBeforeSwitch = stage1Calls.length;
  const pSwitchLoad = session.startLoop(makeReq(other));
  assert.equal(session.getState().loopLoading, true);
  const editedDuringSwitch = clonePreset(other);
  editedDuringSwitch.performance.pickIntensity = 0.92;
  editedDuringSwitch.dsp.eq.lowDb = 4.0;
  editedDuringSwitch.dsp.cabinetIr.assetId = "builtin:ir-om";
  session.onDraftChanged(other, editedDuringSwitch);
  deferredStarts.at(-1)?.();
  await pSwitchLoad;
  assert.equal(stage1Calls.length, stage1CountBeforeSwitch + 1);
  assert.equal(stage1Calls.at(-1)?.pickIntensity, 0.92);
  assert.equal(stage1Calls.at(-1)?.lowDb, 4.0);
  assert.equal(stage1Calls.at(-1)?.irAssetId, "builtin:ir-om");

  // P2-2: Unified preset switching (pack import / preset delete) restarts preview when playing
  const importedElectric = clonePreset(base);
  importedElectric.id = "usr-imported-electric";
  importedElectric.category = "electric";
  const startsBeforeImport = startCalls.length;
  session.switchPreset(importedElectric, true, (_a, b) => makeReq(b));
  assert.equal(startCalls.length, startsBeforeImport + 1, "P2-2: switching via pack import/delete must restart active preview");
  assert.equal(startCalls.at(-1), "usr-imported-electric");
  deferredStarts.at(-1)?.();

  // P1-4 (frontend): saving a quick-slot preset (`usr-slot-*`) always clears ID to fork independently
  const slotDraft = clonePreset(base);
  slotDraft.id = "usr-slot-steel";
  slotDraft.builtin = false;
  slotDraft.author = "快捷音色槽";
  slotDraft.name = "快捷木吉他 (My.sf2)";
  const preparedSlotSave = preparePresetForSave(slotDraft, false);
  assert.equal(preparedSlotSave.id, "", "P1-4: quick-slot save must clear usr-slot-* ID to create an independent preset");
  assert.equal(preparedSlotSave.author, "用户自定义");

  // P1-1: Disposed session is detectable via isDisposed() and refuses further startLoop calls
  assert.equal(session.isDisposed(), false);
  session.dispose();
  assert.equal(session.isDisposed(), true);
  const startsBeforeDisposedCall = startCalls.length;
  await session.startLoop(makeReq(base));
  assert.equal(startCalls.length, startsBeforeDisposedCall, "P1-1: disposed session must never start new loops");

  // P1-2 (round 4) & P1-1 / P2-1 (round 5): SessionGate simulation verifying:
  // 1) Closing Studio #1 while loading and reopening #2: late #1 resolve MUST NOT stop #2
  // 2) Switching 1 -> 2 and clicking Stop BEFORE 2 reaches Rust MUST stop still-active 1 AND reject late 2
  // 3) Reloaded WebView gets a fresh clientId and starts cleanly at seq = 1
  let backendOwner: StudioSessionKey | null = null;
  const cancelledUpTo = new Map<string, number>();
  const highestStarted = new Map<string, number>();
  const backendStops: (StudioSessionKey | undefined)[] = [];
  const startResolvers: (() => void)[] = [];

  const simulateStart = (session?: StudioSessionKey | null) => {
    if (!session) { backendOwner = null; return true; }
    const c = cancelledUpTo.get(session.clientId) ?? 0;
    const h = highestStarted.get(session.clientId) ?? 0;
    if (session.seq <= c || session.seq < h) return false;
    highestStarted.set(session.clientId, session.seq);
    backendOwner = session;
    return true;
  };
  const simulateStop = (session?: StudioSessionKey) => {
    backendStops.push(session);
    if (!session) { backendOwner = null; return; }
    cancelledUpTo.set(session.clientId, Math.max(cancelledUpTo.get(session.clientId) ?? 0, session.seq));
    if (backendOwner && backendOwner.clientId === session.clientId && backendOwner.seq <= session.seq) {
      backendOwner = null;
    }
  };

  const makeScopedPorts = (deferBackendClaim = false) => ({
    startLoop: (req: ReturnType<typeof makeReq> & { session?: StudioSessionKey | null }) =>
      new Promise<void>((resolve) => {
        if (!deferBackendClaim) simulateStart(req.session);
        startResolvers.push(() => {
          if (deferBackendClaim) simulateStart(req.session);
          resolve();
        });
      }),
    updateDsp: async () => {},
    updateStage1: async () => {},
    setAb: async () => {},
    setPaused: async () => {},
    stopLoop: async (s?: StudioSessionKey) => { simulateStop(s); },
    onStateChange: () => {},
    onError: (err: unknown) => { throw err; },
  });

  // Case A: Close #1 while loading -> reopen #2 -> late #1 resolves -> #2 stays playing
  const studioA = createToneStudioSession(makeScopedPorts());
  const pA = studioA.startLoop(makeReq(base));
  const keyA = backendOwner;
  assert.ok(keyA !== null);
  studioA.dispose();
  assert.equal(backendOwner, null);

  const studioB = createToneStudioSession(makeScopedPorts());
  assert.notEqual(studioA.getClientId(), studioB.getClientId(), "P2-1: distinct sessions must get distinct clientIds");
  const nylonPreset = clonePreset(base);
  nylonPreset.id = "builtin:nylon-warm";
  nylonPreset.category = "nylon";
  const pB = studioB.startLoop(makeReq(nylonPreset));
  const keyB = backendOwner;
  assert.ok(keyB !== null && keyB.clientId === studioB.getClientId());
  startResolvers[1]();
  await pB;
  assert.equal(studioB.getState().playing, true);

  startResolvers[0]();
  await pA;
  assert.deepEqual(backendStops.at(-1), keyA, "disposed session must scope stopLoop to its own (clientId, seq)");
  assert.deepEqual(backendOwner, keyB, "stale stopLoop(keyA) must NOT stop active studioB");
  studioB.dispose();

  // Case B (P1-1 round 5): Playing seq 1, switch to seq 2 (not yet claimed on Rust!), click Stop ->
  // MUST halt seq 1 immediately AND reject late seq 2 when it arrives!
  const studioC = createToneStudioSession(makeScopedPorts(true));
  const pC1 = studioC.startLoop(makeReq(base));
  startResolvers.at(-1)?.(); // seq 1 claims & resolves
  await pC1;
  assert.equal(backendOwner?.clientId, studioC.getClientId());
  assert.equal(backendOwner?.seq, 1);

  const pC2 = studioC.startLoop(makeReq(nylonPreset)); // seq 2 NOT YET claimed on backend (owner is STILL seq 1!)
  assert.equal(backendOwner?.seq, 1, "backend still owns seq 1 before seq 2 arrives");
  studioC.stop(); // User clicks Stop!
  assert.equal(backendOwner, null, "P1-1: stop() during in-flight switch MUST immediately halt seq 1 on backend");
  startResolvers.at(-1)?.(); // seq 2 finally arrives at backend -> MUST be rejected as cancelled!
  await pC2;
  assert.equal(backendOwner, null, "P1-1: late cancelled seq 2 must NOT start playback");
  // Next play on same controller (seq 4 > cancelled 2) works cleanly!
  const pC3 = studioC.startLoop(makeReq(nylonPreset));
  startResolvers.at(-1)?.();
  await pC3;
  assert.equal(backendOwner?.clientId, studioC.getClientId());
  assert.equal(studioC.getState().playing, true);
  studioC.dispose();

  // Case C (P2-1 round 5): Simulated WebView reload creates fresh controller starting at seq 1 -> succeeds!
  const studioReloaded = createToneStudioSession(makeScopedPorts());
  assert.notEqual(studioReloaded.getClientId(), studioC.getClientId());
  const pReloaded = studioReloaded.startLoop(makeReq(base));
  assert.equal(backendOwner?.clientId, studioReloaded.getClientId());
  assert.equal(backendOwner?.seq, 1);
  startResolvers.at(-1)?.();
  await pReloaded;
  assert.equal(studioReloaded.getState().playing, true);
  studioReloaded.dispose();

  // P2-1 (round 4): Preset switch failure resets playing/paused/loopLoading so Play & Retry work cleanly
  let shouldFailStart = false;
  let pauseCallCount = 0;
  let reportedError: unknown = null;
  const errSession = createToneStudioSession({
    startLoop: async () => {
      if (shouldFailStart) throw new Error("SF2 文件损坏");
    },
    updateDsp: async () => {},
    updateStage1: async () => {},
    setAb: async () => {},
    setPaused: async () => { pauseCallCount += 1; },
    stopLoop: async () => {},
    onStateChange: () => {},
    onError: (err) => { reportedError = err; },
  });
  await errSession.startLoop(makeReq(base));
  assert.equal(errSession.getState().playing, true);

  shouldFailStart = true;
  await errSession.startLoop(makeReq(other));
  assert.deepEqual(
    errSession.getState(),
    { playing: false, paused: false, loopLoading: false, lastError: "Error: SF2 文件损坏" },
    "P2-1: failed preset switch must clear playing/paused/loopLoading and expose lastError",
  );
  assert.ok(reportedError instanceof Error);
  errSession.togglePause();
  assert.equal(pauseCallCount, 0, "P2-1: Play button after failure must not send Pause to stopped backend");

  shouldFailStart = false;
  await errSession.startLoop(makeReq(other));
  assert.deepEqual(errSession.getState(), { playing: true, paused: false, loopLoading: false, lastError: null });
  errSession.dispose();

  // P2-2 (round 4): Modifying score loop bar range WHILE initial startLoop is still loading restarts with new range
  const rangeStarts: ([number, number] | null | undefined)[] = [];
  const rangeResolvers: (() => void)[] = [];
  const rangeSession = createToneStudioSession({
    startLoop: (req) => {
      rangeStarts.push(req.loopBars);
      return new Promise<void>((resolve) => { rangeResolvers.push(resolve); });
    },
    updateDsp: async () => {},
    updateStage1: async () => {},
    setAb: async () => {},
    setPaused: async () => {},
    stopLoop: async () => {},
    onStateChange: () => {},
    onError: (err) => { throw err; },
  });
  const makeScoreReq = (bars: [number, number]) => ({
    ...makeReq(base),
    template: "score" as const,
    scoreId: "s1",
    revision: 1,
    section: 0,
    loopBars: bars,
  });
  const pRange1 = rangeSession.startLoop(makeScoreReq([0, 1]));
  assert.equal(rangeSession.getState().loopLoading, true);
  assert.equal(rangeSession.getState().playing, false);

  // User changes loop bars to 3-4 ([2, 3]) BEFORE bars 1-2 finish loading!
  rangeSession.restartIfActive(() => makeScoreReq([2, 3]));
  assert.deepEqual(rangeStarts, [[0, 1], [2, 3]], "P2-2: loop range edit during loading must immediately restart with [2, 3]");
  rangeResolvers[0](); // Superseded [0, 1] finishes first -> stays loading!
  await pRange1;
  assert.equal(rangeSession.getState().loopLoading, true);
  assert.equal(rangeSession.getState().playing, false);

  rangeResolvers[1](); // New [2, 3] finishes -> playing!
  await Promise.resolve();
  assert.deepEqual(rangeSession.getState(), { playing: true, paused: false, loopLoading: false, lastError: null });
  rangeSession.dispose();

  // P2-3: Android pack export cancels cleanly without toast and confirms writeFile before success message
  const messages: string[] = [];
  let writeCalled = false;
  const cancelledSaved = await saveTonePackWithPorts(base, false, {
    desktopDialog: false,
    androidPractice: true,
    chooseSaveDestination: async () => null, // User cancels Android picker
    exportPackToPath: async () => {
      throw new Error("desktop path export must not run on Android");
    },
    exportPackBytes: async () => new ArrayBuffer(16),
    writeFile: async () => {
      writeCalled = true;
    },
    message: (t) => messages.push(t),
  });
  assert.equal(cancelledSaved, false);
  assert.equal(writeCalled, false);
  assert.equal(messages.length, 0, "P2-3: cancelled Android picker must not emit success toast");

  const events: string[] = [];
  const confirmedSaved = await saveTonePackWithPorts(base, false, {
    desktopDialog: false,
    androidPractice: true,
    chooseSaveDestination: async () => "content://com.android.externalstorage/tone.zip",
    exportPackToPath: async () => 0,
    exportPackBytes: async () => new ArrayBuffer(32),
    writeFile: async (uri, bytes) => {
      assert.ok(uri.startsWith("content://"));
      assert.equal(bytes.byteLength, 32);
      events.push("writeFile");
    },
    message: () => events.push("message"),
  });
  assert.equal(confirmedSaved, true);
  assert.deepEqual(events, ["writeFile", "message"], "P2-3: success toast must only fire after writeFile completes");

  // D1: Switching external SF2 aligns (bank, program) when current (0, 0) is absent in the target SF2
  const extDraft = clonePreset(base);
  extDraft.category = "nylon";
  extDraft.source.kind = "external";
  extDraft.source.assetId = "asset:sf2:custombank";
  extDraft.source.bank = 0;
  extDraft.source.program = 0;
  const bankPrograms = [
    {
      bank: 0, program: 10, name: "SilentPad", minKey: 60, maxKey: 72,
      missingGuitarNotes: 30, velocityLayers: 1, silent: true, recommendedCategory: null,
    },
    {
      bank: 0, program: 24, name: "Concert Nylon", minKey: 40, maxKey: 88,
      missingGuitarNotes: 0, velocityLayers: 3, silent: false, recommendedCategory: "nylon",
    },
    {
      bank: 0, program: 25, name: "Steel Guitar", minKey: 40, maxKey: 88,
      missingGuitarNotes: 0, velocityLayers: 3, silent: false, recommendedCategory: "steel",
    },
  ];
  assert.deepEqual(
    resolveProgramAfterSf2Inspect(extDraft, bankPrograms),
    { bank: 0, program: 24 },
    "D1: missing (0, 0) must auto-align to non-silent category-recommended program (0, 24)",
  );
  extDraft.source.program = 24;
  assert.equal(
    resolveProgramAfterSf2Inspect(extDraft, bankPrograms),
    null,
    "D1: already-valid (bank, program) must return null without triggering unnecessary Stage 1 re-render",
  );
  extDraft.category = "overdrive";
  extDraft.source.program = 99;
  assert.deepEqual(
    resolveProgramAfterSf2Inspect(extDraft, bankPrograms),
    { bank: 0, program: 24 },
    "D1: when no exact category match exists, pick first non-silent preset rather than silent slot 10",
  );

  // Leading + trailing DSP knob throttle coalescing (45 ms window)
  let fakeNow = 1000;
  let nextTimerId = 1;
  const fakeTimers = new Map<number, () => void>();
  const throttledDsp: { lowDb: number; assetsChanged: boolean; version: number }[] = [];
  const throttledSession = createToneStudioSession({
    startLoop: async () => {},
    updateDsp: async (draft, assetsChanged, version) => {
      throttledDsp.push({ lowDb: draft.dsp.eq.lowDb, assetsChanged, version });
    },
    updateStage1: async () => {},
    setAb: async () => {},
    setPaused: async () => {},
    stopLoop: async () => {},
    onStateChange: () => {},
    onError: (err) => { throw err; },
    dspThrottleMs: 45,
    nowMs: () => fakeNow,
    scheduleTimer: (fn) => {
      const id = nextTimerId++;
      fakeTimers.set(id, fn);
      return id;
    },
    clearTimer: (id) => { fakeTimers.delete(id); },
  });
  await throttledSession.startLoop(makeReq(base));

  let prevDrag = clonePreset(base);
  for (let step = 1; step <= 6; step++) {
    fakeNow += 5; // 5 ms per mousemove tick (200 Hz drag)
    const nextDrag = clonePreset(prevDrag);
    nextDrag.dsp.eq.lowDb = step;
    throttledSession.onDraftChanged(prevDrag, nextDrag);
    prevDrag = nextDrag;
  }
  assert.equal(throttledDsp.length, 1, "leading edge emits immediately, rapid ticks coalesce");
  assert.equal(throttledDsp[0].lowDb, 1);
  assert.equal(fakeTimers.size, 1, "trailing throttle timer should be pending");
  fakeNow += 45;
  for (const fn of [...fakeTimers.values()]) { fakeTimers.clear(); fn(); }
  assert.equal(throttledDsp.length, 2, "trailing edge delivers final knob value");
  assert.equal(throttledDsp[1].lowDb, 6);

  // Asset change immediately cancels pending DSP throttle and sends right away
  fakeNow += 5;
  const quickEq = clonePreset(prevDrag);
  quickEq.dsp.eq.lowDb = 5;
  throttledSession.onDraftChanged(prevDrag, quickEq);
  assert.equal(throttledDsp.length, 2, "within throttle window");
  const irSwap = clonePreset(quickEq);
  irSwap.dsp.cabinetIr.assetId = "builtin:ir-om";
  throttledSession.onDraftChanged(quickEq, irSwap);
  assert.equal(throttledDsp.length, 3, "IR asset swap bypasses throttle immediately");
  assert.equal(throttledDsp[2].assetsChanged, true);
  assert.equal(throttledDsp[2].lowDb, 5);
  assert.equal(fakeTimers.size, 0, "pending DSP throttle timer cancelled on asset swap");
  throttledSession.dispose();

  // ToneSelect catalog grouping & resolution (end-to-end linkage)
  const nylonBuiltin = clonePreset(base);
  nylonBuiltin.id = "builtin:nylon-warm";
  nylonBuiltin.name = "温润尼龙";
  nylonBuiltin.category = "nylon";
  const customTone = clonePreset(base);
  customTone.id = "usr-my-fingerstyle";
  customTone.name = "我的指弹";
  customTone.builtin = false;
  const catalog: ToneCatalog = {
    presets: [base, nylonBuiltin, customTone],
    assets: [],
    builtinIrs: [],
    categoryDefaults: { steel: "usr-my-fingerstyle", nylon: "builtin:nylon-warm" },
    readOnly: false,
  };
  const groups = buildToneSelectGroups(catalog);
  assert.equal(groups[0].category, "custom", "custom user presets appear first");
  assert.equal(groups[0].items[0].value, "usr-my-fingerstyle");
  assert.equal(groups[1].category, "steel");
  assert.equal(groups[2].category, "nylon");
  assert.equal(buildToneSelectGroups(null)[0].items.length, 4, "null catalog falls back to 4 legacy categories");

  assert.equal(resolveActiveToneKey("steel", catalog), "usr-my-fingerstyle", "category resolves to its active default");
  assert.equal(resolveActiveToneKey("builtin:nylon-warm", catalog), "builtin:nylon-warm");
  assert.equal(resolveActiveToneKey("usr-deleted-nylon", catalog), "builtin:nylon-warm", "deleted custom ID falls back cleanly");
  assert.equal(toneLabelForKey("usr-my-fingerstyle", catalog), "我的指弹");
  assert.equal(isValidToneKey("builtin:electric-ambient"), true);
  assert.equal(isValidToneKey("usr-my_tone-1"), true);
  assert.equal(isValidToneKey("invalid key with spaces"), false);
  assert.equal(toneCategoryForKey("builtin:nylon-warm"), "nylon");
  assert.equal(toneCategoryForKey("builtin:overdrive-rock"), "overdrive");
  assert.equal(toneCategoryForKey("builtin:electric-clean"), "electric");

  // Predicate-based preference reader preserves full preset IDs across reloads
  const mem = new Map<string, string>([["stringnote.composeTone", "usr-my-fingerstyle"]]);
  const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); } };
  assert.equal(readComposeTonePreference(isValidToneKey, "steel", storage), "usr-my-fingerstyle");
  mem.set("stringnote.composeTone", "bad value!");
  assert.equal(readComposeTonePreference(isValidToneKey, "steel", storage), "steel");

  // Host-stop event & A/B auto-start / stale-session recovery
  let hostBackendAlive = true;
  const abStartedModes: string[] = [];
  const abPausedCalls: boolean[] = [];
  const abSession = createToneStudioSession({
    startLoop: async (req) => {
      hostBackendAlive = true;
      abStartedModes.push(req.abMode ?? "draft_b");
    },
    updateDsp: async () => {},
    updateStage1: async () => {},
    setAb: async () => hostBackendAlive,
    setPaused: async (paused) => {
      abPausedCalls.push(paused);
      return hostBackendAlive;
    },
    stopLoop: async () => { hostBackendAlive = false; },
    onStateChange: () => {},
    onError: (err) => { throw err; },
  });
  // Clicking A while stopped auto-starts loop in baseline_a
  abSession.setAb("baseline_a", () => makeReq(base));
  await Promise.resolve();
  assert.deepEqual(abStartedModes, ["baseline_a"]);
  assert.equal(abSession.getState().playing, true);

  // Clicking B while paused resumes playback
  abSession.togglePause();
  assert.equal(abSession.getState().paused, true);
  abSession.setAb("draft_b", () => makeReq(base));
  assert.equal(abSession.getState().paused, false);
  assert.equal(abPausedCalls.at(-1), false);

  // Host preemption event for another client is ignored; matching event stops session cleanly
  abSession.handleHostStopped({ clientId: "other-client", seq: 1 });
  assert.equal(abSession.getState().playing, true);
  abSession.handleHostStopped({ clientId: abSession.getClientId(), seq: 1 });
  assert.equal(abSession.getState().playing, false);

  // Stale backend race (backend returns false before event arrives) auto-restarts in requested mode
  await abSession.startLoop(makeReq(base));
  hostBackendAlive = false;
  abSession.setAb("dry_bypass", () => makeReq(base));
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(abStartedModes.at(-1), "dry_bypass", "stale setAb=false must auto-recover into dry_bypass");
  assert.equal(abSession.getState().playing, true);
  abSession.dispose();

  // Audit F5/F7/F11/F17 regressions:
  // 1) startLoop returning false (host-preempted cold start) must NOT mark playing=true
  // 2) Metadata-only edits (name/favorite) must NOT emit updateDsp/updateStage1
  // 3) preparePresetForSave sanitizes custom overwrite, avoids duplicate builtin names, and respects user rename
  // 4) applyImportedAssetToDraft skips silent program 0 and chooses category-recommended non-silent program
  let metaDspCount = 0;
  let metaStage1Count = 0;
  const preemptSession = createToneStudioSession({
    startLoop: async () => false,
    updateDsp: async () => { metaDspCount += 1; },
    updateStage1: async () => { metaStage1Count += 1; },
    setAb: async () => true,
    setPaused: async () => true,
    stopLoop: async () => {},
    onStateChange: () => {},
    onError: (err) => { throw err; },
  });
  await preemptSession.startLoop(makeReq(base));
  assert.deepEqual(
    preemptSession.getState(),
    { playing: false, paused: false, loopLoading: false, lastError: null },
    "F5: host-preempted startLoop returning false must reset to idle instead of fake playing=true",
  );
  preemptSession.dispose();

  const metaSession = createToneStudioSession({
    startLoop: async () => true,
    updateDsp: async () => { metaDspCount += 1; },
    updateStage1: async () => { metaStage1Count += 1; },
    setAb: async () => true,
    setPaused: async () => true,
    stopLoop: async () => {},
    onStateChange: () => {},
    onError: (err) => { throw err; },
  });
  await metaSession.startLoop(makeReq(base));
  const renamed = clonePreset(base);
  renamed.name = "新名字";
  renamed.favorite = true;
  metaSession.onDraftChanged(base, renamed);
  assert.equal(metaDspCount, 0, "F11: metadata-only draft edit must not trigger live DSP update");
  assert.equal(metaStage1Count, 0, "F11: metadata-only draft edit must not trigger Stage 1 update");
  metaSession.dispose();

  const builtinUnrenamed = preparePresetForSave(base, true, base.name);
  assert.equal(builtinUnrenamed.name, "温暖指弹 副本", "F7: unrenamed builtin fork adds 副本 suffix");
  const builtinUserRenamed = preparePresetForSave({ ...clonePreset(base), name: "我的指弹音色" }, true, base.name);
  assert.equal(builtinUserRenamed.name, "我的指弹音色", "F7: user-renamed fork must not append redundant 副本");
  const customDirtyTitle = preparePresetForSave({ ...clonePreset(customTone), name: "  \t\n  " }, false, customTone.name);
  assert.equal(customDirtyTitle.name, "我的自定义音色", "F7: custom overwrite must still sanitize blank title");

  const importedSmart = applyImportedAssetToDraft(nylonBuiltin, "sf2", sf2Meta, bankPrograms);
  assert.equal(importedSmart.source.bank, 0);
  assert.equal(importedSmart.source.program, 24, "F17: SF2 import must skip silent program 10 and pick recommended nylon 24");

  console.log("TONE_STUDIO_P1_P2_PASS");
}
