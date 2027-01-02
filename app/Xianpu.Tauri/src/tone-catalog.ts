import { useEffect } from "react";
import { create } from "zustand";
import { fetchToneCatalog } from "@/api/tone-commands";
import type { ToneCatalog } from "@/api/tone-types";

interface ToneCatalogStoreState {
  catalog: ToneCatalog | null;
  loaded: boolean;
  loading: boolean;
}

const useToneCatalogStore = create<ToneCatalogStoreState>(() => ({
  catalog: null,
  loaded: false,
  loading: false,
}));

let inFlightRefresh: Promise<ToneCatalog | null> | null = null;

export function syncSharedToneCatalog(next: ToneCatalog): void {
  useToneCatalogStore.setState({ catalog: next, loaded: true, loading: false });
}

export async function refreshSharedToneCatalog(): Promise<ToneCatalog | null> {
  if (inFlightRefresh) return inFlightRefresh;
  useToneCatalogStore.setState({ loading: true });
  inFlightRefresh = fetchToneCatalog()
    .then((next) => {
      useToneCatalogStore.setState({ catalog: next, loaded: true, loading: false });
      return next;
    })
    .catch(() => {
      const hasCached = useToneCatalogStore.getState().catalog !== null;
      useToneCatalogStore.setState({ loaded: hasCached, loading: false });
      return useToneCatalogStore.getState().catalog;
    })
    .finally(() => {
      inFlightRefresh = null;
    });
  return inFlightRefresh;
}

export function useToneCatalog(): ToneCatalog | null {
  const catalog = useToneCatalogStore((s) => s.catalog);
  useEffect(() => {
    const state = useToneCatalogStore.getState();
    if (!state.loaded && !state.loading) void refreshSharedToneCatalog();
  }, []);
  return catalog;
}
