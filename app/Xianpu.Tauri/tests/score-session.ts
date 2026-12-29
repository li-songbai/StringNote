import assert from "node:assert/strict";
import { createResourceCoordinator } from "../src/services/concurrency";
import { createScoreSession } from "../src/services/score-session";
import { createScoreEdits, saveBackingSettings } from "../src/services/score-edits";
import type { OpenScore, ScoreState } from "../src/api/score-types";

const song = (id: string): OpenScore => ({
  id, revision: 1, score: { Title: id, Lines: [{ Text: "晴天微风吹过山坡", AltLyrics: [], Chords: [] }], TabSections: [] },
  history: { step: 0, canUndo: false, canRedo: false },
  backing: { bpm: 80, syncOffset: 0, loopA: null, loopB: null },
});

async function verifyC1QueuedScopedConcurrency() {
  const session = createScoreSession();
  const events: string[] = [];
  let exclusiveBusy = false;
  const coordinator = createResourceCoordinator({
    onExclusiveChange: (locked) => { exclusiveBusy = locked; events.push(locked ? "excl:start" : "excl:end"); },
  });
  let inFlight = 0;
  let maxOverlap = 0;
  const applied: string[] = [];
  const errors: string[] = [];
  const writtenTargets: Array<{ id: string; rev: number; name: string }> = [];
  let pauseFirst: (() => void) | null = null;
  const firstEntered = new Promise<void>((resolve) => {
    pauseFirst = resolve;
  });
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
  let holdFirst = false;

  const edits = createScoreEdits({
    session,
    isBusy: () => exclusiveBusy,
    perform: async (task) => {
      const res = await coordinator.runExclusive("exclusive", task);
      return res.ran ? res.value : undefined;
    },
    performQueued: async (task) => {
      const res = await coordinator.runScoped("score-edit", task);
      return res.ran ? res.value : undefined;
    },
    refreshLibrary() {},
    message: (text, error) => { if (error) errors.push(text); },
    send: async (command, payload): Promise<ScoreState> => {
      inFlight += 1;
      maxOverlap = Math.max(maxOverlap, inFlight);
      const current = session.getState().current!;
      const chordName = command === "edit_chord" && "edit" in payload && payload.edit.kind === "set" ? payload.edit.name : command;
      writtenTargets.push({ id: payload.id, rev: payload.revision, name: chordName });
      if (holdFirst) {
        holdFirst = false;
        pauseFirst?.();
        await firstGate;
      }
      await Promise.resolve();
      inFlight -= 1;
      if (chordName === "FAIL") throw new Error("mock chord save failed");
      const nextScore = {
        ...current.score,
        Lines: current.score.Lines.map((line, i) => i === 0 ? {
          ...line,
          Chords: [...line.Chords, { Name: chordName, Position: line.Chords.length, BeforeChar: false }],
        } : line),
      };
      return {
        revision: payload.revision + 1,
        score: nextScore,
        history: { step: current.history.step + 1, canUndo: true, canRedo: false },
      };
    },
  });

  // 1. 8 consecutive rapid chord edits run FIFO serially via scoped lock without toggling global busy.
  session.open(song("S1"));
  const burst = ["C", "G", "Am", "Em", "F", "C", "Dm", "G"];
  await Promise.all(burst.map((name, pos) => edits.mutate(
    "edit_chord",
    { lineIndex: 0, edit: { kind: "set", name, position: pos, beforeChar: false } },
    "ok",
    undefined,
    () => applied.push(name),
  )));
  assert.equal(maxOverlap, 1, "queued chord edits must never overlap");
  assert.deepEqual(events, [], "scoped chord edits must not trigger global exclusive busy");
  assert.deepEqual(applied, burst);
  assert.deepEqual(session.getState().current?.score.Lines[0].Chords.map((c) => c.Name), burst);
  assert.equal(session.getState().current?.revision, 9);

  // 2. Save failure must NOT invoke onApplied and must leave previous revision intact.
  const failRes = await edits.mutate(
    "edit_chord",
    { lineIndex: 0, edit: { kind: "set", name: "FAIL", position: 0, beforeChar: false } },
    "ok",
    undefined,
    () => applied.push("FAIL"),
  );
  assert.equal(failRes, undefined);
  assert.equal(applied.includes("FAIL"), false);
  assert.equal(session.getState().current?.revision, 9);

  // 3. Exclusive barrier drains in-flight scoped chord edit before entering exclusive work, and song switch rejects late queued writes.
  holdFirst = true;
  const inflightEdit = edits.mutate("edit_chord", { lineIndex: 0, edit: { kind: "set", name: "Cmaj7", position: 0, beforeChar: false } }, "ok");
  const trailingEdit = edits.mutate("edit_chord", { lineIndex: 0, edit: { kind: "set", name: "STALE_FOR_S1", position: 1, beforeChar: false } }, "ok");
  await firstEntered;
  let exclusiveEntered = false;
  const exclusiveWork = coordinator.runExclusive("restore", async () => {
    exclusiveEntered = true;
    events.push("excl:body");
    session.open(song("S2"));
  });
  await Promise.resolve();
  assert.equal(exclusiveEntered, false, "exclusive barrier must wait for in-flight score-edit");
  releaseFirst();
  await Promise.all([inflightEdit, trailingEdit, exclusiveWork]);
  assert.equal(exclusiveEntered, true);
  assert.equal(session.getState().current?.id, "S2");
  assert.deepEqual(session.getState().current?.score.Lines[0].Chords, [], "queued edit from S1 must NEVER write into S2");
  assert.equal(writtenTargets.some((t) => t.id === "S2"), false);
  assert.ok(errors.length >= 2, "failure + stale switch should surface user feedback");
}

async function verifySession() {
  const session = createScoreSession();
  const calls: number[] = [];
  const errors: string[] = [];
  let duringWrite = () => {};
  const edits = createScoreEdits({
    session, isBusy: () => false, perform: task => task(), refreshLibrary() {},
    message: (text, error) => { if (error) errors.push(text); },
    send: async (command, payload): Promise<ScoreState> => {
      const current = session.getState().current!;
      calls.push(current.revision);
      assert.equal(payload.id, current.id);
      assert.equal(payload.revision, current.revision);
      duringWrite();
      const undo = "action" in payload && payload.action === "undo";
      const step = current.history.step + (undo ? -1 : 1);
      return { revision: current.revision + 1, score: current.score,
        history: { step, canUndo: step > 0, canRedo: undo } };
    },
  });
  const change = () => edits.mutate("edit_lyric", { lineIndex: 0, text: "测试", alternate: null }, "ok");
  session.open(song("A"));
  await Promise.all(Array.from({ length: 7 }, change));
  assert.deepEqual(calls, [1, 2, 3, 4, 5, 6, 7]);
  await edits.history("undo");
  assert.equal(session.getState().historyLabels.redo.at(-1), "修改歌词");
  await edits.history("redo");
  assert.equal(session.getState().historyLabels.undo.length, 7);

  const previous = session.getState().current!;
  assert.throws(() => session.replaceCurrent(previous, song("B")));
  assert.equal(session.applyEdit(previous, { ...previous, revision: 1 }), false);
  assert.equal(session.getState().current, previous);
  assert.equal(session.applyEdit(previous, previous), true);
  assert.equal(session.getState().historyLabels.undo.length, 7);
  const queued = change();
  session.open(song("B"));
  session.open(song("A"));
  assert.equal(await queued, undefined);
  assert.equal(calls.length, 9);
  assert.equal(session.getState().historyLabels.undo.length, 0);
  duringWrite = () => session.open(song("B"));
  assert.equal(await change(), undefined);
  assert.equal(session.getState().current?.id, "B");
  assert.equal(errors.length, 2);

  const selected = session.getState().current!;
  const settings = { bpm: 92, syncOffset: 0, loopRange: null };
  await saveBackingSettings(session, selected, settings, async () => [2, { ...selected.backing!, bpm: 92 }]);
  assert.equal(session.getState().current?.backing?.bpm, 92);
  assert.equal(session.getState().current?.score, selected.score);
  await assert.rejects(saveBackingSettings(session, selected, settings, async () => assert.fail("stale dispatch")));
  const latest = session.getState().current!;
  await assert.rejects(saveBackingSettings(session, latest, settings, async () => {
    session.open(song("A"));
    return [3, latest.backing!];
  }));
  assert.equal(session.getState().current?.id, "A");
  assert.equal(session.getState().current?.revision, 1);
  const reopened = session.getState().current!;
  session.open(reopened);
  assert.equal(session.applyBacking(reopened, 2, reopened.backing!), false);
  assert.throws(() => session.replaceCurrent(reopened, reopened));
  session.clear();
  assert.equal(session.getState().current, null);
  await verifyC1QueuedScopedConcurrency();
  console.log("SCORE_SESSION_CONCURRENCY_PASS");
}
void verifySession().catch(error => { console.error(error); process.exitCode = 1; });
