import assert from "node:assert/strict";
import { createScoreSession } from "../src/services/score-session";
import { createScoreEdits, saveBackingSettings } from "../src/services/score-edits";
import type { OpenScore, ScoreState } from "../src/api/score-types";

const song = (id: string): OpenScore => ({
  id, revision: 1, score: { Title: id, Lines: [], TabSections: [] },
  history: { step: 0, canUndo: false, canRedo: false },
  backing: { bpm: 80, syncOffset: 0, loopA: null, loopB: null },
});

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
  console.log("SCORE_SESSION_CONCURRENCY_PASS");
}
void verifySession().catch(error => { console.error(error); process.exitCode = 1; });
