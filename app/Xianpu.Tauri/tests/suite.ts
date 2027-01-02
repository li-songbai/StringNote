import "./score-session";
import "./score-activation";
import { testRealAuxiliaryStoresRestoreIsolation } from "./restore-stores-r7";
import "./score-io-p02";
import "./workspace-concurrency";
import "./ipc-contract";
import "./layout-perf";
import "./resource-lifecycle";
import "./lazy-module-mount";
import "./feature-domains-p15";
import "./business-flows-p22";
import "./practice-recipes";
import "./android-update";
import "./pitch";
import { runToneServiceTests } from "./tone-service";
import { buildLyricChordPreview, missingDiagramWarning, prepareAiImport, unpinnedChordNames } from "../src/ai-import-preview";
import {
  composeSaveBadgeLabel,
  describeSongNavigationScope,
  resolveChordPickerPrimaryAction,
  resolveComposeSaveStatus,
  resolveWorkspaceStatusText,
  summarizeBulkLyricsDraft,
} from "../src/lyric-draft";
import { addRehearsalSong, moveRehearsalSong, parseRehearsalSetlist, rehearsalNeighbors } from "../src/rehearsal-setlist";
import { normalizeTabBlock, remapTabLoopForInsertion } from "../src/tab-block";
import "./ear-trainer";
import "./macos-platform";
import "./macos-beta-update";
import { testDesktopSave } from "./desktop-save";
import { chordAlternatives, chordNotes, hasNonstandardChordTuning, pinnedVoicing } from "../src/chord-diagram";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { exporter, importer, model } from "@coderline/alphatab/core";
import { convertGuitarPro, legacyGpEncoding, loadGuitarPro } from "../src/guitar-pro";
import { brotliCompressSync, crc32, gzipSync, gunzipSync } from "node:zlib";
import { paperPopupPosition, visiblePaperAnchor } from "../src/popup-position";
import { diagnosePracticeSegmentStatus, practiceSegmentBounds, practiceSegmentKey, readPracticeSegments, updatePracticeSegment, writePracticeSegments } from "../src/practice-segments";
import { formatPracticeDuration } from "../src/theory-drill-log";
import {
  backingBpmBounds,
  clampScoreBpm,
  computeCoupledBackingSpeed,
  effectiveBackingBpm,
  findActiveGuideBar,
  formatCompactLoopTime,
  formatPracticeVolumeSummary,
  hasMutedPracticeChannel,
  interpolateBackingSeconds,
  isBackingAlignDirty,
  isPracticeHotkeyBlocked,
  parseBackingAlignDraft,
  PRACTICE_MODAL_BLOCKER_SELECTOR,
  resolvePracticeEditTarget,
  resolvePracticeTransportKind,
  scoreBaseBpmMismatch,
} from "../src/backing-tempo";
import { computePlayheadScrollTop } from "../src/playhead-scroll";
import { createSerialQueue, matchesEditTarget, describeComposeCommand } from "../src/command-queue";
import { clearGuitarSampleCache, loadGuitarSamples, warmGuitarSamples, woodblockSamples } from "../src/guitar-sample-bank";
import { darkScorePalette, lightScorePalette, scorePaletteForTheme } from "../src/score-palette";
import { resolveScreenReflowWidth } from "../src/reading-mode";
import { hitTestScore, layoutScore, paintScore, scoreEditRows, scoreOverviewTargets, scorePaperWidth, tabPreviewBoxes } from "../src/score";
import { resolveFretboardWood, resolveThemedFretboardWood } from "../src/theme";
import { practiceVolumeDefaults, readPracticeGain, readPracticeVolume, resetPracticeVolumes, savePracticeVolume, volumePercentToGain } from "../src/session";
import { audibleAudioTime, drillElapsedSeconds, drillStartTimes, metronomeBeatIndex } from "../src/audio-output-clock";
import { MAX_FRET, cagedPositionBands, cagedPositions, scales, threeNotePositions } from "../src/theory";
import { lickDefinitions } from "../src/theory-licks";
import { noteSeconds } from "../src/drill-performance";
import { defaultDrillPosition, drillBackingBars, drillFingerLabel, drillPickDirection, drillPresets, drillScore, drillStepBeatBounds, generateDrill, isLickPreset, normalizeDrillBpm } from "../src/theory-drill";
import { appendDrillSession, buildWorkbookScore, drillStats, stampDrillSpeed } from "../src/theory-drill-log";
import { checkedLegacyDrillLog, mergeLegacyDrillLog } from "../src/legacy-drill-log";
import { diatonicChords, groovePlaybackSteps, groovePresets, grooveScore, progressionTemplates, progressionVoicing, resolveTemplate } from "../src/theory-groove";
import { buildEarQuestion, buildLibraryClipQuestion, degreeResolutionMidis, detectKeyFromPcm, extractLibraryBlindClips, recordEarAnswer } from "../src/ear-trainer";
import {
  buildCustomChordReharm,
  computeCloseVoiceTriads,
  computeShellVoicings,
  computeVoiceLedProgression,
  getJamTargetPitchClasses,
  parseChordPitches,
  suggestChordReharmonizations,
  suggestProgressionUpgrades,
} from "../src/theory-coaches";
import { checkGithubReleaseUpdate, compareSemver, pickWindowsRelease, resolveDesktopUpdate } from "../src/update-check";
import { confirmedDeckKey, deckLoopFromDrag } from "../src/real-song-deck";
import { checkLessonQuiz, gradeLessonPick, lessonQuizWindow, lessonView, normalizeScaleId, theoryLessons } from "../src/theory-lessons";
import { guitarTunings } from "../src/tunings";
import { androidLearningFretWindow } from "../src/platform/android-fretboard";
import { analyzeSongHarmony, chordDegreeName, commonChordPalette, isBarreChord, transposeChordName } from "../src/harmony";
import QRCode from "qrcode";
import { exportScoreMidi, exportTabMidi } from "../src/midi-export";
import { decodeShareInput, embedScoreInPng, encodeShareToken, encodeStealthMessage, extractScoreFromPng, looksLikeShareInput, prepareShare, writeShareClipboard } from "../src/share-code";
import { chatQrOptions, decodeQrFromRgba, MAX_QR_TOKEN_LENGTH } from "../src/share-card";
import { drawScore, editableScoreLayout, hitTestScore, layoutScore, nextScorePageSlot, nextScoreSlot, scoreEditRows, scoreOverviewTargets, scorePageForLine, scorePageForTabPosition, tabPreviewBoxes, type Score } from "../src/score";
import { hitTabStaff, layoutTabRows, tabColumnOffset, tabRhythmGroups, tabRhythmMarks, type TabSection } from "../src/tab";
import { fitAiVocalPhrases, planWrittenLyricsCompaction } from "../src/ai-lyrics";
import { parseAiPinnedShapeId, parseAiScore, scorePrompt } from "../src/ai-score";
import { detectBarres, drawChordDiagram, mergeCustomVoicings, paletteKeyName, parsePaletteFrets, pinnedVoicing, selectedVoicing } from "../src/chord-diagram";

// A reference result or an unconfirmed manual preview cannot supply a new score's key.
assert.equal(confirmedDeckKey({}), undefined);
assert.equal(confirmedDeckKey({ root: 0, minor: false }, { root: 9, minor: true }), undefined);
assert.equal(confirmedDeckKey({ root: 12, minor: true }), undefined);
assert.deepEqual(confirmedDeckKey({ root: 0, minor: false }), { root: 0, minor: false });
assert.deepEqual(confirmedDeckKey({ root: 9, minor: true }), { root: 9, minor: true });
assert.deepEqual(deckLoopFromDrag(7, 2, 10), { a: 2, b: 7 });

const std = [40, 45, 50, 55, 59, 64];
assert.deepEqual(cagedPositionBands("C:0")?.[0], [0, 3]);
assert.deepEqual(cagedPositionBands("C:12")?.[0], [12, 15]);
assert.equal(cagedPositionBands("ALL"), undefined);
// Spider drills train each finger permutation in both directions on every string.
for (const [id, frets] of [["u1_spider_1234", [5, 6, 7, 8]], ["u1_spider_1324", [5, 7, 6, 8]]] as const) {
  const preset = drillPresets.find((p) => p.id === id)!;
  const steps = generateDrill(preset, 0, std);
  assert.equal(steps.length, 48, id + ": all six strings play four notes in each direction");
  const ascending = std.flatMap((midi, string) => frets.map((fret) => ({ string, fret, midi: midi + fret })));
  assert.deepEqual(steps.flatMap((s) => s.notes), [...ascending, ...ascending.slice().reverse()]);
  const bars = drillScore(preset, 0, std, preset.bpm, steps).TabSections![0].Bars;
  assert.deepEqual(bars.map((bar) => bar.Notes.length), [16, 16, 16]);
  assert.deepEqual(bars[1].Notes.slice(8, 12).map((note) => [note.StringIndex, note.Fret]),
    frets.slice().reverse().map((fret) => [0, String(fret)]));
  const moved = generateDrill(preset, 0, std, "", undefined, { fixedWindowStartFret: 7 });
  assert.deepEqual(moved.slice(24, 28).map((s) => s.notes[0].fret), frets.slice().reverse().map((fret) => fret + 2));
}
const spider = drillPresets.find((preset) => preset.id === "u1_spider_1324")!;
const firstSpiderNotes = (id: string, window?: readonly [number, number]) =>
  generateDrill({ ...spider, position: defaultDrillPosition }, 0, std, id, window).slice(0, 4).map((step) => step.notes[0].fret);
assert.deepEqual(firstSpiderNotes(""), [5, 7, 6, 8]);
assert.deepEqual(firstSpiderNotes("C:0", [0, 3]), [0, 2, 1, 3]);
assert.deepEqual(firstSpiderNotes("E:0", [7, 10]), [7, 9, 8, 10]);
assert.deepEqual(generateDrill(spider, 0, std, "E:0", [7, 10]).slice(0, 4).map((step) => step.notes[0].fret), [5, 7, 6, 8]);
assert.deepEqual([NaN, 29, 241, 36.5, 120].map((value) => normalizeDrillBpm(value, 84)), [84, 30, 240, 37, 120]);
assert.equal(metronomeBeatIndex(250, 120, 6), 1);
assert.equal(metronomeBeatIndex(1500, 120, 6), 0);
assert.equal(metronomeBeatIndex(250, 120, 4), 0);
assert.equal(metronomeBeatIndex(500, 120, 4), 1);
assert.equal(metronomeBeatIndex(750, 80, 4), 1);
assert.equal(metronomeBeatIndex(750, 160, 4), 2);
assert.equal(drillElapsedSeconds(20, undefined), 0);
assert.equal(drillElapsedSeconds(3.99, 4, 184), 0);
assert.equal(drillElapsedSeconds(11.5, 4, 184), 7.5);
assert.equal(drillElapsedSeconds(188.5, 4, 184), 180);
const results: Record<string, number> = { transportTimingChecks: 11 };
const gpScore = importer.ScoreLoader.loadAlphaTex(String.raw`\title "Guitar Pro 导入回归"
.
:4 3.2 5.2 7.2 8.2 | 5.2 6.2 7.2 8.2`);
const gpStaff = gpScore.tracks[0].staves[0];
gpScore.masterBars[0].isRepeatStart = true;
gpScore.masterBars[1].repeatCount = 2;
const gpBinary = new exporter.Gp7Exporter().export(gpScore);
const gpRoundtrip = loadGuitarPro(Uint8Array.from(gpBinary).buffer, "test.gp");
const gpImported = JSON.parse(new TextDecoder().decode(convertGuitarPro(gpRoundtrip, gpRoundtrip.tracks[0]).bytes)) as Score;
assert.equal(gpImported.Title, "Guitar Pro 导入回归");
assert.equal(gpImported.TabSections[0].Bars.length, 2);
assert.equal(gpImported.TabSections[0].Bars[0].RepeatStart, true);
assert.equal(gpImported.TabSections[0].Bars[1].RepeatEnd, true);
const gpBeats = gpStaff.bars[0].voices[0].beats;
gpBeats[0].graceType = model.GraceType.BeforeBeat;
gpBeats[1].tap = true;
const gpGrace = JSON.parse(new TextDecoder().decode(convertGuitarPro({ score: gpScore, tracks: [gpStaff], name: "test.gp" }, gpStaff).bytes)) as Score;
const grace = gpGrace.TabSections[0].Bars[0].Notes.find((note) => note.Fret === "5");
assert.equal(grace?.GraceFret, "3");
assert.equal(grace?.Technique, "Tap");
gpScore.masterBars[1].alternateEndings = 3;
const gpVolta = JSON.parse(new TextDecoder().decode(convertGuitarPro({ score: gpScore, tracks: [gpStaff], name: "test.gp" }, gpStaff).bytes)) as Score;
assert.equal(gpVolta.TabSections[0].Bars[1].AlternateEndingMask, 3);
const jumpScore = importer.ScoreLoader.loadAlphaTex(". :4 3.2 | 4.2 | 5.2 | 6.2");
jumpScore.masterBars[1].addDirection(model.Direction.TargetFine);
jumpScore.masterBars[3].addDirection(model.Direction.JumpDaCapoAlFine);
const jumpStaff = jumpScore.tracks[0].staves[0];
const jumpImported = JSON.parse(new TextDecoder().decode(convertGuitarPro({ score: jumpScore, tracks: [jumpStaff], name: "jump.gp" }, jumpStaff).bytes)) as Score;
assert.deepEqual(jumpImported.TabSections[0].GpPlaybackOrder, [0, 1, 2, 3, 0, 1]);
assert.equal(legacyGpEncoding(["º£À«Ìì¿Õ", "Ö÷Òô¼ªËû"]), "gb18030");
assert.equal(legacyGpEncoding(["°×èëÁÖ¶À×à", "Track 1"]), "gb18030");
assert.equal(legacyGpEncoding(["François", "Mélodie", "café"]), undefined);
assert.equal(legacyGpEncoding(["Sultans of Swing", "Lead"]), undefined);
const encodedUtf8 = new TextDecoder("windows-1252").decode(new TextEncoder().encode("汉字"));
assert.equal(legacyGpEncoding([encodedUtf8]), "utf-8");
const overflowGp = importer.ScoreLoader.loadAlphaTex('. :4 3.2 4.2 5.2 6.2');
const overflowStaff = overflowGp.tracks[0].staves[0];
overflowStaff.track.name = "测试失真吉他";
overflowStaff.bars[0].voices[0].beats[2].displayStart = 3900;
overflowStaff.bars[0].voices[0].beats[3].displayStart = 4800;
assert.throws(() => convertGuitarPro({score:overflowGp, tracks:[overflowStaff], name:"overflow.gp"}, overflowStaff),
  /测试失真吉他.*第 1 小节（4\/4）.*超出小节的拍号时长/);
results.guitarProChecks = 14;
assert.deepEqual(paperPopupPosition({ top: 350, bottom: 375, left: 310 }, { width: 360, height: 400 }, 280), {
  above: true, x: 60, y: 55, maxHeight: 337,
});
assert.deepEqual(paperPopupPosition({ top: -8, bottom: 16, left: -4 }, { width: 360, height: 400 }, 280), {
  above: false, x: 8, y: 21, maxHeight: 371,
});
const narrowPaper = { left: 100, right: 350, top: 0, bottom: 500 };
const hiddenChord = { left: 72, right: 100, top: 220, bottom: 240 };
assert.equal(visiblePaperAnchor(hiddenChord, narrowPaper), undefined);
assert.equal(visiblePaperAnchor({ ...hiddenChord, left: 350, right: 370 }, narrowPaper), undefined);
const partlyVisibleChord = visiblePaperAnchor({ ...hiddenChord, right: 107 }, narrowPaper);
assert.deepEqual(partlyVisibleChord, { left: 100, right: 107, top: 220, bottom: 240 });
assert.equal(visiblePaperAnchor(partlyVisibleChord!, { ...narrowPaper, top: 240 }), undefined);
for (const rate of [44100, 48000]) {
  const normal = woodblockSamples(rate, false);
  const accent = woodblockSamples(rate, true);
  const energy = (pcm: Float32Array) => pcm.reduce((sum, v) => sum + v * v, 0);
  for (const pcm of [normal, accent]) {
    assert.equal(pcm.length, Math.floor(rate * 0.048));
    assert.ok(pcm[0] === 0 && pcm.at(-1) === 0);
    assert.ok(pcm.every(v => Number.isFinite(v) && Math.abs(v) <= 1));
    assert.ok(energy(pcm.slice(pcm.length / 2)) < energy(pcm) * 0.03);
  }
  assert.ok(energy(accent) > energy(normal));
}
const directStart = drillStartTimes(2, 76, false);
assert.equal(directStart.origin, directStart.firstNote, "direct start schedules the first note in the initial audio buffer");
assert.ok(directStart.firstNote - 2 < 0.03);
const countInStart = drillStartTimes(2, 76, true);
assert.deepEqual(directStart.countBeats, []);
assert.equal(countInStart.countBeats.length, 4);
countInStart.countBeats.forEach((time, beat) => assert.ok(Math.abs(time - countInStart.origin - beat * 60 / 76) < 1e-8));
assert.ok(Math.abs(countInStart.firstNote - countInStart.countBeats[3] - 60 / 76) < 1e-8);
const audiblePosition = audibleAudioTime(1.25, 1010, { contextTime: 1.10, performanceTime: 1000 }, .02, .10);
assert.ok(Math.abs(audiblePosition - 1.11) < 1e-8, "the cursor follows speaker time, not the clock that schedules audio");
assert.ok(Math.abs(audibleAudioTime(1.25, 1010, { contextTime: 0, performanceTime: 0 }, .02, .10) - 1.13) < 1e-8);
assert.ok(Math.abs(audibleAudioTime(1.25, 5000, { contextTime: .25, performanceTime: 1000 }, .02, .10) - 1.13) < 1e-8);
assert.equal(audibleAudioTime(1.25, 1300, { contextTime: 1.24, performanceTime: 1000 }, .02, .10), 1.25);
assert.equal(audibleAudioTime(.01, 1000, undefined, .02, .10), 0);
const customFrets = parsePaletteFrets("x 3 2 0 3 3");
assert.deepEqual(customFrets, [null, 3, 2, 0, 3, 3]);
assert.throws(() => parsePaletteFrets("x x x x x 37"));
const customPalette = [{ key: "C", name: "Cadd9", frets: customFrets }];
assert.deepEqual(selectedVoicing(mergeCustomVoicings({}, ["Cadd9"], customPalette, "G").Cadd9, "custom:C:Cadd9")?.frets, customFrets);

const denseTab: TabSection = { ColumnsPerBar: 32, Bars: Array.from({ length: 10 }, (_, bar) => ({
  ColumnCount: 32,
  Notes: Array.from({ length: bar % 2 ? 13 : 10 }, (_, note) => ({ Column: note * 2, StringIndex: note % 6, Fret: "12" })),
  ColumnMetas: [],
})) };
const tabRows = layoutTabRows(denseTab, 44, 752);
assert.ok(tabRows.length <= 4, "dense TAB should group multiple measures on each line");
assert.deepEqual(tabRows.flatMap((row) => row.boxes.map((box) => box.bar)), Array.from({ length: 10 }, (_, bar) => bar));
for (const row of tabRows) {
  const last = row.boxes.at(-1)!;
  assert.ok(Math.abs(last.left + last.width - 796) < .001);
  for (const box of row.boxes) {
    assert.ok(tabColumnOffset(box, 0.5) < tabColumnOffset(box, 1));
    assert.ok(tabColumnOffset(box, 1) - tabColumnOffset(box, 0) > tabColumnOffset(box, 2) - tabColumnOffset(box, 1));
  }
}
results.denseTabRows = tabRows.length;

const wrappedDense: TabSection = { ColumnsPerBar: 64, TimeSignature: "4/4", Bars: [{
  ColumnCount: 64, RepeatStart: true, RepeatEnd: true,
  Notes: Array.from({ length: 64 }, (_, column) => ({
    Column: column, StringIndex: 1, Fret: "12",
    ...(column % 16 === 0 ? { GraceFret: "10" } : {}),
    ...(column === 16 ? { LinkToNext: "Tie" } : {}),
  })),
  ColumnMetas: [],
}] };
const wrappedDenseRows = layoutTabRows(wrappedDense, 10, 356, true, 2);
const wrappedDenseBoxes = wrappedDenseRows.flatMap((row) => row.boxes);
assert.ok(wrappedDenseRows.length > 1 && wrappedDenseRows.every((row) => row.boxes.length === 1), "fragments do not look like different measures on the same row");
assert.equal(wrappedDenseBoxes[0].end, 16, "prefer a beat boundary over a break after a tied note");
assert.equal(wrappedDenseBoxes.at(-1)?.end, 64);
for (const [i, row] of wrappedDenseRows.entries()) {
  const box = row.boxes[0];
  if (i) assert.equal(box.first, wrappedDenseBoxes[i - 1].end, "all columns survive wrapping");
  const rect = { left: 21, top: 50, width: 457.5, height: row.height * 1.25 };
  const displayX = (logical: number) => rect.left + logical * 1.25;
  const displayY = rect.top + (box.top + box.height * .6) * 1.25;
  for (const column of [box.first, box.end - 1]) {
    const x = box.left + tabColumnOffset(box, column + .5);
    assert.deepEqual(hitTabStaff(row.boxes, 366, row.height, rect, displayX(x), displayY), { bar: 0, column, string: 3 });
  }
  assert.equal(hitTabStaff(row.boxes, 366, row.height, rect, displayX(box.left + 1), displayY), null);
  assert.equal(hitTabStaff(row.boxes, 366, row.height, rect, displayX(box.left + box.width - 1), displayY), null);
}


// Keep drag targets on the same UTF-16 boundaries used by the Rust editor,
// including across wrapped lines, and keep editor affordances out of exports.
const paintedText: string[] = [];
let paintedNotes = 0;
const canvasContext = {
  measureText: (text: string) => ({ width: Array.from(text).length * 20 }),
  fillText: (text: string) => paintedText.push(text),
  fillRect() {},
  scale() {},
  save() {},
  restore() {},
  translate() {},
  beginPath() {},
  moveTo() {},
  lineTo() {},
  quadraticCurveTo() {},
  rect() {},
  clip() {},
  stroke() {},
  arc() { paintedNotes++; },
  fill() {},
};
const canvas = { getContext: () => canvasContext, setAttribute() {} } as unknown as HTMLCanvasElement;
const endings: TabSection = {
  ColumnsPerBar: 6, ShowRhythmStems: false,
  Bars: [
    { ColumnCount: 6, AlternateEnding: 1, Notes: [
      { Column: 0, StringIndex: 0, Fret: "12", Technique: "NaturalHarmonic" },
      { Column: 1, StringIndex: 0, Fret: "5", Technique: "GhostNote" },
      { Column: 2, StringIndex: 0, Fret: "99" },
    ], ColumnMetas: [
      { Column: 2, Duration: "Half", IsRest: true },
      { Column: 3, Duration: "Eighth", IsRest: false, TupletGroup: 3 },
      { Column: 5, Duration: "Eighth", IsRest: false, TupletGroup: 3, Strum: "Down", Accent: true, PalmMute: true, LetRing: true },
    ] },
    { ColumnCount: 6, AlternateEnding: 1, RepeatEnd: true, Notes: [], ColumnMetas: [] },
    { ColumnCount: 6, AlternateEnding: 2, Notes: [], ColumnMetas: [] },
  ],
};
const tabText: string[] = [];
const tabRects: [number, number][] = [];
const tabLines: [number, number][] = [];
const tabStrokes: string[] = [];
const tabCurves: [number, number][] = [];
const tabContext = {
  ...canvasContext,
  fillText: (value: string) => tabText.push(value),
  fillRect: (_x: number, _y: number, w: number, h: number) => tabRects.push([w, h]),
  lineTo: (x: number, y: number) => tabLines.push([x, y]),
  quadraticCurveTo: (_controlX: number, _controlY: number, x: number, y: number) => tabCurves.push([x, y]),
  arc() {}, rect() {}, clip() {},
  stroke() { tabStrokes.push(String(this.strokeStyle)); },
} as unknown as CanvasRenderingContext2D;
const endingRows = layoutTabRows(endings, 0, 752);
assert.equal(endingRows.length, 1);
endingRows[0].draw(tabContext, 0);
assert.equal(tabText.filter((text) => text === "1.").length, 1);
assert.ok(tabText.includes("2."));
assert.ok(tabText.includes("<12>") && tabText.includes("(5)") && !tabText.includes("99"));
assert.ok(tabText.includes("P.M.") && !tabText.includes("let ring"), "palm mute takes precedence over let ring in the same column");
assert.ok(tabStrokes.includes("#BA4B14"), "the accent is drawn above the staff even with hidden stems");
assert.ok(tabStrokes.includes("#18181B"), "the strum is drawn on the staff");
assert.deepEqual(tabRects.filter(([w, h]) => w === 6 && h === 3), [[6, 3]]);
assert.equal(tabText.filter((text) => text === "3").length, 3); // measure number and two separated groups
const closing = endingRows[0].boxes[1];
assert.ok(tabLines.some(([x, y]) => Math.abs(x - (closing.left + closing.width - 1)) < .001 && y === 47));
tabText.length = 0;
const narrowEndings = layoutTabRows(endings, 0, 150);
assert.ok(narrowEndings.length >= 3);
const nextEndingRow = narrowEndings.find((row) => row.boxes[0].bar === 1)!;
nextEndingRow.draw(tabContext, 0);
assert.ok(tabText.includes("1."), "a continued ending should be numbered on the next row");

const autoRhythm: TabSection = { TimeSignature: "6/8", ColumnsPerBar: 12, Bars: [
  { ColumnCount: 12, Notes: Array.from({length: 6}, (_, i) => ({Column: i * 2, StringIndex: 0, Fret: "5"})),
    ColumnMetas: [{Column: 8, IsRest: true}, {Column: 10, IsRest: false, Duration: "Sixteenth"}] },
  { ColumnCount: 8, TimeSignature: "4/4", PickupTicks: 960, Notes: [{Column: 0, StringIndex: 2, Fret: "8"}, {Column: 4, StringIndex: 3, Fret: "8"}],
    ColumnMetas: [] },
  { ColumnCount: 8, TimeSignature: "4/4", Notes: [{Column: 0, StringIndex: 2, Fret: "8"}], ColumnMetas: [] },
] };
assert.deepEqual(tabRhythmMarks(autoRhythm, autoRhythm.Bars[0]).map(mark => [mark.duration, mark.IsRest]),
  [[8, false], [8, false], [8, false], [8, false], [8, true], [16, false]]);
assert.deepEqual(tabRhythmGroups(autoRhythm, autoRhythm.Bars[0]).map(mark => mark.group), ["b0","b0","b0","b1","b1","b1"]);
assert.deepEqual(tabRhythmMarks(autoRhythm, autoRhythm.Bars[1]).map(mark => mark.duration), [8, 8]);
assert.equal(tabRhythmMarks(autoRhythm, autoRhythm.Bars[2])[0].duration, 1);
const [autoRow] = layoutTabRows(autoRhythm, 0, 752);
assert.ok(tabColumnOffset(autoRow.boxes[1], 0) > tabColumnOffset(autoRow.boxes[2], 0), "only a changing meter reserves room inside the measure");
tabText.length = 0;
tabRects.length = 0;
autoRow.draw(tabContext, 0);
assert.ok(tabText.includes("6") && tabText.includes("8") && tabText.filter(value => value === "4").length === 2);
assert.ok(tabRects.some(([w, h]) => w > 8 && h === 1.9), "notes without explicit timing draw beams");

const tiedSection: TabSection = {
  ColumnsPerBar: 8,
  Bars: [
    { ColumnCount: 8, Notes: [
      { Column: 6, StringIndex: 1, Fret: "7", LinkToNext: "Tie" },
      { Column: 7, StringIndex: 2, Fret: "9", LinkToNext: "Slide" },
      { Column: 7, StringIndex: 4, Fret: "2", LinkToNext: "HammerOn" },
    ], ColumnMetas: [] },
    { ColumnCount: 8, Notes: [
      { Column: 0, StringIndex: 1, Fret: "7" },
      { Column: 1, StringIndex: 2, Fret: "5" },
    ], ColumnMetas: [{ Column: 0, Duration: "Quarter", IsRest: false }] },
  ],
};
tabCurves.length = 0;
tabText.length = 0;
const wrappedLinks = layoutTabRows(tiedSection, 0, 155);
assert.equal(wrappedLinks.length, 2);
wrappedLinks[0].draw(tabContext, 0);
assert.equal(tabCurves.length, 1, "the outgoing tie is an arc, but the outgoing slide stays diagonal");
assert.ok(tabCurves.every(([x]) => x === 154));
assert.ok(tabText.includes("S›") && !tabText.includes("H›"));
tabCurves.length = 0;
tabLines.length = 0;
wrappedLinks[1].draw(tabContext, 0);
const target = wrappedLinks[1].boxes[0];
assert.deepEqual(tabCurves.map(([x]) => x), [target.left + tabColumnOffset(target, .5) - 4.5]);
assert.ok(tabText.includes("›S"), "the slide also has an incoming continuation in the ordinary score");
assert.ok(!tabLines.some(([x, y]) => Math.abs(x - (target.left + tabColumnOffset(target, .5))) < .001 && y === target.top + target.height + 15),
  "a pure tied continuation has no new rhythm stem");
tabCurves.length = 0;
tabText.length = 0;
layoutTabRows(tiedSection, 0, 752)[0].draw(tabContext, 0);
assert.equal(tabCurves.length, 1, "same-row ties use a single curve while slides use a diagonal line");
assert.ok(tabText.includes("S") && !tabText.includes("连"));

const brokenLinks: TabSection = { ColumnsPerBar: 8, Bars: [{
  ColumnCount: 8, Notes: [
    { Column: 0, StringIndex: 0, Fret: "3", LinkToNext: "Tie" },
    { Column: 2, StringIndex: 0, Fret: "5" },
    { Column: 0, StringIndex: 1, Fret: "2", LinkToNext: "HammerOn" },
    { Column: 1, StringIndex: 1, Fret: "x" },
    { Column: 2, StringIndex: 1, Fret: "4" },
    { Column: 2, StringIndex: 2, Fret: "4", LinkToNext: "PullOff" },
    { Column: 4, StringIndex: 2, Fret: "2" },
    { Column: 4, StringIndex: 3, Fret: "4", LinkToNext: "HammerOn" },
    { Column: 6, StringIndex: 3, Fret: "6" },
  ], ColumnMetas: [{ Column: 3, IsRest: true }, { Column: 5, IsRest: false, Strum: "Mute" }],
}] };
tabCurves.length = 0;
tabText.length = 0;
const [brokenRow] = layoutTabRows(brokenLinks, 0, 380);
brokenRow.draw(tabContext, 0);
assert.equal(tabCurves.length, 0, "a different pitch, dead string, rest or muted stroke interrupts its link");
assert.ok(!tabText.includes("P") && !tabText.includes("H"));
const branchedEnds: TabSection = { ColumnsPerBar: 8, Bars: [
  { ColumnCount: 8, AlternateEnding: 1, RepeatEnd: true, Notes: [{Column: 7, StringIndex: 3, Fret: "3", LinkToNext: "Tie"}], ColumnMetas: [] },
  { ColumnCount: 8, AlternateEnding: 2, Notes: [{Column: 0, StringIndex: 3, Fret: "3"}], ColumnMetas: [] },
] };
layoutTabRows(branchedEnds, 0, 390)[0].draw(tabContext, 0);
assert.equal(tabCurves.length, 0, "mutually exclusive alternate endings are not glued together");

const continuation: TabSection = { ColumnsPerBar: 8, Bars: [
  { ColumnCount: 8, Notes: [{ Column: 6, StringIndex: 0, Fret: "3", LinkToNext: "HammerOn" },
    { Column: 7, StringIndex: 1, Fret: "5", LinkToNext: "PullOff" }], ColumnMetas: [] },
  { ColumnCount: 8, Notes: [{ Column: 0, StringIndex: 0, Fret: "5" },
    { Column: 1, StringIndex: 1, Fret: "3" }], ColumnMetas: [] },
] };
for (const editor of [false, true]) {
  const rows = layoutTabRows(continuation, 0, 145, editor);
  assert.equal(rows.length, 2);
  tabText.length = 0;
  rows[0].draw(tabContext, 0);
  assert.ok(tabText.includes("H›") && tabText.includes("P›"));
  tabText.length = 0;
  rows[1].draw(tabContext, 0);
  assert.ok(tabText.includes("›H") && tabText.includes("›P"));
}

const expressionTab: TabSection = { ColumnsPerBar: 12, Bars: [{
  ColumnCount: 12, Notes: [
    { Column: 1, StringIndex: 1, Fret: "12", GraceFret: "10", GraceLink: "HammerOn" },
    { Column: 3, StringIndex: 2, Fret: "9", Technique: "BendHalfRelease" },
    { Column: 5, StringIndex: 1, Fret: "10", BendCurve: [{ Position: 0, Semitones: 2 }, { Position: 1, Semitones: 0 }] },
    { Column: 7, StringIndex: 1, Fret: "8", Technique: "WideVibrato" },
  ], ColumnMetas: [{ Column: 10, Duration: "Half", IsRest: true }],
}] };
tabText.length = 0;
tabLines.length = 0;
tabCurves.length = 0;
const compactTab: TabSection = { ColumnsPerBar: 8, Bars: Array.from({ length: 4 }, () => ({
  Notes: [{ Column: 0, StringIndex: 0, Fret: "9", Technique: "Vibrato" }], ColumnMetas: [],
})) };
const compactRows = layoutTabRows(compactTab, 0, 752, false, 1);
assert.equal(compactRows.length, 4);
assert.ok(compactRows[1].height < 110 && compactRows[1].height >= 100, "vibrato leaves room for the mark without a full bend lane");
assert.ok(compactRows[0].height > compactRows[1].height, "only the first row reserves a section title");
const [expressionRow] = layoutTabRows(expressionTab, 0, 752);
assert.ok(expressionRow.height > autoRow.height && endingRows[0].height > autoRow.height, "both pitch and column expression reserve dedicated space");
expressionRow.draw(tabContext, 0);
assert.ok(tabText.includes("h") && tabText.includes("½") && tabText.includes("pb Full"));
assert.ok(tabCurves.length === 1 && !tabText.includes("宽揉弦"));
const expressionBox = expressionRow.boxes[0];
const stackedBends: TabSection = { ColumnsPerBar: 16, Bars: [{ ColumnCount: 16, Notes: [
  { Column: 4, StringIndex: 1, Fret: "11", Technique: "BendHalf" },
  { Column: 4, StringIndex: 2, Fret: "13", Technique: "BendFull" },
], ColumnMetas: [] }] };
const [stackedRow] = layoutTabRows(stackedBends, 0, 390);
const [singleBendRow] = layoutTabRows({ ...stackedBends, Bars: [{ ...stackedBends.Bars[0], Notes: stackedBends.Bars[0].Notes.slice(0, 1) }] }, 0, 390);
const bendLabels: [string, number][] = [];
stackedRow.draw({ ...tabContext, fillText: (text: string, _x: number, y: number) => bendLabels.push([text, y]) }, 0);
assert.ok(stackedRow.height > singleBendRow.height);
assert.equal(bendLabels.filter(([text]) => text.endsWith("弦")).length, 2);
assert.notEqual(bendLabels.find(([text]) => text.startsWith("½"))?.[1], bendLabels.find(([text]) => text.startsWith("Full"))?.[1]);

const waveY = expressionBox.top - 7;
const wavePoints = tabLines.filter(([, y]) => Math.abs(Math.abs(y - waveY) - 2.4) < .001);
assert.ok(wavePoints.length >= 2 && wavePoints.every(([x]) => x < expressionBox.left + tabColumnOffset(expressionBox, 10.5)));

const compactedLyrics = planWrittenLyricsCompaction({
  Title: "合句", TabSections: [], Lines: [
    { Text: "夜  很 长", AltLyrics: [], Chords: [] },
    { Text: "天亮", AltLyrics: [], Chords: [] },
    { Text: "新段", PartTitle: "副歌", AltLyrics: [], Chords: [] },
  ],
}, canvas);
assert.deepEqual(compactedLyrics.joins, [{ index: 0, separator: " " }]);
assert.equal(compactedLyrics.rows[0].text, "夜 很 长");
const wrappedText = "字".repeat(37) + "😀后";
const composed: Score = {
  Title: "写谱验证", TabSections: [],
  Lines: [
    { Text: wrappedText, AltLyrics: ["叠行"], Chords: [{ Name: "Am", Position: 39, BeforeChar: false }] },
    { Text: "", AltLyrics: [], Chords: [] },
  ],
};
if (process.env.STRINGNOTE_LAYOUT_BENCH === "1") {
  const large = { ...composed, Lines: Array.from({ length: 1000 }, (_, i) => ({
    Text: `合成歌词第${i}行`, AltLyrics: [], Chords: [{ Name: "Am", Position: 1, BeforeChar: false }],
  })) };
  let calls = 0;
  const probe = { getContext: () => ({ ...canvasContext, measureText(text: string) {
    calls++;
    return canvasContext.measureText(text);
  } }) } as unknown as HTMLCanvasElement;
  const start = performance.now();
  for (let i = 0; i < 20; i++) layoutScore(probe, large);
  console.log("LAYOUT_BENCH", { ms: performance.now() - start, calls });
}
// Prefix advances include kerning. Surrogate pairs occupy one glyph but two UTF-16 offsets.
{
  const measured: string[] = [];
  const probe = { getContext: () => ({ ...canvasContext, measureText(text: string) {
    measured.push(text);
    return { width: Array.from(text).length * 20 - (text.startsWith("AV") ? 3 : 0) };
  } }) } as unknown as HTMLCanvasElement;
  const layout = layoutScore(probe, { Title: "Test", TabSections: [],
    Lines: [{ Text: "AV😀尾", Chords: [], AltLyrics: [] }] });
  const slots = scoreEditRows(layout)[0].slots;
  assert.deepEqual(slots.map(slot => slot.position), [0, 1, 2, 4, 5]);
  assert.equal(Math.round(slots[1].width * layout.paperWidth / 100), 17);
  assert.equal(measured.filter(text => text === "AV").length, 1);
}
const scoreLayout = layoutScore(canvas, composed);
const editRows = scoreEditRows(scoreLayout);
assert.equal(scoreEditRows(scoreLayout)[0].slots, editRows[0].slots, "unchanged lyric slots reuse horizontal hit geometry");
const wider = scoreEditRows({ ...scoreLayout, paperWidth: scoreLayout.paperWidth * 2 });
assert.equal(wider[0].slots[0].width, editRows[0].slots[0].width / 2, "paper width invalidates slot projection");
const alternateEditRows = scoreEditRows(scoreLayout, undefined, true).filter((row) => row.verse !== 0);
assert.deepEqual(alternateEditRows.map(({ line, verse }) => [line, verse]), [[0, 1]]);
assert.ok(alternateEditRows[0].lyricTop > editRows[0].lyricTop && alternateEditRows[0].lyricTop < editRows[1].lyricTop,
  "stacked verse 2 band stays interleaved directly beneath band 0");
assert.ok(editRows[1].slots.some((slot) => slot.position === 39));
assert.ok(editRows[1].chords.length === 1);
assert.deepEqual(editRows[2].slots.map((slot) => slot.position), [0]);
assert.deepEqual(scoreEditRows(scoreLayout, 0).map((row) => row.slots), editRows.map((row) => row.slots));
drawScore(canvas, scoreLayout, 0);
assert.ok(paintedText.includes("Am") && paintedText.includes("叠") && paintedText.includes("行") && paintedText.includes("1") && paintedText.includes("2"));

// Regression: long multi-band stacked chorus (e.g. 《我不难过》) must interleave verse 2 per band,
// align glyphs to the same half-cell columns as verse 1, and leave clearance before the next PartTitle.
const longStackedScore: Score = {
  Title: "长叠行验证", TabSections: [],
  Lines: [
    {
      Text: "我不难过 这不算什么 只是为什么眼泪会流我也不懂 就让我走 让我开始享受自由 回忆很多 你的影子也会充满我生活   我并不懦弱你比谁都懂 虽然寂寞 这会是我 最后的宽容",
      AltLyrics: ["                    只是为什么眼泪会流我也不懂 不要再说 或许这是最好的结果 现在分手 总好过你不爱我一拖再拖   松开你的手离开你左右 我向前走 这会是我 真正的宽容"],
      Chords: [
        { Name: "A7", Position: 3, BeforeChar: false },
        { Name: "Cm", Position: 15, BeforeChar: false },
        { Name: "G", Position: 26, BeforeChar: false },
        { Name: "Bm", Position: 34, BeforeChar: false },
        { Name: "Dm", Position: 40, BeforeChar: false },
        { Name: "E", Position: 44, BeforeChar: false },
        { Name: "Am", Position: 48, BeforeChar: false },
        { Name: "G", Position: 82, BeforeChar: false },
      ],
    },
    { PartTitle: "桥段", Text: "宽容 Ah 抱紧我 再抱紧我", AltLyrics: [], Chords: [{ Name: "G", Position: 0, BeforeChar: false }] },
  ],
};
const longStackedLayout = layoutScore(canvas, longStackedScore);
const longStackedAllRows = scoreEditRows(longStackedLayout, undefined, true);
const line0Main = longStackedAllRows.filter((row) => row.line === 0 && row.verse === 0);
const line0Alt = longStackedAllRows.filter((row) => row.line === 0 && row.verse === 1);
const line1Main = longStackedAllRows.filter((row) => row.line === 1 && row.verse === 0);
assert.ok(line0Main.length >= 2 && line0Alt.length >= 2, "long stacked line wraps into multiple interleaved bands");
assert.ok(line0Alt[0].lyricTop > line0Main[0].lyricTop && line0Alt[0].lyricTop < line0Main[1].lyricTop,
  "first alt band renders between first and second main bands");
assert.ok(line1Main[0].top > line0Alt[line0Alt.length - 1].lyricTop,
  "following PartTitle section clears the final stacked verse without overlap");
const headerScore = { ...composed, OriginalKey: "Eb", SelectedKey: "Cm", Capo: "3", Bpm: 104 };
const columnScore: Score = { ...composed, Lines: Array.from({ length: 4 }, (_, n) =>
  ({ Text: `第${n + 1}句`, AltLyrics: [], Chords: [] })) };
for (const columnMode of [0, 1, 2]) {
  const layout = layoutScore(canvas, columnScore, { mode: "name", overview: false, voicings: {}, columnMode });
  const preview = editableScoreLayout(layout);
  const rows = scoreEditRows(preview);
  const printed = scoreEditRows(layout, 0);
  assert.deepEqual(rows.map((row) => row.line), [0, 1, 2, 3]);
  assert.deepEqual(rows.map((row) => row.slots), printed.map((row) => row.slots));
  assert.equal(scorePageForLine(layout, 3), 0);
  for (const row of rows) {
    const slot = row.slots[0];
    assert.deepEqual(hitTestScore(preview, (row.lyricTop + 1) / 100, undefined, (slot.x + slot.width / 2) / 100),
      { kind: "line", lineIndex: row.line });
  }
  if (columnMode === 0) assert.equal(new Set(rows.map((row) => row.lyricTop)).size, 1);
  if (columnMode === 1) assert.equal(new Set(rows.map((row) => row.lyricTop)).size, 4);
  if (columnMode === 2) {
    assert.equal(rows[0].lyricTop, rows[2].lyricTop);
    assert.ok(rows[2].left > rows[0].left);
  }
  drawScore(canvas, layout);
  drawScore(canvas, layout, 0);
}
const splitWithTab = layoutScore(canvas, {
  ...columnScore,
  TabSections: [{ ...denseTab, Kind: "Interlude", InsertAfterLineIndex: 1 }],
}, { mode: "name", overview: false, voicings: {}, columnMode: 2 });
const rowsAroundTab = scoreEditRows(splitWithTab);
assert.ok(rowsAroundTab[2].lyricTop > rowsAroundTab[1].lyricTop);
assert.deepEqual(rowsAroundTab.map((row) => row.line), [0, 1, 2, 3]);
const pagedTab = layoutScore(canvas, {
  ...composed,
  TabSections: [{ ...denseTab, Bars: Array.from({ length: 72 }, () => denseTab.Bars[0]) }],
});
const occupiedTabPages = pagedTab.pages.map((_, page) => tabPreviewBoxes(pagedTab, 0, page))
  .filter((boxes) => boxes.length > 0);
assert.ok(occupiedTabPages.length > 1);
for (const [page] of pagedTab.pages.entries()) {
  for (const box of tabPreviewBoxes(pagedTab, 0, page)) {
    assert.equal(scorePageForTabPosition(pagedTab, 0, box.bar, box.first), page);
    assert.equal(scorePageForTabPosition(pagedTab, 0, box.bar, box.end - 1), page);
  }
}
assert.equal(scorePageForTabPosition(pagedTab, 0, 72, 0), -1);
const hiddenTab = layoutScore(canvas, { ...composed, TabSections: [denseTab], ShowTabSections: false });
assert.deepEqual(tabPreviewBoxes(editableScoreLayout(hiddenTab), 0), []);
assert.equal(scorePageForTabPosition(hiddenTab, 0, 0, 0), -1);
const printHeader = layoutScore(canvas, headerScore);
const editHeader = editableScoreLayout(printHeader);
assert.equal(editHeader.pages, printHeader.pages);
paintedText.length = 0;
drawScore(canvas, editHeader);
assert.ok(!paintedText.includes(composed.Title));
paintedText.length = 0;
drawScore(canvas, printHeader);
assert.ok(paintedText.includes(composed.Title));
assert.ok(paintedText.some((text) => text.includes("原调 Eb") && text.includes("1 = Cm") && text.includes("变调夹 3 品") && text.includes("BPM 104")));
const foldedScore: Score = {
  ...composed,
  Lines: [
    { Text: "一起唱", PartTitle: "副歌", AltLyrics: [], Chords: [] },
    { Text: "→ 反复 [副歌]", IsReferenceLine: true, AltLyrics: [], Chords: [] },
  ],
};
const foldedLayout = layoutScore(canvas, foldedScore);
for (const page of [undefined, 0]) {
  paintedText.length = 0;
  drawScore(canvas, foldedLayout, page);
  assert.ok(paintedText.includes("→ 反复 [副歌]"));
}
const repeated: Score = {
  ...composed,
  Lines: [
    { Text: "夜  风", AltLyrics: [], Chords: [{ Name: "Am", Position: 0, BeforeChar: false, ShapeId: "open" }] },
    { Text: "晴天", AltLyrics: [], Chords: [{ Name: "Am", Position: 1, BeforeChar: false, ShapeId: "open" }] },
  ],
};
const open = { id: "open", frets: [null, 0, 2, 2, 1, 0], fingers: [0, 0, 2, 3, 1, 0] };
const voicings = { Am: [{ id: "barre", frets: [5, 7, 7, 5, 5, 5], fingers: [1, 3, 4, 1, 1, 1] }, open] };
const first = layoutScore(canvas, repeated, { voicings, mode: "first-diagram", overview: true });
assert.equal(scoreOverviewTargets(first).length, 1);
const firstRows = scoreEditRows(first);
assert.deepEqual(firstRows.map((row) => row.chords.length), [2, 1]);
assert.deepEqual(nextScoreSlot(firstRows, repeated, 0, 0, "Tab", false), { row: 0, slot: 3 });
assert.deepEqual(nextScoreSlot(firstRows, repeated, 0, 3, "Tab", false), { row: 1, slot: 0 });
assert.deepEqual(nextScoreSlot(firstRows, repeated, 1, 0, "Tab", true), { row: 0, slot: 3 });
assert.deepEqual(nextScoreSlot(firstRows, repeated, 0, 1, "ArrowDown", false), { row: 1, slot: 1 });
drawScore(canvas, first, 0);
assert.equal(paintedNotes, 6, "export draws the selected fingering at the top and the first lyric occurrence");
const all = layoutScore(canvas, repeated, { voicings, mode: "diagram", overview: false });
assert.deepEqual(scoreEditRows(all).map((row) => row.chords.length), [2, 2]);
const crowded = layoutScore(canvas, {
  ...repeated,
  Lines: [{
    Text: "如果冷该怎么度过", AltLyrics: [],
    Chords: ["A", "B", "E"].map((Name, Position) => ({ Name, Position, BeforeChar: false })),
  }],
}, { voicings: { A: [open], B: [open], E: [open] }, mode: "diagram", overview: false });
for (const page of [undefined, 0]) {
  const [row] = scoreEditRows(crowded, page);
  const [firstDiagram, firstLabel, secondDiagram, secondLabel, thirdDiagram] = row.chords;
  assert.equal(firstLabel.top, secondLabel.top, "crowded diagram captions stay on the same row");
  assert.equal(firstDiagram.top, secondDiagram.top);
  assert.equal(secondDiagram.top, thirdDiagram.top);
  assert.ok(firstDiagram.x + firstDiagram.width < secondDiagram.x, "diagram hit boxes must not overlap");
  assert.ok(secondDiagram.x + secondDiagram.width < thirdDiagram.x);
  assert.ok(firstLabel.x >= firstDiagram.x && firstLabel.x < firstDiagram.x + firstDiagram.width);
  assert.ok(secondDiagram.top > secondLabel.top && secondDiagram.top + secondDiagram.height < row.lyricTop);
  assert.ok(row.slots[1].x - row.slots[0].x > row.slots[0].width, "glyph positions follow the expanded chord spacing");
}
assert.deepEqual(commonChordPalette("G"), ["G", "Am", "Bm", "C", "D", "Em",
  "D7", "Cmaj7", "Bm7", "Am7", "Em7", "Gadd9", "D/F#", "Gmaj7"]);
assert.deepEqual(commonChordPalette("Em"), commonChordPalette("G"));
const mixed = layoutScore(canvas, { ...repeated, Lines: [{
  Text: "有时想念也住在", AltLyrics: [],
  Chords: [
    { Name: "Am", Position: 0, BeforeChar: false },
    { Name: "G+食指", Position: 1, BeforeChar: true },
    { Name: "G7", Position: 2, BeforeChar: false },
  ],
}] }, { voicings: { Am: [open], G7: [open] }, mode: "diagram", overview: false });
const [mixedRow] = scoreEditRows(mixed);
assert.equal(mixedRow.chords[0].top, mixedRow.chords[3].top, "text-only chords do not add diagram tiers");
assert.ok(mixedRow.chords[2].top > mixedRow.chords[1].top, "text-only custom markers sit closer to lyrics");
const clusteredDegrees: Score = { ...repeated, SelectedKey: "E", Lines: [{
  Text: "自由 wo 这是我的温柔", AltLyrics: [],
  Chords: [
    { Name: "C#m", Position: 0, BeforeChar: true },
    { Name: "A", Position: 0, BeforeChar: false },
    { Name: "B", Position: 1, BeforeChar: false },
    { Name: "E", Position: 5, BeforeChar: false },
  ],
}] };
const degreeLayout = layoutScore(canvas, clusteredDegrees, { voicings: {}, mode: "degree", overview: false });
for (const page of [undefined, 0]) {
  const [degreeRow] = scoreEditRows(degreeLayout, page);
  assert.deepEqual(degreeRow.chords.map((item) => item.index), [0, 1, 2, 3]);
  for (const [i, marker] of degreeRow.chords.entries()) {
    if (i) {
      const previous = degreeRow.chords[i - 1];
      assert.ok(previous.x + previous.width < marker.x, "6m, 4, and 5 must not collide");
      assert.equal(marker.top, previous.top, "degree markers remain on one horizontal band");
    }
  }
  assert.equal(degreeRow.slots[0].position, 0);
  assert.equal(degreeRow.slots[1].position, 1);
}
const longFinalName: Score = { ...repeated, Lines: [{
  Text: "字".repeat(36) + "尾", AltLyrics: [],
  Chords: [{ Name: "F#m7b5/C#", Position: 36, BeforeChar: false }],
}] };
const longFinalLayout = layoutScore(canvas, longFinalName, { voicings: {}, mode: "name", overview: false });
for (const page of [undefined, 0]) {
  const edgeRows = scoreEditRows(longFinalLayout, page);
  assert.equal(edgeRows.length, 2, "a long final chord must not be clamped over earlier characters");
  assert.equal(edgeRows[0].chords.length, 0);
  assert.equal(edgeRows[1].slots[0].position, 36, "the anchored syllable wraps with its chord");
  assert.equal(edgeRows[1].chords[0].index, 0);
}
const twoVoicings: Score = {
  ...repeated,
  Lines: [
    { ...repeated.Lines[0], IsReferenceLine: true },
    repeated.Lines[0],
    ...Array.from({ length: 2 }, () => ({
      ...repeated.Lines[1], Chords: [{ ...repeated.Lines[1].Chords[0], ShapeId: "barre" }],
    })),
  ],
};
const twoVoicingLayout = layoutScore(canvas, twoVoicings, { voicings, mode: "first-diagram", overview: true });
assert.deepEqual(scoreEditRows(twoVoicingLayout).map((row) => row.chords.length), [1, 2, 2, 1]);
assert.deepEqual(scoreOverviewTargets(twoVoicingLayout).map((target) => target.line), [1, 2]);
const longScore = { ...repeated, Lines: Array.from({ length: 60 }, () => repeated.Lines[0]) };
const longLayout = layoutScore(canvas, longScore);
const lastOnFirstPage = scoreEditRows(longLayout, 0).at(-1)!;
assert.deepEqual(nextScorePageSlot(longLayout, longScore, 0, lastOnFirstPage, 3, "Tab", false),
  { page: 1, row: 0, slot: 0 });
const firstOnNextPage = scoreEditRows(longLayout, 1)[0];
assert.deepEqual(nextScorePageSlot(longLayout, longScore, 1, firstOnNextPage, 0, "Tab", true),
  { page: 0, row: scoreEditRows(longLayout, 0).length - 1, slot: 3 });
results.composeRows = editRows.length;

// 1. Theory scales, CAGED, 3NPS
assert.equal(Object.keys(scales).length, 20, "20 scales");
const cMajorCaged = cagedPositions(0, "major", std);
assert.ok(cMajorCaged.length >= 5, "CAGED positions in C major");
const cMajorA = cMajorCaged.find((position) => position.id === "A:0");
assert.deepEqual(cMajorA?.frets, [[3, 5], [2, 3, 5], [2, 3, 5], [2, 4, 5], [3, 5, 6], [3, 5]],
  "C major A shape includes 5th-string 2nd fret (7) and 2nd-string 6th fret (4)");
const cPentA = cagedPositions(0, "major_pent", std).find((position) => position.id === "A:0");
assert.deepEqual(cPentA?.frets, [[3, 5], [3, 5], [2, 5], [2, 5], [3, 5], [3, 5]],
  "C major pentatonic A shape remains 2 notes per string");
for (const scaleId of Object.keys(scales) as (keyof typeof scales)[]) {
  const allowed = new Set(scales[scaleId].intervals.map((step) => step % 12));
  for (let root = 0; root < 12; root++) {
    const allowedInKey = new Set([...allowed].map((step) => (root + step) % 12));
    for (const position of cagedPositions(root, scaleId, std)) {
      const midis = new Set(position.frets.flatMap((row, string) => row.map((fret) => std[string] + fret)));
      const lo = Math.min(...midis), hi = Math.max(...midis);
      for (let midi = lo; midi <= hi; midi++) {
        if (allowedInKey.has(midi % 12)) {
          assert.ok(midis.has(midi), `CAGED ${scaleId} root=${root} ${position.id} missing midi ${midi}`);
        }
      }
    }
  }
}
assert.equal(threeNotePositions(0, "major", std).length, 7, "7 3NPS positions in C major");
results.scales = Object.keys(scales).length;

// 2. 108 drill & Boss Lick presets (12 micro-Parts, 3 or 4 Boss Licks each) x 12 keys
assert.equal(drillPresets.length, 108, "108 drill & lick presets across 12 parts");
const partGroups = [...new Set(drillPresets.map((preset) => preset.group))];
assert.equal(partGroups.length, 12, "12 micro-Parts");
const bossLicks = drillPresets.filter((preset) => isLickPreset(preset));
assert.equal(bossLicks.length, 40, "36 catalog licks plus four performance studies");
for (const group of partGroups) {
  const items = drillPresets.filter((preset) => preset.group === group);
  const licks = items.filter((preset) => isLickPreset(preset));
  assert.ok(items.some((preset) => !isLickPreset(preset)), `Part ${group} has foundational drills`);
  assert.equal(licks.length, /^Part (2|3|8|11) ·/.test(group) ? 4 : 3, `Part ${group} has expected Boss Licks`);
  assert.ok(items.slice(-licks.length).every((preset) => isLickPreset(preset)), `Part ${group} ends with its Boss Licks`);
}
const studies = bossLicks.filter(p => ["LickAfterHours", "LickFarShore", "LickSideStreet", "LickNightTrain"].includes(p.pattern));
assert.equal(studies.length, 4);
for (const preset of bossLicks) {
  for (let root = 0; root < 12; root++) {
    const steps = generateDrill(preset, root, std);
    const width = 4 * preset.subdivision;
    assert.equal(steps.length, drillBackingBars(preset, root).length * width, `${preset.id} bar count matches backing`);
    assert.ok(steps.some(step => (step.span ?? 1) >= 2), `${preset.id} uses sustained phrasing`);
    const bars = drillScore(preset, root, std, preset.bpm, steps).TabSections![0].Bars;
    steps.forEach((step, i) => {
      const bar = bars[Math.floor(i / width)];
      if (step.bend) {
        assert.ok(step.notes[0].fret > 0, `${preset.id} key ${root} step ${i} bend not on open string`);
        assert.match(String(bar.Notes.find(n => n.Column === i % width)?.Technique), /^Bend/);
      }
      if (!step.notes.length) assert.equal(bar.ColumnMetas[i % width].IsRest, !step.heldFrom);
      for (let j = 1; j < (step.span ?? 1); j++) assert.equal(steps[i + j].heldFrom, j);
    });
  }
}
const shuffleStudy = studies.find(p => p.pattern === "LickAfterHours")!;
const shuffleSteps = generateDrill(shuffleStudy, 9, std);
assert.ok(Math.abs(noteSeconds(shuffleSteps, 2, shuffleStudy, 60) - 5 / 3) < 1e-8);
assert.ok(Math.abs(noteSeconds(shuffleSteps, 2, shuffleStudy, 120) - 5 / 6) < 1e-8);
assert.equal(noteSeconds(shuffleSteps.slice(0, 4), 2, shuffleStudy, 60), 1);
let drillChecks = 0;
for (const preset of drillPresets) {
  for (let root = 0; root < 12; root++) {
    const steps = generateDrill(preset, root, std);
    assert.ok(steps.length > 0, `drill ${preset.id} key ${root}`);
    for (const step of steps) {
      for (const note of step.notes) {
        assert.ok(note.fret >= 0 && note.fret <= 17, `valid fret for ${preset.id} key ${root}: ${note.fret}`);
      }
    }
    if (isLickPreset(preset)) {
      const events = lickDefinitions[preset.pattern].events;
      const bars = drillScore(preset, root, std, preset.bpm, steps).TabSections![0].Bars;
      const width = 4 * preset.subdivision;
      for (const [i, step] of steps.entries()) {
        assert.equal(step.link, events[i]?.link, [preset.id, root, i].join("/"));
        if (!step.link) continue;
        for (const note of step.notes) {
          const target = steps[i + 1].notes.find(n => n.string === note.string);
          assert.ok(target);
          const written = bars[Math.floor(i / width)].Notes.find(n =>
            n.Column === i % width && n.StringIndex === 5 - note.string);
          assert.equal(written?.LinkToNext, note.midi === target.midi ? "Tie" : step.link);
        }
      }
      for (const bar of bars) {
        let elapsed = 0;
        for (const mark of bar.ColumnMetas) {
          if (!mark.Duration) continue;
          const start = drillStepBeatBounds(mark.Column, preset.subdivision, preset.feel)[0];
          assert.ok(Math.abs(elapsed - start) < 1e-8, preset.id);
          const scale = mark.TupletGroup ? 2 / 3 : 1;
          elapsed += 4 / Number(mark.Duration) * scale * (mark.Dotted ? 1.5 : 1);
        }
        assert.ok(Math.abs(elapsed - 4) < 1e-8, preset.id);
      }
      const backing = drillBackingBars(preset, root);
      assert.ok(backing.length >= 2, `Boss Lick ${preset.id} has synced backing chords`);
    }
    if (root === 0) {
      const score = drillScore(preset, root, std, preset.bpm, steps);
      assert.ok(score.TabSections && score.TabSections[0].Bars.length > 0);
      assert.equal(score.Category, "电吉他solo");
    }
    drillChecks++;
  }
}
const chainPreset = drillPresets.find((preset) => preset.pattern === "CagedFiveShapesChain")!;
const chainSteps = generateDrill(chainPreset, 0, std);
assert.ok(chainSteps.length > 0 && chainSteps.every((step) => step.shape && /^[CAGED]$/.test(step.shape)), "CAGED chain tags every step with active shape");
const legatoPreset = drillPresets.find((preset) => preset.id === "u7_68_legato_3nps_maj")!;
const legatoScore = drillScore(legatoPreset, 0, std, legatoPreset.bpm, generateDrill(legatoPreset, 0, std));
const legatoLinks = new Set(legatoScore.TabSections![0].Bars.flatMap((bar) => bar.Notes.map((n) => n.LinkToNext)));
assert.ok(legatoLinks.has("HammerOn") && legatoLinks.has("PullOff"), "3NPS legato emits HammerOn and PullOff links");
assert.equal(legatoScore.TabSections![0].ColumnsPerBar, 24, "sextuplet uses 24 columns per bar");
assert.equal(legatoScore.TabSections![0].Bars[0].ColumnMetas[0].TupletGroup, 6, "sextuplet emits TupletGroup 6");
const pmPreset = drillPresets.find((preset) => preset.id === "u8_77_pm_gallop")!;
const pmScore = drillScore(pmPreset, 0, std, pmPreset.bpm, generateDrill(pmPreset, 0, std));
assert.ok(pmScore.TabSections![0].Bars[0].ColumnMetas.some((m) => m.PalmMute), "PalmMuteGallop emits PalmMute column meta");
assert.ok(pmScore.TabSections![0].Bars[0].ColumnMetas.some((m) => m.IsRest), "PalmMuteGallop emits gallop rests");
const sweepPreset = drillPresets.find((preset) => preset.id === "u8_74_sweep_3str_maj")!;
const sweepSteps = generateDrill(sweepPreset, 0, std);
assert.deepEqual(sweepSteps.slice(0, 6).map((step, i) => drillPickDirection(sweepPreset, i, step)), ["down", "down", "down", "hammer", "pull", "up"]);
const shufflePreset = drillPresets.find((preset) => preset.id === "u7_71_legato_blues_shuffle")!;
const shuffleScore = drillScore(shufflePreset, 0, std, shufflePreset.bpm, generateDrill(shufflePreset, 0, std));
assert.ok(shuffleScore.TabSections![0].Bars[0].Marker?.includes("Shuffle"), "Shuffle preset annotates bar 0");
assert.deepEqual(drillStepBeatBounds(0, 2, "shuffle"), [0, 2 / 3]);
assert.deepEqual(drillStepBeatBounds(1, 2, "shuffle"), [2 / 3, 1]);
assert.equal(drillPickDirection(drillPresets[0], 0), "down");
assert.equal(drillPickDirection(drillPresets[0], 1), "up");
assert.equal(drillPickDirection({ pattern: "DoubleStop3rds_12" }, 0), undefined);
assert.equal(drillFingerLabel(0, 5), "0");
assert.deepEqual([5, 6, 7, 8].map((fret) => drillFingerLabel(fret, 5)), ["1", "2", "3", "4"]);
assert.deepEqual([5, 7, 9].map((fret) => drillFingerLabel(fret, 5, [5, 7, 9])), ["1", "2", "4"]);
assert.deepEqual([5, 7, 8].map((fret) => drillFingerLabel(fret, 5, [5, 7, 8])), ["1", "3", "4"]);
assert.deepEqual([5, 6, 8].map((fret) => drillFingerLabel(fret, 5, [5, 6, 8])), ["1", "2", "4"]);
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
const stamped = stampDrillSpeed(log, drillPresets[0].id, drillPresets[0].title, 104, day2);
assert.equal(stampDrillSpeed(stamped, drillPresets[0].id, drillPresets[0].title, 104, day2), stamped);
const stampedStats = drillStats(stamped, drillPresets[0].id, day2);
assert.equal(stampedStats.todaySeconds, 120);
assert.equal(stampedStats.todaySessions, 1);
assert.equal(stampedStats.todayStamps, 1);
assert.equal(stampedStats.masteredBpm, 104);
assert.equal(stampDrillSpeed(stamped, drillPresets[0].id, drillPresets[0].title, 241, day2), stamped);
const past = checkedLegacyDrillLog({
  speeds: [{ presetId: drillPresets[0].id.toUpperCase(), recordedAt: "2026-12-10T10:00:00.0000000+08:00", bpm: 115 }],
  bests: [{ presetId: drillPresets[0].id, bpm: 128 }],
  days: [{ date: "2026-12-11", minutes: 15, completedDrills: 4 }, { date: "2026-02-31", minutes: 6, completedDrills: 2 }],
});
const pastMerged = mergeLegacyDrillLog(checkedLegacyDrillLog(null), past);
assert.equal(pastMerged.changes, 3);
assert.equal(mergeLegacyDrillLog(pastMerged.log, past).changes, 0);
const oldWithNew = drillStats(stamped, drillPresets[0].id, day2, pastMerged.log);
assert.equal(oldWithNew.bestBpm, 128);
assert.equal(oldWithNew.legacyTodayMinutes, 15);
assert.equal(oldWithNew.todaySeconds, 120);
assert.equal(oldWithNew.presetHistory.find((record) => record.kind === "legacy")?.date, "2026-12-10");
const workbook = buildWorkbookScore([drillPresets[0].id, drillPresets[1].id, drillPresets[2].id], 0, std);
assert.equal(workbook.TabSections?.length, 3);
assert.equal(workbook.Category, "电吉他solo");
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
const openInversion = [null, 2, 0, 0, 3, 3];
const highInversion = [7, 10, 9, 7, 8, 7];
const addedInversions = [openInversion, highInversion].map((frets) =>
  ({ chord: "G/B", roman: "5/7", beats: 4, voicing: { frets, tuning: std } }));
const inversions = groovePlaybackSteps(groovePresets[0], addedInversions, {}, std, 76);
assert.deepEqual(inversions.find((event) => event.barIndex === 0)?.shape, openInversion);
assert.deepEqual(inversions.find((event) => event.barIndex === 1)?.shape, highInversion);
assert.deepEqual(progressionVoicing(addedInversions[1], { "G/B": openInversion }, [38, ...std.slice(1)]), openInversion);
const exportedInversions = grooveScore(groovePresets[0], addedInversions, {}, 0, std, 76).TabSections[0].Bars;
assert.ok(exportedInversions[1].Notes.some((note) => +note.Fret >= 7), "export keeps the selected higher G/B voicing");
results.grooveChecks = grooveChecks + 4;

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

// Check the full course catalog, including intentional local capo and quiz reachability.
const courseIds = new Set<string>();
let courseSteps = 0, courseQuizzes = 0, courseComparisons = 0;
for (const lesson of theoryLessons) {
  assert.ok(!courseIds.has(lesson.id), "unique course progress key: " + lesson.id);
  courseIds.add(lesson.id);
  for (const [index, step] of lesson.steps.entries()) {
    courseSteps++;
    const name = lesson.code + "." + (index + 1);
    assert.ok(Object.hasOwn(scales, step.scale), name + " known scale");
    assert.ok(Object.hasOwn(guitarTunings, step.tuningId), name + " known tuning");
    for (const [choice, compare] of [undefined, ...(step.compare ?? [])].entries()) {
      if (compare) courseComparisons++;
      if (compare?.scale) assert.ok(Object.hasOwn(scales, compare.scale), name + " known alternate scale");
      const view = lessonView(step, compare);
      const tuning = guitarTunings[view.tuningId].midi.map(n => n + view.capo);
      const shape = view.frets;
      assert.ok(view.capo >= 0 && view.capo <= 12, name + " valid capo");
      if (shape) assert.ok(shape.length === 6 && shape.every(f => f === null || Number.isInteger(f) && f >= 0 && f <= MAX_FRET), name + " full shape");
      const progression = compare?.progression ?? step.progression;
      if (progression) {
        assert.equal(view.tuningId, "standard", name + " progression uses capo-aware standard tuning renderer");
        assert.ok(progression.frets.length > 1, name + " progression must have multiple chord events");
        assert.ok(progression.frets.every(frets => frets.length === 6 && frets.filter(f => f !== null).length > 2
          && frets.every(f => f === null || Number.isInteger(f) && f >= 0 && f <= MAX_FRET)), name + " playable progression shapes");
      }
      if (!view.quiz || choice > 0) continue;
      courseQuizzes++;
      const focus = view.focus?.minFret !== undefined || view.focus?.maxFret !== undefined
        ? [view.focus.minFret ?? 0, view.focus.maxFret ?? MAX_FRET] : undefined;
      const window = androidLearningFretWindow("auto", lessonQuizWindow(view.quiz, tuning, focus), undefined, MAX_FRET);
      const hits = tuning.flatMap((_, string) => Array.from({ length: MAX_FRET + 1 }, (_, fret) =>
        checkLessonQuiz(view.quiz!, string, fret, tuning) ? { string, fret } : null).filter(point => !!point));
      assert.ok(hits.some(p => p.fret >= window[0] && p.fret <= window[1]), name + " target reachable on compact board");
      assert.equal(gradeLessonPick(name, view.quiz, { ...hits[0], stepKey: name }, tuning), "pass");
      assert.equal(gradeLessonPick(name, view.quiz, { ...hits[0], stepKey: "previous-step" }, tuning), "idle");
    }
  }
}
assert.deepEqual([courseSteps,courseQuizzes,courseComparisons], [88,25,70]);
const lessonStep = (lesson: number, step: number) => theoryLessons[lesson - 1].steps[step - 1];
const capoQuiz = lessonView(lessonStep(5,3));
assert.equal(capoQuiz.capo, 3);
assert.equal(gradeLessonPick("5.3", capoQuiz.quiz, { string: 1, fret: 3, stepKey: "5.3" }, std.map(n => n + capoQuiz.capo)), "pass");
assert.equal(lessonView(lessonStep(1,3)).capo, 0);
assert.deepEqual(lessonStep(19,2).compare?.map(compare => lessonView(lessonStep(19,2), compare).frets),
  [[null,0,2,2,1,0],[5,7,7,5,5,5]]);
assert.equal(lessonView(lessonStep(18,1)).mode, "caged");
assert.equal(lessonView(lessonStep(18,1)).chord, "C");
assert.deepEqual([lessonView(lessonStep(26,4)).mode, lessonView(lessonStep(26,4)).scale], ["scale","lydian"]);
const cadences = lessonStep(21,2).compare?.map(compare => compare.progression?.frets);
assert.deepEqual(cadences, [[[3,2,0,0,0,1],[null,3,2,0,1,0]],[[3,2,0,0,0,1],[null,0,2,2,1,0]]]);
const borrowedNote = { string: 0, fret: 4, stepKey: "24.3.last-visit" };
assert.equal(gradeLessonPick("24.3.last-visit", lessonStep(24,3).quiz, borrowedNote, std), "pass");
assert.equal(gradeLessonPick("25.3.current-visit", lessonStep(25,3).quiz, borrowedNote, std), "idle");
assert.equal(gradeLessonPick("25.3.current-visit", lessonStep(25,3).quiz, { ...borrowedNote, stepKey: "25.3.current-visit" }, std), "pass");
results.courseSteps = courseSteps;
results.courseQuizzes = courseQuizzes;
results.courseComparisons = courseComparisons;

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
// Fixture reproduces the Core response for midiSong (including capo 2).
const sampleChordPitches = { Bb: [60, 64, 67], F: [55, 59, 62], Gm: [57, 60, 64],
  Eb: [53, 57, 60], D7: [52, 56, 59, 62], Ebm: [53, 56, 60] };
const midiBytes = exportScoreMidi(midiSong, undefined, sampleChordPitches);
const tabMidi = Buffer.from(exportTabMidi("Solo", 76.5, "6/8", "nylon", [
  { quarterBeats: 1, strumIntervalMs: 0, accent: true, palmMute: false, isRest: false,
    notes: [{ string: 5, pitch: 38, linkToNext: "Tie", pitchEffect: { curve: [[0, 0], [.5, 1]] } }] },
  { quarterBeats: 1, strumIntervalMs: 0, accent: false, palmMute: false, isRest: false,
    notes: [{ string: 5, pitch: 38, linkToNext: "None", pitchEffect: null }] },
]));
assert.equal(tabMidi.readUInt16BE(10), 2);
const tabTempo = tabMidi.indexOf(Buffer.from([0xff, 0x51, 3]));
assert.ok(tabTempo >= 0);
assert.equal(tabMidi.readUIntBE(tabTempo + 3, 3), Math.round(60_000_000 / 76.5));
assert.ok(tabMidi.includes(Buffer.from([0xc5, 24])));
assert.ok(tabMidi.includes(Buffer.from([0x95, 38, 112])));
assert.equal(tabMidi.indexOf(Buffer.from([0x95, 38])), tabMidi.lastIndexOf(Buffer.from([0x95, 38])));
assert.ok(tabMidi.includes(Buffer.from([0xe5, 0, 96])));
const expressiveMidi = Buffer.from(exportTabMidi("Solo", 120, "4/4", "steel", [
  { bar: 0, quarterBeats: 4, strumIntervalMs: 0, accent: false, palmMute: false, isRest: false,
    strike: "Slap", notes: [{ string: 0, pitch: 68, grace: [66, "HammerOn"], linkToNext: "None", pitchEffect: null }] },
  { bar: 1, quarterBeats: 3, strumIntervalMs: 0, accent: false, palmMute: false, isRest: false,
    notes: [{ string: 1, pitch: 71, grace: [70, "Slide"], linkToNext: "None", pitchEffect: null }] },
], [
  { ColumnCount: 8, Notes: [], ColumnMetas: [] },
  { ColumnCount: 8, TimeSignature: "6/8", Notes: [], ColumnMetas: [] },
]));
assert.ok(expressiveMidi.includes(Buffer.from([0x99, 39, 82])));
assert.ok(expressiveMidi.includes(Buffer.from([0x90, 66, 72])));
assert.ok(expressiveMidi.includes(Buffer.from([0xe1, 0, 32])));
assert.ok(expressiveMidi.includes(Buffer.from([0x8f, 0x00, 0xff, 0x58, 4, 6, 3, 24, 8])));
assert.equal(String.fromCharCode(...midiBytes.slice(0, 4)), "MThd");
assert.equal(midiBytes[9], 1, "SMF Format 1");
assert.equal(midiBytes[11], 3, "Conductor + Chords + 1 TAB track");
results.midiBytes = midiBytes.length;
const repeatMidi = Buffer.from(exportScoreMidi({
  ...midiSong, Capo: "", Lines: [],
  TabSections: [{
    ...midiSong.TabSections[0],
    Bars: [
      { RepeatStart: true, PickupTicks: 480 },
      { RepeatEnd: true, AlternateEnding: 1 },
      { AlternateEnding: 2 },
      { AlternateEnding: 2 },
      {},
    ].map((settings, index) => ({
      ...settings, Notes: [{ Column: 0, StringIndex: 0, Fret: String(index) }], ColumnMetas: [],
    })),
  }],
}));
const noteOns: number[] = [];
for (let index = 0; index < repeatMidi.length - 2; index++) {
  if (repeatMidi[index] === 0x90 && repeatMidi[index + 2] === 88) noteOns.push(repeatMidi[index + 1]);
}
assert.deepEqual(noteOns, [64, 65, 64, 66, 67, 68], "整首 MIDI 的反复房顺序与试听一致");
// The 240-tick pickup's first eighth-grid note lasts 30 ticks;
// the next note then starts 210 ticks later, not at a full bar.
assert.ok(repeatMidi.includes(Buffer.from([0x90, 64, 88, 30, 0x80, 64, 0, 0x81, 0x52, 0x90, 65, 88])));
results.wholeScoreMidiRepeatChecks = 2;
const expressiveSong = Buffer.from(exportScoreMidi({
  ...midiSong,
  TabSections: [{ ...midiSong.TabSections[0], Bars: [
    midiSong.TabSections[0].Bars[0],
    { ...midiSong.TabSections[0].Bars[0], TimeSignature: "6/8" },
  ] }],
}, [[
  { bar: 0, quarterBeats: 4, strumIntervalMs: 0, accent: true, palmMute: false, isRest: false,
    notes: [{ string: 0, pitch: 65, grace: [63, "HammerOn"], linkToNext: "Tie", pitchEffect: { curve: [[0, 0], [.5, 1]] } }] },
  { bar: 1, quarterBeats: 3, strumIntervalMs: 0, accent: true, palmMute: false, isRest: false,
    notes: [{ string: 0, pitch: 65, linkToNext: "None", pitchEffect: null }] },
]], sampleChordPitches));
assert.ok(expressiveSong.includes(Buffer.from([0x91, 63, 72])), "整首导出保留倚音");
// C3-1: Expressive MIDI preserves Vibrato (CC1 modulation + reset), LetRing sustain, and softened legato velocity.
const ringingMidi = Buffer.from(exportTabMidi("Ring", 100, "4/4", "electric", [64, 66].map((pitch, i) => ({
  bar: 0, quarterBeats: 1, strumIntervalMs: 0, accent: false, palmMute: false, letRing: !i, isRest: false,
  notes: [{ string: 0, pitch, linkToNext: "None" as const, pitchEffect: i ? null : { curve: [], vibrato: [5, 0.3, 0] as [number, number, number] } }],
}))));
assert.ok(ringingMidi.includes(Buffer.from([0xb0, 1, 0, 0, 0x90, 66, 86])), "Reset modulation at the same tick before the next attack");
const c3Midi = Buffer.from(exportTabMidi("C3 Techniques", 100, "4/4", "electric", [
  { bar: 0, quarterBeats: 1, strumIntervalMs: 0, accent: false, palmMute: false, letRing: true, isRest: false,
    notes: [{ string: 0, pitch: 64, linkToNext: "HammerOn", pitchEffect: null }] },
  { bar: 0, quarterBeats: 1, strumIntervalMs: 0, accent: false, palmMute: false, isRest: false,
    notes: [{ string: 0, pitch: 66, linkToNext: "None", pitchEffect: { curve: [], vibrato: [5.4, 0.3, 0.2] } }] },
  { bar: 0, quarterBeats: 2, strumIntervalMs: 0, accent: false, palmMute: false, isRest: true, notes: [] },
]));
assert.ok(c3Midi.includes(Buffer.from([0x90, 66, 70])), "HammerOn target uses legato velocity 70");
assert.ok(c3Midi.includes(Buffer.from([0xb0, 1, 54])), "Vibrato emits CC1 modulation depth");
assert.ok(c3Midi.includes(Buffer.from([0xb0, 1, 0])), "Vibrato resets CC1 modulation on note-off");
assert.ok(expressiveSong.includes(Buffer.from([0xe1, 0, 96])), "整首导出保留推弦");
assert.equal(expressiveSong.indexOf(Buffer.from([0x91, 65, 112])), expressiveSong.lastIndexOf(Buffer.from([0x91, 65, 112])));
assert.ok(expressiveSong.includes(Buffer.from([0x8f, 0x00, 0xff, 0x58, 4, 6, 3, 24, 8])), "整首导出保留变拍");
results.wholeScoreMidiExpressionChecks = 4;

// 9. Share token, stealth 2-line message, and PNG tEXt roundtrip
async function runAsyncChecks() {
  const token = await encodeShareToken(midiSong);
  assert.ok(token.startsWith("XIANPU://gz/"));
  const decodedToken = await decodeShareInput(token);
  assert.ok(looksLikeShareInput(token));
  assert.ok(!looksLikeShareInput("普通歌词和表情 🎸  ❤️"));
  assert.equal(decodedToken.Title, midiSong.Title);
  assert.equal(decodedToken.TabSections.length, 1);

  const stealth = await encodeStealthMessage(midiSong);
  assert.ok(stealth.includes("《Bb Test》"));
  const decodedStealth = await decodeShareInput(stealth);
  assert.ok(looksLikeShareInput(stealth));
  assert.equal(decodedStealth.Title, midiSong.Title);
  const preview = await prepareShare(midiSong);
  assert.equal(preview.tokenLength, token.length);
  assert.equal(preview.stealthLength, stealth.length);
  assert.equal(preview.token(), token);
  assert.equal(preview.stealth(), stealth);
  for (const n of [2331, 2332, MAX_QR_TOKEN_LENGTH]) {
    const { data, options } = chatQrOptions("a".repeat(n));
    assert.equal(options.errorCorrectionLevel, n <= 2331 ? "M" : "L");
    assert.ok(QRCode.create(data, options).version <= 40);
  }
  assert.throws(() => chatQrOptions("a".repeat(MAX_QR_TOKEN_LENGTH + 1)), /曲谱文件/);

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
  const foldedPng = await embedScoreInPng(minimalPng, foldedScore);
  assert.deepEqual((await extractScoreFromPng(foldedPng))?.Lines, foldedScore.Lines);

  // Real QR matrix -> RGBA -> jsQR -> decodeShareInput roundtrip
  const readQr = (payload: string) => {
    const { data, options } = chatQrOptions(payload);
    const qr = QRCode.create(data, options);
    const mod = qr.modules.size;
    const scale = 4;
    const pad = options.margin;
    const dim = (mod + pad * 2) * scale;
    const rgba = new Uint8ClampedArray(dim * dim * 4).fill(255);
    for (let y = 0; y < mod; y++) {
      for (let x = 0; x < mod; x++) {
        if (!qr.modules.get(y, x)) continue;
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
    return decodeQrFromRgba(rgba, dim, dim);
  };
  const decodedQr = await readQr(token);
  assert.ok(decodedQr);
  assert.equal(decodedQr!.Title, midiSong.Title);
  assert.deepEqual(decodedQr, decodedToken);
  results.chatQrChecks = 9;
  const envelopeData = Buffer.concat([Buffer.from([0x58, 0x50, 5]),
    brotliCompressSync(Buffer.from([0, 1, 65, 0, 1, 67, 0, 0, 0]))]);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(envelopeData));
  const envelope = Buffer.concat([envelopeData, checksum]);
  const v2 = `XIANPU://v2/${envelope.toString("base64url")}`;
  const windowProperty = Object.getOwnPropertyDescriptor(globalThis, "window");
  let routed = 0;
  Object.defineProperty(globalThis, "window", { configurable: true, value: { __TAURI_INTERNALS__: {
    invoke(command: string, bytes: Uint8Array) {
      assert.equal(command, "decode_share_v2");
      assert.deepEqual(Buffer.from(bytes), envelope);
      routed++;
      return Promise.resolve(midiSong);
    },
  } } });
  try {
    const selectors = Array.from(envelope, (byte) =>
      String.fromCodePoint(byte < 16 ? 0xfe00 + byte : 0xe0100 + byte - 16)).join("");
    const legacyStealth = `🎸\uFE0F${selectors}《旧版曲谱》`;
    assert.ok(looksLikeShareInput(legacyStealth));
    assert.equal((await decodeShareInput(legacyStealth)).Title, midiSong.Title);
    assert.equal((await readQr(v2))?.Title, midiSong.Title);
    const chunkData = Buffer.from(`StringNoteScore\0${v2}`);
    const chunk = Buffer.alloc(12 + chunkData.length);
    chunk.writeUInt32BE(chunkData.length);
    chunk.write("tEXt", 4);
    chunkData.copy(chunk, 8);
    chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
    const legacyPng = Buffer.concat([minimalPng.slice(0, 8), chunk, minimalPng.slice(8)]);
    assert.equal((await extractScoreFromPng(legacyPng))?.Title, midiSong.Title);
    assert.equal(routed, 3);
  } finally {
    if (windowProperty) Object.defineProperty(globalThis, "window", windowProperty);
    else Reflect.deleteProperty(globalThis, "window");
  }
  results.shareRoundtrips = 7;

  // Simulate a WebKit without gzip streams, with native IPC backed here by zlib
  // independently of the Web Streams implementation. The Rust codec is tested
  // in share_gzip.rs.
  const globals = ["CompressionStream", "DecompressionStream", "isTauri", "window"] as const;
  const restore = globals.map((key) => Object.getOwnPropertyDescriptor(globalThis, key));
  const gzipCalls: string[] = [];
  try {
    for (const key of globals.slice(0, 2)) Object.defineProperty(globalThis, key, { configurable: true, value: undefined });
    Object.defineProperty(globalThis, "isTauri", { configurable: true, value: true });
    Object.defineProperty(globalThis, "window", { configurable: true, value: { __TAURI_INTERNALS__: {
      async invoke(command: string, bytes: Uint8Array) {
        gzipCalls.push(command);
        const input = Buffer.from(bytes);
        const converted = command === "compress_share_gzip" ? gzipSync(input) : gunzipSync(input);
        return Uint8Array.from(converted).buffer;
      },
    } } });
    const score = { ...midiSong, Title: "松风晴日 🎸", Artist: "StringNote" };
    const fallbackToken = await encodeShareToken(score);
    assert.deepEqual(await decodeShareInput(fallbackToken), score);
    assert.deepEqual(await decodeShareInput(await encodeStealthMessage(score)), score);
    const fallbackPng = await embedScoreInPng(minimalPng, score);
    assert.deepEqual(await extractScoreFromPng(fallbackPng), score);
    assert.deepEqual(await decodeShareInput(token), midiSong);
    assert.deepEqual(await extractScoreFromPng(embedded), midiSong);
    Object.defineProperty(globalThis, "isTauri", { configurable: true, value: false });
    await assert.rejects(encodeShareToken(score), /浏览器不支持 gzip/);
    assert.deepEqual(gzipCalls, [
      "compress_share_gzip", "decompress_share_gzip",
      "compress_share_gzip", "decompress_share_gzip",
      "compress_share_gzip", "decompress_share_gzip",
      "decompress_share_gzip", "decompress_share_gzip",
    ]);
    // Restore the standard reader while keeping the fallback-generated data.
    Object.defineProperty(globalThis, "DecompressionStream", restore[1]!);
    assert.deepEqual(await decodeShareInput(fallbackToken), score);
    assert.deepEqual(await extractScoreFromPng(fallbackPng), score);
  } finally {
    globals.forEach((key, index) => {
      if (restore[index]) Object.defineProperty(globalThis, key, restore[index]!);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  results.shareGzipFallbackChecks = 8;

  const denseFile = "docs/samples/wo-bu-nan-guo-li-ronghao-share.txt";
  const denseToken = readFileSync(existsSync(denseFile) ? denseFile : "../../" + denseFile, "utf8").trim();
  const denseScore = await decodeShareInput(denseToken);
  const tauriFlag = Object.getOwnPropertyDescriptor(globalThis, "isTauri");
  let compactCalls = 0;
  try {
    Object.defineProperty(globalThis, "isTauri", { configurable: true, value: true });
    Object.defineProperty(globalThis, "window", { configurable: true, value: { __TAURI_INTERNALS__: {
      async invoke(command: string, input: Uint8Array, options: { headers: Record<string, string> }) {
        assert.equal(command, "compress_share_gzip");
        assert.equal(options.headers["x-stringnote-compact"], "1");
        compactCalls++;
        return Uint8Array.from(gzipSync(input, { level: 9 })).buffer;
      },
    } } });
    assert.ok(denseToken.length > MAX_QR_TOKEN_LENGTH);
    const shortQr = await prepareShare(denseScore, MAX_QR_TOKEN_LENGTH);
    assert.ok(shortQr.tokenLength <= MAX_QR_TOKEN_LENGTH);
    assert.equal(shortQr.tokenLength, shortQr.token().length);
    assert.deepEqual(await readQr(shortQr.token()), denseScore);
    assert.deepEqual(await extractScoreFromPng(await embedScoreInPng(minimalPng, denseScore, shortQr.token())), denseScore);
    await prepareShare(midiSong, MAX_QR_TOKEN_LENGTH);
    assert.equal(compactCalls, 1, "small scores never need the native compact retry");
  } finally {
    if (tauriFlag) Object.defineProperty(globalThis, "isTauri", tauriFlag);
    else Reflect.deleteProperty(globalThis, "isTauri");
    if (windowProperty) Object.defineProperty(globalThis, "window", windowProperty);
    else Reflect.deleteProperty(globalThis, "window");
  }
  results.compactChatShareChecks = 6;

  const itemDescriptor = Object.getOwnPropertyDescriptor(globalThis, "ClipboardItem");
  const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  class ClipboardItemFixture {
    constructor(readonly data: Record<string, Promise<Blob>>) {}
  }
  const copied: string[] = [];
  let writeStarted = false;
  try {
    Object.defineProperty(globalThis, "ClipboardItem", { configurable: true, value: ClipboardItemFixture });
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      async write([item]: ClipboardItemFixture[]) {
        writeStarted = true;
        copied.push(await (await item.data["text/plain"]).text());
      },
      async writeText(text: string) { copied.push(text); },
    } });
    let complete!: (text: string) => void;
    const delayed = new Promise<string>((resolve) => { complete = resolve; });
    const pendingCopy = writeShareClipboard(() => delayed, true);
    assert.equal(writeStarted, true, "WebKit clipboard call starts while the click is still active");
    assert.deepEqual(copied, []);
    complete("已编码曲谱");
    await pendingCopy;
    Object.defineProperty(globalThis, "ClipboardItem", { configurable: true, value: undefined });
    await writeShareClipboard(async () => "兼容复制", true);
    assert.deepEqual(copied, ["已编码曲谱", "兼容复制"]);
  } finally {
    if (itemDescriptor) Object.defineProperty(globalThis, "ClipboardItem", itemDescriptor);
    else Reflect.deleteProperty(globalThis, "ClipboardItem");
    if (clipboardDescriptor) Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
    else Reflect.deleteProperty(navigator, "clipboard");
  }

  // B1: Theory coaches (triads, shells, voice leading, reharmonization, upgrades, jam targeting)
  const triads123 = computeCloseVoiceTriads("C", std, 0, "123");
  assert.ok(triads123.length >= 3);
  assert.ok(triads123.every((item) => item.frets.filter((f) => f !== null).length === 3));
  const shells = computeShellVoicings("G7", std, 0);
  assert.ok(shells.length >= 2);
  const voiceLed = computeVoiceLedProgression(["C", "G", "Am", "F"], std, 0, 5);
  assert.equal(voiceLed.length, 4);
  const sampleProg = [
    { chord: "C", roman: "I", beats: 4 },
    { chord: "F", roman: "IV", beats: 4 },
    { chord: "G", roman: "V", beats: 4 },
    { chord: "C", roman: "I", beats: 4 },
  ];
  const reharms = suggestChordReharmonizations(sampleProg, 1, 0, false, 7, false);
  assert.ok(reharms.some((item) => item.replacementSteps.length >= 2));
  const customReharm = buildCustomChordReharm(sampleProg, 2, "Dm7 | G7", 0, false, 0, false);
  assert.ok(customReharm && customReharm.replacementSteps.length === 2);
  const upgrades = suggestProgressionUpgrades(sampleProg, 0);
  assert.ok(upgrades.length >= 1);
  const jam = getJamTargetPitchClasses("G7", 0, "major");
  assert.ok(jam.roots.includes(7));
  assert.ok(jam.chordTones.includes(11));

  // B2: Ear trainer non-diatonic + real song clip extraction + stats
  const nonDiatonicQ = buildEarQuestion("non_diatonic", 0, false);
  assert.equal(nonDiatonicQ.stage, "non_diatonic");
  assert.ok(nonDiatonicQ.abCompare && nonDiatonicQ.abCompare.diatonic.length >= 2 && nonDiatonicQ.abCompare.colored.length >= 2);
  const sampleClipSong: Score = {
    Title: "盲扒样例",
    SelectedKey: "C",
    OriginalKey: "C",
    Capo: "",
    Lines: [{ Text: "一二三四五六七八", Chords: [
      { Name: "C", Position: 0 }, { Name: "G", Position: 2 },
      { Name: "Am", Position: 4 }, { Name: "F", Position: 6 },
    ] }],
    TabSections: [],
  };
  const clips = extractLibraryBlindClips([sampleClipSong]);
  assert.equal(clips.length, 1);
  assert.deepEqual(clips[0].bars.map((bar) => bar.chord), ["C", "G", "Am", "F"]);
  const clipQ = buildLibraryClipQuestion(clips[0]);
  assert.equal(clipQ.progressionBars?.length, 4);
  const updatedStats = recordEarAnswer({ right: 0, total: 0, streak: 0, bestStreak: 0, byStage: {} }, "non_diatonic", true);
  assert.equal(updatedStats.right, 1);
  assert.equal(updatedStats.byStage.non_diatonic?.right, 1);

  // B3: CoF recipe params + fixed start fret
  const cofPreset = drillPresets.find((preset) => preset.pattern.startsWith("Circle"))!;
  const cof12 = generateDrill(cofPreset, 0, std, "", undefined, { cofKeyCount: 12, cofBarsPerKey: 1 });
  assert.equal(new Set(cof12.map((step) => step.key)).size, 12);
  const fixed7 = generateDrill({ ...spider, position: "FixedWindow5To8" }, 0, std, "", undefined, { fixedWindowStartFret: 7 });
  assert.deepEqual(fixed7.slice(0, 4).map((step) => step.notes[0].fret), [7, 9, 8, 10]);

  // B4: Harmony concert key, detected patterns, and Chinese explanations
  const harmonyTestScore: Score = {
    Title: "和声检测样例",
    SelectedKey: "C",
    OriginalKey: "D",
    Capo: "2",
    Lines: [{ Text: "一二三四五六七", Chords: [
      { Name: "C", Position: 0 }, { Name: "G", Position: 1 }, { Name: "Am", Position: 2 },
      { Name: "F", Position: 3 }, { Name: "Fm", Position: 4 }, { Name: "C", Position: 5 },
    ] }],
    TabSections: [],
  };
  const report = analyzeSongHarmony(harmonyTestScore);
  assert.equal(report.concertKey, "D");
  assert.ok(report.detectedPatterns.some((pattern) => pattern.includes("1–5–6–4")));
  assert.ok(report.detectedPatterns.some((pattern) => pattern.includes("IV → iv → I")));
  assert.ok(report.items.every((item) => item.explanation.length > 4));

  // B5: Semver update comparison
  assert.ok(compareSemver("v1.6.7", "1.6.6") > 0);
  assert.ok(compareSemver("1.6.7", "1.6.7-beta.1") > 0);
  assert.equal(compareSemver("v2.0.0", "2.0.0"), 0);
  {
    const release = (tag_name: string, assets: string[], flags: { prerelease?: boolean; draft?: boolean } = {}) =>
      ({ tag_name, assets: assets.map((name) => ({ name, state: "uploaded" })), ...flags });
    const list = [
      release("android-v9.0.0", ["StringNote-Android-9.0.0-arm64.apk"]),
      release("v8.0.0", ["StringNote-macos-8.0.0-arm64.dmg"]),
      release("v7.0.0", ["StringNote-Setup-7.0.0-x64.exe"], { draft: true }),
      release("v2.0.1", ["StringNote-Setup-2.0.1-x64.exe"]),
      release("v2.0.4-beta.1", ["StringNote-Setup-2.0.4-beta.1-x64.exe"], { prerelease: true }),
      release("v2.0.3", ["StringNote-Setup-2.0.3-x64.exe"]),
      release("v2.1.0", ["StringNote-Setup-2.0.2-x64.exe"]),
    ];
    assert.equal(pickWindowsRelease(list)?.tag_name, "v2.0.3");
    assert.equal(pickWindowsRelease(list, true)?.tag_name, "v2.0.4-beta.1");
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response(JSON.stringify(list));
    try {
      const manual = await resolveDesktopUpdate("2.0.2", async () => { throw new Error("Android-only latest.json"); });
      assert.equal(manual.nativeUpdate, null);
      assert.equal(manual.info.latestVersion, "2.0.3");
      assert.equal((await checkGithubReleaseUpdate("2.0.3")).hasUpdate, false);
      const native = { version: "2.0.4", download: async () => {}, install: async () => {} };
      const result = await resolveDesktopUpdate("2.0.3", async () => native, async () => {
        assert.fail("A native update does not need the GitHub API");
      });
      assert.equal(result.nativeUpdate, native);
      assert.equal(result.info.latestVersion, "2.0.4");
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
  results.sectionBChecks = 27;
  await testDesktopSave();
  results.desktopSaveChecks = 1;

  // Native prewarm and playback reuse the same pending request; a failed or stale
  // response must not replace samples from the currently selected SoundFont.
  {
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    type NativeRequest = { midis: number[]; tone: string; resolve: (bytes: ArrayBuffer) => void; reject: (reason: Error) => void };
    const requests: NativeRequest[] = [];
    const bank = (midis: readonly number[], value: number) => {
      const bytes = new ArrayBuffer(8 + midis.length * 7);
      const view = new DataView(bytes);
      view.setUint32(0, 24000, true);
      view.setUint32(4, midis.length, true);
      midis.forEach((midi, index) => {
        const offset = 8 + 7 * index;
        view.setUint8(offset, midi);
        view.setUint32(offset + 1, 1, true);
        view.setInt16(offset + 5, value, true);
      });
      return bytes;
    };
    const audio = {
      sampleRate: 48000,
      createBuffer: (_channels: number, length: number, sampleRate: number) => ({
        length, sampleRate, copyToChannel: (samples: Float32Array) => copied.push(samples[0]),
      }),
    } as unknown as AudioContext;
    const copied: number[] = [];
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { __TAURI_INTERNALS__: { invoke: (command: string, args: { midis: number[]; tone: string }) => {
        assert.equal(command, "render_soundfont_notes");
        return new Promise<ArrayBuffer>((resolve, reject) => requests.push({ ...args, resolve, reject }));
      } } },
    });
    try {
      clearGuitarSampleCache();
      const warm = warmGuitarSamples([40, 41, 40], "electric");
      const play = loadGuitarSamples(audio, [41], "electric");
      assert.equal(requests.length, 1);
      assert.deepEqual(requests[0].midis, [40, 41]);
      requests[0].resolve(bank([40, 41], 8192));
      await warm;
      assert.equal((await play).get(41)?.sampleRate, 24000);
      assert.equal(copied.at(-1), 0.25);
      await loadGuitarSamples(audio, [40, 41], "electric");
      assert.equal(requests.length, 1);

      const rejected = loadGuitarSamples(audio, [40], "nylon");
      assert.equal(requests[1].tone, "nylon");
      requests[1].reject(new Error("not ready"));
      assert.equal((await rejected).get(40)?.sampleRate, 48000);
      const retried = loadGuitarSamples(audio, [40], "nylon");
      assert.equal(requests.length, 3);
      requests[2].resolve(bank([40], 4096));
      assert.equal((await retried).get(40)?.sampleRate, 24000);

      const old = warmGuitarSamples([44], "steel");
      clearGuitarSampleCache();
      const fresh = warmGuitarSamples([44], "steel");
      requests[3].resolve(bank([44], 4096));
      requests[4].resolve(bank([44], 16384));
      await Promise.all([old, fresh]);
      await loadGuitarSamples(audio, [44], "steel");
      assert.equal(copied.at(-1), 0.5);
      assert.equal(requests.length, 5);

      // Browser mode can throw synchronously before any IPC promise exists.
      const mock = (window as unknown as {__TAURI_INTERNALS__: {invoke: unknown}}).__TAURI_INTERNALS__;
      const invoke = mock.invoke;
      mock.invoke = () => { throw new Error("native transport unavailable"); };
      await warmGuitarSamples([47], "steel");
      assert.equal((await loadGuitarSamples(audio, [47], "steel")).get(47)?.sampleRate, 48000);
      mock.invoke = invoke;
      const recovered = loadGuitarSamples(audio, [47], "steel");
      assert.equal(requests.length, 6);
      requests[5].resolve(bank([47], 4096));
      assert.equal((await recovered).get(47)?.sampleRate, 24000);
    } finally {
      clearGuitarSampleCache();
      if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
      else Reflect.deleteProperty(globalThis, "window");
    }
  }
  results.sampleBankChecks = 4;

  {
    const visits = [
      {section: 0, bar: 0, start: 0, end: 1, columns: []},
      {section: 0, bar: 1, start: 1, end: 2, columns: []},
      {section: 0, bar: 0, start: 2, end: 3, columns: []},
      {section: 1, bar: 0, start: 3, end: 4, columns: []},
    ];
    const label = (i: number) => i === 0 ? "主歌" : "副歌";
    assert.equal(practiceSegmentBounds(visits, [1.5, 2.5], label), null);
    const span = practiceSegmentBounds(visits, [2.0004, 4], label)!;
    assert.deepEqual(span.range, [2, 4]);
    assert.equal(span.label, "主歌 · 第 1 小节（第 2 遍） → 副歌 · 第 1 小节");
    const scope = "A";
    const record = { ...span, scope, key: practiceSegmentKey(scope, span.range), speed: 0.75, targetBpm: 110 };
    const files = new Map<string,string>();
    const storage = { getItem: (key: string) => files.get(key) ?? null, setItem: (key: string, value: string) => { files.set(key,value); } };
    writePracticeSegments("song-a", [record, {...record, speed: 2}], storage);
    assert.deepEqual(readPracticeSegments("song-a", storage), [record]);
    assert.deepEqual(readPracticeSegments("song-b", storage), []);
    const updated = updatePracticeSegment([record], { ...record, speed: 0.85 });
    assert.equal(updated.length, 1);
    assert.equal(updated[0].speed, 0.85);
    assert.notEqual(practiceSegmentKey(scope, [0,2]), record.key);
    // C5-3: explicit segment status diagnosis (ready / follow-off / scope-changed / duration-exceeded) & honest sub-minute duration formatting
    assert.equal(diagnosePracticeSegmentStatus(record, { following: true, segmentScope: scope, duration: 10 }).status, "ready");
    assert.equal(diagnosePracticeSegmentStatus(record, { following: false, segmentScope: scope, duration: 10 }).status, "follow-off");
    const revised = diagnosePracticeSegmentStatus(record, { following: true, segmentScope: "B", duration: 10 });
    assert.equal(revised.status, "scope-changed");
    if (revised.status === "scope-changed") assert.equal(revised.canFallbackSeconds, true);
    assert.equal(diagnosePracticeSegmentStatus(record, { following: true, segmentScope: scope, duration: 3 }).status, "duration-exceeded");
    assert.equal(formatPracticeDuration(0), "0 分钟");
    assert.equal(formatPracticeDuration(18), "18 秒");
    assert.equal(formatPracticeDuration(90), "2 分钟");
  }
  results.practiceSegmentChecks = 15;

  console.log("TAURI_FRONTEND_TESTS_PASS", results);
}

void runAsyncChecks().catch((err) => {
  console.error(err);
  process.exit(1);
});

assert.deepEqual(chordAlternatives("G", "C", "Am")[0], { name:"G/B", hint:"C → B → A", walk:true });
assert.equal(chordAlternatives("D", "G", "Em")[0].hint, "G → F# → E");
assert.equal(chordAlternatives("G", "C", "F")[0].walk, false);
assert.ok(chordAlternatives("G/B").some(item => item.name === "G"));

function checkTabBlock(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error("TAB block range or loop remap did not match");
}
checkTabBlock(normalizeTabBlock(6, 3, 9), [3, 6]);
checkTabBlock(normalizeTabBlock(0, 63, 80), [0, 63]);
checkTabBlock(normalizeTabBlock(0, 64, 80), undefined);
checkTabBlock(normalizeTabBlock(6, 6, 80), undefined);
checkTabBlock(remapTabLoopForInsertion([3, 6], 2, 4), [7, 10]);
checkTabBlock(remapTabLoopForInsertion([3, 6], 6, 4), [3, 6]);
checkTabBlock(remapTabLoopForInsertion([3, 6], 3, 4), undefined);
console.log("TAB_BLOCK_RANGE_AND_LOOP_PASS");
const ra = "a".repeat(32), rb = "b".repeat(32), rc = "c".repeat(32);
checkTabBlock(parseRehearsalSetlist(JSON.stringify([null, ra, "bad", rb, ra, {}, rc])), [ra, rb, rc]);
checkTabBlock(parseRehearsalSetlist("{bad"), []);
checkTabBlock(addRehearsalSong([ra, rb], rc), [ra, rb, rc]);
checkTabBlock(addRehearsalSong([ra, rb], rb), undefined);
checkTabBlock(moveRehearsalSong([ra, rb, rc], rc, -1), [ra, rc, rb]);
checkTabBlock(moveRehearsalSong([ra, rb], ra, -1), undefined);
checkTabBlock(rehearsalNeighbors([ra, rb, rc], (id) => id !== rb, ra), { next: rc });
checkTabBlock(rehearsalNeighbors([ra, rb, rc], (id) => id !== rb, rc), { prev: ra });
checkTabBlock(rehearsalNeighbors([ra, rb, rc], (id) => id !== ra), { next: rb });
console.log("REHEARSAL_SETLIST_ORDER_AND_MISSING_PASS");

const aiPreflight = prepareAiImport(JSON.stringify({mode:"vocal",title:"两段测试",parts:[{title:"主歌",lines:[{main:"[G]测试一行"}]}],tabs:[{title:"前奏",bars:[{cols:8,notes:[[0,1,"3"]]}]}]}), {arranging:false});
if(aiPreflight.lines!==1||aiPreflight.chords!==1||aiPreflight.bars!==1||aiPreflight.notes!==1||aiPreflight.score.Title!=="两段测试")throw new Error("AI preflight inaccurate");
for (const [draft, expected, arranging] of [
  [{tabs:[{title:"前奏",bars:[{cols:65}]}]},"前奏 · 第 1 小节",false],
  [{tabs:[{title:"间奏",bars:[{}, {cols:4,notes:[[4,1,"3"]]}]}]},"间奏 · 第 2 小节：第 1 个音符",false],
  [{title:"空谱",TabSections:[]},"没有可导入",false],
  [{title:"只有歌词",parts:[{lines:["一句歌词"]}]},"应包含六线谱音符",true],
] as const) {
  let error = "";
  try { prepareAiImport(JSON.stringify(draft), {arranging}); }
  catch (failure) { error = String(failure); }
  if(!error.includes(expected)) throw new Error("Unexpected preflight error: "+error);
}
const tabOnly = prepareAiImport('{"mode":"tab","tabs":[{"bars":[{"cols":8,"metas":[{"col":0,"rest":true}]}]}]}', {arranging:false});
if(tabOnly.warnings.length!==1||tabOnly.notes!==0) throw new Error("Missing empty-TAB warning");
console.log("AI_IMPORT_PREFLIGHT_PASS");

// A reusable candidate alone must never silently become another song's diagram.
const suggestedCadd9 = { key: "C", name: "Cadd9", frets: [null, 3, 2, 0, 3, 3], suggestionOnly: true };
const suggestedVoicings = mergeCustomVoicings({}, ["Cadd9"], [suggestedCadd9], "C");
assert.equal(selectedVoicing(suggestedVoicings.Cadd9), undefined);
assert.equal(selectedVoicing(suggestedVoicings.Cadd9, "custom:C:Cadd9"), undefined);
assert.equal(suggestedVoicings.Cadd9[0].id, "suggested:C:Cadd9");
const localPin = "pinned:x-3-2-0-3-3:021034";
assert.deepEqual(selectedVoicing(undefined, localPin)?.frets, suggestedCadd9.frets);
assert.deepEqual(pinnedVoicing(localPin)?.fingers, [0, 2, 1, 0, 3, 4]);
assert.equal(pinnedVoicing("pinned:x-3-2-0-3-37:021034"), undefined);
assert.deepEqual(chordNotes([null, 3, 2, 0, 3, 0]), [48, 52, 55, 62, 64]);
assert.deepEqual(chordNotes([null, 3, 0, 0, 3, 3]), [48, 50, 55, 62, 67]);
assert.deepEqual(chordNotes([0, 2, 0, 1, 0, 0], [38, 45, 50, 55, 59, 64]), [38, 47, 50, 56, 59, 64]);
assert.equal(hasNonstandardChordTuning({ TabSections: [{ OpenStringMidi: [38,45,50,55,59,64] }] }), true);
assert.equal(hasNonstandardChordTuning({ TabSections: [{ OpenStringMidi: [40,45,50,55,59,64] }] }), false);
assert.equal(hasNonstandardChordTuning({ TabSections: [], Tuning: "drop_d" }), true);


testLyricMidiNativePitches();
function testLyricMidiNativePitches() {
  const score: Score = { Title: "MIDI", TabSections: [], Lines: [{ Text: "abcd", AltLyrics: [],
    Chords: ["Cadd9", "Unknown", "G/B"].map((Name, Position) => ({Name, Position, BeforeChar: false})) }] };
  const pitchMap = { "Cadd9": [48, 52, 55, 62], "Unknown": [], "G/B": [47, 55, 62] };
  const midi = Buffer.from(exportScoreMidi(score, [], pitchMap));
  const track = midi.lastIndexOf(Buffer.from("MTrk")) + 8;
  const events: [number, number][] = [];
  let pos = track;
  let tick = 0;
  const readV = () => {
    let value = 0;
    let byte: number;
    do { byte = midi[pos++]; value = value * 128 + (byte & 127); } while (byte & 128);
    return value;
  };
  for (;;) {
    tick += readV();
    const status = midi[pos++];
    if (status === 0xff) {
      const type = midi[pos++];
      const length = readV();
      if (type === 0x2f) break;
      pos += length;
    } else if (status === 0xc0) {
      pos++;
    } else if (status === 0x90 || status === 0x80) {
      const pitch = midi[pos++], velocity = midi[pos++];
      if (status === 0x90 && velocity) events.push([tick, pitch]);
    } else {
      throw Error("Unexpected MIDI event " + status);
    }
  }
  assert.deepEqual(events, [[0,48],[14,52],[28,55],[42,62],[3840,47],[3854,55],[3868,62]]);
  assert.equal(tick, 5760, "unrecognized lyric chords retain their empty bar");
  assert.throws(() => exportScoreMidi(score, [], {}), /未识别的歌词和弦/);
}

{
  // Perceptual volume curve & unified cross-view practice volume state.
  assert.equal(volumePercentToGain(0), 0);
  assert.equal(volumePercentToGain(-10), 0);
  assert.equal(volumePercentToGain(Number.NaN), 0);
  assert.equal(volumePercentToGain(100), 1);
  assert.equal(volumePercentToGain(150), 1);
  const g25 = volumePercentToGain(25);
  const g50 = volumePercentToGain(50);
  const g75 = volumePercentToGain(75);
  assert.ok(g25 > 0 && g25 < g50 && g50 < g75 && g75 < 1, "volume taper is strictly monotonic");
  assert.ok(g50 < 0.35 && g75 > 0.55, "50–75% sits in a comfortable perceptual range");

  savePracticeVolume("audition", 42);
  savePracticeVolume("backing", 31);
  savePracticeVolume("metronome", 58);
  assert.equal(readPracticeVolume("audition"), 42);
  assert.equal(readPracticeVolume("backing"), 31);
  assert.equal(readPracticeVolume("metronome"), 58);
  assert.ok(Math.abs(readPracticeGain("audition") - volumePercentToGain(42)) < 1e-12);
  resetPracticeVolumes(["audition", "metronome"]);
  assert.equal(readPracticeVolume("audition"), practiceVolumeDefaults.audition);
  assert.equal(readPracticeVolume("metronome"), practiceVolumeDefaults.metronome);
  assert.equal(readPracticeVolume("backing"), 31, "drill reset preserves backing volume");
  resetPracticeVolumes();
  assert.equal(readPracticeVolume("backing"), practiceVolumeDefaults.backing);
}

{
  // Score light/dark palette contract: export/default paintScore must stay white paper,
  // while dark mode uses the dark score palette and defaults the fretboard to ebony.
  assert.equal(scorePaletteForTheme(false), lightScorePalette);
  assert.equal(scorePaletteForTheme(true), darkScorePalette);
  assert.equal(lightScorePalette.paper, "#FFFFFF");
  assert.notEqual(darkScorePalette.paper, lightScorePalette.paper);
  assert.notEqual(darkScorePalette.ink, lightScorePalette.ink);
  assert.equal(resolveFretboardWood(null, false), "maple");
  assert.equal(resolveFretboardWood(null, true), "ebony");
  assert.equal(resolveFretboardWood("rosewood", true), "rosewood");
  assert.equal(resolveFretboardWood("maple", true), "maple");
  assert.equal(resolveThemedFretboardWood({ light: null, dark: null }, false), "maple");
  assert.equal(resolveThemedFretboardWood({ light: null, dark: null }, true), "ebony");
  assert.equal(resolveThemedFretboardWood({ light: null, dark: "rosewood" }, false), "maple");
  assert.equal(resolveThemedFretboardWood({ light: null, dark: "rosewood" }, true), "rosewood");

  const fills: string[] = [];
  const fakePaint = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    font: "",
    textAlign: "start" as CanvasTextAlign,
    save() {},
    restore() {},
    translate() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    rect() {},
    arc() {},
    fill() {},
    stroke() {},
    clip() {},
    fillRect() { fills.push(String(this.fillStyle)); },
    fillText() {},
    measureText: (t: string) => ({ width: t.length * 8 } as TextMetrics),
  };
  const emptyLayout = { title: "Test", paperWidth: scorePaperWidth, margin: 44, isReflow: false, blocks: [], pages: [[]], continuousHeight: 100, fitsPng: true };
  paintScore(fakePaint, emptyLayout);
  paintScore(fakePaint, emptyLayout, undefined, darkScorePalette);
  assert.deepEqual(fills, [lightScorePalette.paper, darkScorePalette.paper]);
}

{
  // Backing tempo coupling & score-vs-backing base BPM mismatch detection.
  assert.deepEqual(backingBpmBounds(75), { min: 38, max: 113 });
  assert.equal(backingBpmBounds(20), null);
  assert.equal(effectiveBackingBpm(75, 1), 75);
  assert.equal(effectiveBackingBpm(75, 0.8), 60);
  assert.equal(effectiveBackingBpm(75, 0.5), 38);
  assert.equal(effectiveBackingBpm(75, 1.5), 113);
  assert.equal(effectiveBackingBpm(75, 1.6), null);

  assert.deepEqual(computeCoupledBackingSpeed(75, 60), {
    speed: 0.8, effectiveBpm: 60, clamped: false, minBpm: 38, maxBpm: 113,
  });
  assert.deepEqual(computeCoupledBackingSpeed(75, 113), {
    speed: 1.5, effectiveBpm: 113, clamped: false, minBpm: 38, maxBpm: 113,
  });
  assert.deepEqual(computeCoupledBackingSpeed(75, 150), {
    speed: 1.5, effectiveBpm: 113, clamped: true, minBpm: 38, maxBpm: 113,
  });
  assert.deepEqual(computeCoupledBackingSpeed(75, 30), {
    speed: 0.5, effectiveBpm: 38, clamped: true, minBpm: 38, maxBpm: 113,
  });
  assert.equal(computeCoupledBackingSpeed(75, 0), null);

  assert.equal(scoreBaseBpmMismatch(43, 75), 75);
  assert.equal(scoreBaseBpmMismatch(75, 75), null);
  assert.equal(scoreBaseBpmMismatch(75, undefined), null);
  assert.equal(scoreBaseBpmMismatch(75, 0), null);

  assert.equal(formatCompactLoopTime(0), "0:00");
  assert.equal(formatCompactLoopTime(4.95), "0:05");
  assert.equal(formatCompactLoopTime(65.2), "1:05");
  assert.equal(formatCompactLoopTime(-3), "0:00");

  assert.equal(hasMutedPracticeChannel({ audition: 75, backing: 70, metronome: 70 }, { audition: true, backing: true, metronome: true }), false);
  assert.equal(hasMutedPracticeChannel({ audition: 0, backing: 70, metronome: 70 }, { audition: true, backing: true, metronome: true }), true);
  assert.equal(hasMutedPracticeChannel({ audition: 0, backing: 70, metronome: 70 }, { audition: false, backing: true, metronome: true }), false);
  assert.equal(
    formatPracticeVolumeSummary({ audition: 0, backing: 70, metronome: 50 }, { audition: true, backing: true, metronome: true }),
    "伴奏 70% · 吉他 0%（静音） · 节拍 50%",
  );

  // Non-modal dock popovers must NOT block Space/R/[/]/\ hotkeys unless an interactive input is focused.
  assert.ok(PRACTICE_MODAL_BLOCKER_SELECTOR.includes(':not([data-dock-popover="nonmodal"])'));
  assert.equal(isPracticeHotkeyBlocked({ querySelector: () => null }, false), false);
  assert.equal(isPracticeHotkeyBlocked({ querySelector: () => null }, true), true);
  assert.equal(isPracticeHotkeyBlocked({ querySelector: () => ({}) }, false), true);

  // Active TAB bar lookup for Practice quick-edit jump.
  const sampleVisits = [
    { section: 0, bar: 0, start: 2.0, end: 5.0 },
    { section: 0, bar: 1, start: 5.0, end: 8.0 },
    { section: 1, bar: 2, start: 10.0, end: 13.0 },
  ];
  assert.deepEqual(findActiveGuideBar(sampleVisits, 0.5), { section: 0, bar: 0 });
  assert.deepEqual(findActiveGuideBar(sampleVisits, 6.2), { section: 0, bar: 1 });
  assert.deepEqual(findActiveGuideBar(sampleVisits, 9.0), { section: 0, bar: 1 });
  assert.deepEqual(findActiveGuideBar(sampleVisits, 11.5), { section: 1, bar: 2 });
  assert.deepEqual(findActiveGuideBar(sampleVisits, 20.0), { section: 1, bar: 2 });
  assert.equal(findActiveGuideBar(sampleVisits, null), null);
  assert.equal(findActiveGuideBar([], 3.0), null);

  // Unified score/tab BPM bounds (30–240) preserve slow blues (35) and fast metal (220).
  assert.equal(clampScoreBpm(35), 35);
  assert.equal(clampScoreBpm(220), 220);
  assert.equal(clampScoreBpm(10), 30);
  assert.equal(clampScoreBpm(300), 240);

  // 60 FPS backing playhead interpolation scales by speed and wraps cleanly inside A–B loops.
  assert.equal(
    interpolateBackingSeconds({ audioSeconds: 10.0, perfMs: 1000, speed: 0.75, loopRange: null, duration: 60 }, 1200),
    10.15,
  );
  assert.equal(
    interpolateBackingSeconds({ audioSeconds: 59.5, perfMs: 1000, speed: 1.0, loopRange: null, duration: 60 }, 2000),
    60,
  );
  const wrapped = interpolateBackingSeconds(
    { audioSeconds: 15.8, perfMs: 1000, speed: 1.0, loopRange: [10, 16], duration: 60 },
    1500,
  );
  assert.ok(Math.abs(wrapped - 10.3) < 1e-9, `expected loop wrap to 10.3, got ${wrapped}`);

  // B-6: Cursor-driven 2nd-row lookahead scroll.
  // 1) Desktop normal viewport: row 3 (top=420, height=140) anchors with ~1.05x headroom (147px) -> target=273.
  assert.equal(
    computePlayheadScrollTop({ scrollTop: 0, viewportHeight: 760, scrollHeight: 2000, rowTop: 420, rowHeight: 140 }),
    273,
  );
  // 2) Row 1 near top clamps cleanly to 0 (already at 0 -> no scroll).
  assert.equal(
    computePlayheadScrollTop({ scrollTop: 0, viewportHeight: 760, scrollHeight: 2000, rowTop: 120, rowHeight: 140 }),
    null,
  );
  // 3) Short landscape viewport caps headroom at <=28% (or maxHeadroomForRow) to keep lookahead below.
  assert.equal(
    computePlayheadScrollTop({ scrollTop: 0, viewportHeight: 360, scrollHeight: 2000, rowTop: 500, rowHeight: 140 }),
    399, // headroom = min(147, 100.8, 196) = 100.8 -> 500 - 100.8 = 399.2 -> 399
  );
  // 4) A–B loop completely visible inside viewport stays stationary across wraps.
  assert.equal(
    computePlayheadScrollTop({
      scrollTop: 200,
      viewportHeight: 760,
      scrollHeight: 2000,
      rowTop: 540,
      rowHeight: 140,
      loopBounds: { top: 260, bottom: 680 },
    }),
    null,
  );
  // 5) A–B loop taller than viewport still scrolls to follow active row.
  assert.equal(
    computePlayheadScrollTop({
      scrollTop: 200,
      viewportHeight: 500,
      scrollHeight: 2000,
      rowTop: 720,
      rowHeight: 140,
      loopBounds: { top: 260, bottom: 1100 },
    }),
    580, // headroom = min(147, 140, 336) = 140 -> 720 - 140 = 580
  );

  // AI vocal import & diagram-aware phrase fitting regressions:
  // 1) Dense chord phrases (e.g. 《普通朋友》 verse with 9 chord diagrams) must stop merging before
  //    diagram footprints (56px + gap) force an orphan trailing character ("渊") onto a wrapped band.
  const denseVocalJson = JSON.stringify({
    mode: "vocal",
    title: "普通朋友",
    originalKey: "F",
    selectedKey: "E",
    capo: "1",
    parts: [{
      title: "主歌",
      lines: [
        { main: "[F#m7]这是爱" },
        { main: "[^B7sus4]我[E]猜你[Am]早就想要说明白" },
        { main: "[^E]我[Am]觉得自己好失败" },
        { main: "[^E]从[Am]天堂掉落到深渊[F#m11]" },
      ],
    }],
  });
  const preparedVocal = prepareAiImport(denseVocalJson, {
    arranging: false,
    compactPhrases: (score, boundaries) => { fitAiVocalPhrases(score, boundaries, canvas); },
  });
  assert.ok(preparedVocal.score.Lines.length >= 2, "4 dense chord phrases split into >=2 lines instead of over-merging into 1");
  const sampleVoicing = { id: "v", frets: [2, null, 2, 2, 0, 0], fingers: [1, 0, 2, 3, 0, 0] };
  const denseVoicings = Object.fromEntries(
    ["F#m7", "B7sus4", "E", "Am", "F#m11"].map((name) => [name, [sampleVoicing]]),
  );
  const denseDiagramLayout = layoutScore(canvas, preparedVocal.score, {
    mode: "diagram",
    overview: false,
    voicings: denseVoicings,
  });
  const denseRows = scoreEditRows(denseDiagramLayout);
  assert.equal(denseRows.length, preparedVocal.score.Lines.length,
    "every merged line fits in a single diagram band with zero orphan wrap");

  // 2) Inline pinned voicings ([Am7:xx5555], [F#m:x-9-11-11-10-9]), prefix accidentals ([#Fm7-4], [bEm7-5]),
  //    and safety against colon text tags ([Bridge: 2]).
  assert.equal(parseAiPinnedShapeId("xx5555"), "pinned:x-x-5-5-5-5:000000");
  assert.equal(parseAiPinnedShapeId("x-9-11-11-10-9", "013421"), "pinned:x-9-11-11-10-9:013421");
  const pinnedParsed = parseAiScore(JSON.stringify({
    mode: "vocal",
    title: "把位保留",
    parts: [{
      title: "主歌",
      lines: [
        { main: "[#Fm7-4]多无奈 [Am7:xx5555]愿意改变 [F#m:x-9-11-11-10-9]重新 [Bridge: 2]结尾" },
        { main: "纯文本", chords: [{ position: 0, name: "bEm7-5", frets: [null, 6, 7, 6, 7, null], fingers: [0, 1, 3, 2, 4, 0] }] },
        { main: "[Fmaj7#11]" },
      ],
    }],
  }));
  assert.equal(pinnedParsed.Lines[0].Chords.length, 3);
  assert.equal(pinnedParsed.Lines[0].Chords[0].Name, "#Fm7-4");
  assert.equal(pinnedParsed.Lines[0].Chords[1].Name, "Am7");
  assert.equal(pinnedParsed.Lines[0].Chords[1].ShapeId, "pinned:x-x-5-5-5-5:000000");
  assert.deepEqual(pinnedVoicing(pinnedParsed.Lines[0].Chords[1].ShapeId)?.frets, [null, null, 5, 5, 5, 5]);
  assert.equal(pinnedParsed.Lines[0].Chords[2].ShapeId, "pinned:x-9-11-11-10-9:000000");
  assert.ok(pinnedParsed.Lines[0].Text.includes("[Bridge: 2]"));
  assert.equal(pinnedParsed.Lines[1].Chords[0].Name, "bEm7-5");
  assert.equal(pinnedParsed.Lines[1].Chords[0].ShapeId, "pinned:x-6-7-6-7-x:013240");
  assert.deepEqual(unpinnedChordNames(pinnedParsed), ["#Fm7-4", "Fmaj7#11"]);
  assert.ok(missingDiagramWarning(["Fmaj7#11"])?.includes("Fmaj7#11"));
  assert.ok(scorePrompt("vocal").includes("||:") && scorePrompt("vocal").includes("[Am7:xx5555]") && scorePrompt("vocal").includes("arpeggio"));

  // 3) Frontend harmony, degree mode, alternatives, theory parser, barre capsule, blank-slot anchor, & tab overview:
  assert.equal(chordDegreeName("#Fm7-4", "E"), "2m7-4");
  assert.equal(chordDegreeName("bEm7-5", "E"), "7m7-5");
  assert.equal(chordDegreeName("E/#G", "E"), "1/3");
  assert.equal(isBarreChord("#Fm7-4"), false);
  assert.equal(isBarreChord("F#m11"), false);
  assert.equal(isBarreChord("B7sus4"), false);
  const prefixHarmony = analyzeSongHarmony({
    Title: "前置升降号和声", OriginalKey: "E", SelectedKey: "E", Lines: [
      { Text: "测试", AltLyrics: [], Chords: [{ Name: "#Fm7-4", Position: 0, BeforeChar: false }, { Name: "bEm7-5", Position: 1, BeforeChar: false }] },
    ], TabSections: [],
  });
  assert.equal(prefixHarmony.items[0].roman, "ii");
  assert.equal(prefixHarmony.items[1].roman, "vii°");
  assert.ok(chordAlternatives("F#m11").some((item) => item.name === "F#m7"));
  assert.ok(chordAlternatives("#Fm7-4").some((item) => item.name === "F#m7"));
  assert.ok(chordAlternatives("B7sus4").some((item) => item.name === "Bsus4" && item.name !== "B7sus4"));
  assert.ok(chordAlternatives("C#m7b5").some((item) => item.name === "Em/C#" || item.name === "C#dim"));
  const fm74Pitches = parseChordPitches("#Fm7-4");
  assert.ok(fm74Pitches && fm74Pitches.rootPitch === 6 && fm74Pitches.allPitches.includes(11), "#Fm7-4 includes B (11th)");
  const cadd9Pitches = parseChordPitches("Cadd9");
  assert.ok(cadd9Pitches && !cadd9Pitches.allPitches.includes(10), "Cadd9 does not include flat-7");

  // Barre capsule drawing consolidates same-finger barre notes into 2 semicircle arcs + 1 dot instead of 6 separate circles.
  let barreArcs = 0;
  drawChordDiagram({ ...canvasContext, arc() { barreArcs++; } } as unknown as Parameters<typeof drawChordDiagram>[0],
    { id: "F#m7", frets: [2, 4, 2, 2, 2, 2], fingers: [1, 3, 1, 1, 1, 1] }, 0, 0, 7);
  assert.equal(barreArcs, 3, "F#m7 draws 1 barre capsule (2 semicircle arcs) + 1 fretted circle on 5th string");

  // Blank/pickup/trailing chord anchors do not paint floating baseline underline ticks, while on-glyph chords still do.
  const underlineRects: number[] = [];
  const anchorTestLayout = layoutScore(canvas, {
    Title: "锚点横线", TabSections: [{
      Kind: "Intro", Bars: [{ Notes: [], ColumnMetas: [], ChordMarks: [{ Column: 0, Text: "E9" }] }],
    }],
    Lines: [{
      Text: "等待 做", AltLyrics: [],
      Chords: [
        { Name: "E", Position: 0, BeforeChar: false },
        { Name: "Am", Position: 3, BeforeChar: true },
        { Name: "F#m11", Position: 4, BeforeChar: false },
      ],
    }],
  }, {
    mode: "diagram",
    overview: true,
    voicings: { E: [sampleVoicing], Am: [open], "F#m11": [{ id: "m11", frets: [2, null, 2, 2, 0, 0], fingers: [1, 0, 2, 3, 0, 0] }], E9: [{ id: "E9", frets: [0, 2, 0, 1, 0, 2], fingers: [0, 2, 0, 1, 0, 3] }] },
  });
  const overviewItems = scoreOverviewTargets(anchorTestLayout);
  assert.equal(overviewItems.length, 4, "overview includes intro TabSection E9 alongside lyric chords");
  assert.equal(overviewItems[3].line, -1);
  assert.equal(overviewItems[3].name, "E9");
  const dropDOverviewLayout = layoutScore(canvas, {
    Title: "Drop D 总览守卫",
    TabSections: [{
      Kind: "Intro",
      OpenStringMidi: [38, 45, 50, 55, 59, 64],
      Bars: [{ Notes: [], ColumnMetas: [], ChordMarks: [{ Column: 0, Text: "E9" }] }],
    }],
    Lines: [{ Text: "词", AltLyrics: [], Chords: [] }],
  }, {
    mode: "diagram",
    overview: true,
    voicings: { E9: [{ id: "E9", frets: [0, 2, 0, 1, 0, 2], fingers: [0, 2, 0, 1, 0, 3] }] },
  });
  assert.equal(scoreOverviewTargets(dropDOverviewLayout).length, 0,
    "non-standard tuning TabSection ChordMarks must not guess standard-tuned overview diagrams");
  assert.equal(paletteKeyName("#Fm"), "F#m");
  assert.equal(paletteKeyName("bE 大调"), "Eb");
  assert.equal(paletteKeyName("F# 小调"), "F#");

  // 4) UI polish regressions: shared detectBarres (SVG + Canvas parity) & adjacent TAB Slap coalescing:
  assert.deepEqual(detectBarres({ frets: [2, 4, 2, 2, 2, 2], fingers: [1, 3, 1, 1, 1, 1] }),
    [{ fret: 2, from: 0, to: 5, finger: 1 }]);
  assert.deepEqual(detectBarres({ frets: [null, null, 5, 5, 5, 5], fingers: [0, 0, 0, 0, 0, 0] }),
    [{ fret: 5, from: 2, to: 5, finger: 0 }]);
  assert.deepEqual(detectBarres({ frets: [null, 0, 2, 2, 0, 0], fingers: [0, 0, 0, 0, 0, 0] }), []);
  const slapLabels: [string, number][] = [];
  const roundedPills: number[] = [];
  let slapDots = 0;
  const slapTabRows = layoutTabRows({
    ColumnsPerBar: 16,
    Bars: [{
      ColumnCount: 16,
      Notes: [{ Column: 12, StringIndex: 5, Fret: "x" }, { Column: 14, StringIndex: 5, Fret: "x" }],
      ColumnMetas: [{ Column: 12, Strum: "Slap" }, { Column: 14, Strum: "Slap" }],
    }],
  }, 0, 320);
  slapTabRows[0].draw({
    ...tabContext,
    fillText: (text: string, x: number) => { if (text === "打板") slapLabels.push([text, x]); },
    roundRect: (_x: number, _y: number, _w: number, _h: number, r?: number | DOMPointInit | (number | DOMPointInit)[]) => {
      if (typeof r === "number") roundedPills.push(r);
    },
    arc: (_x: number, _y: number, radius: number) => { if (Math.abs(radius - 2.1) < 0.01) slapDots++; },
  }, 0);
  assert.equal(slapLabels.length, 1, "closely spaced consecutive Slap beats coalesce into one centered '打板' label");
  assert.equal(slapDots, 2, "each consecutive Slap beat renders its own centered strike dot");
  assert.deepEqual(roundedPills, [4.5], "TAB section heading badge renders as a rounded pill via roundRect");
  assert.ok(slapLabels[0][1] + 40 <= 320, "coalesced '打板' label stays safely inside the right barline");

  // 5) UX-01 .. UX-05 Batch 1 regressions:
  // UX-01: Compose header save badge distinguishes saved, dirty, saving, and failed states.
  assert.equal(composeSaveBadgeLabel(resolveComposeSaveStatus({ busy: false, draft: null })), "已保存");
  assert.equal(composeSaveBadgeLabel(resolveComposeSaveStatus({ busy: false, draft: { dirty: true, error: false } })), "歌词待保存");
  assert.equal(composeSaveBadgeLabel(resolveComposeSaveStatus({ busy: true, draft: { dirty: true, error: false } })), "保存中…");
  assert.equal(composeSaveBadgeLabel(resolveComposeSaveStatus({ busy: false, draft: { dirty: true, error: true } })), "保存失败 · 重试");

  // UX-02: Legacy/native JSON preflight pinpoints malformed chord entries instead of throwing TypeError on Name.trim().
  assert.throws(
    () => prepareAiImport('{"Lines":[{"Text":"test","Chords":[{"name":"C","Position":0}]}]}', { arranging: false }),
    /第 1 句 · 第 1 个和弦缺少 Name（检测到小写 name，请改为 Name）/,
  );
  assert.throws(
    () => prepareAiImport('{"Lines":[{"Text":"test","Chords":[null]}]}', { arranging: false }),
    /第 1 句 · 第 1 个和弦：和弦项应为对象且不能为空/,
  );
  assert.throws(
    () => prepareAiImport('{"Lines":[{"Text":"test","Chords":[{"Name":"C","Position":9}]}]}', { arranging: false }),
    /第 1 句 · 第 1 个和弦的位置 Position 无效/,
  );
  const nativeTab = (bar: object) => parseAiScore(JSON.stringify({
    TabSections: [{ ColumnsPerBar: 12, Bars: [bar] }],
  }));
  assert.equal(nativeTab({}).TabSections![0].Bars[0].ColumnCount, 12);
  assert.equal(nativeTab({ columnCount: 6 }).TabSections![0].Bars[0].ColumnCount, 6);
  assert.throws(() => nativeTab({ ColumnMetas: [null] }), /第 1 小节 · 第 1 个节奏标记/);
  assert.throws(() => nativeTab({ ColumnCount: 4, ColumnMetas: [{ Column: 4 }] }), /Column 超出/);
  assert.throws(() => nativeTab({ Notes: [{ Column: 12, StringIndex: 1, Fret: "3" }] }), /第 1 个音符/);
  assert.deepEqual(nativeTab({ ColumnMetas: [{ column: 11, isRest: true, Duration: 8 }] })
    .TabSections![0].Bars[0].ColumnMetas, [{ Column: 11, IsRest: true, Duration: 8 }]);
  const validLegacyImport = prepareAiImport(
    '{"Title":"旧谱","Lines":[{"Text":"好😀啊","Chords":[{"Name":"G","Position":0,"BeforeChar":true},{"Name":"Am","Position":1},{"Name":"F","Position":4}]}]}',
    { arranging: false },
  );
  assert.equal(validLegacyImport.chords, 3);
  assert.deepEqual(buildLyricChordPreview(validLegacyImport.score.Lines[0]), [
    { chord: "G", beforeChar: true, text: "" },
    { text: "好" },
    { chord: "Am", beforeChar: false, text: "😀" },
    { text: "啊" },
    { chord: "F", beforeChar: false, text: "" },
  ]);

  // UX-03: Backing alignment draft isolation & empty-input zero-overwrite prevention.
  assert.equal(isBackingAlignDirty("1.2", "88", 1.2, 88), false);
  assert.equal(isBackingAlignDirty("3", "88", 1.2, 88), true);
  assert.equal(isBackingAlignDirty("", "88", 0, 88), true, "clearing a 0s offset input must be flagged dirty");
  assert.equal(parseBackingAlignDraft("", "88").ok, false, "empty offset input must not silently coerce to 0");
  assert.equal(parseBackingAlignDraft("1.2", "").ok, false);
  assert.deepEqual(parseBackingAlignDraft("3", "88"), { ok: true, syncOffset: 3, bpm: 88 });

  // UX-04: Chord picker single primary action distinguishes voicing change vs chord rename vs whole-song scope.
  assert.deepEqual(
    resolveChordPickerPrimaryAction({ existingName: undefined, draftName: "C", hasSelectedVoicing: false, applyAll: false, sameChordCount: 0 }),
    { kind: "insert", label: "保存和弦" },
  );
  assert.deepEqual(
    resolveChordPickerPrimaryAction({ existingName: "C", draftName: "C", hasSelectedVoicing: true, selectedShapeId: "barre-A-C", applyAll: false, sameChordCount: 4 }),
    { kind: "voicing", all: false, label: "应用此把位" },
  );
  assert.deepEqual(
    resolveChordPickerPrimaryAction({ existingName: "C", draftName: "C", hasSelectedVoicing: true, selectedShapeId: "barre-A-C", applyAll: true, sameChordCount: 4 }),
    { kind: "voicing", all: true, label: "应用把位（全曲 4 处）" },
  );
  assert.deepEqual(
    resolveChordPickerPrimaryAction({ existingName: "C", draftName: "C", hasSelectedVoicing: true, selectedShapeId: "pinned:x-3-2-0-1-0:032010", applyAll: true, sameChordCount: 4 }),
    { kind: "voicing", all: false, label: "应用此把位" },
  );
  assert.deepEqual(
    resolveChordPickerPrimaryAction({ existingName: "Cmaj7", draftName: "Cmaj7", hasSelectedVoicing: false, applyAll: false, sameChordCount: 1 }),
    { kind: "keep", label: "保存和弦" },
  );

  // 6) UX-06 .. UX-16 Batch 2 & mobile regressions:
  // UX-06: Practice -> Edit locates paused pure-TAB bar and rejects stale song/revision cursors.
  assert.deepEqual(
    resolvePracticeEditTarget({
      scoreId: "song-a",
      revision: 3,
      hasBacking: false,
      tabSectionCount: 2,
      showTabs: true,
      hasLyricContent: false,
      defaultTabSection: 0,
      clockSeconds: null,
      tabCursor: { id: "song-a", revision: 3, section: 0, bar: 7, column: 2 },
    }),
    { kind: "tab", section: 0, bar: 7 },
  );
  assert.deepEqual(
    resolvePracticeEditTarget({
      scoreId: "song-b",
      revision: 1,
      hasBacking: false,
      tabSectionCount: 1,
      showTabs: true,
      hasLyricContent: false,
      defaultTabSection: 0,
      clockSeconds: null,
      tabCursor: { id: "song-a", revision: 3, section: 0, bar: 7, column: 0 },
    }),
    { kind: "tab", section: 0, bar: 0 },
    "switching songs must never reuse the previous song's TAB bar cursor",
  );
  assert.deepEqual(
    resolvePracticeEditTarget({
      scoreId: "song-a",
      revision: 4,
      hasBacking: true,
      tabSectionCount: 1,
      showTabs: true,
      hasLyricContent: true,
      defaultTabSection: 0,
      guideVisits: [{ section: 0, bar: 5, start: 10, end: 14 }],
      clockSeconds: 12.5,
      tabCursor: { id: "song-a", revision: 4, section: 0, bar: 1, column: 0 },
    }),
    { kind: "tab", section: 0, bar: 5 },
    "scores with backing continue to use the shared audio clock guide",
  );

  // UX-07: Explicit mixed-score primary transport mode stays independent of window/scroll height.
  assert.deepEqual(
    resolvePracticeTransportKind({ hasBacking: false, hasLyricContent: true, hasVisibleTabs: true, preferredMixedMode: "scroll" }),
    { kind: "scroll", canChooseMixedMode: true },
  );
  assert.deepEqual(
    resolvePracticeTransportKind({ hasBacking: false, hasLyricContent: true, hasVisibleTabs: true, preferredMixedMode: "tab" }),
    { kind: "tab", canChooseMixedMode: true },
  );
  assert.deepEqual(
    resolvePracticeTransportKind({ hasBacking: false, hasLyricContent: false, hasVisibleTabs: true, preferredMixedMode: "scroll" }),
    { kind: "tab", canChooseMixedMode: false },
  );
  assert.deepEqual(
    resolvePracticeTransportKind({ hasBacking: true, hasLyricContent: true, hasVisibleTabs: true, preferredMixedMode: "tab" }),
    { kind: "backing", canChooseMixedMode: false },
  );

  // UX-09: Bulk multi-line lyrics preview accurately counts lyric lines and section headers.
  assert.deepEqual(
    summarizeBulkLyricsDraft("[ti:样例]\n作词：测试\n[主歌]\n第一句\n[00:12.00]第二句\n\n--- 副歌 ---\n第三句\n第四句\n"),
    { lineCount: 4, sectionCount: 2, sections: ["主歌", "副歌"] },
  );

  // UX-11: Contextual footer status accurately reflects workspace & active position.
  assert.equal(resolveWorkspaceStatusText({ mode: "compose" }), "就绪 · 请选择曲谱或新建、导入曲目。");
  assert.equal(
    resolveWorkspaceStatusText({ mode: "compose", scoreTitle: "普通朋友", totalLineCount: 12, nonEmptyLineCount: 12, selectedLineIndex: 2, selectedPartTitle: "主歌一" }),
    "写谱 · 《普通朋友》 · 主歌一 · 第 3/12 句",
  );
  assert.equal(
    resolveWorkspaceStatusText({ mode: "practice", scoreTitle: "指弹独奏", practiceTabLabel: "前奏", practiceTabBar: 7, practiceTabPaused: true }),
    "练琴 · 《指弹独奏》 · 前奏 · 第 8 小节（已暂停）",
  );
  assert.ok(resolveWorkspaceStatusText({ mode: "drill" }).startsWith("每日练功"));

  // UX-14: Practice song-stepping scope badge prioritizes setlist and explains filter/boundary limits.
  const setlistScope = describeSongNavigationScope({
    rehearsalActive: true, rehearsalIndex: 1, rehearsalCount: 5,
    rehearsalPrevTitle: "第一首", rehearsalNextTitle: "第三首",
    query: "测试", favoritesOnly: true, backingOnly: false, category: "弹唱",
    total: 1, position: 1,
  });
  assert.equal(setlistScope.badge, "曲单 · 2/5");
  assert.equal(setlistScope.filtered, false);
  const singleSearchScope = describeSongNavigationScope({
    rehearsalActive: false, rehearsalIndex: -1, rehearsalCount: 0,
    query: "普通朋友", favoritesOnly: false, backingOnly: false, category: "",
    total: 1, position: 1,
  });
  assert.equal(singleSearchScope.badge, "搜索 · 1/1");
  assert.equal(singleSearchScope.filtered, true);
  assert.match(singleSearchScope.nextHint, /清除筛选/);
  const outsideFilterScope = describeSongNavigationScope({
    rehearsalActive: false, rehearsalIndex: -1, rehearsalCount: 0,
    query: "", favoritesOnly: true, backingOnly: false, category: "",
    total: 12, position: null,
  });
  assert.equal(outsideFilterScope.badge, "收藏外 · 共 12 首");
  assert.equal(outsideFilterScope.outsideScope, true);
  anchorTestLayout.pages[0].forEach((block) => {
    if (!block.lyricRow) return;
    block.draw({
      ...canvasContext,
      fillRect(_x: number, _y: number, w: number, h: number) { if (w === 6 && h === 1) underlineRects.push(w); },
    } as unknown as Parameters<typeof block.draw>[0], 0);
  });
  assert.equal(underlineRects.length, 1, "only the on-character chord '等' paints a 6x1 baseline underline; pickup & trailing anchors stay clean");

  // UX-17: Screen reflow reading mode vs original 840px layout & export isolation.
  assert.equal(resolveScreenReflowWidth({ readingMode: "original", viewportWidth: 390, a4: false }), undefined);
  assert.equal(resolveScreenReflowWidth({ readingMode: "reflow", viewportWidth: 390, a4: true }), undefined);
  assert.equal(resolveScreenReflowWidth({ readingMode: "reflow", viewportWidth: 390, a4: false }), 384);
  assert.equal(resolveScreenReflowWidth({ readingMode: "reflow", viewportWidth: 280, a4: false }), 320);
  assert.equal(resolveScreenReflowWidth({ readingMode: "reflow", viewportWidth: 900, a4: false }), 640);

  {
    const mixedScore: Score = {
      Title: "随屏阅读验证曲",
      Artist: "测试",
      SelectedKey: "C",
      ColumnMode: 2,
      ShowChordGuide: true,
      Lines: [
        {
          PartTitle: "主歌",
          RepeatCount: 2,
          Text: "等待我随时随地在等待做你感情上的依赖没有任何的疑问",
          AltLyrics: ["这是第二遍叠行歌词在窄屏下仍然按字对齐显示"],
          Chords: [
            { Name: "C", Position: 0, BeforeChar: true },
            { Name: "Am7", Position: 3, BeforeChar: false },
            { Name: "Fmaj7", Position: 11, BeforeChar: false },
            { Name: "G7", Position: 19, BeforeChar: false },
          ],
        },
      ],
      TabSections: [
        {
          Title: "前奏",
          Kind: "Intro",
          TimeSignature: "4/4",
          ColumnsPerBar: 8,
          Bars: [
            {
              ColumnCount: 8,
              RepeatStart: true,
              Notes: [
                { Column: 0, StringIndex: 4, Fret: "3", LinkToNext: "HammerOn" },
                { Column: 1, StringIndex: 4, Fret: "5" },
                { Column: 4, StringIndex: 2, Fret: "0" },
              ],
              ColumnMetas: [],
            },
            {
              ColumnCount: 16,
              Notes: Array.from({ length: 12 }, (_, col) => ({
                Column: col,
                StringIndex: col % 4,
                Fret: String(5 + (col % 7)),
                Technique: col === 3 ? "BendFull" : "None",
              })),
              ColumnMetas: [],
            },
            {
              ColumnCount: 8,
              RepeatEnd: true,
              RepeatCount: 2,
              Notes: [
                { Column: 0, StringIndex: 5, Fret: "3" },
                { Column: 4, StringIndex: 1, Fret: "1" },
              ],
              ColumnMetas: [],
            },
          ],
        },
      ],
    };
    const fakeCanvas = { getContext: () => canvasContext } as unknown as HTMLCanvasElement;
    const sampleVoicings = {
      C: [{ id: "c-open", frets: [null, 3, 2, 0, 1, 0], fingers: [0, 3, 2, 0, 1, 0] }],
      Am7: [{ id: "am7-open", frets: [null, 0, 2, 0, 1, 0], fingers: [0, 0, 2, 0, 1, 0] }],
      Fmaj7: [{ id: "fmaj7-open", frets: [null, null, 3, 2, 1, 0], fingers: [0, 0, 3, 2, 1, 0] }],
      G7: [{ id: "g7-open", frets: [3, 2, 0, 0, 0, 1], fingers: [3, 2, 0, 0, 0, 1] }],
    };
    const original = layoutScore(fakeCanvas, mixedScore, {
      voicings: sampleVoicings, mode: "first-diagram", overview: true, columnMode: 2,
    });
    const reflow390 = layoutScore(fakeCanvas, mixedScore, {
      voicings: sampleVoicings, mode: "first-diagram", overview: true, columnMode: 1, screenWidth: 384,
    });
    assert.equal(original.paperWidth, 840);
    assert.equal(original.isReflow, false);
    assert.equal(reflow390.paperWidth, 384);
    assert.equal(reflow390.isReflow, true);

    // 1) Long line wraps into multiple bands on 384px while preserving every chord index & stacked verse.
    const reflowRows = scoreEditRows(reflow390, undefined, true);
    const primaryRows = reflowRows.filter((row) => row.verse === 0);
    const altRows = reflowRows.filter((row) => row.verse === 1);
    assert.ok(primaryRows.length >= 2, `expected long lyric to wrap on 384px, got ${primaryRows.length} rows`);
    assert.ok(altRows.length >= 1, "stacked verse rows remain editable in reflow mode");
    const chordIndices = new Set(primaryRows.flatMap((row) => row.chords.map((c) => c.index)));
    assert.deepEqual([...chordIndices].sort((a, b) => a - b), [0, 1, 2, 3], "all 4 chords including BeforeChar preserved");

    // 2) Overview chord diagrams fit inside 384px without overflowing right edge.
    const overviewBoxes = scoreOverviewTargets(reflow390);
    assert.equal(overviewBoxes.length, 4);
    assert.ok(overviewBoxes.every((box) => box.x >= 0 && box.x + box.width <= 100.1));

    // 3) TAB reflow packs at most 1–2 bars per visual row and keeps playhead boxes inside 0..100%.
    const tabBoxes = tabPreviewBoxes(reflow390, 0);
    assert.ok(tabBoxes.length >= 3, "all 3 TAB bars present in reflow boxes");
    const rowBuckets = new Map<number, number>();
    for (const box of tabBoxes) {
      assert.ok(box.xPercent >= 0 && box.xPercent + box.widthPercent <= 100.2, "TAB box fits inside reflow paper width");
      const rowKey = Math.round(box.yPercent * 10);
      rowBuckets.set(rowKey, (rowBuckets.get(rowKey) ?? 0) + 1);
    }
    assert.ok([...rowBuckets.values()].every((count) => count <= 2), "reflow TAB packs at most 1–2 bars per row");

    // 4) Hit-testing on reflow layout accurately resolves both TAB and lyric blocks.
    const firstTabBox = tabBoxes[0];
    const tabHit = hitTestScore(reflow390, (firstTabBox.yPercent + firstTabBox.heightPercent / 2) / 100, undefined, 0.5);
    assert.equal(tabHit?.kind, "tab");
    const firstLyricRow = primaryRows[0];
    const lyricHit = hitTestScore(reflow390, firstLyricRow.lyricTop / 100, undefined, 0.5);
    assert.equal(lyricHit?.kind, "line");
    assert.equal(lyricHit?.lineIndex, 0);
  }

  // C-5 & A-4: Bounded serial queue executes rapid compose edits in order without dropping clicks.
  assert.equal(describeComposeCommand("edit_score_header", { edit: { kind: "bpm", value: 90 } }), "修改 BPM");
  assert.equal(describeComposeCommand("edit_chord", { edit: { kind: "remove" } }), "删除和弦");
  assert.equal(describeComposeCommand("move_chord", {}), "移动和弦");
  void (async () => {
    const queue = createSerialQueue();
    const order: number[] = [];
    const tasks = Array.from({ length: 7 }, (_, index) => queue.enqueue(async () => {
      if (index === 0) await new Promise((resolve) => setTimeout(resolve, 10));
      order.push(index);
      return index;
    }));
    assert.equal(queue.pendingCount(), 6);
    assert.deepEqual(await Promise.all(tasks), [0, 1, 2, 3, 4, 5, 6]);
    assert.deepEqual(order, [0, 1, 2, 3, 4, 5, 6]);
    const failed = queue.enqueue(async () => { throw new Error("failed"); });
    const continued = queue.enqueue(async () => 8);
    await assert.rejects(failed, /failed/);
    assert.equal(await continued, 8);
    const limited = createSerialQueue(0);
    const first = limited.enqueue(async () => 1);
    await assert.rejects(limited.enqueue(async () => 2), /未执行/);
    assert.equal(await first, 1);
    const current = { id: "A", revision: 3 };
    assert.equal(matchesEditTarget({ id: "A" }, current), true);
    assert.equal(matchesEditTarget({ id: "B" }, current), false);
    assert.equal(matchesEditTarget({ id: "A", revision: 2 }, current), false);
    assert.equal(matchesEditTarget(current, null), false);
    assert.equal(matchesEditTarget(current, current), true);
    await runToneServiceTests();
    await testRealAuxiliaryStoresRestoreIsolation();
  })().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
