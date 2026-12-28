import { createLatestQuery } from "@/services/concurrency";
import { formatIpcErrorMessage } from "@/api/ipc-types";
import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import type { Message } from "@/session";
import type {
  LibraryCategoryCount,
  LibrarySort,
  LibrarySummary,
  SongNavigation,
} from "@/api/studio-types";

export interface UseLibraryCatalogOptions {
  currentId?: string;
  libraryVersion: number;
  query: string;
  favoritesOnly: boolean;
  backingOnly: boolean;
  category: string;
  sort: LibrarySort;
  setCategory: Dispatch<SetStateAction<string>>;
  message: Message;
}

/**
 * Library read-only catalog domain:
 * - category counts & aggregates
 * - debounced search & previous/next song navigation guarded by `createLatestQuery`
 *   so stale filter responses never overwrite current rows or navigation targets.
 */
export function useLibraryCatalog({
  currentId,
  libraryVersion,
  query,
  favoritesOnly,
  backingOnly,
  category,
  sort,
  setCategory,
  message,
}: UseLibraryCatalogOptions) {
  const [categoryCounts, setCategoryCounts] = useState<LibraryCategoryCount[]>([]);
  const [rows, setRows] = useState<LibrarySummary[]>([]);
  const [searching, setSearching] = useState(false);
  const [categoriesLoaded, setCategoriesLoaded] = useState(false);
  const [rowsLoaded, setRowsLoaded] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  const retryCatalog = useCallback(() => {
    setCatalogError(null);
    setRetryTick((tick) => tick + 1);
  }, []);
  const searchQuery = useMemo(
    () => createLatestQuery<[LibrarySummary[], SongNavigation]>(setSearching),
    [],
  );

  // Never reuse previous/next IDs from a different song or a pending filter.
  const navigationKey = JSON.stringify([currentId, query, favoritesOnly, backingOnly, category, sort, libraryVersion, retryTick]);
  const [navigation, setNavigation] = useState<{ key: string; value: SongNavigation }>();
  const songNavigation: SongNavigation = navigation?.key === navigationKey ? navigation.value : {
    total: 0, position: null, prevId: null, prevTitle: null, nextId: null, nextTitle: null,
  };

  const categories = categoryCounts.map((item) => item.label);
  const libraryCount = categoryCounts.reduce((sum, item) => sum + item.songs, 0);
  const favoriteCount = categoryCounts.reduce((sum, item) => sum + item.favorites, 0);
  const backingCount = categoryCounts.reduce((sum, item) => sum + (item.backing ?? 0), 0);

  useEffect(() => {
    let cancelled = false;
    void invoke<LibraryCategoryCount[]>("list_library_categories").then((items) => {
      if (cancelled) return;
      setCategoryCounts(items);
      setCategoriesLoaded(true);
      setCatalogError(null);
      setCategory((selected) => items.some((item) => item.label === selected) ? selected : "");
    }).catch((error) => {
      if (cancelled) return;
      const text = formatIpcErrorMessage(error);
      setCategoriesLoaded(true);
      setCatalogError(text);
      message(text, true);
    });
    return () => { cancelled = true; };
  }, [libraryVersion, retryTick, message, setCategory]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void searchQuery.run(() => Promise.all([
        invoke<LibrarySummary[]>("search_library", {
          query,
          favoritesOnly,
          backingOnly,
          category: category || null,
          sort,
        }),
        invoke<SongNavigation>("library_song_navigation", {
          currentId: currentId ?? null,
          query,
          favoritesOnly,
          backingOnly,
          category: category || null,
          sort,
        }),
      ])).then((result) => {
        if (result.stale) return;
        setRowsLoaded(true);
        if (result.ok) {
          const [results, nav] = result.value;
          setRows(results);
          setNavigation({ key: navigationKey, value: nav });
          setCatalogError(null);
        } else {
          const text = formatIpcErrorMessage(result.error);
          setCatalogError(text);
          message(text, true);
        }
      });
    }, query ? 150 : 0);
    return () => {
      clearTimeout(timer);
      searchQuery.cancel();
    };
  }, [currentId, query, favoritesOnly, backingOnly, category, sort, navigationKey, message, searchQuery]);

  return {
    categoryCounts,
    categories,
    libraryCount,
    favoriteCount,
    backingCount,
    rows,
    searching,
    catalogReady: categoriesLoaded && rowsLoaded,
    catalogError,
    retryCatalog,
    songNavigation,
  };
}
