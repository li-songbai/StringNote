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
