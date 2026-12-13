import { pitchClass } from "./theory";
import type { Score } from "./score";

const sharpNames = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const flatNames = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];

const noteOffsets: Record<string, number> = {
  C: 0, "C#": 1, Db: 1, D: 2, "D#": 3, Eb: 3, E: 4, Fb: 4, "E#": 5,
  F: 5, "F#": 6, Gb: 6, G: 7, "G#": 8, Ab: 8, A: 9, "A#": 10, Bb: 10, B: 11, Cb: 11,
};

// Open-position friendly chords requiring no full barre on standard tuning.
const openFriendly = new Set([
  "C", "Cmaj7", "Cadd9", "C7", "Csus4",
  "D", "Dm", "Dm7", "D7", "Dmaj7", "Dsus2", "Dsus4", "Dadd9",
  "E", "Em", "Em7", "E7", "Esus4",
  "Fmaj7",
  "G", "G6", "G7", "Gmaj7", "Gadd9", "Gsus4",
  "A", "Am", "Am7", "A7", "Amaj7", "Asus2", "Asus4", "Aadd9",
  "B7", "Bm7",
]);

// Playable guitar keys (major) for capo recommendations.
const candidateKeys = ["C", "G", "D", "A", "E", "F", "Bb", "Eb"];

export type ChordHarmonicItem = {
  chord: string;
  count: number;
  roman: string;
  role: "顺阶" | "副属离调" | "借用色彩" | "其它";
  barre: boolean;
};

export type CapoRecommendation = {
  capo: number;
  playKey: string;
  barreCount: number;
  openRatio: number;
  sampleChords: string[];
  badge: string;
};

export type HarmonyAnalysis = {
  sourceKey: string;
  minor: boolean;
  uniqueChords: number;
  items: ChordHarmonicItem[];
  recommendations: CapoRecommendation[];
};

export function parseKeyName(keyText: string | undefined): { root: number; minor: boolean; label: string } {
  const clean = (keyText ?? "").trim();
  const match = /^([A-Ga-g][#b♯♭]?)\s*(m|min|minor|小调)?/i.exec(clean);
  if (!match) return { root: 0, minor: false, label: "C" };
  const raw = match[1].replace("♯", "#").replace("♭", "b");
  const norm = raw[0].toUpperCase() + (raw[1] ?? "");
  const root = noteOffsets[norm] ?? 0;
  const minor = Boolean(match[2]);
  return { root, minor, label: (minor ? sharpNames[root] + "m" : sharpNames[root]) };
}

function parseChordRoot(symbol: string): { root: number; quality: string; bass?: number } | null {
  const clean = symbol.trim().replace("♯", "#").replace("♭", "b");
  const [main, bassStr] = clean.split("/");
  const match = /^([A-G][#b]?)(.*)$/.exec(main);
  if (!match) return null;
  const root = noteOffsets[match[1]];
  if (root === undefined) return null;
  const bass = bassStr ? noteOffsets[bassStr] : undefined;
  return { root, quality: match[2], bass };
}

export function transposeChordName(symbol: string, semitones: number, preferFlats = false): string {
  const parsed = parseChordRoot(symbol);
  if (!parsed) return symbol;
  const table = preferFlats ? flatNames : sharpNames;
  const root = table[pitchClass(parsed.root + semitones)];
  const bass = parsed.bass !== undefined ? `/${table[pitchClass(parsed.bass + semitones)]}` : "";
  return `${root}${parsed.quality}${bass}`;
}

/** The WPF writing palette is a transposed template in the relative-major key. */
export function commonChordPalette(key: string): string[] {
  const clean = key.trim();
  const tonic = parseKeyName(clean);
  const semitones = (tonic.root + (tonic.minor ? 3 : 0)) % 12;
  const preferFlats = /^[A-G]b/i.test(clean) || clean.includes("♭") || /^(F|Dm|Gm|Cm|Fm|Bbm|Ebm|Abm)$/i.test(clean);
  return ["C", "Dm", "Em", "F", "G", "Am", "G7", "Fmaj7", "Em7", "Dm7", "Am7", "Cadd9", "G/B", "Cmaj7"]
    .map((chord) => transposeChordName(chord, semitones, preferFlats));
}

export function isBarreChord(symbol: string): boolean {
  const base = symbol.trim().split("/")[0].replace("♯", "#").replace("♭", "b");
  return !openFriendly.has(base);
}

export function chordDegreeName(name: string, key: string) {
  const normalize = (text: string) => text.trim().replaceAll("♯", "#").replaceAll("♭", "b");
  const match = /^([A-Ga-g][#b]?)(.*)$/.exec(normalize(name));
  if (!match) return name;
  const { root, minor } = parseKeyName(key);
  const majorRoot = root + (minor ? 3 : 0);
  const flats = /b|♭/.test(key) || /^(F|Dm|Gm|Cm|Fm)$/i.test(key.trim());
  const scale = flats ? ["1", "b2", "2", "b3", "3", "4", "b5", "5", "b6", "6", "b7", "7"]
    : ["1", "#1", "2", "b3", "3", "4", "#4", "5", "#5", "6", "b7", "7"];
  const degree = (note: string) => scale[pitchClass(noteOffsets[note[0].toUpperCase() + note.slice(1)] - majorRoot)];
  return degree(match[1]) + match[2].replace(/\/([A-Ga-g][#b]?)$/, (_, bass: string) => "/" + degree(bass));
}

function classifyChord(symbol: string, keyRoot: number, keyMinor: boolean): { roman: string; role: ChordHarmonicItem["role"] } {
  const parsed = parseChordRoot(symbol);
  if (!parsed) return { roman: "?", role: "其它" };
  const semi = pitchClass(parsed.root - keyRoot);
  const isMin = /^m(?!aj)/i.test(parsed.quality);
  const isDom7 = /^7/.test(parsed.quality);
  const isDim = /dim|°|m7b5|m7-5/i.test(parsed.quality);

  if (!keyMinor) {
    const map: Record<number, { rom: string; expMin: boolean; expDim?: boolean }> = {
      0: { rom: "I", expMin: false },
      2: { rom: "ii", expMin: true },
      4: { rom: "iii", expMin: true },
      5: { rom: "IV", expMin: false },
      7: { rom: "V", expMin: false },
      9: { rom: "vi", expMin: true },
      11: { rom: "vii°", expMin: true, expDim: true },
    };
    const diatonic = map[semi];
    if (diatonic) {
      if ((diatonic.expDim && isDim) || (!diatonic.expDim && diatonic.expMin === isMin)) {
        return { roman: diatonic.rom, role: "顺阶" };
      }
      if (!isMin && (semi === 2 || semi === 4 || semi === 9 || (semi === 0 && isDom7))) {
        const target = semi === 2 ? "V" : semi === 4 ? "vi" : semi === 9 ? "ii" : "IV";
        return { roman: `V/${target}`, role: "副属离调" };
      }
      if (semi === 5 && isMin) return { roman: "iv", role: "借用色彩" };
    }
    if (semi === 8 && !isMin) return { roman: "♭VI", role: "借用色彩" };
    if (semi === 10 && !isMin) return { roman: "♭VII", role: "借用色彩" };
    if (semi === 3 && !isMin) return { roman: "♭III", role: "借用色彩" };
  } else {
    const map: Record<number, { rom: string; expMin: boolean; expDim?: boolean }> = {
      0: { rom: "i", expMin: true },
      2: { rom: "ii°", expMin: true, expDim: true },
      3: { rom: "♭III", expMin: false },
      5: { rom: "iv", expMin: true },
      7: { rom: "v", expMin: true },
      8: { rom: "♭VI", expMin: false },
      10: { rom: "♭VII", expMin: false },
    };
    const diatonic = map[semi];
    if (diatonic) {
      if (semi === 7 && !isMin) return { roman: "V", role: "顺阶" };
      if ((diatonic.expDim && isDim) || (!diatonic.expDim && diatonic.expMin === isMin)) {
        return { roman: diatonic.rom, role: "顺阶" };
      }
      if (semi === 5 && !isMin) return { roman: "IV", role: "借用色彩" };
    }
  }
  const romanBase = ["I", "♭II", "II", "♭III", "III", "IV", "♯IV", "V", "♭VI", "VI", "♭VII", "VII"][semi];
  return { roman: isMin ? romanBase.toLowerCase() : romanBase, role: "其它" };
}

export function extractScoreChords(score: Score): Map<string, number> {
  const counts = new Map<string, number>();
  const add = (raw?: string) => {
    const name = raw?.trim();
    if (!name) return;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  };
  for (const line of score.Lines ?? []) {
    for (const chord of line.Chords ?? []) add(chord.Name);
  }
  for (const section of score.TabSections ?? []) {
    for (const bar of section.Bars ?? []) {
      for (const mark of bar.ChordMarks ?? []) add(mark.Text);
    }
  }
  return counts;
}

export function analyzeSongHarmony(score: Score): HarmonyAnalysis {
  const keyInfo = parseKeyName(score.SelectedKey || score.OriginalKey);
  const counts = extractScoreChords(score);
  const items: ChordHarmonicItem[] = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([chord, count]) => {
      const { roman, role } = classifyChord(chord, keyInfo.root, keyInfo.minor);
      return { chord, count, roman, role, barre: isBarreChord(chord) };
    });

  const totalInstances = items.reduce((sum, item) => sum + item.count, 0) || 1;
  const recommendations: CapoRecommendation[] = [];
  const currentCapo = Math.min(12, Number(score.Capo?.match(/\d+/)?.[0] ?? 0));

  for (let capo = 0; capo <= 7; capo++) {
    const shift = currentCapo - capo;
    const playRoot = pitchClass(keyInfo.root + shift);
    const playMajorRoot = keyInfo.minor ? pitchClass(playRoot + 3) : playRoot;
    const preferFlats = playMajorRoot === 5 || playMajorRoot === 10 || playMajorRoot === 3;
    const playKeyBase = (preferFlats ? flatNames : sharpNames)[playRoot];
    const playKey = keyInfo.minor ? `${playKeyBase}m` : playKeyBase;
    if (!candidateKeys.includes((preferFlats ? flatNames : sharpNames)[playMajorRoot])) continue;

    let barreInstances = 0;
    let barreUnique = 0;
    const transposedSamples: string[] = [];
    for (const item of items) {
      const tChord = transposeChordName(item.chord, shift, preferFlats);
      if (transposedSamples.length < 6) transposedSamples.push(tChord);
      if (isBarreChord(tChord)) {
        barreUnique++;
        barreInstances += item.count;
      }
    }
    const openRatio = Math.round(((totalInstances - barreInstances) / totalInstances) * 100);
    const badge = barreUnique === 0 ? "零大横按推荐" : barreUnique === 1 ? "仅 1 个横按" : `${barreUnique} 个横按`;
    recommendations.push({ capo, playKey, barreCount: barreUnique, openRatio, sampleChords: transposedSamples, badge });
  }

  recommendations.sort((a, b) => a.barreCount - b.barreCount || b.openRatio - a.openRatio || a.capo - b.capo);

  return {
    sourceKey: keyInfo.label,
    minor: keyInfo.minor,
    uniqueChords: items.length,
    items,
    recommendations: recommendations.slice(0, 4),
  };
}
