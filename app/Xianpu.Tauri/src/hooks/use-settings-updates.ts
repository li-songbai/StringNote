import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";
import { buildAppVersion, getAppVersion } from "@/app-version";
import type { Message } from "@/session";
import { resolveDesktopUpdate, type NativeUpdateHandle, type ReleaseUpdateInfo } from "@/update-check";

export type SettingsSection = "general" | "audio" | "storage" | "backup" | "about";

export type StorageStats = {
  dbBytes: number;
  assetFiles: number;
  assetBytes: number;
  songCount: number;
};

export function formatStorageBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function resolveSettingsActionGuards(busy: boolean, uncertainRestoreError: string | null) {
  const hasUncertainRestore = Boolean(uncertainRestoreError);
  return {
    canReconcileRestore: hasUncertainRestore && !busy,
    destructiveDisabled: busy || hasUncertainRestore,
    retryRefreshesDisabled: busy || hasUncertainRestore,
  };
}

function useNativeUpdateInstall(
  nativeUpdate: NativeUpdateHandle | null,
  withDesktopSave: (task: () => Promise<void>) => Promise<void>,
  message: Message,
  setUpdateError: (err: string) => void,
) {
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [installProgress, setInstallProgress] = useState<number | null>(null);
  const [installReady, setInstallReady] = useState(false);

  const downloadNativeUpdate = useCallback(async () => {
    if (!nativeUpdate || installingUpdate) return;
    setInstallingUpdate(true);
    setInstallProgress(0);
    setUpdateError("");
    try {
      await nativeUpdate.download(setInstallProgress);
      setInstallReady(true);
      message(`v${nativeUpdate.version} 已下载并校验，点击「保存并安装」继续。`);
    } catch (error) {
      const text = `自动更新下载失败：${String(error)}（可点击「前往 GitHub 下载」手动安装）`;
      setUpdateError(text);
      message(text, true);
    } finally {
      setInstallingUpdate(false);
    }
  }, [installingUpdate, message, nativeUpdate, setUpdateError]);

  const installNativeUpdate = useCallback(async () => {
    if (!nativeUpdate || !installReady || installingUpdate) return;
    setInstallingUpdate(true);
    setUpdateError("");
    try {
      await withDesktopSave(() => nativeUpdate.install());
    } catch (error) {
      const text = `未完成安装：${String(error)}。窗口未关闭，可以重试。`;
      setUpdateError(text);
      message(text, true);
    } finally {
      setInstallingUpdate(false);
    }
  }, [installReady, installingUpdate, message, nativeUpdate, setUpdateError, withDesktopSave]);

  return {
    installingUpdate, installProgress, installReady, setInstallReady,
    downloadNativeUpdate, installNativeUpdate,
  };
}

export function useSettingsUpdates(params: {
  latestRelease?: ReleaseUpdateInfo | null;
  onReleaseInfo?: (info: ReleaseUpdateInfo) => void;
  withDesktopSave: (task: () => Promise<void>) => Promise<void>;
  message: Message;
}) {
  const { latestRelease, onReleaseInfo, withDesktopSave, message } = params;
  const [storageStats, setStorageStats] = useState<StorageStats | null>(null);
  const [appVersion, setAppVersion] = useState(buildAppVersion);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<ReleaseUpdateInfo | null>(latestRelease ?? null);
  const [nativeUpdate, setNativeUpdate] = useState<NativeUpdateHandle | null>(null);
  const [updateError, setUpdateError] = useState("");
  const install = useNativeUpdateInstall(nativeUpdate, withDesktopSave, message, setUpdateError);

  useEffect(() => { if (latestRelease) setUpdateInfo(latestRelease); }, [latestRelease]);
  const refreshStorageStats = useCallback(() => {
    void invoke<StorageStats>("library_storage_stats").then(setStorageStats).catch(() => undefined);
  }, []);
  useEffect(() => {
    refreshStorageStats();
    void getAppVersion().then(setAppVersion);
  }, [refreshStorageStats]);

  const runUpdateCheck = useCallback(async () => {
    setCheckingUpdate(true);
    setUpdateError("");
    try {
      const ver = await getAppVersion();
      setAppVersion(ver);
      const { nativeUpdate: nativeHandle, info } = await resolveDesktopUpdate(ver);
      setNativeUpdate(nativeHandle);
      install.setInstallReady(false);
      setUpdateInfo(info);
      onReleaseInfo?.(info);
      message(
        nativeHandle || info.hasUpdate
          ? `发现新版本 v${nativeHandle?.version ?? info.latestVersion}。`
          : `当前已是最新版本 (v${info.currentVersion})。`,
      );
    } catch (error) {
      const text = `检查更新失败：${String(error)}`;
      setUpdateError(text);
      message(text, true);
    } finally {
      setCheckingUpdate(false);
    }
  }, [install, message, onReleaseInfo]);

  const openReleasePage = useCallback((url: string) => {
    void invoke("open_external_url", { url }).catch(() => {
      window.open(url, "_blank", "noopener,noreferrer");
    });
  }, []);

  return {
    storageStats, refreshStorageStats, appVersion, checkingUpdate, updateInfo, nativeUpdate,
    installingUpdate: install.installingUpdate, installProgress: install.installProgress,
    installReady: install.installReady, updateError,
    runUpdateCheck, downloadNativeUpdate: install.downloadNativeUpdate,
    installNativeUpdate: install.installNativeUpdate, openReleasePage,
  };
}
