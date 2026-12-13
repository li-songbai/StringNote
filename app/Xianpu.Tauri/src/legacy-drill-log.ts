export type LegacySpeed = { presetId: string; recordedAt: string; bpm: number };
export type LegacyBest = { presetId: string; bpm: number };
export type LegacyDay = { date: string; minutes: number; completedDrills: number };
export type LegacyDrillLog = { speeds: LegacySpeed[]; bests: LegacyBest[]; days: LegacyDay[] };

export const legacyDrillStorageKey = "stringnote:legacy-drill-log:v1";
const empty = (): LegacyDrillLog => ({ speeds: [], bests: [], days: [] });
const validPreset = (name: unknown): name is string => typeof name === "string" && /^[a-z\d_-]{1,120}$/i.test(name);
const validBpm = (bpm: number) => Number.isInteger(bpm) && bpm >= 25 && bpm <= 300;
function validDate(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(date + "T00:00:00Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

export function checkedLegacyDrillLog(value: unknown): LegacyDrillLog {
  if (!value || typeof value !== "object") return empty();
  const raw = value as Partial<LegacyDrillLog>;
  const speeds = Array.isArray(raw.speeds) ? raw.speeds.filter((item) =>
    item && validPreset(item.presetId) && validBpm(item.bpm) && typeof item.recordedAt === "string"
    && item.recordedAt.length <= 64 && validDate(item.recordedAt.slice(0, 10))).map((item) => ({
      presetId: item.presetId.toLowerCase(), bpm: item.bpm, recordedAt: item.recordedAt,
    })) : [];
  const bests = Array.isArray(raw.bests) ? raw.bests.filter((item) =>
    item && validPreset(item.presetId) && validBpm(item.bpm)).map((item) => ({ presetId: item.presetId.toLowerCase(), bpm: item.bpm })) : [];
  const days = Array.isArray(raw.days) ? raw.days.filter((item) =>
    item && typeof item.date === "string" && validDate(item.date) && Number.isInteger(item.minutes)
    && item.minutes >= 0 && item.minutes <= 1440 && Number.isInteger(item.completedDrills) && item.completedDrills >= 0
    && item.completedDrills <= 10000 && (item.minutes > 0 || item.completedDrills > 0)) : [];
  return { speeds, bests, days };
}

export function loadLegacyDrillLog(): LegacyDrillLog {
  const raw = globalThis.localStorage?.getItem(legacyDrillStorageKey);
  return raw ? checkedLegacyDrillLog(JSON.parse(raw)) : empty();
}

export function saveLegacyDrillLog(log: LegacyDrillLog) {
  if (!globalThis.localStorage) throw new Error("本机练功历史存储不可用。");
  globalThis.localStorage.setItem(legacyDrillStorageKey, JSON.stringify(log));
}

/** Imports are snapshots, not new workout sessions. Keep the highest daily totals. */
export function mergeLegacyDrillLog(current: LegacyDrillLog, incoming: LegacyDrillLog) {
  const speeds = new Map<string, LegacySpeed>();
  const bests = new Map<string, LegacyBest>();
  const days = new Map<string, LegacyDay>();
  let changes = 0;
  [current, incoming].forEach((log, index) => {
    for (const speed of log.speeds) {
      const id = `${speed.presetId}:${speed.recordedAt}:${speed.bpm}`;
      if (!speeds.has(id)) { speeds.set(id, speed); changes += index; }
    }
    for (const best of log.bests) {
      if ((bests.get(best.presetId)?.bpm ?? 0) < best.bpm) {
        bests.set(best.presetId, best); changes += index;
      }
    }
    for (const day of log.days) {
      const old = days.get(day.date);
      if (!old || day.minutes > old.minutes || day.completedDrills > old.completedDrills) {
        days.set(day.date, { date: day.date, minutes: Math.max(old?.minutes ?? 0, day.minutes),
          completedDrills: Math.max(old?.completedDrills ?? 0, day.completedDrills) });
        changes += index;
      }
    }
  });
  return { log: { speeds: [...speeds.values()], bests: [...bests.values()], days: [...days.values()] }, changes };
}
