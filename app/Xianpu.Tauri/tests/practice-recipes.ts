
import assert from "node:assert/strict";
import { createDrillAudioLease } from "../src/drill-audio-focus";
import { androidLearningFretWindow, drillPreferredFrets } from "../src/platform/android-fretboard";
import { layoutTabRows } from "../src/tab";
import { buildWorkbookScore } from "../src/theory-drill-log";
import {
  cagedShapeMeta, defaultDrillPosition, drillBoardConstraint, drillBoardSpotlight, drillPlaybackRange, drillPresets, drillScore, drillTimeline, followsBoardScale, generateDrill,
  pinnedCagedLetter, resolveDrillPreset, resolveDrillShape, supportsDrill3nps, usesDrillPosition, type DrillPositionBounds,
} from "../src/theory-drill";
import { cagedPositions, MAX_FRET, pitchClass, scalePitches, threeNotePositions } from "../src/theory";
import { guitarTunings } from "../src/tunings";

const std = guitarTunings.standard.midi;
const get = (id: string) => {
  const preset = drillPresets.find((item) => item.id === id);
  assert.ok(preset, id);
  return preset;
};
const pent = get("u1_box_pent");
const numeric = threeNotePositions(0, "major", std)[0];
const boundsOf = (frets: number[]): DrillPositionBounds => [Math.min(...frets), Math.max(...frets)];
const numericBounds = boundsOf(numeric.frets.flat());
assert.equal(supportsDrill3nps(pent), false);
assert.deepEqual(generateDrill(resolveDrillPreset(pent, { position: "ThreeNotesPerString" }), 0, std, numeric.id, numericBounds), []);
const followPent = generateDrill(pent, 0, std, numeric.id, numericBounds);
assert.ok(followPent.length > 0);
assert.ok(followPent.every(({ notes }) => notes.every((n) => scalePitches(0, "major_pent").has(pitchClass(n.midi)))));
const highCaged = cagedPositions(0, "major", std).find((shape) => shape.id === "A:12")!;
const highBounds = boundsOf(highCaged.frets.flat());
const minorSequence = generateDrill(get("u2_27_mpent_seq3"), 0, std, highCaged.id, highBounds);
assert.ok(minorSequence.length > 0);
assert.ok(minorSequence.every(({ notes }) => notes.every((n) => n.fret >= highBounds[0] && n.fret <= highBounds[1])));
assert.equal(usesDrillPosition(get("u1_slide_major")), false);
assert.equal(usesDrillPosition(get("u6_61_ds_3rd_12")), false);
assert.equal(usesDrillPosition(get("u2_shape_chain")), false);

// Dedicated 5-shape CAGED lessons stay pinned even when stale fretboard bounds point elsewhere.
const staleOtherBounds: DrillPositionBounds = [10, 13];
const shapeRanges = new Set<string>();
for (const meta of cagedShapeMeta) {
  const shapePreset = get(meta.presetId);
  assert.equal(pinnedCagedLetter(shapePreset.position), meta.letter);
  const steps = generateDrill(shapePreset, 0, std, "D:0", staleOtherBounds);
  assert.ok(steps.length >= 24, meta.presetId);
  const frets = steps.flatMap((step) => step.notes.map((n) => n.fret));
  const resolved = resolveDrillShape(shapePreset, 0, std, "D:0", staleOtherBounds);
  assert.equal(resolved?.letter, meta.letter);
  assert.equal(Math.min(...frets), resolved?.bounds[0]);
  assert.equal(Math.max(...frets), resolved?.bounds[1]);
  shapeRanges.add(`${Math.min(...frets)}-${Math.max(...frets)}`);
}
assert.equal(shapeRanges.size, 5, "five CAGED shape drills cover 5 distinct fret spans in C major");

const chainPreset = get("u2_shape_chain");
const chainSteps = generateDrill(chainPreset, 0, std);
assert.ok(chainSteps.length >= 75, "5-shape serpentine chain spans full neck");
const chainMarkers = chainSteps.flatMap((step) => step.marker ? [step.marker] : []);
assert.deepEqual(chainMarkers, ["Mi(C)", "Sol(A)", "La(G)", "Ti(E)", "Re(D)"]);
const chainScore = drillScore(chainPreset, 0, std, chainPreset.bpm, chainSteps);
assert.ok(chainScore.TabSections[0].Bars.some((bar) => bar.Marker === "Mi(C)"));
assert.ok(chainScore.TabSections[0].Bars.some((bar) => bar.Marker === "Re(D)"));

for (const minorId of ["u1_box_mpent", "u1_box_minor", "u1_box_blues"] as const) {
  const minorPreset = get(minorId);
  const minorSteps = generateDrill(minorPreset, 9, std, "G:0");
  assert.ok(minorSteps.length >= 16, minorId);
  assert.ok(minorSteps.every((step) => step.notes.every((n) => scalePitches(9, minorPreset.scale).has(pitchClass(n.midi)))), minorId);
}

// Five-shape drills adapt to the fretboard's selected scale (Direction 1), while fixed lessons keep their teaching scale.
const solPreset = get("u2_shape_sol");
assert.equal(followsBoardScale(solPreset), true);
assert.equal(followsBoardScale(chainPreset), true);
assert.equal(followsBoardScale(get("u2_27_mpent_seq3")), false);
const dMinorSol = resolveDrillPreset(solPreset, undefined, "natural_minor");
assert.equal(dMinorSol.scale, "natural_minor");
const dMinorSolSteps = generateDrill(dMinorSol, 2, std, "A");
assert.ok(dMinorSolSteps.length >= 24);
assert.ok(dMinorSolSteps.every((step) => step.notes.every((n) => scalePitches(2, "natural_minor").has(pitchClass(n.midi)))));
assert.equal(resolveDrillPreset(solPreset, undefined, "chromatic").scale, "major");
assert.equal(resolveDrillPreset(get("u2_27_mpent_seq3"), undefined, "major").scale, "minor_pent");
const minorShapeBook = buildWorkbookScore([solPreset.id], 2, std, "A", {}, undefined, { boardScale: "natural_minor" });
assert.ok(minorShapeBook.TabSections[0].Title.includes("自然小调"));
assert.deepEqual(minorShapeBook.TabSections[0].Bars, drillScore(dMinorSol, 2, std, dMinorSol.bpm, dMinorSolSteps).TabSections[0].Bars);

// Board coordinate locks: non-positional / fixed-window drills turn CAGED off; 5-shape chain locks to full CAGED map.
assert.equal(drillBoardConstraint(get("u1_spider_1234")), "off");
assert.equal(drillBoardConstraint(get("u1_slide_mpent")), "off");
assert.equal(drillBoardConstraint(get("u5_58_cof_pent")), "off");
assert.equal(drillBoardConstraint(get("u6_61_ds_3rd_12")), "off");
assert.equal(drillBoardConstraint(get("u2_shape_chain")), "caged-all");
assert.equal(drillBoardConstraint(solPreset), "none");
assert.equal(drillBoardConstraint(get("u1_box_pent")), "none");
assert.equal(drillBoardConstraint(get("u1_3nps_major")), "none");
assert.equal(drillBoardConstraint(resolveDrillPreset(get("u1_spider_1234"), { position: defaultDrillPosition })), "none");

// Fretboard spotlight highlights active window for fixed-window drills and active note path for slides/double stops.
const spiderSpot = drillBoardSpotlight(get("u1_spider_1234"), 0, std, "", undefined, { fixedWindowStartFret: 7 });
assert.deepEqual(spiderSpot, { kind: "window", minFret: 7, maxFret: 10, label: "7–10 品", chromatic: true });
const cofSpot = drillBoardSpotlight(get("u5_58_cof_pent"), 0, std, "", undefined, { fixedWindowStartFret: 5 });
assert.deepEqual(cofSpot, { kind: "window", minFret: 5, maxFret: 8, label: "5–8 品", chromatic: false });
const dsPreset = get("u6_61_ds_3rd_12");
const dsSteps = generateDrill(dsPreset, 0, std);
const dsSpot = drillBoardSpotlight(dsPreset, 0, std, "", undefined, undefined, dsSteps);
assert.equal(dsSpot?.kind, "notes");
assert.ok(dsSpot?.kind === "notes" && dsSpot.keys.size > 0 && [...dsSpot.keys].every((key) => key.startsWith("4:") || key.startsWith("5:")));
assert.equal(drillBoardSpotlight(solPreset, 0, std, "A"), null);

const nps = get("u1_3nps_major");
const npsSteps = generateDrill(resolveDrillPreset(nps), 0, std);
assert.equal(npsSteps.length, 34);
for (let string = 0; string < 6; string++) {
  assert.equal(npsSteps.slice(0, 18).filter((step) => step.notes[0].string === string).length, 3);
}
const npsPage = buildWorkbookScore([nps.id], 0, std, "", { [nps.id]: 110 });
assert.equal(npsPage.Bpm, 110);
assert.deepEqual(npsPage.TabSections[0].Bars, drillScore(nps, 0, std, 110, npsSteps).TabSections[0].Bars);
const recipe = { position: "FixedWindow5To8", subdivision: 3, accent: "OffbeatUpbeat" };
const printOptions = { fixedWindowStartFret: 7 };
const edited = resolveDrillPreset(pent, recipe);
const expectedPage = drillScore(edited, 0, std, 81, generateDrill(edited, 0, std, highCaged.id, highBounds, printOptions));
const workbook = buildWorkbookScore([nps.id, pent.id], 0, std, highCaged.id, { [pent.id]: 81 }, undefined, {
  positionBounds: highBounds, recipes: { [pent.id]: recipe }, optionsByPreset: { [pent.id]: printOptions },
});
assert.equal(workbook.Bpm, undefined, "a mixed-tempo print workbook has no misleading global tempo");
assert.deepEqual(workbook.TabSections[1].Bars, expectedPage.TabSections[0].Bars);
assert.equal(workbook.TabSections[1].ColumnsPerBar, 12);
assert.ok(workbook.TabSections[1].Title.endsWith("81 BPM"));

for (const [id, size, alternate] of [["u4_51_triad_down", 3, false], ["u4_57_7th_alt_down", 4, true]] as const) {
  const steps = generateDrill(get(id), 0, std);
  const lowest: number[] = [];
  for (let i = 0; i < steps.length; i += size) {
    const pitches = steps.slice(i, i + size).map((s) => s.notes[0].midi);
    assert.equal(pitches.length, size);
    lowest.push(Math.min(...pitches));
    const desc = !alternate || i / size % 2 === 0;
    assert.ok(pitches.slice(1).every((midi, n) => desc ? midi < pitches[n] : midi > pitches[n]));
  }
  assert.ok(lowest.length > 1);
  assert.ok(lowest.slice(1).every((midi, i) => midi < lowest[i]), id);
}
const roll = generateDrill(get("u3_44_skip_4th_1"), 0, std);
assert.ok(roll.length >= 4);
for (let index = 0; index < roll.length; index += 2) {
  const [a, b] = [roll[index].notes[0], roll[index + 1].notes[0]];
  assert.equal(a.fret, b.fret);
  assert.ok(a.fret > 0);
  assert.equal(Math.abs(a.string - b.string), 1);
  assert.equal(Math.abs(a.midi - b.midi), 5);
}

const five = resolveDrillPreset(get("u2_39_seq5"), { position: defaultDrillPosition });
const fiveSteps = generateDrill(five, 0, std);
assert.equal(fiveSteps.length, 65);
const tail = drillTimeline(five, fiveSteps);
assert.equal(tail.length, 80);
assert.equal(tail.filter((step) => step.notes.length === 0).length, 15);
assert.ok(tail.filter((step) => step.beat).every((step, index) => step === tail[index * five.subdivision]));
const slice = drillPlaybackRange(five, fiveSteps, [4, 4]);
assert.equal(slice.first, 64);
assert.equal(slice.sequence.length, 16);
assert.deepEqual(slice.sequence, tail.slice(64));
assert.equal(drillPlaybackRange(five, fiveSteps, [3, 4]).sequence.length, 32);
assert.equal(drillPlaybackRange(five, [], null).sequence.length, 0);
const tailScore = drillScore(five, 0, std, five.bpm, fiveSteps).TabSections[0].Bars[4];
assert.deepEqual(tailScore.ColumnMetas.map((m) => m.IsRest), slice.sequence.map((s) => s.notes.length === 0));
assert.ok(tailScore.ColumnMetas.every((meta) => meta.Duration === 16));

const focus = [13, 17];
const follow = drillPreferredFrets(focus, { notes: [{ fret: 1 }] }, { notes: [{ fret: 3 }] });
const playingWindow = androidLearningFretWindow("auto", follow, undefined, MAX_FRET);
assert.ok(playingWindow[0] <= 1 && playingWindow[1] >= 3);
assert.deepEqual(androidLearningFretWindow(12, follow, undefined, MAX_FRET), [12, 17]);
assert.equal(drillPreferredFrets(focus, { notes: [{ fret: 16 }] }), focus);

// Borrowed chord tones and chromatic approaches, indexed by their grid position.
const outside: Record<string, Record<number, number>> = {
  LickAfterHours: { 12: 8, 13: 9, 19: 11, 22: 2 },
  LickNightTrain: { 17: 8, 31: 11, 42: 4, 52: 8 },
};

let cases = 0;
for (const preset of drillPresets) for (let root = 0; root < 12; root++) for (const { midi: tuning } of Object.values(guitarTunings)) {
  const board = cagedPositions(root, "major", tuning)[0];
  const choices = [
    preset,
    resolveDrillPreset(preset, { position: defaultDrillPosition }),
    resolveDrillPreset(preset, { position: "FixedWindow5To8" }),
    ...(supportsDrill3nps(preset) ? [resolveDrillPreset(preset, { position: "ThreeNotesPerString" })] : []),
  ];
  for (const choice of choices) {
    const steps = generateDrill(choice, root, tuning, board?.id, board && boundsOf(board.frets.flat()), { fixedWindowStartFret: 7 });
    for (const [stepIdx, step] of steps.entries()) for (const note of step.notes) {
      assert.equal(note.midi, tuning[note.string] + note.fret);
      assert.ok(note.fret >= 0 && note.fret <= MAX_FRET);
      if (choice.pattern === "EnclosureTriad" && stepIdx % 4 !== 3) continue;
      if (choice.pattern === "LickPart11DorianJazz" && !step.accent) continue;
      const interval = outside[choice.pattern]?.[stepIdx];
      if (interval !== undefined) {
        assert.equal(pitchClass(note.midi - root), interval);
        continue;
      }
      assert.ok(scalePitches(step.key ?? root, choice.scale).has(pitchClass(note.midi)), choice.id);
    }
    const timeline = drillTimeline(choice, steps);
    assert.equal(timeline.length % (4 * choice.subdivision), 0);
    assert.equal(drillScore(choice, root, tuning, choice.bpm, steps).TabSections[0].Bars.length, timeline.length / (4 * choice.subdivision));
    cases++;
  }
}
for (const width of [128, 320, 768, 1440]) {
  const section = drillScore(five, 0, std, five.bpm, fiveSteps).TabSections[0];
  const boxes = layoutTabRows(section, 0, width).flatMap((row) => row.boxes);
  for (let i = 0; i < tail.length; i++) {
    const bar = Math.floor(i / 16), col = i % 16;
    assert.equal(boxes.filter((box) => box.bar === bar && box.first <= col && col < box.end).length, 1);
  }
}
console.log("DRILL_SHARED_RECIPES_TIMING_AND_RENDER_PASS", cases);

async function focusHandoff() {
  let current = "old";
  let settleOld!: () => void;
  let queue = Promise.resolve();
  const events: string[] = [];
  const acquire = (id: string, deferred = Promise.resolve()) => {
    const next = queue.then(() => deferred).then(() => { events.push(id + ":acquire"); });
    queue = next;
    return next;
  };
  const release = (id: string) => { queue = queue.then(() => { events.push(id + ":release"); }); };
  const old = createDrillAudioLease(() => current === "old",
    () => acquire("old", new Promise<void>((done) => { settleOld = done; })), () => release("old"));
  const oldPending = old.acquire();
  current = "new";
  old.release(); // must enqueue now; AudioContext.close() may resolve much later
  const next = createDrillAudioLease(() => current === "new", () => acquire("new"), () => release("new"));
  const newPending = next.acquire();
  settleOld();
  assert.equal(await oldPending, false);
  assert.equal(await newPending, true);
  old.release(); // late or repeated cleanup is a no-op
  assert.equal(await old.acquire(), false); // stale resume must not acquire again
  await queue;
  assert.deepEqual(events, ["old:acquire", "old:release", "new:acquire"]);
  console.log("DRILL_MOCK_AUDIO_FOCUS_HANDOFF_PASS");
}
void focusHandoff().catch((error) => { console.error(error); process.exitCode = 1; });
