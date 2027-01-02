/**
 * Transitional facade preserving `@/hooks/use-library-admin` exports while
 * delegating catalog queries, maintenance/backup, and library item actions to
 * dedicated P1-5 domain hooks under `@/features/library/*`.
 */

import type { Dispatch, RefObject, SetStateAction } from "react";
import type { ScopedRunResult } from "@/services/concurrency";
import type { ScoreActivation } from "@/services/score-activation";
import type { BackingBindingService } from "@/services/backing-binding";
import type { MutateScore } from "@/services/score-edits";
import type { GuitarTone, Message, OpenScore } from "@/session";
import type { LibrarySort, OverlayDrawer, StudioMode } from "@/api/studio-types";
import {
  useLibraryActions,
  useLibraryCatalog,
  useLibraryMaintenance,
} from "@/features/library";

export interface UseLibraryAdminOptions {
  mode: StudioMode;
  currentId?: string;
  busy: boolean;
  busyRef: RefObject<boolean>;
  drawer: OverlayDrawer;
  libraryVersion: number;
  query: string;
  favoritesOnly: boolean;
  backingOnly: boolean;
  category: string;
  sort: LibrarySort;
  setQuery: Dispatch<SetStateAction<string>>;
  setFavoritesOnly: Dispatch<SetStateAction<boolean>>;
  setBackingOnly: Dispatch<SetStateAction<boolean>>;
  setCategory: Dispatch<SetStateAction<string>>;
  setDrawer: Dispatch<SetStateAction<OverlayDrawer>>;
  setOpenedVersion: Dispatch<SetStateAction<number>>;
  setRecentSongs: Dispatch<SetStateAction<{ id: string; title: string }[]>>;
  perform: <T>(action: () => Promise<T>, intent?: "reconcile-restore") => Promise<T | undefined>;
  runExclusive: <T>(action: () => Promise<T>) => Promise<{ ran: false } | { ran: true; value: T }>;
  runScoped: <T>(resourceKey: string, action: () => Promise<T>) => Promise<ScopedRunResult<T>>;
  mutate: MutateScore;
  scoreActivation: ScoreActivation;
  backingBinding: BackingBindingService;
  prepareLibraryRestore?: () => Promise<boolean>;
  recheckRestoreDrafts?: () => Promise<boolean>;
  discardArrangementDraft?: () => void;
  onCreatedBlankScore?: () => void;
  checkPublishedScore: () => boolean;
  flushLyricDraft?: () => Promise<boolean>;
  refreshLibrary: () => void;
  exportFile: (
    extension: "xianpu.json" | "xianpu.zip" | "png" | "pdf" | "mid",
    selected?: OpenScore | { id: string; revision: number; title: string } | null,
  ) => void;
  composeTone?: GuitarTone;
  onChangeGuitarTone?: (tone: GuitarTone) => void;
  message: Message;
}

export function useLibraryAdmin(options: UseLibraryAdminOptions) {
  const catalog = useLibraryCatalog({
    currentId: options.currentId,
    libraryVersion: options.libraryVersion,
    query: options.query,
    favoritesOnly: options.favoritesOnly,
    backingOnly: options.backingOnly,
    category: options.category,
    sort: options.sort,
    setCategory: options.setCategory,
    message: options.message,
  });

  const maintenance = useLibraryMaintenance({
    busy: options.busy,
    busyRef: options.busyRef,
    drawer: options.drawer,
    libraryVersion: options.libraryVersion,
    perform: options.perform,
    runExclusive: options.runExclusive,
    scoreActivation: options.scoreActivation,
    backingBinding: options.backingBinding,
    prepareLibraryRestore: options.prepareLibraryRestore,
    recheckRestoreDrafts: options.recheckRestoreDrafts,
    discardArrangementDraft: options.discardArrangementDraft,
    refreshLibrary: options.refreshLibrary,
    composeTone: options.composeTone,
    onChangeGuitarTone: options.onChangeGuitarTone,
    message: options.message,
  });

  const actions = useLibraryActions({
    mode: options.mode,
    busy: options.busy,
    busyRef: options.busyRef,
    category: options.category,
    categories: catalog.categories,
    rows: catalog.rows,
    setQuery: options.setQuery,
    setFavoritesOnly: options.setFavoritesOnly,
    setBackingOnly: options.setBackingOnly,
    setCategory: options.setCategory,
    setDrawer: options.setDrawer,
    setRecentSongs: options.setRecentSongs,
    perform: options.perform,
    runExclusive: options.runExclusive,
    runScoped: options.runScoped,
    mutate: options.mutate,
    scoreActivation: options.scoreActivation,
    onCreatedBlankScore: options.onCreatedBlankScore,
    checkPublishedScore: options.checkPublishedScore,
    flushLyricDraft: options.flushLyricDraft,
    refreshLibrary: options.refreshLibrary,
    exportFile: options.exportFile,
    message: options.message,
  });

  return {
    ...maintenance,
    ...catalog,
    ...actions,
  };
}
