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
  "C", "Cmaj7", "Cmaj9", "Cadd9", "C6", "C7", "Csus2", "Csus4",
  "D", "Dm", "Dm7", "D6", "D7", "D7sus4", "Dmaj7", "Dsus2", "Dsus4", "Dadd9",
  "E", "Em", "Em7", "Em9", "Emadd9", "Eadd9", "E6", "E7", "E7sus4", "E9", "Emaj7", "Esus4",
  "Fmaj7", "Fadd9", "F#m11", "F#m7-5", "F#m7b5",
  "G", "G6", "G7", "G7sus4", "Gmaj7", "Gadd9", "Gsus4",
  "A", "Am", "Am7", "Am9", "A6", "A7", "A7sus4", "Amaj7", "Asus2", "Asus4", "Aadd9",
  "B7", "Bm7", "Bm7-5", "Bm7b5", "Bsus4", "B7sus4",
]);

// Playable guitar keys (major) for capo recommendations.
const candidateKeys = ["C", "G", "D", "A", "E", "F", "Bb", "Eb"];

export type ChordHarmonicItem = {
  chord: string;
  count: number;
  roman: string;
  role: "顺阶" | "副属离调" | "借用色彩" | "其它";
  explanation: string;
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
  concertKey: string;
  currentCapo: number;
  currentBarreCount: number;
  minor: boolean;
  uniqueChords: number;
  detectedPatterns: string[];
  items: ChordHarmonicItem[];
  recommendations: CapoRecommendation[];
};

function extractLeadingNote(text: string): { note: string; rest: string } | null {
  const prefix = /^(#([A-Ga-g])|b([A-G]))(.*)$/.exec(text);
  if (prefix) {
    const letter = (prefix[2] ?? prefix[3]).toUpperCase();
    return { note: `${letter}${text[0] === "#" ? "#" : "b"}`, rest: prefix[4] };
  }
  const standard = /^([A-Ga-g][#b]?)(.*)$/.exec(text);
  if (!standard) return null;
  return { note: standard[1][0].toUpperCase() + standard[1].slice(1), rest: standard[2] };
}

export function parseKeyName(keyText: string | undefined): { root: number; minor: boolean; label: string } {
  const clean = (keyText ?? "").trim().replaceAll("♯", "#").replaceAll("♭", "b");
  const lead = extractLeadingNote(clean);
  if (!lead) return { root: 0, minor: false, label: "C" };
  const root = noteOffsets[lead.note] ?? 0;
  const minor = /^\s*(?:m|min|minor|小调)/i.test(lead.rest);
  return { root, minor, label: (minor ? sharpNames[root] + "m" : sharpNames[root]) };
}

function parseChordRoot(symbol: string): { root: number; quality: string; bass?: number } | null {
  const clean = symbol.trim().replaceAll("♯", "#").replaceAll("♭", "b");
  const slash = clean.lastIndexOf("/");
  let main = clean;
  let bass: number | undefined;
  if (slash > 0) {
    const bassLead = extractLeadingNote(clean.slice(slash + 1));
    if (bassLead && bassLead.rest === "" && noteOffsets[bassLead.note] !== undefined) {
      main = clean.slice(0, slash);
      bass = noteOffsets[bassLead.note];
    }
  }
  const lead = extractLeadingNote(main);
  if (!lead) return null;
  const root = noteOffsets[lead.note];
  if (root === undefined) return null;
  return { root, quality: lead.rest, bass };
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
  const parsed = parseChordRoot(symbol);
  if (!parsed) return true;
  const quality = /^(?:m7-4|m7add4|m7add11|m7\(11\))$/i.test(parsed.quality) ? "m11" : parsed.quality;
  return !openFriendly.has(`${sharpNames[parsed.root]}${quality}`);
}

export function chordDegreeName(name: string, key: string) {
  const parsed = parseChordRoot(name);
  if (!parsed) return name;
  const { root, minor } = parseKeyName(key);
  const majorRoot = root + (minor ? 3 : 0);
  const flats = /b|♭/.test(key) || /^(F|Dm|Gm|Cm|Fm)$/i.test(key.trim());
  const scale = flats ? ["1", "b2", "2", "b3", "3", "4", "b5", "5", "b6", "6", "b7", "7"]
    : ["1", "#1", "2", "b3", "3", "4", "#4", "5", "#5", "6", "b7", "7"];
  const degree = (pitch: number) => scale[pitchClass(pitch - majorRoot)];
  const bassSuffix = parsed.bass !== undefined ? `/${degree(parsed.bass)}` : "";
  return `${degree(parsed.root)}${parsed.quality}${bassSuffix}`;
}

function classifyChord(
  symbol: string,
  keyRoot: number,
  keyMinor: boolean,
): { roman: string; role: ChordHarmonicItem["role"]; explanation: string } {
  const parsed = parseChordRoot(symbol);
  if (!parsed) return { roman: "?", role: "其它", explanation: "非标准和弦标记或自定义记号。" };
  const semi = pitchClass(parsed.root - keyRoot);
  const isMin = /^m(?!aj)/i.test(parsed.quality);
  const isDom7 = /^7/.test(parsed.quality);
  const isDim = /dim|°|m7b5|m7-5/i.test(parsed.quality);
  const slashSuffix = parsed.bass !== undefined && parsed.bass !== parsed.root
    ? "（含转位低音，用于制造顺滑的 Bass 级进下行/上行）"
    : "";

  if (!keyMinor) {
    const map: Record<number, { rom: string; expMin: boolean; expDim?: boolean; desc: string }> = {
      0: { rom: "I", expMin: false, desc: "【I 级主和弦】全曲最稳定的归宿与中心点" },
      2: { rom: "ii", expMin: true, desc: "【ii 级下属代理】温暖流畅，常接 V 级构成黄金 2–5–1" },
      4: { rom: "iii", expMin: true, desc: "【iii 级中音和弦】忧郁抒情，常用于 4–5–3–6 过渡" },
      5: { rom: "IV", expMin: false, desc: "【IV 级下属和弦】开阔推进，副歌情绪展开核心" },
      7: { rom: "V", expMin: false, desc: "【V 级属和弦】张力最强，强烈牵引回归主和弦 I" },
      9: { rom: "vi", expMin: true, desc: "【vi 级关系小调主】流行抒情灵魂，常与 I 级呼应" },
      11: { rom: "vii°", expMin: true, expDim: true, desc: "【vii° 级导音减和弦】高度不稳定，强力推向主和弦" },
    };
    const diatonic = map[semi];
    if (diatonic) {
      if ((diatonic.expDim && isDim) || (!diatonic.expDim && diatonic.expMin === isMin)) {
        return { roman: diatonic.rom, role: "顺阶", explanation: `${diatonic.desc}${slashSuffix}。` };
      }
      if (!isMin && (semi === 2 || semi === 4 || semi === 9 || (semi === 0 && isDom7))) {
        const target = semi === 2 ? "V" : semi === 4 ? "vi" : semi === 9 ? "ii" : "IV";
        const hint = semi === 2
          ? "向 V 级施加二次属张力，让副歌前推更有冲力"
          : semi === 4
            ? "强力指向关系小调 vi，华语民谣/流行经典催泪离调"
            : semi === 9
              ? "短暂离调并强力推向 ii 级，增强进行推进感"
              : "加入 ♭7 音形成指向 IV 级的属七离调张力";
        return { roman: `V/${target}`, role: "副属离调", explanation: `【副属和弦 V/${target}】${hint}${slashSuffix}。` };
      }
      if (semi === 5 && isMin) {
        return { roman: "iv", role: "借用色彩", explanation: `【同主音小调借用 iv】大调中经典的「IV → iv → I」催泪小下属色彩${slashSuffix}。` };
      }
    }
    if (semi === 8 && !isMin) {
      return { roman: "♭VI", role: "借用色彩", explanation: `【同主音小调借用 ♭VI】史诗感色彩，常与 ♭VII 联手推回 I 级${slashSuffix}。` };
    }
    if (semi === 10 && !isMin) {
      return { roman: "♭VII", role: "借用色彩", explanation: `【Mixolydian / 小调借用 ♭VII】现代摇滚与流行常见的热血推进和弦${slashSuffix}。` };
    }
    if (semi === 3 && !isMin) {
      return { roman: "♭III", role: "借用色彩", explanation: `【同主音小调借用 ♭III】带蓝调/英伦摇滚张力的色彩大三和弦${slashSuffix}。` };
    }
  } else {
    const map: Record<number, { rom: string; expMin: boolean; expDim?: boolean; desc: string }> = {
      0: { rom: "i", expMin: true, desc: "【i 级小调主和弦】深沉稳固的情感归宿" },
      2: { rom: "ii°", expMin: true, expDim: true, desc: "【ii° 级小调半减/减和弦】小调 2–5–1 的张力起手" },
      3: { rom: "♭III", expMin: false, desc: "【♭III 级关系大调主】瞬间提亮情绪的明亮出口" },
      5: { rom: "iv", expMin: true, desc: "【iv 级小调下属】浓郁抒情的展开和弦" },
      7: { rom: "v", expMin: true, desc: "【v 级自然小调属】比大三 V7 更柔和内敛的回归感" },
      8: { rom: "♭VI", expMin: false, desc: "【♭VI 级小调六级】大气恢弘，常用于 i–♭VI–♭III–♭VII" },
      10: { rom: "♭VII", expMin: false, desc: "【♭VII 级小调七级】现代流行与摇滚小调顺滑推进核心" },
    };
    const diatonic = map[semi];
    if (diatonic) {
      if (semi === 7 && !isMin) {
        return { roman: "V", role: "顺阶", explanation: `【和声小调属和弦 V】升高导音制造最强的回主牵引力${slashSuffix}。` };
      }
      if ((diatonic.expDim && isDim) || (!diatonic.expDim && diatonic.expMin === isMin)) {
        return { roman: diatonic.rom, role: "顺阶", explanation: `${diatonic.desc}${slashSuffix}。` };
      }
      if (semi === 5 && !isMin) {
        return { roman: "IV", role: "借用色彩", explanation: `【Dorian 借用大四级 IV】为小调注入清新都市与律动色彩${slashSuffix}。` };
      }
    }
  }
  const romanBase = ["I", "♭II", "II", "♭III", "III", "IV", "♯IV", "V", "♭VI", "VI", "♭VII", "VII"][semi];
  return {
    roman: isMin ? romanBase.toLowerCase() : romanBase,
    role: "其它",
    explanation: `调外经过或特殊色彩和弦${slashSuffix}。`,
  };
}

function extractChordSequence(score: Score): { all: string[]; dedup: string[] } {
  const all: string[] = [];
  const dedup: string[] = [];
  const push = (raw?: string) => {
    const name = raw?.trim();
    if (!name) return;
    all.push(name);
    if (!dedup.length || dedup[dedup.length - 1].toLowerCase() !== name.toLowerCase()) {
      dedup.push(name);
    }
  };
  for (const line of score.Lines ?? []) {
    if (line.IsReferenceLine) continue;
    for (const chord of line.Chords ?? []) push(chord.Name);
  }
  for (const section of score.TabSections ?? []) {
    for (const bar of section.Bars ?? []) {
      for (const mark of bar.ChordMarks ?? []) push(mark.Text);
    }
  }
  return { all, dedup };
}

function detectProgressionSignatures(seqChords: string[], tonicPitch: number, isMinor: boolean): string[] {
  const found: string[] = [];
  if (seqChords.length < 3) return found;
  const majorRef = isMinor ? pitchClass(tonicPitch + 3) : pitchClass(tonicPitch);
  const degSeq: number[] = [];
  const qualSeq: string[] = [];
  for (const symbol of seqChords) {
    const parsed = parseChordRoot(symbol);
    if (!parsed) continue;
    degSeq.push(pitchClass(parsed.root - majorRef));
    qualSeq.push(parsed.quality);
  }
  const chain = `-${degSeq.join("-")}-`;
  if (chain.includes("-0-7-9-5-")) found.push("1–5–6–4 流行黄金四和弦循环");
  if (chain.includes("-5-7-4-9-")) found.push("4–5–3–6 华语/日系王道抒情走向");
  if (chain.includes("-0-7-9-4-5-0-")) found.push("1–5–6–3–4–1 卡农（Canon）经典级进");
  if (chain.includes("-9-5-0-7-")) found.push("6–4–1–5 燃系副歌和声循环");
  if (chain.includes("-2-7-0-")) found.push("2–5–1（ii–V–I）黄金功能终止式");
  if (chain.includes("-9-7-5-4-")) found.push("6–5–4–3（i–♭VII–♭VI–V）安达卢西亚下行");
  for (let i = 0; i + 2 < degSeq.length; i++) {
    if (
      degSeq[i] === 5 && degSeq[i + 1] === 5 && degSeq[i + 2] === 0 &&
      !/^m(?!aj)/i.test(qualSeq[i]) && /^m(?!aj)/i.test(qualSeq[i + 1])
    ) {
      found.push("IV → iv → I 同主音小调下属催泪终止");
      break;
    }
  }
  return found;
}

export function extractScoreChords(score: Score): Map<string, number> {
  const counts = new Map<string, number>();
  const { all } = extractChordSequence(score);
  for (const name of all) counts.set(name, (counts.get(name) ?? 0) + 1);
  return counts;
}

export function analyzeSongHarmony(score: Score): HarmonyAnalysis {
  const keyInfo = parseKeyName(score.SelectedKey || score.OriginalKey);
  const { all, dedup } = extractChordSequence(score);
  const counts = new Map<string, number>();
  for (const name of all) counts.set(name, (counts.get(name) ?? 0) + 1);

  const items: ChordHarmonicItem[] = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([chord, count]) => {
      const { roman, role, explanation } = classifyChord(chord, keyInfo.root, keyInfo.minor);
      return { chord, count, roman, role, explanation, barre: isBarreChord(chord) };
    });

  const totalInstances = items.reduce((sum, item) => sum + item.count, 0) || 1;
  const recommendations: CapoRecommendation[] = [];
  const currentCapo = Math.min(12, Number(score.Capo?.match(/\d+/)?.[0] ?? 0));
  const concertRoot = pitchClass(keyInfo.root + currentCapo);
  const concertPreferFlats = concertRoot === 1 || concertRoot === 3 || concertRoot === 5 || concertRoot === 8 || concertRoot === 10;
  const concertKeyBase = (concertPreferFlats ? flatNames : sharpNames)[concertRoot];
  const concertKey = keyInfo.minor ? `${concertKeyBase}m` : concertKeyBase;
  const currentBarreCount = all.filter(isBarreChord).length;
  const detectedPatterns = detectProgressionSignatures(dedup, keyInfo.root, keyInfo.minor);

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
    concertKey,
    currentCapo,
    currentBarreCount,
    minor: keyInfo.minor,
    uniqueChords: items.length,
    detectedPatterns,
    items,
    recommendations: recommendations.slice(0, 4),
  };
}
