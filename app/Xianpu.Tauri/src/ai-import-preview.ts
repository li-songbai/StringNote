import { parseAiScore } from "./ai-score";
import { refingerArrangement, soloWarnings } from "./ai-solo-edit";
import type { Score } from "./score";

type PreviewOptions = {
  arranging: boolean;
  refinger?: { low: number; high: number };
  compactPhrases?: Parameters<typeof parseAiScore>[1];
  reference?: string;
};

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
  const warnings = options.arranging ? soloWarnings(score, options.reference ?? "") : [];
  if (bars && !notes) warnings.push("六线谱没有录入音符，请确认是否确实是空小节或休止。");
  return { score, lines, chords, bars, notes, refingered, warnings };
}
