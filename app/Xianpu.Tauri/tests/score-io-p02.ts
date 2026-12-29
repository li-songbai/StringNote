import { deflateRawSync } from "node:zlib";
import assert from "node:assert/strict";
import { createScoreSession } from "../src/services/score-session";
import { createScoreActivation } from "../src/services/score-activation";
import { classifyIoError, createErrorDeduper } from "../src/services/io-errors";
import { buildExportTarget, createScoreExport, sanitizeExportFilename } from "../src/services/score-export";
import { createBackingBinding } from "../src/services/backing-binding";
import {
  confirmDuplicateImportIfNeeded,
  extractTitleFromJsonBytes,
  extractTitleFromPracticePackZip,
} from "../src/services/import-duplicate";
import { createScoreImport } from "../src/services/score-import";
import type { LibrarySummary } from "../src/api/studio-types";
import { editableScoreLayout, layoutScore, type Score } from "../src/score";
import type { OpenScore } from "../src/api/score-types";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeScore(title: string): Score {
  return {
    Title: title,
    Lines: [{ Text: "一二三四", Chords: [{ Name: "C", Position: 0, BeforeChar: false }], AltLyrics: [] }],
    TabSections: [],
  };
}

function makeOpenScore(id: string, title = id, revision = 1, withBacking = true): OpenScore {
  return {
    id,
    revision,
    score: makeScore(title),
    history: { step: 0, canUndo: false, canRedo: false },
    backing: withBacking ? { bpm: 96, syncOffset: 0.5, loopA: 1, loopB: 4, trackName: `${id}.wav` } : null,
  };
}

function testErrorTaxonomyAndDedup() {
  const cancelled = classifyIoError(new Error("操作已取消"));
  assert.equal(cancelled.kind, "cancelled");
  assert.equal(cancelled.retryable, false);
  assert.equal(cancelled.alreadySaved, false);

  const conflict = classifyIoError(new Error("曲谱已更新，请重新打开。"));
  assert.equal(conflict.kind, "version_conflict");
  assert.equal(conflict.retryable, false);
  assert.equal(conflict.keepDraft, true);

  const badFormat = classifyIoError(new SyntaxError("Unexpected token"), { stage: "parse" });
  assert.equal(badFormat.kind, "unsupported_format");
  assert.equal(badFormat.retryable, false);
  assert.equal(badFormat.keepDraft, true);

  const unreadable = classifyIoError(new Error("找不到要打开的曲谱或练琴包。"), { stage: "read" });
  assert.equal(unreadable.kind, "file_unreadable");
  assert.equal(unreadable.retryable, true);

  const diskFail = classifyIoError(new Error("ENOSPC: no space left on device"), { stage: "write_disk" });
  assert.equal(diskFail.kind, "disk_write_failed");
  assert.equal(diskFail.retryable, true);
  assert.equal(diskFail.keepDraft, true);

  const staleSaved = classifyIoError(new Error("改动已写入原曲，但当前界面已切换到其他曲谱，请重新打开原曲核对。"));
  assert.equal(staleSaved.kind, "saved_stale_ui");
  assert.equal(staleSaved.retryable, false);
  assert.equal(staleSaved.alreadySaved, true);

  const busy = classifyIoError(new Error("其他任务正在进行，请稍后重试。"));
  assert.equal(busy.kind, "busy");
  assert.equal(busy.retryable, true);

  let clock = 1000;
  const deduper = createErrorDeduper(1500, () => clock);
  assert.equal(deduper.shouldEmit(cancelled), false, "cancelled never emits error toast");
  assert.equal(deduper.shouldEmit(diskFail), true);
  clock += 500;
  assert.equal(deduper.shouldEmit(diskFail), false, "duplicate error within window suppressed");
  clock += 1200;
  assert.equal(deduper.shouldEmit(diskFail), true, "emits again after dedup window");
}

async function testUnifiedImportPipeline() {
  const session = createScoreSession();
  let activeId: string | null = "A";
  let activationSeq = 1;
  const notices: { text: string; error: boolean }[] = [];
  let persistCalls = 0;

  session.open(makeOpenScore("A", "原曲A"));

  const draftGate = deferred<boolean>();
  let useDraftGate = false;
  const activation = createScoreActivation({
    session,
    openLibraryScore: async (id, seq) => {
      activationSeq = seq;
      activeId = id;
      return { ...makeOpenScore(id, id), activated: true };
    },
    deleteLibraryScore: async () => {},
    getActiveScore: async () => ({ scoreId: activeId, activationSeq, nativeEpoch: activationSeq }),
    beforeSwitch: async () => (useDraftGate ? draftGate.promise : true),
    message: (text, error = false) => notices.push({ text, error }),
  });

  const importer = createScoreImport({
    activation,
    isBusy: () => false,
    runExclusive: async (action) => ({ ran: true, value: await action() }),
    message: (text, error = false) => notices.push({ text, error }),
  });

  // 1. Preflight format failure NEVER writes to library; inlineErrors suppresses duplicate global toast.
  const badRes = await importer.runImport({
    inlineErrors: true,
    preflight: async () => { throw new SyntaxError("JSON 格式有误"); },
    persist: async () => { persistCalls += 1; return makeOpenScore("X"); },
  });
  assert.equal(badRes.status, "failed");
  assert.equal(badRes.error.kind, "unsupported_format");
  assert.equal(badRes.error.retryable, false);
  assert.equal(badRes.error.keepDraft, true);
  assert.equal(persistCalls, 0);
  assert.equal(notices.length, 0, "inlineErrors must not double-emit global toast");

  // 2. Confirm cancelled NEVER writes to library and emits no error.
  const cancelRes = await importer.runImport({
    preflight: async () => ({ title: "预览曲" }),
    confirm: async () => false,
    persist: async () => { persistCalls += 1; return makeOpenScore("Y"); },
  });
  assert.equal(cancelRes.status, "cancelled");
  assert.equal(persistCalls, 0);
  assert.equal(notices.length, 0);

  // 3. Double-confirm while draft guard is awaiting -> writes EXACTLY ONCE!
  useDraftGate = true;
  const firstConfirm = importer.runImport({
    preflight: async () => ({ title: "确认一次" }),
    persist: async (_p, seq) => {
      persistCalls += 1;
      activationSeq = seq;
      activeId = "ONCE";
      return { ...makeOpenScore("ONCE", "确认一次"), activated: true };
    },
    successMessage: "导入成功",
  });
  const secondConfirm = await importer.runImport({
    preflight: async () => ({ title: "重复点击" }),
    persist: async () => {
      persistCalls += 1;
      return { ...makeOpenScore("DUP"), activated: true };
    },
  });
  assert.equal(secondConfirm.status, "busy");
  assert.equal(secondConfirm.error.retryable, true);
  draftGate.resolve(true);
  const firstRes = await firstConfirm;
  assert.equal(firstRes.status, "activated");
  assert.equal(persistCalls, 1, "confirm must persist exactly once");
  assert.equal(session.getState().current?.id, "ONCE");

  // 4. Saved in library but superseded by newer switch -> saved_not_activated (non-retryable!).
  useDraftGate = false;
  const persistGate = deferred<void>();
  const slowImport = importer.runImport({
    persist: async (_p, _seq) => {
      persistCalls += 1;
      await persistGate.promise;
      return { ...makeOpenScore("LATE", "大包"), activated: false };
    },
  });
  await activation.openScore("B");
  persistGate.resolve();
  const lateRes = await slowImport;
  assert.equal(lateRes.status, "saved_not_activated");
  assert.equal(lateRes.error.kind, "saved_stale_ui");
  assert.equal(lateRes.error.alreadySaved, true);
  assert.equal(lateRes.error.retryable, false);
  assert.equal(session.getState().current?.id, "B");
}

async function testFrozenTargetExportAllFormats() {
  // Verify filename sanitization including Windows reserved device names.
  assert.equal(sanitizeExportFilename("CON"), "CON_");
  assert.equal(sanitizeExportFilename("aux"), "aux_");
  assert.equal(sanitizeExportFilename("  a/b:c*d?e... "), "a_b_c_d_e");
  assert.equal(sanitizeExportFilename("   "), "弦笺曲谱");

  // Verify static printLayout preserves printed header & fixed print width (never edit-mode or reflow layout).
  const measureCanvas = {
    getContext() {
      return {
        font: "",
        measureText: (text: string) => ({ width: text.length * 12 }),
      };
    },
  } as unknown as HTMLCanvasElement;
  const sampleScore = makeScore("静态谱面测试");
  const staticLayout = layoutScore(measureCanvas, sampleScore, { voicings: {}, mode: "name", overview: false });
  const editingLayout = editableScoreLayout(staticLayout);
  assert.equal(staticLayout.pages.length >= 1, true);
  assert.equal(staticLayout.isReflow, false);
  assert.equal(staticLayout.blocks[0], staticLayout.pages[0]?.[0], "static printLayout must retain printed score header");
  assert.notEqual(editingLayout.blocks[0], editingLayout.pages[0]?.[0], "editableScoreLayout strips header for live HTML edit state");
  assert.ok(staticLayout.continuousHeight > editingLayout.continuousHeight);

  let currentId: string | null = "A";
  const songA = makeOpenScore("A", "歌曲A", 4, true);
  const songB = makeOpenScore("B", "歌曲B", 7, true);
  const written: { path: string; bytes: Uint8Array }[] = [];
  const notices: { text: string; error: boolean }[] = [];
  let failWriteOnce = false;
  let dialogGate: ReturnType<typeof deferred<string | null>> | null = null;

  const exporter = createScoreExport({
    getCurrentScoreId: () => currentId,
    chooseSavePath: async ({ defaultPath }) => {
      if (dialogGate) return dialogGate.promise;
      return `/tmp/${defaultPath}`;
    },
    writeFile: async (path, bytes) => {
      if (failWriteOnce) {
        failWriteOnce = false;
        throw new Error("ENOSPC: no space left on device");
      }
      written.push({ path, bytes });
    },
    exportScoreJson: async (id, revision) => JSON.stringify({ id, revision, title: id === "A" ? "歌曲A" : "歌曲B" }),
    exportPracticePack: async (id, revision) => new TextEncoder().encode(`PACK:${id}:${revision}`),
    loadTabMidiSteps: async () => [],
    loadLyricMidiPitches: async () => ({ C: [48, 52, 55] }),
    encodeMidi: (score) => ({
      bytes: new TextEncoder().encode(`MIDI:${score.Title}`),
      missingChords: ["Xmaj13#9"],
    }),
    renderPng: async (_layout, score) => new TextEncoder().encode(`PNG:${score.Title}`),
    renderPdf: async (layout, onProgress) => {
      onProgress(1, layout.pages.length);
      return new TextEncoder().encode(`PDF:${layout.pages.length}`);
    },
    message: (text, error = false) => notices.push({ text, error }),
  });

  // 1. Switch from A to B while Save dialog is open (continue_frozen):
  //    MUST still export Song A revision 4 (NOT Song B!) and state Song A clearly.
  dialogGate = deferred<string | null>();
  const frozenTargetA = buildExportTarget(songA, { printLayout: staticLayout, diagramsPending: false });
  const exportPackA = exporter.exportScore("xianpu.zip", frozenTargetA);
  currentId = songB.id;
  dialogGate.resolve("/tmp/歌曲A.xianpu.zip");
  dialogGate = null;
  const packResult = await exportPackA;
  assert.equal(packResult.status, "exported");
  assert.equal(packResult.targetId, "A");
  assert.equal(packResult.targetRevision, 4);
  assert.equal(packResult.switchedDuringDialog, true);
  assert.equal(new TextDecoder().decode(written.at(-1)!.bytes), "PACK:A:4");
  assert.ok(notices.at(-1)?.text.includes("歌曲A"));

  // 2. Switch during Save dialog with abort policy: MUST abort without writing!
  currentId = "A";
  dialogGate = deferred<string | null>();
  const writeCountBefore = written.length;
  const abortExport = exporter.exportScore("xianpu.json", frozenTargetA, { onTargetSwitchedPolicy: "abort" });
  currentId = "B";
  dialogGate.resolve("/tmp/歌曲A.xianpu.json");
  dialogGate = null;
  const abortRes = await abortExport;
  assert.equal(abortRes.status, "aborted_target_changed");
  assert.equal(written.length, writeCountBefore);

  // 3. Cancel Save dialog: 0 writes, 0 error notices.
  currentId = "A";
  dialogGate = deferred<string | null>();
  const errCountBefore = notices.filter((n) => n.error).length;
  const cancelExport = exporter.exportScore("xianpu.json", frozenTargetA);
  dialogGate.resolve(null);
  dialogGate = null;
  assert.equal((await cancelExport).status, "cancelled");
  assert.equal(notices.filter((n) => n.error).length, errCountBefore);

  // 4. All 5 formats export exact frozen revision & filename (JSON, PNG, PDF, MIDI).
  for (const format of ["xianpu.json", "png", "pdf", "mid"] as const) {
    const res = await exporter.exportScore(format, frozenTargetA);
    assert.equal(res.status, "exported", `format ${format} should succeed`);
    assert.equal(res.targetId, "A");
    assert.equal(res.targetRevision, 4);
    assert.ok(res.filename.endsWith(`.${format}`));
  }
  assert.equal(new TextDecoder().decode(written.at(-1)!.bytes), "MIDI:歌曲A");
  assert.ok(notices.at(-1)?.text.includes("Xmaj13#9"));

  // 5. Disk write failure classified as disk_write_failed (retryable: true).
  failWriteOnce = true;
  const diskErrRes = await exporter.exportScore("xianpu.json", frozenTargetA);
  assert.equal(diskErrRes.status, "failed");
  assert.equal(diskErrRes.error.kind, "disk_write_failed");
  assert.equal(diskErrRes.error.retryable, true);

  // 6. Diagrams pending & edit-mode layout rejection give explicit errors (not silent drop).
  const pendingTarget = buildExportTarget(songA, { printLayout: staticLayout, diagramsPending: true });
  const pendingRes = await exporter.exportScore("png", pendingTarget);
  assert.equal(pendingRes.status, "failed");
  assert.equal(pendingRes.error.retryable, true);

  const editLayoutTarget = buildExportTarget(songA, { printLayout: editingLayout, diagramsPending: false });
  const editLayoutRes = await exporter.exportScore("pdf", editLayoutTarget);
  assert.equal(editLayoutRes.status, "failed");
  assert.equal(editLayoutRes.error.kind, "unsupported_format");
}

async function testBackingBindingCheckpoints() {
  const session = createScoreSession();
  const notices: { text: string; error: boolean }[] = [];
  let attachCalls = 0;
  let detachCalls = 0;
  let deckCalls = 0;
  let legacyCalls = 0;
  const appliedIds: string[] = [];
  let libraryRefreshes = 0;
  let confirmResponse: boolean | (() => Promise<boolean>) = true;
  let attachBehavior: (target: { id: string; revision: number }) => Promise<OpenScore> = async (target) => ({
    ...makeOpenScore(target.id, target.id, target.revision + 1, true),
    activated: true,
  });

  const binder = createBackingBinding({
    session,
    confirm: async () => (typeof confirmResponse === "function" ? confirmResponse() : confirmResponse),
    attachBacking: async (target) => {
      attachCalls += 1;
      return attachBehavior(target);
    },
    detachBacking: async (target) => {
      detachCalls += 1;
      return { ...makeOpenScore(target.id, target.id, target.revision + 1, false), activated: true };
    },
    bindDeckBacking: async (target) => {
      deckCalls += 1;
      return { ...makeOpenScore(target.id, target.id, target.revision + 1, true), activated: true };
    },
    importLegacyBacking: async (_db, _dir, songId) => {
      legacyCalls += 1;
      return {
        boundIds: songId ? [songId] : ["A"],
        alreadyBound: 0,
        unmatched: 0,
        unavailable: 0,
        independentAdded: 0,
        independentExisting: 0,
      };
    },
    reloadActiveScore: async (base) => {
      const updated = { ...makeOpenScore(base.id, base.score.Title, base.revision + 1, true), activated: true };
      session.replaceCurrent(base, updated);
      return { refreshed: true, score: updated };
    },
    onBackingApplied: (scoreId) => appliedIds.push(scoreId),
    onRefreshLibrary: () => { libraryRefreshes += 1; },
    message: (text, error = false) => notices.push({ text, error }),
  });

  session.open(makeOpenScore("A", "曲A", 1, true));
  const songA = session.getState().current!;

  // 1. Checkpoint 1: Switch song while file is being selected/read -> target_changed, 0 Rust calls!
  const readRes = await binder.bindFile(songA, async () => {
    session.open(makeOpenScore("B", "曲B", 1, false));
    return { filename: "track.wav", bytes: new Uint8Array([1, 2, 3, 4]) };
  });
  assert.equal(readRes.status, "target_changed");
  assert.equal(attachCalls, 0);
  assert.equal(appliedIds.length, 0);
  assert.equal(session.getState().current?.id, "B");

  // 2. Checkpoint 2: Cancel replacement confirmation on song with existing backing -> cancelled, 0 Rust calls!
  session.open(makeOpenScore("A", "曲A", 1, true));
  const songA2 = session.getState().current!;
  confirmResponse = false;
  const cancelRes = await binder.bindFile(songA2, async () => ({
    filename: "new.wav",
    bytes: new Uint8Array([1, 2, 3, 4]),
  }));
  assert.equal(cancelRes.status, "cancelled");
  assert.equal(attachCalls, 0);
  assert.equal(appliedIds.length, 0);

  // 3. Checkpoint 3: Switch song while replacement confirm dialog is open -> target_changed, 0 Rust calls!
  confirmResponse = async () => {
    session.open(makeOpenScore("B", "曲B", 1, false));
    return true;
  };
  const midConfirmRes = await binder.bindFile(songA2, async () => ({
    filename: "new.wav",
    bytes: new Uint8Array([1, 2, 3, 4]),
  }));
  assert.equal(midConfirmRes.status, "target_changed");
  assert.equal(attachCalls, 0);
  assert.equal(session.getState().current?.id, "B");

  // 4. Bad audio rejected by Rust -> unsupported_format, no cue reset, no session mutation.
  session.open(makeOpenScore("A", "曲A", 1, false));
  const songANoBack = session.getState().current!;
  confirmResponse = true;
  attachBehavior = async () => { throw new Error("伴奏音频格式不受支持，仅支持单声道或立体声。"); };
  const badAudioRes = await binder.bindFile(songANoBack, async () => ({
    filename: "bad.wav",
    bytes: new Uint8Array([9, 9, 9]),
  }));
  assert.equal(badAudioRes.status, "failed");
  assert.equal(badAudioRes.error.kind, "unsupported_format");
  assert.equal(badAudioRes.error.retryable, false);
  assert.equal(appliedIds.length, 0);
  assert.equal(session.getState().current?.backing, null);

  // 5. Switch away while Rust attach_backing is in flight -> saved_stale_ui, B stays untouched!
  const attachGate = deferred<void>();
  attachBehavior = async (target) => {
    await attachGate.promise;
    return { ...makeOpenScore(target.id, "曲A", target.revision + 1, true), activated: false };
  };
  const inflightBind = binder.bindFile(songANoBack, async () => ({
    filename: "ok.wav",
    bytes: new Uint8Array([1, 2, 3]),
  }));
  await Promise.resolve();
  session.open(makeOpenScore("B", "曲B", 1, false));
  attachGate.resolve();
  const staleBindRes = await inflightBind;
  assert.equal(staleBindRes.status, "saved_stale_ui");
  assert.equal(staleBindRes.error.alreadySaved, true);
  assert.equal(staleBindRes.error.retryable, false);
  assert.equal(session.getState().current?.id, "B");
  assert.equal(appliedIds.length, 0);
  assert.ok(libraryRefreshes >= 1);

  // 6. Successful bind refreshes session, cue cache, and library.
  session.open(makeOpenScore("A", "曲A", 2, false));
  const songAFresh = session.getState().current!;
  attachBehavior = async (target) => ({
    ...makeOpenScore(target.id, "曲A", target.revision + 1, true),
    activated: true,
  });
  const okBind = await binder.bindFile(songAFresh, async () => ({
    filename: "good.wav",
    bytes: new Uint8Array([1, 2, 3]),
  }));
  assert.equal(okBind.status, "bound");
  assert.equal(session.getState().current?.revision, 3);
  assert.ok(session.getState().current?.backing);
  assert.deepEqual(appliedIds, ["A"]);

  // 7. Detach: switch during confirm aborts; confirmed detach clears backing & cue cache.
  const songWithBack = session.getState().current!;
  confirmResponse = async () => {
    session.open(makeOpenScore("B", "曲B", 1, true));
    return true;
  };
  const abortDetach = await binder.detach(songWithBack);
  assert.equal(abortDetach.status, "target_changed");
  assert.equal(detachCalls, 0);

  session.open(makeOpenScore("A", "曲A", 3, true));
  const songA3 = session.getState().current!;
  confirmResponse = true;
  const okDetach = await binder.detach(songA3);
  assert.equal(okDetach.status, "detached");
  assert.equal(detachCalls, 1);
  assert.equal(session.getState().current?.backing, null);
  assert.deepEqual(appliedIds, ["A", "A"]);

  // 8. Deck transfer to existing: switch after read aborts without Rust call; valid call binds.
  const songA4 = session.getState().current!;
  const deckAbort = await binder.bindDeckToExisting(songA4, {
    filename: "deck.mp3",
    readBytes: async () => {
      session.open(makeOpenScore("B", "曲B", 1, false));
      return new Uint8Array([4, 5, 6]);
    },
    loopRange: [1, 5],
    speed: 0.85,
    tonic: 0,
    minor: false,
  });
  assert.equal(deckAbort.status, "target_changed");
  assert.equal(deckCalls, 0);

  session.open(makeOpenScore("A", "曲A", 4, false));
  const songA4Fresh = session.getState().current!;
  const deckOk = await binder.bindDeckToExisting(songA4Fresh, {
    filename: "deck.mp3",
    readBytes: async () => new Uint8Array([4, 5, 6]),
    loopRange: [1, 5],
    speed: 0.85,
    tonic: 0,
    minor: false,
  });
  assert.equal(deckOk.status, "bound");
  assert.equal(deckCalls, 1);

  // 9. Scoped legacy backing bind aborts if target switches between DB picker and folder picker.
  const songA5 = session.getState().current!;
  const legacyAbort = await binder.bindLegacyBacking(
    songA5,
    async () => "/old/library.db",
    async () => {
      session.open(makeOpenScore("B", "曲B", 1, false));
      return "/old/dir";
    },
  );
  assert.equal(legacyAbort.status, "target_changed");
  assert.equal(legacyCalls, 0);

  session.open(makeOpenScore("A", "曲A", 5, false));
  const songA5Fresh = session.getState().current!;
  const legacyOk = await binder.bindLegacyBacking(
    songA5Fresh,
    async () => "/old/library.db",
    async () => "/old/dir",
  );
  assert.equal(legacyOk.status, "legacy_bound");
  assert.equal(legacyCalls, 1);
  assert.equal(session.getState().current?.revision, 6);
}

function makeStoredZipSingleFile(filename: string, content: Uint8Array): Uint8Array {
  const nameBytes = new TextEncoder().encode(filename);
  const out = new Uint8Array(30 + nameBytes.byteLength + content.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, 20, true);
  view.setUint16(6, 0, true);
  view.setUint16(8, 0, true); // stored
  view.setUint32(18, content.byteLength, true);
  view.setUint32(22, content.byteLength, true);
  view.setUint16(26, nameBytes.byteLength, true);
  view.setUint16(28, 0, true);
  out.set(nameBytes, 30);
  out.set(content, 30 + nameBytes.byteLength);
  return out;
}

async function testDuplicateImportProtectionC6() {
  const jsonBytes = new TextEncoder().encode(JSON.stringify({ Title: "晴天", Artist: "新版本" }));
  assert.equal(extractTitleFromJsonBytes(jsonBytes, "fallback.xianpu.json"), "晴天");
  assert.equal(extractTitleFromJsonBytes(new TextEncoder().encode("{bad"), "夜曲.xianpu.json"), "夜曲");

  const compressed = makeStoredZipSingleFile("song.xianpu.json", deflateRawSync(jsonBytes));
  const header = new DataView(compressed.buffer);
  header.setUint16(8, 8, true);
  header.setUint32(22, jsonBytes.byteLength, true);
  assert.equal(await extractTitleFromPracticePackZip(compressed, "renamed.xianpu.zip"), "晴天");
  await assert.rejects(confirmDuplicateImportIfNeeded({
    incomingTitle: "test", sourceLabel: "test", hasBacking: false,
    searchLibrary: async () => { throw new Error("catalog unavailable"); },
    confirmFn: async () => true,
  }), /catalog unavailable/);
  const zipBytes = makeStoredZipSingleFile("song.xianpu.json", jsonBytes);
  assert.equal(await extractTitleFromPracticePackZip(zipBytes, "pack.xianpu.zip"), "晴天");
  assert.equal(await extractTitleFromPracticePackZip(new Uint8Array([1, 2, 3]), "海阔天空.xianpu.zip"), "海阔天空");

  const existingRows: LibrarySummary[] = [
    {
      id: "existing-1",
      title: "晴天",
      artist: "周杰伦",
      category: "弹唱",
      key: "G",
      capo: "0",
      favorite: true,
      has_backing: true,
      backing_bytes: 2_048_000,
    },
    {
      id: "existing-2",
      title: "晴天（前奏）",
      artist: "指弹",
      category: "指弹",
      key: "G",
      capo: "0",
      favorite: false,
      has_backing: false,
      backing_bytes: 0,
    },
  ];
  const prompts: { title: string; message: string }[] = [];
  const searchStub = async (q: string) =>
    existingRows.filter((row) => row.title.toLowerCase().includes(q.toLowerCase()));

  // Non-duplicate title skips confirmation immediately
  assert.equal(
    await confirmDuplicateImportIfNeeded({
      sourceLabel: "文件「稻香.xianpu.json」",
      incomingTitle: "稻香",
      hasBacking: false,
      searchLibrary: searchStub,
      confirmFn: async (message, title) => { prompts.push({ title, message }); return true; },
    }),
    true,
  );
  assert.equal(prompts.length, 0, "unique title must not show duplicate warning");

  // Practice pack with duplicate title explicitly shows source, backing tag, existing song & keep-both semantics
  const cancelled = await confirmDuplicateImportIfNeeded({
    sourceLabel: "文件「晴天-练琴包.xianpu.zip」",
    incomingTitle: "晴天",
    hasBacking: true,
    searchLibrary: searchStub,
    confirmFn: async (message, title) => { prompts.push({ title, message }); return false; },
  });
  assert.equal(cancelled, false);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0].message, /来源：文件「晴天-练琴包\.xianpu\.zip」（含伴奏练琴包）/);
  assert.match(prompts[0].message, /周杰伦 · 弹唱 · 含伴奏/);
  assert.match(prompts[0].message, /保留两份/);
  assert.doesNotMatch(prompts[0].message, /晴天（前奏）/, "exact title match only");

  // Wired through ScoreImportService: cancel -> 0 writes; keep-both -> writes new copy; persist error -> original untouched
  const session = createScoreSession();
  const original = makeOpenScore("existing-1", "晴天", 2, true);
  session.open(original);
  let activeId: string | null = original.id;
  let seqNow = 1;
  let persistCalls = 0;
  const activation = createScoreActivation({
    session,
    openLibraryScore: async (id, seq) => { seqNow = seq; activeId = id; return { ...makeOpenScore(id, "晴天"), activated: true }; },
    deleteLibraryScore: async () => {},
    getActiveScore: async () => ({ scoreId: activeId, activationSeq: seqNow, nativeEpoch: seqNow }),
    message: () => {},
  });
  const importer = createScoreImport({
    activation,
    isBusy: () => false,
    runExclusive: async (action) => ({ ran: true, value: await action() }),
    message: () => {},
  });

  const cancelOutcome = await importer.runImport({
    confirm: () => confirmDuplicateImportIfNeeded({
      sourceLabel: "文件「晴天-v2.xianpu.json」",
      incomingTitle: "晴天",
      hasBacking: false,
      searchLibrary: searchStub,
      confirmFn: async () => false,
    }),
    persist: async () => { persistCalls += 1; return makeOpenScore("new-1", "晴天"); },
  });
  assert.equal(cancelOutcome.status, "cancelled");
  assert.equal(persistCalls, 0);
  assert.equal(session.getState().current?.id, "existing-1");

  const failOutcome = await importer.runImport({
    confirm: () => confirmDuplicateImportIfNeeded({
      sourceLabel: "文件「晴天-v2.xianpu.json」",
      incomingTitle: "晴天",
      hasBacking: false,
      searchLibrary: searchStub,
      confirmFn: async () => true,
    }),
    persist: async () => { persistCalls += 1; throw new Error("写入失败"); },
  });
  assert.equal(failOutcome.status, "failed");
  assert.equal(session.getState().current?.id, "existing-1", "failed duplicate import must leave original song intact");

  const keepBothOutcome = await importer.runImport({
    confirm: () => confirmDuplicateImportIfNeeded({
      sourceLabel: "文件「晴天-练琴包.xianpu.zip」",
      incomingTitle: "晴天",
      hasBacking: true,
      searchLibrary: searchStub,
      confirmFn: async () => true,
    }),
    persist: async (_p, seq) => {
      persistCalls += 1;
      seqNow = seq;
      activeId = "new-copy-id";
      return { ...makeOpenScore("new-copy-id", "晴天", 0, true), activated: true };
    },
  });
  assert.equal(keepBothOutcome.status, "activated");
  assert.equal(session.getState().current?.id, "new-copy-id");
}

async function verifyScoreIoP02() {
  testErrorTaxonomyAndDedup();
  await testUnifiedImportPipeline();
  await testFrozenTargetExportAllFormats();
  await testBackingBindingCheckpoints();
  await testDuplicateImportProtectionC6();
  console.log("SCORE_IO_P02_PASS");
}

void verifyScoreIoP02().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
