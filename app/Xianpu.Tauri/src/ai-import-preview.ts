import { parseAiScore } from "./ai-score";
import { refingerArrangement, soloWarnings } from "./ai-solo-edit";
import { pinnedVoicing } from "./chord-diagram";
import type { Line, Score } from "./score";

export type LyricPreviewSegment = {
  chord?: string;
  beforeChar?: boolean;
  text: string;
};

export function buildLyricChordPreview(line: Line): LyricPreviewSegment[] {
  const sorted = [...line.Chords]
    .filter((chord) => typeof chord?.Name === "string" && chord.Name.trim())
    .sort((a, b) => a.Position - b.Position || Number(b.BeforeChar) - Number(a.BeforeChar));
  if (!sorted.length) return [{ text: line.Text }];
  const segments: LyricPreviewSegment[] = [];
  let cursor = 0;
  for (const chord of sorted) {
    const pos = Math.max(0, Math.min(chord.Position, line.Text.length));
    if (pos > cursor) {
      segments.push({ text: line.Text.slice(cursor, pos) });
      cursor = pos;
    }
    if (chord.BeforeChar || pos >= line.Text.length) {
      segments.push({ chord: chord.Name.trim(), beforeChar: chord.BeforeChar, text: "" });
    } else {
      const cp = line.Text.codePointAt(pos);
      const step = cp !== undefined && cp > 0xffff ? 2 : 1;
      segments.push({ chord: chord.Name.trim(), beforeChar: false, text: line.Text.slice(pos, pos + step) });
      cursor = pos + step;
    }
  }
  if (cursor < line.Text.length) segments.push({ text: line.Text.slice(cursor) });
  return segments;
}

type PreviewOptions = {
  arranging: boolean;
  refinger?: { low: number; high: number };
  compactPhrases?: Parameters<typeof parseAiScore>[1];
  reference?: string;
};

export function missingDiagramWarning(names: string[]): string | undefined {
  const unique = [...new Set(names.map((name) => name.trim()).filter(Boolean))];
  if (!unique.length) return undefined;
  return `以下和弦暂无内置指法图，导入后可在谱面点击补充指法：${unique.join("、")}。`;
}

export function unpinnedChordNames(score: Score): string[] {
  return [...new Set(
    score.Lines.flatMap((line) => line.Chords)
      .filter((chord) => chord.Name.trim() && !pinnedVoicing(chord.ShapeId))
      .map((chord) => chord.Name.trim()),
  )];
}

export function vocalImportWarnings(score: Score): string[] {
  const warnings: string[] = [];
  const hasLyrics = score.Lines.some((line) => line.Text.trim().length > 0);
  const chordCount = score.Lines.reduce((sum, line) => sum + line.Chords.length, 0);
  if (hasLyrics && chordCount === 0) {
    warnings.push("歌词行未识别到任何和弦标记，请确认原谱是否包含伴奏和弦。");
  }
  const chordOnlyLines = score.Lines.filter((line) => !line.Text.trim() && line.Chords.length > 0).length;
  if (chordOnlyLines > 0) {
    warnings.push(`有 ${chordOnlyLines} 行仅含过渡和弦而无歌词，请对照原谱确认位置。`);
  }
  return warnings;
}

export function prepareAiImport(raw: string, options: PreviewOptions) {
  const parsed = parseAiScore(raw, options.compactPhrases);
  // The legacy native-JSON pass-through may leave entirely optional arrays absent.
  const score: Score = { ...parsed, Lines: parsed.Lines ?? [], TabSections: parsed.TabSections ?? [] };
  if (!Array.isArray(score.Lines) || !Array.isArray(score.TabSections)
    || score.Lines.some((line) => !line || typeof line.Text !== "string" || !Array.isArray(line.Chords))
    || score.TabSections.some((section) => !section || !Array.isArray(section.Bars)
      || section.Bars.some((bar) => !bar || !Array.isArray(bar.Notes)))) {
    throw new Error("谱面字段不完整，请核对歌词、和弦与六线谱格式。");
  }
  const lines = score.Lines.filter((line) => line.Text.trim()).length;
  const chords = score.Lines.reduce((n, line) => n + line.Chords.length, 0);
  const bars = score.TabSections.reduce((n, section) => n + section.Bars.length, 0);
  const notes = score.TabSections.reduce((n, section) => n + section.Bars.reduce((m, bar) => m + bar.Notes.length, 0), 0);
  if (!lines && !chords && !bars) throw new Error("识谱结果中没有可导入的歌词、和弦或六线谱。");
  if (options.arranging && !notes) throw new Error("编排结果应包含六线谱音符。");
  const refingered = options.arranging && options.refinger
    ? refingerArrangement(score, options.refinger.low, options.refinger.high) : 0;
  const warnings = options.arranging ? soloWarnings(score, options.reference ?? "") : vocalImportWarnings(score);
  if (bars && !notes) warnings.push("六线谱没有录入音符，请确认是否确实是空小节或休止。");
  return { score, lines, chords, bars, notes, refingered, warnings };
}
