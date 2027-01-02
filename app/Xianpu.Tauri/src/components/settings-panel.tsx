import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Archive, HardDrive, SlidersHorizontal, Sparkles, Volume2 } from "lucide-react";
import type { DesktopTrayState, LibraryLocation, LibrarySnapshot, ToneSource } from "@/api/studio-types";
import { SettingsAboutSection } from "@/components/settings/settings-about-section";
import { SettingsAudioSection } from "@/components/settings/settings-audio-section";
import { SettingsBackupSection } from "@/components/settings/settings-backup-section";
import { SettingsGeneralSection } from "@/components/settings/settings-general-section";
import { SettingsStorageSection } from "@/components/settings/settings-storage-section";
import {
  resolveSettingsActionGuards,
  useSettingsUpdates,
  type SettingsSection,
} from "@/hooks/use-settings-updates";
import { usePlatform } from "@/platform";
import { readDrillCountInPreference, readTunerA4Preference } from "@/services/preferences";
import type { GuitarTone, Message, OpenScore } from "@/session";
import { useDarkTheme, useFretboardWood, type ThemeMode } from "@/theme";
import type { ReleaseUpdateInfo } from "@/update-check";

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
  onOpenToneStudio?: () => void;
}

function handleRadioGroupKeyDown(event: KeyboardEvent<HTMLDivElement>) {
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
}

export function SettingsPanel(props: SettingsPanelProps) {
  const {
    inlineAndroid = false, busy, current, themeMode, setThemeMode, defaultTone, setDefaultTone,
    onOpenShortcuts, libraryLocation, snapshots, selectedSnapshot, setSelectedSnapshot,
    jumpToUpdate, onJumpedToUpdate, latestRelease, onReleaseInfo, autoTabClick, setAutoTabClick,
    studioTone, setStudioTone, toneSources, desktopTray, setDesktopTray, perform, withDesktopSave,
    message, scheduleLibraryDirectory, cleanupUnusedAudio, exportLibraryBackup, triggerRestoreZip,
    createManualSnapshot, restoreSelectedSnapshot, restoreRefreshFailures = [],
    onRetryFailedRestoreRefreshes, uncertainRestoreError = null, onReconcileUncertainRestore,
    importLegacyBacking, onMigrateLegacyDirectory, changeSoundFont, onOpenToneStudio,
  } = props;
  const [section, setSection] = useState<SettingsSection>(() => (jumpToUpdate ? "about" : "general"));
  const isDark = useDarkTheme();
  const [fretboardWood, setFretboardWood] = useFretboardWood();
  const [drillCountIn, setDrillCountIn] = useState<boolean>(() => readDrillCountInPreference());
  const [tunerA4, setTunerA4] = useState<number>(() => Math.round(readTunerA4Preference()));
  const settingsId = useId();
  const paneRef = useRef<HTMLDivElement>(null);
  const platform = usePlatform();
  const updates = useSettingsUpdates({ latestRelease, onReleaseInfo, withDesktopSave, message });
  const guards = resolveSettingsActionGuards(busy, uncertainRestoreError);

  useEffect(() => { if (paneRef.current) paneRef.current.scrollTop = 0; }, [section]);
  useEffect(() => {
    if (!jumpToUpdate || !platform.desktopUpdates) return;
    setSection("about");
    onJumpedToUpdate?.();
    void updates.runUpdateCheck();
  }, [jumpToUpdate, onJumpedToUpdate, platform.desktopUpdates, updates.runUpdateCheck]);

  const androidShortLabels: Record<SettingsSection, string> = { general: "通用", audio: "声音", storage: "存储", backup: "备份", about: "关于" };
  const navItems: { id: SettingsSection; label: string; icon: typeof Volume2; badge?: string; dot?: boolean; dotLabel?: string }[] = [
    { id: "general", label: "外观与通用", icon: SlidersHorizontal },
    { id: "audio", label: "声音与音色", icon: Volume2 },
    { id: "storage", label: "曲库与存储", icon: HardDrive },
    {
      id: "backup", label: "备份与迁移", icon: Archive,
      badge: snapshots.length ? String(snapshots.length) : undefined,
      dot: Boolean(uncertainRestoreError || restoreRefreshFailures.length), dotLabel: "恢复后有待处理项",
    },
    {
      id: "about",
      label: platform.desktopUpdates || platform.macosShell || platform.androidPractice ? "关于与更新" : "关于",
      icon: Sparkles, dot: platform.desktopUpdates && Boolean(updates.updateInfo?.hasUpdate), dotLabel: "有新版本",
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
                : (event.key === "ArrowUp" || event.key === "ArrowLeft") ? (idx - 1 + tabs.length) % tabs.length : -1;
          if (next < 0) return;
          event.preventDefault();
          tabs[next]?.focus();
          tabs[next]?.click();
        }}>
        {navItems.map(({ id, label, icon: Icon, badge, dot, dotLabel }) => (
          <button key={id} type="button" role="tab" aria-selected={section === id}
            aria-label={inlineAndroid ? label : undefined} id={`${settingsId}-${id}`}
            aria-controls={`${settingsId}-pane`} className="settings-nav-item" onClick={() => setSection(id)}>
            <Icon aria-hidden="true" />
            <span className="flex-1 truncate">{inlineAndroid ? androidShortLabels[id] : label}</span>
            {badge && <span className="settings-nav-badge rounded-full bg-secondary px-1.5 py-0.5 font-mono text-[10.5px] font-semibold leading-none text-muted-foreground">{badge}</span>}
            {dot && <span className="settings-nav-dot size-2 rounded-full bg-primary" aria-label={dotLabel ?? "有新提醒"} />}
          </button>
        ))}
        <div className="settings-sidebar-brand mt-auto px-3 pt-4 text-[11px] text-muted-foreground/80">
          <div className="font-semibold text-foreground/80">弦笺 StringNote</div>
          <div className="mt-0.5 font-mono">v{updates.appVersion}</div>
        </div>
      </nav>

      <div className="settings-pane" role="tabpanel" ref={paneRef} id={`${settingsId}-pane`} aria-labelledby={`${settingsId}-${section}`}>
        {section === "general" && (
          <SettingsGeneralSection inlineAndroid={inlineAndroid} busy={busy} isDark={isDark} themeMode={themeMode}
            setThemeMode={setThemeMode} fretboardWood={fretboardWood} setFretboardWood={setFretboardWood}
            defaultTone={defaultTone} setDefaultTone={setDefaultTone} drillCountIn={drillCountIn}
            setDrillCountIn={setDrillCountIn} tunerA4={tunerA4} setTunerA4={setTunerA4}
            desktopTray={desktopTray} setDesktopTray={setDesktopTray} onOpenShortcuts={onOpenShortcuts}
            perform={perform} message={message} onRadioGroupKeyDown={handleRadioGroupKeyDown} />
        )}
        {section === "audio" && (
          <SettingsAudioSection busy={busy} autoTabClick={autoTabClick} setAutoTabClick={setAutoTabClick}
            studioTone={studioTone} setStudioTone={setStudioTone} toneSources={toneSources}
            perform={perform} message={message} changeSoundFont={changeSoundFont}
            onOpenToneStudio={onOpenToneStudio} />
        )}
        {section === "storage" && (
          <SettingsStorageSection inlineAndroid={inlineAndroid} busy={busy} destructiveDisabled={guards.destructiveDisabled}
            storageStats={updates.storageStats} libraryLocation={libraryLocation}
            onRefreshStorageStats={updates.refreshStorageStats} scheduleLibraryDirectory={scheduleLibraryDirectory}
            cleanupUnusedAudio={cleanupUnusedAudio} message={message} />
        )}
        {section === "backup" && (
          <SettingsBackupSection inlineAndroid={inlineAndroid} legacyWpf={platform.legacyWpf} busy={busy}
            destructiveDisabled={guards.destructiveDisabled} canReconcileRestore={guards.canReconcileRestore}
            current={current} snapshots={snapshots} selectedSnapshot={selectedSnapshot}
            setSelectedSnapshot={setSelectedSnapshot} uncertainRestoreError={uncertainRestoreError}
            onReconcileUncertainRestore={onReconcileUncertainRestore} restoreRefreshFailures={restoreRefreshFailures}
            onRetryFailedRestoreRefreshes={onRetryFailedRestoreRefreshes} exportLibraryBackup={exportLibraryBackup}
            triggerRestoreZip={triggerRestoreZip} createManualSnapshot={createManualSnapshot}
            restoreSelectedSnapshot={restoreSelectedSnapshot} importLegacyBacking={importLegacyBacking}
            onMigrateLegacyDirectory={onMigrateLegacyDirectory} />
        )}
        {section === "about" && (
          <SettingsAboutSection androidPractice={platform.androidPractice} macosShell={platform.macosShell}
            macosUpdateArch={platform.macosUpdateArch} desktopUpdates={platform.desktopUpdates}
            appVersion={updates.appVersion} checkingUpdate={updates.checkingUpdate}
            installingUpdate={updates.installingUpdate} installProgress={updates.installProgress}
            installReady={updates.installReady} updateError={updates.updateError}
            updateInfo={updates.updateInfo} nativeUpdate={updates.nativeUpdate}
            onRunUpdateCheck={() => void updates.runUpdateCheck()}
            onDownloadNativeUpdate={() => void updates.downloadNativeUpdate()}
            onInstallNativeUpdate={() => void updates.installNativeUpdate()}
            onOpenReleasePage={updates.openReleasePage} message={message} />
        )}
      </div>
    </div>
  );
}
