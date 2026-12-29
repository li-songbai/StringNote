import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { desktopSaveInProgress } from "@/desktop-save";
import { checkedLegacyDrillLog, legacyDrillStorageKey, loadLegacyDrillLog, mergeLegacyDrillLog, type LegacyDrillLog } from "@/legacy-drill-log";
import { drillStorageKey, loadDrillLog, saveDrillLog, type DrillRecord } from "@/drill-log-storage";

type Progress = { sessions: DrillRecord[]; legacy: LegacyDrillLog };
type State = Progress & { ready: boolean; stale: boolean; unsaved: boolean };
const empty = () => checkedLegacyDrillLog(null);
export const useDrillProgress = create<State>(() => ({
  sessions: [],
  legacy: empty(),
  ready: false,
  stale: false,
  unsaved: false,
}));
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
  const current = useDrillProgress.getState();
  if (current.ready && !current.stale) return;
  if (current.stale) {
    const state = await invoke<Progress>("load_drill_progress");
    useDrillProgress.setState({ ...state, ready: true, stale: false, unsaved: false });
    return;
  }
  const old = {
    sessions: loadDrillLog(true),
    legacy: loadLegacyDrillLog(),
  };
  const hasOld = old.sessions.length || old.legacy.speeds.length || old.legacy.bests.length || old.legacy.days.length;
  const state = hasOld ? await invoke<Progress>("merge_drill_progress", { progress: old }) : await invoke<Progress>("load_drill_progress");
  useDrillProgress.setState({ ...state, ready: true, stale: false });
  if (hasOld) {
    try { localStorage.removeItem(drillStorageKey); localStorage.removeItem(legacyDrillStorageKey); }
    catch { /* an idempotent retry preserves existing records */ }
  }
}

async function flush() {
  if (useDrillProgress.getState().stale) return;
  await initialize();
  if (!pending.length || useDrillProgress.getState().stale) return;
  const batch = pending.slice();
  const state = await invoke<Progress>("merge_drill_progress", { progress: { sessions: batch, legacy: empty() } });
  pending.splice(0, batch.length);
  useDrillProgress.setState({ ...state, unsaved: pending.length > 0 });
  if (!pending.length) {
    try { globalThis.localStorage?.removeItem(drillStorageKey); } catch { /* ignore */ }
  }
}

/** Synchronously snapshot unsaved drill sessions to localStorage on abnormal page exit so next startup merges them idempotently. */
export function snapshotPendingDrillProgress(): boolean {
  if (!pending.length || useDrillProgress.getState().stale) return false;
  const existing = loadDrillLog(false);
  return saveDrillLog([...existing, ...pending]);
}

export function initializeDrillProgress() { return serial(initialize); }
export function flushDrillProgress() { return serial(flush); }

export function settleDrillProgress() {
  // No need to initialize an unused store on quit. Any previous job is ahead of this fence.
  return serial(async () => {
    if (useDrillProgress.getState().stale) return;
    if (pending.length) await flush();
  });
}

export function recordDrillEvent(event: DrillRecord): Promise<boolean> {
  if (useDrillProgress.getState().stale) {
    return Promise.reject(new Error("练功记录尚未从恢复后的曲库重新加载，请先在设置中重试加载失败项。"));
  }
  if (event.kind === "stamp" && [...useDrillProgress.getState().sessions, ...pending].some((item) =>
    item.kind === "stamp" && item.date === event.date && item.presetId === event.presetId && item.bpm === event.bpm)) return Promise.resolve(false);
  pending.push(event);
  useDrillProgress.setState({ unsaved: true });
  return serial(async () => {
    if (useDrillProgress.getState().stale) {
      throw new Error("练功记录尚未从恢复后的曲库重新加载，请先在设置中重试加载失败项。");
    }
    await flush();
    return true;
  });
}

export function mergeOldDrillProgress(incoming: LegacyDrillLog): Promise<number> {
  if (desktopSaveInProgress()) return Promise.reject(new Error("正在保存并退出，未合并旧练功记录。"));
  if (useDrillProgress.getState().stale) {
    return Promise.reject(new Error("练功记录尚未从恢复后的曲库重新加载，请先在设置中重试加载失败项。"));
  }
  return serial(async () => {
    if (useDrillProgress.getState().stale) {
      throw new Error("练功记录尚未从恢复后的曲库重新加载，请先在设置中重试加载失败项。");
    }
    await flush();
    const { changes } = mergeLegacyDrillLog(useDrillProgress.getState().legacy, incoming);
    if (!changes) return 0;
    const state = await invoke<Progress>("merge_drill_progress", { progress: { sessions: [], legacy: incoming } });
    useDrillProgress.setState(state);
    return changes;
  });
}

/** Pre-commit step for library restore: flush pending drill records into the current DB before replacing it. */
export function prepareDrillProgressForRestore(): Promise<void> {
  return serial(flush);
}

/** Mark drill cache stale immediately upon restore commit (or uncertain outcome) so stale records never auto-save. */
export function invalidateDrillProgressForRestore(): void {
  pending.length = 0;
  useDrillProgress.setState({ ready: false, stale: true, unsaved: false });
}

/** Post-commit reload; clears `stale` only after loading fresh drill progress from the restored DB. */
export function reloadDrillProgressAfterRestore(): Promise<void> {
  return serial(async () => {
    const state = await invoke<Progress>("load_drill_progress");
    useDrillProgress.setState({ ...state, ready: true, stale: false, unsaved: false });
  });
}

export function maintainDrillProgress<T>(action: () => Promise<T>, reload = false): Promise<T> {
  return serial(async () => {
    await flush();
    const result = await action();
    if (reload) {
      const state = await invoke<Progress>("load_drill_progress");
      useDrillProgress.setState({ ...state, ready: true, stale: false, unsaved: false });
    }
    return result;
  });
}
