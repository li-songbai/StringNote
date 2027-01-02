/**
 * Pure, React-free and WebView-free device preference & platform capability service.
 *
 * Centralizes localStorage keys, validation bounds, legacy preference migration,
 * and graceful platform capability fallbacks across Settings, Tuner, Drill,
 * Library, Compose, and Nearby Share.
 */

import type { LibrarySort, PracticePrimaryMode } from "../api/studio-types";

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export const PREFERENCE_KEYS = {
  librarySort: "stringnote.librarySort",
  composeTone: "stringnote.composeTone",
  autoTabClick: "stringnote.autoTabClick",
  practicePrimaryMode: "stringnote.practicePrimaryMode",
  drillCountInLegacy: "stringnote.drill.count-in",
  drillCountIn: "stringnote.drill.count-in.v2",
  tunerPreset: "stringnote.tuner.preset",
  tunerA4: "stringnote.tuner.a4",
  nearbyOptIn: "stringnote.nearby-discovery",
  nearbyDeviceName: "stringnote.nearby-device-name",
} as const;

export const TUNER_A4_MIN = 410;
export const TUNER_A4_MAX = 470;
export const TUNER_A4_DEFAULT = 440;

function defaultStorage(): StorageLike | undefined {
  try {
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Storage may be disabled or throw SecurityError in restricted environments.
  }
  return undefined;
}

function safeGet(key: string, storage?: StorageLike): string | null {
  try {
    return (storage ?? defaultStorage())?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string, storage?: StorageLike): boolean {
  try {
    const store = storage ?? defaultStorage();
    if (!store) return false;
    store.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function readLibrarySortPreference(storage?: StorageLike): LibrarySort {
  const saved = safeGet(PREFERENCE_KEYS.librarySort, storage);
  return saved === "titleAsc" || saved === "backingFirst" ? saved : "recent";
}

export function saveLibrarySortPreference(sort: LibrarySort, storage?: StorageLike): boolean {
  return safeSet(PREFERENCE_KEYS.librarySort, sort, storage);
}

export function readComposeTonePreference<T extends string>(
  validTones: readonly T[] | ((tone: string) => tone is T),
  fallback: T,
  storage?: StorageLike,
): T {
  const saved = safeGet(PREFERENCE_KEYS.composeTone, storage);
  if (saved === null) return fallback;
  if (typeof validTones === "function") return validTones(saved) ? saved : fallback;
  return validTones.find((tone) => tone === saved) ?? fallback;
}

export function saveComposeTonePreference(tone: string, storage?: StorageLike): boolean {
  return safeSet(PREFERENCE_KEYS.composeTone, tone, storage);
}

export function readAutoTabClickPreference(storage?: StorageLike): boolean {
  return safeGet(PREFERENCE_KEYS.autoTabClick, storage) === "on";
}

export function saveAutoTabClickPreference(enabled: boolean, storage?: StorageLike): boolean {
  return safeSet(PREFERENCE_KEYS.autoTabClick, enabled ? "on" : "off", storage);
}

export function readPracticePrimaryModePreference(storage?: StorageLike): PracticePrimaryMode {
  return safeGet(PREFERENCE_KEYS.practicePrimaryMode, storage) === "tab" ? "tab" : "scroll";
}

export function savePracticePrimaryModePreference(mode: PracticePrimaryMode, storage?: StorageLike): boolean {
  return safeSet(PREFERENCE_KEYS.practicePrimaryMode, mode, storage);
}

/**
 * Reads drill count-in preference with safe migration from v1:
 * - v1 wrote default "off" even without user choice, so only explicit "on" from v1
 *   is preserved as "on"; otherwise v2 defaults to true (enabled) when unset.
 */
export function readDrillCountInPreference(storage?: StorageLike): boolean {
  const v2 = safeGet(PREFERENCE_KEYS.drillCountIn, storage);
  if (v2 === "off") return false;
  if (v2 === "on") return true;
  const legacy = safeGet(PREFERENCE_KEYS.drillCountInLegacy, storage);
  if (legacy === "on") {
    safeSet(PREFERENCE_KEYS.drillCountIn, "on", storage);
    return true;
  }
  return true;
}

export function saveDrillCountInPreference(enabled: boolean, storage?: StorageLike): boolean {
  return safeSet(PREFERENCE_KEYS.drillCountIn, enabled ? "on" : "off", storage);
}

export function readTunerPresetPreference<T extends string>(
  validPresets: readonly T[],
  fallback: T,
  storage?: StorageLike,
): T {
  const saved = safeGet(PREFERENCE_KEYS.tunerPreset, storage);
  return validPresets.find((preset) => preset === saved) ?? fallback;
}

export function saveTunerPresetPreference(preset: string, storage?: StorageLike): boolean {
  return safeSet(PREFERENCE_KEYS.tunerPreset, preset, storage);
}

export function parseTunerA4(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const num = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (!Number.isFinite(num) || num < TUNER_A4_MIN || num > TUNER_A4_MAX) return null;
  return Math.round(num * 10) / 10;
}

export function readTunerA4Preference(storage?: StorageLike): number {
  return parseTunerA4(safeGet(PREFERENCE_KEYS.tunerA4, storage)) ?? TUNER_A4_DEFAULT;
}

export function readTunerA4StringPreference(storage?: StorageLike): string {
  const saved = safeGet(PREFERENCE_KEYS.tunerA4, storage);
  const parsed = parseTunerA4(saved);
  if (parsed === null) return String(TUNER_A4_DEFAULT);
  return saved?.trim() || String(parsed);
}

export function saveTunerA4Preference(value: string | number, storage?: StorageLike): boolean {
  const parsed = parseTunerA4(value);
  if (parsed === null) return false;
  return safeSet(PREFERENCE_KEYS.tunerA4, String(parsed), storage);
}

export function readNearbyOptInPreference(storage?: StorageLike): boolean {
  return safeGet(PREFERENCE_KEYS.nearbyOptIn, storage) === "on";
}

export function saveNearbyOptInPreference(enabled: boolean, storage?: StorageLike): boolean {
  return safeSet(PREFERENCE_KEYS.nearbyOptIn, enabled ? "on" : "off", storage);
}

export function readNearbyDeviceNamePreference(storage?: StorageLike): string {
  return (safeGet(PREFERENCE_KEYS.nearbyDeviceName, storage) ?? "").trim();
}

export function saveNearbyDeviceNamePreference(name: string, storage?: StorageLike): boolean {
  const trimmed = name.trim();
  const store = storage ?? defaultStorage();
  if (!store) return false;
  try {
    if (!trimmed && store.removeItem) {
      store.removeItem(PREFERENCE_KEYS.nearbyDeviceName);
    } else {
      store.setItem(PREFERENCE_KEYS.nearbyDeviceName, trimmed);
    }
    return true;
  } catch {
    return false;
  }
}

export interface PlatformCapabilityInput {
  androidPractice: boolean;
  windowsShell: boolean;
  macosShell: boolean;
  desktopUpdates: boolean;
  hasMediaDevices?: boolean;
  hasClipboardApi?: boolean;
}

export interface PlatformCapabilityFallbacks {
  canUseNativeTray: boolean;
  canUseAutoUpdate: boolean;
  canUseCameraScan: boolean;
  canUseMicrophoneTuner: boolean;
  updateFallbackLabel: string;
  shareFallbackHint: string;
  tunerFallbackHint: string | null;
}

/**
 * Resolves feature availability and safe fallback guidance when a platform lacks
 * specific native or browser capabilities.
 */
export function resolvePlatformCapabilities(input: PlatformCapabilityInput): PlatformCapabilityFallbacks {
  const canUseNativeTray = input.windowsShell && !input.androidPractice;
  const canUseAutoUpdate = input.desktopUpdates && !input.androidPractice;
  const canUseCameraScan = input.androidPractice;
  const canUseMicrophoneTuner = input.hasMediaDevices ?? true;

  const updateFallbackLabel = canUseAutoUpdate
    ? "检查应用内更新"
    : input.macosShell
      ? "查看 macOS Beta 发布页"
      : input.androidPractice
        ? "查看 Android 安装包更新"
        : "前往发布页手动下载";

  const shareFallbackHint = input.hasClipboardApi === false
    ? "当前环境不支持自动写入剪贴板，可导出曲谱文件或名片二维码手动分享。"
    : canUseCameraScan
      ? "支持扫一扫、连接口令、二维码图片或曲谱文件。"
      : "可使用连接口令、二维码图片或曲谱文件分享。";

  const tunerFallbackHint = canUseMicrophoneTuner
    ? null
    : "当前运行环境未提供麦克风访问，仍可使用下方标准音参考试听进行人工调音。";

  return {
    canUseNativeTray,
    canUseAutoUpdate,
    canUseCameraScan,
    canUseMicrophoneTuner,
    updateFallbackLabel,
    shareFallbackHint,
    tunerFallbackHint,
  };
}
