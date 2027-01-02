import { sendEdit } from "@/api/score-commands";
import type { LibrarySort } from "@/api/studio-types";
import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { usePerfCommit } from "@/components/perf-profiler";
import { pickLegacyWpfDirectory } from "@/components/legacy-migration-dialog";
import { LibrarySidebar } from "@/components/library-sidebar";
import { PracticeDock } from "@/components/practice-dock";
import { RehearsalTransport } from "@/components/rehearsal-setlist";
import { StudioHeader } from "@/components/studio-header";
import { WorkspaceSettingsSlot, WorkspaceTabWorkbenchSlot } from "@/components/workspace-inline-slots";
import { WorkspaceMainStage } from "@/components/workspace-main-stage";
import { WorkspaceOverlayHost } from "@/components/workspace-overlay-host";
import { WorkspacePageControls, WorkspaceShellLayout, WorkspaceZoomControls } from "@/components/workspace-shell-layout";
import { useComposeVoicings } from "@/features/compose";
import {
  quickMoveLibraryDialogCategory,
  resolveWorkspaceVisibility,
  submitLibraryDialogEdit,
} from "@/features/library";
import { useClipboardShare } from "@/hooks/use-clipboard-share";
import { useComposePreview } from "@/hooks/use-compose-preview";
import { useDesktopBridge } from "@/hooks/use-desktop-bridge";
import { useLibraryAdmin } from "@/hooks/use-library-admin";
import { useLibraryListScroll } from "@/hooks/use-library-list-scroll";
import { useScoreIo } from "@/hooks/use-score-io";
import { useScoreMutations } from "@/hooks/use-score-mutations";
import { useScoreViewport } from "@/hooks/use-score-viewport";
import { useStartupProbes } from "@/hooks/use-startup-probes";
import { useWorkspaceComposeActions } from "@/hooks/use-workspace-compose-actions";
import { useWorkspaceCoordinator } from "@/hooks/use-workspace-coordinator";
import { useWorkspaceDrafts } from "@/hooks/use-workspace-drafts";
import { useWorkspaceNavigation } from "@/hooks/use-workspace-navigation";
import { useWorkspaceNotices } from "@/hooks/use-workspace-notices";
import { resolveResumeTabBar, useWorkspacePractice } from "@/hooks/use-workspace-practice";
import { useWorkspaceShortcuts } from "@/hooks/use-workspace-shortcuts";
import { useWorkspaceThemeAudio } from "@/hooks/use-workspace-theme-audio";
import { readRecentLibrary, rememberRecentSong, writeRecentLibrary } from "@/library-recent";
import { resolveComposeSaveStatus } from "@/lyric-draft";
import { usePlatform } from "@/platform";
import { useAndroidIncoming } from "@/platform/android";
import { useAndroidLayout } from "@/platform/android-layout";
import { useAndroidSettingsBack } from "@/platform/android-settings-page";
import { readReadingMode, saveReadingMode, type ReadingMode } from "@/reading-mode";
import { readLibrarySortPreference, saveComposeTonePreference, saveLibrarySortPreference } from "@/services/preferences";
import type { ActivationReason } from "@/services/score-activation";
import { useSession, type OpenScore } from "@/session";
import type { scoreGrooveProgression } from "@/theory-groove";
export function App() {
  const current = useSession((state) => state.current);
  const score = current?.score;
  const importFileRef = useRef<HTMLInputElement>(null);
  const legacyDbRef = useRef<HTMLInputElement>(null);
  const restoreZipRef = useRef<HTMLInputElement>(null);
  const hasLibraryEditRef = useRef<() => boolean>(() => false);
  const scoreScrollNodeRef = useRef<HTMLElement | null>(null);
  const captureScrollAnchorRef = useRef<() => void>(() => undefined);
  const flushLyricDraftRef = useRef<() => Promise<boolean>>(async () => true);
  const checkPublishedScoreRef = useRef<() => boolean>(() => true);
  const closeCompanionInspectorsRef = useRef<() => void>(() => undefined);
  const hasLyricDraftErrorRef = useRef<() => boolean>(() => false);
  const editorGeneration = useRef<number | undefined>(undefined);
  usePerfCommit("App");
  const [jumpToUpdate, setJumpToUpdate] = useState(false);
  const [openedVersion, setOpenedVersion] = useState(0);
  const [libraryVersion, setLibraryVersion] = useState(0);
  const [query, setQuery] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [backingOnly, setBackingOnly] = useState(false);
  const [category, setCategory] = useState("");
  const [librarySort, setLibrarySort] = useState<LibrarySort>(() => readLibrarySortPreference());
  const [songGroove, setSongGroove] = useState<ReturnType<typeof scoreGrooveProgression>>();
  const [practiceMixerOpen, setPracticeMixerOpen] = useState(false);
  const [practiceScroll, setPracticeScroll] = useState(false);
  const [libraryWidth, setLibraryWidth] = useState(244);
  const [recentSongs, setRecentSongs] = useState(readRecentLibrary);
  const [revealLine, setRevealLine] = useState<number>();
  const [revealTab, setRevealTab] = useState<number>();
  const [tabToolsOpen, setTabToolsOpen] = useState(false);
  const [chordToolbar, setChordToolbar] = useState<HTMLDivElement | null>(null);
  const [tabTarget, setTabTarget] = useState<number | null>(null);
  const [tabInitialBar, setTabInitialBar] = useState(0);
  const [chosenSection, setChosenSection] = useState(0);
  const [focusLine, setFocusLine] = useState<{ index: number; seq: number }>();
  const [pickedChord, setPickedChord] = useState("");
  const [lyricTool, setLyricTool] = useState(false);
  const [stamp, setStamp] = useState(false);
  const [lineArrangement, setLineArrangement] = useState<{ panel: "insert" | "stack" | "order"; line: number; seq: number }>();
  const [inspectChord, setInspectChord] = useState<string>();
  const [practiceScrollSpeed, setPracticeScrollSpeed] = useState(38);
  const [a4, setA4] = useState(false);
  const [paperViewportWidth, setPaperViewportWidth] = useState(0);

  const platform = usePlatform();
  const androidLayout = useAndroidLayout();
  const phoneNav = androidLayout === "phone";
  const mobileTask = phoneNav || androidLayout === "short";
  const singlePane = androidLayout !== undefined && androidLayout !== "expanded";
  const [readingMode, setReadingModeState] = useState<ReadingMode>(() => readReadingMode(mobileTask ? "reflow" : "original"));
  const tabSection = Math.min(chosenSection, Math.max(0, (score?.TabSections.length ?? 0) - 1));

  const { status, setStatus, transientNotice, clearNonErrorNotice, message } = useWorkspaceNotices(hasLyricDraftErrorRef);
  const coordinator = useWorkspaceCoordinator(message);
  const { busy, busyRef, resourceCoordinator, perform, runExclusive, runScoped, activationPortsRef, scoreActivation, isSwitchingScore } = coordinator;

  const navState = useWorkspaceNavigation({
    singlePane, hasCurrentScore: Boolean(current), libraryWidth,
    scoreScrollRef: scoreScrollNodeRef, captureScrollAnchorRef, flushLyricDraftRef,
    checkPublishedScoreRef, closeCompanionInspectorsRef, setSongGroove,
    setPracticeScroll, setPracticeMixerOpen, clearNonErrorNotice,
  });
  const { mode, switchMode, drawer, setDrawer, setDrawerBusy, toggleDrawer, closeSideDrawers, setPaperTabDelete, setShareInitialTab, menu, setMenu, composeTab, setComposeTab, commandOpen, setCommandOpen, shortcutsOpen, setShortcutsOpen, transposeOpen, setTransposeOpen, addingChord, setAddingChord, editingPaletteChord, setEditingPaletteChord, arrangeCurrentSong, setArrangeCurrentSong, fretboardSolo, setFretboardSolo, inspectorHost, setInspectorHost, setInspectorCount, sidebarOpen, setSidebarOpen, setSidebarOpenManual, notifyScoreActivated, notifyScoreCleared, notifySidebarResizedByUser } = navState;

  const visibility = resolveWorkspaceVisibility({
    mode, mobileTask, androidPractice: platform.androidPractice, drawer, tabTarget,
    hasCurrent: Boolean(current), practiceFullscreen: false,
  });
  useAndroidSettingsBack(visibility.androidSettingsOpen, () => {
    if (!busy) setDrawer((prev) => prev === "settings" ? "none" : prev);
  }, busy);
  useEffect(() => { writeRecentLibrary(recentSongs); }, [recentSongs]);

  const themeAudio = useWorkspaceThemeAudio({ currentId: current?.id, mode, androidPractice: platform.androidPractice, message });
  const { clipboardShare, setClipboardShare } = useClipboardShare({ androidPractice: platform.androidPractice, busyRef, drawer, commandOpen });
  const voicings = useComposeVoicings({ score, mode, libraryVersion, readingMode, paperViewportWidth, a4, message });
  const drafts = useWorkspaceDrafts({
    busyRef, hasLibraryEditRef, tabSection, practicePrimaryMode: themeAudio.practicePrimaryMode,
    switchMode, setChosenSection, setRevealTab, setTabTarget, setTabInitialBar, message,
  });
  hasLyricDraftErrorRef.current = () => Boolean(drafts.lyricDraftRef.current?.error);
  flushLyricDraftRef.current = drafts.flushLyricDraft;
  checkPublishedScoreRef.current = drafts.checkPublishedScore;

  const clearRevealLine = useCallback(() => setRevealLine(undefined), []);
  const clearRevealTab = useCallback(() => setRevealTab(undefined), []);
  const refreshLibrary = useCallback(() => setLibraryVersion((v) => v + 1), []);
  const resizeLibrary = useCallback((width: number) => { setLibraryWidth(Math.max(170, Math.min(420, width))); notifySidebarResizedByUser(); }, [notifySidebarResizedByUser]);
  const handleLibrarySortChange = useCallback((next: LibrarySort) => { setLibrarySort(next); saveLibrarySortPreference(next); }, []);
  const clearAllSongFilters = useCallback(() => { setQuery(""); setFavoritesOnly(false); setBackingOnly(false); setCategory(""); }, []);

  const { mutate, mutateState, history, historyLabels, saveScoreHeader, savePracticeSettings } = useScoreMutations({
    busyRef, isSwitching: scoreActivation.isSwitching, perform, runScoped, message, refreshLibrary,
  });
  const viewport = useScoreViewport({
    mode, compactAndroid: mobileTask, scoreId: current?.id, hasScore: current !== null,
    layout: voicings.layout, a4, setA4, onViewportWidthChange: setPaperViewportWidth,
    tabTarget, revealLine, clearRevealLine, revealTab, clearRevealTab,
    practiceScroll, setPracticeScroll, practiceScrollSpeed, message,
  });
  captureScrollAnchorRef.current = viewport.captureScrollAnchor;
  const resetViewportZoom = viewport.resetZoom;
  const handleReadingModeChange = useCallback((next: ReadingMode) => {
    captureScrollAnchorRef.current();
    setReadingModeState(next);
    saveReadingMode(next);
    if (next === "reflow") setA4(false);
    resetViewportZoom();
  }, [resetViewportZoom]);

  useLayoutEffect(() => {
    if (mode === "practice" || mode === "drill" || mode === "theory") {
      viewport.scoreScroll.current?.focus({ preventScroll: true });
    }
  }, [mode, viewport.scoreScroll]);

  const setViewportPage = viewport.setPage;
  const resetPracticeReturnState = drafts.resetPracticeReturnState;
  const resetTransientScoreUi = useCallback(() => {
    setChosenSection(0); setComposeTab("none"); setPracticeScroll(false); setViewportPage(0);
    setRevealTab(undefined); setTabTarget(null); setTabInitialBar(0); resetPracticeReturnState();
    setFocusLine(undefined); setLineArrangement(undefined); setLyricTool(false); setStamp(false);
    setPickedChord(""); setOpenedVersion((v) => v + 1);
  }, [resetPracticeReturnState, setComposeTab, setViewportPage]);

  const applyOpenedUi = useCallback((opened: OpenScore, { reason, recordRecent }: { reason: ActivationReason; recordRecent: boolean }) => {
    resetTransientScoreUi();
    clearNonErrorNotice();
    setDrawer((prev) => (prev === "settings" ? "none" : prev));
    if (recordRecent) setRecentSongs((items) => rememberRecentSong(items, opened.id, opened.score.Title));
    const willSwitchToCompose = reason !== "startup" && (mode === "drill" || mode === "theory");
    if (willSwitchToCompose) switchMode("compose");
    notifyScoreActivated(willSwitchToCompose ? "compose" : mode);
  }, [clearNonErrorNotice, mode, notifyScoreActivated, resetTransientScoreUi, setDrawer, switchMode]);

  activationPortsRef.current = {
    beforeSwitch: (ctx) => drafts.prepareSongSwitch(ctx.reason),
    onCommitted: applyOpenedUi,
    onCleared: () => { resetTransientScoreUi(); notifyScoreCleared(); },
    onRefreshLibrary: refreshLibrary,
    message,
  };

  const scoreIo = useScoreIo({
    busyRef, beforeImport: drafts.prepareSongSwitch, checkPublishedScore: drafts.checkPublishedScore,
    current, printLayout: voicings.printLayout, diagramsPending: voicings.diagramsPending,
    perform, runExclusive, scoreActivation,
    onOpenGpPractice: () => { switchMode("compose"); setRevealTab(0); setTabTarget(0); },
    onOpenPracticePack: platform.androidPractice ? () => { switchMode("practice"); } : undefined,
    refreshLibrary, setMenu, setQuery, setFavoritesOnly, setCategory, setOpenedVersion, message,
  });
  useAndroidIncoming(platform.androidPractice, busy, scoreIo.acceptAndroidPack);

  const libraryAdmin = useLibraryAdmin({
    mode, currentId: current?.id, busy, busyRef, drawer, libraryVersion, query, favoritesOnly, backingOnly,
    category, sort: librarySort, setQuery, setFavoritesOnly, setBackingOnly, setCategory, setDrawer,
    setOpenedVersion, setRecentSongs, perform, runExclusive, runScoped, mutate, scoreActivation,
    backingBinding: scoreIo.backingBinding, prepareLibraryRestore: drafts.prepareLibraryRestore,
    recheckRestoreDrafts: drafts.recheckRestoreDrafts, discardArrangementDraft: drafts.discardArrangementDraft,
    onCreatedBlankScore: useCallback(() => { switchMode("compose"); if (singlePane) setSidebarOpen(false); }, [setSidebarOpen, singlePane, switchMode]),
    flushLyricDraft: drafts.flushLyricDraft, checkPublishedScore: drafts.checkPublishedScore,
    refreshLibrary, exportFile: scoreIo.exportFile,
    composeTone: themeAudio.composeTone, onChangeGuitarTone: themeAudio.changeGuitarTone, message,
  });
  hasLibraryEditRef.current = libraryAdmin.hasLibraryEdit;

  const startupProbes = useStartupProbes({
    legacyWpf: platform.legacyWpf, desktopUpdates: platform.desktopUpdates, libraryCount: libraryAdmin.libraryCount,
    resetStartupRestore: scoreActivation.resetStartupRestore, setAutoTabClick: themeAudio.setAutoTabClick,
    setStatus, perform, refreshLibrary, message,
  });
  const preview = useComposePreview({
    current, mode, tabTarget, tabSection, autoTabClick: themeAudio.autoTabClick, composeTone: themeAudio.composeTone,
    setChosenSection, updatePracticeTabCursor: drafts.updatePracticeTabCursor, message, perform,
  });
  const composeActions = useWorkspaceComposeActions({
    current, mutate, perform, lyricDraftRef: drafts.lyricDraftRef, previewedTab: preview.previewedTab,
    clearPaperTabPreview: preview.clearPaperTabPreview, paperTabDelete: navState.paperTabDelete, setPaperTabDelete,
    setTabInitialBar, setTabTarget, setRevealTab, setLibraryCustomChords: voicings.setLibraryCustomChords,
    setPickedChord, setLyricTool, message,
  });
  const practice = useWorkspacePractice({
    mode, current, score, libraryVersion, nav: libraryAdmin.songNavigation, query, favoritesOnly, backingOnly, category,
    practicePrimaryMode: themeAudio.practicePrimaryMode, setPracticeScroll, scoreScrollRef: viewport.scoreScroll,
    paged: viewport.paged, pageIndex: viewport.pageIndex, layout: voicings.layout, turnScorePage: viewport.turnScorePage,
    tabSection, previewedTab: preview.previewedTab, practiceTabCursorRef: drafts.practiceTabCursorRef,
    startPaperTabPreview: preview.startPaperTabPreview, togglePaperTabPause: preview.togglePaperTabPause,
    openLibraryScore: libraryAdmin.openLibraryScore, message,
  });
  closeCompanionInspectorsRef.current = () => {
    setAddingChord(false); setEditingPaletteChord(undefined); practice.rehearsal.setOpen(false);
    if (libraryAdmin.libraryEdit?.kind === "lyrics") libraryAdmin.setLibraryEdit(undefined);
  };

  const bridge = useDesktopBridge({
    mode, busy, busyRef, resourceCoordinator, libraryEditOpen: Boolean(libraryAdmin.libraryEdit),
    hasLibraryEdit: libraryAdmin.hasLibraryEdit, setDrawer, setMenu, setComposeTone: themeAudio.changeGuitarTone,
    setAutoTabClick: themeAudio.setAutoTabClick, switchMode, flushComposeDraft: drafts.flushLyricDraft,
    perform, scoreActivation, scoreImport: scoreIo.scoreImport,
    onTrayCheckUpdate: useCallback(() => { setDrawer("settings"); setJumpToUpdate(true); }, [setDrawer]), message,
  });

  useWorkspaceShortcuts({
    mode, busyRef, macosShell: platform.macosShell, current, drawer, menu, composeTab, practiceMixerOpen,
    lyricTool, stamp, canPracticeFullscreen: bridge.canPracticeFullscreen, practiceFullscreen: bridge.practiceFullscreen,
    changePracticeFullscreen: bridge.changePracticeFullscreen, previewedTab: preview.previewedTab, tabSection,
    scoreScroll: viewport.scoreScroll, setDrawer, setMenu, setComposeTab, setPracticeMixerOpen, setLyricTool, setStamp,
    setCommandOpen, setSidebarOpen: setSidebarOpenManual, setPracticeScroll, switchMode,
    adjustZoom: viewport.adjustZoom, resetZoom: viewport.resetZoom, saveCurrentScore: composeActions.saveCurrentScore,
    history, togglePaperTabPreview: preview.togglePaperTabPause, stopPaperTabPreview: preview.stopPaperTabPreview,
    onPracticePrimaryAction: practice.handlePracticePrimaryAction,
    onMacOpenFile: useCallback(() => importFileRef.current?.click(), []),
    onStepSong: practice.stepSong, onEditFromPractice: drafts.editFromPractice,
    onTurnPracticePage: viewport.paged && voicings.layout && voicings.layout.pages.length > 1 ? practice.turnPracticePage : undefined,
    onOpenShortcuts: useCallback(() => setShortcutsOpen((openState) => !openState), [setShortcutsOpen]),
  });

  const { libraryResults, onScrollTopChange } = useLibraryListScroll({
    query, favoritesOnly, backingOnly, category, librarySort, currentId: current?.id,
    openedVersion, rows: libraryAdmin.rows, sidebarOpen, practiceFullscreen: bridge.practiceFullscreen, mode,
  });

  useEffect(() => {
    if (busy || current || !libraryAdmin.rows.length) return;
    const candidates = [recentSongs[0]?.id, libraryAdmin.rows[0].id].filter((id): id is string => Boolean(id));
    void scoreActivation.restoreStartup(candidates, {
      onInvalidCandidate: (id) => setRecentSongs((items) => items.filter((item) => item.id !== id)),
    });
  }, [busy, current, libraryAdmin.rows, recentSongs, scoreActivation]);

  const shellVisibility = resolveWorkspaceVisibility({
    mode, mobileTask, androidPractice: platform.androidPractice, drawer, tabTarget,
    hasCurrent: Boolean(current), practiceFullscreen: bridge.practiceFullscreen,
  });
  const welcomeResumeSong = useMemo(() => {
    if (recentSongs[0]) {
      const matched = libraryAdmin.rows.find((row) => row.id === recentSongs[0].id);
      return { id: recentSongs[0].id, title: matched?.title || recentSongs[0].title };
    }
    const first = libraryAdmin.rows[0];
    return first ? { id: first.id, title: first.title } : null;
  }, [libraryAdmin.rows, recentSongs]);

  const pageControls = mode === "practice" && viewport.paged && voicings.layout && voicings.layout.pages.length > 1
    ? <WorkspacePageControls pageIndex={viewport.pageIndex} pageCount={voicings.layout.pages.length} onTurnPage={viewport.turnScorePage} />
    : undefined;
  const zoomControls = (
    <WorkspaceZoomControls
      activeZoom={viewport.activeZoom} minComposeZoom={viewport.minComposeZoom} maxZoom={viewport.maxZoom}
      isFitZoom={mode === "compose" ? viewport.composeZoom === undefined : viewport.practiceZoom === undefined}
      onAdjustZoom={viewport.adjustZoom} onResetZoom={viewport.resetZoom}
    />
  );
  const settingsContent = (
    <WorkspaceSettingsSlot
      inlineAndroid={shellVisibility.androidSettingsOpen} busy={busy} current={current}
      themeMode={themeAudio.themeMode} setThemeMode={themeAudio.setThemeMode}
      defaultTone={themeAudio.composeTone} setDefaultTone={themeAudio.changeGuitarTone}
      onOpenShortcuts={() => { setDrawer("none"); setShortcutsOpen(true); }}
      libraryLocation={libraryAdmin.libraryLocation} snapshots={libraryAdmin.snapshots}
      selectedSnapshot={libraryAdmin.selectedSnapshot} setSelectedSnapshot={libraryAdmin.setSelectedSnapshot}
      jumpToUpdate={jumpToUpdate} onJumpedToUpdate={() => setJumpToUpdate(false)}
      latestRelease={startupProbes.latestRelease} onReleaseInfo={startupProbes.setLatestRelease}
      autoTabClick={themeAudio.autoTabClick} setAutoTabClick={themeAudio.setAutoTabClick}
      studioTone={libraryAdmin.studioTone} setStudioTone={libraryAdmin.setStudioTone}
      toneSources={libraryAdmin.toneSources} desktopTray={bridge.desktopTray} setDesktopTray={bridge.setDesktopTray}
      withDesktopSave={bridge.withDesktopSave} perform={perform} message={message}
      scheduleLibraryDirectory={libraryAdmin.scheduleLibraryDirectory} cleanupUnusedAudio={libraryAdmin.cleanupUnusedAudio}
      exportLibraryBackup={libraryAdmin.exportLibraryBackup}
      triggerRestoreZip={() => platform.androidPractice ? restoreZipRef.current?.click() : libraryAdmin.pickDesktopLibraryBackup()}
      createManualSnapshot={libraryAdmin.createManualSnapshot} restoreSelectedSnapshot={libraryAdmin.restoreSelectedSnapshot}
      restoreRefreshFailures={libraryAdmin.restoreRefreshFailures} onRetryFailedRestoreRefreshes={libraryAdmin.retryFailedRestoreRefreshes}
      uncertainRestoreError={libraryAdmin.uncertainRestoreError} onReconcileUncertainRestore={libraryAdmin.reconcileUncertainRestore}
      importLegacyBacking={libraryAdmin.importLegacyBacking}
      onMigrateLegacyDirectory={() => void pickLegacyWpfDirectory().then((dir) => { if (dir) { setDrawer("none"); startupProbes.runLegacyDirectoryMigration(dir); } })}
      changeSoundFont={libraryAdmin.changeSoundFont}
      onOpenToneStudio={() => { setPracticeMixerOpen(false); setDrawer("tone"); }}
    />
  );
  const tabWorkbenchNode = tabTarget !== null && current ? (
    <WorkspaceTabWorkbenchSlot
      openedVersion={openedVersion} tabTarget={tabTarget} tabInitialBar={tabInitialBar} mobileTask={mobileTask}
      returnToPractice={drafts.returnToPracticeRef.current} composeTone={themeAudio.composeTone}
      onToneChange={themeAudio.changeGuitarTone} mode={mode} status={status} current={current} busy={busy}
      autoTabClick={themeAudio.autoTabClick} editorGeneration={editorGeneration} tabSyncHintShownRef={drafts.tabSyncHintShownRef}
      moveHistory={history} close={drafts.closeTabWorkbench} perform={perform} mutateState={mutateState} message={message}
    />
  ) : null;
  const libraryDialogPorts = { currentId: current?.id, mutate, runScoped, sendEdit, refreshLibrary, message };
  const nextRehearsalTitle = practice.rehearsal.active && practice.rehearsal.neighbors.next
    ? practice.rehearsal.titles.get(practice.rehearsal.neighbors.next)?.trim() || "未命名曲谱"
    : undefined;

  return (
    <WorkspaceShellLayout
      mode={mode} busy={busy} current={current} status={status} transientNotice={transientNotice}
      androidLayout={androidLayout} androidPractice={platform.androidPractice} phoneNav={phoneNav} mobileTask={mobileTask}
      androidSettingsOpen={shellVisibility.androidSettingsOpen} desktopSettingsOpen={shellVisibility.desktopSettingsOpen}
      inlineTabEditorOpen={shellVisibility.inlineTabEditorOpen} fullCanvasInlineOpen={shellVisibility.fullCanvasInlineOpen}
      showLeftRail={shellVisibility.showLeftRail} sidebarOpen={sidebarOpen} practiceFullscreen={bridge.practiceFullscreen}
      latestUpdateVersion={startupProbes.latestRelease?.hasUpdate ? startupProbes.latestRelease.latestVersion : undefined}
      inspectorHost={inspectorHost} setInspectorHost={setInspectorHost} setInspectorCount={setInspectorCount}
      importFileRef={importFileRef} legacyDbRef={legacyDbRef} soundFontPickerRef={libraryAdmin.soundFontPicker} restoreZipRef={restoreZipRef}
      onImportScoreFile={scoreIo.importScore} onImportBackupFile={scoreIo.importBackup}
      onAcceptSoundFontUpload={libraryAdmin.acceptSoundFontUpload} onRestoreLibraryBackup={libraryAdmin.restoreLibraryBackup}
      onDropScoreFile={scoreIo.importFile}
      onMainRef={(node) => { viewport.scoreScroll.current = node; scoreScrollNodeRef.current = node; }}
      onRestorePracticeFocus={() => viewport.scoreScroll.current?.focus({ preventScroll: true })}
      onSwitchMode={switchMode} onToggleSettings={() => toggleDrawer("settings")}
      onCloseSettings={() => { if (!busy) setDrawer("none"); }} onOpenShortcuts={() => setShortcutsOpen(true)}
      guitarPro={scoreIo.guitarPro}
      onImportGuitarProTrack={(gp, idx) => void scoreIo.importGuitarProTrack(gp, idx)}
      onCancelGuitarPro={() => { scoreIo.setGuitarPro(undefined); message("已取消 Guitar Pro 导入。"); }}
      focusLineIndex={focusLine?.index} previewedTab={preview.previewedTab} practiceTabCursor={drafts.practiceTabCursor}
      practiceScroll={practiceScroll} lyricDraftError={Boolean(drafts.lyricDraftStatus?.error)}
      nextRehearsalTitle={nextRehearsalTitle} pageControls={pageControls} zoomControls={zoomControls}
      settingsContent={settingsContent} tabWorkbench={tabWorkbenchNode}
      header={
        <StudioHeader
          mode={mode} practiceFullscreen={bridge.practiceFullscreen} hiddenForSettings={shellVisibility.androidSettingsOpen}
          compactAndroid={singlePane} sidebarOpen={sidebarOpen} setSidebarOpen={setSidebarOpenManual}
          libraryCount={libraryAdmin.libraryCount} current={current} busy={busy} menu={menu} setMenu={setMenu}
          drawer={drawer} isDark={themeAudio.isDark} toggleTheme={themeAudio.toggleTheme} toggleDrawer={toggleDrawer}
          onOpenCommandPalette={() => setCommandOpen(true)} onTriggerImportFile={() => importFileRef.current?.click()}
          onTriggerLegacyDb={() => legacyDbRef.current?.click()}
          onOpenAiImport={() => { setFretboardSolo(undefined); setArrangeCurrentSong(false); toggleDrawer("ai"); }}
          onCreateBlank={libraryAdmin.createBlankScore} onHistory={(action) => void history(action)}
          undoLabel={historyLabels.undo.at(-1)} redoLabel={historyLabels.redo.at(-1)}
          saveStatus={resolveComposeSaveStatus({ busy, draft: drafts.lyricDraftStatus })}
          onSaveCurrent={composeActions.saveCurrentScore} perform={perform} layout={voicings.layout}
          printLayout={voicings.printLayout} diagramsPending={voicings.diagramsPending}
          onExportFile={(ext) => scoreIo.exportFile(ext)} canStepSong={practice.canStepSong}
          onStepSong={practice.stepSong} songScope={practice.songScope} onClearSongFilters={clearAllSongFilters}
          onOpenRehearsalSetlist={() => { closeSideDrawers(); practice.rehearsal.setOpen(true); }}
        />
      }
      sidebar={
        <LibrarySidebar
          mode={mode} busy={busy} currentId={current?.id} width={libraryWidth} onResize={resizeLibrary}
          query={query} onQueryChange={setQuery} favoritesOnly={favoritesOnly}
          onToggleFavorites={() => setFavoritesOnly((v) => !v)}
          backingOnly={backingOnly} onToggleBackingOnly={() => setBackingOnly((v) => !v)}
          sort={librarySort} onSortChange={handleLibrarySortChange}
          onResetFilters={() => { setFavoritesOnly(false); setBackingOnly(false); setCategory(""); }}
          category={category} onSelectCategory={(item) => setCategory((c) => c === item ? "" : item)}
          categoryCounts={libraryAdmin.categoryCounts} libraryCount={libraryAdmin.libraryCount}
          favoriteCount={libraryAdmin.favoriteCount} backingCount={libraryAdmin.backingCount}
          catalogReady={libraryAdmin.catalogReady} catalogError={libraryAdmin.catalogError}
          onRetryCatalog={libraryAdmin.retryCatalog} rows={libraryAdmin.rows} recentSongs={recentSongs}
          libraryResultsRef={libraryResults} onScrollTopChange={onScrollTopChange}
          onOpenScore={(id) => void libraryAdmin.openLibraryScore(id).then((opened) => { if (opened && singlePane) setSidebarOpen(false); })}
          onCreateBlank={libraryAdmin.createBlankScore}
          onLibraryAction={(id, action) => void libraryAdmin.libraryAction(id, action)}
          onToggleCurrentFavorite={() => void mutate("set_score_favorite", { favorite: !score?.Favorite }, score?.Favorite ? "已取消收藏。" : "已收藏曲谱。")}
          onChangeCategory={libraryAdmin.changeLibraryCategory} onOpenNewCategory={() => libraryAdmin.setNewCategory("")}
          onAllowDrop={libraryAdmin.allowLibraryDrop} onDropSong={libraryAdmin.placeLibrarySong}
        />
      }
      mainContent={
        <WorkspaceMainStage
          mode={mode} mobileTask={mobileTask} current={current} busy={busy} status={status} openedVersion={openedVersion}
          composeTone={themeAudio.composeTone}
          onChangeStandaloneTone={(next) => { themeAudio.setComposeTone(next); saveComposeTonePreference(next); }}
          onChangeSongTone={themeAudio.changeGuitarTone} songGroove={songGroove} setSongGroove={setSongGroove}
          inspectChord={inspectChord} onOpenTuner={() => toggleDrawer("tuner")}
          onOpenToneStudio={() => setDrawer("tone")}
          onOpenAiSoloFromFretboard={(context) => { setArrangeCurrentSong(false); setFretboardSolo(context); setDrawer("ai"); }}
          onOpenAiSoloForSong={() => { setFretboardSolo(undefined); setArrangeCurrentSong(true); setDrawer("ai"); }}
          onOpenAiImport={() => { setFretboardSolo(undefined); setArrangeCurrentSong(false); setDrawer("ai"); }}
          onOpenHarmony={() => toggleDrawer("harmony")} onOpenTranspose={() => setTransposeOpen(true)}
          onOpenBulkLyrics={() => { closeSideDrawers(); if (current) void libraryAdmin.libraryAction(current.id, "lyrics"); }}
          onCompactSongLyrics={libraryAdmin.compactSongLyrics} transferDeckToScore={scoreIo.transferDeckToScore}
          importScoreObject={scoreIo.importScoreObject} switchMode={switchMode} categories={libraryAdmin.categories}
          libraryCount={libraryAdmin.libraryCount} filteredRowCount={libraryAdmin.rows.length}
          hasLibraryFilters={Boolean(query.trim() || favoritesOnly || backingOnly || category)}
          sidebarOpen={sidebarOpen} catalogReady={libraryAdmin.catalogReady} catalogError={libraryAdmin.catalogError}
          isSwitchingScore={isSwitchingScore} welcomeResumeSong={welcomeResumeSong}
          onImportExample={scoreIo.importFile} onImportFileClick={() => importFileRef.current?.click()} onCreateBlank={libraryAdmin.createBlankScore}
          onOpenLibrary={() => { setSidebarOpenManual(true); requestAnimationFrame(() => document.getElementById("library-query")?.focus()); }}
          onResumeSong={(id) => void libraryAdmin.openLibraryScore(id, "library")} onClearFilters={clearAllSongFilters}
          onRetryCatalog={libraryAdmin.retryCatalog} onOpenSettings={() => toggleDrawer("settings")}
          tabSection={tabSection} setChosenSection={setChosenSection} composeTab={composeTab} setComposeTab={setComposeTab}
          tabToolsOpen={tabToolsOpen} setTabToolsOpen={setTabToolsOpen} lineArrangement={lineArrangement}
          setLineArrangement={setLineArrangement} focusLine={focusLine} setFocusLine={setFocusLine}
          setRevealLine={setRevealLine} setRevealTab={setRevealTab} tabTarget={tabTarget}
          setTabTarget={(next) => {
            setTabTarget((prev) => {
              const resolved = typeof next === "function" ? next(prev) : next;
              if (typeof resolved === "number") setTabInitialBar(0);
              return resolved;
            });
          }}
          openTabEditorAt={drafts.openTabEditorAt} stamp={stamp} setStamp={setStamp} lyricTool={lyricTool}
          setLyricTool={setLyricTool} pickedChord={pickedChord} setPickedChord={setPickedChord}
          paletteLabel={voicings.paletteLabel} customKey={voicings.customKey} palette={voicings.palette}
          allCustomChords={voicings.allCustomChords} activeVoicings={voicings.activeVoicings}
          setEditingPaletteChord={(next) => {
            setEditingPaletteChord((prev) => {
              const resolved = typeof next === "function" ? next(prev) : next;
              if (resolved) closeSideDrawers();
              return resolved;
            });
          }}
          setAddingChord={(next) => setAddingChord((prev) => { const resolved = typeof next === "function" ? next(prev) : next; if (resolved) closeSideDrawers(); return resolved; })}
          onRemoveCustomChord={composeActions.removeCustomChord} onSaveFingeringSuggestion={composeActions.saveFingeringSuggestion}
          columnMode={voicings.columnMode} chordDisplay={voicings.chordDisplay} overview={voicings.overview}
          onOptimizeVoicings={composeActions.optimizeComposeVoicings} chordToolbar={chordToolbar} setChordToolbar={setChordToolbar}
          previewedTab={preview.previewedTab} practiceTabActive={practice.practiceTransport.kind === "tab"}
          clearPaperTabPreview={preview.clearPaperTabPreview} onSyncPaperTabPaused={preview.syncPaperTabPaused}
          onTabPositionChange={preview.handleTabPositionChange} onSeekPaperTabBar={preview.seekPaperTabBar}
          onInsertTabSection={composeActions.insertTabSection} onTogglePaperTabPreview={preview.togglePaperTabPreview}
          onRemovePaperTab={composeActions.removePaperTab} onSaveHeader={saveScoreHeader}
          onLyricDraftChange={drafts.handleLyricDraftChange} onArrangementDraftChange={drafts.handleArrangementDraftChange}
          layout={voicings.layout} printFitsPng={voicings.printLayout?.fitsPng} readingMode={readingMode}
          onChangeReadingMode={handleReadingModeChange} paged={viewport.paged} a4={viewport.a4} setA4={viewport.setA4}
          pageIndex={viewport.pageIndex} setPage={viewport.setPage} onTurnScorePage={viewport.turnScorePage}
          activeZoom={viewport.activeZoom} paperViewport={viewport.paperViewport} canvas={viewport.canvas}
          practiceScroll={practiceScroll} mutate={mutate} message={message}
        />
      }
      practiceDock={shellVisibility.showPracticeDock ? (
        <PracticeDock
          compactAndroid={mobileTask}
          rehearsalControls={<RehearsalTransport setlist={practice.rehearsal} currentId={current?.id} busy={busy} step={practice.stepSong} />}
          zoomControls={mobileTask ? zoomControls : undefined} pageControls={mobileTask ? pageControls : undefined}
          tabSection={tabSection} selectSection={setChosenSection}
          previewing={preview.previewedTab?.id === current?.id && !!preview.previewedTab}
          previewPaused={preview.previewedTab?.id === current?.id && Boolean(preview.previewedTab?.paused)}
          tabPreparing={preview.tabPreviewPreparing}
          toggleTab={() => {
            if (preview.previewedTab?.id === current?.id && preview.previewedTab) void preview.togglePaperTabPause(preview.previewedTab.section);
            else void preview.startPaperTabPreview(tabSection, resolveResumeTabBar(drafts.practiceTabCursorRef.current, current, tabSection, preview.previewedTab));
          }}
          stopTab={() => { drafts.updatePracticeTabCursor(null); void preview.stopPaperTabPreview(); }}
          current={current} rows={libraryAdmin.rows} busy={busy} openedVersion={openedVersion}
          composeTone={themeAudio.composeTone} onToneChange={themeAudio.changeGuitarTone}
          autoTabClick={themeAudio.autoTabClick} practicePrimaryMode={themeAudio.practicePrimaryMode}
          setPracticePrimaryMode={themeAudio.setPracticePrimaryMode}
          onTogglePrimaryScroll={practice.togglePrimaryPracticeScroll} practiceScroll={practiceScroll}
          setPracticeScroll={setPracticeScroll} practiceScrollSpeed={practiceScrollSpeed}
          setPracticeScrollSpeed={setPracticeScrollSpeed} practiceMixerOpen={practiceMixerOpen}
          setPracticeMixerOpen={setPracticeMixerOpen} canPracticeFullscreen={bridge.canPracticeFullscreen}
          practiceFullscreen={bridge.practiceFullscreen} onChangeFullscreen={bridge.changePracticeFullscreen}
          readingMode={readingMode} onChangeReadingMode={handleReadingModeChange}
          onOpenTuner={() => toggleDrawer("tuner")} onOpenToneStudio={() => { setPracticeMixerOpen(false); setDrawer("tone"); }} onSyncScoreBpm={(bpm) => void saveScoreHeader({ kind: "bpm", value: bpm })}
          onOpenShortcuts={() => setShortcutsOpen(true)} onEditFromPractice={drafts.editFromPractice}
          onPrepareAttachBacking={scoreIo.prepareAttachBacking} onAttachBacking={scoreIo.attachBacking}
          onDetachBacking={scoreIo.detachBacking} onExportPack={() => scoreIo.exportFile("xianpu.zip")}
          onExitPractice={() => switchMode("compose")} savePracticeSettings={savePracticeSettings} message={message}
        />
      ) : null}
      overlays={
        <WorkspaceOverlayHost
          mode={mode} mobileTask={mobileTask} androidPractice={platform.androidPractice} isDark={themeAudio.isDark}
          busy={busy} status={status} current={current} openedVersion={openedVersion} composeTone={themeAudio.composeTone}
          paletteLabel={voicings.paletteLabel} customKey={voicings.customKey} rehearsal={practice.rehearsal}
          rows={libraryAdmin.rows} categories={libraryAdmin.categories} categoryCounts={libraryAdmin.categoryCounts}
          newCategory={libraryAdmin.newCategory} setNewCategory={libraryAdmin.setNewCategory}
          onCreateCategory={(label) => void perform(async () => {
            await invoke("create_library_category", { label }); refreshLibrary();
            libraryAdmin.setNewCategory(undefined); message(`已新建分类「${label}」。`);
          })}
          libraryDelete={libraryAdmin.libraryDelete} setLibraryDelete={libraryAdmin.setLibraryDelete}
          onConfirmDeleteSong={(id) => void libraryAdmin.libraryAction(id, "delete", true)}
          libraryEdit={libraryAdmin.libraryEdit} setLibraryEdit={libraryAdmin.setLibraryEdit}
          onSubmitLibraryEdit={(edit) => submitLibraryDialogEdit(edit, libraryDialogPorts)}
          onQuickMoveLibraryCategory={(edit, item, value) => quickMoveLibraryDialogCategory(edit, item, value, libraryDialogPorts)}
          transposeOpen={transposeOpen} onCloseTranspose={() => setTransposeOpen(false)}
          addingChord={addingChord} editingPaletteChord={editingPaletteChord}
          onClosePaletteChord={() => { setAddingChord(false); setEditingPaletteChord(undefined); }}
          onSavePaletteChord={composeActions.savePaletteChord}
          legacyPrompt={startupProbes.legacyPrompt} onMigrateLegacyDir={startupProbes.runLegacyDirectoryMigration}
          onPickOtherLegacyDir={() => void pickLegacyWpfDirectory().then((dir) => { if (dir) startupProbes.runLegacyDirectoryMigration(dir); })}
          onDismissLegacyPrompt={() => { localStorage.setItem("stringnote.legacyMigrationDismissed", "dismissed"); startupProbes.setLegacyPrompt(null); }}
          paperTabDelete={navState.paperTabDelete} onClosePaperTabDelete={() => setPaperTabDelete(null)}
          onConfirmPaperTabDelete={composeActions.confirmRemovePaperTab}
          clipboardShare={clipboardShare} onCloseClipboardShare={() => setClipboardShare(null)}
          onImportClipboardShare={async () => {
            if (!clipboardShare) return;
            const target = clipboardShare.score;
            await scoreIo.importScoreObject(target, {
              successMessage: `已从剪贴板导入曲谱《${target.Title?.trim() || "未命名曲谱"}》。`,
              onCommitted: () => { switchMode("compose"); setClipboardShare(null); },
              onSavedNotActivated: () => setClipboardShare(null),
            });
          }}
          tabWorkbenchNode={tabWorkbenchNode} showDrawerDialog={shellVisibility.showDrawerDialog}
          drawer={drawer} drawerBusy={navState.drawerBusy} shareInitialTab={navState.shareInitialTab}
          arrangeCurrentSong={arrangeCurrentSong} fretboardSolo={fretboardSolo} settingsContent={settingsContent}
          setDrawer={setDrawer} setDrawerBusy={setDrawerBusy} setInspectChord={setInspectChord}
          setRevealTab={setRevealTab} switchMode={switchMode} mutate={mutate} flushLyricDraft={drafts.flushLyricDraft}
          importScoreObject={scoreIo.importScoreObject} refreshLibrary={refreshLibrary}
          onImportFile={scoreIo.importFile} onExportScore={() => scoreIo.exportFile("xianpu.json")}
          commandOpen={commandOpen} onCloseCommand={() => setCommandOpen(false)}
          onSelectSongFromCommand={(id) => libraryAdmin.openLibraryScore(id, "command")}
          onCommandAction={(action) => {
            if (action === "theme") themeAudio.toggleTheme();
            else if (action === "new") libraryAdmin.createBlankScore();
            else if (action === "shortcuts") setShortcutsOpen(true);
            else if (action === "harmony" && mode !== "compose" && mode !== "practice") { switchMode("compose"); setDrawer("harmony"); }
            else toggleDrawer(action);
          }}
          shortcutsOpen={shortcutsOpen} onCloseShortcuts={() => setShortcutsOpen(false)}
          onOpenSongFromRehearsal={(id) => libraryAdmin.openLibraryScore(id, "rehearsal")}
          onOpenLanShare={() => { if (!drafts.checkPublishedScore()) return; setShareInitialTab("lan"); setDrawer("share"); }}
          onAppliedToneCategory={themeAudio.changeGuitarTone}
          message={message}
        />
      }
    />
  );
}
