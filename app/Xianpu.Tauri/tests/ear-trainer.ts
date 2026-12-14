import assert from "node:assert/strict";
import {
  buildEarQuestion, buildLibraryClipQuestion, extractLibraryBlindClips, matchesProgression, progressionChoices,
  type EarQuestion,
} from "../src/ear-trainer";
import type { Score } from "../src/score";

function checkSlots(question: EarQuestion, expected?: string[]) {
  const bars = question.progressionBars!;
  const answers = bars.map((bar) => bar.roman);
  const buttons = progressionChoices(question);
  assert.equal(bars.length, 4);
  if (expected) assert.deepEqual(answers, expected);
  assert.equal(buttons.length, new Set(buttons).size);
  assert.ok(answers.every((answer) => buttons.includes(answer)), question.answerLabel);
  assert.ok(matchesProgression(bars, answers));
  assert.ok(!matchesProgression(bars, answers.slice(1)));
  assert.deepEqual(question.sequence, bars.map((bar) => bar.midis));
}

function libraryQuestion(key: string, chords: string[]) {
  const score: Score = {
    Title: "盲扒测试", SelectedKey: key, OriginalKey: key, Capo: "", TabSections: [],
    Lines: [{ Text: "一二三四", Chords: chords.map((Name, Position) => ({ Name, Position })) }],
  };
  const [clip] = extractLibraryBlindClips([score]);
  return buildLibraryClipQuestion(clip);
}

checkSlots(libraryQuestion("C", ["C", "G", "Am", "F"]), ["I", "V", "vi", "IV"]);
const minor = libraryQuestion("Am", ["Am", "F", "G", "Em"]);
checkSlots(minor, ["i", "♭VI", "♭VII", "v"]);
assert.ok(minor.progressionMinor);
assert.equal(minor.tonicMidi % 12, 9);
const borrowed = libraryQuestion("D", ["D", "G", "Gm", "D"]);
checkSlots(borrowed, ["I", "IV", "iv", "I"]);
assert.ok(!matchesProgression(borrowed.progressionBars!, ["I", "IV", "IV", "I"]));
const jazz = libraryQuestion("F", ["Gm7", "C7", "Fmaj7", "Dm7"]);
checkSlots(jazz, ["ii7", "V7", "Imaj7", "vi7"]);
assert.ok(!matchesProgression(jazz.progressionBars!, ["ii7", "V", "Imaj7", "vi7"]));
checkSlots(libraryQuestion("Am", ["Bm7b5", "E7", "Am", "Bdim"]), ["iiø7", "V7", "i", "ii°"]);

// Walk each built-in progression, even when the fretboard is set to the opposite mode.
for (const boardMinor of [false, true]) {
  const seen = new Set<string>();
  for (let i = 0; i < 100; i++) {
    const q = buildEarQuestion("progression", 3, boardMinor, "advanced", () => i / 100);
    if (seen.has(q.answerId)) continue;
    seen.add(q.answerId);
    checkSlots(q);
  }
  for (const id of ["m1671", "14m41", "2516"]) assert.ok(seen.has(id));
}
