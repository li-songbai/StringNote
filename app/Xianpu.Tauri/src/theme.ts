export type ThemeMode = "light" | "dark" | "system";

const STORAGE_KEY = "stringnote:theme:v1";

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
  return isDark;
}
