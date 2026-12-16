const key = "stringnote.rehearsal-setlist.v1";
export const REHEARSAL_LIMIT = 60;
const songId = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{32}$/i.test(value);

export function parseRehearsalSetlist(value: string | null): string[] {
  try {
    const parsed: unknown = JSON.parse(value ?? "[]");
    return Array.isArray(parsed) ? [...new Set(parsed.filter(songId))].slice(0, REHEARSAL_LIMIT) : [];
  } catch { return []; }
}

export function loadRehearsalSetlist(): string[] {
  try { return parseRehearsalSetlist(localStorage.getItem(key)); }
  catch { return []; }
}

export function saveRehearsalSetlist(ids: readonly string[]) {
  localStorage.setItem(key, JSON.stringify(ids));
}

export function addRehearsalSong(ids: readonly string[], id: string): string[] | undefined {
  if (!songId(id) || ids.length >= REHEARSAL_LIMIT || ids.includes(id)) return;
  return [...ids, id];
}

export function moveRehearsalSong(ids: readonly string[], id: string, delta: -1 | 1): string[] | undefined {
  const from = ids.indexOf(id);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= ids.length) return;
  const next = [...ids];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

export function rehearsalNeighbors(ids: readonly string[], present: (id: string) => boolean, currentId?: string) {
  const index = currentId ? ids.indexOf(currentId) : -1;
  return {
    prev: index < 0 ? undefined : ids.slice(0, index).reverse().find(present),
    next: ids.slice(index + 1).find(present),
  };
}
