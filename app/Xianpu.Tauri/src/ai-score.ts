import type { Chord, Line, Score } from "@/score";
import type { TabBar, TabNote, TabSection } from "@/tab";
import { guitarTunings } from "@/tunings";
import { compactAiLyrics, isChordToken } from "@/ai-lyrics";

export const aiModes = { vocal: "弹唱谱", fingerstyle: "指弹谱", electric_tab: "电吉他谱" };
export type AiMode = keyof typeof aiModes;

export const tabPromptRules = [
  "六线谱音符为 [col, str, fret, tech?, link?]。col 从 0 开始，str 为 1–6，1 是最细弦，fret 为品位、x 或倚音（如 5s7）。同拍垂直对齐的多弦音（含低音与高音闷音 x）必须共用同一 col。复杂小节可单独指定 cols，上限 64。",
  "技巧 tech 可用 b、b0.5、br、b0.5r、pb、pbr、b~、~、w~、nh、ah、ph、t、()、/ 或反斜线。连音 link 可用 h（击弦）、p（勾弦）、s（滑音）、tie（同弦延音弧线，含跨拍与跨小节延音）。明确的推弦曲线可用对象 {col,str,fret,tech,bendCurve:[{position,semitones}]}。",
  "metas 可填 dur（音符分母）、dot、rest、accent、pm、letRing、tuplet、strum（down/up/mute/slap/arpeggio；带方框的 x 切音扫弦填 mute，实心黑圆点击板/拍弦填 slap，竖向波浪箭头填 arpeggio）。小节可填 repeatStart、repeatEnd、repeatCount、ending（1 或 2）。标明拍号与调弦。",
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
    lyrics ? "和弦放在歌词对应字前，[C]爱表示在字上，[^C]爱表示在字前；句尾或句间无歌词的过渡/拖腔和弦标在该句行尾（不要压在上一句末尾实词字上）。和弦升降号后置（如 #Fm7 记为 F#m7，bEm7-5 记为 Ebm7b5，#Fm7-4 记为 F#m11）；若原图明确画出高把位或非常规和弦指法图，可用 [Am7:xx5555]（双位数用连字符如 [F#m:x-9-11-11-10-9]）附带六弦到一弦品位。按反复记号 ||:、段落标题或主副歌结构分段，不要把原图单纯的版面换行当成新段落。叠行歌词写在 alt。tabs 录独立前奏、间奏、尾奏（段落交界处独立的单音华彩/过门小节也可录为 kind: interlude，普通重复伴奏型不录进 tabs）。间奏填 kind: interlude 和 insertAfterLine（从 0 开始的全局歌词行号）。" : "",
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

export function parseAiPinnedShapeId(fretsRaw: unknown, fingersRaw?: unknown): string | undefined {
  let tokens: (string | number | null)[] | undefined;
  if (Array.isArray(fretsRaw) && fretsRaw.length === 6) {
    tokens = fretsRaw as (string | number | null)[];
  } else if (typeof fretsRaw === "string") {
    const clean = fretsRaw.trim();
    if (/^[x×\d]{6}$/i.test(clean)) tokens = [...clean];
    else {
      const split = clean.split(/[-\s,，]+/).filter(Boolean);
      if (split.length === 6) tokens = split;
    }
  }
  if (!tokens) return undefined;
  const frets: (number | null)[] = [];
  for (const item of tokens) {
    if (item === null || item === undefined || (typeof item === "number" && item < 0) || /^[x×]$/i.test(String(item).trim())) {
      frets.push(null);
      continue;
    }
    const raw = String(item).trim();
    if (!/^(?:0|[1-9]\d?)$/.test(raw)) return undefined;
    const fret = Number(raw);
    if (!Number.isInteger(fret) || fret < 0 || fret > 36) return undefined;
    frets.push(fret);
  }
  if (frets.every((fret) => fret === null)) return undefined;
  let fingerDigits = [0, 0, 0, 0, 0, 0];
  if (Array.isArray(fingersRaw) && fingersRaw.length === 6 && fingersRaw.every((v) => Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) <= 4)) {
    fingerDigits = fingersRaw.map(Number);
  } else if (typeof fingersRaw === "string" && /^[0-4]{6}$/.test(fingersRaw.trim())) {
    fingerDigits = [...fingersRaw.trim()].map(Number);
  }
  const fretSpec = frets.map((fret) => fret === null ? "x" : String(fret)).join("-");
  const fingerSpec = frets.map((fret, index) => (fret ?? 0) > 0 ? String(fingerDigits[index]) : "0").join("");
  return `pinned:${fretSpec}:${fingerSpec}`;
}

function splitInlineChordToken(rawToken: string): { name: string; shapeId?: string } | undefined {
  const trimmed = rawToken.trim();
  const colon = trimmed.indexOf(":");
  if (colon > 0) {
    const candidateName = trimmed.slice(0, colon).trim();
    const shapeId = parseAiPinnedShapeId(trimmed.slice(colon + 1));
    return isChordToken(candidateName) && shapeId ? { name: candidateName, shapeId } : undefined;
  }
  return isChordToken(trimmed) ? { name: trimmed } : undefined;
}

function validateNativeChord(raw: unknown, lineText: string, lineNumber: number, chordNumber: number): Chord {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`第 ${lineNumber} 句 · 第 ${chordNumber} 个和弦：和弦项应为对象且不能为空。`);
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.Name !== "string" || !obj.Name.trim()) {
    const hint = typeof obj.name === "string" && obj.name.trim() ? "（检测到小写 name，请改为 Name）" : "";
    throw new Error(`第 ${lineNumber} 句 · 第 ${chordNumber} 个和弦缺少 Name${hint}。`);
  }
  const posRaw = obj.Position;
  if (posRaw !== undefined && (typeof posRaw !== "number" || !Number.isInteger(posRaw) || posRaw < 0 || posRaw > lineText.length)) {
    throw new Error(`第 ${lineNumber} 句 · 第 ${chordNumber} 个和弦的位置 Position 无效（须为 0–${lineText.length} 的整数）。`);
  }
  const position = typeof posRaw === "number" ? posRaw : 0;
  if (position > 0 && position < lineText.length && /[\uDC00-\uDFFF]/.test(lineText[position])) {
    throw new Error(`第 ${lineNumber} 句 · 第 ${chordNumber} 个和弦的位置 Position 不能切分一个字符。`);
  }
  if (obj.BeforeChar !== undefined && typeof obj.BeforeChar !== "boolean") {
    throw new Error(`第 ${lineNumber} 句 · 第 ${chordNumber} 个和弦的 BeforeChar 须为布尔值。`);
  }
  if (obj.ShapeId !== undefined && typeof obj.ShapeId !== "string") {
    throw new Error(`第 ${lineNumber} 句 · 第 ${chordNumber} 个和弦的 ShapeId 须为字符串。`);
  }
  return {
    ...(obj as unknown as Chord),
    Name: obj.Name.trim(),
    Position: position,
    BeforeChar: obj.BeforeChar === true,
    ...(typeof obj.ShapeId === "string" ? { ShapeId: obj.ShapeId } : {}),
  };
}

function nativeColumns(value: unknown, fallback: number, location: string) {
  if (value === undefined || value === 0) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 64) {
    throw new Error(location + "：列数须为 1–64 的整数。");
  }
  return value;
}

function validateNativeScore(parsed: Record<string, unknown>): Score {
  const rawLines = parsed.Lines;
  if (rawLines !== undefined && !Array.isArray(rawLines)) {
    throw new Error("谱面 Lines 字段须为数组。");
  }
  const Lines: Line[] = (rawLines ?? []).map((rawLine, lineIdx) => {
    const lineNo = lineIdx + 1;
    if (!rawLine || typeof rawLine !== "object" || Array.isArray(rawLine)) {
      throw new Error(`第 ${lineNo} 句：歌词行应为对象。`);
    }
    const lineObj = rawLine as Record<string, unknown>;
    if (lineObj.Text !== undefined && typeof lineObj.Text !== "string") {
      throw new Error(`第 ${lineNo} 句：歌词 Text 须为字符串。`);
    }
    const lineText = typeof lineObj.Text === "string" ? lineObj.Text : "";
    if (lineObj.Chords !== undefined && !Array.isArray(lineObj.Chords)) {
      throw new Error(`第 ${lineNo} 句：和弦列表 Chords 须为数组。`);
    }
    const Chords = (lineObj.Chords ?? []).map((item, chordIdx) =>
      validateNativeChord(item, lineText, lineNo, chordIdx + 1));
    if (lineObj.AltLyrics !== undefined && (!Array.isArray(lineObj.AltLyrics) || lineObj.AltLyrics.some((v) => typeof v !== "string"))) {
      throw new Error(`第 ${lineNo} 句：叠行歌词 AltLyrics 须为字符串数组。`);
    }
    const AltLyrics = Array.isArray(lineObj.AltLyrics) ? (lineObj.AltLyrics as string[]) : [];
    return { ...(lineObj as unknown as Line), Text: lineText, AltLyrics, Chords };
  });

  const rawTabs = parsed.TabSections;
  if (rawTabs !== undefined && !Array.isArray(rawTabs)) {
    throw new Error("谱面 TabSections 字段须为数组。");
  }
  const TabSections: TabSection[] = (rawTabs ?? []).map((rawSec, secIdx) => {
    const secNo = secIdx + 1;
    if (!rawSec || typeof rawSec !== "object" || Array.isArray(rawSec)) {
      throw new Error(`六线谱段 ${secNo}：段落应为对象。`);
    }
    const secObj = rawSec as Record<string, unknown>;
    if (secObj.Bars !== undefined && !Array.isArray(secObj.Bars)) {
      throw new Error(`六线谱段 ${secNo}：小节列表 Bars 须为数组。`);
    }
    const baseColumns = Math.max(4, nativeColumns(secObj.ColumnsPerBar, 8, "六线谱段 " + secNo));
    const Bars: TabBar[] = (secObj.Bars ?? []).map((rawBar, barIdx) => {
      const barNo = barIdx + 1;
      if (!rawBar || typeof rawBar !== "object" || Array.isArray(rawBar)) {
        throw new Error(`六线谱段 ${secNo} · 第 ${barNo} 小节：小节应为对象。`);
      }
      const barObj = rawBar as Record<string, unknown>;
      const location = "六线谱段 " + secNo + " · 第 " + barNo + " 小节";
      const columns = nativeColumns(barObj.ColumnCount ?? barObj.columnCount, baseColumns, location);
      if (barObj.ColumnMetas != null && !Array.isArray(barObj.ColumnMetas)) {
        throw new Error(location + "：ColumnMetas 须为数组。");
      }
      const ColumnMetas = ((barObj.ColumnMetas ?? []) as unknown[]).map((raw, idx) => {
        const mark = raw as Record<string, unknown> | null;
        const at = location + " · 第 " + (idx + 1) + " 个节奏标记";
        if (!mark || typeof mark !== "object" || Array.isArray(mark)) throw new Error(at + "：标记应为对象。");
        const column = mark.Column ?? mark.column ?? 0;
        const rest = mark.IsRest ?? mark.isRest ?? false;
        if (typeof column !== "number" || !Number.isInteger(column) || column < 0 || column >= columns) {
          throw new Error(at + "：Column 超出小节范围。");
        }
        if (typeof rest !== "boolean") throw new Error(at + "：IsRest 须为布尔值。");
        const { column: _column, isRest: _rest, ...other } = mark;
        return { ...other, Column: column, IsRest: rest };
      });
      if (barObj.Notes !== undefined && !Array.isArray(barObj.Notes)) {
        throw new Error(`六线谱段 ${secNo} · 第 ${barNo} 小节：音符列表 Notes 须为数组。`);
      }
      const Notes = ((barObj.Notes ?? []) as unknown[]).map((rawNote, noteIdx) => {
        if (!rawNote || typeof rawNote !== "object" || Array.isArray(rawNote)) {
          throw new Error(`六线谱段 ${secNo} · 第 ${barNo} 小节 · 第 ${noteIdx + 1} 个音符：音符项应为对象。`);
        }
        const n = rawNote as Record<string, unknown>;
        if (typeof n.Column !== "number" || !Number.isInteger(n.Column) || n.Column < 0 || n.Column >= columns
          || typeof n.StringIndex !== "number" || !Number.isInteger(n.StringIndex) || n.StringIndex < 0 || n.StringIndex > 5
          || typeof n.Fret !== "string" || !n.Fret.trim()) {
          throw new Error(`六线谱段 ${secNo} · 第 ${barNo} 小节 · 第 ${noteIdx + 1} 个音符：缺少有效的 Column、StringIndex 或 Fret。`);
        }
        return rawNote as TabNote;
      });
      // Rust defaults an omitted bar width to 8, even for a 12-column section.
      const { columnCount: _width, ...bar } = barObj;
      return { ...(bar as unknown as TabBar), ColumnCount: columns, Notes, ColumnMetas };
    });
    return { ...(secObj as unknown as TabSection), Bars };
  });

  return {
    ...(parsed as unknown as Score),
    Title: typeof parsed.Title === "string" ? parsed.Title : "",
    Lines,
    TabSections,
  };
}

function parseLine(value: unknown, lineNumber = 1): Line {
  if (!value || (typeof value !== "string" && (typeof value !== "object" || Array.isArray(value)))) {
    throw new Error(`第 ${lineNumber} 句：歌词行格式无效。`);
  }
  const line = typeof value === "string" ? { main: value } : record(value);
  const main = text(line.main ?? line.text ?? line.lyric).replace(/[\r\n]/g, "");
  let lyrics = "";
  let cursor = 0;
  const chords: Chord[] = [];
  for (const match of main.matchAll(/\[(\^?)([^\[\]\r\n]+)\]/g)) {
    lyrics += main.slice(cursor, match.index);
    const parsedChord = splitInlineChordToken(match[2]);
    if (parsedChord) {
      chords.push({
        Position: lyrics.length,
        Name: parsedChord.name,
        BeforeChar: match[1] === "^",
        ...(parsedChord.shapeId ? { ShapeId: parsedChord.shapeId } : {}),
      });
    } else lyrics += match[0];
    cursor = match.index + match[0].length;
  }
  lyrics += main.slice(cursor);
  if (!chords.length && line.chords !== undefined) {
    if (!Array.isArray(line.chords)) throw new Error(`第 ${lineNumber} 句：chords 须为数组。`);
    for (const [chordIdx, item] of line.chords.entries()) {
      const chordLabel = `第 ${lineNumber} 句 · 第 ${chordIdx + 1} 个和弦`;
      if (!item || (typeof item !== "object")) throw new Error(`${chordLabel}：和弦项不能为空。`);
      const chord: Record<string, unknown> = Array.isArray(item) ? { position: item[0], name: item[1], frets: item[2] } : record(item);
      const rawName = text(chord.name).trim();
      if (!rawName) throw new Error(`${chordLabel}缺少 Name。`);
      const position = atScoreLocation(chordLabel, () => integer(chord.position ?? chord.pos, -1, 0, lyrics.length));
      if (position > 0 && position < lyrics.length && /[\uDC00-\uDFFF]/.test(lyrics[position])) {
        throw new Error(`${chordLabel}：和弦字位不能切分一个字符。`);
      }
      const inline = splitInlineChordToken(rawName);
      const shapeId = parseAiPinnedShapeId(chord.frets, chord.fingers) ?? inline?.shapeId;
      chords.push({
        Position: position,
        Name: inline?.name ?? rawName,
        BeforeChar: (chord.beforechar ?? chord.before) === true,
        ...(shapeId ? { ShapeId: shapeId } : {}),
      });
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
    return validateNativeScore(parsed as Record<string, unknown>);
  }
  const mode = text(root.mode).toLowerCase();
  const arranged = mode === "electric_solo";
  const capo = text(root.capo).trim();
  const capoFret = Number(capo.match(/\d+/)?.[0] ?? 0);
  const boundaries = new Set<Line>();
  let globalLineNo = 0;
  const Lines = root.parts === undefined
    ? list(root.lines).map((item) => parseLine(item, ++globalLineNo))
    : list(root.parts).flatMap((value) => {
      const part = record(value);
      const lines = list(part.lines).map((item) => parseLine(item, ++globalLineNo));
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
