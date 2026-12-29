import assert from "node:assert/strict";
import { createScoreSession } from "../src/services/score-session";
import { createScoreActivation } from "../src/services/score-activation";
import {
  changeNotebook,
  flushNotebook,
  invalidateNotebookForRestore,
  prepareNotebookForRestore,
  reloadNotebookAfterRestore,
  unlockNotebookAfterRestore,
  useNotebook,
} from "../src/notebook-store";
import {
  flushDrillProgress,
  invalidateDrillProgressForRestore,
  prepareDrillProgressForRestore,
  recordDrillEvent,
  reloadDrillProgressAfterRestore,
  settleDrillProgress,
  useDrillProgress,
} from "../src/drill-progress-store";
import {
  invalidateRealSongDeckForRestore,
  isRealSongDeckStale,
  prepareRealSongDeckForRestore,
  reloadRealSongDeckAfterRestore,
  settleRealSongDeck,
  writeDeckTrack,
  type DeckTrack,
} from "../src/real-song-deck";

type MockInvokeHandler = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

function sampleCard(id: string, title: string) {
  return {
    id,
    title,
    body: "笔记正文",
    tag: "CAGED",
    summary: "C major",
    snapshot: {
      tuningId: "standard",
      scale: "major",
      root: 0,
      capo: 0,
      positionId: "",
      layer: "scale",
      labels: "degree",
      chord: "C",
      picked: [null, null, null, null, null, null],
      shapeIndex: 0,
      capsules: false,
    },
  };
}

function sampleDeckTrack(id: string, name: string): DeckTrack {
  return {
    id,
    name,
    mime: "audio/wav",
    bytes: 1024,
    added: 1_700_000_000_000,
    speed: 1,
  };
}

export async function testRealAuxiliaryStoresRestoreIsolation() {
  await Promise.resolve();
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevLocalStorage = (globalThis as Record<string, unknown>).localStorage;
  const prevCustomEvent = (globalThis as Record<string, unknown>).CustomEvent;

  const dispatchedEvents: string[] = [];
  const storageMap = new Map<string, string>();
  const mockLocalStorage = {
    getItem: (key: string) => storageMap.get(key) ?? null,
    setItem: (key: string, value: string) => { storageMap.set(key, value); },
    removeItem: (key: string) => { storageMap.delete(key); },
    clear: () => { storageMap.clear(); },
    key: (index: number) => [...storageMap.keys()][index] ?? null,
    get length() { return storageMap.size; },
  };

  let invokeHandler: MockInvokeHandler = async (cmd) => {
    throw new Error(`unexpected invoke: ${cmd}`);
  };

  const mockWindow = {
    __TAURI_INTERNALS__: {
      invoke: (cmd: string, args?: Record<string, unknown>) => invokeHandler(cmd, args),
    },
    dispatchEvent: (event: { type?: string }) => {
      if (event?.type) dispatchedEvents.push(event.type);
      return true;
    },
  };

  (globalThis as Record<string, unknown>).window = mockWindow;
  (globalThis as Record<string, unknown>).localStorage = mockLocalStorage;
  if (typeof prevCustomEvent === "undefined") {
    (globalThis as Record<string, unknown>).CustomEvent = class MockCustomEvent {
      type: string;
      detail: unknown;
      constructor(type: string, init?: { detail?: unknown }) {
        this.type = type;
        this.detail = init?.detail;
      }
    };
  }

  try {
    let phase: "pre" | "post" = "pre";
    let failNotebookLoad = false;
    let failDrillLoad = false;
    let failDeckLoad = false;
    const preWrites: string[] = [];
    const postWrites: string[] = [];
    let commitRestoreCalls = 0;

    invokeHandler = async (cmd) => {
      if (cmd === "load_theory_notebook") {
        if (phase === "pre") return [sampleCard("old-card", "恢复前卡片")];
        if (failNotebookLoad) throw new Error("收集本读取失败");
        return [sampleCard("new-card", "恢复后卡片")];
      }
      if (cmd === "save_theory_notebook") {
        (phase === "pre" ? preWrites : postWrites).push(cmd);
        return undefined;
      }
      if (cmd === "load_drill_progress") {
        if (phase === "pre") {
          return { sessions: [], legacy: { speeds: [], bests: [], days: [] } };
        }
        if (failDrillLoad) throw new Error("练功记录读取失败");
        return {
          sessions: [{ kind: "stamp", date: "2026-12-28", presetId: "p1", bpm: 96 }],
          legacy: { speeds: [], bests: [], days: [] },
        };
      }
      if (cmd === "merge_drill_progress") {
        (phase === "pre" ? preWrites : postWrites).push(cmd);
        return { sessions: [], legacy: { speeds: [], bests: [], days: [] } };
      }
      if (cmd === "list_real_song_tracks") {
        if (phase === "pre") return [sampleDeckTrack("old-track", "old.wav")];
        if (failDeckLoad) throw new Error("真歌库读取失败");
        return [sampleDeckTrack("new-track", "new.wav")];
      }
      if (cmd === "store_real_song_settings") {
        (phase === "pre" ? preWrites : postWrites).push(cmd);
        return undefined;
      }
      throw new Error(`unexpected command: ${cmd}`);
    };

    const session = createScoreSession();
    const notices: string[] = [];
    const clearedReasons: string[] = [];
    let libraryRefreshes = 0;
    let snapshotRefreshes = 0;

    const activation = createScoreActivation({
      session,
      openLibraryScore: async (id) => ({
        id,
        revision: 1,
        score: { Title: id, Lines: [], TabSections: [] },
        history: { step: 0, canUndo: false, canRedo: false },
        backing: null,
        activated: true,
      }),
      deleteLibraryScore: async () => undefined,
      getActiveScore: async () => ({ scoreId: session.getState().current?.id ?? null, activationSeq: 1, nativeEpoch: 1 }),
      onCleared: ({ reason }) => clearedReasons.push(reason),
      onRefreshLibrary: () => { libraryRefreshes += 1; },
      message: (text) => notices.push(text),
    });

    await activation.openScore("A");
    assert.equal(session.getState().current?.id, "A");

    // Pre-populate notebook and stage a pending notebook edit + real-song setting before restore.
    await prepareNotebookForRestore();
    unlockNotebookAfterRestore();
    assert.equal(
      changeNotebook((cards) => [...cards, sampleCard("draft-card", "待刷盘草稿")], (t) => notices.push(t)),
      true,
    );
    await writeDeckTrack(sampleDeckTrack("old-track", "old.wav"));
    assert.ok(preWrites.includes("store_real_song_settings"));

    // Configure post-commit refresh failure on notebook + realSongDeck while drill succeeds.
    failNotebookLoad = true;
    failDeckLoad = true;
    failDrillLoad = false;

    const outcome = await activation.runLibraryRestore({
      auxiliaryTasks: [
        {
          key: "realSongDeck",
          label: "真歌库",
          prepare: prepareRealSongDeckForRestore,
          invalidateCache: invalidateRealSongDeckForRestore,
          refresh: async () => { await reloadRealSongDeckAfterRestore(); },
        },
        {
          key: "drillProgress",
          label: "练功记录",
          prepare: prepareDrillProgressForRestore,
          invalidateCache: invalidateDrillProgressForRestore,
          refresh: reloadDrillProgressAfterRestore,
        },
        {
          key: "notebook",
          label: "收集本",
          prepare: prepareNotebookForRestore,
          invalidateCache: invalidateNotebookForRestore,
          refresh: reloadNotebookAfterRestore,
          cleanup: unlockNotebookAfterRestore,
        },
      ],
      commitRestore: async () => {
        commitRestoreCalls += 1;
        // Pending notebook draft MUST have been flushed BEFORE DB commit!
        assert.ok(preWrites.includes("save_theory_notebook"), "notebook must flush before DB commit");
        phase = "post";
        return { committed: true, playbackCleared: true, playbackCleanupWarning: null };
      },
      allowStartupRestore: true,
      onRefreshSnapshots: () => { snapshotRefreshes += 1; },
    });

    assert.equal(outcome.status, "committed");
    assert.equal(commitRestoreCalls, 1);
    assert.deepEqual(clearedReasons, ["restore"]);
    assert.equal(session.getState().current, null);
    assert.equal(libraryRefreshes, 1);
    assert.equal(snapshotRefreshes, 1);
    assert.deepEqual(outcome.failedRefreshes.map((f) => f.key), ["realSongDeck", "notebook"]);

    // Drill succeeded independently despite deck & notebook failing!
    assert.equal(useDrillProgress.getState().ready, true);
    assert.equal(useDrillProgress.getState().stale, false);
    assert.equal(useDrillProgress.getState().sessions.length, 1);

    // Failed stores are unlocked (never deadlock exit) YET marked stale and refuse all writes/auto-saves!
    assert.equal(useNotebook.getState().locked, false);
    assert.equal(useNotebook.getState().stale, true);
    assert.equal(useNotebook.getState().ready, false);
    assert.equal(isRealSongDeckStale(), true);

    assert.equal(changeNotebook((cards) => cards, (t) => notices.push(t)), false);
    await flushNotebook();
    await settleRealSongDeck();
    await assert.rejects(() => writeDeckTrack(sampleDeckTrack("old-track", "old.wav")), /重试加载失败项/);
    assert.deepEqual(postWrites, [], "stale notebook/deck caches must execute ZERO writes into restored DB");

    // Also test stale drill store guard explicitly:
    invalidateDrillProgressForRestore();
    assert.equal(useDrillProgress.getState().stale, true);
    await assert.rejects(
      () => recordDrillEvent({ kind: "stamp", date: "2026-12-29", presetId: "p2", bpm: 100 }),
      /重试加载失败项/,
    );
    await flushDrillProgress();
    await settleDrillProgress();
    assert.deepEqual(postWrites, [], "stale drill cache must execute ZERO writes into restored DB");
    await reloadDrillProgressAfterRestore();
    assert.equal(useDrillProgress.getState().stale, false);

    // Retry ONLY failed stores -> notebook & realSongDeck now succeed; commitRestore STILL called only 1 time!
    failNotebookLoad = false;
    failDeckLoad = false;
    const remaining = await outcome.retryFailedRefreshes();
    assert.deepEqual(remaining, []);
    assert.equal(commitRestoreCalls, 1, "retry must NEVER re-invoke DB restore");
    assert.equal(useNotebook.getState().stale, false);
    assert.equal(useNotebook.getState().ready, true);
    assert.equal(useNotebook.getState().cards[0]?.id, "new-card");
    assert.equal(isRealSongDeckStale(), false);
    assert.ok(dispatchedEvents.includes("stringnote:real-song-restored"));

    // Editing & saving fresh post-restore notebook now works cleanly!
    assert.equal(
      changeNotebook((cards) => [...cards, sampleCard("fresh-edit", "新库编辑")], (t) => notices.push(t)),
      true,
    );
    await flushNotebook();
    assert.deepEqual(postWrites, ["save_theory_notebook"]);
  } finally {
    // Reset store states cleanly so no global test state leaks.
    useNotebook.setState({ cards: [], ready: false, locked: false, stale: false, saveState: "idle" });
    useDrillProgress.setState({
      sessions: [],
      legacy: { speeds: [], bests: [], days: [] },
      ready: false,
      stale: false,
      unsaved: false,
    });
    if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = prevWindow;
    if (prevLocalStorage === undefined) delete (globalThis as Record<string, unknown>).localStorage;
    else (globalThis as Record<string, unknown>).localStorage = prevLocalStorage;
    if (prevCustomEvent === undefined) delete (globalThis as Record<string, unknown>).CustomEvent;
    else (globalThis as Record<string, unknown>).CustomEvent = prevCustomEvent;
  }
  console.log("RESTORE_STORES_R7_PASS");
}
