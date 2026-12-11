import { drillPresets, drillScore, generateDrill } from "./theory-drill";
import { pitchNames } from "./theory";
import type { Score } from "./score";

export type DrillRecord = {
  date: string;
  presetId: string;
  title: string;
  bpm: number;
  seconds: number;
};

const STORAGE_KEY = "stringnote:drill-log:v1";

export function localDateKey(now = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function loadDrillLog(): DrillRecord[] {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is DrillRecord =>
      item && typeof item.date === "string" && typeof item.presetId === "string"
      && typeof item.bpm === "number" && typeof item.seconds === "number");
  } catch {
    return [];
  }
}

export function saveDrillLog(records: DrillRecord[]): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(records.slice(-500)));
  } catch {
    // Ignore storage quota or restricted context failures.
  }
}

export function appendDrillSession(
  records: DrillRecord[],
  presetId: string,
  title: string,
  bpm: number,
  seconds: number,
  now = new Date(),
): DrillRecord[] {
  if (seconds < 8) return records;
  const next = [...records, { date: localDateKey(now), presetId, title, bpm, seconds: Math.round(seconds) }].slice(-500);
  saveDrillLog(next);
  return next;
}

export function drillStats(records: DrillRecord[], presetId: string, now = new Date()) {
  const today = localDateKey(now);
  const todayRecords = records.filter((item) => item.date === today);
  const todaySeconds = todayRecords.reduce((sum, item) => sum + item.seconds, 0);
  const dates = new Set(records.map((item) => item.date));
  let streak = 0;
  const cursor = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  while (dates.has(localDateKey(cursor))) {
    streak++;
    cursor.setDate(cursor.getDate() - 1);
  }
  const presetHistory = records.filter((item) => item.presetId === presetId);
  const bestBpm = presetHistory.reduce((best, item) => Math.max(best, item.bpm), 0);
  const recentBpms = presetHistory.slice(-6).map((item) => item.bpm);
  return { todaySessions: todayRecords.length, todaySeconds, streak, bestBpm, recentBpms };
}

export function buildWorkbookScore(
  presetIds: string[],
  root: number,
  tuning: number[],
  positionId = "",
  bpmOverrides: Record<string, number> = {},
): Score {
  const chosen = presetIds
    .map((id) => drillPresets.find((preset) => preset.id === id))
    .filter((preset): preset is (typeof drillPresets)[number] => Boolean(preset));
  const list = chosen.length ? chosen : [drillPresets[0]];
  const sections = list.flatMap((preset) => {
    const bpm = bpmOverrides[preset.id] ?? preset.bpm;
    const steps = generateDrill(preset, root, tuning, positionId);
    const single = drillScore(preset, root, tuning, bpm, steps);
    return (single.TabSections ?? []).map((section) => ({
      ...section,
      Title: `${preset.title} · ${bpm} BPM`,
    }));
  });
  return {
    Title: `指板练功练习册 (${pitchNames[root]} 调 · ${list.length} 课)`,
    Category: "指弹",
    Bpm: list[0].bpm,
    OriginalKey: pitchNames[root],
    Lines: [],
    TabSections: sections,
  };
}
