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

const EMPTY_NAVIGATION: SongNavigation = {
  total: 0, position: null, prevId: null, prevTitle: null, nextId: null, nextTitle: null,
};

function useCatalogCategories(
  libraryVersion: number,
  retryTick: number,
  setCategory: Dispatch<SetStateAction<string>>,
  setCatalogError: Dispatch<SetStateAction<string | null>>,
  message: Message,
) {
  const [categoryCounts, setCategoryCounts] = useState<LibraryCategoryCount[]>([]);
  const [categoriesLoaded, setCategoriesLoaded] = useState(false);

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
  }, [libraryVersion, retryTick, message, setCategory, setCatalogError]);

  const categories = useMemo(() => categoryCounts.map((item) => item.label), [categoryCounts]);
  const totals = useMemo(() => ({
    libraryCount: categoryCounts.reduce((sum, item) => sum + item.songs, 0),
    favoriteCount: categoryCounts.reduce((sum, item) => sum + item.favorites, 0),
    backingCount: categoryCounts.reduce((sum, item) => sum + (item.backing ?? 0), 0),
  }), [categoryCounts]);

  return { categoryCounts, categories, categoriesLoaded, ...totals };
}

function useCatalogNavigation(
  params: {
    currentId?: string;
    query: string;
    favoritesOnly: boolean;
    backingOnly: boolean;
    category: string;
    sort: LibrarySort;
    libraryVersion: number;
    retryTick: number;
  },
) {
  const { currentId, query, favoritesOnly, backingOnly, category, sort, libraryVersion, retryTick } = params;
  const navQuery = useMemo(() => createLatestQuery<SongNavigation>(), []);
  const navigationKey = JSON.stringify([currentId, query, favoritesOnly, backingOnly, category, sort, libraryVersion, retryTick]);
  const [navigation, setNavigation] = useState<{ key: string; value: SongNavigation }>();

  useEffect(() => {
    const timer = setTimeout(() => {
      void navQuery.run(() => invoke<SongNavigation>("library_song_navigation", {
        currentId: currentId ?? null,
        query,
        favoritesOnly,
        backingOnly,
        category: category || null,
        sort,
      })).then((result) => {
        if (result.stale || !result.ok) return;
        setNavigation({ key: navigationKey, value: result.value });
      });
    }, query ? 150 : 0);
    return () => {
      clearTimeout(timer);
      navQuery.cancel();
    };
  }, [currentId, query, favoritesOnly, backingOnly, category, sort, navigationKey, navQuery]);

  return navigation?.key === navigationKey ? navigation.value : EMPTY_NAVIGATION;
}

/**
 * Library read-only catalog domain (B4/B6):
 * - Decouples `search_library` (rows) from `currentId` so switching songs NEVER
 *   re-queries or re-serializes 200 library rows over IPC.
 * - Guards both `search_library` and `library_song_navigation` with independent
 *   `createLatestQuery` instances so stale responses never overwrite newer state.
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
  const [rows, setRows] = useState<LibrarySummary[]>([]);
  const [searching, setSearching] = useState(false);
  const [rowsLoaded, setRowsLoaded] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  const retryCatalog = useCallback(() => {
    setCatalogError(null);
    setRetryTick((tick) => tick + 1);
  }, []);

  const rowsQuery = useMemo(() => createLatestQuery<LibrarySummary[]>(setSearching), []);
  const catState = useCatalogCategories(libraryVersion, retryTick, setCategory, setCatalogError, message);
  const songNavigation = useCatalogNavigation({
    currentId, query, favoritesOnly, backingOnly, category, sort, libraryVersion, retryTick,
  });

  useEffect(() => {
    const timer = setTimeout(() => {
      void rowsQuery.run(() => invoke<LibrarySummary[]>("search_library", {
        query,
        favoritesOnly,
        backingOnly,
        category: category || null,
        sort,
      })).then((result) => {
        if (result.stale) return;
        setRowsLoaded(true);
        if (result.ok) {
          setRows(result.value);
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
      rowsQuery.cancel();
    };
  }, [query, favoritesOnly, backingOnly, category, sort, libraryVersion, retryTick, message, rowsQuery]);

  return {
    categoryCounts: catState.categoryCounts,
    categories: catState.categories,
    libraryCount: catState.libraryCount,
    favoriteCount: catState.favoriteCount,
    backingCount: catState.backingCount,
    rows,
    searching,
    catalogReady: catState.categoriesLoaded && rowsLoaded,
    catalogError,
    retryCatalog,
    songNavigation,
  };
}
