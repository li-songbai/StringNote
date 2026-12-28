import type { ChangeEvent } from "react";

export type LibrarySummary = {
  id: string;
  title: string;
  artist: string;
  category: string;
  favorite: boolean;
  key: string;
  capo: string;
  has_backing: boolean;
  backing_bytes?: number | null;
  legacy_updated_at?: string | null;
};

export type LibraryCategoryCount = {
  label: string;
  songs: number;
  favorites: number;
  backing?: number;
};

export type LibrarySort = "recent" | "titleAsc" | "backingFirst";

export type LibraryScoreMeta = {
  id: string;
  revision: number;
  title: string;
  artist?: string;
  category?: string;
  favorite: boolean;
  hasBacking?: boolean;
};

export type SongNavigation = {
  total: number;
  position: number | null;
  prevId: string | null;
  prevTitle: string | null;
  nextId: string | null;
  nextTitle: string | null;
};

export type PracticePrimaryMode = "scroll" | "tab";

export type StudioMode = "compose" | "practice" | "drill" | "theory";
export type ComposeTab = "none" | "score" | "details";
export type OverlayDrawer = "none" | "ai" | "tuner" | "harmony" | "share" | "settings";

export type ScoreRevision = { id: string; revision: number };

export type LibraryEditModal = ScoreRevision & {
  kind: "rename" | "category" | "lyrics";
  title: string;
  artist?: string;
  category?: string;
  existingLineCount?: number;
  text: string;
  initialText?: string;
};

export function isSameScoreRevision(expected: ScoreRevision, current: ScoreRevision | null): boolean {
  return current?.id === expected.id && current.revision === expected.revision;
}

export type LibraryLocation = {
  current: string;
  defaultPath: string;
  nativeDirectoryControls: boolean;
  revealInFinder: boolean;
  pendingParent?: string | null;
  pendingRecovery?: boolean;
  readOnly?: boolean;
  lockedByEnv: boolean;
  warning?: string | null;
};

export type ToneSource = {
  source?: string | null;
  problem?: string | null;
};

export type LibrarySnapshot = {
  id: string;
  createdAt: number;
  kind: "auto" | "manual" | "safety";
};

export type DesktopTrayState = {
  available: boolean;
  closeToTray: boolean;
  practiceFullscreen: boolean;
};

export const librarySongDrag = "application/x-stringnote-library-song";

export const numberedModes: Record<string, StudioMode> = {
  "1": "compose",
  "2": "practice",
  "3": "drill",
  "4": "theory",
};

export const functionKeyModes: Record<string, StudioMode> = {
  F5: "practice",
  F6: "theory",
  F7: "drill",
};

export function libraryDate(value?: string | null) {
  const parts = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(value ?? "");
  return parts && Number(parts[1]) > 1 ? `${parts[2]}-${parts[3]} ${parts[4]}:${parts[5]}` : "";
}

export function revealLibraryRow(list: HTMLUListElement, row: HTMLButtonElement) {
  const box = list.getBoundingClientRect();
  const item = row.getBoundingClientRect();
  const top = box.top + list.clientTop;
  const bottom = top + list.clientHeight;
  if (item.top < top) list.scrollTop += item.top - top;
  else if (item.bottom > bottom) list.scrollTop += item.bottom - bottom;
}

export function takeFile(event: ChangeEvent<HTMLInputElement>) {
  const file = event.currentTarget.files?.item(0);
  event.currentTarget.value = "";
  return file;
}

export async function upload(file: File, limit: number) {
  if (file.size > limit * 1024 * 1024) throw new Error(`文件超过 ${limit} MiB。`);
  return file.arrayBuffer();
}

export function namedUpload(name: string, bytes: ArrayBuffer | Uint8Array) {
  const prefix = new TextEncoder().encode(name.replaceAll("\0", ""));
  const body = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const payload = new Uint8Array(prefix.length + 1 + body.byteLength);
  payload.set(prefix);
  payload.set(body, prefix.length + 1);
  return payload;
}
