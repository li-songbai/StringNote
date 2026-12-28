import assert from "node:assert/strict";
import { createScoreSession } from "../src/services/score-session";
import { createScoreActivation } from "../src/services/score-activation";
import { createScoreEdits } from "../src/services/score-edits";
import { rememberRecentSong } from "../src/library-recent";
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
        throw new Error("曲谱切换请求已过期。");
      }
      const found = db.get(id);
      if (!found) throw new Error(`找不到曲谱：${id}`);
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

async function verifyScoreActivation() {
  await testOutOfOrderOpenAndReopen();
  await testStartupRestoreVsExternalOpen();
  await testDraftFailureAndCancellationKeepOriginalScore();
  await testDeleteActiveFallbackAndBackgroundDelete();
  await testSavedNotActivatedAndNativeMismatchReconcile();
  console.log("SCORE_ACTIVATION_CONCURRENCY_PASS");
}

void verifyScoreActivation().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
