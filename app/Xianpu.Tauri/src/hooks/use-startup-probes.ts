import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { getAppVersion } from "@/app-version";
import {
  applyLegacyPreferences,
  type LegacyLibraryDetection,
  type LegacyMigrationReport,
} from "@/components/legacy-migration-dialog";
import { maintainDrillProgress } from "@/drill-progress-store";
import { formatLegacyMigrationSummary } from "@/features/library";
import { maintainNotebook } from "@/notebook-store";
import { maintainRealSongDeck } from "@/real-song-deck";
import { useSession } from "@/session";
import { checkGithubReleaseUpdate, type ReleaseUpdateInfo } from "@/update-check";

export interface UseStartupProbesOptions {
  legacyWpf: boolean;
  desktopUpdates: boolean;
  libraryCount: number;
  resetStartupRestore: () => void;
  setAutoTabClick: (value: boolean) => void;
  setStatus: (notice: { text: string; error: boolean }) => void;
  perform: <T>(action: () => Promise<T>) => Promise<T | undefined>;
  refreshLibrary: () => void;
  message: (text: string, error?: boolean) => void;
}

async function executeLegacyDirectoryMigration(
  directory: string,
  options: Pick<UseStartupProbesOptions, "resetStartupRestore" | "setAutoTabClick" | "setStatus" | "refreshLibrary" | "message"> & {
    clearPrompt: () => void;
  },
) {
  const report = await maintainRealSongDeck(
    () => maintainDrillProgress(
      () => maintainNotebook(
        () => invoke<LegacyMigrationReport>("migrate_legacy_wpf_directory", { directory }),
        true,
      ),
      true,
    ),
    true,
  );
  await applyLegacyPreferences(report.preferences);
  if (typeof report.preferences?.autoMetronomeOnTabPreview === "boolean") {
    options.setAutoTabClick(report.preferences.autoMetronomeOnTabPreview);
  }
  if (!report.warnings.length) localStorage.setItem("stringnote.legacyMigrationDismissed", "done");
  options.clearPrompt();
  if (!useSession.getState().current) options.resetStartupRestore();
  options.refreshLibrary();
  const parts = formatLegacyMigrationSummary(report);
  if (report.warnings.length) {
    const title = `旧版曲库仅部分迁移：${parts}。`;
    const detail = `${report.warnings.join("；")}。可在「设置 → 备份与迁移」重新选择原目录补迁。`;
    options.setStatus({ text: title + detail, error: true });
    toast.warning(title, { description: detail, duration: 12000, closeButton: true });
  } else {
    options.message(`旧版曲库迁移完成：${parts}。`);
  }
}

export function useStartupProbes(options: UseStartupProbesOptions) {
  const { legacyWpf, desktopUpdates, libraryCount, resetStartupRestore, setAutoTabClick, setStatus, perform, refreshLibrary, message } = options;
  const [latestRelease, setLatestRelease] = useState<ReleaseUpdateInfo | null>(null);
  const [legacyPrompt, setLegacyPrompt] = useState<LegacyLibraryDetection | null>(null);
  const legacyCheckedRef = useRef(false);

  const runLegacyDirectoryMigration = useCallback((directory: string) => {
    void perform(() => executeLegacyDirectoryMigration(directory, {
      resetStartupRestore, setAutoTabClick, setStatus, refreshLibrary, message,
      clearPrompt: () => setLegacyPrompt(null),
    }));
  }, [message, perform, refreshLibrary, resetStartupRestore, setAutoTabClick, setStatus]);

  useEffect(() => {
    if (!legacyWpf || legacyCheckedRef.current || libraryCount > 0) return;
    if (localStorage.getItem("stringnote.legacyMigrationDismissed")) { legacyCheckedRef.current = true; return; }
    const timer = window.setTimeout(() => {
      if (legacyCheckedRef.current) return;
      legacyCheckedRef.current = true;
      void invoke<LegacyLibraryDetection | null>("detect_legacy_wpf_library")
        .then((detected) => { if (detected) setLegacyPrompt(detected); })
        .catch(() => undefined);
    }, 600);
    return () => window.clearTimeout(timer);
  }, [legacyWpf, libraryCount]);

  useEffect(() => {
    if (!desktopUpdates) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void getAppVersion()
        .then((ver) => checkGithubReleaseUpdate(ver, { signal: controller.signal }))
        .then((info) => { if (info.hasUpdate) setLatestRelease(info); })
        .catch(() => undefined);
    }, 3500);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [desktopUpdates]);

  return { latestRelease, setLatestRelease, legacyPrompt, setLegacyPrompt, runLegacyDirectoryMigration };
}
