import { useCallback, useLayoutEffect, useRef } from "react";
import { revealLibraryRow, type LibrarySort, type LibrarySummary, type StudioMode } from "@/api/studio-types";

export interface UseLibraryListScrollOptions {
  query: string;
  favoritesOnly: boolean;
  backingOnly: boolean;
  category: string;
  librarySort: LibrarySort;
  currentId?: string;
  openedVersion: number;
  rows: LibrarySummary[];
  sidebarOpen: boolean;
  practiceFullscreen: boolean;
  mode: StudioMode;
}

export function useLibraryListScroll({
  query,
  favoritesOnly,
  backingOnly,
  category,
  librarySort,
  currentId,
  openedVersion,
  rows,
  sidebarOpen,
  practiceFullscreen,
  mode,
}: UseLibraryListScrollOptions) {
  const libraryResults = useRef<HTMLUListElement>(null);
  const libraryScroll = useRef({
    element: null as HTMLUListElement | null,
    top: 0,
    filter: "",
    revealed: -1,
  });

  const libraryFilterKey = JSON.stringify([query.trim(), favoritesOnly, backingOnly, category, librarySort]);
  useLayoutEffect(() => {
    const list = libraryResults.current;
    if (!list) return;
    const saved = libraryScroll.current;
    if (saved.filter !== libraryFilterKey) {
      list.scrollTop = 0;
      saved.top = 0;
      saved.filter = libraryFilterKey;
      if (saved.element) saved.revealed = openedVersion;
    } else if (saved.element !== list) {
      list.scrollTop = saved.top;
    }
    saved.element = list;
    if (saved.revealed === openedVersion || !currentId) return;
    const selected = list.querySelector<HTMLButtonElement>(".studio-library-row[aria-current=true]");
    if (selected) {
      revealLibraryRow(list, selected);
      saved.top = list.scrollTop;
      saved.revealed = openedVersion;
    }
  }, [libraryFilterKey, currentId, openedVersion, rows, sidebarOpen, practiceFullscreen, mode]);

  const onScrollTopChange = useCallback((top: number) => {
    libraryScroll.current.top = top;
  }, []);

  return { libraryResults, onScrollTopChange };
}
