import { drillPresets, drillScore, followsBoardScale, generateDrill, resolveDrillPreset, type DrillOptions, type DrillPositionBounds, type DrillRecipe } from "./theory-drill";
import { pitchNames, scales, type ScaleId } from "./theory";
import type { Score } from "./score";
import type { LegacyDrillLog } from "./legacy-drill-log";

export type DrillRecord = {
  date: string;
  presetId: string;
  title: string;
  bpm: number;
  seconds: number;
  kind?: "session" | "stamp" | "legacy";
  recordedAt?: string;
};

export const drillStorageKey = "stringnote:drill-log:v1";

export function localDateKey(now = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function loadDrillLog(strict = false): DrillRecord[] {
  try {
    const raw = globalThis.localStorage?.getItem(drillStorageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is DrillRecord =>
      item && typeof item.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.date) && typeof item.presetId === "string"
      && typeof item.title === "string" && Number.isInteger(item.bpm) && item.bpm >= 30 && item.bpm <= 240
      && Number.isInteger(item.seconds) && item.seconds >= 0
      && (item.kind === undefined || item.kind === "session" || item.kind === "stamp"));
  } catch (error) {
    if (strict) throw error;
    return [];
  }
}

export function saveDrillLog(records: DrillRecord[]): boolean {
  try {
    if (!globalThis.localStorage) return false;
    globalThis.localStorage.setItem(drillStorageKey, JSON.stringify(records.slice(-500)));
    return true;
  } catch { return false; }
}

export function appendDrillSession(
  records: DrillRecord[],
  presetId: string,
  title: string,
  bpm: number,
  seconds: number,
  now = new Date(),
): DrillRecord[] {
  if (!Number.isFinite(seconds) || seconds < 8 || !Number.isInteger(bpm) || bpm < 30 || bpm > 240) return records;
  return [...records, { date: localDateKey(now), presetId, title, bpm, seconds: Math.round(seconds), kind: "session", recordedAt: now.toISOString() } satisfies DrillRecord].slice(-500);
}

export function stampDrillSpeed(records: DrillRecord[], presetId: string, title: string, bpm: number, now = new Date()): DrillRecord[] {
  if (!Number.isInteger(bpm) || bpm < 30 || bpm > 240) return records;
  const date = localDateKey(now);
  if (records.some((item) => item.date === date && item.presetId === presetId && item.bpm === bpm && item.kind === "stamp")) return records;
  return [...records, { date, presetId, title, bpm, seconds: 0, kind: "stamp", recordedAt: now.toISOString() } satisfies DrillRecord].slice(-500);
}

export function drillStats(records: DrillRecord[], presetId: string, now = new Date(), legacy?: LegacyDrillLog) {
  const today = localDateKey(now);
  const todayRecords = records.filter((item) => item.date === today && item.kind !== "stamp");
  const todayStamps = records.filter((item) => item.date === today && item.kind === "stamp").length;
  const todaySeconds = todayRecords.reduce((sum, item) => sum + item.seconds, 0);
  const legacyDay = legacy?.days.find((day) => day.date === today);
  const dates = new Set([
    ...records.map((item) => item.date), ...(legacy?.days.map((day) => day.date) ?? []),
    ...(legacy?.speeds.map((item) => item.recordedAt.slice(0, 10)) ?? []),
  ]);
  let streak = 0;
  const cursor = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  while (dates.has(localDateKey(cursor))) {
    streak++;
    cursor.setDate(cursor.getDate() - 1);
  }
  const older: DrillRecord[] = (legacy?.speeds ?? []).filter((item) => item.presetId === presetId).map((item) => ({
    ...item, date: item.recordedAt.slice(0, 10), title: "", seconds: 0, kind: "legacy",
  }));
  const timeFor = (item: DrillRecord) => {
    const time = item.recordedAt ? Date.parse(item.recordedAt) : Number.NaN;
    return Number.isFinite(time) ? time : Number.MAX_SAFE_INTEGER;
  };
  const presetHistory = [...older, ...records.filter((item) => item.presetId === presetId)]
    .sort((a, b) => a.date.localeCompare(b.date) || timeFor(a) - timeFor(b));
  const previousBest = legacy?.bests.find((item) => item.presetId === presetId)?.bpm ?? 0;
  const bestBpm = presetHistory.reduce((best, item) => Math.max(best, item.bpm), previousBest);
  const recentBpms = presetHistory.slice(-6).map((item) => item.bpm);
  const masteredBpm = presetHistory.reduce((best, item) => item.kind === "stamp" || item.kind === "legacy" ? Math.max(best, item.bpm) : best, previousBest);
  return { todaySessions: todayRecords.length, todayStamps, todaySeconds, streak, bestBpm, recentBpms, masteredBpm, presetHistory,
    legacyTodayMinutes: legacyDay?.minutes ?? 0, legacyTodayDrills: legacyDay?.completedDrills ?? 0 };
}

export type DrillWorkbookContext = {
  boardScale?: ScaleId;
  positionBounds?: DrillPositionBounds;
  recipes?: Record<string, DrillRecipe>;
  optionsByPreset?: Record<string, DrillOptions>;
};

export function buildWorkbookScore(
  presetIds: string[],
  root: number,
  tuning: number[],
  positionId = "",
  bpmOverrides: Record<string, number> = {},
  options?: DrillOptions,
  context: DrillWorkbookContext = {},
): Score {
  const chosen = presetIds
    .map((id) => drillPresets.find((preset) => preset.id === id))
    .filter((preset): preset is (typeof drillPresets)[number] => Boolean(preset));
  const list = chosen.length ? chosen : [drillPresets[0]];
  const lessons = list.flatMap((entry) => {
    const preset = resolveDrillPreset(entry, context.recipes?.[entry.id], context.boardScale);
    const bpm = bpmOverrides[preset.id] ?? preset.bpm;
    const steps = generateDrill(preset, root, tuning, positionId, context.positionBounds, context.optionsByPreset?.[preset.id] ?? options);
    const scaleSuffix = followsBoardScale(entry) ? ` · ${scales[preset.scale].label}` : "";
    return drillScore(preset, root, tuning, bpm, steps).TabSections.filter((section) => section.Bars.length > 0)
      .map((section) => ({ bpm, section: { ...section, Title: preset.title + scaleSuffix + " · " + bpm + " BPM" } }));
  });
  const tempos = new Set(lessons.map(({ bpm }) => bpm));
  return {
    Title: "指板练功练习册（" + pitchNames[root] + " 调 · " + lessons.length + " 课）",
    Category: "电吉他solo",
    Bpm: tempos.size === 1 ? lessons[0]?.bpm : undefined,
    OriginalKey: pitchNames[root],
    Lines: [],
    TabSections: lessons.map(({ section }) => section),
  };
}
