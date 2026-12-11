import assert from "node:assert/strict";
import { cagedPositions, scales, threeNotePositions } from "../src/theory";
import { drillPresets, drillScore, generateDrill } from "../src/theory-drill";
import { appendDrillSession, buildWorkbookScore, drillStats } from "../src/theory-drill-log";
import { diatonicChords, groovePlaybackSteps, groovePresets, grooveScore, progressionTemplates, resolveTemplate } from "../src/theory-groove";
import { buildEarQuestion, degreeResolutionMidis, detectKeyFromPcm } from "../src/ear-trainer";
import { checkLessonQuiz, normalizeScaleId, theoryLessons } from "../src/theory-lessons";
import { analyzeSongHarmony, isBarreChord, transposeChordName } from "../src/harmony";
import QRCode from "qrcode";
import { exportScoreMidi } from "../src/midi-export";
import { decodeShareInput, embedScoreInPng, encodeShareToken, encodeStealthMessage, extractScoreFromPng } from "../src/share-code";
import { decodeQrFromRgba } from "../src/share-card";
import type { Score } from "../src/score";

const std = [40, 45, 50, 55, 59, 64];
const results: Record<string, number> = {};

// 1. Theory scales, CAGED, 3NPS
assert.equal(Object.keys(scales).length, 20, "20 scales");
assert.ok(cagedPositions(0, "major", std).length >= 5, "CAGED positions in C major");
assert.equal(threeNotePositions(0, "major", std).length, 7, "7 3NPS positions in C major");
results.scales = Object.keys(scales).length;

// 2. 39 drill presets x 12 keys
assert.equal(drillPresets.length, 39, "39 drill presets");
let drillChecks = 0;
for (const preset of drillPresets) {
  for (let root = 0; root < 12; root++) {
    const steps = generateDrill(preset, root, std);
    assert.ok(steps.length > 0, `drill ${preset.id} key ${root}`);
    if (root === 0) {
      const score = drillScore(preset, root, std, preset.bpm, steps);
      assert.ok(score.TabSections && score.TabSections[0].Bars.length > 0);
    }
    drillChecks++;
  }
}
results.drillChecks = drillChecks;

// 3. Daily drill log & workbook
const day1 = new Date(2026, 11, 10, 10, 0, 0);
const day2 = new Date(2026, 11, 11, 10, 0, 0);
let log = appendDrillSession([], drillPresets[0].id, drillPresets[0].title, 80, 5, day1);
assert.equal(log.length, 0);
log = appendDrillSession(log, drillPresets[0].id, drillPresets[0].title, 80, 90, day1);
log = appendDrillSession(log, drillPresets[0].id, drillPresets[0].title, 92, 120, day2);
const stats = drillStats(log, drillPresets[0].id, day2);
assert.equal(stats.todaySessions, 1);
assert.equal(stats.todaySeconds, 120);
assert.equal(stats.streak, 2);
assert.equal(stats.bestBpm, 92);
assert.deepEqual(stats.recentBpms, [80, 92]);
const workbook = buildWorkbookScore([drillPresets[0].id, drillPresets[1].id, drillPresets[2].id], 0, std);
assert.equal(workbook.TabSections?.length, 3);
results.workbookSections = workbook.TabSections!.length;

// 4. 16 groove presets x 8 progressions + 2-beat split bar
assert.equal(groovePresets.length, 16, "16 groove presets");
assert.equal(diatonicChords(0, false).length, 7);
assert.equal(diatonicChords(9, true).length, 7);
let grooveChecks = 0;
for (const preset of groovePresets) {
  for (const tpl of progressionTemplates) {
    const steps = resolveTemplate(tpl, 0);
    const score = grooveScore(preset, steps, {}, 0, std, preset.bpm);
    assert.equal(score.TabSections?.length, 1);
    assert.equal(score.TabSections![0].Bars.length, steps.length);
    const events = groovePlaybackSteps(preset, steps, {}, std, preset.bpm);
    assert.ok(events.length > 0);
    grooveChecks++;
  }
}
const splitScore = grooveScore(groovePresets[0], [
  { chord: "C", roman: "I", beats: 2 },
  { chord: "G", roman: "V", beats: 2 },
], {}, 0, std, 80);
assert.equal(splitScore.TabSections![0].Bars.length, 1);
assert.equal(splitScore.TabSections![0].Bars[0].ChordMarks!.length, 2);
results.grooveChecks = grooveChecks;

// 5. 5-stage ear trainer + Chroma audio key detection
let earChecks = 0;
for (const stage of ["key_find", "degree", "interval", "chord_color", "progression"] as const) {
  for (const diff of ["beginner", "intermediate", "advanced"] as const) {
    for (const minor of [false, true]) {
      const q = buildEarQuestion(stage, 0, minor, diff, () => 0.35);
      assert.ok(q.options.some((o) => o.id === q.answerId), `${stage} answer in options`);
      assert.ok(q.sequence.length > 0);
      earChecks++;
    }
  }
}
for (let semi = 0; semi < 12; semi++) {
  const path = degreeResolutionMidis(60 + semi, 0, false);
  assert.ok(path.length >= 1);
  assert.equal((path[path.length - 1] % 12 + 12) % 12, 0);
}
function synthProgression(chords: number[][], sr = 22050, secPerChord = 1.5): Float32Array {
  const lenPerChord = Math.floor(sr * secPerChord);
  const pcm = new Float32Array(lenPerChord * chords.length);
  chords.forEach((notes, cIdx) => {
    for (let i = 0; i < lenPerChord; i++) {
      const t = i / sr;
      let val = 0;
      for (const midi of notes) {
        const f = 440 * Math.pow(2, (midi - 69) / 12);
        val += Math.sin(2 * Math.PI * f * t) + 0.35 * Math.sin(4 * Math.PI * f * t);
      }
      pcm[cIdx * lenPerChord + i] = val / (notes.length * 1.5);
    }
  });
  return pcm;
}
assert.equal(detectKeyFromPcm(synthProgression([[48, 52, 55, 60], [53, 57, 60, 65], [55, 59, 62, 67], [48, 52, 55, 60]]), 22050).candidates[0].root, 0);
assert.equal(detectKeyFromPcm(synthProgression([[43, 47, 50, 55], [48, 52, 55, 60], [50, 54, 57, 62], [43, 47, 50, 55]]), 22050).candidates[0].root, 7);
const aMin = detectKeyFromPcm(synthProgression([[45, 48, 52, 57], [50, 53, 57, 62], [40, 44, 47, 52], [45, 48, 52, 57]]), 22050).candidates[0];
assert.equal(aMin.root, 9);
assert.equal(aMin.minor, true);
results.earChecks = earChecks + 15;

// 6. 28 lessons & quizzes
assert.equal(theoryLessons.length, 28, "28 lessons");
const tiers = { beginner: 0, intermediate: 0, advanced: 0, master: 0 };
for (const lesson of theoryLessons) {
  tiers[lesson.tier]++;
  assert.ok(lesson.steps.length > 0);
  for (const step of lesson.steps) assert.ok(normalizeScaleId(step.scale).length > 0);
}
assert.deepEqual(tiers, { beginner: 7, intermediate: 7, advanced: 6, master: 8 });
const quiz1 = theoryLessons[0].steps[2].quiz!;
assert.equal(checkLessonQuiz(quiz1, 1, 3, std), true);
assert.equal(checkLessonQuiz(quiz1, 1, 2, std), false);
results.lessons = theoryLessons.length;

// 7. Harmony analyzer & zero-barre capo advisor
const bbSong: Score = {
  Title: "Bb Test",
  OriginalKey: "Bb",
  SelectedKey: "Bb",
  Lines: [
    { Text: "a", Chords: [{ Name: "Bb", Position: 0 }, { Name: "F", Position: 2 }, { Name: "Gm", Position: 4 }, { Name: "Eb", Position: 6 }] },
    { Text: "b", Chords: [{ Name: "Bb", Position: 0 }, { Name: "D7", Position: 2 }, { Name: "Gm", Position: 4 }, { Name: "Ebm", Position: 6 }] },
  ],
  TabSections: [],
};
const analysis = analyzeSongHarmony(bbSong);
assert.equal(isBarreChord("G"), false);
assert.equal(isBarreChord("Bb"), true);
assert.equal(transposeChordName("Bb", -3), "G");
assert.equal(analysis.recommendations[0].capo, 3);
assert.equal(analysis.recommendations[0].playKey, "G");
assert.equal(analysis.items.find((i) => i.chord === "D7")?.role, "副属离调");
assert.equal(analysis.items.find((i) => i.chord === "Ebm")?.role, "借用色彩");
results.harmonyChecks = analysis.items.length;

// 8. Standard MIDI Format 1 export
const midiSong: Score = {
  ...bbSong,
  Bpm: 96,
  Capo: "2",
  TabSections: [{
    Title: "前奏",
    TimeSignature: "4/4",
    ColumnsPerBar: 8,
    Bars: [{
      ColumnCount: 8,
      RepeatStart: true,
      RepeatEnd: true,
      RepeatCount: 2,
      Notes: [
        { Column: 0, StringIndex: 4, Fret: "3" },
        { Column: 2, StringIndex: 2, Fret: "0" },
        { Column: 4, StringIndex: 1, Fret: "1" },
      ],
      ColumnMetas: [
        { Column: 0, Duration: 8, IsRest: false, Accent: true },
        { Column: 2, Duration: 8, IsRest: false },
        { Column: 4, Duration: 8, IsRest: false },
      ],
    }],
  }],
};
const midiBytes = exportScoreMidi(midiSong);
assert.equal(String.fromCharCode(...midiBytes.slice(0, 4)), "MThd");
assert.equal(midiBytes[9], 1, "SMF Format 1");
assert.equal(midiBytes[11], 3, "Conductor + Chords + 1 TAB track");
results.midiBytes = midiBytes.length;

// 9. Share token, stealth 2-line message, and PNG tEXt roundtrip
async function runAsyncChecks() {
  const token = await encodeShareToken(midiSong);
  assert.ok(token.startsWith("XIANPU://gz/"));
  const decodedToken = await decodeShareInput(token);
  assert.equal(decodedToken.Title, midiSong.Title);
  assert.equal(decodedToken.TabSections.length, 1);

  const stealth = await encodeStealthMessage(midiSong);
  assert.ok(stealth.includes("《Bb Test》"));
  const decodedStealth = await decodeShareInput(stealth);
  assert.equal(decodedStealth.Title, midiSong.Title);

  // Minimal valid PNG (8-byte sig + 12-byte IEND)
  const minimalPng = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
  ]);
  const embedded = await embedScoreInPng(minimalPng, midiSong);
  assert.ok(embedded.length > minimalPng.length);
  const extracted = await extractScoreFromPng(embedded);
  assert.ok(extracted);
  assert.equal(extracted!.Title, midiSong.Title);

  // Real QR matrix -> RGBA -> jsQR -> decodeShareInput roundtrip
  const qr = QRCode.create(token, { errorCorrectionLevel: "L" });
  const mod = qr.modules.size;
  const scale = 4;
  const pad = 4;
  const dim = (mod + pad * 2) * scale;
  const rgba = new Uint8ClampedArray(dim * dim * 4).fill(255);
  for (let y = 0; y < mod; y++) {
    for (let x = 0; x < mod; x++) {
      if (!qr.modules.get(x, y)) continue;
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const px = ((y + pad) * scale + dy) * dim + ((x + pad) * scale + dx);
          rgba[px * 4] = 24;
          rgba[px * 4 + 1] = 24;
          rgba[px * 4 + 2] = 27;
        }
      }
    }
  }
  const decodedQr = await decodeQrFromRgba(rgba, dim, dim);
  assert.ok(decodedQr);
  assert.equal(decodedQr!.Title, midiSong.Title);
  results.shareRoundtrips = 4;

  console.log("TAURI_FRONTEND_TESTS_PASS", results);
}

void runAsyncChecks().catch((err) => {
  console.error(err);
  process.exit(1);
});
