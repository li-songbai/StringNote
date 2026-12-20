import { useSyncExternalStore } from "react";

export type ThemeMode = "light" | "dark" | "system";
export type FretboardWood = "maple" | "rosewood" | "ebony";

const STORAGE_KEY = "stringnote:theme:v1";
const WOOD_STORAGE_KEY = "stringnote:fretboard-wood:v2";
export type FretboardWoodByTheme = { light: FretboardWood | null; dark: FretboardWood | null };

let currentDark = false;
const listeners = new Set<() => void>();
let woodSnapshot: FretboardWoodByTheme | null = null;
const woodListeners = new Set<() => void>();

function notifyDark(next: boolean) {
  if (currentDark === next) return;
  currentDark = next;
  for (const listener of listeners) listener();
}

function notifyWood(next: FretboardWoodByTheme) {
  woodSnapshot = next;
  for (const listener of woodListeners) listener();
}

export function loadThemeMode(): ThemeMode {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (raw === "light" || raw === "dark" || raw === "system") return raw;
  } catch { /* ignore */ }
  return "light";
}

export function saveThemeMode(mode: ThemeMode): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, mode);
  } catch { /* ignore */ }
}

export function resolveDark(mode: ThemeMode): boolean {
  if (mode === "dark") return true;
  if (mode === "light") return false;
  return Boolean(globalThis.matchMedia?.("(prefers-color-scheme: dark)").matches);
}

export function applyTheme(mode: ThemeMode): boolean {
  const isDark = resolveDark(mode);
  const root = globalThis.document?.documentElement;
  if (root) {
    root.classList.toggle("dark", isDark);
    root.style.colorScheme = isDark ? "dark" : "light";
  }
  notifyDark(isDark);
  return isDark;
}

export function isDarkTheme(): boolean {
  return currentDark;
}

export function subscribeDarkTheme(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useDarkTheme(): boolean {
  return useSyncExternalStore(subscribeDarkTheme, isDarkTheme, () => false);
}

function parseWood(raw: unknown): FretboardWood | null {
  return raw === "maple" || raw === "rosewood" || raw === "ebony" ? raw : null;
}

export function loadFretboardWoodByTheme(): FretboardWoodByTheme {
  try {
    const raw = globalThis.localStorage?.getItem(WOOD_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Record<"light" | "dark", unknown>>;
      return { light: parseWood(parsed?.light), dark: parseWood(parsed?.dark) };
    }
  } catch { /* ignore */ }
  return { light: null, dark: null };
}

export function saveFretboardWoodForTheme(isDark: boolean, wood: FretboardWood): FretboardWoodByTheme {
  const current = loadFretboardWoodByTheme();
  const next: FretboardWoodByTheme = isDark ? { ...current, dark: wood } : { ...current, light: wood };
  try {
    globalThis.localStorage?.setItem(WOOD_STORAGE_KEY, JSON.stringify(next));
  } catch { /* ignore */ }
  notifyWood(next);
  return next;
}

function getWoodSnapshot(): FretboardWoodByTheme {
  if (!woodSnapshot) woodSnapshot = loadFretboardWoodByTheme();
  return woodSnapshot;
}

function subscribeFretboardWood(listener: () => void): () => void {
  woodListeners.add(listener);
  return () => { woodListeners.delete(listener); };
}

export function useFretboardWood(): [FretboardWood, (wood: FretboardWood) => void] {
  const isDark = useDarkTheme();
  const prefs = useSyncExternalStore(subscribeFretboardWood, getWoodSnapshot, () => ({ light: null, dark: null }));
  const wood = resolveThemedFretboardWood(prefs, isDark);
  return [wood, (next: FretboardWood) => { saveFretboardWoodForTheme(isDark, next); }];
}

export function resolveFretboardWood(preference: FretboardWood | null, isDark: boolean): FretboardWood {
  return preference ?? (isDark ? "ebony" : "maple");
}

export function resolveThemedFretboardWood(preferences: FretboardWoodByTheme, isDark: boolean): FretboardWood {
  return resolveFretboardWood(isDark ? preferences.dark : preferences.light, isDark);
}
