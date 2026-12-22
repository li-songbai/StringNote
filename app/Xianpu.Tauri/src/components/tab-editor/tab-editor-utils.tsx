import { clampScoreBpm } from "@/backing-tempo";
import type { TabBarSettings, TabColumnMark, TabEdit, TabTechniqueShortcut } from "@/session";
import type { TabBar } from "@/tab";

export const options = (length: number, suffix = "") => Array.from({ length }, (_, index) =>
  <option key={index} value={index}>{index + 1}{suffix}</option>);

export const previewSpeeds = [50, 70, 85, 100];
export const timeSignatures = ["4/4", "3/4", "6/8", "2/4", "5/4", "7/8", "12/8"];

export const columnMarkKeys = new Map<string, TabColumnMark>([
  [".", "dotted"], [">", "accent"], ["m", "palmMute"], ["l", "letRing"], ["r", "rest"],
]);

export const techniqueKeys = new Map<string, TabTechniqueShortcut>([
  ["b", "bend"], ["v", "vibrato"], ["~", "vibrato"], ["t", "tap"],
  ["n", "harmonic"], ["g", "ghostNote"], ["\\", "slideOut"],
]);

export type BarPattern = Extract<TabEdit, { kind: "applyBarPattern" }>["pattern"];

export type TabPreviewStatus =
  | { kind: "countIn"; beat: number; total: number }
  | { kind: "playing"; bar: number; column: number; revision: number }
  | { kind: "finished" };

export type FretConnection = { kind: "grace"; fret: string; link: 1 | 2 | 3 } | { kind: "slideIn" };

export const connectionKeys = new Map<string, 1 | 2 | 3>([["h", 1], ["p", 2], ["s", 3], ["/", 3]]);
export const connectionLabels = { 1: "击弦", 2: "勾弦", 3: "滑音", 4: "连线" };

export const barPatterns: { id: BarPattern; label: string }[] = [
  { id: "strum44", label: "4/4 扫弦 ↓ ↓↑ ↑↓↑" },
  { id: "arpeggio44", label: "4/4 分解 53231323" },
  { id: "arpeggio34", label: "3/4 分解 532123" },
];

export const clampPreviewBpm = clampScoreBpm;

export function barSettings(bar?: TabBar): TabBarSettings {
  return {
    marker: bar?.Marker ?? "",
    timeSignature: bar?.TimeSignature ?? "",
    repeatStart: bar?.RepeatStart ?? false,
    repeatEnd: bar?.RepeatEnd ?? false,
    repeatCount: Math.max(2, Math.min(16, bar?.RepeatCount ?? 2)),
    alternateEnding: Math.max(0, Math.min(2, bar?.AlternateEnding ?? 0)),
    preserveImportedEnding: !bar?.AlternateEnding && Number.isInteger(bar?.AlternateEndingMask)
      && (bar?.AlternateEndingMask ?? 0) > 0 && (bar?.AlternateEndingMask ?? 0) <= 255,
  };
}

export type TabLoop = { section: number; count: number; bars: [number, number] };
export type TabSelection = { section: number; bar: number; column: number; string: number; loop?: TabLoop };
export type HistoryDirection = "undo" | "redo";
