import type { Score } from "./score";
import type { TabBar, TabNote } from "./tab";
import { guitarTunings, noteName } from "./tunings";

const openStrings = guitarTunings.standard.midi;
const boundaries = ["NaturalHarmonic", "ArtificialHarmonic", "PinchHarmonic", 4, 5, 16];
const hasLink = (note: TabNote) => note.LinkToNext !== undefined && note.LinkToNext !== "None" && note.LinkToNext !== 0;

function notesAtColumns(bar: TabBar) {
  const events = new Map<number, TabNote[]>();
  for (const meta of bar.ColumnMetas ?? []) {
    if (meta.IsRest) events.set(meta.Column, []);
  }
  const rests = new Set(events.keys());
  for (const note of bar.Notes) {
    if (rests.has(note.Column)) continue;
    const notes = events.get(note.Column);
    if (notes) notes.push(note);
    else events.set(note.Column, [note]);
  }
  return [...events].sort(([left], [right]) => left - right);
}

export function refingerArrangement(score: Score, minFret: number, maxFret: number) {
  let changed = 0;
  const preferred = Number.isInteger(minFret) && Number.isInteger(maxFret) && minFret >= 0 && maxFret <= 24 && minFret <= maxFret;
  for (const section of score.TabSections) {
    const custom = section.OpenStringMidi;
    const tuning = custom?.length === 6 && custom.every((midi) => Number.isInteger(midi) && midi >= 0 && midi <= 127)
      ? custom : openStrings;
    let previous: { note: TabNote; fret: number; column: number } | undefined;
    let offset = 0;
    for (const bar of section.Bars) {
      const columns = bar.ColumnCount || section.ColumnsPerBar || 8;
      for (const [column, notes] of notesAtColumns(bar)) {
        const note = notes[0];
        if (notes.length !== 1 || !/^\d+$/.test(note.Fret) || note.StringIndex < 0 || note.StringIndex > 5
          || boundaries.includes(note.Technique ?? "")) {
          previous = undefined;
          continue;
        }
        let fret = Number(note.Fret);
        const position = offset + column;
        const lastFret = previous?.fret ?? fret;
        const jump = Math.abs(fret - lastFret);
        const nearPrevious = previous && position - previous.column <= Math.max(4, columns);
        if ((!previous || !hasLink(previous.note)) && !hasLink(note) && !note.GraceFret
          && (fret > 24 || (nearPrevious && jump >= 6))) {
          const pitch = tuning[5 - note.StringIndex] + fret;
          let best: { string: number; fret: number; cost: number } | undefined;
          for (let string = 0; string < 6; string++) {
            const candidate = pitch - tuning[5 - string];
            if (candidate < 1 || candidate > (fret > 24 ? 24 : 21) || (fret <= 24 && string > 3)) continue;
            const distance = Math.abs(candidate - lastFret);
            if (fret <= 24 && (distance > 4 || jump - distance < 3)) continue;
            const outside = preferred && (candidate < minFret || candidate > maxFret);
            const cost = distance * 10 + Number(outside) * 12 + Number(string > 2) * 6
              + Math.abs(string - (previous?.note.StringIndex ?? note.StringIndex)) * 2;
            if (!best || cost < best.cost) best = { string, fret: candidate, cost };
          }
          if (best) {
            note.StringIndex = best.string;
            note.Fret = String(best.fret);
            fret = best.fret;
            changed++;
          }
        }
        previous = { note, fret, column: position };
      }
      offset += columns;
    }
  }
  return changed;
}

const roots: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const pitchClass = (pitch: number) => (pitch % 12 + 12) % 12;

function readPitch(token: string) {
  const match = /^([A-G])([#b]?)(.*)$/i.exec(token.trim().replaceAll("♯", "#").replaceAll("♭", "b"));
  if (!match) return undefined;
  const base = roots[match[1].toUpperCase()];
  return { pitch: pitchClass(base + (match[2] === "#" ? 1 : match[2].toLowerCase() === "b" ? -1 : 0)), suffix: match[3] };
}

function chordPitches(name: string) {
  const [chord, bass] = name.trim().split("/");
  const token = readPitch(chord);
  if (!token) return undefined;
  const quality = token.suffix.replace(/^M(?=\d)/, "maj").toLowerCase();
  if (!/^(?:maj|min|m|dim|aug|sus[24]?|add|ø|°|\+)?(?:\d+)?(?:[b#-]\d+)?$/.test(quality)) return undefined;
  const minor = /^m(?!aj)|^min|^dim|^[ø°]/.test(quality);
  const intervals = [0];
  if (quality.includes("sus2")) intervals.push(2);
  else if (quality.includes("sus")) intervals.push(5);
  else if (quality !== "5") intervals.push(minor ? 3 : 4);
  intervals.push(/dim|[ø°]|[b-]5/.test(quality) ? 6 : /aug|\+|#5/.test(quality) ? 8 : 7);
  if (/7|9|11|13/.test(quality) && !quality.includes("add")) intervals.push(/dim|°/.test(quality) ? 9 : quality.startsWith("maj") ? 11 : 10);
  if (/6|13/.test(quality)) intervals.push(9);
  if (/9|11|13/.test(quality)) intervals.push(quality.includes("b9") ? 1 : quality.includes("#9") ? 3 : 2);
  if (/11|13/.test(quality)) intervals.push(quality.includes("#11") ? 6 : 5);
  const result = new Set(intervals.map((interval) => pitchClass(token.pitch + interval)));
  if (bass) {
    const root = readPitch(bass);
    if (root && !root.suffix) result.add(root.pitch);
  }
  return result;
}

export function soloWarnings(score: Score, reference = "") {
  const warnings: string[] = [];
  let highFrets = 0;
  let outsideCount = 0;
  const examples: string[] = [];
  const key = readPitch(score.SelectedKey || score.OriginalKey || "");
  const blues = /blues|蓝调|B\.B\. King|SRV/i.test(reference);
  const keyIntervals = key?.suffix === "m" ? [0, 2, 3, 5, 7, 8, 9, 10, 11] : key?.suffix === "" ? [0, 2, 4, 5, 7, 9, 11] : undefined;
  if (blues && keyIntervals) keyIntervals.push(3, 6, 10);
  for (const section of score.TabSections) {
    const tuning = section.OpenStringMidi?.length === 6 ? section.OpenStringMidi : openStrings;
    let chord: Set<number> | undefined;
    for (const [index, bar] of section.Bars.entries()) {
      const label = `${section.Title || "编排段"}第 ${index + 1} 小节`;
      const marks = [...bar.ChordMarks ?? []].sort((a, b) => a.Column - b.Column);
      let mark = 0;
      let previous: TabNote | undefined;
      let run = 0;
      let repetitive = false;
      let wide = false;
      for (const [column, notes] of notesAtColumns(bar)) {
        while (mark < marks.length && marks[mark].Column <= column) chord = chordPitches(marks[mark++].Text);
        let low = Infinity;
        let high = -Infinity;
        for (const note of notes) {
          if (!/^\d+$/.test(note.Fret)) continue;
          const fret = Number(note.Fret);
          if (fret) {
            low = Math.min(low, fret);
            high = Math.max(high, fret);
          }
          if (fret > 24) highFrets++;
          const pitch = tuning[5 - note.StringIndex] + fret;
          if (key && keyIntervals && Number.isFinite(pitch) && !boundaries.includes(note.Technique ?? "")
            && !keyIntervals.includes(pitchClass(pitch - key.pitch)) && !chord?.has(pitchClass(pitch))) {
            outsideCount++;
            if (examples.length < 3) examples.push(`${label} ${noteName(pitch)}`);
          }
        }
        wide ||= high - low >= 6;
        const single = notes.length === 1 && /^\d+$/.test(notes[0].Fret) ? notes[0] : undefined;
        run = single && previous && !hasLink(previous)
          && single.StringIndex === previous.StringIndex && single.Fret === previous.Fret ? run + 1 : Number(!!single);
        repetitive ||= run >= 4;
        previous = single;
      }
      if (wide) warnings.push(`${label}的同拍品位跨度较大。`);
      if (repetitive) warnings.push(`${label}有连续四次以上的同弦同品重复。`);
      while (mark < marks.length) chord = chordPitches(marks[mark++].Text);
    }
  }
  if (highFrets) warnings.unshift(`有 ${highFrets} 个音超过 24 品，请确认乐器品数。`);
  if (outsideCount) warnings.push(`有 ${outsideCount} 个音超出当前调内音和已识别的和弦音（${examples.join("、")}），可核对是否是预期的经过音。`);
  return warnings;
}
