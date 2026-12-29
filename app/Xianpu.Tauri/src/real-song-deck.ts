import { invokeBinary } from "./platform/binary-ipc";
import { invoke } from "@tauri-apps/api/core";
import { desktopSaveInProgress } from "./desktop-save";
import type { AudioKeyResult } from "@/ear-trainer";

export type DeckTrack = {
  id: string;
  name: string;
  mime: string;
  bytes: number;
  added: number;
  a?: number;
  b?: number;
  speed?: number;
  root?: number;
  minor?: boolean;
  analysis?: AudioKeyResult;
  legacyReference?: string;
};
export type HydratedDeckTrack = DeckTrack & { file: File };

export type DeckKeyChoice = { root: number; minor: boolean };

export function confirmedDeckKey(track: Pick<DeckTrack, "root" | "minor">, draft?: DeckKeyChoice): DeckKeyChoice | undefined {
  if (draft || track.root === undefined || !Number.isInteger(track.root) || track.root < 0 || track.root > 11) return undefined;
  return { root: track.root, minor: track.minor ?? false };
}

export type DeckBridgeInput = {
  file: File;
  tonic?: number;
  minor: boolean;
  speed: number;
  loopRange: [number, number] | null;
};
export type DeckBridge = {
  currentTitle?: string;
  busy: boolean;
  transfer: (input: DeckBridgeInput, createNew: boolean) => void;
};

export type DeckSettings = Partial<Pick<DeckTrack, "a" | "b" | "speed" | "root" | "minor" | "analysis" | "legacyReference">>;

async function transact<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("stringnote-real-song", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("tracks", { keyPath: "id" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction("tracks", mode);
      const req = action(tx.objectStore("tracks"));
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = () => reject(tx.error ?? req.error ?? new Error("歌曲库操作中断"));
    });
  } finally { db.close(); }
}

type LegacyDeckTrack = DeckTrack & { file: File };
type Saved = { id: string; added: boolean };

let writeTail: Promise<unknown> = Promise.resolve();
let migrated = false;
let deckStale = false;
const pendingSettings = new Map<string, DeckTrack>();
function writeSerial<T>(operation: () => Promise<T>): Promise<T> {
  const next = writeTail.then(operation);
  writeTail = next.catch(() => {});
  return next;
}

const DECK_STALE_ERROR = "真歌库尚未从恢复后的曲库重新加载，请先在设置中重试加载失败项。";

export function isRealSongDeckStale(): boolean {
  return deckStale;
}

function settingsFor(track: DeckSettings): DeckSettings {
  return { a: track.a, b: track.b, speed: track.speed, root: track.root, minor: track.minor, analysis: track.analysis, legacyReference: track.legacyReference };
}

async function nativeAdd(file: File, added = Date.now(), settings?: DeckSettings): Promise<Saved> {
  const meta = new TextEncoder().encode(JSON.stringify({
    filename: file.name, mime: file.type, added, settings: settingsFor(settings ?? {}),
  }));
  const audio = new Uint8Array(await file.arrayBuffer());
  const payload = new Uint8Array(meta.length + 1 + audio.byteLength);
  payload.set(meta);
  payload.set(audio, meta.length + 1);
  return invokeBinary<Saved>("add_real_song_track", payload);
}

async function migrateDeck() {
  if (migrated || typeof indexedDB === "undefined") {
    migrated = true;
    return;
  }
  const old = await transact("readonly", (store) => store.getAll()) as LegacyDeckTrack[];
  // Keep the old audio until import of that specific track has been confirmed.
  for (const track of old) {
    await nativeAdd(track.file, track.added, track);
    await transact("readwrite", (store) => store.delete(track.id));
  }
  migrated = true;
}

export const deckRestoredEvent = "stringnote:real-song-restored";
export const readDeckTracks = () => writeSerial(async () => {
  await migrateDeck();
  const tracks = await invoke<DeckTrack[]>("list_real_song_tracks");
  deckStale = false;
  return tracks;
});
export const addDeckTrack = (file: File) => {
  if (desktopSaveInProgress()) return Promise.reject(new Error("正在保存并退出，未开始导入这首歌。"));
  if (deckStale) return Promise.reject(new Error(DECK_STALE_ERROR));
  return writeSerial(async () => {
    if (deckStale) throw new Error(DECK_STALE_ERROR);
    await migrateDeck();
    return nativeAdd(file);
  });
};
export const readDeckFile = async (track: DeckTrack): Promise<File> => {
  const audio = await invoke<ArrayBuffer>("read_real_song_audio", { id: track.id });
  return new File([audio], track.name, { type: track.mime });
};
async function flushTrack(id: string) {
  if (deckStale) return;
  const track = pendingSettings.get(id);
  if (!track) return;
  await invoke<void>("store_real_song_settings", { id, settings: settingsFor(track) });
  if (pendingSettings.get(id) === track) pendingSettings.delete(id);
}
export const writeDeckTrack = (track: DeckTrack) => {
  if (desktopSaveInProgress()) return Promise.reject(new Error("正在保存并退出，未接收新改动。"));
  if (deckStale) return Promise.reject(new Error(DECK_STALE_ERROR));
  pendingSettings.set(track.id, track);
  return writeSerial(async () => {
    if (deckStale) {
      pendingSettings.delete(track.id);
      throw new Error(DECK_STALE_ERROR);
    }
    await flushTrack(track.id);
  });
};
export function saveDeckKey(id: string, key: DeckKeyChoice, latest: () => DeckTrack | undefined) {
  if (desktopSaveInProgress()) return Promise.reject(new Error("正在保存并退出，未接收新调号。"));
  if (deckStale) return Promise.reject(new Error(DECK_STALE_ERROR));
  return writeSerial(async () => {
    if (deckStale) throw new Error(DECK_STALE_ERROR);
    const track = latest();
    if (!track) return false;
    const pending = pendingSettings.get(id);
    await invoke<void>("store_real_song_settings", { id, settings: settingsFor({ ...track, ...key }) });
    const newer = pendingSettings.get(id);
    if (newer && newer !== pending) pendingSettings.set(id, { ...newer, ...key });
    else pendingSettings.delete(id);
    return true;
  });
}

export const removeDeckTrack = (id: string) => {
  if (desktopSaveInProgress()) return Promise.reject(new Error("正在保存并退出，未移除此歌曲。"));
  if (deckStale) return Promise.reject(new Error(DECK_STALE_ERROR));
  return writeSerial(async () => {
    if (deckStale) throw new Error(DECK_STALE_ERROR);
    await invoke<void>("remove_real_song_track", { id });
    pendingSettings.delete(id);
  });
};

export function settleRealSongDeck() {
  return writeSerial(async () => {
    if (deckStale) return;
    for (const id of pendingSettings.keys()) await flushTrack(id);
  });
}

/** Pre-commit step for library restore: migrate and flush pending deck settings before DB replacement. */
export function prepareRealSongDeckForRestore(): Promise<void> {
  return writeSerial(async () => {
    if (deckStale) return;
    await migrateDeck();
    for (const id of pendingSettings.keys()) await flushTrack(id);
  });
}

/** Mark real-song deck stale immediately upon restore commit (or uncertain outcome) so stale settings never auto-save. */
export function invalidateRealSongDeckForRestore(): void {
  pendingSettings.clear();
  deckStale = true;
}

/** Post-commit reload; verifies native list loads cleanly before clearing `deckStale` and notifying mounted UI. */
export function reloadRealSongDeckAfterRestore(): Promise<DeckTrack[]> {
  return writeSerial(async () => {
    const tracks = await invoke<DeckTrack[]>("list_real_song_tracks");
    deckStale = false;
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(deckRestoredEvent, { detail: tracks }));
    }
    return tracks;
  });
}

export function maintainRealSongDeck<T>(operation: () => Promise<T>, reload = false) {
  return writeSerial(async () => {
    await migrateDeck();
    for (const id of pendingSettings.keys()) await flushTrack(id);
    const result = await operation();
    if (reload) {
      const tracks = await invoke<DeckTrack[]>("list_real_song_tracks");
      deckStale = false;
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent(deckRestoredEvent, { detail: tracks }));
      }
    }
    return result;
  });
}

const MIN_LOOP = 1.5;
export function isDeckLoop(a: number | undefined, b: number | undefined, duration: number): a is number {
  return a !== undefined && b !== undefined && a >= 0 && b <= duration && b - a >= 0.1;
}

export function deckLoopFromDrag(start: number, end: number, duration: number): { a: number; b: number } | null {
  const a = Math.max(0, Math.min(start, end));
  const b = Math.min(duration, Math.max(start, end));
  return isDeckLoop(a, b, duration) && b - a >= MIN_LOOP ? { a, b } : null;
}

export function deckLoopFromB(a: number | undefined, at: number, duration: number): { a: number; b: number } | null {
  let start = a ?? Math.max(0, at - 12);
  if (duration > 2 && start >= duration - MIN_LOOP) start = Math.max(0, duration - 6);
  const end = at - start < MIN_LOOP ? Math.min(duration, start + 12) : at;
  return deckLoopFromDrag(start, end, duration);
}

export function waveformPath(buffer: AudioBuffer, columns = 360): string {
  const left = buffer.getChannelData(0);
  const right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : left;
  const bars: string[] = [];
  for (let x = 0; x < columns; x++) {
    const start = Math.floor(left.length * x / columns);
    const end = Math.min(left.length, Math.max(start + 1, Math.floor(left.length * (x + 1) / columns)));
    let peak = 0;
    for (let i = start; i < end; i++) peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
    const height = Math.min(42, Math.max(1, peak * 42));
    bars.push(`M${x + 0.5} ${(48 - height).toFixed(1)}v${(height * 2).toFixed(1)}`);
  }
  return bars.join("");
}
