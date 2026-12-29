import assert from "node:assert/strict";
import { createScoreSession } from "../src/services/score-session";
import {
  ACTIVATION_ALLOWED_TRANSITIONS,
  createScoreActivation,
  type RestoreAuxiliaryTask,
} from "../src/services/score-activation";
import { createScoreEdits, saveBackingSettings } from "../src/services/score-edits";
import { rememberRecentSong } from "../src/library-recent";
import { IPC_ERROR_CODES, NativeCommandError } from "../src/api/ipc-types";
import type { ActiveScoreSnapshot, OpenScore, ScoreState } from "../src/api/score-types";

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSong(id: string, title = id, revision = 1): OpenScore {
  return {
    id,
    revision,
    score: { Title: title, Lines: [], TabSections: [] },
    history: { step: 0, canUndo: false, canRedo: false },
    backing: { bpm: 92, syncOffset: 0, loopA: 0.2, loopB: 1.0, trackName: `${id}.wav` },
  };
}

/** Faithful simulation of Rust Library + BackingState monotonic activation contract. */
function createMockNative(initial: OpenScore[]) {
  const db = new Map<string, OpenScore>(initial.map((s) => [s.id, structuredClone(s)]));
  const deleted = new Set<string>();
  let activeScoreId: string | null = null;
  let activationSeq = 0;
  let nativeEpoch = 0;
  let playingOwner: { scoreId: string; generation: number } | null = null;
  let playbackGen = 0;

  function activateEntry(entry: OpenScore, seq?: number): OpenScore {
    if (deleted.has(entry.id)) {
      return { ...structuredClone(entry), activated: false };
    }
    if (seq !== undefined && seq <= activationSeq) {
      return { ...structuredClone(entry), activated: false };
    }
    if (seq !== undefined) activationSeq = seq;
    activeScoreId = entry.id;
    nativeEpoch += 1;
    playbackGen += 1;
    playingOwner = null;
    return { ...structuredClone(entry), activated: true };
  }

  return {
    db,
    getSnapshot(): ActiveScoreSnapshot {
      return { scoreId: activeScoreId, activationSeq, nativeEpoch };
    },
    startPlayback(scoreId: string) {
      assert.equal(activeScoreId, scoreId, `cannot start playback for ${scoreId} while active=${activeScoreId}`);
      playbackGen += 1;
      playingOwner = { scoreId, generation: playbackGen };
      return playbackGen;
    },
    getPlayingOwner() {
      return playingOwner;
    },
    open(id: string, seq: number): OpenScore {
      if (seq <= activationSeq) {
        throw new NativeCommandError("曲谱切换请求已过期。", IPC_ERROR_CODES.STALE_ACTIVATION);
      }
      const found = db.get(id);
      if (!found) {
        throw new NativeCommandError(`曲谱不存在或已删除：${id}`, IPC_ERROR_CODES.SCORE_NOT_FOUND);
      }
      return activateEntry(found, seq);
    },
    importScore(song: OpenScore, seq: number): OpenScore {
      db.set(song.id, structuredClone(song));
      return activateEntry(song, seq);
    },
    deleteScore(id: string, revision: number) {
      const found = db.get(id);
      if (!found || found.revision !== revision) throw new Error("曲谱版本冲突。");
      db.delete(id);
      deleted.add(id);
      if (activeScoreId === id) {
        activeScoreId = null;
        nativeEpoch += 1;
        playbackGen += 1;
        playingOwner = null;
      }
    },
    restoreClear(seq: number) {
      if (seq > activationSeq) activationSeq = seq;
      deleted.clear();
      activeScoreId = null;
      nativeEpoch += 1;
      playbackGen += 1;
      playingOwner = null;
    },
    refreshIfActive(song: OpenScore): OpenScore {
      db.set(song.id, structuredClone(song));
      if (activeScoreId === song.id && !deleted.has(song.id)) {
        nativeEpoch += 1;
        playbackGen += 1;
        playingOwner = null;
        return { ...structuredClone(song), activated: true };
      }
      return { ...structuredClone(song), activated: false };
    },
  };
}

async function testOutOfOrderOpenAndReopen() {
  const native = createMockNative([makeSong("A", "歌A"), makeSong("B", "歌B")]);
  const session = createScoreSession();
  let recent: { id: string; title: string }[] = [];
  let page = 3;
  let tabTarget: number | null = 1;
  const notices: { text: string; error: boolean }[] = [];

  const gates = new Map<string, Deferred<void>>();
  const activation = createScoreActivation({
    session,
    openLibraryScore: async (id, seq) => {
      const gate = gates.get(`${id}:${seq}`);
      if (gate) await gate.promise;
      return native.open(id, seq);
    },
    deleteLibraryScore: async (id, rev) => native.deleteScore(id, rev),
    getActiveScore: async () => native.getSnapshot(),
    onCommitted: (opened, { recordRecent }) => {
      page = 0;
      tabTarget = null;
      if (recordRecent) recent = rememberRecentSong(recent, opened.id, opened.score.Title);
    },
    message: (text, error = false) => notices.push({ text, error }),
  });

  // Prime initial native sequence sync (native=null, seq=0) so this test exercises
  // in-flight Rust out-of-order responses rather than initial-sync coalescing (covered in R1).
  await activation.reconcileWithNative();

  // 1. Delayed A (seq=1) vs faster B (seq=2)
  const gateA1 = deferred<void>();
  gates.set("A:1", gateA1);
  const openA = activation.openScore("A");
  const openB = activation.openScore("B");

  const resB = await openB;
  assert.equal(resB.status, "activated");
  assert.equal(session.getState().current?.id, "B");
  assert.equal(native.getSnapshot().scoreId, "B");
  assert.equal(page, 0);
  assert.equal(tabTarget, null);
  assert.deepEqual(recent.map((r) => r.id), ["B"]);

  // B starts playing while slow A is still in flight.
  const genB = native.startPlayback("B");

  // Release delayed A (seq=1): Rust rejects stale seq=1, frontend ignores it, B keeps playing!
  gateA1.resolve();
  const resA = await openA;
  assert.equal(resA.status, "stale");
  assert.equal(session.getState().current?.id, "B");
  assert.equal(native.getSnapshot().scoreId, "B");
  assert.equal(native.getPlayingOwner()?.generation, genB);
  assert.deepEqual(recent.map((r) => r.id), ["B"]);
  assert.equal(notices.filter((n) => n.error).length, 0);

  // 2. A -> B -> A rapid switch: reopen same song A gets fresh identity & generation,
  //    delayed old A (seq=3) and old B (seq=4) cannot override final A (seq=5).
  const gateA3 = deferred<void>();
  gates.set("A:3", gateA3);
  const slowA3 = activation.openScore("A");
  const fastB4 = activation.openScore("B");
  const fastA5 = activation.openScore("A");

  await fastB4;
  const resA5 = await fastA5;
  assert.equal(resA5.status, "activated");
  const finalA = session.getState().current!;
  const finalGen = session.getState().generation;
  assert.equal(finalA.id, "A");
  assert.equal(native.getSnapshot().scoreId, "A");
  const genA5 = native.startPlayback("A");

  gateA3.resolve();
  assert.equal((await slowA3).status, "stale");
  assert.equal(session.getState().current, finalA, "late A must not replace final A identity");
  assert.equal(session.getState().generation, finalGen);
  assert.equal(native.getPlayingOwner()?.generation, genA5, "late A must not stop final A playback");
}

async function testStartupRestoreVsExternalOpen() {
  const native = createMockNative([makeSong("recent-1", "最近歌"), makeSong("fallback-1", "曲库第一首")]);
  const session = createScoreSession();
  let recent: { id: string; title: string }[] = [{ id: "recent-1", title: "最近歌" }];
  const startupGate = deferred<void>();
  let refreshed = 0;

  const activation = createScoreActivation({
    session,
    openLibraryScore: async (id, seq) => {
      if (id === "recent-1") await startupGate.promise;
      return native.open(id, seq);
    },
    deleteLibraryScore: async (id, rev) => native.deleteScore(id, rev),
    getActiveScore: async () => native.getSnapshot(),
    onCommitted: (opened, { recordRecent }) => {
      if (recordRecent) recent = rememberRecentSong(recent, opened.id, opened.score.Title);
    },
    onRefreshLibrary: () => { refreshed += 1; },
    message: () => {},
  });

  // Startup restore begins (seq=1), then OS external file-open arrives (seq=2).
  const startupPromise = activation.restoreStartup(["recent-1", "fallback-1"]);
  const externalPromise = activation.activateImported(
    async (seq) => native.importScore(makeSong("ext-1", "双击打开的谱"), seq),
    { reason: "externalOpen" },
  );

  const extResult = await externalPromise;
  assert.equal(extResult.status, "activated");
  assert.equal(session.getState().current?.id, "ext-1");
  assert.equal(native.getSnapshot().scoreId, "ext-1");
  assert.equal(refreshed, 1);

  // Release delayed startup restore: must NOT clobber external file-open or recentSongs!
  startupGate.resolve();
  const startupResult = await startupPromise;
  assert.equal(startupResult.status, "stale");
  assert.equal(session.getState().current?.id, "ext-1");
  assert.equal(native.getSnapshot().scoreId, "ext-1");
  assert.equal(recent[0]?.id, "ext-1");

  // Also verify startup fallback prunes deleted recent candidate and opens fallback.
  const native2 = createMockNative([makeSong("fallback-2", "兜底歌")]);
  const session2 = createScoreSession();
  const pruned: string[] = [];
  let recent2: { id: string; title: string }[] = [];
  const activation2 = createScoreActivation({
    session: session2,
    openLibraryScore: async (id, seq) => native2.open(id, seq),
    deleteLibraryScore: async (id, rev) => native2.deleteScore(id, rev),
    getActiveScore: async () => native2.getSnapshot(),
    onCommitted: (opened, { recordRecent }) => {
      if (recordRecent) recent2 = rememberRecentSong(recent2, opened.id, opened.score.Title);
    },
    message: () => {},
  });
  const res2 = await activation2.restoreStartup(["missing-id", "fallback-2"], {
    onInvalidCandidate: (id) => pruned.push(id),
  });
  assert.equal(res2.status, "activated");
  assert.deepEqual(pruned, ["missing-id"]);
  assert.equal(session2.getState().current?.id, "fallback-2");
  assert.equal(native2.getSnapshot().scoreId, "fallback-2");
  assert.deepEqual(recent2.map((r) => r.id), ["fallback-2"]);

  // Startup restore attempted once and failed for all candidates must NOT re-trigger in a loop
  // until clearForRestore(..., { allowStartupRestore: true }) resets it.
  const native3 = createMockNative([]);
  const session3 = createScoreSession();
  let attempts3 = 0;
  const activation3 = createScoreActivation({
    session: session3,
    openLibraryScore: async (id, seq) => {
      attempts3 += 1;
      return native3.open(id, seq);
    },
    deleteLibraryScore: async (id, rev) => native3.deleteScore(id, rev),
    getActiveScore: async () => native3.getSnapshot(),
    message: () => {},
  });
  const firstFail = await activation3.restoreStartup(["missing-a"]);
  assert.equal(firstFail.status, "failed");
  assert.equal(attempts3, 1);
  const secondSkipped = await activation3.restoreStartup(["missing-a"]);
  assert.equal(secondSkipped.status, "stale");
  assert.equal(attempts3, 1);
  await activation3.clearForRestore(async (seq) => {
    native3.restoreClear(seq);
    native3.db.set("restored-1", makeSong("restored-1", "恢复后曲谱"));
  }, { allowStartupRestore: true });
  const afterRestore = await activation3.restoreStartup(["restored-1"]);
  assert.equal(afterRestore.status, "activated");
  assert.equal(session3.getState().current?.id, "restored-1");
}

async function testDraftFailureAndCancellationKeepOriginalScore() {
  const native = createMockNative([makeSong("A", "原曲A"), makeSong("B", "目标B")]);
  const session = createScoreSession();
  let recent: { id: string; title: string }[] = [];
  let allowSwitch = false;
  let openCalls = 0;

  const activation = createScoreActivation({
    session,
    openLibraryScore: async (id, seq) => {
      openCalls += 1;
      return native.open(id, seq);
    },
    deleteLibraryScore: async (id, rev) => native.deleteScore(id, rev),
    getActiveScore: async () => native.getSnapshot(),
    beforeSwitch: async () => allowSwitch,
    onCommitted: (opened, { recordRecent }) => {
      if (recordRecent) recent = rememberRecentSong(recent, opened.id, opened.score.Title);
    },
    message: () => {},
  });

  // Open A initially with skipDraftCheck.
  await activation.openScore("A", { skipDraftCheck: true });
  const playingA = native.startPlayback("A");
  const sessionA = session.getState().current!;
  assert.equal(openCalls, 1);

  // Attempt switch to B when draft save fails or user cancels arrangement discard.
  allowSwitch = false;
  const cancelled = await activation.openScore("B");
  assert.equal(cancelled.status, "cancelled");
  assert.equal(openCalls, 1, "cancelled draft check must never call Rust open");
  assert.equal(session.getState().current, sessionA);
  assert.equal(native.getSnapshot().scoreId, "A");
  assert.equal(native.getPlayingOwner()?.generation, playingA);
  assert.deepEqual(recent.map((r) => r.id), ["A"]);

  // Once draft succeeds / user confirms discard, switch to B succeeds.
  allowSwitch = true;
  const switched = await activation.openScore("B");
  assert.equal(switched.status, "activated");
  assert.equal(session.getState().current?.id, "B");
  assert.equal(native.getSnapshot().scoreId, "B");
  assert.deepEqual(recent.map((r) => r.id), ["B", "A"]);
}

async function testDeleteActiveFallbackAndBackgroundDelete() {
  const native = createMockNative([makeSong("A", "曲A"), makeSong("B", "曲B"), makeSong("C", "曲C")]);
  const session = createScoreSession();
  let recent: { id: string; title: string }[] = [];
  let clearedCount = 0;
  const notices: { text: string; error: boolean }[] = [];

  const activation = createScoreActivation({
    session,
    openLibraryScore: async (id, seq) => native.open(id, seq),
    deleteLibraryScore: async (id, rev) => native.deleteScore(id, rev),
    getActiveScore: async () => native.getSnapshot(),
    onCommitted: (opened, { recordRecent }) => {
      if (recordRecent) recent = rememberRecentSong(recent, opened.id, opened.score.Title);
    },
    onCleared: () => { clearedCount += 1; },
    message: (text, error = false) => notices.push({ text, error }),
  });

  await activation.openScore("A");
  const genA = native.startPlayback("A");
  const sessionA = session.getState().current!;

  // 1. Deleting non-active song B must NOT disturb active A or its playback.
  const delB = await activation.deleteScore({ id: "B", revision: 1, title: "曲B" }, {
    fallbackIds: () => ["A", "C"],
    onDeleted: (id) => { recent = recent.filter((r) => r.id !== id); },
  });
  assert.equal(delB.status, "deleted_background");
  assert.equal(session.getState().current, sessionA);
  assert.equal(native.getSnapshot().scoreId, "A");
  assert.equal(native.getPlayingOwner()?.generation, genA);
  assert.equal(clearedCount, 0);

  // 2. Deleting active song A clears A and automatically opens next candidate C.
  const delA = await activation.deleteScore({ id: "A", revision: 1, title: "曲A" }, {
    fallbackIds: () => ["C"],
    onDeleted: (id) => { recent = recent.filter((r) => r.id !== id); },
  });
  assert.equal(delA.status, "deleted_active_fallback");
  assert.equal(delA.fallback.status, "activated");
  assert.equal(clearedCount, 1);
  assert.equal(session.getState().current?.id, "C");
  assert.equal(native.getSnapshot().scoreId, "C");
  assert.deepEqual(recent.map((r) => r.id), ["C"]);

  // 3. Deleting last song C leaves clean empty state (no error).
  const delC = await activation.deleteScore({ id: "C", revision: 1, title: "曲C" }, {
    fallbackIds: () => [],
    onDeleted: (id) => { recent = recent.filter((r) => r.id !== id); },
  });
  assert.equal(delC.status, "deleted_active");
  assert.equal(session.getState().current, null);
  assert.equal(native.getSnapshot().scoreId, null);
  assert.equal(clearedCount, 2);
  assert.equal(notices.filter((n) => n.error).length, 0);

  // 4. Deleting active song whose fallback target fails still confirms deletion and keeps clean empty state.
  native.db.set("D", makeSong("D", "曲D"));
  await activation.openScore("D");
  const delD = await activation.deleteScore({ id: "D", revision: 1, title: "曲D" }, {
    fallbackIds: () => ["non-existent-next"],
  });
  assert.equal(delD.status, "deleted_active_fallback");
  assert.equal(delD.fallback.status, "failed");
  assert.equal(session.getState().current, null);
  assert.equal(native.getSnapshot().scoreId, null);
  assert.ok(notices.at(-1)?.error && notices.at(-1)?.text.includes("已删除曲谱《曲D》"));
}

async function testSavedNotActivatedAndNativeMismatchReconcile() {
  const native = createMockNative([makeSong("A", "曲A"), makeSong("B", "曲B"), makeSong("C", "曲C")]);
  const session = createScoreSession();
  const notices: { text: string; error: boolean }[] = [];
  let libraryRefreshes = 0;
  let savedNotActivatedCount = 0;
  let throwCommitOnceFor: string | null = null;

  const activation = createScoreActivation({
    session,
    openLibraryScore: async (id, seq) => native.open(id, seq),
    deleteLibraryScore: async (id, rev) => native.deleteScore(id, rev),
    getActiveScore: async () => native.getSnapshot(),
    onValidateCommit: (opened) => {
      if (throwCommitOnceFor === opened.id) {
        throwCommitOnceFor = null;
        throw new Error("模拟前端渲染接收失败");
      }
    },
    onRefreshLibrary: () => { libraryRefreshes += 1; },
    message: (text, error = false) => notices.push({ text, error }),
  });

  await activation.openScore("A");

  // 1. Slow import saved to SQLite, superseded by user switching to C before import resolves:
  //    MUST refresh library, keep C active, and notify user without re-importing.
  const importGate = deferred<void>();
  const importPromise = activation.activateImported(
    async (seq) => {
      await importGate.promise;
      return native.importScore(makeSong("IMP", "大练琴包"), seq);
    },
    { onSavedNotActivated: () => { savedNotActivatedCount += 1; } },
  );
  const openC = await activation.openScore("C");
  assert.equal(openC.status, "activated");
  const genC = native.startPlayback("C");

  importGate.resolve();
  const importResult = await importPromise;
  assert.equal(importResult.status, "saved_not_activated");
  assert.equal(savedNotActivatedCount, 1);
  assert.equal(libraryRefreshes, 1);
  assert.ok(native.db.has("IMP"), "imported song remains saved in library");
  assert.equal(session.getState().current?.id, "C");
  assert.equal(native.getSnapshot().scoreId, "C");
  assert.equal(native.getPlayingOwner()?.generation, genC);
  assert.ok(notices.at(-1)?.text.includes("无需重复导入"));

  // 2. Native switched to B, but frontend failed to accept B -> MUST reconcile to B (never stay on C controlling B!).
  throwCommitOnceFor = "B";
  const reconcileRes = await activation.openScore("B");
  assert.equal(reconcileRes.status, "reconciled");
  assert.equal(reconcileRes.activeId, "B");
  assert.equal(session.getState().current?.id, "B");
  assert.equal(native.getSnapshot().scoreId, "B");

  // 3. Stale backing refresh started while B is active, then user switches to C mid-flight -> must NOT hijack C.
  const baseB = session.getState().current!;
  const refreshGate = deferred<void>();
  const inflightRefresh = activation.refreshActiveScore(
    baseB,
    async () => {
      await refreshGate.promise;
      return native.refreshIfActive(makeSong("B", "曲B", 2));
    },
  );
  await activation.openScore("C");
  refreshGate.resolve();
  const staleRefresh = await inflightRefresh;
  assert.equal(staleRefresh.status, "saved_not_activated");
  assert.equal(session.getState().current?.id, "C");
  assert.equal(native.getSnapshot().scoreId, "C");

  // And calling refreshActiveScore with an already-stale base object does not even invoke runRefresh.
  let calledStaleRefresh = false;
  const skippedRefresh = await activation.refreshActiveScore(
    baseB,
    async () => {
      calledStaleRefresh = true;
      return native.refreshIfActive(makeSong("B", "曲B", 3));
    },
  );
  assert.equal(skippedRefresh.status, "saved_not_activated");
  assert.equal(calledStaleRefresh, false);
  assert.equal(session.getState().current?.id, "C");

  // 4. Restore clears session and invalidates in-flight opens before restore.
  await activation.clearForRestore(async (seq) => {
    native.restoreClear(seq);
  }, { allowStartupRestore: true });
  assert.equal(session.getState().current, null);
  assert.equal(native.getSnapshot().scoreId, null);

  // 5. After switching from B to A, a pending queued edit from B cannot mutate A.
  await activation.openScore("B");
  const editGate = deferred<void>();
  const edits = createScoreEdits({
    session,
    isBusy: () => false,
    perform: (task) => task(),
    refreshLibrary: () => {},
    message: (text, error = false) => notices.push({ text, error }),
    send: async (_cmd, payload): Promise<ScoreState> => {
      await editGate.promise;
      return {
        revision: payload.revision + 1,
        score: makeSong(payload.id, "已改").score,
        history: { step: 1, canUndo: true, canRedo: false },
      };
    },
  });
  const pendingEditB = edits.mutate("edit_lyric", { lineIndex: 0, text: "旧编辑", alternate: null }, "ok");
  await activation.openScore("A");
  editGate.resolve();
  assert.equal(await pendingEditB, undefined);
  assert.equal(session.getState().current?.id, "A");
  assert.equal(session.getState().current?.revision, 1);
}

async function testR1FrontendRebuildSyncsNativeSeq() {
  // 1a. Native process stays alive with active A at activationSeq = 40;
  //     recreated frontend service clicks B -> FIRST click succeeds with seq=41!
  {
    const native = createMockNative([makeSong("A", "歌A"), makeSong("B", "歌B")]);
    native.open("A", 40);
    assert.equal(native.getSnapshot().scoreId, "A");
    assert.equal(native.getSnapshot().activationSeq, 40);

    const session = createScoreSession();
    let recent: { id: string; title: string }[] = [];
    const sentSeqs: number[] = [];
    const notices: { text: string; error: boolean }[] = [];

    const activation = createScoreActivation({
      session,
      openLibraryScore: async (id, seq) => {
        sentSeqs.push(seq);
        return native.open(id, seq);
      },
      deleteLibraryScore: async (id, rev) => native.deleteScore(id, rev),
      getActiveScore: async () => native.getSnapshot(),
      onCommitted: (opened, { recordRecent }) => {
        if (recordRecent) recent = rememberRecentSong(recent, opened.id, opened.score.Title);
      },
      message: (text, error = false) => notices.push({ text, error }),
    });

    const firstClick = await activation.openScore("B");
    assert.equal(firstClick.status, "activated", "first click after frontend rebuild must activate B");
    assert.deepEqual(sentSeqs, [41]);
    assert.equal(session.getState().current?.id, "B");
    assert.equal(native.getSnapshot().scoreId, "B");
    assert.equal(native.getSnapshot().activationSeq, 41);
    assert.deepEqual(recent.map((r) => r.id), ["B"]);
    assert.equal(notices.filter((n) => n.error).length, 0);
  }

  // 1b. Native active score was cleared (scoreId: null) but activationSeq is still 40;
  //     recreated frontend first click B must still sync floor=40 and succeed with seq=41.
  {
    const native = createMockNative([makeSong("A", "歌A"), makeSong("B", "歌B")]);
    native.restoreClear(40);
    assert.equal(native.getSnapshot().scoreId, null);
    assert.equal(native.getSnapshot().activationSeq, 40);

    const session = createScoreSession();
    const sentSeqs: number[] = [];
    const activation = createScoreActivation({
      session,
      openLibraryScore: async (id, seq) => {
        sentSeqs.push(seq);
        return native.open(id, seq);
      },
      deleteLibraryScore: async (id, rev) => native.deleteScore(id, rev),
      getActiveScore: async () => native.getSnapshot(),
      message: () => {},
    });

    const res = await activation.openScore("B");
    assert.equal(res.status, "activated");
    assert.deepEqual(sentSeqs, [41]);
    assert.equal(session.getState().current?.id, "B");
    assert.equal(native.getSnapshot().scoreId, "B");
  }

  // 1c. While initial getActiveScore() snapshot is pending, user clicks A then B:
  //     newer intent B must take precedence; A returns stale without overriding B.
  {
    const native = createMockNative([makeSong("A", "歌A"), makeSong("B", "歌B")]);
    native.open("A", 40);
    const snapGate = deferred<ActiveScoreSnapshot>();
    const session = createScoreSession();
    let recent: { id: string; title: string }[] = [];
    const openCalls: { id: string; seq: number }[] = [];

    const activation = createScoreActivation({
      session,
      openLibraryScore: async (id, seq) => {
        openCalls.push({ id, seq });
        return native.open(id, seq);
      },
      deleteLibraryScore: async (id, rev) => native.deleteScore(id, rev),
      getActiveScore: async () => snapGate.promise,
      onCommitted: (opened, { recordRecent }) => {
        if (recordRecent) recent = rememberRecentSong(recent, opened.id, opened.score.Title);
      },
      message: () => {},
    });

    const openA = activation.openScore("A");
    const openB = activation.openScore("B");
    snapGate.resolve(native.getSnapshot());

    const [resA, resB] = await Promise.all([openA, openB]);
    assert.equal(resA.status, "stale");
    assert.equal(resB.status, "activated");
    assert.deepEqual(openCalls, [{ id: "B", seq: 41 }]);
    assert.equal(session.getState().current?.id, "B");
    assert.equal(native.getSnapshot().scoreId, "B");
    assert.deepEqual(recent.map((r) => r.id), ["B"]);
  }

  // 1d. Startup restore interleaved with explicit click B while initial snapshot is pending:
  //     explicit click B wins cleanly; startup returns stale.
  {
    const native = createMockNative([makeSong("A", "歌A"), makeSong("B", "歌B")]);
    native.restoreClear(40);
    const snapGate = deferred<ActiveScoreSnapshot>();
    const session = createScoreSession();
    let recent: { id: string; title: string }[] = [];
    const openCalls: { id: string; seq: number }[] = [];

    const activation = createScoreActivation({
      session,
      openLibraryScore: async (id, seq) => {
        openCalls.push({ id, seq });
        return native.open(id, seq);
      },
      deleteLibraryScore: async (id, rev) => native.deleteScore(id, rev),
      getActiveScore: async () => snapGate.promise,
      onCommitted: (opened, { recordRecent }) => {
        if (recordRecent) recent = rememberRecentSong(recent, opened.id, opened.score.Title);
      },
      message: () => {},
    });

    const startupPromise = activation.restoreStartup(["A"]);
    const clickB = activation.openScore("B");
    snapGate.resolve(native.getSnapshot());

    const [startupRes, clickRes] = await Promise.all([startupPromise, clickB]);
    assert.equal(startupRes.status, "stale");
    assert.equal(clickRes.status, "activated");
    assert.deepEqual(openCalls, [{ id: "B", seq: 41 }]);
    assert.equal(session.getState().current?.id, "B");
    assert.equal(native.getSnapshot().scoreId, "B");
    assert.deepEqual(recent.map((r) => r.id), ["B"]);
  }

  // 1e. A late/stale snapshot with smaller activationSeq must NEVER roll back frontend seq counter.
  {
    const native = createMockNative([makeSong("A", "歌A"), makeSong("B", "歌B"), makeSong("C", "歌C")]);
    native.open("A", 40);
    const session = createScoreSession();
    const sentSeqs: number[] = [];
    const lateSnapGate = deferred<ActiveScoreSnapshot>();
    let snapshotCall = 0;

    const activation = createScoreActivation({
      session,
      openLibraryScore: async (id, seq) => {
        sentSeqs.push(seq);
        return native.open(id, seq);
      },
      deleteLibraryScore: async (id, rev) => native.deleteScore(id, rev),
      getActiveScore: async () => {
        snapshotCall += 1;
        if (snapshotCall === 1) return native.getSnapshot(); // initial sync -> 40
        return lateSnapGate.promise; // delayed stale snapshot -> 10
      },
      message: () => {},
    });

    assert.equal((await activation.openScore("B")).status, "activated"); // seq 41
    const pendingReconcile = activation.reconcileWithNative(); // awaits lateSnapGate
    assert.equal((await activation.openScore("C")).status, "activated"); // seq 42

    // Resolve stale snapshot with smaller activationSeq=10 after frontend is already at 42.
    lateSnapGate.resolve({ scoreId: "A", activationSeq: 10, nativeEpoch: 1 });
    assert.equal((await pendingReconcile).status, "stale");

    // Next open MUST allocate 43 (> 42), never rolling back toward 10!
    assert.equal((await activation.openScore("A")).status, "activated");
    assert.deepEqual(sentSeqs, [41, 42, 43]);
    assert.equal(session.getState().current?.id, "A");
    assert.equal(native.getSnapshot().scoreId, "A");
    assert.equal(native.getSnapshot().activationSeq, 43);
  }

  // 1f. Repeated initial getActiveScore() failure (exceeding startup/sync retry budget)
  //     does not permanently poison the service: reconcile recovers the native floor (40)
  //     and subsequent click B succeeds cleanly.
  {
    const native = createMockNative([makeSong("A", "歌A"), makeSong("B", "歌B")]);
    native.open("A", 40);
    const session = createScoreSession();
    let failSnapshotsRemaining = 2;

    const activation = createScoreActivation({
      session,
      openLibraryScore: async (id, seq) => native.open(id, seq),
      deleteLibraryScore: async (id, rev) => native.deleteScore(id, rev),
      getActiveScore: async () => {
        if (failSnapshotsRemaining > 0) {
          failSnapshotsRemaining -= 1;
          throw new Error("启动瞬时快照失败");
        }
        return native.getSnapshot();
      },
      message: () => {},
    });

    const firstAttempt = await activation.openScore("B");
    assert.equal(firstAttempt.status, "reconciled");
    assert.equal(firstAttempt.activeId, "A");
    assert.equal(session.getState().current?.id, "A");
    assert.equal(native.getSnapshot().activationSeq, 41);

    const retryB = await activation.openScore("B");
    assert.equal(retryB.status, "activated");
    assert.equal(session.getState().current?.id, "B");
    assert.equal(native.getSnapshot().scoreId, "B");
    assert.equal(native.getSnapshot().activationSeq, 42);
  }
}

async function testR2ReconcileFailureOwnershipAndRecovery() {
  // 2a. UI=A, openScore("B") fails after native switched to B, then reconcile's re-open ALSO throws
  //     with NO 3rd switch -> MUST NOT return stale; must clear mismatched session and notify once
  //     (or zero notices when silentError=true).
  for (const silentError of [false, true]) {
    const native = createMockNative([makeSong("A", "曲A"), makeSong("B", "曲B")]);
    const session = createScoreSession();
    const notices: { text: string; error: boolean }[] = [];
    const clearedReasons: string[] = [];
    let bOpenAttempts = 0;

    const activation = createScoreActivation({
      session,
      openLibraryScore: async (id, seq) => {
        if (id === "B") {
          bOpenAttempts += 1;
          if (bOpenAttempts === 1) {
            // Native switches to B, then commit fails in frontend.
            return native.open(id, seq);
          }
          // Reconcile's second open of B throws!
          throw new Error("重开曲谱 B 失败");
        }
        return native.open(id, seq);
      },
      onValidateCommit: (opened) => {
        if (opened.id === "B") {
          throw new Error("前端渲染 B 失败");
        }
      },
      deleteLibraryScore: async (id, rev) => native.deleteScore(id, rev),
      getActiveScore: async () => native.getSnapshot(),
      onCleared: ({ reason }) => clearedReasons.push(reason),
      message: (text, error = false) => notices.push({ text, error }),
    });

    assert.equal((await activation.openScore("A")).status, "activated");
    assert.equal(session.getState().current?.id, "A");

    const res = await activation.openScore("B", { silentError });
    assert.equal(res.status, "reconciled", `silentError=${silentError}: must not misclassify as stale`);
    assert.equal(res.activeId, null);
    assert.ok(res.error instanceof Error);
    assert.equal(session.getState().current, null, "mismatched UI score A must be cleared");
    assert.deepEqual(clearedReasons, ["reconcile"]);
    assert.equal(notices.filter((n) => n.error).length, silentError ? 0 : 1);
  }

  // 2b. getActiveScore() itself throws during reconcile -> clears session, notifies once (or 0 if silent).
  for (const silentError of [false, true]) {
    const native = createMockNative([makeSong("A", "曲A"), makeSong("B", "曲B")]);
    const session = createScoreSession();
    const notices: { text: string; error: boolean }[] = [];
    let failSnapshot = false;

    const activation = createScoreActivation({
      session,
      openLibraryScore: async (id, seq) => {
        if (id === "B") throw new Error("打开 B 失败");
        return native.open(id, seq);
      },
      deleteLibraryScore: async (id, rev) => native.deleteScore(id, rev),
      getActiveScore: async () => {
        if (failSnapshot) throw new Error("读取原生快照失败");
        return native.getSnapshot();
      },
      message: (text, error = false) => notices.push({ text, error }),
    });

    assert.equal((await activation.openScore("A")).status, "activated");
    failSnapshot = true;

    const res = await activation.openScore("B", { silentError });
    assert.equal(res.status, "reconciled");
    assert.equal(res.activeId, null);
    assert.equal(session.getState().current, null);
    assert.equal(notices.filter((n) => n.error).length, silentError ? 0 : 1);
  }

  // 2c. Reconcile's re-open returns activated: false with NO 3rd switch -> clears session, notifies once (or 0 if silent).
  for (const silentError of [false, true]) {
    const native = createMockNative([makeSong("A", "曲A"), makeSong("B", "曲B")]);
    const session = createScoreSession();
    const notices: { text: string; error: boolean }[] = [];
    let bAttempts = 0;

    const activation = createScoreActivation({
      session,
      openLibraryScore: async (id, seq) => {
        if (id === "B") {
          bAttempts += 1;
          if (bAttempts === 1) return native.open(id, seq);
          return { ...makeSong("B", "曲B"), activated: false };
        }
        return native.open(id, seq);
      },
      onValidateCommit: (opened) => {
        if (opened.id === "B") throw new Error("前端校验 B 失败");
      },
      deleteLibraryScore: async (id, rev) => native.deleteScore(id, rev),
      getActiveScore: async () => native.getSnapshot(),
      message: (text, error = false) => notices.push({ text, error }),
    });

    assert.equal((await activation.openScore("A")).status, "activated");
    const res = await activation.openScore("B", { silentError });
    assert.equal(res.status, "reconciled");
    assert.equal(res.activeId, null);
    assert.equal(session.getState().current, null);
    assert.equal(notices.filter((n) => n.error).length, silentError ? 0 : 1);
  }

  // 2d. While reconcile's re-open of B is in flight (and subsequently throws), user switches to C:
  //     old reconcile MUST return stale, keep C intact, never clear session, never overwrite recent,
  //     and never emit a misleading error toast.
  {
    const native = createMockNative([makeSong("A", "曲A"), makeSong("B", "曲B"), makeSong("C", "曲C")]);
    const session = createScoreSession();
    let recent: { id: string; title: string }[] = [];
    const notices: { text: string; error: boolean }[] = [];
    let clearedCount = 0;
    let bAttempts = 0;
    const reconcileReopenGate = deferred<OpenScore>();

    const activation = createScoreActivation({
      session,
      openLibraryScore: async (id, seq) => {
        if (id === "B") {
          bAttempts += 1;
          if (bAttempts === 1) return native.open(id, seq);
          return reconcileReopenGate.promise;
        }
        return native.open(id, seq);
      },
      onValidateCommit: (opened) => {
        if (opened.id === "B") throw new Error("切到 B 后前端接收失败");
      },
      deleteLibraryScore: async (id, rev) => native.deleteScore(id, rev),
      getActiveScore: async () => native.getSnapshot(),
      onCommitted: (opened, { recordRecent }) => {
        if (recordRecent) recent = rememberRecentSong(recent, opened.id, opened.score.Title);
      },
      onCleared: () => { clearedCount += 1; },
      message: (text, error = false) => notices.push({ text, error }),
    });

    assert.equal((await activation.openScore("A")).status, "activated");
    const openBPromise = activation.openScore("B");

    // Wait until reconcile has entered the second openLibraryScore("B", reconcileSeq) call.
    for (let i = 0; i < 10 && bAttempts < 2; i += 1) {
      await Promise.resolve();
    }
    assert.equal(bAttempts, 2, "reconcile should be awaiting second open of B");

    // User switches to C while reconcile is pending.
    const openCRes = await activation.openScore("C");
    assert.equal(openCRes.status, "activated");
    const genC = native.startPlayback("C");
    assert.equal(session.getState().current?.id, "C");
    assert.deepEqual(recent.map((r) => r.id), ["C", "A"]);

    // Now the stale reconcile attempt fails with an error!
    reconcileReopenGate.reject(new Error("旧核对超时失败"));
    const openBRes = await openBPromise;

    assert.equal(openBRes.status, "stale");
    assert.equal(session.getState().current?.id, "C", "old reconcile failure must not clear C");
    assert.equal(native.getSnapshot().scoreId, "C");
    assert.equal(native.getPlayingOwner()?.generation, genC);
    assert.deepEqual(recent.map((r) => r.id), ["C", "A"]);
    assert.equal(clearedCount, 0);
    assert.equal(notices.filter((n) => n.error).length, 0);
  }

  // 2e. Standalone reconcileWithNative() re-open failure without concurrent switch clears mismatched
  //     session and reports explicit error; concurrent switch C during getActiveScore() yields stale.
  {
    const native = createMockNative([makeSong("A", "曲A"), makeSong("B", "曲B"), makeSong("C", "曲C")]);
    const session = createScoreSession();
    const notices: { text: string; error: boolean }[] = [];
    let failReopenB = true;

    const activation = createScoreActivation({
      session,
      openLibraryScore: async (id, seq) => {
        if (id === "B" && failReopenB) throw new Error("核对重开 B 失败");
        return native.open(id, seq);
      },
      deleteLibraryScore: async (id, rev) => native.deleteScore(id, rev),
      getActiveScore: async () => native.getSnapshot(),
      message: (text, error = false) => notices.push({ text, error }),
    });

    assert.equal((await activation.openScore("A")).status, "activated");
    // Drift native directly to B (simulating external native switch).
    native.open("B", 50);

    const reconcileFail = await activation.reconcileWithNative();
    assert.equal(reconcileFail.status, "reconciled");
    assert.equal(reconcileFail.activeId, null);
    assert.ok(reconcileFail.error instanceof Error);
    assert.equal(session.getState().current, null);
    assert.equal(notices.filter((n) => n.error).length, 1);

    // Next normal switch to C works immediately with floor synced past 50.
    failReopenB = false;
    assert.equal((await activation.openScore("C")).status, "activated");
    assert.equal(session.getState().current?.id, "C");
    assert.equal(native.getSnapshot().scoreId, "C");
  }
}

async function testR1R2ChainedLifecycleAfterRebuild() {
  // Full chain after frontend rebuild against a live native backend at seq=40:
  // startup restore -> edit save -> import -> delete active with fallback.
  const native = createMockNative([makeSong("A", "原曲A", 1), makeSong("B", "备用B", 1)]);
  native.open("A", 40);

  const session = createScoreSession();
  let recent: { id: string; title: string }[] = [];
  const notices: { text: string; error: boolean }[] = [];

  const activation = createScoreActivation({
    session,
    openLibraryScore: async (id, seq) => native.open(id, seq),
    deleteLibraryScore: async (id, rev) => native.deleteScore(id, rev),
    getActiveScore: async () => native.getSnapshot(),
    onCommitted: (opened, { recordRecent }) => {
      if (recordRecent) recent = rememberRecentSong(recent, opened.id, opened.score.Title);
    },
    message: (text, error = false) => notices.push({ text, error }),
  });

  const edits = createScoreEdits({
    session,
    isBusy: () => false,
    perform: (task) => task(),
    refreshLibrary: () => {},
    message: (text, error = false) => notices.push({ text, error }),
    send: async (_cmd, payload): Promise<ScoreState> => {
      const existing = native.db.get(payload.id);
      assert.ok(existing && existing.revision === payload.revision);
      const updated: OpenScore = {
        ...structuredClone(existing),
        revision: existing.revision + 1,
        score: { ...structuredClone(existing.score), Title: "原曲A·已保存" },
        history: { step: 1, canUndo: true, canRedo: false },
      };
      native.db.set(updated.id, structuredClone(updated));
      return { revision: updated.revision, score: updated.score, history: updated.history };
    },
  });

  // 1. Startup restore after rebuild prunes missing candidate (seq=41) and activates A (seq=42).
  const pruned: string[] = [];
  const restored = await activation.restoreStartup(["deleted-old", "A", "B"], {
    onInvalidCandidate: (id) => pruned.push(id),
  });
  assert.equal(restored.status, "activated");
  assert.deepEqual(pruned, ["deleted-old"]);
  assert.equal(session.getState().current?.id, "A");
  assert.equal(native.getSnapshot().activationSeq, 42);

  // 2. Edit & save A (revision 1 -> 2).
  await edits.mutate("edit_lyric", { lineIndex: 0, text: "新歌词", alternate: null }, "已保存");
  assert.equal(session.getState().current?.revision, 2);
  assert.equal(session.getState().current?.score.Title, "原曲A·已保存");

  // 3. Import new song IMP and activate it at seq=43.
  const imported = await activation.activateImported(
    async (seq) => native.importScore(makeSong("IMP", "新导入曲", 1), seq),
  );
  assert.equal(imported.status, "activated");
  assert.equal(session.getState().current?.id, "IMP");
  assert.equal(native.getSnapshot().scoreId, "IMP");
  assert.equal(native.getSnapshot().activationSeq, 43);

  // 4. Delete active IMP -> falls back to edited A (revision=2) with consistent UI & native state.
  const deleted = await activation.deleteScore(
    { id: "IMP", revision: 1, title: "新导入曲" },
    {
      fallbackIds: () => ["A", "B"],
      onDeleted: (id) => { recent = recent.filter((r) => r.id !== id); },
    },
  );
  assert.equal(deleted.status, "deleted_active_fallback");
  assert.equal(deleted.fallback.status, "activated");
  assert.equal(session.getState().current?.id, "A");
  assert.equal(session.getState().current?.revision, 2);
  assert.equal(session.getState().current?.score.Title, "原曲A·已保存");
  assert.equal(native.getSnapshot().scoreId, "A");
  assert.equal(recent[0]?.id, "A");
  assert.equal(notices.filter((n) => n.error).length, 0);
}

async function testR4StartupRestoreNeverPrunesValidRecentOnTransientFailure() {
  // 4a. First getActiveScore() throws transient IPC error, subsequent snapshots succeed:
  //     B must NOT be pruned, startup retries sync and opens B first (never opening C).
  {
    const native = createMockNative([makeSong("A", "原曲A"), makeSong("B", "最近B"), makeSong("C", "备用C")]);
    native.open("A", 40);
    const session = createScoreSession();
    let recent: { id: string; title: string }[] = [{ id: "B", title: "最近B" }, { id: "C", title: "备用C" }];
    const invalidCallbacks: string[] = [];
    const openCalls: { id: string; seq: number }[] = [];
    let snapshotCalls = 0;

    const activation = createScoreActivation({
      session,
      openLibraryScore: async (id, seq) => {
        openCalls.push({ id, seq });
        return native.open(id, seq);
      },
      deleteLibraryScore: async (id, rev) => native.deleteScore(id, rev),
      getActiveScore: async () => {
        snapshotCalls += 1;
        if (snapshotCalls === 1) throw new Error("临时通信错误");
        return native.getSnapshot();
      },
      onCommitted: (opened, { recordRecent }) => {
        if (recordRecent) recent = rememberRecentSong(recent, opened.id, opened.score.Title);
      },
      message: () => {},
    });

    const res = await activation.restoreStartup(["B", "C"], {
      onInvalidCandidate: (id) => {
        invalidCallbacks.push(id);
        recent = recent.filter((item) => item.id !== id);
      },
    });

    assert.equal(res.status, "activated", "startup must recover sync and activate B");
    assert.deepEqual(invalidCallbacks, [], "valid candidate B must never be marked invalid");
    assert.deepEqual(openCalls, [{ id: "B", seq: 41 }], "must prioritize B and never open C when B succeeds");
    assert.equal(session.getState().current?.id, "B");
    assert.equal(native.getSnapshot().scoreId, "B");
    assert.equal(native.getSnapshot().activationSeq, 41);
    assert.deepEqual(recent.map((r) => r.id), ["B", "C"]);
  }

  // 4b-1. Persistent snapshot failure: no valid recent record removed, bounded retries (no loop),
  //       and once communication recovers the user can still manually open a score.
  {
    const native = createMockNative([makeSong("A", "原曲A"), makeSong("B", "最近B"), makeSong("C", "备用C")]);
    native.open("A", 40);
    const session = createScoreSession();
    let recent: { id: string; title: string }[] = [{ id: "B", title: "最近B" }, { id: "C", title: "备用C" }];
    const invalidCallbacks: string[] = [];
    const openCalls: { id: string; seq: number }[] = [];
    let snapshotCalls = 0;
    let commBroken = true;

    const activation = createScoreActivation({
      session,
      openLibraryScore: async (id, seq) => {
        openCalls.push({ id, seq });
        return native.open(id, seq);
      },
      deleteLibraryScore: async (id, rev) => native.deleteScore(id, rev),
      getActiveScore: async () => {
        snapshotCalls += 1;
        if (commBroken) throw new Error("IPC 通信持续中断");
        return native.getSnapshot();
      },
      onCommitted: (opened, { recordRecent }) => {
        if (recordRecent) recent = rememberRecentSong(recent, opened.id, opened.score.Title);
      },
      message: () => {},
    });

    const startupRes = await activation.restoreStartup(["B", "C"], {
      onInvalidCandidate: (id) => {
        invalidCallbacks.push(id);
        recent = recent.filter((item) => item.id !== id);
      },
    });
    assert.equal(startupRes.status, "failed");
    assert.ok(snapshotCalls >= 1 && snapshotCalls <= 3, `expected bounded snapshot attempts, got ${snapshotCalls}`);
    assert.deepEqual(openCalls, [], "must not fire unsynced opens when snapshot sync failed");
    assert.deepEqual(invalidCallbacks, [], "must not remove valid recent records on snapshot failure");
    assert.deepEqual(recent.map((r) => r.id), ["B", "C"]);
    assert.equal(session.getState().current, null);

    // Repeating restoreStartup does not spin in an infinite retry loop.
    const secondStartup = await activation.restoreStartup(["B", "C"], {
      onInvalidCandidate: (id) => invalidCallbacks.push(id),
    });
    assert.equal(secondStartup.status, "stale");
    assert.equal(invalidCallbacks.length, 0);

    // Once communication recovers, manual switch succeeds on first click.
    commBroken = false;
    const manualRes = await activation.openScore("B");
    assert.equal(manualRes.status, "activated");
    assert.equal(session.getState().current?.id, "B");
    assert.equal(native.getSnapshot().scoreId, "B");
    assert.equal(native.getSnapshot().activationSeq, 41);
  }

  // 4b-2. Snapshot succeeds, then openLibraryScore throws transient communication/unknown error:
  //       no valid recent record removed, bounded attempts, and manual switch works after recovery.
  {
    const native = createMockNative([makeSong("A", "原曲A"), makeSong("B", "最近B"), makeSong("C", "备用C")]);
    native.open("A", 40);
    const session = createScoreSession();
    let recent: { id: string; title: string }[] = [{ id: "B", title: "最近B" }, { id: "C", title: "备用C" }];
    const invalidCallbacks: string[] = [];
    let openAttempts = 0;
    let openCommBroken = true;

    const activation = createScoreActivation({
      session,
      openLibraryScore: async (id, seq) => {
        openAttempts += 1;
        if (openCommBroken) throw new Error("IPC 打开通信中断");
        return native.open(id, seq);
      },
      deleteLibraryScore: async (id, rev) => native.deleteScore(id, rev),
      getActiveScore: async () => native.getSnapshot(),
      onCommitted: (opened, { recordRecent }) => {
        if (recordRecent) recent = rememberRecentSong(recent, opened.id, opened.score.Title);
      },
      message: () => {},
    });

    const startupRes = await activation.restoreStartup(["B", "C"], {
      onInvalidCandidate: (id) => {
        invalidCallbacks.push(id);
        recent = recent.filter((item) => item.id !== id);
      },
    });
    assert.notEqual(startupRes.status, "activated");
    assert.ok(openAttempts <= 4, `expected bounded open attempts, got ${openAttempts}`);
    assert.deepEqual(invalidCallbacks, [], "communication error during open must never prune valid recent records");
    assert.deepEqual(recent.map((r) => r.id), ["B", "C"]);

    // Once communication recovers, user can manually switch to C cleanly.
    openCommBroken = false;
    const manualC = await activation.openScore("C");
    assert.equal(manualC.status, "activated");
    assert.equal(session.getState().current?.id, "C");
    assert.equal(native.getSnapshot().scoreId, "C");
  }

  // 4c. B is explicitly confirmed missing/deleted by native, C is valid:
  //     prune ONLY B once and activate C with UI & native aligned on C.
  {
    const native = createMockNative([makeSong("C", "有效备用C")]);
    native.restoreClear(40);
    const session = createScoreSession();
    let recent: { id: string; title: string }[] = [{ id: "B-missing", title: "已删B" }, { id: "C", title: "有效备用C" }];
    const invalidCallbacks: string[] = [];

    const activation = createScoreActivation({
      session,
      openLibraryScore: async (id, seq) => {
        if (id === "B-missing") {
          throw new NativeCommandError("曲谱不存在或已删除。", IPC_ERROR_CODES.SCORE_NOT_FOUND);
        }
        return native.open(id, seq);
      },
      deleteLibraryScore: async (id, rev) => native.deleteScore(id, rev),
      getActiveScore: async () => native.getSnapshot(),
      onCommitted: (opened, { recordRecent }) => {
        if (recordRecent) recent = rememberRecentSong(recent, opened.id, opened.score.Title);
      },
      message: () => {},
    });

    const res = await activation.restoreStartup(["B-missing", "C"], {
      onInvalidCandidate: (id) => {
        invalidCallbacks.push(id);
        recent = recent.filter((item) => item.id !== id);
      },
    });
    assert.equal(res.status, "activated");
    assert.deepEqual(invalidCallbacks, ["B-missing"]);
    assert.equal(session.getState().current?.id, "C");
    assert.equal(native.getSnapshot().scoreId, "C");
    assert.deepEqual(recent.map((r) => r.id), ["C"]);
  }

  // 4d. During sync/retry (and during delayed candidate open), user actively opens D:
  //     D stays active, and late startup outcome must neither overwrite D nor remove B/C.
  {
    const native = createMockNative([
      makeSong("A", "原曲A"),
      makeSong("B", "最近B"),
      makeSong("C", "备用C"),
      makeSong("D", "用户点选D"),
    ]);
    native.open("A", 40);
    const session = createScoreSession();
    let recent: { id: string; title: string }[] = [{ id: "B", title: "最近B" }, { id: "C", title: "备用C" }];
    const invalidCallbacks: string[] = [];
    const snapGate1 = deferred<ActiveScoreSnapshot>();
    const snapGate2 = deferred<ActiveScoreSnapshot>();
    let snapCall = 0;

    const activation = createScoreActivation({
      session,
      openLibraryScore: async (id, seq) => native.open(id, seq),
      deleteLibraryScore: async (id, rev) => native.deleteScore(id, rev),
      getActiveScore: async () => {
        snapCall += 1;
        if (snapCall === 1) return snapGate1.promise;
        if (snapCall === 2) return snapGate2.promise;
        return native.getSnapshot();
      },
      onCommitted: (opened, { recordRecent }) => {
        if (recordRecent) recent = rememberRecentSong(recent, opened.id, opened.score.Title);
      },
      message: () => {},
    });

    const startupPromise = activation.restoreStartup(["B", "C"], {
      onInvalidCandidate: (id) => {
        invalidCallbacks.push(id);
        recent = recent.filter((item) => item.id !== id);
      },
    });

    // Fail first snapshot so startup enters retry sync; user clicks D while retry snapshot is pending!
    snapGate1.reject(new Error("首次快照临时中断"));
    for (let i = 0; i < 10 && snapCall < 2; i += 1) {
      await Promise.resolve();
    }
    const openDPromise = activation.openScore("D");
    snapGate2.resolve(native.getSnapshot());

    const [startupRes, openDRes] = await Promise.all([startupPromise, openDPromise]);
    assert.equal(startupRes.status, "stale");
    assert.equal(openDRes.status, "activated");
    assert.equal(session.getState().current?.id, "D");
    assert.equal(native.getSnapshot().scoreId, "D");
    assert.deepEqual(invalidCallbacks, [], "late startup must not prune B or C after user chose D");
    assert.deepEqual(recent.map((r) => r.id), ["D", "B", "C"]);
  }

  // 4d-2. Even if startup's in-flight candidate B later fails with missing error AFTER user clicked D,
  //       startup must return stale without clobbering D or pruning B/C.
  {
    const native = createMockNative([makeSong("D", "用户点选D"), makeSong("C", "备用C")]);
    native.restoreClear(40);
    const session = createScoreSession();
    let recent: { id: string; title: string }[] = [{ id: "B", title: "最近B" }, { id: "C", title: "备用C" }];
    const invalidCallbacks: string[] = [];
    const openBGate = deferred<OpenScore>();
    let bStarted = false;

    const activation = createScoreActivation({
      session,
      openLibraryScore: async (id, seq) => {
        if (id === "B") {
          bStarted = true;
          return openBGate.promise;
        }
        return native.open(id, seq);
      },
      deleteLibraryScore: async (id, rev) => native.deleteScore(id, rev),
      getActiveScore: async () => native.getSnapshot(),
      onCommitted: (opened, { recordRecent }) => {
        if (recordRecent) recent = rememberRecentSong(recent, opened.id, opened.score.Title);
      },
      message: () => {},
    });

    const startupPromise = activation.restoreStartup(["B", "C"], {
      onInvalidCandidate: (id) => {
        invalidCallbacks.push(id);
        recent = recent.filter((item) => item.id !== id);
      },
    });
    for (let i = 0; i < 10 && !bStarted; i += 1) {
      await Promise.resolve();
    }
    assert.equal(bStarted, true);

    const openDRes = await activation.openScore("D");
    assert.equal(openDRes.status, "activated");

    openBGate.reject(new NativeCommandError("曲谱不存在或已删除。", IPC_ERROR_CODES.SCORE_NOT_FOUND));
    const startupRes = await startupPromise;
    assert.equal(startupRes.status, "stale");
    assert.equal(session.getState().current?.id, "D");
    assert.equal(native.getSnapshot().scoreId, "D");
    assert.deepEqual(invalidCallbacks, []);
    assert.deepEqual(recent.map((r) => r.id), ["D", "B", "C"]);
  }

  // 4e. External native seq advance causes stale error on B after initial sync:
  //     startup re-syncs once and retries B (never pruning B and never opening C).
  {
    const native = createMockNative([makeSong("A", "原曲A"), makeSong("B", "最近B"), makeSong("C", "备用C")]);
    native.open("A", 40);
    const session = createScoreSession();
    let recent: { id: string; title: string }[] = [{ id: "B", title: "最近B" }, { id: "C", title: "备用C" }];
    const invalidCallbacks: string[] = [];
    const openCalls: { id: string; seq: number }[] = [];
    let bumpedOnce = false;

    const activation = createScoreActivation({
      session,
      openLibraryScore: async (id, seq) => {
        openCalls.push({ id, seq });
        if (!bumpedOnce) {
          bumpedOnce = true;
          // External native advance before B's first request reaches Rust.
          native.open("A", 45);
        }
        return native.open(id, seq);
      },
      deleteLibraryScore: async (id, rev) => native.deleteScore(id, rev),
      getActiveScore: async () => native.getSnapshot(),
      onCommitted: (opened, { recordRecent }) => {
        if (recordRecent) recent = rememberRecentSong(recent, opened.id, opened.score.Title);
      },
      message: () => {},
    });

    const res = await activation.restoreStartup(["B", "C"], {
      onInvalidCandidate: (id) => {
        invalidCallbacks.push(id);
        recent = recent.filter((item) => item.id !== id);
      },
    });
    assert.equal(res.status, "activated");
    assert.deepEqual(invalidCallbacks, [], "stale activation error must never prune B");
    assert.deepEqual(openCalls, [{ id: "B", seq: 41 }, { id: "B", seq: 46 }], "must retry B after re-sync and never open C");
    assert.equal(session.getState().current?.id, "B");
    assert.equal(native.getSnapshot().scoreId, "B");
    assert.equal(native.getSnapshot().activationSeq, 46);
    assert.deepEqual(recent.map((r) => r.id), ["B", "C"]);
  }
}

async function testR5StructuredIpcErrorCodesAndRecentProtection() {
  // 5a. Explicit SCORE_NOT_FOUND code prunes B once and opens C regardless of prompt language.
  for (const payload of [
    { code: IPC_ERROR_CODES.SCORE_NOT_FOUND, message: "曲谱不存在或已删除。" },
    { code: IPC_ERROR_CODES.SCORE_NOT_FOUND, message: "Target score was deleted." },
    new NativeCommandError("Not found (localized)", IPC_ERROR_CODES.SCORE_NOT_FOUND),
  ]) {
    const native = createMockNative([makeSong("C", "有效曲C")]);
    native.restoreClear(40);
    const session = createScoreSession();
    let recent: { id: string; title: string }[] = [{ id: "B", title: "已删B" }, { id: "C", title: "有效曲C" }];
    const invalidCallbacks: string[] = [];

    const activation = createScoreActivation({
      session,
      openLibraryScore: async (id, seq) => {
        if (id === "B") throw payload;
        return native.open(id, seq);
      },
      deleteLibraryScore: async (id, rev) => native.deleteScore(id, rev),
      getActiveScore: async () => native.getSnapshot(),
      onCommitted: (opened, { recordRecent }) => {
        if (recordRecent) recent = rememberRecentSong(recent, opened.id, opened.score.Title);
      },
      message: () => {},
    });

    const res = await activation.restoreStartup(["B", "C"], {
      onInvalidCandidate: (id) => {
        invalidCallbacks.push(id);
        recent = recent.filter((item) => item.id !== id);
      },
    });
    assert.equal(res.status, "activated");
    assert.deepEqual(invalidCallbacks, ["B"]);
    assert.equal(session.getState().current?.id, "C");
    assert.equal(native.getSnapshot().scoreId, "C");
    assert.deepEqual(recent.map((r) => r.id), ["C"]);
  }

  // 5b. Ambiguous negation prose, legacy strings, unknown codes with missing-score prose,
  //     and missing-field payloads MUST NEVER trigger onInvalidCandidate, while still formatting
  //     readable messages (never "[object Object]") on manual open & refreshActiveScore.
  const nonPruningErrors: { label: string; error: unknown; expectedMessagePart: string }[] = [
    {
      label: "ambiguous negation prose",
      error: "无法确认曲谱不存在，连接中断",
      expectedMessagePart: "无法确认曲谱不存在，连接中断",
    },
    {
      label: "legacy rusqlite string",
      error: "Query returned no rows",
      expectedMessagePart: "Query returned no rows",
    },
    {
      label: "legacy Chinese missing string without code",
      error: "曲谱不存在或已删除。",
      expectedMessagePart: "曲谱不存在或已删除。",
    },
    {
      label: "unknown future code with missing prose",
      error: { code: "FUTURE_TRANSPORT_ERR", message: "曲谱不存在" },
      expectedMessagePart: "曲谱不存在",
    },
    {
      label: "incomplete object missing message",
      error: { code: IPC_ERROR_CODES.SCORE_NOT_FOUND },
      expectedMessagePart: "操作失败",
    },
    {
      label: "incomplete object missing code",
      error: { message: "曲谱不存在或已删除。" },
      expectedMessagePart: "曲谱不存在或已删除。",
    },
    {
      label: "non-missing FILE_ERROR / INTERNAL codes",
      error: { code: IPC_ERROR_CODES.FILE_ERROR, message: "伴奏文件缺失。" },
      expectedMessagePart: "伴奏文件缺失。",
    },
    {
      label: "explicit CANCELLED code",
      error: { code: IPC_ERROR_CODES.CANCELLED, message: "操作已取消。" },
      expectedMessagePart: "操作已取消。",
    },
  ];

  for (const sample of nonPruningErrors) {
    // Startup restore: allows fallback to C, NEVER prunes B!
    const native = createMockNative([makeSong("B", "有效B"), makeSong("C", "有效C")]);
    native.restoreClear(40);
    const session = createScoreSession();
    let recent: { id: string; title: string }[] = [{ id: "B", title: "有效B" }, { id: "C", title: "有效C" }];
    const invalidCallbacks: string[] = [];
    const notices: { text: string; error: boolean }[] = [];

    const activation = createScoreActivation({
      session,
      openLibraryScore: async (id, seq) => {
        if (id === "B") throw sample.error;
        return native.open(id, seq);
      },
      deleteLibraryScore: async (id, rev) => native.deleteScore(id, rev),
      getActiveScore: async () => native.getSnapshot(),
      onCommitted: (opened, { recordRecent }) => {
        if (recordRecent) recent = rememberRecentSong(recent, opened.id, opened.score.Title);
      },
      message: (text, error = false) => notices.push({ text, error }),
    });

    const startupRes = await activation.restoreStartup(["B", "C"], {
      onInvalidCandidate: (id) => {
        invalidCallbacks.push(id);
        recent = recent.filter((item) => item.id !== id);
      },
    });
    assert.equal(startupRes.status, "activated", `${sample.label}: should fall back to C`);
    assert.deepEqual(invalidCallbacks, [], `${sample.label}: must NEVER prune B`);
    assert.equal(session.getState().current?.id, "C");
    assert.deepEqual(recent.map((r) => r.id), ["C", "B"]);

    // Manual open failure & refreshActiveScore failure must show readable text, never "[object Object]".
    notices.length = 0;
    const manualRes = await activation.openScore("B");
    assert.equal(manualRes.status, "failed");
    assert.equal(notices.length, 1);
    assert.equal(notices[0].text.includes("[object Object]"), false, `${sample.label}: manual open leaked [object Object]`);
    assert.ok(
      notices[0].text.includes(sample.expectedMessagePart),
      `${sample.label}: expected "${sample.expectedMessagePart}", got "${notices[0].text}"`,
    );

    notices.length = 0;
    const activeC = session.getState().current!;
    const refreshRes = await activation.refreshActiveScore(activeC, async () => {
      throw sample.error;
    });
    assert.equal(refreshRes.status, "failed");
    assert.equal(notices.length, 1);
    assert.equal(notices[0].text.includes("[object Object]"), false, `${sample.label}: refreshActiveScore leaked [object Object]`);
    assert.ok(
      notices[0].text.includes(sample.expectedMessagePart),
      `${sample.label}: expected "${sample.expectedMessagePart}", got "${notices[0].text}"`,
    );
  }

  // 5c. User preempts startup by opening D; late raw { code: "SCORE_NOT_FOUND", message } for B
  //     must return stale without pruning B or overriding D.
  {
    const native = createMockNative([makeSong("D", "用户曲D"), makeSong("C", "备用C")]);
    native.restoreClear(40);
    const session = createScoreSession();
    let recent: { id: string; title: string }[] = [{ id: "B", title: "最近B" }, { id: "C", title: "备用C" }];
    const invalidCallbacks: string[] = [];
    const openBGate = deferred<OpenScore>();
    let bStarted = false;

    const activation = createScoreActivation({
      session,
      openLibraryScore: async (id, seq) => {
        if (id === "B") {
          bStarted = true;
          return openBGate.promise;
        }
        return native.open(id, seq);
      },
      deleteLibraryScore: async (id, rev) => native.deleteScore(id, rev),
      getActiveScore: async () => native.getSnapshot(),
      onCommitted: (opened, { recordRecent }) => {
        if (recordRecent) recent = rememberRecentSong(recent, opened.id, opened.score.Title);
      },
      message: () => {},
    });

    const startupPromise = activation.restoreStartup(["B", "C"], {
      onInvalidCandidate: (id) => {
        invalidCallbacks.push(id);
        recent = recent.filter((item) => item.id !== id);
      },
    });
    for (let i = 0; i < 10 && !bStarted; i += 1) {
      await Promise.resolve();
    }
    assert.equal(bStarted, true);

    const openD = await activation.openScore("D");
    assert.equal(openD.status, "activated");

    openBGate.reject({ code: IPC_ERROR_CODES.SCORE_NOT_FOUND, message: "Score deleted" });
    const startupRes = await startupPromise;
    assert.equal(startupRes.status, "stale");
    assert.equal(session.getState().current?.id, "D");
    assert.equal(native.getSnapshot().scoreId, "D");
    assert.deepEqual(invalidCallbacks, []);
    assert.deepEqual(recent.map((r) => r.id), ["D", "B", "C"]);
  }
}

async function testR7StagedRestoreCommitVsRefreshAndReconcile() {
  // Helper: simulated auxiliary store that tracks prepare/invalidate/refresh calls and
  // strictly prevents stale cache auto-saves after restore commit until reload succeeds.
  function createMockAuxStore(key: string, label: string, initialValue: string) {
    let value = initialValue;
    let stale = false;
    let locked = false;
    let prepareCalls = 0;
    let refreshCalls = 0;
    let autoSaveWrites = 0;
    let failPrepare: Error | null = null;
    let failRefreshCount = 0;
    let nextDbValue = `${key}:restored`;

    const task: RestoreAuxiliaryTask = {
      key,
      label,
      prepare: async () => {
        prepareCalls += 1;
        locked = true;
        if (failPrepare) {
          locked = false;
          throw failPrepare;
        }
      },
      invalidateCache: () => {
        stale = true;
      },
      refresh: async () => {
        refreshCalls += 1;
        if (failRefreshCount > 0) {
          failRefreshCount -= 1;
          throw new Error(`${label}读取失败`);
        }
        value = nextDbValue;
        stale = false;
      },
      cleanup: () => {
        locked = false;
      },
    };

    return {
      task,
      attemptAutoSave() {
        if (stale) return false;
        autoSaveWrites += 1;
        return true;
      },
      getState: () => ({ value, stale, locked, prepareCalls, refreshCalls, autoSaveWrites }),
      setFailPrepare(err: Error | null) { failPrepare = err; },
      setFailRefreshCount(count: number) { failRefreshCount = count; },
      setNextDbValue(next: string) { nextDbValue = next; },
    };
  }

  // 7a. Pre-commit preparation failure (auxiliary flush throws before native restore):
  //     session A untouched, 0 clears, 0 native restore calls, 0 library/snapshot refreshes,
  //     no cache invalidation, and no startup auto-select triggered.
  {
    const native = createMockNative([makeSong("A", "原曲A"), makeSong("B", "备份B")]);
    const session = createScoreSession();
    let cleared = 0;
    let libRefreshes = 0;
    let snapRefreshes = 0;
    let nativeRestoreCalls = 0;

    const activation = createScoreActivation({
      session,
      openLibraryScore: async (id, seq) => native.open(id, seq),
      deleteLibraryScore: async (id, rev) => native.deleteScore(id, rev),
      getActiveScore: async () => native.getSnapshot(),
      onCleared: () => { cleared += 1; },
      onRefreshLibrary: () => { libRefreshes += 1; },
      message: () => {},
    });

    await activation.openScore("A");
    const sessionA = session.getState().current!;
    const genA = native.startPlayback("A");

    const deck = createMockAuxStore("realSongDeck", "真歌库", "deck:old");
    const drill = createMockAuxStore("drillProgress", "练功记录", "drill:old");
    const notebook = createMockAuxStore("notebook", "收集本", "nb:old");
    notebook.setFailPrepare(new Error("收集本预保存失败"));

    const outcome = await activation.runLibraryRestore({
      auxiliaryTasks: [deck.task, drill.task, notebook.task],
      commitRestore: async (seq) => {
        nativeRestoreCalls += 1;
        native.restoreClear(seq);
        return { committed: true, playbackCleared: true, playbackCleanupWarning: null };
      },
      allowStartupRestore: true,
      onRefreshSnapshots: () => { snapRefreshes += 1; },
    });

    assert.equal(outcome.status, "pre_commit_failed");
    assert.equal(outcome.committed, false);
    assert.equal(outcome.phase, "prepare");
    assert.equal(nativeRestoreCalls, 0);
    assert.equal(cleared, 0);
    assert.equal(libRefreshes, 0);
    assert.equal(snapRefreshes, 0);
    assert.equal(session.getState().current, sessionA);
    assert.equal(session.getState().writePaused, false);
    assert.equal(native.getSnapshot().scoreId, "A");
    assert.equal(native.getPlayingOwner()?.generation, genA);
    assert.equal(deck.getState().locked, false);
    assert.equal(drill.getState().locked, false);
    assert.equal(notebook.getState().locked, false);
    assert.equal(notebook.getState().stale, false);
  }

  // 7b. Pre-commit native rejection (RESTORE_REJECTED, e.g. R6 corrupt ZIP/snapshot):
  //     active session stays intact (0 clears), empty workspace does NOT re-enable startup restore.
  {
    const native = createMockNative([makeSong("A", "原曲A")]);
    const session = createScoreSession();
    let cleared = 0;
    let libRefreshes = 0;
    let snapRefreshes = 0;
    let nativeRestoreCalls = 0;

    const activation = createScoreActivation({
      session,
      openLibraryScore: async (id, seq) => native.open(id, seq),
      deleteLibraryScore: async (id, rev) => native.deleteScore(id, rev),
      getActiveScore: async () => native.getSnapshot(),
      onCleared: () => { cleared += 1; },
      onRefreshLibrary: () => { libRefreshes += 1; },
      message: () => {},
    });

    await activation.openScore("A");
    const sessionA = session.getState().current!;
    const notebook = createMockAuxStore("notebook", "收集本", "nb:old");

    const outcome = await activation.runLibraryRestore({
      auxiliaryTasks: [notebook.task],
      commitRestore: async () => {
        nativeRestoreCalls += 1;
        throw new NativeCommandError("整库备份校验失败（曲谱正文 · song_id=bad-1）", IPC_ERROR_CODES.RESTORE_REJECTED);
      },
      allowStartupRestore: true,
      onRefreshSnapshots: () => { snapRefreshes += 1; },
    });

    assert.equal(outcome.status, "pre_commit_failed");
    assert.equal(outcome.committed, false);
    assert.equal(outcome.phase, "commit");
    assert.equal(nativeRestoreCalls, 1);
    assert.equal(cleared, 0);
    assert.equal(libRefreshes, 0);
    assert.equal(snapRefreshes, 0);
    assert.equal(session.getState().current, sessionA);
    assert.equal(session.getState().writePaused, false);
    assert.equal(notebook.getState().stale, false);
    assert.equal(notebook.getState().locked, false);

    // Empty-workspace variant: pre-commit failure must NOT re-arm startup auto-select!
    const nativeEmpty = createMockNative([]);
    const sessionEmpty = createScoreSession();
    const actEmpty = createScoreActivation({
      session: sessionEmpty,
      openLibraryScore: async (id, seq) => nativeEmpty.open(id, seq),
      deleteLibraryScore: async (id, rev) => nativeEmpty.deleteScore(id, rev),
      getActiveScore: async () => nativeEmpty.getSnapshot(),
      message: () => {},
    });
    assert.equal((await actEmpty.restoreStartup(["missing"])).status, "failed");
    nativeEmpty.db.set("later", makeSong("later", "后加曲"));
    const rejectedEmpty = await actEmpty.runLibraryRestore({
      commitRestore: async () => {
        throw { code: IPC_ERROR_CODES.RESTORE_REJECTED, message: "快照损坏，当前曲库未修改。" };
      },
      allowStartupRestore: true,
    });
    assert.equal(rejectedEmpty.status, "pre_commit_failed");
    assert.equal(
      (await actEmpty.restoreStartup(["later"])).status,
      "stale",
      "pre-commit restore failure must NOT re-enable startup auto-selection",
    );
  }

  // 7c. DB committed + independent auxiliary refresh failures (load_theory_notebook & realSongDeck fail)
  //     + playback cleanup warning + stale cache auto-save blocked + targeted retry NEVER re-runs DB restore!
  {
    const native = createMockNative([makeSong("A", "旧曲A")]);
    const session = createScoreSession();
    const clearedReasons: string[] = [];
    let libRefreshes = 0;
    let snapRefreshes = 0;
    let nativeRestoreCalls = 0;
    let safetySnapshotsCreated = 0;

    const activation = createScoreActivation({
      session,
      openLibraryScore: async (id, seq) => native.open(id, seq),
      deleteLibraryScore: async (id, rev) => native.deleteScore(id, rev),
      getActiveScore: async () => native.getSnapshot(),
      onCleared: ({ reason }) => clearedReasons.push(reason),
      onRefreshLibrary: () => { libRefreshes += 1; },
      message: () => {},
    });

    await activation.openScore("A");
    assert.equal(session.getState().current?.id, "A");

    const deck = createMockAuxStore("realSongDeck", "真歌库", "deck:old");
    const drill = createMockAuxStore("drillProgress", "练功记录", "drill:old");
    const notebook = createMockAuxStore("notebook", "收集本", "nb:old");
    // Fail realSongDeck twice, notebook once, drill succeeds immediately.
    deck.setFailRefreshCount(2);
    notebook.setFailRefreshCount(1);

    const outcome = await activation.runLibraryRestore({
      auxiliaryTasks: [deck.task, drill.task, notebook.task],
      commitRestore: async (seq) => {
        nativeRestoreCalls += 1;
        safetySnapshotsCreated += 1;
        native.db.clear();
        native.db.set("B", makeSong("B", "新库曲B"));
        native.restoreClear(seq);
        return {
          committed: true,
          playbackCleared: false,
          playbackCleanupWarning: "曲库已恢复，但清理旧播放状态失败：音频锁忙",
        };
      },
      allowStartupRestore: true,
      onRefreshSnapshots: () => { snapRefreshes += 1; },
    });

    assert.equal(outcome.status, "committed");
    assert.equal(outcome.committed, true);
    assert.equal(outcome.playbackCleared, false);
    assert.ok(outcome.playbackCleanupWarning?.includes("音频锁忙"));
    assert.equal(nativeRestoreCalls, 1);
    assert.equal(safetySnapshotsCreated, 1);
    assert.deepEqual(clearedReasons, ["restore"], "old session A MUST be cleared immediately upon DB commit");
    assert.equal(session.getState().current, null);
    assert.equal(native.getSnapshot().scoreId, null);
    assert.equal(libRefreshes, 1);
    assert.equal(snapRefreshes, 1);

    // Drill succeeded despite deck & notebook failing; failed stores remain stale and refuse auto-save!
    assert.equal(drill.getState().value, "drillProgress:restored");
    assert.equal(drill.getState().stale, false);
    assert.equal(drill.attemptAutoSave(), true);

    assert.equal(notebook.getState().stale, true);
    assert.equal(notebook.getState().locked, false);
    assert.equal(notebook.attemptAutoSave(), false, "stale notebook cache must NOT auto-save into restored DB");
    assert.equal(notebook.getState().autoSaveWrites, 0);

    assert.equal(deck.getState().stale, true);
    assert.equal(deck.attemptAutoSave(), false, "stale deck cache must NOT auto-save into restored DB");
    assert.equal(deck.getState().autoSaveWrites, 0);

    assert.deepEqual(outcome.failedRefreshes.map((f) => f.key), ["realSongDeck", "notebook"]);

    // Retry #1: only failed stores run; notebook succeeds, deck still fails; DB restore & safety snapshot STILL 1!
    const rem1 = await outcome.retryFailedRefreshes();
    assert.equal(nativeRestoreCalls, 1, "retry must NEVER re-run native restore");
    assert.equal(safetySnapshotsCreated, 1, "retry must NEVER create a second safety snapshot");
    assert.equal(drill.getState().refreshCalls, 1, "already-succeeded drill must not redundantly reload");
    assert.equal(notebook.getState().refreshCalls, 2);
    assert.equal(notebook.getState().stale, false);
    assert.equal(notebook.getState().value, "notebook:restored");
    assert.equal(notebook.attemptAutoSave(), true);
    assert.deepEqual(rem1.map((f) => f.key), ["realSongDeck"]);
    assert.equal(deck.attemptAutoSave(), false);

    // Retry #2: only deck runs and succeeds; DB restore still 1!
    const rem2 = await outcome.retryFailedRefreshes();
    assert.deepEqual(rem2, []);
    assert.equal(nativeRestoreCalls, 1);
    assert.equal(safetySnapshotsCreated, 1);
    assert.equal(notebook.getState().refreshCalls, 2);
    assert.equal(deck.getState().refreshCalls, 3);
    assert.equal(deck.getState().stale, false);
    assert.equal(deck.getState().value, "realSongDeck:restored");
    assert.equal(deck.attemptAutoSave(), true);
  }

  // 7d. Same song ID in old & restored DB with different revision/content:
  //     old in-flight open, refreshActiveScore, and queued edit CANNOT write back;
  //     reopening same ID loads fresh content and revision!
  {
    const native = createMockNative([makeSong("same-id", "旧库内容", 5)]);
    const session = createScoreSession();
    const slowOpenGate = deferred<void>();
    const slowRefreshGate = deferred<void>();
    const slowEditGate = deferred<void>();
    let editWrites = 0;

    const activation = createScoreActivation({
      session,
      openLibraryScore: async (id, seq) => {
        if (seq === 2) await slowOpenGate.promise;
        return native.open(id, seq);
      },
      deleteLibraryScore: async (id, rev) => native.deleteScore(id, rev),
      getActiveScore: async () => native.getSnapshot(),
      message: () => {},
    });

    await activation.reconcileWithNative();
    assert.equal((await activation.openScore("same-id")).status, "activated"); // seq=1
    const oldSessionScore = session.getState().current!;
    assert.equal(oldSessionScore.revision, 5);
    assert.equal(oldSessionScore.score.Title, "旧库内容");

    const edits = createScoreEdits({
      session,
      isBusy: () => false,
      perform: (task) => task(),
      refreshLibrary: () => {},
      message: () => {},
      send: async (_cmd, payload): Promise<ScoreState> => {
        await slowEditGate.promise;
        editWrites += 1;
        return {
          revision: payload.revision + 1,
          score: makeSong(payload.id, "过期编辑写回").score,
          history: { step: 1, canUndo: true, canRedo: false },
        };
      },
    });

    // Launch slow pre-restore requests against old "same-id" (rev 5)
    const inflightOpen = activation.openScore("same-id"); // seq=2
    const inflightRefresh = activation.refreshActiveScore(oldSessionScore, async () => {
      await slowRefreshGate.promise;
      return { ...makeSong("same-id", "过期刷新", 6), activated: true };
    });
    const inflightEdit = edits.mutate("edit_lyric", { lineIndex: 0, text: "旧编辑", alternate: null }, "ok");

    // Restore commits a new DB containing the SAME song ID at revision 2 with different content!
    const restored = await activation.runLibraryRestore({
      commitRestore: async (seq) => {
        native.db.clear();
        native.db.set("same-id", makeSong("same-id", "恢复后的新内容", 2));
        native.restoreClear(seq);
        return { committed: true, playbackCleared: true, playbackCleanupWarning: null };
      },
      allowStartupRestore: true,
    });
    assert.equal(restored.status, "committed");
    assert.equal(session.getState().current, null);

    // Reopen "same-id" via startup restore: MUST read revision=2 & "恢复后的新内容"
    const reopened = await activation.restoreStartup(["same-id"]);
    assert.equal(reopened.status, "activated");
    const freshScore = session.getState().current!;
    assert.notEqual(freshScore, oldSessionScore);
    assert.equal(freshScore.id, "same-id");
    assert.equal(freshScore.revision, 2);
    assert.equal(freshScore.score.Title, "恢复后的新内容");

    // Release all three pre-restore in-flight responses: NONE may overwrite the restored score!
    slowOpenGate.resolve();
    slowRefreshGate.resolve();
    slowEditGate.resolve();
    assert.equal((await inflightOpen).status, "stale");
    assert.equal((await inflightRefresh).status, "saved_not_activated");
    assert.equal(await inflightEdit, undefined);
    assert.equal(session.getState().current, freshScore);
    assert.equal(session.getState().current?.revision, 2);
    assert.equal(session.getState().current?.score.Title, "恢复后的新内容");
    assert.equal(editWrites, 1, "late edit response reached handler but was rejected by session generation");
  }

  // 7e. Interrupted / ambiguous native response (no RESTORE_REJECTED code):
  //     pauses old-session writes, blocks stale auxiliary saves, never retries restore blindly,
  //     and reconciles live library & native active score before resuming!
  {
    // Subcase 1: IPC dropped AND initial reconcile snapshot also fails -> uncertain_pending + writePaused!
    const native = createMockNative([makeSong("A", "旧A", 4)]);
    const session = createScoreSession();
    const notices: { text: string; error: boolean }[] = [];
    let nativeRestoreCalls = 0;
    let failGetActiveOnce = false;
    let deleteCalls = 0;
    let editSendCalls = 0;
    let backingSaveCalls = 0;

    const activation = createScoreActivation({
      session,
      openLibraryScore: async (id, seq) => native.open(id, seq),
      deleteLibraryScore: async () => { deleteCalls += 1; },
      getActiveScore: async () => {
        if (failGetActiveOnce) {
          failGetActiveOnce = false;
          throw new Error("IPC 通道暂时不可达");
        }
        return native.getSnapshot();
      },
      message: (text, error = false) => notices.push({ text, error }),
    });

    await activation.openScore("A");
    const oldA = session.getState().current!;
    const notebook = createMockAuxStore("notebook", "收集本", "nb:old");
    const edits = createScoreEdits({
      session,
      isBusy: () => false,
      perform: (task) => task(),
      refreshLibrary: () => {},
      message: (text, error = false) => notices.push({ text, error }),
      send: async (): Promise<ScoreState> => {
        editSendCalls += 1;
        return {
          revision: 5,
          score: makeSong("A", "不应写入").score,
          history: { step: 1, canUndo: true, canRedo: false },
        };
      },
    });

    const pendingOutcome = await activation.runLibraryRestore({
      auxiliaryTasks: [notebook.task],
      commitRestore: async (seq) => {
        nativeRestoreCalls += 1;
        // Simulate DB actually committing right before the IPC reply pipe drops,
        // and the channel stays transiently unreachable during the first reconcile probe.
        native.db.clear();
        native.db.set("NEW", makeSong("NEW", "恢复后的曲谱", 1));
        native.restoreClear(seq);
        failGetActiveOnce = true;
        throw new Error("IPC channel interrupted");
      },
    });

    assert.equal(pendingOutcome.status, "uncertain_pending");
    assert.equal(pendingOutcome.writePaused, true);
    assert.equal(session.getState().writePaused, true);
    const deleteResult = await activation.deleteScore(oldA, { fallbackIds: () => [] });
    assert.equal((await activation.reconcileWithNative()).status, "stale");
    assert.equal(deleteCalls, 0, "pending reconciliation must reject deletion before IPC");
    assert.equal(deleteResult.status, "failed");
    assert.equal(activation.isRestoring(), true);
    const retryCommit = async () => { nativeRestoreCalls += 1; return { committed: true }; };
    assert.equal((await activation.runLibraryRestore({ commitRestore: retryCommit })).status, "cancelled");
    assert.equal(await activation.clearForRestore(retryCommit), undefined);
    let importCalls = 0;
    await activation.activateImported(async () => { importCalls += 1; return oldA; });
    assert.equal(importCalls, 0);
    assert.equal((await activation.openScore("A")).status, "stale");
    assert.equal(session.getState().current, oldA);
    assert.equal(nativeRestoreCalls, 1, "must NEVER blindly retry native restore");
    assert.equal(notebook.attemptAutoSave(), false, "auxiliary auto-save blocked while uncertain");

    // Old-session writes (both score edits and backing settings) MUST be paused!
    assert.equal(
      await edits.mutate("edit_lyric", { lineIndex: 0, text: "不应写入", alternate: null }, "ok"),
      undefined,
    );
    assert.equal(editSendCalls, 0, "paused old session must not send edit to native");
    await assert.rejects(
      () => saveBackingSettings(
        session,
        oldA,
        { bpm: 96, syncOffset: 0, loopRange: null, speedRatio: 1 },
        async () => {
          backingSaveCalls += 1;
          return [5, oldA.backing!];
        },
      ),
      /已暂停基于旧会话的写入/,
    );
    assert.equal(backingSaveCalls, 0);

    // Now native recovers; invoking reconcile() clears stale session, lifts writePaused,
    // reloads auxiliary stores, and STILL never re-invokes commitRestore!
    const reconciled = await pendingOutcome.reconcile();
    assert.equal(reconciled.status, "uncertain_reconciled");
    assert.equal(reconciled.nativeChanged, true);
    assert.equal((await pendingOutcome.reconcile()).status, "cancelled");
    assert.equal(activation.isRestoring(), false);
    assert.equal(session.getState().current, null);
    assert.equal(session.getState().writePaused, false);
    assert.equal(nativeRestoreCalls, 1);
    assert.equal(notebook.getState().value, "notebook:restored");
    assert.equal(notebook.getState().stale, false);

    // Subcase 2: IPC dropped while native active_playback_score STILL reports scoreId="A"
    //            (e.g. DB committed with same ID at rev 2, playback cleanup didn't run before drop).
    //            Reconcile must reload "A" from live DB instead of trusting the old rev 5 session!
    const nativeSame = createMockNative([makeSong("A", "旧A", 5)]);
    const sessionSame = createScoreSession();
    let restoreCallsSame = 0;
    const actSame = createScoreActivation({
      session: sessionSame,
      openLibraryScore: async (id, seq) => nativeSame.open(id, seq),
      deleteLibraryScore: async (id, rev) => nativeSame.deleteScore(id, rev),
      getActiveScore: async () => nativeSame.getSnapshot(),
      message: () => {},
    });
    await actSame.openScore("A");
    const preDropA = sessionSame.getState().current!;
    const sameOutcome = await actSame.runLibraryRestore({
      commitRestore: async () => {
        restoreCallsSame += 1;
        // DB swapped A to revision 2 without clearing active_playback_score before pipe dropped!
        nativeSame.db.set("A", makeSong("A", "核对后的新A", 2));
        throw new Error("WebView IPC disconnected");
      },
    });
    assert.equal(sameOutcome.status, "uncertain_reconciled");
    assert.equal(sameOutcome.nativeChanged, true);
    assert.equal(restoreCallsSame, 1);
    assert.notEqual(sessionSame.getState().current, preDropA);
    assert.equal(sessionSame.getState().current?.revision, 2);
    assert.equal(sessionSame.getState().current?.score.Title, "核对后的新A");
    assert.equal(sessionSame.getState().writePaused, false);
  }
}

async function testR8PreRestoreDraftProtectionAndConcurrencyIsolation() {
  // 8a. beforeSwitch returns false -> BOTH clearForRestore and runLibraryRestore invoke
  //     beforeSwitch({ current, reason: "restore" }), execute 0 native restores, preserve
  //     the active session, and leave isRestoring() / isSwitching() false.
  {
    const native = createMockNative([makeSong("A", "旧曲A", 3)]);
    const session = createScoreSession();
    const switchReasons: string[] = [];
    let allowRestoreDraft = false;
    let clearNativeCalls = 0;
    let stagedNativeCalls = 0;
    let clearedEvents = 0;

    const activation = createScoreActivation({
      session,
      openLibraryScore: async (id, seq) => native.open(id, seq),
      deleteLibraryScore: async (id, rev) => native.deleteScore(id, rev),
      getActiveScore: async () => native.getSnapshot(),
      beforeSwitch: async ({ current, reason }) => {
        switchReasons.push(`${reason}:${current?.id ?? "none"}`);
        if (reason === "restore") return allowRestoreDraft;
        return true;
      },
      onCleared: () => { clearedEvents += 1; },
      message: () => {},
    });

    assert.equal((await activation.openScore("A")).status, "activated");
    const activeBefore = session.getState().current!;

    const clearedRes = await activation.clearForRestore(async (seq) => {
      clearNativeCalls += 1;
      native.restoreClear(seq);
      return "should-not-run";
    });
    assert.equal(clearedRes, undefined);
    assert.equal(clearNativeCalls, 0, "clearForRestore must NOT call native restore when beforeSwitch rejects");
    assert.equal(session.getState().current, activeBefore);
    assert.equal(clearedEvents, 0);
    assert.equal(activation.isRestoring(), false);
    assert.equal(activation.isSwitching(), false);

    const stagedRes = await activation.runLibraryRestore({
      commitRestore: async (seq) => {
        stagedNativeCalls += 1;
        native.restoreClear(seq);
        return { committed: true, playbackCleared: true, playbackCleanupWarning: null };
      },
    });
    assert.deepEqual(stagedRes, { status: "cancelled", committed: false, reason: "draft_blocked" });
    assert.equal(stagedNativeCalls, 0, "runLibraryRestore must NOT call native restore when beforeSwitch rejects");
    assert.equal(session.getState().current, activeBefore);
    assert.equal(clearedEvents, 0);
    assert.equal(activation.isRestoring(), false);
    assert.equal(activation.isSwitching(), false);
    assert.deepEqual(switchReasons, ["library:none", "restore:A", "restore:A"]);

    // 8b. beforeSwitch throws (e.g. lyric draft save error) -> pre_commit_failed, 0 native calls, session intact.
    const activationErr = createScoreActivation({
      session,
      openLibraryScore: async (id, seq) => native.open(id, seq),
      deleteLibraryScore: async (id, rev) => native.deleteScore(id, rev),
      getActiveScore: async () => native.getSnapshot(),
      beforeSwitch: async ({ reason }) => {
        if (reason === "restore") throw new Error("原位歌词保存失败");
        return true;
      },
      message: () => {},
    });
    const failedDraft = await activationErr.runLibraryRestore({
      commitRestore: async () => {
        stagedNativeCalls += 1;
        return { committed: true, playbackCleared: true, playbackCleanupWarning: null };
      },
    });
    assert.equal(failedDraft.status, "pre_commit_failed");
    assert.equal(failedDraft.phase, "prepare");
    assert.match(failedDraft.error.message, /原位歌词保存失败/);
    assert.equal(stagedNativeCalls, 0);
    assert.equal(session.getState().current, activeBefore);
    assert.equal(activationErr.isRestoring(), false);
  }

  // 8c. beforeSwitch runs BEFORE trackSwitch (isSwitching() === false), allowing pending lyric
  //     draft flush via createScoreEdits.mutate() to save cleanly without self-blocking deadlock!
  {
    const native = createMockNative([makeSong("A", "旧曲A", 1)]);
    const session = createScoreSession();
    const trace: string[] = [];
    let isSwitchingDuringDraft: boolean | null = null;
    let isRestoringDuringDraft: boolean | null = null;

    let editsRef!: ReturnType<typeof createScoreEdits>;
    const activation = createScoreActivation({
      session,
      openLibraryScore: async (id, seq) => native.open(id, seq),
      deleteLibraryScore: async (id, rev) => native.deleteScore(id, rev),
      getActiveScore: async () => native.getSnapshot(),
      beforeSwitch: async ({ reason }) => {
        if (reason !== "restore") return true;
        isSwitchingDuringDraft = activation.isSwitching();
        isRestoringDuringDraft = activation.isRestoring();
        const saved = await editsRef.mutate("edit_lyric", { lineIndex: 0, text: "已落盘歌词", alternate: null }, "ok");
        trace.push(`draft-flushed:rev=${session.getState().current?.revision ?? 0}`);
        return Boolean(saved);
      },
      message: () => {},
    });

    editsRef = createScoreEdits({
      session,
      isBusy: () => activation.isSwitching(),
      perform: (task) => task(),
      refreshLibrary: () => {},
      message: () => {},
      send: async (_cmd, payload): Promise<ScoreState> => {
        const nextRev = payload.revision + 1;
        return {
          revision: nextRev,
          score: makeSong(payload.id, "旧曲A·草稿已保存", nextRev).score,
          history: { step: 1, canUndo: true, canRedo: false },
        };
      },
    });

    await activation.openScore("A");
    const outcome = await activation.runLibraryRestore({
      commitRestore: async (seq) => {
        trace.push(`commit:switching=${activation.isSwitching()}`);
        native.restoreClear(seq);
        return { committed: true, playbackCleared: true, playbackCleanupWarning: null };
      },
    });
    assert.equal(outcome.status, "committed");
    assert.equal(isSwitchingDuringDraft, false, "isSwitching must stay false while beforeSwitch flushes lyric draft");
    assert.equal(isRestoringDuringDraft, true, "isRestoring must already be true during beforeSwitch");
    assert.deepEqual(trace, ["draft-flushed:rev=2", "commit:switching=true"]);
    assert.equal(activation.isRestoring(), false);
    assert.equal(activation.isSwitching(), false);
  }

  // 8d. Single-flight restore & conflict isolation:
  //     - Duplicate runLibraryRestore / clearForRestore during restore executes strictly ONCE.
  //     - Concurrent openScore, activateImported, deleteScore, restoreStartup, refreshActiveScore,
  //       and queued edits during restore are blocked/stale and cannot overwrite restored session.
  //     - Pre-restore delayed background deleteScore & openScore resolving AFTER restore finishes
  //       are discarded by restoreEpoch without touching the restored session.
  {
    const native = createMockNative([
      makeSong("A", "旧A", 1),
      makeSong("B", "旧B", 1),
      makeSong("BG", "旧背景曲", 1),
    ]);
    const session = createScoreSession();
    const notices: { text: string; error: boolean }[] = [];
    const restoreCommitGate = deferred<void>();
    const preDeleteGate = deferred<void>();
    const preOpenGate = deferred<void>();
    let nativeRestoreCalls = 0;
    let openCallsDuringRestore = 0;
    let importCallsDuringRestore = 0;
    let deleteCallsDuringRestore = 0;
    let bgDeleteCallbacks = 0;

    const activation = createScoreActivation({
      session,
      openLibraryScore: async (id, seq) => {
        if (activation.isRestoring()) openCallsDuringRestore += 1;
        if (id === "B") await preOpenGate.promise;
        return native.open(id, seq);
      },
      deleteLibraryScore: async (id, rev) => {
        if (activation.isRestoring()) deleteCallsDuringRestore += 1;
        if (id === "BG") {
          await preDeleteGate.promise;
          return;
        }
        return native.deleteScore(id, rev);
      },
      getActiveScore: async () => native.getSnapshot(),
      message: (text, error = false) => notices.push({ text, error }),
    });

    await activation.openScore("A");
    const oldA = session.getState().current!;

    const edits = createScoreEdits({
      session,
      isBusy: () => activation.isSwitching() || activation.isRestoring(),
      perform: (task) => task(),
      refreshLibrary: () => {},
      message: () => {},
      send: async (): Promise<ScoreState> => ({
        revision: 99,
        score: makeSong("A", "不应写入").score,
        history: { step: 1, canUndo: true, canRedo: false },
      }),
    });

    // Launch two pre-restore operations that will stay pending across the restore boundary.
    const staleOpenB = activation.openScore("B");
    const staleBgDelete = activation.deleteScore(
      { id: "BG", revision: 1, title: "旧背景曲" },
      {
        fallbackIds: () => ["A"],
        onDeleted: () => { bgDeleteCallbacks += 1; },
      },
    );
    await Promise.resolve();

    // Start restore #1 and pause inside commitRestore.
    const restore1 = activation.runLibraryRestore({
      commitRestore: async (seq) => {
        nativeRestoreCalls += 1;
        await restoreCommitGate.promise;
        native.db.clear();
        native.db.set("NEW", makeSong("NEW", "恢复后的新曲", 1));
        native.restoreClear(seq);
        return { committed: true, playbackCleared: true, playbackCleanupWarning: null };
      },
      allowStartupRestore: true,
    });
    await Promise.resolve();
    assert.equal(activation.isRestoring(), true);

    // Duplicate restore attempts while restore #1 is in flight -> immediately cancelled, 0 extra calls.
    const dupStaged = await activation.runLibraryRestore({
      commitRestore: async () => {
        nativeRestoreCalls += 1;
        return { committed: true, playbackCleared: true, playbackCleanupWarning: null };
      },
    });
    assert.deepEqual(dupStaged, { status: "cancelled", committed: false, reason: "in_flight" });

    const dupClear = await activation.clearForRestore(async () => {
      nativeRestoreCalls += 1;
      return "dup";
    });
    assert.equal(dupClear, undefined);

    // Conflicting operations arriving DURING restore -> cleanly rejected/stale without hitting native!
    assert.equal((await activation.openScore("A")).status, "stale");
    assert.equal(
      (await activation.activateImported(async () => {
        importCallsDuringRestore += 1;
        return makeSong("IMP", "导入曲");
      })).status,
      "stale",
    );
    assert.equal(
      (await activation.deleteScore({ id: "A", revision: 1 }, { fallbackIds: () => [] })).status,
      "failed",
    );
    assert.equal((await activation.restoreStartup(["A"])).status, "stale");
    assert.equal(
      (await activation.refreshActiveScore(oldA, async () => makeSong("A", "刷新"))).status,
      "saved_not_activated",
    );
    assert.equal(
      await edits.mutate("edit_lyric", { lineIndex: 0, text: "恢复期间编辑", alternate: null }, "ok"),
      undefined,
    );
    assert.equal(openCallsDuringRestore, 0);
    assert.equal(importCallsDuringRestore, 0);
    assert.equal(deleteCallsDuringRestore, 0);

    // Complete restore #1 and open the restored song "NEW".
    restoreCommitGate.resolve();
    const res1 = await restore1;
    assert.equal(res1.status, "committed");
    assert.equal(nativeRestoreCalls, 1, "duplicate restores must execute strictly once");
    assert.equal(activation.isRestoring(), false);
    assert.equal(session.getState().current, null);

    assert.equal((await activation.restoreStartup(["NEW"])).status, "activated");
    assert.equal(session.getState().current?.id, "NEW");

    // Release delayed pre-restore open & background delete AFTER restore completed:
    // restoreEpoch guarantees neither overwrites "NEW" or triggers stale delete callbacks!
    const noticesBeforeStale = notices.length;
    preOpenGate.resolve();
    preDeleteGate.resolve();
    assert.equal((await staleOpenB).status, "stale");
    await staleBgDelete;
    assert.equal(bgDeleteCallbacks, 0, "pre-restore background delete must not run post-restore onDeleted");
    assert.equal(session.getState().current?.id, "NEW", "restored session must remain intact");
    assert.equal(notices.length, noticesBeforeStale, "stale pre-restore callbacks must not emit noisy notices");
  }
}

async function testA6TransitionTableAndSameIdLibrarySwap() {
  // 1. Verify explicit state transition table covers all 4 orchestrated flows
  assert.ok(ACTIVATION_ALLOWED_TRANSITIONS.open.opening.includes("activated"));
  assert.ok(ACTIVATION_ALLOWED_TRANSITIONS.deleteCurrent.deleting.includes("opening_fallback"));
  assert.ok(ACTIVATION_ALLOWED_TRANSITIONS.libraryRestore.committing_db.includes("uncertain_pending"));
  assert.ok(ACTIVATION_ALLOWED_TRANSITIONS.nativeReconcile.querying_native.includes("reloading"));

  // 2. Delayed same-ID reply across library swap + uncertain commit -> 0 deletes + stale callback dropped
  const session = createScoreSession();
  const delayedSameIdOpen = deferred<OpenScore>();
  let delayNextOpen = false;
  let dbVersion: "old" | "new" = "old";
  let deleteCalls = 0;
  let staleCommits = 0;
  let seqNow = 1;

  const activation = createScoreActivation({
    session,
    openLibraryScore: async (id, seq) => {
      seqNow = Math.max(seqNow, seq);
      if (delayNextOpen) {
        delayNextOpen = false;
        return delayedSameIdOpen.promise;
      }
      return {
        ...makeSong(id, dbVersion === "old" ? "旧库版本" : "新库同名版本", 1),
        activated: true,
      };
    },
    deleteLibraryScore: async () => { deleteCalls += 1; },
    getActiveScore: async () => ({
      scoreId: "same-id",
      activationSeq: seqNow,
      nativeEpoch: dbVersion === "old" ? 1 : 2,
    }),
    message: () => {},
  });

  // Open initial same-id song in old library
  assert.equal((await activation.openScore("same-id")).status, "activated");
  const initialGen = session.getState().generation;
  assert.equal(session.getState().current?.score.Title, "旧库版本");

  // Launch delayed open for same-id BEFORE restore
  delayNextOpen = true;
  const pendingPreRestoreOpen = activation.openScore("same-id", {
    onCommitted: () => { staleCommits += 1; },
  });
  await Promise.resolve();

  // Uncertain restore swaps underlying DB content for same-id; initial snapshot fails -> uncertain_pending
  let failSnap = true;
  const activationWithFlakySnap = createScoreActivation({
    session,
    openLibraryScore: async (id, seq) => {
      seqNow = Math.max(seqNow, seq);
      return {
        ...makeSong(id, dbVersion === "old" ? "旧库版本" : "新库同名版本", 1),
        activated: true,
      };
    },
    deleteLibraryScore: async () => { deleteCalls += 1; },
    getActiveScore: async () => {
      if (failSnap) throw new Error("IPC timeout");
      return { scoreId: "same-id", activationSeq: seqNow, nativeEpoch: 2 };
    },
    message: () => {},
  });
  const uncertain = await activationWithFlakySnap.runLibraryRestore({
    commitRestore: async () => {
      dbVersion = "new";
      throw new Error("transport dropped after commit");
    },
  });
  assert.equal(uncertain.status, "uncertain_pending");
  assert.equal(session.getState().writePaused, true);

  // While uncertain_pending: delete MUST execute ZERO native delete calls!
  const blockedDelete = await activationWithFlakySnap.deleteScore(
    { id: "same-id", revision: 1 },
    { fallbackIds: () => [] },
  );
  assert.equal(blockedDelete.status, "failed");
  assert.equal(deleteCalls, 0, "delete calls must remain zero while commit outcome is uncertain");

  // Reconcile succeeds on retry, reloads same-id from new DB with fresh session generation,
  // and stale reconcile callback afterward returns cancelled/in_flight.
  failSnap = false;
  const reconciled = await uncertain.reconcile();
  assert.equal(reconciled.status, "uncertain_reconciled");
  if (reconciled.status === "uncertain_reconciled") {
    assert.equal(reconciled.nativeChanged, true, "same-ID title change across library swap must be detected");
  }
  assert.equal(session.getState().current?.score.Title, "新库同名版本");
  assert.ok(session.getState().generation > initialGen, "reconcile must advance session generation");
  assert.equal(session.getState().writePaused, false);
  assert.deepEqual(await uncertain.reconcile(), { status: "cancelled", committed: false, reason: "in_flight" });

  // Resolving pre-restore delayed same-id open after activation must stay stale without overwriting!
  const restoreOnOrig = await activation.runLibraryRestore({
    commitRestore: async () => ({ committed: true, playbackCleared: true, playbackCleanupWarning: null }),
  });
  assert.equal(restoreOnOrig.status, "committed");
  delayedSameIdOpen.resolve({ ...makeSong("same-id", "迟到的旧库回包", 1), activated: true });
  assert.equal((await pendingPreRestoreOpen).status, "stale");
  assert.equal(staleCommits, 0, "delayed same-ID reply from before restore must never invoke onCommitted");
}

async function verifyScoreActivation() {
  await testOutOfOrderOpenAndReopen();
  await testStartupRestoreVsExternalOpen();
  await testDraftFailureAndCancellationKeepOriginalScore();
  await testDeleteActiveFallbackAndBackgroundDelete();
  await testSavedNotActivatedAndNativeMismatchReconcile();
  await testR1FrontendRebuildSyncsNativeSeq();
  await testR2ReconcileFailureOwnershipAndRecovery();
  await testR1R2ChainedLifecycleAfterRebuild();
  await testR4StartupRestoreNeverPrunesValidRecentOnTransientFailure();
  await testR5StructuredIpcErrorCodesAndRecentProtection();
  await testR7StagedRestoreCommitVsRefreshAndReconcile();
  await testR8PreRestoreDraftProtectionAndConcurrencyIsolation();
  await testA6TransitionTableAndSameIdLibrarySwap();
  console.log("SCORE_ACTIVATION_CONCURRENCY_PASS");
}

void verifyScoreActivation().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
