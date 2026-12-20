import { useSyncExternalStore } from "react";

export type ThemeMode = "light" | "dark" | "system";
export type FretboardWood = "maple" | "rosewood" | "ebony";

const STORAGE_KEY = "stringnote:theme:v1";
const WOOD_STORAGE_KEY = "stringnote:fretboard-wood:v1";

let currentDark = false;
const listeners = new Set<() => void>();

function notifyDark(next: boolean) {
  if (currentDark === next) return;
  currentDark = next;
  for (const listener of listeners) listener();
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

export function loadFretboardWoodPreference(): FretboardWood | null {
  try {
    const raw = globalThis.localStorage?.getItem(WOOD_STORAGE_KEY);
    if (raw === "maple" || raw === "rosewood" || raw === "ebony") return raw;
  } catch { /* ignore */ }
  return null;
}

export function saveFretboardWoodPreference(wood: FretboardWood): void {
  try {
    globalThis.localStorage?.setItem(WOOD_STORAGE_KEY, wood);
  } catch { /* ignore */ }
}

export function resolveFretboardWood(preference: FretboardWood | null, isDark: boolean): FretboardWood {
  return preference ?? (isDark ? "ebony" : "maple");
}
