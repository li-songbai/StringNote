/**
 * P2-2 End-to-End Frontend Business Chain Tests (simulated stateful IPC backend):
 * 1. Create -> Edit (lyric + chord) -> Undo -> Redo -> Attach backing -> Switch to B -> Reopen A.
 * 2. Import (.xianpu.json / .xianpu.zip) -> Export (frozen target while switching mid-dialog) ->
 *    Re-import exported artifact as fresh score without overwriting original.
 */

import assert from "node:assert/strict";
import { createScoreSession } from "../src/services/score-session";
import { createScoreEdits } from "../src/services/score-edits";
import { createScoreActivation } from "../src/services/score-activation";
import { createBackingBinding } from "../src/services/backing-binding";
import { createScoreImport } from "../src/services/score-import";
import { buildExportTarget, createScoreExport } from "../src/services/score-export";
import type { BackingInfo, OpenScore, ScoreState } from "../src/api/score-types";
import type { Score } from "../src/score";

interface StoredSong {
  id: string;
  revision: number;
  score: Score;
  history: Score[];
  step: number;
  backing: BackingInfo | null;
  audioBytes: Uint8Array | null;
}

function cloneScore(score: Score): Score {
  return JSON.parse(JSON.stringify(score)) as Score;
}

function createStatefulMockBackend() {
  let seqCounter = 0;
  let idCounter = 0;
  let activeId: string | null = null;
  let activeSeq = 0;
  const store = new Map<string, StoredSong>();

  function toOpenScore(song: StoredSong, activated = true): OpenScore {
    return {
      id: song.id,
      revision: song.revision,
      score: cloneScore(song.score),
      history: {
        step: song.step,
        canUndo: song.step > 0,
        canRedo: song.step < song.history.length - 1,
      },
      backing: song.backing ? { ...song.backing } : null,
      activated,
    };
  }

  function createOrImport(
    score: Score,
    backing: BackingInfo | null,
    audioBytes: Uint8Array | null,
    activationSeq: number,
  ): OpenScore {
    idCounter += 1;
    const id = `song-${idCounter}`;
    const snap = cloneScore(score);
    const song: StoredSong = {
      id,
      revision: 1,
      score: snap,
      history: [cloneScore(snap)],
      step: 0,
      backing: backing ? { ...backing } : null,
      audioBytes: audioBytes ? new Uint8Array(audioBytes) : null,
    };
    store.set(id, song);
    const activated = activationSeq >= activeSeq;
    if (activated) {
      activeSeq = activationSeq;
      activeId = id;
    }
    return toOpenScore(song, activated);
  }

  function mutate(command: string, payload: Record<string, unknown>): ScoreState {
    const id = String(payload.id);
    const revision = Number(payload.revision);
    const song = store.get(id);
    if (!song || song.revision !== revision) {
      throw new Error("曲谱已更新，请重新打开。");
    }
    if (command === "move_score_history") {
      const action = payload.action;
      if (action === "undo") {
        assert.ok(song.step > 0, "cannot undo at step 0");
        song.step -= 1;
      } else {
        assert.ok(song.step < song.history.length - 1, "cannot redo at latest step");
        song.step += 1;
      }
      song.score = cloneScore(song.history[song.step]);
      song.revision += 1;
    } else if (command === "edit_lyric") {
      const next = cloneScore(song.score);
      const lineIndex = Number(payload.lineIndex);
      next.Lines[lineIndex].Text = String(payload.text);
      song.history = song.history.slice(0, song.step + 1);
      song.history.push(cloneScore(next));
      song.step += 1;
      song.score = next;
      song.revision += 1;
    } else if (command === "edit_chord") {
      const next = cloneScore(song.score);
      const lineIndex = Number(payload.lineIndex);
      const edit = payload.edit as { kind: string; name: string; position: number; beforeChar: boolean };
      if (edit.kind === "set") {
        next.Lines[lineIndex].Chords.push({
          Name: edit.name,
          Position: edit.position,
          BeforeChar: edit.beforeChar,
        });
      }
      song.history = song.history.slice(0, song.step + 1);
      song.history.push(cloneScore(next));
      song.step += 1;
      song.score = next;
      song.revision += 1;
    } else {
      throw new Error(`unexpected command in mock backend: ${command}`);
    }
    return {
      revision: song.revision,
      score: cloneScore(song.score),
      history: {
        step: song.step,
        canUndo: song.step > 0,
        canRedo: song.step < song.history.length - 1,
      },
    };
  }

  function attachBacking(
    target: { id: string; revision: number },
    filename: string,
    bytes: Uint8Array,
  ): OpenScore {
    const song = store.get(target.id);
    if (!song || song.revision !== target.revision) {
      throw new Error("曲谱已更新，请重新打开。");
    }
    song.revision += 1;
    song.audioBytes = new Uint8Array(bytes);
    song.backing = {
      bpm: 96,
      syncOffset: 0,
      loopA: null,
      loopB: null,
      trackName: filename,
    };
    return toOpenScore(song, activeId === song.id);
  }

  function open(id: string, activationSeq: number): OpenScore {
    const song = store.get(id);
    if (!song) throw new Error("曲谱不存在。");
    if (activationSeq < activeSeq) throw new Error("曲谱切换请求已过期。");
    activeSeq = activationSeq;
    activeId = id;
    return toOpenScore(song, true);
  }

  function exportJson(id: string, revision: number): string {
    const song = store.get(id);
    if (!song || song.revision !== revision) throw new Error("曲谱已更新，请重新打开。");
    return JSON.stringify(song.score);
  }

  function exportPack(id: string, revision: number): Uint8Array {
    const song = store.get(id);
    if (!song || song.revision !== revision) throw new Error("曲谱已更新，请重新打开。");
    if (!song.backing || !song.audioBytes) throw new Error("当前曲谱没有可导出的伴奏。");
    const envelope = JSON.stringify({
      kind: "mock-pack",
      score: song.score,
      backing: song.backing,
      audio: [...song.audioBytes],
    });
    return new TextEncoder().encode(envelope);
  }

  return {
    store,
    nextSeq: () => ++seqCounter,
    getActive: () => ({ scoreId: activeId, activationSeq: activeSeq, nativeEpoch: activeSeq }),
    createOrImport,
    mutate,
    attachBacking,
    open,
    exportJson,
    exportPack,
  };
}

async function runP22BusinessChains() {
  const backend = createStatefulMockBackend();
  const session = createScoreSession();
  const notices: { text: string; error: boolean }[] = [];
  let libraryRefreshes = 0;

  const activation = createScoreActivation({
    session,
    openLibraryScore: async (id, seq) => backend.open(id, seq),
    deleteLibraryScore: async () => {},
    getActiveScore: async () => backend.getActive(),
    onRefreshLibrary: () => { libraryRefreshes += 1; },
    message: (text, error = false) => notices.push({ text, error }),
  });

  const edits = createScoreEdits({
    session,
    isBusy: () => false,
    perform: (task) => task(),
    refreshLibrary: () => { libraryRefreshes += 1; },
    message: (text, error = false) => notices.push({ text, error }),
    send: async (command, payload) => backend.mutate(command, payload as Record<string, unknown>),
  });

  const backingBinding = createBackingBinding({
    session,
    confirm: async () => true,
    attachBacking: async (target, filename, bytes) => backend.attachBacking(target, filename, bytes),
    detachBacking: async () => { throw new Error("unused"); },
    bindDeckBacking: async () => { throw new Error("unused"); },
    importLegacyBacking: async () => { throw new Error("unused"); },
    reloadActiveScore: async () => ({ refreshed: false }),
    onBackingApplied: () => {},
    onRefreshLibrary: () => { libraryRefreshes += 1; },
    message: (text, error = false) => notices.push({ text, error }),
  });

  const scoreImport = createScoreImport({
    activation,
    isBusy: () => false,
    runExclusive: async (action) => ({ ran: true, value: await action() }),
    message: (text, error = false) => notices.push({ text, error }),
  });

  const exportedFiles = new Map<string, Uint8Array>();
  let onSaveDialogOpened: (() => Promise<void>) | null = null;
  const scoreExport = createScoreExport({
    getCurrentScoreId: () => session.getState().current?.id ?? null,
    chooseSavePath: async (req) => {
      if (onSaveDialogOpened) {
        const hook = onSaveDialogOpened;
        onSaveDialogOpened = null;
        await hook();
      }
      return `/tmp/${req.defaultPath}`;
    },
    writeFile: async (filePath, bytes) => { exportedFiles.set(filePath, new Uint8Array(bytes)); },
    exportScoreJson: async (id, revision) => backend.exportJson(id, revision),
    exportPracticePack: async (id, revision) => backend.exportPack(id, revision),
    loadTabMidiSteps: async () => [],
    loadLyricMidiPitches: async () => ({}),
    encodeMidi: () => ({ bytes: new Uint8Array(), missingChords: [] }),
    renderPng: async () => new Uint8Array(),
    renderPdf: async () => new Uint8Array(),
    message: (text, error = false) => notices.push({ text, error }),
  });

  // =========================================================================
  // Chain A: Create -> Edit -> Undo -> Redo -> Attach Backing -> Switch -> Reopen
  // =========================================================================
  const createdA = await activation.activateImported(
    async (seq) =>
      backend.createOrImport(
        {
          Title: "新建链曲A",
          Lines: [{ Text: "", AltLyrics: [], Chords: [] }],
          TabSections: [],
        },
        null,
        null,
        seq,
      ),
    { reason: "create" },
  );
  assert.equal(createdA.status, "activated");
  const songAId = createdA.score.id;
  assert.equal(session.getState().current?.id, songAId);

  // Edit lyric & place BeforeChar chord
  await edits.mutate("edit_lyric", { lineIndex: 0, text: "夜风🎸微凉", alternate: null }, "已保存歌词");
  await edits.mutate(
    "edit_chord",
    { lineIndex: 0, edit: { kind: "set", name: "Em9", position: 4, beforeChar: true } },
    "已添加和弦",
  );
  assert.equal(session.getState().current?.revision, 3);
  assert.equal(session.getState().current?.score.Lines[0].Text, "夜风🎸微凉");
  assert.equal(session.getState().current?.score.Lines[0].Chords[0].BeforeChar, true);
  assert.equal(session.getState().historyLabels.undo.length, 2);

  // Undo chord -> Redo chord
  await edits.history("undo");
  assert.equal(session.getState().current?.score.Lines[0].Chords.length, 0);
  assert.equal(session.getState().current?.history.canRedo, true);
  await edits.history("redo");
  assert.equal(session.getState().current?.score.Lines[0].Chords[0]?.Name, "Em9");

  // Bind backing audio to active Song A
  const fakeWav = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]);
  const bindOutcome = await backingBinding.bindFile(session.getState().current, async () => ({
    filename: "night-breeze.wav",
    bytes: fakeWav,
  }));
  assert.equal(bindOutcome.status, "bound");
  assert.equal(session.getState().current?.backing?.trackName, "night-breeze.wav");
  const songARevAfterBind = session.getState().current!.revision;

  // Create & switch to Song B
  const createdB = await activation.activateImported(
    async (seq) =>
      backend.createOrImport(
        { Title: "对照曲B", Lines: [{ Text: "另一首歌", AltLyrics: [], Chords: [] }], TabSections: [] },
        null,
        null,
        seq,
      ),
    { reason: "create" },
  );
  assert.equal(createdB.status, "activated");
  assert.equal(session.getState().current?.id, createdB.score.id);
  assert.equal(session.getState().historyLabels.undo.length, 0, "switching song clears UI undo label cache");

  // Reopen Song A -> confirms persisted lyric, chord, revision, and backing restored cleanly
  const reopenedA = await activation.openScore(songAId);
  assert.equal(reopenedA.status, "activated");
  assert.equal(session.getState().current?.id, songAId);
  assert.equal(session.getState().current?.revision, songARevAfterBind);
  assert.equal(session.getState().current?.score.Lines[0].Text, "夜风🎸微凉");
  assert.equal(session.getState().current?.score.Lines[0].Chords[0].Name, "Em9");
  assert.equal(session.getState().current?.backing?.trackName, "night-breeze.wav");

  // =========================================================================
  // Chain B: Import -> Export (switching mid-dialog) -> Re-import as fresh score
  // =========================================================================
  const importedOriginal = await scoreImport.runImport({
    reason: "import",
    preflight: async () => ({
      score: {
        Title: "往返导入曲",
        Lines: [{ Text: "晴空之下", AltLyrics: ["第二遍"], Chords: [{ Name: "C", Position: 0, BeforeChar: true }] }],
        TabSections: [],
      } as Score,
      backing: { bpm: 100, syncOffset: 0.25, loopA: 0.5, loopB: 2.5, trackName: "roundtrip.wav" } as BackingInfo,
      audio: new Uint8Array([82, 73, 70, 70, 9, 8, 7, 6]),
    }),
    persist: async (prepared, seq) =>
      backend.createOrImport(prepared.score, prepared.backing, prepared.audio, seq),
  });
  assert.equal(importedOriginal.status, "activated");
  const originalExportTarget = buildExportTarget(session.getState().current)!;
  const originalId = importedOriginal.score.id;

  // Trigger switch to Song B WHILE the export save dialog is open -> frozen target still exports original!
  onSaveDialogOpened = async () => {
    await activation.openScore(createdB.score.id);
  };
  const exportOutcome = await scoreExport.exportScore("xianpu.zip", originalExportTarget);
  assert.equal(exportOutcome.status, "exported");
  assert.equal(exportOutcome.targetId, originalId);
  assert.equal(exportOutcome.switchedDuringDialog, true);
  assert.equal(session.getState().current?.id, createdB.score.id, "export does not hijack active Song B");

  const exportedPackBytes = exportedFiles.get(exportOutcome.path!);
  assert.ok(exportedPackBytes && exportedPackBytes.length > 0);

  // Re-import exported practice pack -> generates a brand-new ID without overwriting originalId!
  const reimported = await scoreImport.runImport({
    reason: "import",
    preflight: async () => {
      const parsed = JSON.parse(new TextDecoder().decode(exportedPackBytes)) as {
        score: Score;
        backing: BackingInfo;
        audio: number[];
      };
      return {
        score: parsed.score,
        backing: parsed.backing,
        audio: Uint8Array.from(parsed.audio),
      };
    },
    persist: async (prepared, seq) =>
      backend.createOrImport(prepared.score, prepared.backing, prepared.audio, seq),
  });
  assert.equal(reimported.status, "activated");
  assert.notEqual(reimported.score.id, originalId, "re-import must create a fresh score ID");
  assert.equal(reimported.score.score.Title, "往返导入曲");
  assert.equal(reimported.score.score.Lines[0].Chords[0].BeforeChar, true);
  assert.equal(reimported.score.backing?.trackName, "roundtrip.wav");
  assert.ok(backend.store.has(originalId), "original song remains untouched in library");
  assert.ok(libraryRefreshes >= 4);
  assert.equal(notices.filter((n) => n.error).length, 0, JSON.stringify(notices));

  console.log("BUSINESS_FLOWS_P22_PASS");
}

void runP22BusinessChains().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
