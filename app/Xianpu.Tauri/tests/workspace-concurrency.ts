import assert from "node:assert/strict";
import { createExternalOpenProbe } from "../src/services/external-open-probe";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { findActiveGuideBar } from "../src/backing-tempo";
import { quantizeBackingStatusSeconds, WorkspaceStatusText } from "../src/components/workspace-status-bar";
import { LibrarySidebar } from "../src/components/library-sidebar";
import { ScorePaperStage } from "../src/components/score-paper-stage";
import { createLatestQuery, createResourceCoordinator } from "../src/services/concurrency";
import {
  checkSongSwitchDrafts,
  resolveEscapeAction,
  resolvePracticeReturnState,
  resolveWorkspaceShortcut,
  type EscapeContext,
  type ShortcutKeyInput,
  type ShortcutScopeContext,
} from "../src/services/workspace-controller";
import {
  formatLegacyMigrationSummary,
  lyricStructureEditFeedback,
  quickMoveLibraryDialogCategory,
  resolveWorkspaceVisibility,
  submitLibraryDialogEdit,
} from "../src/features/library";
import { computePracticeTransport, resolveResumeTabBar } from "../src/hooks/use-workspace-practice";
import { usePlaybackClock, type GuideTimeline } from "../src/session";
import type { Score } from "../src/score";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeShortcutKey(overrides: Partial<ShortcutKeyInput>): ShortcutKeyInput {
  return {
    key: "",
    code: "",
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    isComposing: false,
    defaultPrevented: false,
    ...overrides,
  };
}

function makeShortcutContext(overrides: Partial<ShortcutScopeContext> = {}): ShortcutScopeContext {
  return {
    mode: "compose",
    busy: false,
    macosShell: false,
    hasCurrentScore: true,
    hasActiveBacking: false,
    canPracticeFullscreen: true,
    practiceFullscreen: false,
    hasPracticePagination: false,
    hasActivePaperTabPreview: false,
    drawer: "none",
    menu: "none",
    composeTab: "none",
    practiceMixerOpen: false,
    lyricTool: false,
    stamp: false,
    modalOrMenuOpen: false,
    targetInModalOrMenu: false,
    targetInTextInput: false,
    targetInInteractiveControl: false,
    targetInBackingPair: false,
    targetInScoreHeaderInput: false,
    targetInLyricForm: false,
    practiceHotkeyBlocked: false,
    ...overrides,
  };
}

function makeEscapeContext(overrides: Partial<EscapeContext> = {}): EscapeContext {
  return {
    mode: "compose",
    inDialogOrMenu: false,
    inTextInput: false,
    inBackingPair: false,
    practiceFullscreen: false,
    hasActiveBacking: false,
    hasActivePaperTabPreview: false,
    drawer: "none",
    menu: "none",
    composeTab: "none",
    practiceMixerOpen: false,
    lyricTool: false,
    stamp: false,
    ...overrides,
  };
}

async function testLatestQueryStaleDiscardAndLoading() {
  const loadingEvents: boolean[] = [];
  const query = createLatestQuery<string>((loading) => loadingEvents.push(loading));

  const first = deferred<string>();
  const second = deferred<string>();
  const firstRun = query.run(() => first.promise);
  assert.equal(query.isLoading(), true);

  const secondRun = query.run(() => second.promise);
  assert.deepEqual(loadingEvents, [true], "overlapping query does not emit duplicate loading=true");

  // Newer query finishes before older query.
  second.resolve("fresh");
  const secondResult = await secondRun;
  assert.deepEqual(secondResult, { stale: false, ok: true, value: "fresh" });
  assert.equal(query.isLoading(), false);

  // Older query resolves later -> discarded cleanly without toggling loading.
  first.resolve("stale");
  const firstResult = await firstRun;
  assert.deepEqual(firstResult, { stale: true });
  assert.equal(query.isLoading(), false);
  assert.deepEqual(loadingEvents, [true, false]);

  // Older rejecting query must never leak stale errors once superseded.
  const failingOld = deferred<string>();
  const succeedingNew = deferred<string>();
  const oldRun = query.run(() => failingOld.promise);
  const newRun = query.run(() => succeedingNew.promise);
  succeedingNew.resolve("ok-after-error");
  assert.deepEqual(await newRun, { stale: false, ok: true, value: "ok-after-error" });
  failingOld.reject(new Error("old network/IPC error"));
  assert.deepEqual(await oldRun, { stale: true });

  // Explicit cancel discards in-flight resolution and immediately clears loading.
  const cancelled = deferred<string>();
  const cancelledRun = query.run(() => cancelled.promise);
  assert.equal(query.isLoading(), true);
  query.cancel();
  assert.equal(query.isLoading(), false);
  cancelled.resolve("late-after-cancel");
  assert.deepEqual(await cancelledRun, { stale: true });
}

async function testResourceCoordinatorScopedVsExclusiveBarrier() {
  const exclusiveHistory: Array<{ locked: boolean; reason: string | null }> = [];
  const coordinator = createResourceCoordinator({
    onExclusiveChange: (locked, reason) => exclusiveHistory.push({ locked, reason }),
  });

  // Two distinct songs can update metadata concurrently without raising global busy.
  const gateA = deferred<string>();
  const gateB = deferred<string>();
  const runA = coordinator.runScoped("song-meta:A", () => gateA.promise);
  const runB = coordinator.runScoped("song-meta:B", () => gateB.promise);
  assert.equal(coordinator.isExclusiveLocked(), false, "scoped writes must not raise global busy");
  assert.equal(coordinator.activeScopedCount(), 2);
  assert.equal(coordinator.isResourceLocked("song-meta:A"), true);
  assert.equal(coordinator.isResourceLocked("song-meta:B"), true);

  // Duplicate write to the same song is rejected while in flight.
  const dupA = await coordinator.runScoped("song-meta:A", async () => "dup");
  assert.deepEqual(dupA, { ran: false, reason: "resource-busy" });

  // Exclusive whole-library restore/exit immediately blocks NEW scoped writes,
  // and waits for already-started scoped writes to settle before executing.
  let restoreEntered = false;
  const restoreGate = deferred<string>();
  const restoreRun = coordinator.runExclusive("library-restore", async () => {
    restoreEntered = true;
    return restoreGate.promise;
  });

  assert.equal(coordinator.isExclusiveLocked(), true);
  assert.equal(coordinator.activeExclusiveReason(), "library-restore");
  assert.equal(restoreEntered, false, "exclusive barrier waits for active scoped writes to drain");

  const blockedC = await coordinator.runScoped("song-meta:C", async () => "blocked");
  assert.deepEqual(blockedC, { ran: false, reason: "exclusive" });
  const blockedSecondExclusive = await coordinator.runExclusive("second-exclusive", async () => "nope");
  assert.deepEqual(blockedSecondExclusive, { ran: false, reason: "exclusive" });

  gateA.resolve("saved-A");
  gateB.resolve("saved-B");
  assert.deepEqual(await runA, { ran: true, value: "saved-A" });
  assert.deepEqual(await runB, { ran: true, value: "saved-B" });
  assert.equal(coordinator.activeScopedCount(), 0);

  // Yield a microtask so Promise.allSettled inside runExclusive enters the critical section.
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(restoreEntered, true, "exclusive restore entered right after scoped writes drained");

  // Exclusive failure MUST restore interactive state cleanly.
  restoreGate.reject(new Error("simulated restore failure"));
  await assert.rejects(restoreRun, /simulated restore failure/);
  assert.equal(coordinator.isExclusiveLocked(), false, "exclusive lock cleared after error");
  assert.equal(coordinator.activeExclusiveReason(), null);
  assert.deepEqual(exclusiveHistory, [
    { locked: true, reason: "library-restore" },
    { locked: false, reason: null },
  ]);

  // Scoped failure also releases its resource key for immediate retry.
  await assert.rejects(
    coordinator.runScoped("song-meta:A", async () => {
      throw new Error("revision mismatch");
    }),
    /revision mismatch/,
  );
  assert.equal(coordinator.isResourceLocked("song-meta:A"), false);
  const retryA = await coordinator.runScoped("song-meta:A", async () => "retried-A");
  assert.deepEqual(retryA, { ran: true, value: "retried-A" });
}

function testEscapePriorityAndShortcutScopes() {
  // 1. Escape priority chain
  assert.deepEqual(
    resolveEscapeAction(makeEscapeContext({ mode: "practice", inDialogOrMenu: true, practiceFullscreen: true })),
    { kind: "passthrough" },
  );
  assert.deepEqual(
    resolveEscapeAction(makeEscapeContext({ mode: "practice", practiceFullscreen: true })),
    { kind: "exitFullscreen", restoreFocus: true },
  );
  assert.deepEqual(
    resolveEscapeAction(makeEscapeContext({ mode: "practice", practiceFullscreen: true, inBackingPair: true })),
    { kind: "noop" },
  );
  assert.deepEqual(
    resolveEscapeAction(makeEscapeContext({
      mode: "practice",
      practiceFullscreen: true,
      drawer: "tuner",
    })),
    { kind: "closeOverlays", restoreFocus: true },
    "open drawer closes before exiting fullscreen",
  );
  assert.deepEqual(
    resolveEscapeAction(makeEscapeContext({
      mode: "practice",
      hasActiveBacking: false,
      hasActivePaperTabPreview: true,
    })),
    { kind: "stopTabPreview", restoreFocus: true },
  );
  assert.deepEqual(
    resolveEscapeAction(makeEscapeContext({
      mode: "compose",
      composeTab: "score",
    })),
    { kind: "closeOverlays", restoreFocus: false },
  );
  assert.deepEqual(
    resolveEscapeAction(makeEscapeContext({ mode: "drill", drawer: "tuner" })),
    { kind: "closeOverlays", restoreFocus: true },
  );

  // 2. Global shortcuts blocked inside modal/menu or IME composition
  assert.deepEqual(
    resolveWorkspaceShortcut(
      makeShortcutKey({ key: "k", ctrlKey: true }),
      makeShortcutContext({ modalOrMenuOpen: true }),
    ),
    { kind: "none" },
  );
  assert.deepEqual(
    resolveWorkspaceShortcut(
      makeShortcutKey({ key: "z", ctrlKey: true, isComposing: true }),
      makeShortcutContext(),
    ),
    { kind: "none" },
  );

  // 3. Ctrl+1..4 vs F5..F7 mode switching & busy/repeat consumption
  assert.deepEqual(
    resolveWorkspaceShortcut(makeShortcutKey({ key: "2", ctrlKey: true }), makeShortcutContext({ mode: "compose" })),
    { kind: "switchMode", next: "practice" },
  );
  assert.deepEqual(
    resolveWorkspaceShortcut(makeShortcutKey({ key: "F5" }), makeShortcutContext({ mode: "practice" })),
    { kind: "switchMode", next: "compose" },
  );
  assert.deepEqual(
    resolveWorkspaceShortcut(makeShortcutKey({ key: "3", ctrlKey: true }), makeShortcutContext({ busy: true })),
    { kind: "consume" },
  );

  // 4. Ctrl+S contextual routing in compose only
  assert.deepEqual(
    resolveWorkspaceShortcut(
      makeShortcutKey({ key: "s", ctrlKey: true }),
      makeShortcutContext({ mode: "compose", targetInScoreHeaderInput: true }),
    ),
    { kind: "blurScoreHeader" },
  );
  assert.deepEqual(
    resolveWorkspaceShortcut(
      makeShortcutKey({ key: "s", ctrlKey: true }),
      makeShortcutContext({ mode: "compose", targetInLyricForm: true }),
    ),
    { kind: "submitLyricForm" },
  );
  assert.deepEqual(
    resolveWorkspaceShortcut(makeShortcutKey({ key: "s", ctrlKey: true }), makeShortcutContext({ mode: "compose" })),
    { kind: "saveScore" },
  );
  assert.deepEqual(
    resolveWorkspaceShortcut(makeShortcutKey({ key: "s", ctrlKey: true }), makeShortcutContext({ mode: "practice" })),
    { kind: "none" },
  );

  // 5. Undo/redo compose-only & blocked in inputs
  assert.deepEqual(
    resolveWorkspaceShortcut(makeShortcutKey({ key: "z", ctrlKey: true }), makeShortcutContext({ mode: "compose" })),
    { kind: "history", action: "undo" },
  );
  assert.deepEqual(
    resolveWorkspaceShortcut(makeShortcutKey({ key: "z", ctrlKey: true, shiftKey: true }), makeShortcutContext({ mode: "compose" })),
    { kind: "history", action: "redo" },
  );
  assert.deepEqual(
    resolveWorkspaceShortcut(makeShortcutKey({ key: "z", ctrlKey: true }), makeShortcutContext({ mode: "compose", targetInTextInput: true })),
    { kind: "none" },
  );
  assert.deepEqual(
    resolveWorkspaceShortcut(makeShortcutKey({ key: "z", ctrlKey: true }), makeShortcutContext({ mode: "practice" })),
    { kind: "none" },
  );

  // 6. Practice hotkeys (E, PageUp/Down, Alt+Arrow, Space)
  assert.deepEqual(
    resolveWorkspaceShortcut(makeShortcutKey({ key: "e" }), makeShortcutContext({ mode: "practice" })),
    { kind: "editFromPractice" },
  );
  assert.deepEqual(
    resolveWorkspaceShortcut(
      makeShortcutKey({ key: "PageDown" }),
      makeShortcutContext({ mode: "practice", hasPracticePagination: true }),
    ),
    { kind: "turnPracticePage", delta: 1 },
  );
  assert.deepEqual(
    resolveWorkspaceShortcut(
      makeShortcutKey({ key: "ArrowRight", altKey: true }),
      makeShortcutContext({ mode: "practice" }),
    ),
    { kind: "stepSong", delta: 1 },
  );
  assert.deepEqual(
    resolveWorkspaceShortcut(
      makeShortcutKey({ key: " ", code: "Space" }),
      makeShortcutContext({ mode: "practice", hasActiveBacking: false }),
    ),
    { kind: "practiceSpace" },
  );
  assert.deepEqual(
    resolveWorkspaceShortcut(
      makeShortcutKey({ key: " ", code: "Space" }),
      makeShortcutContext({ mode: "practice", hasActiveBacking: false, targetInInteractiveControl: true }),
    ),
    { kind: "none" },
  );
  assert.deepEqual(
    resolveWorkspaceShortcut(
      makeShortcutKey({ key: " ", code: "Space" }),
      makeShortcutContext({ mode: "practice", hasActiveBacking: true }),
    ),
    { kind: "none" },
  );
  assert.deepEqual(
    resolveWorkspaceShortcut(
      makeShortcutKey({ key: " ", code: "Space" }),
      makeShortcutContext({ mode: "practice", hasActiveBacking: false, busy: true }),
    ),
    { kind: "consume" },
  );
}

async function testDraftProtectionAndPracticeReturnBar() {
  // Blocked by open library edit modal
  const notices: string[] = [];
  let flushed = 0;
  let discarded = 0;
  const blockedByModal = await checkSongSwitchDrafts({
    hasLibraryEditModal: () => true,
    flushLyricDraft: async () => { flushed += 1; return true; },
    getArrangementDraft: () => ({ dirty: true, discard: () => { discarded += 1; } }),
    confirmDiscardArrangement: async () => true,
    notifyBlocked: (text) => notices.push(text),
  });
  assert.equal(blockedByModal, false);
  assert.equal(flushed, 0);
  assert.equal(discarded, 0);
  assert.equal(notices.length, 1);

  // Blocked by failed inline lyric draft flush
  const blockedByLyric = await checkSongSwitchDrafts({
    hasLibraryEditModal: () => false,
    flushLyricDraft: async () => { flushed += 1; return false; },
    getArrangementDraft: () => ({ dirty: true, discard: () => { discarded += 1; } }),
    confirmDiscardArrangement: async () => true,
    notifyBlocked: (text) => notices.push(text),
  });
  assert.equal(blockedByLyric, false);
  assert.equal(flushed, 1);
  assert.equal(discarded, 0);

  // Cancelled arrangement discard preserves draft
  const cancelledArrange = await checkSongSwitchDrafts({
    hasLibraryEditModal: () => false,
    flushLyricDraft: async () => true,
    getArrangementDraft: () => ({ dirty: true, discard: () => { discarded += 1; } }),
    confirmDiscardArrangement: async () => false,
    notifyBlocked: (text) => notices.push(text),
  });
  assert.equal(cancelledArrange, false);
  assert.equal(discarded, 0);

  // Confirmed arrangement discard calls discard() and allows switch
  const confirmedArrange = await checkSongSwitchDrafts({
    hasLibraryEditModal: () => false,
    flushLyricDraft: async () => true,
    getArrangementDraft: () => ({ dirty: true, discard: () => { discarded += 1; } }),
    confirmDiscardArrangement: async () => true,
    notifyBlocked: (text) => notices.push(text),
  });
  assert.equal(confirmedArrange, true);
  assert.equal(discarded, 1);

  // R8: restore reason uses restore-specific modal warning and deferArrangementDiscard keeps
  //     unapplied arrangement intact until final restore confirmation succeeds.
  const restoreNotices: string[] = [];
  let restoreDiscarded = 0;
  const restoreBlockedModal = await checkSongSwitchDrafts({
    reason: "restore",
    hasLibraryEditModal: () => true,
    flushLyricDraft: async () => true,
    getArrangementDraft: () => ({ dirty: true, discard: () => { restoreDiscarded += 1; } }),
    confirmDiscardArrangement: async () => true,
    notifyBlocked: (text) => restoreNotices.push(text),
  });
  assert.equal(restoreBlockedModal, false);
  assert.match(restoreNotices[0] ?? "", /恢复曲库/);
  assert.equal(restoreDiscarded, 0);

  const restoreDeferredConfirm = await checkSongSwitchDrafts(
    {
      reason: "restore",
      hasLibraryEditModal: () => false,
      flushLyricDraft: async () => true,
      getArrangementDraft: () => ({ dirty: true, discard: () => { restoreDiscarded += 1; } }),
      confirmDiscardArrangement: async () => true,
      notifyBlocked: (text) => restoreNotices.push(text),
    },
    { deferArrangementDiscard: true },
  );
  assert.equal(restoreDeferredConfirm, true);
  assert.equal(
    restoreDiscarded,
    0,
    "deferArrangementDiscard must NOT discard arrangement before final restore confirmation",
  );

  // R8 lock-ordering & read-only concurrency invariant:
  // Flushing a lyric draft (which uses workspace-action exclusive lock) MUST happen BEFORE
  // acquiring the library-restore exclusive lock (no deadlock), while unrelated read-only
  // latest-queries continue concurrently during restore.
  const coordinator = createResourceCoordinator();
  const readQuery = createLatestQuery<string>();
  const events: string[] = [];
  const restoreGate = deferred<void>();

  const draftReady = await checkSongSwitchDrafts(
    {
      reason: "restore",
      hasLibraryEditModal: () => false,
      flushLyricDraft: async () => {
        const flushedLock = await coordinator.runExclusive("workspace-action", async () => {
          events.push("lyric-flushed");
          return true;
        });
        assert.equal(flushedLock.ran, true, "pre-lock lyric flush must not be blocked by restore lock");
        return flushedLock.ran && flushedLock.value;
      },
      getArrangementDraft: () => null,
      confirmDiscardArrangement: async () => true,
      notifyBlocked: () => {},
    },
    { deferArrangementDiscard: true },
  );
  assert.equal(draftReady, true);

  const restoreExclusive = coordinator.runExclusive("library-restore", async () => {
    events.push("restore-entered");
    await restoreGate.promise;
    events.push("restore-finished");
    return "committed";
  });
  assert.equal(coordinator.isExclusiveLocked(), true);

  // Unrelated read-only latest query still runs concurrently without blocking on exclusive restore.
  const readRes = await readQuery.run(async () => "catalog-preview");
  assert.deepEqual(readRes, { stale: false, ok: true, value: "catalog-preview" });

  // Duplicate restore attempt while exclusive restore is active is rejected cleanly.
  const dupRestore = await coordinator.runExclusive("library-restore", async () => "dup");
  assert.deepEqual(dupRestore, { ran: false, reason: "exclusive" });

  restoreGate.resolve();
  assert.deepEqual(await restoreExclusive, { ran: true, value: "committed" });
  assert.equal(coordinator.isExclusiveLocked(), false);
  assert.deepEqual(events, ["lyric-flushed", "restore-entered", "restore-finished"]);

  // Practice return bar preservation & clamping when bars are removed
  const makeScoreWithBars = (barCount: number): Score => ({
    Title: "Test",
    Lines: [],
    TabSections: [{
      Name: "Intro",
      TimeSignature: "4/4",
      Bars: Array.from({ length: barCount }, () => ({ Notes: [] })),
    }],
  });
  const exact = resolvePracticeReturnState(
    { id: "song-1", section: 0, bar: 2 },
    { id: "song-1", revision: 4, score: makeScoreWithBars(4) },
  );
  assert.deepEqual(exact, {
    matched: true,
    section: 0,
    safeBar: 2,
    feedback: "已返回练琴位置（第 3 小节）。",
  });

  const clamped = resolvePracticeReturnState(
    { id: "song-1", section: 0, bar: 5 },
    { id: "song-1", revision: 5, score: makeScoreWithBars(2) },
  );
  assert.deepEqual(clamped, {
    matched: true,
    section: 0,
    safeBar: 1,
    feedback: "已返回练琴位置（第 2 小节）。",
  });

  const mismatchedSong = resolvePracticeReturnState(
    { id: "song-1", section: 0, bar: 2 },
    { id: "song-2", revision: 1, score: makeScoreWithBars(4) },
  );
  assert.deepEqual(mismatchedSong, {
    matched: false,
    feedback: "已返回练琴。",
  });
}

function testHighFrequencyPlaybackRenderIsolation() {
  // Structural isolation guards:
  // 1. Root App must have ZERO usePlaybackClock subscriptions.
  const appPath = existsSync(path.join(process.cwd(), "src/app.tsx"))
    ? path.join(process.cwd(), "src/app.tsx")
    : path.join(process.cwd(), "app/Xianpu.Tauri/src/app.tsx");
  const appSource = readFileSync(appPath, "utf8");
  assert.equal(
    /\busePlaybackClock\b/.test(appSource),
    false,
    "App root must not subscribe to high-frequency usePlaybackClock ticks",
  );

  // 2. Memo boundaries exist on LibrarySidebar, ScorePaperStage, and WorkspaceStatusText.
  const REACT_MEMO_TYPE = Symbol.for("react.memo");
  assert.equal((LibrarySidebar as unknown as { $$typeof?: symbol }).$$typeof, REACT_MEMO_TYPE);
  assert.equal((ScorePaperStage as unknown as { $$typeof?: symbol }).$$typeof, REACT_MEMO_TYPE);
  assert.equal((WorkspaceStatusText as unknown as { $$typeof?: symbol }).$$typeof, REACT_MEMO_TYPE);

  // 3. Quantitative 60 FPS playback render-count comparison (120 ticks over 2 seconds).
  const guide: GuideTimeline = {
    visits: [
      { section: 0, bar: 0, start: 0, end: 1.0, columns: [] },
      { section: 0, bar: 1, start: 1.0, end: 2.0, columns: [] },
    ],
    loop: null,
  };

  function trackSelector<T>(select: (state: ReturnType<typeof usePlaybackClock.getState>) => T) {
    let prev = select(usePlaybackClock.getState());
    let notifications = 0;
    const unsubscribe = usePlaybackClock.subscribe((state) => {
      const next = select(state);
      if (!Object.is(prev, next)) {
        prev = next;
        notifications += 1;
      }
    });
    return {
      count: () => notifications,
      unsubscribe,
    };
  }

  try {
    usePlaybackClock.setState({ seconds: 0, duration: 180, guide, guideAction: null });

    // Before P1-2: root App subscribed directly to raw `state.seconds`
    const beforeRootApp = trackSelector((state) => state.seconds);
    // After P1-2: ScorePaperStage only subscribes to `!!state.guide?.visits.length`
    const afterScorePaperStage = trackSelector((state) => Boolean(state.guide?.visits.length));
    // After P1-2: WorkspaceStatusText leaf subscribes to quantized whole seconds & active bar
    const afterStatusSeconds = trackSelector((state) => quantizeBackingStatusSeconds("practice", true, state.seconds));
    const afterStatusBar = trackSelector((state) =>
      state.seconds === null ? null : (findActiveGuideBar(state.guide?.visits, state.seconds)?.bar ?? null),
    );
    // After P1-2: ScorePlayhead leaf subscribes to raw 60 FPS playhead seconds
    const afterPlayheadLeaf = trackSelector((state) => state.seconds);

    const FRAMES = 120; // 2.0 seconds @ 60 FPS
    for (let frame = 1; frame <= FRAMES; frame += 1) {
      const seconds = (frame / FRAMES) * 2.0;
      usePlaybackClock.setState({ seconds });
    }

    assert.equal(beforeRootApp.count(), 120, "legacy root App re-rendered every 60 FPS frame");
    assert.equal(afterScorePaperStage.count(), 0, "ScorePaperStage must not re-render during 60 FPS playback");
    assert.equal(afterStatusSeconds.count(), 2, "WorkspaceStatusText whole-second updates only twice across 2.0s");
    assert.equal(afterStatusBar.count(), 1, "WorkspaceStatusText bar indicator updates only on bar transition");
    assert.equal(afterPlayheadLeaf.count(), 120, "ScorePlayhead leaf still receives smooth 60 FPS ticks");

    beforeRootApp.unsubscribe();
    afterScorePaperStage.unsubscribe();
    afterStatusSeconds.unsubscribe();
    afterStatusBar.unsubscribe();
    afterPlayheadLeaf.unsubscribe();
  } finally {
    usePlaybackClock.setState({ seconds: null, duration: 0, guide: null, guideAction: null });
  }
}

async function testWorkspaceShellActionsAndVisibilityA1() {
  // Normal path: visibility state transitions across desktop settings, inline tab editor, practice fullscreen, and Android settings
  const desktopSettings = resolveWorkspaceVisibility({
    mode: "compose",
    mobileTask: false,
    androidPractice: false,
    drawer: "settings",
    tabTarget: null,
    hasCurrent: true,
    practiceFullscreen: false,
  });
  assert.equal(desktopSettings.desktopSettingsOpen, true);
  assert.equal(desktopSettings.androidSettingsOpen, false);
  assert.equal(desktopSettings.fullCanvasInlineOpen, true);
  assert.equal(desktopSettings.showPracticeDock, false);

  const practiceFullscreen = resolveWorkspaceVisibility({
    mode: "practice",
    mobileTask: false,
    androidPractice: false,
    drawer: "none",
    tabTarget: null,
    hasCurrent: true,
    practiceFullscreen: true,
  });
  assert.equal(practiceFullscreen.showLeftRail, false);
  assert.equal(practiceFullscreen.showPracticeDock, true);
  assert.equal(practiceFullscreen.showDrawerDialog, false);

  const drillHarmonyBlocked = resolveWorkspaceVisibility({
    mode: "drill",
    mobileTask: false,
    androidPractice: false,
    drawer: "harmony",
    tabTarget: null,
    hasCurrent: true,
    practiceFullscreen: false,
  });
  assert.equal(drillHarmonyBlocked.showDrawerDialog, false, "harmony drawer stays hidden outside compose/practice");

  // Normal path + failure/busy/exclusive paths for library dialog edits
  const messages: Array<{ text: string; error: boolean }> = [];
  const sent: Array<{ command: string; args: Record<string, unknown> }> = [];
  let refreshed = 0;
  const fakeMutate = (async () => ({ Title: "Renamed" })) as never;
  const coordinator = createResourceCoordinator();

  const okRename = await submitLibraryDialogEdit(
    { kind: "rename", id: "song-other", revision: 3, title: "Old", text: "New Title" },
    {
      currentId: "song-active",
      mutate: fakeMutate,
      runScoped: (key, action) => coordinator.runScoped(key, action),
      sendEdit: async (command, args) => { sent.push({ command, args }); },
      refreshLibrary: () => { refreshed += 1; },
      message: (text, error = false) => messages.push({ text, error }),
    },
  );
  assert.equal(okRename, true);
  assert.equal(refreshed, 1);
  assert.equal(sent[0]?.command, "edit_score_details");

  // Exclusive lock rejection path must surface error without sending IPC or refreshing
  const blocked = await submitLibraryDialogEdit(
    { kind: "rename", id: "song-other", revision: 3, title: "Old", text: "Blocked" },
    {
      currentId: "song-active",
      mutate: fakeMutate,
      runScoped: async () => ({ ran: false, reason: "exclusive" as const }),
      sendEdit: async () => { throw new Error("must not run while exclusive"); },
      refreshLibrary: () => { refreshed += 1; },
      message: (text, error = false) => messages.push({ text, error }),
    },
  );
  assert.equal(blocked, false);
  assert.equal(messages.at(-1)?.error, true);
  assert.match(messages.at(-1)?.text ?? "", /曲库维护/);

  // Failure path during quick category move surfaces error cleanly
  const failedMove = await quickMoveLibraryDialogCategory(
    { kind: "category", id: "song-other", revision: 3, title: "Old", text: "民谣" },
    "摇滚",
    "摇滚",
    {
      currentId: "song-active",
      mutate: fakeMutate,
      runScoped: (key, action) => coordinator.runScoped(key, action),
      sendEdit: async () => { throw new Error("revision conflict"); },
      refreshLibrary: () => { refreshed += 1; },
      message: (text, error = false) => messages.push({ text, error }),
    },
  );
  assert.equal(failedMove, false);
  assert.equal(messages.at(-1)?.error, true);
  assert.match(messages.at(-1)?.text ?? "", /revision conflict/);

  // Practice resume bar rejects stale revision / different song / active preview
  assert.equal(
    resolveResumeTabBar(
      { id: "s1", revision: 5, section: 0, bar: 4 },
      { id: "s1", revision: 5, score: {} as Score, backing: null, history: { undo: 0, redo: 0 } },
      0,
      undefined,
    ),
    4,
  );
  assert.equal(
    resolveResumeTabBar(
      { id: "s1", revision: 4, section: 0, bar: 4 },
      { id: "s1", revision: 5, score: {} as Score, backing: null, history: { undo: 0, redo: 0 } },
      0,
      undefined,
    ),
    undefined,
    "stale revision must not resume old bar cursor",
  );

  // Feedback & migration summary helpers
  const sampleScore = { Lines: [{ PartTitle: "", Text: "a", Chords: [] }], TabSections: [] } as unknown as Score;
  assert.equal(lyricStructureEditFeedback({ kind: "setPartTitle", title: "  " }, sampleScore), "已并入上一段。");
  assert.equal(
    formatLegacyMigrationSummary({
      songsAdded: 2,
      songsSkipped: 1,
      backingsBound: 0,
      deckTracksAdded: 1,
      drillEntriesMerged: 0,
      notebookCardsMerged: 3,
      warnings: [],
    }),
    "新增 2 首曲谱，跳过重复 1 首，真歌 1 首，收集本 3 张",
  );
  assert.equal(computePracticeTransport(sampleScore, false, "tab").kind, "scroll");
}

async function verifyWorkspaceConcurrency() {
  const inbox = createExternalOpenProbe();
  const stale = inbox.read(async () => null);
  inbox.notify();
  await stale;
  assert.equal(inbox.pending, true, "late empty probe must preserve a newer file-open event");
  assert.equal(await inbox.read(async () => 123), 123);
  assert.equal(inbox.pending, true);
  await inbox.read(async () => null);
  assert.equal(inbox.pending, false);
  await testLatestQueryStaleDiscardAndLoading();
  await testResourceCoordinatorScopedVsExclusiveBarrier();
  testEscapePriorityAndShortcutScopes();
  await testDraftProtectionAndPracticeReturnBar();
  testHighFrequencyPlaybackRenderIsolation();
  await testWorkspaceShellActionsAndVisibilityA1();
  console.log("WORKSPACE_CONCURRENCY_P12_PASS");
}

void verifyWorkspaceConcurrency().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
