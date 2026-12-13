import { pitchClass, pitchNames } from "./theory";
import { chordDegreeName, parseKeyName } from "./harmony";
import type { Score } from "./score";
import type { TabBar, TabNote } from "./tab";

export type Shape = (number | null)[];
export type GrooveCategory = "分解指弹" | "扫弦律动" | "R&B与切分";
export type GrooveAction =
  | "Bass" | "AltBass" | "Treble3" | "Treble2" | "Treble1"
  | "PinchBassAnd1" | "PinchBassAnd12" | "PinchBassAnd123"
  | "Pluck12" | "Pluck123"
  | "StrumDown" | "StrumUp" | "StrumArp" | "Slap" | "MuteChop" | "PalmMuteBass" | "Rest";

export type GrooveEvent = {
  column: number;
  action: GrooveAction;
  duration: 4 | 8 | 16;
  accent?: boolean;
  letRing?: boolean;
  palmMute?: boolean;
};

export type GroovePreset = {
  id: string;
  name: string;
  category: GrooveCategory;
  timeSignature: string;
  columnsPerBar: number;
  bpm: number;
  formula: string;
  tip: string;
  events: GrooveEvent[];
};

export type ProgressionStep = { chord: string; roman: string; beats: number; voicing?: { frets: Shape; tuning: number[] } };

export function progressionVoicing(step: ProgressionStep, shapes: Record<string, Shape>, tuning: number[]): Shape | undefined {
  const saved = step.voicing;
  return saved?.tuning.length === tuning.length && saved.tuning.every((note, index) => note === tuning[index])
    ? saved.frets : shapes[step.chord];
}
export function scoreGrooveProgression(score: Score) {
  const key = score.SelectedKey?.trim() || score.OriginalKey?.trim() || "C";
  const { root, minor } = parseKeyName(key);
  const steps: ProgressionStep[] = [];
  for (const line of score.Lines) {
    if (line.IsReferenceLine) continue;
    for (const chord of line.Chords) {
      const name = chord.Name.trim();
      if (!name || steps.at(-1)?.chord.toLowerCase() === name.toLowerCase()) continue;
      steps.push({ chord: name, roman: chordDegreeName(name, key), beats: 4 });
      if (steps.length === 8) break;
    }
    if (steps.length === 8) break;
  }
  const bpm = score.Bpm ?? 0;
  return { root, minor, steps, bpm: bpm >= 45 && bpm <= 190 ? bpm : undefined };
}
export type DiatonicChord = { degree: number; roman: string; triad: string; seventh: string; pitch: number };

const asciiNames = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];

export function diatonicChords(root: number, minor: boolean): DiatonicChord[] {
  const intervals = minor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
  const romans = minor ? ["i", "ii°", "♭III", "iv", "v", "♭VI", "♭VII"] : ["I", "ii", "iii", "IV", "V", "vi", "vii°"];
  const triads = minor ? ["m", "dim", "", "m", "m", "", ""] : ["", "m", "m", "", "", "m", "dim"];
  const sevenths = minor ? ["m7", "m7b5", "maj7", "m7", "m7", "maj7", "7"] : ["maj7", "m7", "m7", "maj7", "7", "m7", "m7b5"];
  return intervals.map((step, index) => {
    const pitch = pitchClass(root + step);
    const name = asciiNames[pitch];
    return { degree: index + 1, roman: romans[index], triad: name + triads[index], seventh: name + sevenths[index], pitch };
  });
}

type ProgressionTemplate = {
  id: string;
  name: string;
  minor?: boolean;
  steps: { semi: number; suffix: string; roman: string; beats?: number }[];
};

export const progressionTemplates: ProgressionTemplate[] = [
  { id: "pop_1564", name: "流行万能四和弦 (1-5-6-4)", steps: [
    { semi: 0, suffix: "", roman: "I" }, { semi: 7, suffix: "", roman: "V" },
    { semi: 9, suffix: "m", roman: "vi" }, { semi: 5, suffix: "", roman: "IV" },
  ] },
  { id: "cpop_4536251", name: "华语黄金进行 (4-5-3-6-2-5-1)", steps: [
    { semi: 5, suffix: "", roman: "IV" }, { semi: 7, suffix: "", roman: "V" },
    { semi: 4, suffix: "m", roman: "iii" }, { semi: 9, suffix: "m", roman: "vi" },
    { semi: 2, suffix: "m", roman: "ii" }, { semi: 7, suffix: "7", roman: "V7" },
    { semi: 0, suffix: "", roman: "I" },
  ] },
  { id: "canon", name: "卡农进行 (1-5-6-3-4-1-4-5)", steps: [
    { semi: 0, suffix: "", roman: "I" }, { semi: 7, suffix: "", roman: "V" },
    { semi: 9, suffix: "m", roman: "vi" }, { semi: 4, suffix: "m", roman: "iii" },
    { semi: 5, suffix: "", roman: "IV" }, { semi: 0, suffix: "", roman: "I" },
    { semi: 5, suffix: "", roman: "IV" }, { semi: 7, suffix: "", roman: "V" },
  ] },
  { id: "jazz_251", name: "爵士二五一 (ii7-V7-Imaj7-vi7)", steps: [
    { semi: 2, suffix: "m7", roman: "ii7" }, { semi: 7, suffix: "7", roman: "V7" },
    { semi: 0, suffix: "maj7", roman: "Imaj7" }, { semi: 9, suffix: "m7", roman: "vi7" },
  ] },
  { id: "neosoul_4321", name: "R&B / Neo-Soul 抒情下行", steps: [
    { semi: 5, suffix: "maj7", roman: "IVmaj7" }, { semi: 4, suffix: "m7", roman: "iii7" },
    { semi: 2, suffix: "m7", roman: "ii7" }, { semi: 0, suffix: "maj7", roman: "Imaj7" },
  ] },
  { id: "minor_1671", name: "小调抒情四和弦 (i-♭VI-♭VII-i)", minor: true, steps: [
    { semi: 0, suffix: "m", roman: "i" }, { semi: 8, suffix: "", roman: "♭VI" },
    { semi: 10, suffix: "", roman: "♭VII" }, { semi: 0, suffix: "m", roman: "i" },
  ] },
  { id: "andalusian", name: "安达卢西亚小调下行 (i-♭VII-♭VI-V)", minor: true, steps: [
    { semi: 0, suffix: "m", roman: "i" }, { semi: 10, suffix: "", roman: "♭VII" },
    { semi: 8, suffix: "", roman: "♭VI" }, { semi: 7, suffix: "", roman: "V" },
  ] },
  { id: "doowop_1645", name: "经典 50 年代 (1-6-4-5)", steps: [
    { semi: 0, suffix: "", roman: "I" }, { semi: 9, suffix: "m", roman: "vi" },
    { semi: 5, suffix: "", roman: "IV" }, { semi: 7, suffix: "", roman: "V" },
  ] },
];

export function resolveTemplate(template: ProgressionTemplate, root: number): ProgressionStep[] {
  return template.steps.map((step) => ({
    chord: asciiNames[pitchClass(root + step.semi)] + step.suffix,
    roman: step.roman,
    beats: step.beats ?? 4,
  }));
}

const ev = (
  column: number,
  action: GrooveAction,
  duration: 4 | 8 | 16 = 8,
  flags?: { accent?: boolean; letRing?: boolean; palmMute?: boolean },
): GrooveEvent => ({ column, action, duration, ...flags });

export const groovePresets: GroovePreset[] = [
  // 1. 分解指弹 (6)
  {
    id: "fs_53231323", name: "经典民谣分解 (T-3-2-3-1-3-2-3)", category: "分解指弹",
    timeSignature: "4/4", columnsPerBar: 8, bpm: 76, formula: "T · 3 · 2 · 3 · 1 · 3 · 2 · 3",
    tip: "华语民谣黄金指法：拇指 T 跟随和弦切换 6/5/4 弦根音，全程保持 Let Ring 延音不断。",
    events: [
      ev(0, "Bass", 8, { accent: true, letRing: true }), ev(1, "Treble3", 8, { letRing: true }),
      ev(2, "Treble2", 8, { letRing: true }), ev(3, "Treble3", 8, { letRing: true }),
      ev(4, "Treble1", 8, { accent: true, letRing: true }), ev(5, "Treble3", 8, { letRing: true }),
      ev(6, "Treble2", 8, { letRing: true }), ev(7, "Treble3", 8, { letRing: true }),
    ],
  },
  {
    id: "fs_pinch_ballad", name: "拍头双音捏弦叙事分解", category: "分解指弹",
    timeSignature: "4/4", columnsPerBar: 8, bpm: 72, formula: "(T+1) · 3 · 2 · 3 · 1 · 3 · 2 · 3",
    tip: "第一拍用拇指与无名指同时捏响根音与 1 弦高音，点亮主歌开场旋律轮廓。",
    events: [
      ev(0, "PinchBassAnd1", 8, { accent: true, letRing: true }), ev(1, "Treble3", 8, { letRing: true }),
      ev(2, "Treble2", 8, { letRing: true }), ev(3, "Treble3", 8, { letRing: true }),
      ev(4, "Treble1", 8, { letRing: true }), ev(5, "Treble3", 8, { letRing: true }),
      ev(6, "Treble2", 8, { letRing: true }), ev(7, "Treble3", 8, { letRing: true }),
    ],
  },
  {
    id: "fs_pop_grab", name: "现代流行双音抓弦分解", category: "分解指弹",
    timeSignature: "4/4", columnsPerBar: 8, bpm: 82, formula: "T · 3 · (1+2) · 3 · T · 3 · (1+2) · 3",
    tip: "第 2、4 拍用中指和无名指同时齐抓 1、2 弦双音，比传统单音分解更具推进感。",
    events: [
      ev(0, "Bass", 8, { accent: true, letRing: true }), ev(1, "Treble3", 8, { letRing: true }),
      ev(2, "Pluck12", 8, { accent: true, letRing: true }), ev(3, "Treble3", 8, { letRing: true }),
      ev(4, "AltBass", 8, { letRing: true }), ev(5, "Treble3", 8, { letRing: true }),
      ev(6, "Pluck12", 8, { accent: true, letRing: true }), ev(7, "Treble3", 8, { letRing: true }),
    ],
  },
  {
    id: "fs_travis", name: "美式指弹交替低音 (Travis Picking)", category: "分解指弹",
    timeSignature: "4/4", columnsPerBar: 8, bpm: 88, formula: "T · 2 · B2 · 3 · T · 1 · B2 · 3",
    tip: "拇指稳如钟摆在主根音 (T) 与交替低音弦 (B2) 之间切换，上方织入高音旋律。",
    events: [
      ev(0, "Bass", 8, { accent: true, letRing: true }), ev(1, "Treble2", 8, { letRing: true }),
      ev(2, "AltBass", 8, { letRing: true }), ev(3, "Treble3", 8, { letRing: true }),
      ev(4, "Bass", 8, { letRing: true }), ev(5, "Treble1", 8, { accent: true, letRing: true }),
      ev(6, "AltBass", 8, { letRing: true }), ev(7, "Treble3", 8, { letRing: true }),
    ],
  },
  {
    id: "fs_waltz_34", name: "三拍子华尔兹分解 (3/4)", category: "分解指弹",
    timeSignature: "3/4", columnsPerBar: 6, bpm: 92, formula: "T · 3 · (1+2) · 3 · (1+2) · 3",
    tip: "强-弱-弱三拍子圆舞曲呼吸感，第一拍沉稳拨响根音，二三拍轻巧托起高音双弦。",
    events: [
      ev(0, "Bass", 8, { accent: true, letRing: true }), ev(1, "Treble3", 8, { letRing: true }),
      ev(2, "Pluck12", 8, { letRing: true }), ev(3, "Treble3", 8, { letRing: true }),
      ev(4, "Pluck12", 8, { letRing: true }), ev(5, "Treble3", 8, { letRing: true }),
    ],
  },
  {
    id: "fs_slow_68", name: "六八拍摇摆抒情分解 (6/8)", category: "分解指弹",
    timeSignature: "6/8", columnsPerBar: 6, bpm: 78, formula: "T · 3 · 2 · 1 · 2 · 3",
    tip: "经典慢摇滚 6/8 拍：第 1 列与第 4 列构成强—次强两大拍浪潮。",
    events: [
      ev(0, "Bass", 8, { accent: true, letRing: true }), ev(1, "Treble3", 8, { letRing: true }),
      ev(2, "Treble2", 8, { letRing: true }), ev(3, "Treble1", 8, { accent: true, letRing: true }),
      ev(4, "Treble2", 8, { letRing: true }), ev(5, "Treble3", 8, { letRing: true }),
    ],
  },
  // 2. 扫弦律动 (6)
  {
    id: "st_campfire", name: "民谣万能切分扫弦 (↓  ↓↑  ↑↓↑)", category: "扫弦律动",
    timeSignature: "4/4", columnsPerBar: 8, bpm: 96, formula: "↓ · — · ↓ · ↑ · — · ↑ · ↓ · ↑",
    tip: "第 3 拍正拍右手空挥不下落，让第 2 拍反拍的 ↑ 自然延音过去。",
    events: [
      ev(0, "StrumDown", 4, { accent: true }), ev(2, "StrumDown", 8),
      ev(3, "StrumUp", 4), ev(5, "StrumUp", 8),
      ev(6, "StrumDown", 8, { accent: true }), ev(7, "StrumUp", 8),
    ],
  },
  {
    id: "st_pop_drive", name: "副歌推进饱满扫弦 (↓ ↓ ↑↓ ↑)", category: "扫弦律动",
    timeSignature: "4/4", columnsPerBar: 8, bpm: 104, formula: "↓ · — · ↓ · ↑ · ↓ · ↑ · ↓ · ↑",
    tip: "适合副歌情绪推高：第 2、4 拍加重重音，手腕松弛摆动。",
    events: [
      ev(0, "StrumDown", 4, { accent: true }), ev(2, "StrumDown", 8, { accent: true }),
      ev(3, "StrumUp", 8), ev(4, "StrumDown", 8), ev(5, "StrumUp", 8),
      ev(6, "StrumDown", 8, { accent: true }), ev(7, "StrumUp", 8),
    ],
  },
  {
    id: "st_slap_groove", name: "木吉他打板切音扫弦 (↓  ✕↑  ↑✕↑)", category: "扫弦律动",
    timeSignature: "4/4", columnsPerBar: 8, bpm: 94, formula: "↓ · — · ✕ · ↑ · — · ↑ · ✕ · ↑",
    tip: "在第 2、4 拍正拍用大鱼际或拇指侧击弦打板，单把木吉他自带军鼓律动。",
    events: [
      ev(0, "StrumDown", 4, { accent: true }), ev(2, "Slap", 8, { accent: true }),
      ev(3, "StrumUp", 4), ev(5, "StrumUp", 8),
      ev(6, "Slap", 8, { accent: true }), ev(7, "StrumUp", 8),
    ],
  },
  {
    id: "st_palm_mute", name: "右手闷音驱动律动 (Palm Mute 8ths)", category: "扫弦律动",
    timeSignature: "4/4", columnsPerBar: 8, bpm: 112, formula: "PM · PM · >↓ · PM · PM · PM · >↓ · ↑",
    tip: "右手小鱼际轻贴琴桥做 P.M. 颗粒闷音，在 2、4 拍瞬间抬手放开扫响。",
    events: [
      ev(0, "PalmMuteBass", 8, { palmMute: true }), ev(1, "PalmMuteBass", 8, { palmMute: true }),
      ev(2, "StrumDown", 8, { accent: true }), ev(3, "PalmMuteBass", 8, { palmMute: true }),
      ev(4, "PalmMuteBass", 8, { palmMute: true }), ev(5, "PalmMuteBass", 8, { palmMute: true }),
      ev(6, "StrumDown", 8, { accent: true }), ev(7, "StrumUp", 8),
    ],
  },
  {
    id: "st_funk_16th", name: "放克十六分制音扫弦 (Funk 16ths)", category: "扫弦律动",
    timeSignature: "4/4", columnsPerBar: 16, bpm: 92, formula: "↓ · ✕ · ↑ · ✕ · ✕ · ↑ · ↓ · ↑ ...",
    tip: "右手全程保持 16 分音符恒定上下摆动，左手按压与松浮交替制造制音切分。",
    events: [
      ev(0, "StrumDown", 16, { accent: true }), ev(1, "MuteChop", 16), ev(2, "StrumUp", 16), ev(3, "MuteChop", 16),
      ev(4, "Slap", 16, { accent: true }), ev(5, "StrumUp", 16), ev(6, "StrumDown", 16), ev(7, "StrumUp", 16),
      ev(8, "MuteChop", 16), ev(9, "StrumUp", 16, { accent: true }), ev(10, "StrumDown", 16), ev(11, "MuteChop", 16),
      ev(12, "Slap", 16, { accent: true }), ev(13, "MuteChop", 16), ev(14, "StrumDown", 16), ev(15, "StrumUp", 16),
    ],
  },
  {
    id: "st_boom_chick", name: "乡村根五低音扫弦 (Boom-Chick)", category: "扫弦律动",
    timeSignature: "4/4", columnsPerBar: 8, bpm: 108, formula: "T · — · ↓ · ↑ · B2 · — · ↓ · ↑",
    tip: "第 1 拍单拨主根音，第 2 拍扫高音弦，第 3 拍换交替低音弦，轻快跳跃。",
    events: [
      ev(0, "Bass", 4, { accent: true, letRing: true }), ev(2, "StrumDown", 8), ev(3, "StrumUp", 8),
      ev(4, "AltBass", 4, { accent: true, letRing: true }), ev(6, "StrumDown", 8), ev(7, "StrumUp", 8),
    ],
  },
  // 3. R&B / Bossa (4)
  {
    id: "gv_neosoul_slap", name: "Neo-Soul 抓弦打板切分 (R&B Pocket)", category: "R&B与切分",
    timeSignature: "4/4", columnsPerBar: 8, bpm: 84, formula: "T · (123) · ✕ · (123) · — · T · ✕ · (123)",
    tip: "拇指低音 → 三指齐抓高音 → 拇指拍弦打板 ✕ → 反拍抢拍延音。",
    events: [
      ev(0, "Bass", 8, { accent: true }), ev(1, "Pluck123", 8), ev(2, "Slap", 8, { accent: true }),
      ev(3, "Pluck123", 4, { accent: true }), ev(5, "Bass", 8), ev(6, "Slap", 8, { accent: true }),
      ev(7, "Pluck123", 8),
    ],
  },
  {
    id: "gv_bossa_nova", name: "Bossa Nova 经典巴西切分", category: "R&B与切分",
    timeSignature: "4/4", columnsPerBar: 8, bpm: 96, formula: "(T+123) · — · (123) · (T2+123) · — · (123) · B2 · (123)",
    tip: "拇指稳走 1、3 拍根五低音，三指在切分反拍轻巧点缀，搭配 7 / maj7 / m7 和弦效果更佳。",
    events: [
      ev(0, "PinchBassAnd123", 4, { accent: true }), ev(2, "Pluck123", 8),
      ev(3, "Pluck123", 8, { accent: true }), ev(4, "AltBass", 4),
      ev(6, "Pluck123", 8, { accent: true }), ev(7, "Bass", 8),
    ],
  },
  {
    id: "gv_reggae_skank", name: "Reggae 轻快反拍切音 (Offbeat Skank)", category: "R&B与切分",
    timeSignature: "4/4", columnsPerBar: 8, bpm: 90, formula: "T · >↓ · 休 · >↓ · B2 · >↓ · 休 · >↓",
    tip: "重音全部落在每拍反拍短促切住，制造轻快海风摇摆律动。",
    events: [
      ev(0, "Bass", 8), ev(1, "StrumDown", 8, { accent: true }), ev(2, "Rest", 8), ev(3, "StrumDown", 8, { accent: true }),
      ev(4, "AltBass", 8), ev(5, "StrumDown", 8, { accent: true }), ev(6, "Rest", 8), ev(7, "StrumDown", 8, { accent: true }),
    ],
  },
  {
    id: "gv_arp_cinematic", name: "琶音滚奏宽广抒情铺底", category: "R&B与切分",
    timeSignature: "4/4", columnsPerBar: 8, bpm: 68, formula: "琶音滚奏 · — · 3 · 2 · (T+1) · — · 2 · 3",
    tip: "适合前奏与尾奏：小节拍头用波浪琶音铺开全和弦，随后轻点内弦余韵。",
    events: [
      ev(0, "StrumArp", 4, { accent: true, letRing: true }), ev(2, "Treble3", 8, { letRing: true }),
      ev(3, "Treble2", 8, { letRing: true }), ev(4, "PinchBassAnd1", 4, { letRing: true }),
      ev(6, "Treble2", 8, { letRing: true }), ev(7, "Treble3", 8, { letRing: true }),
    ],
  },
];

const fallbackShape: Shape = [null, 3, 2, 0, 1, 0];

function soundingStrings(shape: Shape): number[] {
  const active = shape.flatMap((fret, index) => fret === null ? [] : [index]);
  return active.length ? active : [1, 2, 3, 4, 5];
}

function pickTreble(shape: Shape, sounding: number[], preferred: number): number {
  if (shape[preferred] !== null && shape[preferred] !== undefined) return preferred;
  return sounding.reduce((best, item) => Math.abs(item - preferred) < Math.abs(best - preferred) ? item : best, sounding[0]);
}

function actionStrings(action: GrooveAction, shape: Shape): number[] {
  const sounding = soundingStrings(shape);
  const bass = sounding[0];
  const alt = sounding[1] ?? bass;
  const pick = (preferred: number) => pickTreble(shape, sounding, preferred);
  switch (action) {
    case "Bass": return [bass];
    case "AltBass": return [alt];
    case "Treble3": return [pick(3)];
    case "Treble2": return [pick(4)];
    case "Treble1": return [pick(5)];
    case "PinchBassAnd1": return [bass, pick(5)];
    case "PinchBassAnd12": return [bass, pick(4), pick(5)];
    case "PinchBassAnd123": return [bass, pick(3), pick(4), pick(5)];
    case "Pluck12": return [pick(4), pick(5)];
    case "Pluck123": return [pick(3), pick(4), pick(5)];
    case "PalmMuteBass": return alt !== bass && alt <= 3 ? [bass, alt] : [bass];
    case "StrumArp": return sounding;
    default: return [];
  }
}

function applyGrooveEvent(bar: TabBar, item: GrooveEvent, shape: Shape) {
  const strings = [...new Set(actionStrings(item.action, shape))];
  const addFret = (fbString: number) => {
    const tabString = 5 - fbString;
    if (bar.Notes.some((note) => note.Column === item.column && note.StringIndex === tabString)) return;
    const note: TabNote = { Column: item.column, StringIndex: tabString, Fret: String(shape[fbString] ?? 0) };
    bar.Notes.push(note);
  };
  strings.forEach(addFret);

  const strum = item.action === "StrumDown" ? "Down"
    : item.action === "StrumUp" ? "Up"
    : item.action === "StrumArp" ? "Arpeggio"
    : item.action === "Slap" ? "Slap"
    : item.action === "MuteChop" ? "Mute" : undefined;

  bar.ColumnMetas.push({
    Column: item.column,
    Duration: item.duration,
    IsRest: item.action === "Rest",
    Strum: strum,
    Accent: item.accent,
    LetRing: item.letRing,
    PalmMute: item.palmMute || item.action === "PalmMuteBass",
  });
}

function buildBar(preset: GroovePreset, spans: { start: number; chord: string; shape: Shape }[]): TabBar {
  const bar: TabBar = {
    ColumnCount: preset.columnsPerBar,
    Notes: [],
    ChordMarks: spans.map((span) => ({ Column: span.start, Text: span.chord })),
    ColumnMetas: [],
  };
  for (const item of preset.events) {
    if (item.column < 0 || item.column >= preset.columnsPerBar) continue;
    let active = spans[0];
    for (let index = spans.length - 1; index >= 0; index--) {
      if (item.column >= spans[index].start) { active = spans[index]; break; }
    }
    applyGrooveEvent(bar, item, active.shape);
  }
  for (const span of spans) {
    if (span.start === 0) continue;
    const hasEvent = bar.ColumnMetas.some((meta) => meta.Column === span.start) || bar.Notes.some((note) => note.Column === span.start);
    if (!hasEvent) {
      applyGrooveEvent(bar, ev(span.start, preset.category === "分解指弹" ? "Bass" : "StrumDown", 8, { accent: true }), span.shape);
    }
  }
  return bar;
}

export function grooveScore(
  preset: GroovePreset,
  steps: ProgressionStep[],
  shapes: Record<string, Shape>,
  root: number,
  tuning: number[],
  bpm: number,
): Score {
  const list = steps.length ? steps : resolveTemplate(progressionTemplates[0], root);
  const resolve = (step: ProgressionStep) => progressionVoicing(step, shapes, tuning) ?? fallbackShape;
  const bars: TabBar[] = [];
  for (let index = 0; index < list.length;) {
    const current = list[index];
    if (current.beats <= 2 && preset.timeSignature === "4/4" && index + 1 < list.length && list[index + 1].beats <= 2) {
      const next = list[index + 1];
      bars.push(buildBar(preset, [
        { start: 0, chord: current.chord, shape: resolve(current) },
        { start: Math.floor(preset.columnsPerBar / 2), chord: next.chord, shape: resolve(next) },
      ]));
      index += 2;
    } else {
      bars.push(buildBar(preset, [{ start: 0, chord: current.chord, shape: resolve(current) }]));
      index += 1;
    }
  }
  const title = `${pitchNames[root]} 调 · ${preset.name}`;
  return {
    Title: title,
    Category: "弹唱",
    Bpm: bpm,
    OriginalKey: asciiNames[root],
    Lines: [],
    TabSections: [{
      Title: `伴奏律动 · ${preset.name}`,
      TimeSignature: preset.timeSignature,
      ColumnsPerBar: preset.columnsPerBar,
      OpenStringMidi: tuning,
      ShowRhythmStems: true,
      Bars: bars,
    }],
  };
}

export type GroovePlaybackStep = {
  barIndex: number;
  column: number;
  chord: string;
  shape: Shape;
  midi: number[];
  percussive?: boolean;
  stagger: number;
  durationSec: number;
  accent?: boolean;
};

export function groovePlaybackSteps(
  preset: GroovePreset,
  steps: ProgressionStep[],
  shapes: Record<string, Shape>,
  tuning: number[],
  bpm: number,
): GroovePlaybackStep[] {
  const list = steps.length ? steps : [{ chord: "C", roman: "I", beats: 4 }];
  const stepSec = preset.timeSignature === "6/8"
    ? 60 / bpm / 2
    : (60 / bpm) * (preset.timeSignature === "3/4" ? 3 : 4) / preset.columnsPerBar;
  const output: GroovePlaybackStep[] = [];

  list.forEach((step, barIndex) => {
    const shape = progressionVoicing(step, shapes, tuning) ?? fallbackShape;
    const sounding = soundingStrings(shape);
    for (const item of preset.events) {
      if (item.action === "Rest") continue;
      if (item.action === "Slap" || item.action === "MuteChop") {
        output.push({ barIndex, column: item.column, chord: step.chord, shape, midi: [], percussive: true, stagger: 0, durationSec: stepSec, accent: item.accent });
        continue;
      }
      const strings = item.action === "StrumDown" ? sounding
        : item.action === "StrumUp" ? [...sounding].reverse().slice(0, 4)
        : actionStrings(item.action, shape);
      const midi = strings.map((string) => tuning[string] + (shape[string] ?? 0));
      const stagger = item.action === "StrumArp" ? 0.032 : item.action === "StrumDown" || item.action === "StrumUp" ? 0.014 : 0;
      output.push({
        barIndex,
        column: item.column,
        chord: step.chord,
        shape,
        midi,
        stagger,
        durationSec: item.palmMute || item.action === "PalmMuteBass" ? stepSec * 0.45 : stepSec * (item.duration === 4 ? 1.8 : 1.15),
        accent: item.accent,
      });
    }
  });
  return output;
}
