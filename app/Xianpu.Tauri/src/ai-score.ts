import type { Chord, Line, Score } from "@/score";
import type { TabBar, TabNote, TabSection } from "@/tab";
import { guitarTunings } from "@/tunings";
import { compactAiLyrics, isChordToken } from "@/ai-lyrics";

export const aiModes = { vocal: "弹唱谱", fingerstyle: "指弹谱", electric_tab: "电吉他谱" };
export type AiMode = keyof typeof aiModes;

export const tabPromptRules = [
  "六线谱音符为 [col, str, fret, tech?, link?]。col 从 0 开始，str 为 1–6，1 是最细弦，fret 为品位、x 或倚音（如 5s7）。同拍多弦用同一列。复杂小节可单独指定 cols，上限 64。",
  "技巧 tech 可用 b、b0.5、br、b0.5r、pb、pbr、b~、~、w~、nh、ah、ph、t、()、/ 或反斜线。连音 link 可用 h（击弦）、p（勾弦）、s（滑音）、tie。明确的推弦曲线可用对象 {col,str,fret,tech,bendCurve:[{position,semitones}]}。",
  "metas 可填 dur（音符分母）、dot、rest、accent、pm、letRing、tuplet、strum（down/up/mute/slap/arpeggio）。小节可填 repeatStart、repeatEnd、repeatCount、ending（1 或 2）。标明拍号与调弦。",
];

export function scorePrompt(mode: AiMode) {
  const lyrics = mode === "vocal";
  const section = {
    title: lyrics ? "前奏" : "A 段", kind: "intro", time: "4/4", cols: 8,
    bars: [{ chords: [[0, "C"]], notes: [[0, 5, "3"], [2, 1, "0"]], metas: [{ col: 0, dur: "4" }] }],
  };
  const example = {
    mode, title: "曲名", artist: "", bpm: 80, originalKey: "C", selectedKey: "C", capo: "", tuning: "standard",
    ...(lyrics ? { parts: [{ title: "主歌", repeat: 1, lines: [{ main: "[C]第一句[^G]歌词", alt: [] }] }], tabs: [section] }
      : { sections: [section] }),
  };
  return [
    `请忠实识别上传的吉他${aiModes[mode]}，仅返回一个 JSON 对象。不要补写原图没有的歌词、音符、和弦或演奏技巧。`,
    JSON.stringify(example, null, 2),
    lyrics ? "和弦放在歌词对应字前，[C]爱表示在字上，[^C]爱表示在字前，行尾可标延音和弦。叠行歌词写在 alt。tabs 只录独立前奏、间奏、尾奏。间奏填 kind: interlude 和 insertAfterLine（从 0 开始的全局歌词行号）。" : "",
    ...tabPromptRules,
  ].filter(Boolean).join("\n\n");
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("谱面字段应为 JSON 对象。");
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key.toLowerCase(), item]));
}

const list = (value: unknown) => Array.isArray(value) ? value : [];
const text = (value: unknown) => typeof value === "string" ? value : typeof value === "number" ? String(value) : "";

function integer(value: unknown, fallback: number, min: number, max: number) {
  const token = text(value).trim();
  const number = token ? Number(token) : fallback;
  if (!Number.isInteger(number) || number < min || number > max) throw new Error(`数值 ${token} 超出 ${min}–${max} 的范围。`);
  return number;
}

function parseLine(value: unknown): Line {
  const line = typeof value === "string" ? { main: value } : record(value);
  const main = text(line.main ?? line.text ?? line.lyric).replace(/[\r\n]/g, "");
  let lyrics = "";
  let cursor = 0;
  const chords: Chord[] = [];
  for (const match of main.matchAll(/\[(\^?)([^\[\]\r\n]+)\]/g)) {
    lyrics += main.slice(cursor, match.index);
    if (isChordToken(match[2])) chords.push({ Position: lyrics.length, Name: match[2].trim(), BeforeChar: match[1] === "^" });
    else lyrics += match[0];
    cursor = match.index + match[0].length;
  }
  lyrics += main.slice(cursor);
  if (!chords.length) {
    for (const item of list(line.chords)) {
      const chord: Record<string, unknown> = Array.isArray(item) ? { position: item[0], name: item[1] } : record(item);
      const position = integer(chord.position ?? chord.pos, -1, 0, lyrics.length);
      if (position > 0 && position < lyrics.length && /[\uDC00-\uDFFF]/.test(lyrics[position])) {
        throw new Error("和弦字位不能切分一个字符。");
      }
      chords.push({ Position: position, Name: text(chord.name).trim(), BeforeChar: (chord.beforechar ?? chord.before) === true });
    }
  }
  const alt = line.alt ?? line.altlyrics;
  const result = compactAiLyrics(main, lyrics, typeof alt === "string" ? [alt] : list(alt).map(text), chords.filter((chord) => chord.Name));
  return { ...result, PartTitle: text(line.parttitle).trim() || undefined, RepeatCount: integer(line.repeat, 1, 1, 16) };
}

const links: Record<string, string> = { h: "HammerOn", p: "PullOff", s: "Slide", tie: "Tie" };
const techniques: Record<string, string> = {
  b: "BendFull", "b0.5": "BendHalf", br: "BendRelease", "b0.5r": "BendHalfRelease", "b~": "BendFullVibrato",
  pb: "PreBend", pbr: "PreBendRelease", "~": "Vibrato", "w~": "WideVibrato",
  nh: "NaturalHarmonic", ah: "ArtificialHarmonic", ph: "PinchHarmonic", t: "Tap",
  "()": "GhostNote", "/": "SlideIn", "\\": "SlideOut",
};

function parseNote(value: unknown, columns: number): TabNote {
  const note: Record<string, unknown> = Array.isArray(value) ? { col: value[0], str: value[1], fret: value[2], tech: value[3], link: value[4] } : record(value);
  const fret = text(note.fret).trim().toLowerCase();
  const grace = /^(\d+)([shp])(\d+)$/.exec(fret);
  const main = grace?.[3] ?? fret;
  if (main !== "x" && !/^\d+$/.test(main)) throw new Error("六线谱音符缺少有效的品位。");
  const curve = list(note.bendcurve).map((value) => {
    const point = record(value);
    return { Position: Number(text(point.position) || "NaN"), Semitones: Number(text(point.semitones) || "NaN") };
  });
  if (curve.some((point, index) => !Number.isFinite(point.Position) || point.Position < 0 || point.Position > 1
      || !Number.isFinite(point.Semitones) || Math.abs(point.Semitones) > 12
      || (index > 0 && point.Position <= curve[index - 1].Position))) throw new Error("推弦曲线的时间或幅度无效。");
  return {
    Column: integer(note.col, -1, 0, columns - 1), StringIndex: integer(note.str, 0, 1, 6) - 1,
    Fret: main === "x" ? "x" : String(integer(main, -1, 0, 36)),
    GraceFret: grace ? String(integer(grace[1], -1, 0, 36)) : undefined,
    GraceLink: grace ? links[grace[2]] : undefined,
    LinkToNext: links[text(note.link).toLowerCase()], Technique: techniques[text(note.tech).toLowerCase()],
    BendCurve: curve.length ? curve : undefined,
  };
}

function parseBar(value: unknown, defaultColumns: number): TabBar {
  const bar = record(value);
  const columns = integer(bar.cols, defaultColumns, 1, 64);
  const strumNames: Record<string, string> = { down: "Down", up: "Up", slap: "Slap", mute: "Mute", arpeggio: "Arpeggio" };
  return {
    ColumnCount: columns, Marker: text(bar.marker), TimeSignature: text(bar.time) || undefined,
    RepeatStart: bar.repeatstart === true, RepeatEnd: bar.repeatend === true,
    RepeatCount: integer(bar.repeatcount, 2, 2, 16), AlternateEnding: integer(bar.ending, 0, 0, 2),
    Notes: list(bar.notes).map((note, index) => atScoreLocation(`第 ${index + 1} 个音符`, () => parseNote(note, columns))),
    ChordMarks: list(bar.chords).map((value) => {
      const chord: Record<string, unknown> = Array.isArray(value) ? { col: value[0], name: value[1] } : record(value);
      return { Column: integer(chord.col, -1, 0, columns - 1), Text: text(chord.name ?? chord.text).trim() };
    }).filter((chord) => chord.Text),
    ColumnMetas: list(bar.metas).map((value) => {
      const meta = record(value);
      const duration = Number(text(meta.dur));
      return {
        Column: integer(meta.col, -1, 0, columns - 1), Duration: [1, 2, 4, 8, 16, 32, 64].includes(duration) ? duration : undefined,
        IsRest: meta.rest === true, Dotted: meta.dot === true, Accent: meta.accent === true,
        PalmMute: meta.pm === true || meta.palmmute === true, LetRing: meta.letring === true,
        TupletGroup: integer(meta.tuplet, 0, 0, 7), Strum: strumNames[text(meta.strum).toLowerCase()],
      };
    }),
  };
}

function atScoreLocation<T>(location: string, parse: () => T): T {
  try { return parse(); }
  catch (error) {
    throw new Error(`${location}：${error instanceof Error ? error.message : String(error)}`);
  }
}

export function parseAiScore(raw: string, compactPhrases?: (score: Score, boundaries: Set<Line>) => void): Score {
  if (raw.length > 2 * 1024 * 1024) throw new Error("识谱结果过长，请按页导入。");
  const fenced = [...raw.matchAll(/\x60{3}(?:json)?\s*([\s\S]*?)\x60{3}/gi)]
    .map((match) => match[1].trim())
    .filter((candidate) => candidate.startsWith("{") && candidate.endsWith("}"))
    .sort((left, right) => right.length - left.length)[0];
  const first = raw.indexOf("{");
  const last = raw.lastIndexOf("}");
  const source = fenced ?? (first >= 0 && last > first ? raw.slice(first, last + 1) : raw.trim());
  // Match strings as whole tokens so comment markers and commas within lyrics stay intact.
  const clean = source.replace(/"(?:\\[\s\S]|[^"\\])*"|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,
    (token) => token.startsWith('"') ? token : " ");
  const parsed: unknown = JSON.parse(clean.replace(/"(?:\\[\s\S]|[^"\\])*"|,\s*(?=[}\]])/g,
    (token) => token.startsWith('"') ? token : ""));
  const root = record(parsed);
  if (!root.mode && !root.parts && !root.sections && !root.tabs && (Object.hasOwn(root, "tabsections")
      || list(root.lines).some((line) => line && typeof line === "object" && (Object.hasOwn(line, "Text") || Object.hasOwn(line, "Chords"))))) {
    return parsed as Score;
  }
  const mode = text(root.mode).toLowerCase();
  const arranged = mode === "electric_solo";
  const capo = text(root.capo).trim();
  const capoFret = Number(capo.match(/\d+/)?.[0] ?? 0);
  const boundaries = new Set<Line>();
  const Lines = root.parts === undefined ? list(root.lines).map(parseLine) : list(root.parts).flatMap((value) => {
    const part = record(value);
    const lines = list(part.lines).map(parseLine);
    if (lines[0]) {
      lines[0].PartTitle = text(part.title).trim();
      lines[0].RepeatCount = integer(part.repeat, 1, 1, 16);
      boundaries.add(lines[0]);
    }
    return lines;
  });
  const TabSections = [...list(root.tabs), ...list(root.sections)].map((value, index): TabSection => {
    const section = record(value);
    const kind = text(section.kind).toLowerCase() || (arranged ? "interlude" : "");
    const label = text(section.title).trim() || `六线谱段 ${index + 1}`;
    const columns = atScoreLocation(label, () => integer(section.cols, 8, 1, 64));
    const tuning = text(section.tuning ?? root.tuning).toLowerCase();
    const tuningId = tuning === "eb_standard" ? "eb" : tuning === "d_standard" ? "d_std" : tuning;
    return {
      Title: text(section.title), Kind: kind === "outro" ? "Outro" : kind === "interlude" ? "Interlude" : "Intro",
      InsertAfterLineIndex: integer(section.insertafterline, kind === "interlude" && Lines.length ? 0 : -1, -1, Lines.length),
      TimeSignature: text(section.time) || "4/4", ColumnsPerBar: columns, ShowRhythmStems: true,
      OpenStringMidi: Object.hasOwn(guitarTunings, tuningId) ? guitarTunings[tuningId as keyof typeof guitarTunings].midi : undefined,
      CapoFretOverride: arranged ? Math.min(capoFret, 12) : undefined,
      Bars: list(section.bars).map((bar, barIndex) => atScoreLocation(`${label} · 第 ${barIndex + 1} 小节`, () => parseBar(bar, columns))),
    };
  }).filter((section) => section.Bars.length);
  if (!Lines.some((line) => line.Text.trim() || line.Chords.length) && !TabSections.length) {
    throw new Error("识谱结果中没有可导入的歌词、和弦或六线谱。");
  }
  const score = {
    Title: text(root.title).trim() || "AI 导入曲谱", Artist: text(root.artist).trim(),
    Category: mode.startsWith("electric") ? "电吉他solo" : Lines.length ? "弹唱" : "指弹",
    Bpm: integer(root.bpm, 0, 0, 999), OriginalKey: text(root.originalkey) || "C",
    SelectedKey: text(root.selectedkey) || text(root.originalkey) || "C", Capo: capo,
    Lines, TabSections,
  };
  if (score.Category === "弹唱") compactPhrases?.(score, boundaries);
  return score;
}
