import { MacUpdateControls } from "@/components/macos-update-controls";
import { buildAppVersion, getAppVersion } from "@/app-version";
import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import {
  Archive, Copy, Download, ExternalLink, FolderOpen, Guitar, HardDrive, HardDriveDownload, History, Keyboard, Minus, Monitor, Moon, Music2,
  Play, Plus, RefreshCw, RotateCcw, SlidersHorizontal, Sparkles, Sun, Trash2, Upload, Volume2, VolumeX,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { AboutDeveloper } from "@/components/about-developer";
import { AndroidUpdateCard } from "@/components/android-update-card";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { StudioSelect } from "@/components/studio-select";
import { clearGuitarSampleCache } from "@/guitar-sample-bank";
import { guitarTones, practiceVolumeDefaults, readPracticeVolume, resetPracticeVolumes, savePracticeVolume, usePracticeVolumes, type GuitarTone, type Message, type OpenScore } from "@/session";
import { useDarkTheme, useFretboardWood, type FretboardWood, type ThemeMode } from "@/theme";
import { resolveDesktopUpdate, type NativeUpdateHandle, type ReleaseUpdateInfo } from "@/update-check";
import { usePlatform } from "@/platform";
import type { DesktopTrayState, LibraryLocation, LibrarySnapshot, ToneSource } from "@/api/studio-types";
import {
  readDrillCountInPreference,
  readTunerA4Preference,
  saveAutoTabClickPreference,
  saveDrillCountInPreference,
  saveTunerA4Preference,
  TUNER_A4_DEFAULT,
  TUNER_A4_MAX,
  TUNER_A4_MIN,
} from "@/services/preferences";

type SettingsSection = "general" | "audio" | "storage" | "backup" | "about";

type StorageStats = {
  dbBytes: number;
  assetFiles: number;
  assetBytes: number;
  songCount: number;
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export interface SettingsPanelProps {
  inlineAndroid?: boolean;
  busy: boolean;
  current: OpenScore | null;
  themeMode: ThemeMode;
  setThemeMode: (mode: ThemeMode) => void;
  defaultTone: GuitarTone;
  setDefaultTone: (tone: GuitarTone) => void;
  onOpenShortcuts?: () => void;
  libraryLocation?: LibraryLocation;
  snapshots: LibrarySnapshot[];
  selectedSnapshot: string;
  setSelectedSnapshot: (id: string) => void;
  jumpToUpdate?: boolean;
  onJumpedToUpdate?: () => void;
  latestRelease?: ReleaseUpdateInfo | null;
  onReleaseInfo?: (info: ReleaseUpdateInfo) => void;
  autoTabClick: boolean;
  setAutoTabClick: (enabled: boolean) => void;
  studioTone?: boolean;
  setStudioTone: (enabled: boolean) => void;
  toneSources: ToneSource[];
  desktopTray?: DesktopTrayState;
  setDesktopTray: (next: DesktopTrayState) => void;
  perform: <T>(task: () => Promise<T>) => Promise<T | undefined>;
  withDesktopSave: (task: () => Promise<void>) => Promise<void>;
  message: Message;
  scheduleLibraryDirectory: (action: "choose" | "default" | "cancel") => void;
  cleanupUnusedAudio: () => void;
  exportLibraryBackup: () => void;
  triggerRestoreZip: () => void;
  createManualSnapshot: () => void;
  restoreSelectedSnapshot: () => void;
  restoreRefreshFailures?: { key: string; label: string; error: string }[];
  onRetryFailedRestoreRefreshes?: () => void;
  uncertainRestoreError?: string | null;
  onReconcileUncertainRestore?: () => void;
  importLegacyBacking: (songId?: string) => void;
  onMigrateLegacyDirectory?: () => void;
  changeSoundFont: (tone: GuitarTone, reset?: boolean) => void;
}

export function SettingsPanel({
  inlineAndroid = false,
  busy,
  current,
  themeMode,
  setThemeMode,
  defaultTone,
  setDefaultTone,
  onOpenShortcuts,
  libraryLocation,
  snapshots,
  selectedSnapshot,
  setSelectedSnapshot,
  jumpToUpdate,
  onJumpedToUpdate,
  latestRelease,
  onReleaseInfo,
  autoTabClick,
  setAutoTabClick,
  studioTone,
  setStudioTone,
  toneSources,
  desktopTray,
  setDesktopTray,
  perform,
  withDesktopSave,
  message,
  scheduleLibraryDirectory,
  cleanupUnusedAudio,
  exportLibraryBackup,
  triggerRestoreZip,
  createManualSnapshot,
  restoreSelectedSnapshot,
  restoreRefreshFailures = [],
  onRetryFailedRestoreRefreshes,
  uncertainRestoreError = null,
  onReconcileUncertainRestore,
  importLegacyBacking,
  onMigrateLegacyDirectory,
  changeSoundFont,
}: SettingsPanelProps) {
  const [section, setSection] = useState<SettingsSection>(() =>
    jumpToUpdate ? "about" : "general",
  );
  const isDark = useDarkTheme();
  const [fretboardWood, setFretboardWood] = useFretboardWood();
  const [drillCountIn, setDrillCountIn] = useState<boolean>(() => readDrillCountInPreference());
  const [tunerA4, setTunerA4] = useState<number>(() => Math.round(readTunerA4Preference()));
  const settingsId = useId();
  const paneRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (paneRef.current) paneRef.current.scrollTop = 0; }, [section]);

  const onRadioGroupKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
    const radios = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)'));
    const current = radios.findIndex((node) => node === document.activeElement || node.getAttribute("aria-checked") === "true");
    if (current < 0 || !radios.length) return;
    event.preventDefault();
    const next = event.key === "Home" ? 0
      : event.key === "End" ? radios.length - 1
      : (current + (event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1) + radios.length) % radios.length;
    radios[next]?.focus();
    radios[next]?.click();
  };
  const prevVolumes = useRef<Record<"audition" | "backing" | "metronome", number>>({ ...practiceVolumeDefaults });
  const auditionVolume = usePracticeVolumes((value) => value.audition);
  const backingVolume = usePracticeVolumes((value) => value.backing);
  const metronomeVolume = usePracticeVolumes((value) => value.metronome);
  const [storageStats, setStorageStats] = useState<StorageStats | null>(null);
  const [appVersion, setAppVersion] = useState(buildAppVersion);
  const platform = usePlatform();
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<ReleaseUpdateInfo | null>(latestRelease ?? null);
  const [nativeUpdate, setNativeUpdate] = useState<NativeUpdateHandle | null>(null);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [installProgress, setInstallProgress] = useState<number | null>(null);
  const [installReady, setInstallReady] = useState(false);
  const [updateError, setUpdateError] = useState("");

  useEffect(() => {
    if (latestRelease) setUpdateInfo(latestRelease);
  }, [latestRelease]);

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
      setInstallReady(false);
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
  }, [message, onReleaseInfo]);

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
  }, [installingUpdate, message, nativeUpdate]);

  const installNativeUpdate = useCallback(async () => {
    if (!nativeUpdate || !installReady || installingUpdate) return;
    setInstallingUpdate(true);
    setUpdateError("");
    try {
      // On Windows the updater exits the application as soon as the installer is launched.
      await withDesktopSave(() => nativeUpdate.install());
    } catch (error) {
      const text = `未完成安装：${String(error)}。窗口未关闭，可以重试。`;
      setUpdateError(text);
      message(text, true);
    } finally {
      setInstallingUpdate(false);
    }
  }, [installReady, installingUpdate, message, nativeUpdate, withDesktopSave]);

  useEffect(() => {
    if (!jumpToUpdate || !platform.desktopUpdates) return;
    setSection("about");
    onJumpedToUpdate?.();
    void runUpdateCheck();
  }, [jumpToUpdate, onJumpedToUpdate, platform.desktopUpdates, runUpdateCheck]);



  const openReleasePage = useCallback((url: string) => {
    void invoke("open_external_url", { url }).catch(() => {
      window.open(url, "_blank", "noopener,noreferrer");
    });
  }, []);

  const androidShortLabels: Record<SettingsSection, string> = { general: "通用", audio: "声音", storage: "存储", backup: "备份", about: "关于" };
  const navItems: { id: SettingsSection; label: string; icon: typeof Volume2; badge?: string; dot?: boolean; dotLabel?: string }[] = [
    { id: "general", label: "外观与通用", icon: SlidersHorizontal },
    { id: "audio", label: "声音与音色", icon: Volume2 },
    { id: "storage", label: "曲库与存储", icon: HardDrive },
    {
      id: "backup",
      label: "备份与迁移",
      icon: Archive,
      badge: snapshots.length ? String(snapshots.length) : undefined,
      dot: Boolean(uncertainRestoreError || restoreRefreshFailures.length),
      dotLabel: "恢复后有待处理项",
    },
    {
      id: "about",
      label: platform.desktopUpdates || platform.macosShell || platform.androidPractice ? "关于与更新" : "关于",
      icon: Sparkles,
      dot: platform.desktopUpdates && Boolean(updateInfo?.hasUpdate),
      dotLabel: "有新版本",
    },
  ];

  return (
    <div className="settings-shell" data-android-settings-pane={inlineAndroid || undefined}>
      <nav className="settings-sidebar" role="tablist" aria-label="设置分区"
        onKeyDown={(event) => {
          if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
          const idx = tabs.findIndex((el) => el === event.target);
          if (idx < 0) return;
          const next = event.key === "Home" ? 0
            : event.key === "End" ? tabs.length - 1
              : (event.key === "ArrowDown" || event.key === "ArrowRight") ? (idx + 1) % tabs.length
                : (event.key === "ArrowUp" || event.key === "ArrowLeft") ? (idx - 1 + tabs.length) % tabs.length
                  : -1;
          if (next < 0) return;
          event.preventDefault();
          tabs[next]?.focus();
          tabs[next]?.click();
        }}>
        {navItems.map(({ id, label, icon: Icon, badge, dot, dotLabel }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={section === id}
            aria-label={inlineAndroid ? label : undefined}
            id={`${settingsId}-${id}`}
            aria-controls={`${settingsId}-pane`}
            className="settings-nav-item"
            onClick={() => setSection(id)}
          >
            <Icon aria-hidden="true" />
            <span className="flex-1 truncate">{inlineAndroid ? androidShortLabels[id] : label}</span>
            {badge && (
              <span className="rounded-full bg-secondary px-1.5 py-0.5 font-mono text-[10.5px] font-semibold leading-none text-muted-foreground">
                {badge}
              </span>
            )}
            {dot && <span className="size-2 rounded-full bg-primary" aria-label={dotLabel ?? "有新提醒"} />}
          </button>
        ))}
        <div className="settings-sidebar-brand mt-auto px-3 pt-4 text-[11px] text-muted-foreground/80">
          <div className="font-semibold text-foreground/80">弦笺 StringNote</div>
          <div className="mt-0.5 font-mono">v{appVersion}</div>
        </div>
      </nav>

      <div className="settings-pane" role="tabpanel" ref={paneRef}
        id={`${settingsId}-pane`}
        aria-labelledby={`${settingsId}-${section}`}>
        {section === "general" && (
          <>
            <section className="settings-card">
              <div>
                <h3>外观与指板</h3>
                <p className="mt-0.5">自定义明暗主题与指板材质；暗色主题默认乌木，浅色主题默认枫木，各主题独立记忆。</p>
              </div>
              <div className="divide-y divide-border/70 rounded-xl border border-border/80 bg-secondary/45 px-3.5">
                <div className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div>
                    <div className="text-[13px] font-medium text-foreground">界面主题</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">谱面纸张、指板与托盘菜单同步切换；静态导出 PNG / PDF 始终保持白底。</div>
                  </div>
                  <div className="inline-flex rounded-lg border border-border bg-card p-0.5" role="radiogroup" aria-label="界面主题" onKeyDown={onRadioGroupKeyDown}>
                    {([
                      ["light", "浅色", Sun],
                      ["dark", "深色", Moon],
                      ["system", "跟随系统", Monitor],
                    ] as const).map(([value, label, Icon]) => {
                      const active = themeMode === value;
                      return (
                        <button
                          key={value}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          tabIndex={active ? 0 : -1}
                          onClick={() => setThemeMode(value)}
                          className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2.5 text-xs font-medium outline-none transition focus-visible:ring-2 focus-visible:ring-ring ${
                            active ? "bg-accent font-semibold text-accent-foreground shadow-2xs" : "text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          <Icon className="size-3.5" aria-hidden="true" />
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div>
                    <div className="text-[13px] font-medium text-foreground">
                      指板木色（当前{isDark ? "深色" : "浅色"}主题）
                    </div>
                    <div className="mt-0.5 text-xs text-muted-foreground">切换明暗主题时会自动恢复对应主题下的木色偏好。</div>
                  </div>
                  <div className="inline-flex rounded-lg border border-border bg-card p-0.5" role="radiogroup" aria-label="指板木色" onKeyDown={onRadioGroupKeyDown}>
                    {([
                      ["ebony", "乌木"],
                      ["rosewood", "玫瑰木"],
                      ["maple", "枫木"],
                    ] as readonly [FretboardWood, string][]).map(([value, label]) => {
                      const active = fretboardWood === value;
                      return (
                        <button
                          key={value}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          tabIndex={active ? 0 : -1}
                          onClick={() => setFretboardWood(value)}
                          className={`inline-flex h-7 cursor-pointer items-center rounded-md px-2.5 text-xs font-medium outline-none transition focus-visible:ring-2 focus-visible:ring-ring ${
                            active ? "bg-accent font-semibold text-accent-foreground shadow-2xs" : "text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </section>

            <section className="settings-card">
              <div>
                <h3>练琴与工具默认值</h3>
                <p className="mt-0.5">统一配置默认试听音色、练功预备拍与调音器标准音高。</p>
              </div>
              <div className="divide-y divide-border/70 rounded-xl border border-border/80 bg-secondary/45 px-3.5">
                <div className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div>
                    <div className="text-[13px] font-medium text-foreground">默认吉他音色</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">用于曲谱试听、指板点按与练功示范音，可在「声音与音色」替换 .sf2。</div>
                  </div>
                  <div className="inline-flex flex-wrap rounded-lg border border-border bg-card p-0.5" role="radiogroup" aria-label="默认吉他音色" onKeyDown={onRadioGroupKeyDown}>
                    {guitarTones.map(({ value, label }) => {
                      const active = defaultTone === value;
                      return (
                        <button
                          key={value}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          tabIndex={active ? 0 : -1}
                          onClick={() => {
                            setDefaultTone(value);
                            message(`默认吉他音色已切换为：${label}`);
                          }}
                          className={`inline-flex h-7 cursor-pointer items-center rounded-md px-2.5 text-xs font-medium outline-none transition focus-visible:ring-2 focus-visible:ring-ring ${
                            active ? "bg-accent font-semibold text-accent-foreground shadow-2xs" : "text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <label className="flex cursor-pointer items-center justify-between gap-4 py-3">
                  <div>
                    <div className="text-[13px] font-medium text-foreground">每日练功默认开启预备 4 拍</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">开始跟练前先打 4 拍木鱼倒计时，方便左手就位。</div>
                  </div>
                  <Switch checked={drillCountIn} onCheckedChange={(checked) => {
                    setDrillCountIn(checked);
                    saveDrillCountInPreference(checked);
                  }} />
                </label>
                <div className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div>
                    <div className="text-[13px] font-medium text-foreground">调音器标准音高 (A4)</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">国际标准为 440 Hz，部分管弦或复古录音常用 432 / 442 Hz。</div>
                  </div>
                  <div className="inline-flex items-center gap-1.5">
                    <div className="inline-flex items-center gap-0.5 rounded-lg border border-border bg-card p-0.5">
                      <Button type="button" size="xs" variant="ghost" className="h-6 w-6 p-0" aria-label="降低 1 Hz"
                        disabled={tunerA4 <= TUNER_A4_MIN}
                        onClick={() => {
                          const next = Math.max(TUNER_A4_MIN, tunerA4 - 1);
                          setTunerA4(next);
                          saveTunerA4Preference(next);
                        }}>
                        <Minus className="size-3.5" aria-hidden="true" />
                      </Button>
                      <span className="min-w-[54px] text-center font-mono text-xs font-semibold tabular-nums text-foreground">
                        {tunerA4} Hz
                      </span>
                      <Button type="button" size="xs" variant="ghost" className="h-6 w-6 p-0" aria-label="提高 1 Hz"
                        disabled={tunerA4 >= TUNER_A4_MAX}
                        onClick={() => {
                          const next = Math.min(TUNER_A4_MAX, tunerA4 + 1);
                          setTunerA4(next);
                          saveTunerA4Preference(next);
                        }}>
                        <Plus className="size-3.5" aria-hidden="true" />
                      </Button>
                    </div>
                    {tunerA4 !== TUNER_A4_DEFAULT && (
                      <Button type="button" size="xs" variant="ghost" className="h-7 px-2 text-xs text-muted-foreground"
                        onClick={() => {
                          setTunerA4(TUNER_A4_DEFAULT);
                          saveTunerA4Preference(TUNER_A4_DEFAULT);
                        }}>
                        恢复 440
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            </section>

            {(!inlineAndroid && (desktopTray?.available || onOpenShortcuts)) && (
              <section className="settings-card">
                <div>
                  <h3>桌面与快捷操作</h3>
                  <p className="mt-0.5">控制系统托盘驻留行为与桌面快捷键说明。</p>
                </div>
                <div className="divide-y divide-border/70 rounded-xl border border-border/80 bg-secondary/45 px-3.5">
                  {desktopTray?.available && (
                    <label className="flex cursor-pointer items-center justify-between gap-4 py-3">
                      <div>
                        <div className="text-[13px] font-medium text-foreground">关闭窗口时隐藏到系统托盘</div>
                        <div className="mt-0.5 text-xs text-muted-foreground">点击右上角关闭按钮后驻留任务栏托盘，左键一键唤回、右键呼出快捷面板。</div>
                      </div>
                      <Switch checked={desktopTray.closeToTray} disabled={busy} onCheckedChange={(enabled) => {
                        void perform(async () => {
                          setDesktopTray(await invoke<DesktopTrayState>("set_close_to_tray", { enabled }));
                          message(enabled ? "关闭窗口时会隐藏到托盘，可从托盘退出。" : "关闭窗口时将退出弦笺。");
                        });
                      }} />
                    </label>
                  )}
                  {onOpenShortcuts && (
                    <div className="flex flex-wrap items-center justify-between gap-3 py-3">
                      <div>
                        <div className="text-[13px] font-medium text-foreground">键盘快捷键速查</div>
                        <div className="mt-0.5 text-xs text-muted-foreground">查看写谱、练琴、跟练与缩放的常用快捷键（也可直接按 Ctrl + K 呼出命令面板）。</div>
                      </div>
                      <Button type="button" size="sm" variant="outline" onClick={onOpenShortcuts}>
                        <Keyboard className="size-3.5" aria-hidden="true" />查看快捷键
                      </Button>
                    </div>
                  )}
                </div>
              </section>
            )}
          </>
        )}

        {section === "audio" && (
          <>
            <section className="settings-card">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3>独立混音台</h3>
                  <p className="mt-0.5">全应用统一调节吉他（含试听、练功示范音与练耳）、伴奏与节拍器音量，即时生效。</p>
                </div>
                <Button type="button" size="xs" variant="ghost" className="text-xs text-muted-foreground hover:text-foreground"
                  onClick={() => {
                    resetPracticeVolumes();
                    message("已恢复默认音量配比。");
                  }}>
                  <RotateCcw className="size-3.5" aria-hidden="true" />重置默认
                </Button>
              </div>
              <div className="grid gap-3 pt-1" aria-label="独立音量">
                {([
                  ["audition", "吉他", auditionVolume],
                  ["backing", "伴奏音频", backingVolume],
                  ["metronome", "节拍器", metronomeVolume],
                ] as const).map(([channel, label, volume]) => (
                  <div key={channel} className="settings-volume-row grid grid-cols-[28px_68px_minmax(0,1fr)_44px] items-center gap-2.5 text-[13px]">
                    <Button type="button" size="xs" variant="ghost" className="h-7 w-7 rounded-lg p-0"
                      aria-label={volume === 0 ? `取消${label}静音` : `静音${label}`}
                      onClick={() => {
                        if (volume > 0) {
                          prevVolumes.current[channel] = volume;
                          savePracticeVolume(channel, 0);
                        } else {
                          savePracticeVolume(channel, prevVolumes.current[channel] || practiceVolumeDefaults[channel]);
                        }
                      }}>
                      {volume === 0 ? <VolumeX className="size-4 text-muted-foreground" aria-hidden="true" /> : <Volume2 className="size-4 text-primary" aria-hidden="true" />}
                    </Button>
                    <span className="font-medium text-foreground">{label}</span>
                    <Slider aria-label={label} min={0} max={100} value={[volume]} aria-valuetext={`${volume}%`}
                      onValueChange={([next]) => {
                        if (typeof next === "number") {
                          if (next > 0) prevVolumes.current[channel] = next;
                          savePracticeVolume(channel, next);
                        }
                      }} />
                    <span className="text-right font-mono text-xs font-semibold tabular-nums text-muted-foreground" aria-hidden="true">{volume}%</span>
                  </div>
                ))}
              </div>
            </section>

            <section className="settings-card">
              <div>
                <h3>播放与音效偏好</h3>
                <p className="mt-0.5">控制试听自动跟拍和吉他音箱箱体声学润色。</p>
              </div>
              <div className="divide-y divide-border/70 rounded-xl border border-border/80 bg-secondary/45 px-3.5">
                <label className="flex cursor-pointer items-center justify-between gap-4 py-3">
                  <div>
                    <div className="text-[13px] font-medium text-foreground">试听六线谱或播放伴奏时自动跟拍</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">同步混入节拍器木鱼提示，方便对准节奏练习。</div>
                  </div>
                  <Switch checked={autoTabClick} onCheckedChange={(checked) => {
                    setAutoTabClick(checked);
                    saveAutoTabClickPreference(checked);
                  }} />
                </label>
                <label className="flex cursor-pointer items-center justify-between gap-4 py-3">
                  <div>
                    <div className="text-[13px] font-medium text-foreground">音箱与箱体润色</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">为木吉他箱体共鸣与电吉他清音/过载启用 DSP 塑形。</div>
                  </div>
                  <Switch checked={studioTone ?? false} disabled={busy || studioTone === undefined}
                    onCheckedChange={(enabled) => {
                      void perform(async () => {
                        setStudioTone(await invoke<boolean>("set_studio_tone", { enabled }));
                        clearGuitarSampleCache();
                        message("音箱与箱体润色设置已保存，下次试听生效。");
                      });
                    }} />
                </label>
              </div>
            </section>

            <section className="settings-card">
              <div>
                <h3>四路吉他 SoundFont 音色槽位</h3>
                <p className="mt-0.5">全应用写谱、指板、练功房、律动与练耳统一共用以下四套音色，可自由替换自定义 .sf2 文件。</p>
              </div>
              <div className="grid gap-2.5 sm:grid-cols-2">
                {guitarTones.map(({ value, label }, index) => {
                  const state = toneSources[index];
                  return (
                    <div key={value} className="flex flex-col justify-between gap-2.5 rounded-xl border border-border/80 bg-secondary/45 p-3">
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-foreground">
                            <Guitar className="size-3.5 text-primary" aria-hidden="true" />
                            {label}
                          </span>
                          <span className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                            state?.source ? "bg-accent text-accent-foreground" : "bg-card text-muted-foreground"
                          }`}>
                            {state?.source ? "自定义" : "内置"}
                          </span>
                        </div>
                        <div className="mt-1 truncate text-xs text-muted-foreground" title={state?.source ?? "内置音色"}>
                          {state?.source ?? "内置原声采样"}
                        </div>
                        {state?.problem && (
                          <div className="mt-1 text-[11.5px] text-destructive">上次载入失败，已回退内置：{state.problem}</div>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 pt-0.5">
                        <Button type="button" size="xs" variant="outline" className="h-7 rounded-lg bg-card px-2.5 text-xs"
                          onClick={() => {
                            if (readPracticeVolume("audition") === 0) {
                              message("吉他当前已静音，请先调高上方「吉他」音量后再试听。");
                              return;
                            }
                            void invoke("audition_score_chord", { frets: [null, 3, 2, 0, 1, 0], capo: "", tone: value })
                              .catch((error) => message(String(error), true));
                          }}>
                          <Play className="size-3" aria-hidden="true" />试听
                        </Button>
                        <Button type="button" size="xs" variant="outline" className="h-7 rounded-lg bg-card px-2.5 text-xs" disabled={busy}
                          onClick={() => changeSoundFont(value)}>替换 .sf2</Button>
                        {(state?.source || state?.problem) && (
                          <Button type="button" size="xs" variant="ghost" className="ml-auto h-7 px-2 text-xs text-muted-foreground" disabled={busy}
                            onClick={() => changeSoundFont(value, true)}>恢复</Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          </>
        )}

        {section === "storage" && (
          <>
            <section className="settings-card">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3>存储概览</h3>
                  <p className="mt-0.5">本地 SQLite 曲库与托管伴奏音频体积统计。</p>
                </div>
                <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={refreshStorageStats}>
                  <RefreshCw className="size-3.5" aria-hidden="true" />刷新统计
                </Button>
              </div>
              {storageStats ? (
                <div className="settings-storage-stats grid grid-cols-3 gap-2.5" aria-label="存储统计">
                  <div className="rounded-xl border border-border/80 bg-secondary/55 px-3.5 py-3">
                    <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <Music2 className="size-3.5 text-primary" aria-hidden="true" />曲库歌曲
                    </div>
                    <div className="mt-1.5 text-lg font-bold tabular-nums text-foreground">{storageStats.songCount} 首</div>
                  </div>
                  <div className="rounded-xl border border-border/80 bg-secondary/55 px-3.5 py-3">
                    <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <HardDrive className="size-3.5 text-primary" aria-hidden="true" />数据库体积
                    </div>
                    <div className="mt-1.5 text-lg font-bold tabular-nums text-foreground">{formatBytes(storageStats.dbBytes)}</div>
                  </div>
                  <div className="rounded-xl border border-border/80 bg-secondary/55 px-3.5 py-3">
                    <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <Volume2 className="size-3.5 text-primary" aria-hidden="true" />托管音频 ({storageStats.assetFiles})
                    </div>
                    <div className="mt-1.5 text-lg font-bold tabular-nums text-foreground">{formatBytes(storageStats.assetBytes)}</div>
                  </div>
                </div>
              ) : (
                <p>正在统计本地曲库存储…</p>
              )}
            </section>

            <section className="settings-card">
              <div>
                <h3>曲库存放位置</h3>
                <p className="mt-0.5">{inlineAndroid ? "曲库保存在此设备的弦笺应用空间。换机或卸载前，先在「备份」里导出 ZIP。" : libraryLocation?.revealInFinder ? "曲库保存在 macOS 的应用支持目录。换机前可在「备份」里导出 ZIP。" : "更改目录后会安全复制并在下次启动时完成校验切换，不会破坏原目录数据。"}</p>
              </div>
              {libraryLocation?.revealInFinder && (
                <div className="space-y-2.5">
                  <div className="break-all rounded-xl border border-border/80 bg-secondary/55 px-3 py-2.5 font-mono text-xs">
                    {libraryLocation.current}
                  </div>
                  {libraryLocation.warning && <p className="text-xs text-destructive">{libraryLocation.warning}</p>}
                  <Button type="button" size="sm" variant="outline"
                    onClick={() => void invoke("open_library_directory").catch((error) => message(String(error), true))}>
                    <FolderOpen className="size-3.5" aria-hidden="true" />在访达中打开
                  </Button>
                </div>
              )}
              {libraryLocation?.nativeDirectoryControls && (
                <div className="space-y-2.5">
                  <div className="rounded-xl border border-border/80 bg-secondary/55 px-3 py-2.5 font-mono text-xs break-all text-foreground">
                    {libraryLocation.readOnly ? "只读旧副本：" : ""}{libraryLocation.current}
                  </div>
                  {libraryLocation.warning && <p className="text-xs text-destructive">{libraryLocation.warning}</p>}
                  {libraryLocation.pendingParent && (
                    <p className="break-all text-xs text-primary">
                      {libraryLocation.pendingRecovery ? "若原曲库仍不可用，下次启动时从旧副本恢复至："
                        : libraryLocation.readOnly ? "原曲库重新可用后才会迁移至：" : "下次启动时迁移至："}
                      {libraryLocation.pendingParent} 下的新文件夹
                    </p>
                  )}
                  {libraryLocation.lockedByEnv && <p className="text-xs">当前使用隔离曲库目录（环境变量指定），不能从这里切换。</p>}
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" size="sm" variant="outline"
                      onClick={() => void invoke("open_library_directory").catch((error) => message(String(error), true))}>
                      <FolderOpen className="size-3.5" aria-hidden="true" />打开目录
                    </Button>
                    <Button type="button" size="sm" variant="outline" disabled={busy || !!uncertainRestoreError || libraryLocation.lockedByEnv}
                      onClick={() => scheduleLibraryDirectory("choose")}>{libraryLocation.readOnly ? "从旧副本恢复到新目录…" : "更改目录…"}</Button>
                    {!libraryLocation.readOnly && <Button type="button" size="sm" variant="outline"
                      disabled={busy || !!uncertainRestoreError || libraryLocation.lockedByEnv || libraryLocation.current === libraryLocation.defaultPath}
                      onClick={() => scheduleLibraryDirectory("default")}>迁回默认位置</Button>}
                    {libraryLocation.pendingParent && (
                      <Button type="button" size="sm" variant="ghost" disabled={busy || !!uncertainRestoreError}
                        onClick={() => scheduleLibraryDirectory("cancel")}>取消待执行安排</Button>
                    )}
                  </div>
                </div>
              )}
            </section>

            <section className="settings-card">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3>冗余音频清理</h3>
                  <p className="mt-0.5">仅扫描曲库托管目录中未被任何曲谱、真歌库或快照引用的孤立音频，不影响外部文件。</p>
                </div>
                <Button type="button" size="sm" variant="outline" disabled={busy || !!uncertainRestoreError} onClick={cleanupUnusedAudio}>
                  <Trash2 className="size-3.5" aria-hidden="true" />检查冗余音频…
                </Button>
              </div>
            </section>
          </>
        )}

        {section === "backup" && (
          <>
            {uncertainRestoreError && (
              <section className="settings-card border-destructive/40 bg-destructive/10" role="alert">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <h3 className="text-destructive">恢复结果尚未核对</h3>
                    <p className="mt-1 text-xs leading-relaxed text-foreground/90">{uncertainRestoreError}</p>
                  </div>
                  {onReconcileUncertainRestore && (
                    <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onReconcileUncertainRestore}>
                      <RefreshCw className="size-3.5" aria-hidden="true" />核对曲库状态
                    </Button>
                  )}
                </div>
              </section>
            )}

            {restoreRefreshFailures.length > 0 && (
              <section className="settings-card border-amber-500/40 bg-amber-500/10" role="alert">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <h3 className="text-amber-900 dark:text-amber-200">曲库已恢复，部分附属数据加载失败</h3>
                    <p className="mt-1 text-xs leading-relaxed text-amber-900/90 dark:text-amber-200/90">
                      未重新加载的旧缓存已停止自动保存，不会写入新库。点击重试仅重新加载失败项，不会重复恢复曲库或生成多余安全快照。
                    </p>
                    <ul className="mt-2 space-y-1 text-xs text-foreground/85">
                      {restoreRefreshFailures.map((item) => (
                        <li key={item.key}>
                          <span className="font-medium">{item.label}</span>：{item.error}
                        </li>
                      ))}
                    </ul>
                  </div>
                  {onRetryFailedRestoreRefreshes && (
                    <Button type="button" size="sm" variant="outline" disabled={busy || !!uncertainRestoreError} onClick={onRetryFailedRestoreRefreshes}>
                      <RefreshCw className="size-3.5" aria-hidden="true" />重试加载失败项
                    </Button>
                  )}
                </div>
              </section>
            )}

            <section className="settings-card">
              <div>
                <h3>整库备份与恢复（ZIP）</h3>
                <p className="mt-0.5">适合换机或长期留存，完整打包曲谱、伴奏、编辑历史、收集本、练功记录与真歌库。</p>
              </div>
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs leading-relaxed text-amber-800 dark:text-amber-300">
                建议恢复前先点「导出整库备份」在曲库外留存一份 ZIP。恢复会替换当前曲谱、编辑历史、分类与伴奏关联，并合并保留收集本、自定义和弦、练功记录与真歌库；正式写入前会自动在下方「本机历史快照」留存一份「恢复前」快照，如需撤回可直接选该快照回退。
              </div>
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" id="export-library-backup" disabled={busy || !!uncertainRestoreError} onClick={exportLibraryBackup}>
                  <Archive className="size-3.5" aria-hidden="true" />导出整库备份
                </Button>
                <Button type="button" size="sm" variant="outline" disabled={busy || !!uncertainRestoreError} onClick={triggerRestoreZip}>
                  <Upload className="size-3.5" aria-hidden="true" />从 ZIP 恢复…
                </Button>
              </div>
            </section>

            <section className="settings-card">
              <div>
                <h3>本机历史快照</h3>
                <p className="mt-0.5">用于回到{inlineAndroid ? "此设备" : "这台电脑"}之前的曲库状态。不复制音频文件；有变更时，自动快照至少隔 24 小时，最多保留 5 份。平时编辑照常保存；手动和恢复前快照不占自动名额。恢复前建议先导出外部 ZIP 备份；恢复会替换曲谱与伴奏关联并合并收集本、自定义和弦、练功与真歌库，同时自动再存一份「恢复前」快照便于回退。</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <StudioSelect label="历史快照" className="min-w-[min(100%,230px)] flex-1" value={snapshots.length ? selectedSnapshot : "none"} disabled={!snapshots.length || busy}
                  options={snapshots.length ? snapshots.map((item) => [item.id,
                    `${new Date(item.createdAt).toLocaleString()} · ${item.kind === "auto" ? "自动" : item.kind === "manual" ? "手动" : "恢复前"}`])
                    : [["none", "暂无快照"]]} onChange={setSelectedSnapshot} />
                <Button type="button" size="sm" variant="outline" disabled={busy || !!uncertainRestoreError} onClick={createManualSnapshot}>
                  <History className="size-3.5" aria-hidden="true" />立即创建
                </Button>
                <Button type="button" size="sm" variant="outline" disabled={busy || !!uncertainRestoreError || !selectedSnapshot}
                  onClick={restoreSelectedSnapshot}>恢复选中快照</Button>
              </div>
            </section>

            {platform.legacyWpf && <section className="settings-card">
              <div>
                <h3>旧版 .NET 弦笺数据迁移</h3>
                <p className="mt-0.5">支持一键全量迁移旧版曲库目录（含自定义目录、曲谱、自定义和弦、伴奏、真歌、练功与收集本），只读复制不改动原文件。</p>
              </div>
              <div className="flex flex-wrap gap-2">
                {onMigrateLegacyDirectory && (
                  <Button type="button" size="sm" disabled={busy || !!uncertainRestoreError} onClick={onMigrateLegacyDirectory}>
                    <HardDriveDownload className="size-3.5" aria-hidden="true" />选择旧版目录一键迁移…
                  </Button>
                )}
                <Button type="button" size="sm" variant="outline" disabled={busy || !!uncertainRestoreError}
                  onClick={() => importLegacyBacking()}>单独补迁旧版伴奏和真歌…</Button>
                <Button type="button" size="sm" variant="outline" disabled={busy || !!uncertainRestoreError || !current || !!current.backing}
                  onClick={() => { if (current) importLegacyBacking(current.id); }}>只补当前曲谱伴奏…</Button>
              </div>
            </section>}
          </>
        )}

        {section === "about" && (
          <>
            {platform.androidPractice && <AndroidUpdateCard />}
            {platform.macosShell && <section className="settings-card">
              <MacUpdateControls installedVersion={appVersion} arch={platform.macosUpdateArch} />
            </section>}
            <section className="settings-card">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3.5">
                  <div className="grid size-11 shrink-0 place-items-center rounded-2xl border border-[var(--tint-border)] bg-accent text-primary">
                    <Guitar className="size-6" aria-hidden="true" />
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-base">弦笺 · StringNote</h3>
                      <span className="rounded-full border border-[var(--tint-border)] bg-accent px-2 py-0.5 font-mono text-xs font-semibold text-accent-foreground">
                        v{appVersion}
                      </span>
                    </div>
                    <p className="mt-0.5">吉他制谱与练琴工具</p>
                  </div>
                </div>
                {platform.desktopUpdates && <Button type="button" size="sm" variant="outline" disabled={checkingUpdate || installingUpdate || installReady} onClick={() => void runUpdateCheck()}>
                  <Sparkles className="size-3.5 text-primary" aria-hidden="true" />
                  {checkingUpdate ? "正在检查…" : "检查新版本"}
                </Button>}
              </div>
            </section>

            <section className="settings-card">
              <h3>关于弦笺</h3>
              <p>弦笺是一款给吉他手用的写谱和练琴工具。你可以记下和弦与六线谱，跟着伴奏练歌，也可以把卡住的几小节圈起来反复练。平时想练指板、音阶或把位，也能直接在这里开始。</p>
            </section>

            {updateError && (
              <div className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-xs text-destructive">
                {updateError}
              </div>
            )}

            {updateInfo && (
              <section className={`settings-card ${updateInfo.hasUpdate ? "border-[var(--tint-border)] bg-accent/45" : ""}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3>
                      {updateInfo.hasUpdate
                        ? `发现新版本：${updateInfo.releaseName} (v${updateInfo.latestVersion})`
                        : `当前已是最新版本 (v${updateInfo.currentVersion})`}
                    </h3>
                    {updateInfo.publishedAt && (
                      <p className="mt-0.5">发布日期：{new Date(updateInfo.publishedAt).toLocaleDateString()}</p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {nativeUpdate && !installReady && (
                      <Button type="button" size="sm" disabled={installingUpdate} onClick={() => void downloadNativeUpdate()}>
                        <Download className="size-3.5" aria-hidden="true" />
                        {installingUpdate
                          ? (installProgress !== null ? `下载更新中 ${installProgress}%…` : "下载更新中…")
                          : `下载更新 (v${nativeUpdate.version})`}
                      </Button>
                    )}
                    {nativeUpdate && installReady && (
                      <Button type="button" size="sm" disabled={installingUpdate} onClick={() => void installNativeUpdate()}>
                        <RefreshCw className="size-3.5" aria-hidden="true" />{installingUpdate ? "正在保存并启动安装…" : "保存并安装"}
                      </Button>
                    )}
                    <Button type="button" size="sm" variant={nativeUpdate ? "outline" : "default"} onClick={() => openReleasePage(updateInfo.htmlUrl)}>
                      <ExternalLink className="size-3.5" aria-hidden="true" />
                      {updateInfo.hasUpdate ? "前往 GitHub 下载" : "查看发布历史"}
                    </Button>
                    <Button type="button" size="sm" variant="outline" onClick={() => {
                      void navigator.clipboard.writeText(updateInfo.htmlUrl).then(() => message("已复制发布页链接。"));
                    }}>
                      <Copy className="size-3.5" aria-hidden="true" />复制链接
                    </Button>
                  </div>
                </div>
                {installingUpdate && !installReady && (
                  <div className="h-2 w-full overflow-hidden rounded-full bg-border">
                    <div
                      className="h-full rounded-full bg-primary transition-all"
                      style={{ width: `${installProgress ?? 30}%` }}
                    />
                  </div>
                )}
                {updateInfo.releaseNotes && (
                  <div className="max-h-56 overflow-y-auto whitespace-pre-line rounded-xl border border-border/80 bg-card px-4 py-3 text-xs leading-relaxed text-foreground/85">
                    {updateInfo.releaseNotes}
                  </div>
                )}
              </section>
            )}
            <AboutDeveloper />
          </>
        )}
      </div>
    </div>
  );
}
