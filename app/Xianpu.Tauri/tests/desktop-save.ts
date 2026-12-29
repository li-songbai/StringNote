import assert from "node:assert/strict";
import { desktopBeforeSave, desktopSaveInProgress, freezeForDesktopAction, persistBeforeDesktopAction } from "../src/desktop-save";
import { changeNotebook, flushNotebook, useNotebook } from "../src/notebook-store";
import { recordDrillEvent, settleDrillProgress, snapshotPendingDrillProgress, useDrillProgress } from "../src/drill-progress-store";
import { drillStorageKey, loadDrillLog } from "../src/drill-log-storage";
import { settleRealSongDeck, writeDeckTrack } from "../src/real-song-deck";

export async function testDesktopSave() {
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const oldDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const oldStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const storageMap = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => { storageMap.set(k, v); },
      removeItem: (k: string) => { storageMap.delete(k); },
    },
  });
  const notes = useNotebook.getState();
  const drills = useDrillProgress.getState();
  const surface = { inert: false };
  const mockWindow = new EventTarget();
  let canWrite = false;
  let completions = 0;
  let preparations = 0;
  const persisted = new Map<string, Record<string, unknown>>();
  const browser = Object.assign(mockWindow, {
    __TAURI_INTERNALS__: {
      async invoke(command: string, args: Record<string, unknown>) {
        assert.ok(["save_theory_notebook", "merge_drill_progress", "store_real_song_settings"].includes(command));
        if (!canWrite) throw new Error("隔离测试：写盘失败");
        persisted.set(command, args);
        return args.progress;
      },
    },
  });
  browser.addEventListener(desktopBeforeSave, () => { preparations++; });
  Object.defineProperty(globalThis, "window", { configurable: true, value: browser });
  Object.defineProperty(globalThis, "document", { configurable: true, value: { querySelectorAll: () => [surface] } });
  useNotebook.setState({ ready: true, locked: false });
  useDrillProgress.setState({ ready: true });
  try {
    // The most recent edit is still waiting for the notebook debounce.
    assert.equal(changeNotebook(() => [{
      id: "test-note", title: "最后一个字", tag: "音阶", body: "要保存", summary: "",
      snapshot: { tuningId: "standard", root: 0, scale: "major", layer: "scale",
        positionId: "", capo: 0, labels: "degree", chord: "C", picked: Array(6).fill(null), shapeIndex: 0 },
    }], () => {}), true);

    // The existing drill and real-song queues must retain their draft after a failed native write.
    const logged = recordDrillEvent({ kind: "session", date: "2026-12-16", presetId: "test", title: "练习", bpm: 60, seconds: 9 });
    const track = writeDeckTrack({ id: "test-song", name: "真歌", mime: "audio/wav", bytes: 42, added: 1, speed: 0.75 });
    await Promise.all([assert.rejects(logged, /写盘失败/), assert.rejects(track, /写盘失败/)]);
    assert.equal(useDrillProgress.getState().unsaved, true);
    // C5-2: Abnormal exit (pagehide) snapshots unsaved pending drill records to localStorage fallback
    assert.equal(snapshotPendingDrillProgress(), true);
    assert.equal(loadDrillLog(false).length, 1);
    assert.equal(loadDrillLog(false)[0].seconds, 9);

    const pending = [
      { name: "收集本", save: flushNotebook },
      { name: "练功历史", save: settleDrillProgress },
      { name: "真歌库设置", save: settleRealSongDeck },
    ];
    const tryExit = () => freezeForDesktopAction(() => persistBeforeDesktopAction(pending, async () => {
      assert.equal(surface.inert, true);
      assert.equal(persisted.size, 3);
      completions++;
    }));
    await assert.rejects(tryExit(), /收集本.*真歌库设置/);
    assert.equal(useNotebook.getState().saveState, "failed");
    assert.equal(completions, 0);
    assert.equal(surface.inert, false);
    assert.equal(desktopSaveInProgress(), false);
    canWrite = true;
    await tryExit();
    assert.equal(completions, 1);
    assert.equal(preparations, 2);
    assert.equal(surface.inert, false);
    assert.equal(useNotebook.getState().saveState, "idle");
    assert.equal(useDrillProgress.getState().unsaved, false);
    assert.equal(storageMap.has(drillStorageKey), false, "successful drill flush must clear localStorage fallback");
    assert.deepEqual(persisted.get("save_theory_notebook")?.cards, useNotebook.getState().cards);
    assert.equal(persisted.get("store_real_song_settings")?.id, "test-song");
  } finally {
    useNotebook.setState(notes);
    useDrillProgress.setState(drills);
    if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow);
    else delete (globalThis as { window?: Window }).window;
    if (oldDocument) Object.defineProperty(globalThis, "document", oldDocument);
    else delete (globalThis as { document?: Document }).document;
    if (oldStorage) Object.defineProperty(globalThis, "localStorage", oldStorage);
    else delete (globalThis as { localStorage?: Storage }).localStorage;
  }
}
