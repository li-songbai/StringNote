import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut } from "lucide-react";
import type { ChangeEvent, ReactNode, RefObject } from "react";
import type { StudioMode } from "@/api/studio-types";
import type { GuitarProImport } from "@/guitar-pro";
import { NearbyProvider } from "@/components/nearby-foreground";
import { StudioInlineView, StudioInspectorHostProvider, type DialogFeedback } from "@/components/studio-dialog";
import { WorkspaceNav } from "@/components/studio-header";
import { WorkspaceStatusText } from "@/components/workspace-status-bar";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import type { useAndroidLayout } from "@/platform/android-layout";
import { AndroidSettingsPage } from "@/platform/android-settings-page";
import type { OpenScore } from "@/session";
import type { useComposePreview } from "@/hooks/use-compose-preview";
import type { PracticeTabCursor } from "@/backing-tempo";

type AndroidWindowClass = ReturnType<typeof useAndroidLayout>;
type ActivePaperTabPreview = ReturnType<typeof useComposePreview>["previewedTab"];

export function WorkspacePageControls({
  pageIndex,
  pageCount,
  onTurnPage,
}: {
  pageIndex: number;
  pageCount: number;
  onTurnPage: (next: number) => void;
}) {
  return (
    <div className="inline-flex items-center gap-0.5" role="group" aria-label="多页谱翻页">
      <Button type="button" size="sm" variant="ghost" className="h-6.5 min-w-6.5 px-1.5"
        disabled={pageIndex <= 0} aria-label="上一页" title={pageIndex <= 0 ? "已是第一页" : "上一页（PageUp）"}
        onClick={() => onTurnPage(pageIndex - 1)}>
        <ChevronLeft className="size-3.5" aria-hidden="true" />
      </Button>
      <output className="px-1 text-xs tabular-nums text-foreground" aria-live="polite">
        {pageIndex + 1} / {pageCount}
      </output>
      <Button type="button" size="sm" variant="ghost" className="h-6.5 min-w-6.5 px-1.5"
        disabled={pageIndex >= pageCount - 1} aria-label="下一页" title={pageIndex >= pageCount - 1 ? "已是最后一页" : "下一页（PageDown）"}
        onClick={() => onTurnPage(pageIndex + 1)}>
        <ChevronRight className="size-3.5" aria-hidden="true" />
      </Button>
    </div>
  );
}

export function WorkspaceZoomControls({
  activeZoom,
  minComposeZoom,
  maxZoom,
  isFitZoom,
  onAdjustZoom,
  onResetZoom,
}: {
  activeZoom: number;
  minComposeZoom: number;
  maxZoom: number;
  isFitZoom: boolean;
  onAdjustZoom: (delta: number) => void;
  onResetZoom: () => void;
}) {
  return (
    <>
      <Button type="button" size="sm" variant="ghost" className="h-6.5 min-w-6.5 px-1.5" disabled={activeZoom <= minComposeZoom}
        aria-label="缩小谱面" title={activeZoom <= minComposeZoom ? "已达最小缩放" : "缩小谱面 (Ctrl/⌘ + -)"} onClick={() => onAdjustZoom(-10)}>
        <ZoomOut className="size-3.5" />
      </Button>
      <Button type="button" size="sm" variant="ghost" className="h-6.5 px-2 text-xs tabular-nums"
        title="适应窗口宽度 (Ctrl/⌘ + 0)" onClick={onResetZoom}>
        {Math.round(activeZoom)}%
      </Button>
      <Button type="button" size="sm" variant="ghost" className="h-6.5 min-w-6.5 px-1.5" disabled={activeZoom >= maxZoom}
        aria-label="放大谱面" title={activeZoom >= maxZoom ? "已达最大缩放" : "放大谱面 (Ctrl/⌘ + +)"} onClick={() => onAdjustZoom(10)}>
        <ZoomIn className="size-3.5" />
      </Button>
      <Button type="button" size="sm" variant="outline" className="h-6.5 px-2 text-xs"
        aria-pressed={isFitZoom}
        onClick={onResetZoom}>适应</Button>
    </>
  );
}

function GuitarProTrackBanner({
  guitarPro,
  busy,
  onImportTrack,
  onCancel,
}: {
  guitarPro: GuitarProImport;
  busy: boolean;
  onImportTrack: (gp: GuitarProImport, trackIndex: number) => void;
  onCancel: () => void;
}) {
  return (
    <form className="guitar-pro-track" onSubmit={(event) => {
      event.preventDefault();
      const index = Number(new FormData(event.currentTarget).get("track"));
      onImportTrack(guitarPro, index);
    }}>
      <label>Guitar Pro 轨道 <NativeSelect name="track" disabled={busy}>
        {guitarPro.tracks.map((staff, index) => (
          <option key={index} value={index}>
            {staff.track.index + 1} · {staff.track.name.trim() || "吉他"} · {staff.bars.length} 小节
          </option>
        ))}
      </NativeSelect></label>
      <Button type="submit" disabled={busy}>导入并练习</Button>
      <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>取消</Button>
    </form>
  );
}

export interface WorkspaceShellLayoutProps {
  mode: StudioMode;
  busy: boolean;
  current: OpenScore | null;
  status: DialogFeedback;
  transientNotice: DialogFeedback | null;
  androidLayout: AndroidWindowClass;
  androidPractice: boolean;
  phoneNav: boolean;
  mobileTask: boolean;
  androidSettingsOpen: boolean;
  desktopSettingsOpen: boolean;
  inlineTabEditorOpen: boolean;
  fullCanvasInlineOpen: boolean;
  showLeftRail: boolean;
  sidebarOpen: boolean;
  practiceFullscreen: boolean;
  latestUpdateVersion?: string;
  inspectorHost: HTMLDivElement | null;
  setInspectorHost: (host: HTMLDivElement | null) => void;
  setInspectorCount: (count: number) => void;
  importFileRef: RefObject<HTMLInputElement | null>;
  legacyDbRef: RefObject<HTMLInputElement | null>;
  soundFontPickerRef: RefObject<HTMLInputElement | null>;
  restoreZipRef: RefObject<HTMLInputElement | null>;
  onImportScoreFile: (event: ChangeEvent<HTMLInputElement>) => void;
  onImportBackupFile: (event: ChangeEvent<HTMLInputElement>) => void;
  onAcceptSoundFontUpload: (event: ChangeEvent<HTMLInputElement>) => void;
  onRestoreLibraryBackup: (event: ChangeEvent<HTMLInputElement>) => void;
  onDropScoreFile: (file: File) => void;
  onMainRef: (node: HTMLElement | null) => void;
  onRestorePracticeFocus: () => void;
  onSwitchMode: (next: StudioMode) => void;
  onToggleSettings: () => void;
  onCloseSettings: () => void;
  onOpenShortcuts: () => void;
  guitarPro?: GuitarProImport;
  onImportGuitarProTrack: (gp: GuitarProImport, trackIndex: number) => void;
  onCancelGuitarPro: () => void;
  focusLineIndex?: number;
  previewedTab: ActivePaperTabPreview;
  practiceTabCursor: PracticeTabCursor | null;
  practiceScroll: boolean;
  lyricDraftError: boolean;
  nextRehearsalTitle?: string;
  header: ReactNode;
  sidebar: ReactNode;
  settingsContent: ReactNode;
  tabWorkbench: ReactNode;
  mainContent: ReactNode;
  practiceDock: ReactNode;
  overlays: ReactNode;
  pageControls?: ReactNode;
  zoomControls?: ReactNode;
}

export function WorkspaceShellLayout({
  mode,
  busy,
  current,
  status,
  transientNotice,
  androidLayout,
  androidPractice,
  phoneNav,
  mobileTask,
  androidSettingsOpen,
  desktopSettingsOpen,
  inlineTabEditorOpen,
  fullCanvasInlineOpen,
  showLeftRail,
  sidebarOpen,
  practiceFullscreen,
  latestUpdateVersion,
  inspectorHost,
  setInspectorHost,
  setInspectorCount,
  importFileRef,
  legacyDbRef,
  soundFontPickerRef,
  restoreZipRef,
  onImportScoreFile,
  onImportBackupFile,
  onAcceptSoundFontUpload,
  onRestoreLibraryBackup,
  onDropScoreFile,
  onMainRef,
  onRestorePracticeFocus,
  onSwitchMode,
  onToggleSettings,
  onCloseSettings,
  onOpenShortcuts,
  guitarPro,
  onImportGuitarProTrack,
  onCancelGuitarPro,
  focusLineIndex,
  previewedTab,
  practiceTabCursor,
  practiceScroll,
  lyricDraftError,
  nextRehearsalTitle,
  header,
  sidebar,
  settingsContent,
  tabWorkbench,
  mainContent,
  practiceDock,
  overlays,
  pageControls,
  zoomControls,
}: WorkspaceShellLayoutProps) {
  return (
    <NearbyProvider>
      <StudioInspectorHostProvider host={inspectorHost} mobile={mobileTask} onCountChange={setInspectorCount}>
        <div
          className="flex h-full flex-col overflow-clip bg-[var(--canvas)] text-foreground"
          data-android-layout={androidLayout}
          data-mobile-task={mobileTask || undefined}
          data-android-settings={androidSettingsOpen || undefined}
          onClick={(event) => {
            // Pointer selection should not turn Space into a second click on a song,
            // beat control or fret. Preserve native keyboard activation and menus.
            if (androidSettingsOpen || !event.detail || (mode !== "practice" && mode !== "drill")) return;
            const button = event.target instanceof Element ? event.target.closest("button") : null;
            if (
              button &&
              button === document.activeElement &&
              !button.closest('dialog,[role=dialog]:not([data-dock-popover=nonmodal]),[role=menu],[aria-haspopup],[role=tab],[role=combobox]')
            ) {
              onRestorePracticeFocus();
            }
          }}
          onDragOver={(event) => {
            if (event.dataTransfer.types.includes("Files")) {
              event.preventDefault();
              event.dataTransfer.dropEffect = busy ? "none" : "copy";
            }
          }}
          onDrop={(event) => {
            if (!event.dataTransfer.types.includes("Files")) return;
            event.preventDefault();
            const file = event.dataTransfer.files.item(0);
            if (file && !busy) onDropScoreFile(file);
          }}
        >
          {/* Hidden global file inputs */}
          <input ref={importFileRef} id="file" type="file" hidden accept=".json,.db,.zip,.xianpu,.xianpupack,.lrc,.txt,.gp3,.gp4,.gp5,.gpx,.gp,.png,.jpg,.jpeg,.webp" onChange={onImportScoreFile} />
          <input ref={legacyDbRef} id="legacy-backup" type="file" hidden accept=".db,.json" onChange={onImportBackupFile} />
          {androidPractice && (
            <input ref={soundFontPickerRef} type="file" hidden accept=".sf2,application/octet-stream" onChange={onAcceptSoundFontUpload} />
          )}
          <input ref={restoreZipRef} id="restore-library-backup" type="file" hidden accept=".zip" onChange={onRestoreLibraryBackup} />

          {header}

          <div className="studio-workspace-shell flex min-h-0 flex-1 overflow-hidden" data-settings-page={androidSettingsOpen || undefined}>
            {!phoneNav && showLeftRail && (
              <WorkspaceNav
                compactRail={androidLayout === "short"}
                openSettings={onToggleSettings}
                openShortcuts={onOpenShortcuts}
                update={latestUpdateVersion}
                mode={mode}
                switchMode={onSwitchMode}
                settingsActive={androidSettingsOpen || desktopSettingsOpen}
                inlineSettings
              />
            )}
            {sidebarOpen && showLeftRail && sidebar}

            <div className="studio-workspace-content flex min-h-0 min-w-0 flex-1 flex-col" inert={androidSettingsOpen}>
              {desktopSettingsOpen ? (
                <StudioInlineView
                  label="设置与曲库备份"
                  backLabel="返回工作区"
                  busy={busy}
                  feedback={status}
                  onBack={onCloseSettings}
                >
                  {settingsContent}
                </StudioInlineView>
              ) : inlineTabEditorOpen ? tabWorkbench : null}
              <main
                ref={onMainRef}
                tabIndex={-1}
                hidden={fullCanvasInlineOpen}
                className={`${fullCanvasInlineOpen ? "hidden" : "flex"} min-h-0 min-w-0 flex-1 flex-col overflow-y-auto outline-none focus:outline-none ${mode === "drill" || mode === "theory" ? "bg-card" : mode === "practice" ? "scroll-pb-14 px-4 pt-3 pb-24" : "px-4 py-2.5"}`}
              >
                {guitarPro && (
                  <GuitarProTrackBanner
                    guitarPro={guitarPro}
                    busy={busy}
                    onImportTrack={onImportGuitarProTrack}
                    onCancel={onCancelGuitarPro}
                  />
                )}
                {mainContent}
              </main>
              {practiceDock}
            </div>
            <div ref={setInspectorHost} className={desktopSettingsOpen || androidSettingsOpen ? "hidden" : "studio-inspector-host contents"} />
            {androidSettingsOpen && (
              <AndroidSettingsPage busy={busy} close={onCloseSettings}>{settingsContent}</AndroidSettingsPage>
            )}
          </div>

          {overlays}

          <footer
            data-mobile-quiet={androidSettingsOpen || (mobileTask && mode !== "compose") || undefined}
            className="studio-status flex h-8 shrink-0 items-center justify-between border-t border-border bg-card px-4 text-xs"
          >
            <WorkspaceStatusText
              mode={mode}
              current={current}
              focusLineIndex={focusLineIndex}
              previewedTab={previewedTab}
              practiceTabCursor={practiceTabCursor}
              practiceScroll={practiceScroll}
              lyricDraftError={lyricDraftError}
              status={status}
              transientNotice={transientNotice}
              mobileTask={mobileTask}
            />
            <div className="flex min-w-0 items-center gap-2 text-muted-foreground">
              {mode === "practice" && !mobileTask && nextRehearsalTitle && (
                <span className="max-w-48 truncate text-[11px] text-muted-foreground" title={`曲单下一首：${nextRehearsalTitle}`}>
                  下一首：{nextRehearsalTitle}
                </span>
              )}
              {!mobileTask && !fullCanvasInlineOpen && pageControls}
              {current && (mode === "compose" || mode === "practice") && !fullCanvasInlineOpen && (!mobileTask || mode === "compose") && zoomControls}
            </div>
          </footer>
          {phoneNav && !(mode === "practice" && practiceFullscreen) && (
            <WorkspaceNav bottom mode={mode} switchMode={onSwitchMode} openSettings={onToggleSettings} inlineSettings settingsActive={androidSettingsOpen} />
          )}
        </div>
      </StudioInspectorHostProvider>
    </NearbyProvider>
  );
}
