import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { desktopSaveInProgress } from "@/desktop-save";
import { checkedLegacyDrillLog, legacyDrillStorageKey, loadLegacyDrillLog, mergeLegacyDrillLog, type LegacyDrillLog } from "@/legacy-drill-log";
import { drillStorageKey, loadDrillLog, type DrillRecord } from "@/theory-drill-log";

type Progress = { sessions: DrillRecord[]; legacy: LegacyDrillLog };
type State = Progress & { ready: boolean; unsaved: boolean };
const empty = () => checkedLegacyDrillLog(null);
export const useDrillProgress = create<State>(() => ({ sessions: [], legacy: empty(), ready: false, unsaved: false }));
let tail: Promise<unknown> = Promise.resolve();
const pending: DrillRecord[] = [];

function serial<T>(run: () => Promise<T>): Promise<T> {
  const operation = tail.then(run);
  tail = operation.catch(() => {});
  return operation;
}

// Called inside the queue to order migration, logging and backup. Never discard an old
// browser copy before the native transaction completed.
async function initialize() {
  if (useDrillProgress.getState().ready) return;
  const old = {
    sessions: loadDrillLog(true),
    legacy: loadLegacyDrillLog(),
  };
  const hasOld = old.sessions.length || old.legacy.speeds.length || old.legacy.bests.length || old.legacy.days.length;
  const state = hasOld ? await invoke<Progress>("merge_drill_progress", { progress: old }) : await invoke<Progress>("load_drill_progress");
  useDrillProgress.setState({ ...state, ready: true });
  if (hasOld) {
    try { localStorage.removeItem(drillStorageKey); localStorage.removeItem(legacyDrillStorageKey); }
    catch { /* an idempotent retry preserves existing records */ }
  }
}

async function flush() {
  await initialize();
  if (!pending.length) return;
  const batch = pending.slice();
  const state = await invoke<Progress>("merge_drill_progress", { progress: { sessions: batch, legacy: empty() } });
  pending.splice(0, batch.length);
  useDrillProgress.setState({ ...state, unsaved: pending.length > 0 });
}

export function initializeDrillProgress() { return serial(initialize); }
export function flushDrillProgress() { return serial(flush); }

export function settleDrillProgress() {
  // No need to initialize an unused store on quit. Any previous job is ahead of this fence.
  return serial(async () => { if (pending.length) await flush(); });
}

export function recordDrillEvent(event: DrillRecord): Promise<boolean> {
  if (event.kind === "stamp" && [...useDrillProgress.getState().sessions, ...pending].some((item) =>
    item.kind === "stamp" && item.date === event.date && item.presetId === event.presetId && item.bpm === event.bpm)) return Promise.resolve(false);
  pending.push(event);
  useDrillProgress.setState({ unsaved: true });
  return serial(async () => { await flush(); return true; });
}

export function mergeOldDrillProgress(incoming: LegacyDrillLog): Promise<number> {
  if (desktopSaveInProgress()) return Promise.reject(new Error("正在保存并退出，未合并旧练功记录。"));
  return serial(async () => {
    await flush();
    const { changes } = mergeLegacyDrillLog(useDrillProgress.getState().legacy, incoming);
    if (!changes) return 0;
    const state = await invoke<Progress>("merge_drill_progress", { progress: { sessions: [], legacy: incoming } });
    useDrillProgress.setState(state);
    return changes;
  });
}

export function maintainDrillProgress<T>(action: () => Promise<T>, reload = false): Promise<T> {
  return serial(async () => {
    await flush();
    const result = await action();
    if (reload) useDrillProgress.setState(await invoke<Progress>("load_drill_progress"));
    return result;
  });
}
