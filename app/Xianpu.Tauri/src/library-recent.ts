const key = "stringnote.library.recent";
const limit = 8;
type RecentSong = { id: string; title: string };

export function parseRecentLibrary(value: string | null): RecentSong[] {
  try {
    const data: unknown = JSON.parse(value ?? "[]");
    if (!Array.isArray(data)) return [];
    const seen = new Set<string>();
    const out: RecentSong[] = [];
    for (const item of data) {
      if (!item || typeof item.id !== "string" || !/^[0-9a-f]{32}$/i.test(item.id)
        || typeof item.title !== "string" || seen.has(item.id)) continue;
      seen.add(item.id);
      out.push({ id: item.id, title: item.title.trim().slice(0, 160) || "未命名曲谱" });
      if (out.length === limit) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function readRecentLibrary(): RecentSong[] {
  try { return parseRecentLibrary(globalThis.localStorage.getItem(key)); }
  catch { return []; }
}

export function writeRecentLibrary(items: RecentSong[]): void {
  try { globalThis.localStorage.setItem(key, JSON.stringify(items)); }
  catch { /* a blocked local setting does not prevent opening a score */ }
}

export function rememberRecentSong(items: RecentSong[], id: string, title: string): RecentSong[] {
  return [{ id, title: title.trim().slice(0, 160) || "未命名曲谱" }, ...items.filter((item) => item.id !== id)].slice(0, limit);
}
