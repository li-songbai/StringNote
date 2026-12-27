import { NearbyIncomingPrompt, NearbyProvider } from "@/components/nearby-foreground";
import { AndroidSettingsPage, useAndroidSettingsBack } from "@/platform/android-settings-page";
import { AndroidDisclosure } from "@/platform/android-disclosure";
import { invokeBinary } from "@/platform/binary-ipc";
import { getAppVersion } from "@/app-version";
import { invoke } from "@tauri-apps/api/core";
import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut } from "lucide-react";
import { toast } from "sonner";
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AddPaletteChord } from "@/components/add-palette-chord";
import { ClipboardShareDialog } from "@/components/clipboard-share-dialog";
import { ComposeToolbar } from "@/components/compose-toolbar";
import {
  applyLegacyPreferences,
  LegacyMigrationDialog,
  pickLegacyWpfDirectory,
  type LegacyLibraryDetection,
  type LegacyMigrationReport,
} from "@/components/legacy-migration-dialog";
import { LibraryDialogs } from "@/components/library-dialogs";
import { LibrarySidebar } from "@/components/library-sidebar";
import { PracticeDock } from "@/components/practice-dock";
import { RehearsalSetlistDialog, RehearsalTransport } from "@/components/rehearsal-setlist";
import { useRehearsalSetlist } from "@/hooks/use-rehearsal-setlist";
import { ScorePaperStage } from "@/components/score-paper-stage";
import type { ScoreHeaderEdit } from "@/components/score-header";
import { ConfirmDialog, StudioInlineView, StudioInspectorHostProvider } from "@/components/studio-dialog";
import { StudioDrawerDialog } from "@/components/studio-drawer-dialog";
import { StudioHeader, WorkspaceNav } from "@/components/studio-header";
import { StudioWelcome } from "@/components/studio-welcome";
import { ScoreArrangement } from "@/components/score-arrangement";
import type { FretboardSoloContext } from "@/components/theory-studio";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Toaster } from "@/components/ui/sonner";
import { combineCustomChords, hasNonstandardChordTuning, mergeCustomVoicings, paletteKeyName, type CustomPaletteChord, type Voicings } from "@/chord-diagram";
import { maintainDrillProgress } from "@/drill-progress-store";
import { maintainNotebook } from "@/notebook-store";
import { maintainRealSongDeck } from "@/real-song-deck";
import { commonChordPalette } from "@/harmony";
import { readRecentLibrary, rememberRecentSong, writeRecentLibrary } from "@/library-recent";
import { editableScoreLayout, layoutScore, type Score } from "@/score";
import { tabTitle } from "@/tab";
import { createSerialQueue, describeComposeCommand, QUEUEABLE_COMPOSE_COMMANDS, STRUCTURAL_TAB_EDIT_KINDS } from "@/command-queue";
import {
  describeSongNavigationScope,
  resolveComposeSaveStatus,
  resolveWorkspaceStatusText,
  type ActiveLyricDraft,
} from "@/lyric-draft";
import {
  findActiveGuideBar,
  readSongTone,
  rememberSongTone,
  resolvePracticeEditTarget,
  resolvePracticeTransportKind,
  scoreBaseBpmMismatch,
  type PracticeTabCursor,
} from "@/backing-tempo";
import {
  guitarTones,
  readPracticeGain,
  usePlaybackClock,
  usePracticeVolumes,
  useSession,
  volumePercentToGain,
  type BackingInfo,
  type GuitarTone,
  type OpenScore,
  type ScoreState,
  type TabPlacement,
} from "@/session";
import { applyTheme, loadThemeMode, saveThemeMode, type ThemeMode } from "@/theme";
import { checkGithubReleaseUpdate, type ReleaseUpdateInfo } from "@/update-check";
import { usePlatform } from "@/platform";
import { useAndroidLayout } from "@/platform/android-layout";
import { isLibraryOpenInLayout, librarySlotForLayout, type LibraryLayoutPreferences } from "@/platform/library-layout";
import { acquireAndroidAudio, playAndroidTabPreview, releaseAndroidAudio, subscribeAndroidBeforePause, syncAndroidSystemBars, useAndroidIncoming } from "@/platform/android";
import type { scoreGrooveProgression } from "@/theory-groove";
import { isSameScoreRevision, revealLibraryRow, type ComposeTab, type LibrarySort, type OverlayDrawer, type PracticePrimaryMode, type ScoreRevision, type StudioMode } from "@/api/studio-types";
import { readReadingMode, resolveScreenReflowWidth, saveReadingMode, type ReadingMode } from "@/reading-mode";
import { useClipboardShare } from "@/hooks/use-clipboard-share";
import { useDesktopBridge } from "@/hooks/use-desktop-bridge";
import { useLibraryAdmin } from "@/hooks/use-library-admin";
import { useScoreIo } from "@/hooks/use-score-io";
import { useScoreViewport } from "@/hooks/use-score-viewport";

const CommandPalette = lazy(() => import("@/components/command-palette").then((m) => ({ default: m.CommandPalette })));
const SettingsPanel = lazy(() => import("@/components/settings-panel").then((m) => ({ default: m.SettingsPanel })));
const ShortcutsDialog = lazy(() => import("@/components/shortcuts-dialog").then((m) => ({ default: m.ShortcutsDialog })));
const TabWorkbench = lazy(() => import("@/components/tab-workbench").then((m) => ({ default: m.TabWorkbench })));
const TheoryStudio = lazy(() => import("@/components/theory-studio").then((m) => ({ default: m.TheoryStudio })));
const TransposeScoreDialog = lazy(() => import("@/components/transpose-score-dialog").then((m) => ({ default: m.TransposeScoreDialog })));
const lazyFallback = <div className="flex items-center justify-center p-8 text-xs text-muted-foreground">正在加载模块…</div>;

export function App() {
  const current = useSession((state) => state.current);
  const score = current?.score;
  const [status, setStatus] = useState({ text: "就绪 · 请选择曲谱或导入新曲目。", error: false });
  const [transientNotice, setTransientNotice] = useState<{ text: string; error: boolean } | null>(null);
  const noticeTimerRef = useRef<number | undefined>(undefined);
  const stickySaveErrorUntilRef = useRef(0);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const importFileRef = useRef<HTMLInputElement>(null);
  const legacyDbRef = useRef<HTMLInputElement>(null);
  const restoreZipRef = useRef<HTMLInputElement>(null);
  const autoOpenedRef = useRef(false);

  // Core workspace & filter state
  const [mode, setMode] = useState<StudioMode>("compose");
  const [drawer, setDrawer] = useState<OverlayDrawer>("none");
  const [drawerBusy, setDrawerBusy] = useState(false);
  const [paperTabDelete, setPaperTabDelete] = useState<{ section: number; title: string } | null>(null);
  const [shareInitialTab, setShareInitialTab] = useState<"export" | "import" | "lan">("export");
  const [menu, setMenu] = useState<"none" | "import" | "export">("none");
  const [composeTab, setComposeTab] = useState<ComposeTab>("none");
  const [commandOpen, setCommandOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [jumpToUpdate, setJumpToUpdate] = useState(false);
  const [latestRelease, setLatestRelease] = useState<ReleaseUpdateInfo | null>(null);
  const [openedVersion, setOpenedVersion] = useState(0);
  const [libraryVersion, setLibraryVersion] = useState(0);

  // Library sidebar state
  const [query, setQuery] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [backingOnly, setBackingOnly] = useState(false);
  const [category, setCategory] = useState("");
  const [librarySort, setLibrarySort] = useState<LibrarySort>(() => {
    const saved = localStorage.getItem("stringnote.librarySort");
    return saved === "titleAsc" || saved === "backingFirst" ? saved : "recent";
  });
  const handleLibrarySortChange = useCallback((next: LibrarySort) => {
    setLibrarySort(next);
    localStorage.setItem("stringnote.librarySort", next);
  }, []);
  const composeQueueRef = useRef(createSerialQueue(4));
  const [historyLabels, setHistoryLabels] = useState<{ scoreId: string; undo: string[]; redo: string[] }>({
    scoreId: "", undo: [], redo: [],
  });
  const lyricDraftRef = useRef<ActiveLyricDraft | null>(null);
  const [lyricDraftStatus, setLyricDraftStatus] = useState<{ dirty: boolean; error: boolean } | null>(null);
  const handleLyricDraftChange = useCallback((draft: ActiveLyricDraft | null) => {
    lyricDraftRef.current = draft;
    setLyricDraftStatus((prev) => {
      if (!draft) return prev === null ? null : null;
      if (prev && prev.dirty === draft.dirty && prev.error === draft.error) return prev;
      return { dirty: draft.dirty, error: draft.error };
    });
  }, []);
  const flushLyricDraft = useCallback(async (): Promise<boolean> => {
    const draft = lyricDraftRef.current;
    if (!draft) return true;
    return draft.flush();
  }, []);
  const composeSaveStatus = resolveComposeSaveStatus({ busy, draft: lyricDraftStatus });
  const tabSyncHintShownRef = useRef(false);
  const platform = usePlatform();
  const androidLayout = useAndroidLayout();
  const androidSettingsOpen = platform.androidPractice && drawer === "settings";
  const desktopSettingsOpen = !platform.androidPractice && drawer === "settings";
  useAndroidSettingsBack(androidSettingsOpen, () => {
    if (!busy) setDrawer((prev) => prev === "settings" ? "none" : prev);
  }, busy);
  const phoneNav = androidLayout === "phone";
  const mobileTask = phoneNav || androidLayout === "short";
  const singlePane = androidLayout !== undefined && androidLayout !== "expanded";
  const [inspectorHost, setInspectorHost] = useState<HTMLDivElement | null>(null);
  const [inspectorCount, setInspectorCount] = useState(0);
  const autoCollapsedSidebarRef = useRef(false);
  const prevInspectorCountRef = useRef(0);
  const closeCompanionInspectorsRef = useRef<() => void>(() => undefined);
  const [libraryPreferences, setLibraryPreferences] = useState<LibraryLayoutPreferences>({
    compact: false, wideCompose: true, wideOther: false,
  });
  const librarySlot = librarySlotForLayout(singlePane, mode);
  const sidebarOpen = isLibraryOpenInLayout(libraryPreferences, singlePane, mode);
  const setSidebarOpen = useCallback((value: boolean | ((previous: boolean) => boolean)) => {
    setLibraryPreferences((previous) => ({
      ...previous,
      [librarySlot]: typeof value === "function" ? value(previous[librarySlot]) : value,
    }));
  }, [librarySlot]);
  const setSidebarOpenManual = useCallback((value: boolean | ((previous: boolean) => boolean)) => {
    autoCollapsedSidebarRef.current = false;
    setSidebarOpen(value);
  }, [setSidebarOpen]);
  useEffect(() => {
    const prev = prevInspectorCountRef.current;
    prevInspectorCountRef.current = inspectorCount;
    if (singlePane) return;
    if (prev === 0 && inspectorCount > 0) {
      if (sidebarOpen && window.innerWidth < 1440) {
        autoCollapsedSidebarRef.current = true;
        setSidebarOpen(false);
      }
    } else if (prev > 0 && inspectorCount === 0 && autoCollapsedSidebarRef.current) {
      autoCollapsedSidebarRef.current = false;
      setSidebarOpen(true);
    }
  }, [inspectorCount, setSidebarOpen, sidebarOpen, singlePane]);
  useLayoutEffect(() => {
    if (!singlePane) setLibraryPreferences((previous) => previous.compact ? { ...previous, compact: false } : previous);
  }, [singlePane]);
  const [libraryWidth, setLibraryWidth] = useState(244);
  const libraryResults = useRef<HTMLUListElement>(null);
  const libraryScroll = useRef({ element: null as HTMLUListElement | null, top: 0, filter: "", revealed: -1 });
  const [recentSongs, setRecentSongs] = useState(readRecentLibrary);
  useEffect(() => { writeRecentLibrary(recentSongs); }, [recentSongs]);

  // Compose & tab editor state
  const [revealLine, setRevealLine] = useState<number>();
  const [revealTab, setRevealTab] = useState<number>();
  const [tabToolsOpen, setTabToolsOpen] = useState(false);
  const [chordToolbar, setChordToolbar] = useState<HTMLDivElement | null>(null);
  const [tabTarget, setTabTarget] = useState<number | null>(null);
  const [tabInitialBar, setTabInitialBar] = useState(0);
  const returnToPracticeRef = useRef(false);
  const practiceReturnTargetRef = useRef<{ id: string; section: number; bar: number } | null>(null);
  const practiceTabCursorRef = useRef<PracticeTabCursor | null>(null);
  const [practiceTabCursor, setPracticeTabCursor] = useState<PracticeTabCursor | null>(null);
  const updatePracticeTabCursor = useCallback((next: PracticeTabCursor | null) => {
    practiceTabCursorRef.current = next;
    setPracticeTabCursor((prev) => {
      if (!next) return prev === null ? null : null;
      if (prev && prev.id === next.id && prev.revision === next.revision && prev.section === next.section && prev.bar === next.bar) {
        return prev;
      }
      return next;
    });
  }, []);
  const captureScrollAnchorRef = useRef<() => void>(() => undefined);
  const [arrangeCurrentSong, setArrangeCurrentSong] = useState(false);
  const [fretboardSolo, setFretboardSolo] = useState<FretboardSoloContext>();
  const [chosenSection, setChosenSection] = useState(0);
  const tabSection = Math.min(chosenSection, Math.max(0, (score?.TabSections.length ?? 0) - 1));
  const [previewedTab, setPreviewedTab] = useState<{
    id: string;
    revision: number;
    section: number;
    paused: boolean;
    bpm: number;
    tone: GuitarTone;
  } | null>(null);
  const [tabPreviewPreparing, setTabPreviewPreparing] = useState(false);
  const [focusLine, setFocusLine] = useState<{ index: number; seq: number }>();
  const [pickedChord, setPickedChord] = useState("");
  const [lyricTool, setLyricTool] = useState(false);
  const [stamp, setStamp] = useState(false);
  const [transposeOpen, setTransposeOpen] = useState(false);
  const [lineArrangement, setLineArrangement] = useState<{ panel: "insert" | "stack" | "order"; line: number; seq: number }>();
  const [addingChord, setAddingChord] = useState(false);
  const [editingPaletteChord, setEditingPaletteChord] = useState<CustomPaletteChord>();
  const [songGroove, setSongGroove] = useState<ReturnType<typeof scoreGrooveProgression>>();
  const [inspectChord, setInspectChord] = useState<string>();
  const [composeTone, setComposeTone] = useState<GuitarTone>(() =>
    guitarTones.find(({ value }) => value === localStorage.getItem("stringnote.composeTone"))?.value ?? "steel");
  const validGuitarTones = useMemo(() => guitarTones.map(({ value }) => value), []);
  const changeGuitarTone = useCallback((next: GuitarTone) => {
    setComposeTone(next);
    localStorage.setItem("stringnote.composeTone", next);
    const activeId = useSession.getState().current?.id;
    if (activeId) rememberSongTone(activeId, next);
  }, []);
  useEffect(() => {
    if (!current?.id) return;
    const remembered = readSongTone(current.id, validGuitarTones);
    if (remembered) setComposeTone(remembered);
  }, [current?.id, validGuitarTones]);
  const [autoTabClick, setAutoTabClick] = useState(() => localStorage.getItem("stringnote.autoTabClick") === "on");

  // Practice dock & theme state
  const [practiceMixerOpen, setPracticeMixerOpen] = useState(false);
  const [practiceScroll, setPracticeScroll] = useState(false);
  const [practiceScrollSpeed, setPracticeScrollSpeed] = useState(38);
  const [practicePrimaryMode, setPracticePrimaryModeState] = useState<PracticePrimaryMode>(() =>
    localStorage.getItem("stringnote.practicePrimaryMode") === "tab" ? "tab" : "scroll",
  );
  const setPracticePrimaryMode = useCallback((next: PracticePrimaryMode) => {
    setPracticePrimaryModeState(next);
    localStorage.setItem("stringnote.practicePrimaryMode", next);
  }, []);
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => loadThemeMode());
  const [isDark, setIsDark] = useState(() => applyTheme(loadThemeMode()));
  useEffect(() => {
    setIsDark(applyTheme(themeMode));
    saveThemeMode(themeMode);
    if (themeMode !== "system") return;
    const media = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!media) return;
    const onChange = () => setIsDark(applyTheme("system"));
    media.addEventListener?.("change", onChange);
    return () => media.removeEventListener?.("change", onChange);
  }, [themeMode]);
  useEffect(() => {
    if (platform.androidPractice) syncAndroidSystemBars(isDark);
  }, [platform.androidPractice, isDark]);
  const toggleTheme = useCallback(() => setThemeMode((prev) => (prev === "dark" ? "light" : "dark")), []);

  // Chord voicings & score layout
  const [voicings, setVoicings] = useState<Voicings>({});
  const [voicingRequestDone, setVoicingRequestDone] = useState("");
  const [libraryCustomChords, setLibraryCustomChords] = useState<CustomPaletteChord[]>([]);
  const { clipboardShare, setClipboardShare } = useClipboardShare({
    androidPractice: platform.androidPractice,
    busyRef,
    drawer,
    commandOpen,
  });
  const [legacyPrompt, setLegacyPrompt] = useState<LegacyLibraryDetection | null>(null);
  const legacyCheckedRef = useRef(false);
  const chordDisplay = score?.ChordDisplayMode ?? "first-diagram";
  const overview = score?.ShowChordGuide ?? true;
  const columnMode: 0 | 1 | 2 = score?.ColumnMode === 1 || score?.ColumnMode === 2 ? score.ColumnMode : 0;
  const activeColumnMode = mode === "compose" ? columnMode : undefined;
  const paletteLabel = score?.SelectedKey?.trim() || score?.OriginalKey?.trim() || "C";
  const customKey = paletteKeyName(paletteLabel);
  const allCustomChords = useMemo(
    () => combineCustomChords(libraryCustomChords, score?.CustomChordPalette),
    [libraryCustomChords, score?.CustomChordPalette],
  );
  const voicingRequest = useMemo(() => {
    const includeTabChords = score && score.ShowTabSections !== false && !hasNonstandardChordTuning(score);
    return JSON.stringify([...new Set([
      ...(score?.Lines.flatMap((line) => line.Chords.map((chord) => chord.Name)) ?? []),
      ...(includeTabChords ? score.TabSections.flatMap((section) => section.Bars.flatMap((bar) => (bar.ChordMarks ?? []).map((mark) => mark.Text.trim()))) : []),
    ].filter(Boolean))].sort());
  }, [score]);
  const diagramsPending = (overview || chordDisplay === "diagram" || chordDisplay === "first-diagram")
    && voicingRequest !== "[]" && voicingRequestDone !== voicingRequest;
  const composeVoicings = useMemo(() => allCustomChords.length
    ? mergeCustomVoicings(voicings, JSON.parse(voicingRequest), allCustomChords, customKey)
    : voicings, [voicings, voicingRequest, allCustomChords, customKey]);
  const activeVoicings = composeVoicings;
  const [a4, setA4] = useState(false);
  const [paperViewportWidth, setPaperViewportWidth] = useState(0);
  const [readingMode, setReadingModeState] = useState<ReadingMode>(() => readReadingMode(mobileTask ? "reflow" : "original"));
  const screenReflowWidth = useMemo(
    () => resolveScreenReflowWidth({ readingMode, viewportWidth: paperViewportWidth, a4 }),
    [a4, paperViewportWidth, readingMode],
  );
  const printLayout = useMemo(() => score ? layoutScore(document.createElement("canvas"), score, {
    voicings: activeVoicings, mode: chordDisplay, overview, columnMode: activeColumnMode,
  }) : undefined, [score, activeVoicings, chordDisplay, overview, activeColumnMode]);
  const screenLayout = useMemo(() => {
    if (!score) return undefined;
    if (screenReflowWidth === undefined) return printLayout;
    return layoutScore(document.createElement("canvas"), score, {
      voicings: activeVoicings, mode: chordDisplay, overview, columnMode: 1, screenWidth: screenReflowWidth,
    });
  }, [score, screenReflowWidth, printLayout, activeVoicings, chordDisplay, overview]);
  const layout = useMemo(() => screenLayout && mode === "compose" ? editableScoreLayout(screenLayout) : screenLayout,
    [screenLayout, mode]);
  const palette = commonChordPalette(paletteLabel);
  for (const entry of allCustomChords) {
    if (entry.key.toLowerCase() === customKey.toLowerCase()
      && !palette.some((name) => name.toLowerCase() === entry.name.toLowerCase())) {
      palette.push(entry.name);
    }
  }

  // Notifications & volume sync
  const message = useCallback((text: string, error = false) => {
    const now = Date.now();
    const hasStickyError = lyricDraftRef.current?.error || now < stickySaveErrorUntilRef.current;
    if (error) {
      stickySaveErrorUntilRef.current = now + 6000;
      if (noticeTimerRef.current !== undefined) window.clearTimeout(noticeTimerRef.current);
      setStatus({ text, error: true });
      setTransientNotice({ text, error: true });
      toast.error(text, { duration: 4200 });
      return;
    }
    const isSaveSuccess = text.startsWith("已") || text.includes("已保存") || text.includes("已同步");
    if (isSaveSuccess && !lyricDraftRef.current?.error) {
      stickySaveErrorUntilRef.current = 0;
    }
    if (!hasStickyError || isSaveSuccess) {
      setStatus({ text, error: false });
      setTransientNotice({ text, error: false });
      if (noticeTimerRef.current !== undefined) window.clearTimeout(noticeTimerRef.current);
      if (!text.startsWith("正在")) {
        noticeTimerRef.current = window.setTimeout(() => {
          setTransientNotice((prev) => (prev && !prev.error && prev.text === text ? null : prev));
        }, 4200);
      }
    }
    if (text && !text.startsWith("正在")) toast(text, { duration: 2400 });
  }, []);
  useEffect(() => () => {
    if (noticeTimerRef.current !== undefined) window.clearTimeout(noticeTimerRef.current);
  }, []);
  const auditionVolume = usePracticeVolumes((value) => value.audition);
  const backingVolume = usePracticeVolumes((value) => value.backing);
  const metronomeVolume = usePracticeVolumes((value) => value.metronome);
  useEffect(() => { void invoke("set_score_audition_volume", { volume: volumePercentToGain(auditionVolume) }).catch((e) => message(String(e), true)); }, [auditionVolume, message]);
  useEffect(() => { void invoke("set_backing_volume", { volume: volumePercentToGain(backingVolume) }).catch((e) => message(String(e), true)); }, [backingVolume, message]);
  useEffect(() => { void invoke("set_metronome_volume", { volume: volumePercentToGain(metronomeVolume) }).catch((e) => message(String(e), true)); }, [metronomeVolume, message]);
  useEffect(() => {
    let cancelled = false;
    void invoke<CustomPaletteChord[]>("list_library_custom_chords")
      .then((entries) => { if (!cancelled) setLibraryCustomChords(entries); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [libraryVersion]);

  useEffect(() => {
    const names: string[] = JSON.parse(voicingRequest);
    if (!names.length) return;
    let active = true;
    void invoke<Voicings>("score_chord_voicings", { names }).then((result) => {
      if (!active) return;
      setVoicings(result);
      setVoicingRequestDone(voicingRequest);
    }).catch((error) => {
      if (!active) return;
      setVoicingRequestDone(voicingRequest);
      message(`无法载入部分和弦指法。 ${String(error)}`, true);
    });
    return () => { active = false; };
  }, [voicingRequest, message]);
  useEffect(() => { if (drawer !== "ai") setFretboardSolo(undefined); }, [drawer]);
  useEffect(() => { if (drawer !== "share") setShareInitialTab("export"); }, [drawer]);

  const clearPaperTabPreview = useCallback(() => {
    setPreviewedTab(null);
    releaseAndroidAudio("paper-tab");
  }, []);
  useEffect(() => subscribeAndroidBeforePause(clearPaperTabPreview), [clearPaperTabPreview]);
  const clearRevealLine = useCallback(() => setRevealLine(undefined), []);
  const clearRevealTab = useCallback(() => setRevealTab(undefined), []);
  const refreshLibrary = useCallback(() => setLibraryVersion((version) => version + 1), []);
  const resizeLibrary = useCallback((width: number) => setLibraryWidth(Math.max(170, Math.min(420, width))), []);

  const applySwitchMode = useCallback((next: StudioMode) => {
    setDrawer((prev) => prev === "settings" ? "none" : prev);
    if (next !== "theory") setSongGroove(undefined);
    if (next === mode) return;
    if ((mode === "compose" || mode === "practice") && (next === "compose" || next === "practice")) {
      captureScrollAnchorRef.current();
    }
    setMode(next);
    if (next === "drill" || next === "theory") setDrawer((prev) => prev === "harmony" ? "none" : prev);
    setTransientNotice((prev) => (prev?.error ? prev : null));
    setMenu("none");
    setComposeTab("none");
    setPracticeScroll(false);
    setPracticeMixerOpen(false);
    setLibraryPreferences((previous) => ({ ...previous, compact: false, wideOther: false }));
  }, [mode]);

  const switchMode = useCallback((next: StudioMode) => {
    if (next === mode) {
      setDrawer((prev) => prev === "settings" ? "none" : prev);
      return;
    }
    if (mode === "compose" && lyricDraftRef.current) {
      void flushLyricDraft().then((ok) => { if (ok) applySwitchMode(next); });
      return;
    }
    applySwitchMode(next);
  }, [applySwitchMode, flushLyricDraft, mode]);

  const closeSideDrawers = useCallback(() => {
    setDrawer((prev) => (prev === "settings" ? prev : "none"));
  }, []);

  // Clipboard writes require the original user gesture. A PDF/PNG also needs
  // the post-save layout, which isn't available in the current render.
  const checkPublishedScore = useCallback(() => {
    const draft = lyricDraftRef.current;
    if (!draft?.dirty && !draft?.error) return true;
    message("歌词尚未保存，请先保存或取消修改，再分享或导出。", true);
    return false;
  }, [message]);

  const toggleDrawer = useCallback((target: Exclude<OverlayDrawer, "none">, shareTab: "export" | "import" | "lan" = "export") => {
    if (target === "harmony" && mode !== "compose" && mode !== "practice") return;
    if (target === "share") {
      if (drawer !== "share" && !checkPublishedScore()) return;
      setShareInitialTab(shareTab);
    }
    setMenu("none");
    if (target !== "settings") closeCompanionInspectorsRef.current();
    setDrawer((prev) => prev === target ? "none" : target);
  }, [mode, drawer, checkPublishedScore]);

  // Core transaction helpers
  const perform = useCallback(async <T,>(action: () => Promise<T>): Promise<T | undefined> => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try { return await action(); }
    catch (error) { message(String(error), true); }
    finally { busyRef.current = false; setBusy(false); }
  }, [message]);

  // Commands that mutate sidebar metadata (title/artist/category/key/favorite/history);
  // pure score-content edits skip redundant SQLite library reloads.
  const LIBRARY_INDEX_COMMANDS = useMemo(
    () => new Set(["edit_score_details", "edit_score_header", "transpose_score", "apply_capo_recommendation", "set_score_favorite", "move_score_history"]),
    [],
  );

  const mutateState = useCallback((command: string, args: Record<string, unknown> | ((selected: OpenScore) => Record<string, unknown>),
    feedback: string | ((edited: ScoreState) => string), expected?: ScoreRevision) => {
    const run = async () => {
      const selected = useSession.getState().current;
      if (expected && !isSameScoreRevision(expected, selected)) {
        message("曲谱或版本已变更，未保存。可复制草稿，再重新打开原曲编辑。", true);
        return;
      }
      if (!selected) return;
      const payload = typeof args === "function" ? args(selected) : args;
      const edited = await invoke<ScoreState>(command, { ...payload, id: selected.id, revision: selected.revision });
      useSession.getState().acceptEdit(selected.id, edited);
      message(typeof feedback === "string" ? feedback : feedback(edited));
      if (command === "move_score_history") {
        const direction = payload.action as "undo" | "redo";
        setHistoryLabels((prev) => {
          if (prev.scoreId !== selected.id) return { scoreId: selected.id, undo: [], redo: [] };
          if (direction === "undo") {
            const nextUndo = prev.undo.slice(0, -1);
            const moved = prev.undo[prev.undo.length - 1];
            return { scoreId: selected.id, undo: nextUndo, redo: moved ? [...prev.redo, moved] : prev.redo };
          }
          const nextRedo = prev.redo.slice(0, -1);
          const moved = prev.redo[prev.redo.length - 1];
          return { scoreId: selected.id, undo: moved ? [...prev.undo, moved] : prev.undo, redo: nextRedo };
        });
      } else if (edited.revision !== selected.revision) {
        const label = describeComposeCommand(command, payload);
        setHistoryLabels((prev) => ({
          scoreId: selected.id,
          undo: (prev.scoreId === selected.id ? prev.undo : []).slice(-29).concat(label),
          redo: [],
        }));
      }
      if (LIBRARY_INDEX_COMMANDS.has(command)) {
        setLibraryVersion((version) => version + 1);
      }
      return edited;
    };
    if (QUEUEABLE_COMPOSE_COMMANDS.has(command) && !expected) {
      return composeQueueRef.current.enqueue(async () => {
        if (busyRef.current) return undefined;
        busyRef.current = true;
        setBusy(true);
        try { return await run(); }
        catch (error) { message(String(error), true); return undefined; }
        finally { busyRef.current = false; setBusy(false); }
      });
    }
    return perform(run);
  }, [LIBRARY_INDEX_COMMANDS, message, perform]);

  const mutate = useCallback(async (...args: Parameters<typeof mutateState>) => (await mutateState(...args))?.score, [mutateState]);

  const history = useCallback(async (action: "undo" | "redo") => {
    const state = useSession.getState().current?.history;
    if (action === "undo" ? !state?.canUndo : !state?.canRedo) return;
    return mutateState("move_score_history", { action }, action === "undo" ? "已撤销谱面编辑。" : "已重做谱面编辑。");
  }, [mutateState]);

  // 1. Score viewport (zoom, pan, A4 pagination, canvas draw, auto-scroll)
  const viewport = useScoreViewport({
    mode,
    compactAndroid: mobileTask,
    scoreId: current?.id,
    hasScore: current !== null,
    layout,
    a4,
    setA4,
    onViewportWidthChange: setPaperViewportWidth,
    tabTarget,
    revealLine,
    clearRevealLine,
    revealTab,
    clearRevealTab,
    practiceScroll,
    setPracticeScroll,
    practiceScrollSpeed,
    message,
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

  // Warm up desktop audio output sink upon entering Practice to remove first-play WASAPI cold-start latency.
  useEffect(() => {
    if (mode !== "practice" || platform.androidPractice) return;
    void invoke("warmup_audio_output").catch(() => undefined);
  }, [mode, platform.androidPractice]);

  // A workspace button would otherwise consume the next Space as a second click.
  useLayoutEffect(() => {
    if (mode === "practice" || mode === "drill" || mode === "theory") {
      viewport.scoreScroll.current?.focus({ preventScroll: true });
    }
  }, [mode, viewport.scoreScroll]);

  const setViewportPage = viewport.setPage;
  const open = useCallback((opened: OpenScore) => {
    setChosenSection(0);
    setComposeTab("none");
    setPracticeScroll(false);
    setViewportPage(0);
    setRevealTab(undefined);
    setTabTarget(null);
    setTabInitialBar(0);
    returnToPracticeRef.current = false;
    practiceReturnTargetRef.current = null;
    updatePracticeTabCursor(null);
    setTransientNotice((prev) => (prev?.error ? prev : null));
    tabSyncHintShownRef.current = false;
    setHistoryLabels({ scoreId: opened.id, undo: [], redo: [] });
    setFocusLine(undefined);
    setLineArrangement(undefined);
    setLyricTool(false);
    setStamp(false);
    setPickedChord("");
    setOpenedVersion((version) => version + 1);
    setDrawer((prev) => (prev === "settings" ? "none" : prev));
    useSession.getState().open(opened);
    setRecentSongs((items) => rememberRecentSong(items, opened.id, opened.score.Title));
    if (mode === "drill" || mode === "theory") switchMode("compose");
  }, [mode, setViewportPage, switchMode]);


  // 2. Score I/O (import, export, Guitar Pro, backing, deck bridge)
  const scoreIo = useScoreIo({
    beforeImport: flushLyricDraft,
    checkPublishedScore,
    current,
    printLayout,
    diagramsPending,
    perform,
    open,
    openGpPractice: (opened) => {
      open(opened);
      switchMode("compose");
      setRevealTab(0);
      setTabTarget(0);
    },
    openPracticePack: platform.androidPractice ? (opened) => { open(opened); switchMode("practice"); } : undefined,
    refreshLibrary,
    setMenu,
    setQuery,
    setFavoritesOnly,
    setCategory,
    setOpenedVersion,
    message,
  });

  useAndroidIncoming(platform.androidPractice, busy, scoreIo.acceptAndroidPack);

  // 3. Library administration (storage, snapshots, soundfonts, backups, actions)
  const libraryAdmin = useLibraryAdmin({
    mode,
    currentId: current?.id,
    busy,
    drawer,
    libraryVersion,
    query,
    favoritesOnly,
    backingOnly,
    category,
    sort: librarySort,
    autoOpenedRef,
    setQuery,
    setFavoritesOnly,
    setBackingOnly,
    setCategory,
    setDrawer,
    setOpenedVersion,
    setPage: viewport.setPage,
    setRecentSongs,
    perform,
    mutate,
    open,
    onCreatedBlankScore: useCallback(() => {
      switchMode("compose");
      if (singlePane) setSidebarOpen(false);
    }, [setSidebarOpen, singlePane, switchMode]),
    beforeSwitchSong: flushLyricDraft,
    checkPublishedScore,
    refreshLibrary,
    exportFile: scoreIo.exportFile,
    message,
  });

  const runLegacyDirectoryMigration = useCallback((directory: string) => {
    void perform(async () => {
      // Flush pending edits before the merge and reload every affected store afterwards.
      const report = await maintainRealSongDeck(() => maintainDrillProgress(() => maintainNotebook(
        () => invoke<LegacyMigrationReport>("migrate_legacy_wpf_directory", { directory }),
        true,
      ), true), true);
      await applyLegacyPreferences(report.preferences);
      if (typeof report.preferences?.autoMetronomeOnTabPreview === "boolean") {
        setAutoTabClick(report.preferences.autoMetronomeOnTabPreview);
      }
      if (!report.warnings.length) localStorage.setItem("stringnote.legacyMigrationDismissed", "done");
      setLegacyPrompt(null);
      autoOpenedRef.current = false;
      refreshLibrary();
      const parts = [
        `新增 ${report.songsAdded} 首曲谱`,
        report.songsSkipped > 0 ? `跳过重复 ${report.songsSkipped} 首` : "",
        report.backingsBound > 0 ? `伴奏 ${report.backingsBound} 首` : "",
        report.deckTracksAdded > 0 ? `真歌 ${report.deckTracksAdded} 首` : "",
        report.drillEntriesMerged > 0 ? `练功记录 ${report.drillEntriesMerged} 条` : "",
        report.notebookCardsMerged > 0 ? `收集本 ${report.notebookCardsMerged} 张` : "",
      ].filter(Boolean).join("，");
      if (report.warnings.length) {
        const title = `旧版曲库仅部分迁移：${parts}。`;
        const detail = `${report.warnings.join("；")}。可在「设置 → 备份与迁移」重新选择原目录补迁。`;
        setStatus({ text: title + detail, error: true });
        toast.warning(title, { description: detail, duration: 12000, closeButton: true });
      } else {
        message(`旧版曲库迁移完成：${parts}。`);
      }
    });
  }, [message, perform, refreshLibrary]);

  useEffect(() => {
    if (!platform.legacyWpf || legacyCheckedRef.current || libraryAdmin.libraryCount > 0) return;
    if (localStorage.getItem("stringnote.legacyMigrationDismissed")) {
      legacyCheckedRef.current = true;
      return;
    }
    const timer = window.setTimeout(() => {
      if (legacyCheckedRef.current) return;
      legacyCheckedRef.current = true;
      void invoke<LegacyLibraryDetection | null>("detect_legacy_wpf_library")
        .then((detected) => {
          if (detected) setLegacyPrompt(detected);
        })
        .catch(() => undefined);
    }, 600);
    return () => window.clearTimeout(timer);
  }, [libraryAdmin.libraryCount, platform.legacyWpf]);

  // Paper tab preview helpers
  useEffect(() => {
    if (!previewedTab) return;
    if (previewedTab.id !== current?.id) clearPaperTabPreview();
    else if ((mode !== "compose" && mode !== "practice") || tabTarget !== null || score?.ShowTabSections === false) {
      clearPaperTabPreview();
      void invoke("stop_tab_preview").catch((error) => message(String(error), true));
    }
  }, [previewedTab, current?.id, mode, tabTarget, score?.ShowTabSections, clearPaperTabPreview, message]);

  const insertTabSection = useCallback(async (placement: TabPlacement) => {
    const edited = await mutate("edit_tab", { edit: { kind: "addSection", placement } }, "已插入六线谱段落。");
    if (edited) {
      const index = edited.TabSections.length - 1;
      setTabInitialBar(0);
      setTabTarget(index);
      setRevealTab(index);
    }
  }, [mutate]);

  const openTabEditorAt = useCallback((section: number, bar = 0) => {
    setTabInitialBar(bar);
    setTabTarget(section);
  }, []);

  const editFromPractice = useCallback(() => {
    const active = useSession.getState().current;
    if (!active || busyRef.current) return;
    const clock = usePlaybackClock.getState();
    const hasLyricContent = active.score.Lines.some(
      (line) => line.Text.trim().length > 0 || line.Chords.length > 0 || Boolean(line.PartTitle?.trim()),
    );
    const target = resolvePracticeEditTarget({
      scoreId: active.id,
      revision: active.revision,
      hasBacking: Boolean(active.backing),
      tabSectionCount: active.score.TabSections.length,
      showTabs: active.score.ShowTabSections !== false,
      hasLyricContent,
      defaultTabSection: tabSection,
      guideVisits: clock.guide?.visits,
      clockSeconds: clock.seconds,
      tabCursor: practiceTabCursorRef.current,
      primaryMode: practicePrimaryMode,
    });
    if (target.kind === "tab" && active.score.TabSections[target.section]) {
      returnToPracticeRef.current = true;
      practiceReturnTargetRef.current = { id: active.id, section: target.section, bar: target.bar };
      switchMode("compose");
      setChosenSection(target.section);
      setRevealTab(target.section);
      openTabEditorAt(target.section, target.bar);
      return;
    }
    switchMode("compose");
    toast("已切到写谱并保留当前位置", {
      duration: 5000,
      action: { label: "返回练琴", onClick: () => switchMode("practice") },
    });
  }, [openTabEditorAt, practicePrimaryMode, switchMode, tabSection]);

  const syncBackingBaseBpm = useCallback((scoreId: string, targetBpm: number) => {
    void perform(async () => {
      const selected = useSession.getState().current;
      if (!selected || selected.id !== scoreId || !selected.backing) return;
      const b = selected.backing;
      const loopRange = b.loopA !== null && b.loopB !== null ? [b.loopA, b.loopB] as [number, number] : null;
      const [revision, backing] = await invoke<[number, BackingInfo]>("save_practice_settings", {
        request: {
          id: selected.id,
          revision: selected.revision,
          bpm: targetBpm,
          syncOffset: b.syncOffset,
          loopRange,
          speedRatio: b.speedRatio,
        },
      });
      if (useSession.getState().current?.id === selected.id) {
        useSession.getState().open({ ...selected, revision, backing });
      }
      message(`伴奏原速已同步为 ${targetBpm} BPM。`);
    });
  }, [message, perform]);

  const saveScoreHeader = useCallback(async (edit: ScoreHeaderEdit) => {
    const edited = await mutateState("edit_score_header", { edit }, (state) => {
      if (edit.kind !== "bpm") {
        return { originalKey: "已保存原调。", selectedKey: "已保存选调。", capo: "已保存变调夹。" }[edit.kind];
      }
      const nextBpm = state.score.Bpm;
      if (state.backing && nextBpm && state.backing.bpm === nextBpm) {
        return `已保存 BPM，伴奏原速已同步为 ${nextBpm} BPM。`;
      }
      return "已保存 BPM。";
    });
    if (edit.kind === "bpm" && edited) {
      const active = useSession.getState().current;
      const mismatch = active?.backing ? scoreBaseBpmMismatch(active.backing.bpm, edited.score.Bpm) : null;
      if (active?.backing && mismatch !== null) {
        const targetId = active.id;
        toast(`曲谱 BPM 已改为 ${mismatch}，伴奏原速仍为 ${active.backing.bpm} BPM`, {
          duration: 6500,
          action: {
            label: "同步伴奏原速",
            onClick: () => syncBackingBaseBpm(targetId, mismatch),
          },
        });
      }
    }
    return edited?.score;
  }, [mutateState, syncBackingBaseBpm]);

  const startPaperTabPreview = useCallback(async (section: number, startBar?: number) => {
    await perform(async () => {
      const selected = useSession.getState().current;
      if (!selected) return;
      setChosenSection(section);
      const rawBpm = selected.score.Bpm ?? 0;
      const hasValidScoreBpm = rawBpm >= 24 && rawBpm <= 240;
      const safeBpm = hasValidScoreBpm ? rawBpm : 80;
      setTabPreviewPreparing(true);
      try {
        await playAndroidTabPreview("paper-tab", selected.id, (generation) => invoke("start_tab_preview", {
          generation,
          request: {
            id: selected.id,
            revision: selected.revision,
            section,
            tone: composeTone,
            bpm: safeBpm,
            clickVolume: autoTabClick ? readPracticeGain("metronome") : null,
            startBar: startBar ?? null,
          },
        }));
        setPreviewedTab({
          id: selected.id,
          revision: selected.revision,
          section,
          paused: false,
          bpm: safeBpm,
          tone: composeTone,
        });
        updatePracticeTabCursor({
          id: selected.id,
          revision: selected.revision,
          section,
          bar: startBar ?? 0,
          column: 0,
        });
        if (!hasValidScoreBpm) {
          message(
            startBar !== undefined
              ? `曲谱未设 BPM，已按默认 80 BPM 从第 ${startBar + 1} 小节试听。`
              : "曲谱未设 BPM，已按默认 80 BPM 试听六线谱。",
          );
        } else {
          message(startBar !== undefined ? `已从第 ${startBar + 1} 小节开始试听。` : "正在试听六线谱。");
        }
      } finally {
        setTabPreviewPreparing(false);
      }
    });
  }, [autoTabClick, composeTone, message, perform, updatePracticeTabCursor]);

  const stopPaperTabPreview = useCallback(async () => {
    await perform(async () => {
      await invoke("stop_tab_preview");
      clearPaperTabPreview();
      message("已停止六线谱试听。");
    });
  }, [clearPaperTabPreview, message, perform]);

  const togglePaperTabPreview = useCallback(async (section: number) => {
    const selected = useSession.getState().current;
    if (!selected) return;
    if (previewedTab?.id === selected.id && previewedTab.section === section) {
      await stopPaperTabPreview();
      return;
    }
    await startPaperTabPreview(section);
  }, [previewedTab, startPaperTabPreview, stopPaperTabPreview]);

  const togglePaperTabPause = useCallback(async (section: number) => {
    const selected = useSession.getState().current;
    if (!selected) return;
    if (previewedTab?.id === selected.id && previewedTab.section === section) {
      await perform(async () => {
        const nextPaused = !previewedTab.paused;
        if (!nextPaused) {
          await acquireAndroidAudio("paper-tab");
        }
        const statusResult = await invoke<{ kind: string; paused?: boolean }>("set_tab_preview_paused", {
          paused: nextPaused,
        });
        if (statusResult.kind === "finished") {
          clearPaperTabPreview();
          return;
        }
        const resolvedPaused = statusResult.kind === "paused" || (statusResult.kind === "countIn" && Boolean(statusResult.paused));
        if (resolvedPaused) releaseAndroidAudio("paper-tab");
        setPreviewedTab((previous) => previous && previous.id === selected.id && previous.section === section
          ? { ...previous, paused: resolvedPaused } : previous);
        message(resolvedPaused ? "已暂停六线谱试听。" : "已继续六线谱试听。");
      });
      return;
    }
    await startPaperTabPreview(section);
  }, [clearPaperTabPreview, message, perform, previewedTab, startPaperTabPreview]);

  const seekPaperTabBar = useCallback(async (section: number, bar: number) => {
    const selected = useSession.getState().current;
    if (!selected) return;
    if (previewedTab?.id === selected.id && previewedTab.section === section) {
      return perform(async () => {
        const statusResult = await invoke<
          { kind: "playing" | "paused"; bar: number; column: number } | { kind: "finished" } | { kind: "countIn" }
        >("seek_tab_preview", { bar, column: null });
        if (statusResult.kind === "finished") {
          clearPaperTabPreview();
          return;
        }
        if (statusResult.kind === "playing" || statusResult.kind === "paused") {
          setPreviewedTab((previous) => previous && previous.id === selected.id && previous.section === section
            ? { ...previous, paused: statusResult.kind === "paused" } : previous);
          updatePracticeTabCursor({
            id: selected.id,
            revision: selected.revision,
            section,
            bar: statusResult.bar,
            column: statusResult.column,
          });
          return { bar: statusResult.bar, column: statusResult.column };
        }
      });
    }
    await startPaperTabPreview(section, bar);
    return { bar, column: 0 };
  }, [clearPaperTabPreview, perform, previewedTab, startPaperTabPreview, updatePracticeTabCursor]);

  const handleTabPositionChange = useCallback((section: number, pos: { bar: number; column: number }) => {
    const active = useSession.getState().current;
    if (!active) return;
    updatePracticeTabCursor({
      id: active.id,
      revision: active.revision,
      section,
      bar: pos.bar,
      column: pos.column,
    });
  }, [updatePracticeTabCursor]);

  const syncPaperTabPaused = useCallback((paused: boolean) => {
    setPreviewedTab((previous) => previous && previous.paused !== paused ? { ...previous, paused } : previous);
    if (paused) releaseAndroidAudio("paper-tab");
  }, []);

  // Stop stale pure-TAB preview when the score is edited, BPM changes, tone changes, or song switches.
  useEffect(() => {
    if (!previewedTab) return;
    const rawBpm = current?.score.Bpm ?? 0;
    const safeBpm = rawBpm >= 24 && rawBpm <= 240 ? rawBpm : 80;
    const stale = !current
      || current.id !== previewedTab.id
      || current.revision !== previewedTab.revision
      || safeBpm !== previewedTab.bpm
      || composeTone !== previewedTab.tone;
    if (!stale) return;
    void invoke("stop_tab_preview").catch(() => undefined);
    clearPaperTabPreview();
  }, [clearPaperTabPreview, composeTone, current, previewedTab]);

  // Silently pre-warm the active pure-TAB section in Practice mode so first play starts instantaneously.
  useEffect(() => {
    if (
      mode !== "practice"
      || !current
      || current.backing
      || current.score.Lines.length > 0
      || current.score.ShowTabSections === false
      || !current.score.TabSections[tabSection]
      || previewedTab
      || tabTarget !== null
    ) {
      return;
    }
    const rawBpm = current.score.Bpm ?? 0;
    const safeBpm = rawBpm >= 24 && rawBpm <= 240 ? rawBpm : 80;
    const { id, revision } = current;
    const timer = window.setTimeout(() => {
      void invoke("prewarm_tab_preview", {
        request: { id, revision, section: tabSection, bpm: safeBpm, tone: composeTone },
      }).catch(() => undefined);
    }, 400);
    return () => window.clearTimeout(timer);
  }, [composeTone, current, mode, previewedTab, tabSection, tabTarget]);

  const removePaperTab = useCallback(async (section: number, title: string) => {
    setPaperTabDelete({ section, title });
  }, []);

  const confirmRemovePaperTab = useCallback(async () => {
    if (!paperTabDelete) return;
    const { section } = paperTabDelete;
    if (previewedTab && previewedTab.id === current?.id) {
      await invoke("stop_tab_preview");
      clearPaperTabPreview();
    }
    const edited = await mutate("edit_tab", { edit: { kind: "removeSection", section } }, "已删除六线谱段落。");
    if (edited) setPaperTabDelete(null);
  }, [clearPaperTabPreview, current?.id, mutate, paperTabDelete, previewedTab]);

  const optimizeComposeVoicings = useCallback((target: Score) => {
    void mutate("optimize_score_voicings", {}, ({ score: updated }) => {
      const changed = updated.Lines.reduce((count, line, index) => count + line.Chords.filter((chord, chordIndex) =>
        chord.ShapeId !== target.Lines[index].Chords[chordIndex].ShapeId).length, 0);
      return changed ? `已优化 ${changed} 处和弦把位。` : "当前可优化的和弦把位无需调整。";
    });
  }, [mutate]);

  const saveCurrentScore = useCallback(() => {
    void (async () => {
      const draft = lyricDraftRef.current;
      if (draft) {
        const hadPendingChanges = draft.dirty || draft.error;
        const ok = await draft.flush();
        if (!ok) return;
        if (hadPendingChanges) return;
      }
      await perform(async () => {
        const active = useSession.getState().current;
        if (!active) return;
        // Edits are stored immediately. Explicit Save verifies the current
        // revision without rotating full-library backup points.
        await invoke("export_score", { id: active.id, revision: active.revision });
        message("当前曲谱已同步至本地曲库。");
      });
    })();
  }, [message, perform]);

  const rehearsal = useRehearsalSetlist(current?.id, libraryVersion, mode === "practice", message);
  closeCompanionInspectorsRef.current = () => {
    setAddingChord(false);
    setEditingPaletteChord(undefined);
    rehearsal.setOpen(false);
    if (libraryAdmin.libraryEdit?.kind === "lyrics") {
      libraryAdmin.setLibraryEdit(undefined);
    }
  };
  const inlineTabEditorOpen = !mobileTask && tabTarget !== null && Boolean(current);
  const fullCanvasInlineOpen = desktopSettingsOpen || inlineTabEditorOpen;
  const rehearsalPrev = rehearsal.neighbors.prev;
  const rehearsalNext = rehearsal.neighbors.next;
  const rehearsalActive = rehearsal.active;
  const rehearsalIndex = current?.id ? rehearsal.ids.indexOf(current.id) : -1;
  const nav = libraryAdmin.songNavigation;
  const canStepSong = rehearsalActive
    ? { prev: !!rehearsalPrev, next: !!rehearsalNext }
    : { prev: Boolean(nav.prevId), next: Boolean(nav.nextId) };
  const songScope = useMemo(() => describeSongNavigationScope({
    rehearsalActive,
    rehearsalIndex,
    rehearsalCount: rehearsal.count,
    rehearsalPrevTitle: rehearsalPrev ? rehearsal.titles.get(rehearsalPrev) : undefined,
    rehearsalNextTitle: rehearsalNext ? rehearsal.titles.get(rehearsalNext) : undefined,
    query,
    favoritesOnly,
    backingOnly,
    category,
    total: nav.total,
    position: nav.position,
    prevTitle: nav.prevTitle,
    nextTitle: nav.nextTitle,
  }), [
    backingOnly,
    category,
    favoritesOnly,
    nav.nextTitle,
    nav.position,
    nav.prevTitle,
    nav.total,
    query,
    rehearsal.count,
    rehearsal.titles,
    rehearsalActive,
    rehearsalIndex,
    rehearsalNext,
    rehearsalPrev,
  ]);
  const clearAllSongFilters = useCallback(() => {
    setQuery("");
    setFavoritesOnly(false);
    setBackingOnly(false);
    setCategory("");
  }, []);
  const stepSong = useCallback((delta: -1 | 1) => {
    if (rehearsalActive) {
      const id = delta === -1 ? rehearsalPrev : rehearsalNext;
      if (id) void libraryAdmin.openLibraryScore(id);
      return;
    }
    const targetId = delta === -1 ? nav.prevId : nav.nextId;
    if (targetId) void libraryAdmin.openLibraryScore(targetId);
  }, [libraryAdmin, nav.nextId, nav.prevId, rehearsalActive, rehearsalNext, rehearsalPrev]);

  const practiceTransport = useMemo(() => {
    const hasLyricContent = Boolean(
      score && score.Lines.some((line) => line.Text.trim().length > 0 || line.Chords.length > 0 || Boolean(line.PartTitle?.trim())),
    );
    const hasVisibleTabs = Boolean(score && score.ShowTabSections !== false && score.TabSections.length > 0);
    return resolvePracticeTransportKind({
      hasBacking: Boolean(current?.backing),
      hasLyricContent,
      hasVisibleTabs,
      preferredMixedMode: practicePrimaryMode,
    });
  }, [current?.backing, practicePrimaryMode, score]);

  const togglePrimaryPracticeScroll = useCallback(() => {
    setPracticeScroll((active) => {
      if (!active) {
        const paper = viewport.scoreScroll.current;
        if (paper && paper.scrollHeight - paper.clientHeight <= 2) {
          message(
            practiceTransport.canChooseMixedMode
              ? "当前谱面已完整显示，无需滚屏；如需听六线谱可在底栏切换为「试听谱段」。"
              : "当前谱面已完整显示，无需自动滚屏。",
          );
          return false;
        }
      }
      return !active;
    });
  }, [message, practiceTransport.canChooseMixedMode, viewport.scoreScroll]);

  const handlePracticePrimaryAction = useCallback(() => {
    const active = useSession.getState().current;
    if (!active || active.backing) return;
    if (practiceTransport.kind === "tab") {
      const targetSection = previewedTab?.id === active.id ? previewedTab.section : tabSection;
      const resumeBar = !previewedTab
        && practiceTabCursorRef.current?.id === active.id
        && practiceTabCursorRef.current.revision === active.revision
        && practiceTabCursorRef.current.section === targetSection
        ? practiceTabCursorRef.current.bar
        : undefined;
      if (previewedTab?.id === active.id) {
        void togglePaperTabPause(targetSection);
      } else {
        void startPaperTabPreview(targetSection, resumeBar);
      }
      return;
    }
    togglePrimaryPracticeScroll();
  }, [practiceTransport.kind, previewedTab, startPaperTabPreview, tabSection, togglePaperTabPause, togglePrimaryPracticeScroll]);

  const turnPracticePage = useCallback((delta: -1 | 1) => {
    if (!viewport.paged || !layout || layout.pages.length <= 1) return;
    const next = Math.max(0, Math.min(layout.pages.length - 1, viewport.pageIndex + delta));
    if (next !== viewport.pageIndex) viewport.turnScorePage(next);
  }, [layout, viewport]);

  // 4. Desktop bridge (tray, file open, global shortcuts, paste)
  const { desktopTray, setDesktopTray, practiceFullscreen, canPracticeFullscreen, changePracticeFullscreen, withDesktopSave } = useDesktopBridge({
    mode,
    busy,
    busyRef,
    current,
    libraryEditOpen: Boolean(libraryAdmin.libraryEdit),
    hasLibraryEdit: libraryAdmin.hasLibraryEdit,
    drawer,
    menu,
    practiceMixerOpen,
    previewedTab,
    tabSection,
    scoreScroll: viewport.scoreScroll,
    autoOpenedRef,
    setDrawer,
    setMenu,
    setComposeTab,
    setPracticeMixerOpen,
    setLyricTool,
    setStamp,
    setCommandOpen,
    setSidebarOpen: setSidebarOpenManual,
    setComposeTone,
    setAutoTabClick,
    setPracticeScroll,
    switchMode,
    adjustZoom: viewport.adjustZoom,
    resetZoom: viewport.resetZoom,
    saveCurrentScore,
    flushComposeDraft: flushLyricDraft,
    history,
    perform,
    open,
    refreshLibrary,
    togglePaperTabPreview: togglePaperTabPause,
    stopPaperTabPreview,
    onPracticePrimaryAction: handlePracticePrimaryAction,
    onTrayCheckUpdate: useCallback(() => {
      setDrawer("settings");
      setJumpToUpdate(true);
    }, []),
    onMacOpenFile: useCallback(() => importFileRef.current?.click(), []),
    onStepSong: stepSong,
    onEditFromPractice: editFromPractice,
    onTurnPracticePage: viewport.paged && layout && layout.pages.length > 1 ? turnPracticePage : undefined,
    onOpenShortcuts: useCallback(() => setShortcutsOpen((openState) => !openState), []),
    message,
  });

  useEffect(() => {
    if (!platform.desktopUpdates) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void getAppVersion()
        .then((ver) => checkGithubReleaseUpdate(ver, { signal: controller.signal }))
        .then((info) => {
          if (info.hasUpdate) setLatestRelease(info);
        })
        .catch(() => undefined);
    }, 3500);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [platform.desktopUpdates]);

  // Preserve library scroll & auto-reopen last score
  const libraryFilterKey = JSON.stringify([query.trim(), favoritesOnly, backingOnly, category, librarySort]);
  useLayoutEffect(() => {
    const list = libraryResults.current;
    if (!list) return;
    const saved = libraryScroll.current;
    if (saved.filter !== libraryFilterKey) {
      list.scrollTop = 0;
      saved.top = 0;
      saved.filter = libraryFilterKey;
      if (saved.element) saved.revealed = openedVersion;
    } else if (saved.element !== list) {
      list.scrollTop = saved.top;
    }
    saved.element = list;
    if (saved.revealed === openedVersion || !current?.id) return;
    const selected = list.querySelector<HTMLButtonElement>(".studio-library-row[aria-current=true]");
    if (selected) {
      revealLibraryRow(list, selected);
      saved.top = list.scrollTop;
      saved.revealed = openedVersion;
    }
  }, [libraryFilterKey, current?.id, openedVersion, libraryAdmin.rows, sidebarOpen, practiceFullscreen, mode]);

  useEffect(() => {
    if (autoOpenedRef.current || busy || current || !libraryAdmin.rows.length) return;
    const fallback = libraryAdmin.rows[0].id;
    const recent = recentSongs[0]?.id;
    // Opening a score changes native playback before IPC resolves; serialize startup
    // with the same transaction as Finder / Explorer imports and manual opens.
    void perform(async () => {
      if (autoOpenedRef.current || useSession.getState().current) return;
      autoOpenedRef.current = true;
      let opened: OpenScore;
      try {
        opened = await invoke<OpenScore>("open_library_score", { id: recent ?? fallback });
      } catch {
        if (!recent || recent === fallback) return;
        setRecentSongs((items) => items.filter((item) => item.id !== recent));
        opened = await invoke<OpenScore>("open_library_score", { id: fallback });
      }
      if (useSession.getState().current) return;
      setViewportPage(0);
      setOpenedVersion((v) => v + 1);
      useSession.getState().open(opened);
    });
  }, [busy, libraryAdmin.rows, current, perform, recentSongs, setViewportPage]);

  const practicePageControls = mode === "practice" && viewport.paged && layout && layout.pages.length > 1 ? (
    <div className="inline-flex items-center gap-0.5" role="group" aria-label="多页谱翻页">
      <Button type="button" size="sm" variant="ghost" className="h-6 px-1.5"
        disabled={viewport.pageIndex <= 0} aria-label="上一页" title="上一页（PageUp）"
        onClick={() => viewport.turnScorePage(viewport.pageIndex - 1)}>
        <ChevronLeft className="size-3.5" aria-hidden="true" />
      </Button>
      <output className="px-1 text-xs tabular-nums text-foreground" aria-live="polite">
        {viewport.pageIndex + 1} / {layout.pages.length}
      </output>
      <Button type="button" size="sm" variant="ghost" className="h-6 px-1.5"
        disabled={viewport.pageIndex >= layout.pages.length - 1} aria-label="下一页" title="下一页（PageDown）"
        onClick={() => viewport.turnScorePage(viewport.pageIndex + 1)}>
        <ChevronRight className="size-3.5" aria-hidden="true" />
      </Button>
    </div>
  ) : undefined;

  const zoomControls = (
            <>
              <Button type="button" size="sm" variant="ghost" className="h-6 px-1.5" disabled={viewport.activeZoom <= viewport.minComposeZoom}
                aria-label="缩小谱面" title="Ctrl/⌘ + -" onClick={() => viewport.adjustZoom(-10)}><ZoomOut className="size-3.5" /></Button>
              <Button type="button" size="sm" variant="ghost" className="h-6 px-2 text-xs tabular-nums"
                title="Ctrl/⌘ + 0 适应窗口" onClick={viewport.resetZoom}>
                {Math.round(viewport.activeZoom)}%
              </Button>
              <Button type="button" size="sm" variant="ghost" className="h-6 px-1.5" disabled={viewport.activeZoom >= viewport.maxZoom}
                aria-label="放大谱面" title="Ctrl/⌘ + +" onClick={() => viewport.adjustZoom(10)}><ZoomIn className="size-3.5" /></Button>
              <Button type="button" size="sm" variant="outline" className="h-6 px-2"
                aria-pressed={mode === "compose" ? viewport.composeZoom === undefined : viewport.practiceZoom === undefined}
                onClick={viewport.resetZoom}>适应</Button>
            </>
  );

  const backingClockSeconds = usePlaybackClock((state) => (mode === "practice" && current?.backing ? state.seconds : null));
  const backingClockBar = usePlaybackClock((state) => {
    if (mode !== "practice" || !current?.backing || state.seconds === null) return null;
    return findActiveGuideBar(state.guide?.visits, state.seconds)?.bar ?? null;
  });

  const contextualStatusText = useMemo(() => {
    const lines = current?.score.Lines ?? [];
    const nonEmptyLineCount = lines.filter((l) => l.Text.trim() || l.Chords.length).length;
    let selectedPartTitle: string | undefined;
    if (focusLine && lines[focusLine.index]) {
      for (let idx = focusLine.index; idx >= 0; idx -= 1) {
        const part = lines[idx]?.PartTitle?.trim();
        if (part) {
          selectedPartTitle = part;
          break;
        }
      }
    }
    const activePreview = previewedTab && current && previewedTab.id === current.id ? previewedTab : null;
    const activeTabCursor =
      practiceTabCursor && current && practiceTabCursor.id === current.id && practiceTabCursor.revision === current.revision
        ? practiceTabCursor
        : null;
    const activePreviewSection = activePreview ? activePreview.section : activeTabCursor?.section;
    const activeTabSectionObj =
      activePreviewSection !== undefined && current?.score.TabSections[activePreviewSection]
        ? current.score.TabSections[activePreviewSection]
        : undefined;
    return resolveWorkspaceStatusText({
      mode,
      scoreTitle: current ? current.score.Title || "未命名曲谱" : undefined,
      nonEmptyLineCount: current ? nonEmptyLineCount : undefined,
      totalLineCount: current ? lines.length : undefined,
      tabSectionCount: current && current.score.ShowTabSections !== false ? current.score.TabSections.length : 0,
      selectedLineIndex: focusLine?.index,
      selectedPartTitle,
      practiceTabLabel: activeTabSectionObj && (activePreview || activeTabCursor)
        ? tabTitle(activeTabSectionObj)
        : undefined,
      practiceTabBar: activeTabCursor?.bar,
      practiceTabPaused: activePreview ? Boolean(activePreview.paused) : true,
      practiceBackingSeconds: backingClockSeconds,
      practiceBackingBar: backingClockBar,
      practiceScroll,
    });
  }, [
    backingClockBar,
    backingClockSeconds,
    current,
    focusLine,
    mode,
    practiceScroll,
    practiceTabCursor,
    previewedTab,
  ]);

  const footerStatus = useMemo(() => {
    if (lyricDraftStatus?.error) {
      return {
        text: status.error ? status.text : "歌词保存失败 · 草稿仍保留在原位输入框，请点击顶部状态或按 Ctrl+S 重试。",
        error: true,
      };
    }
    if (transientNotice) return transientNotice;
    return { text: contextualStatusText, error: false };
  }, [contextualStatusText, lyricDraftStatus?.error, status.error, status.text, transientNotice]);

  const settingsContent = (
    <Suspense fallback={lazyFallback}>
      <SettingsPanel
        inlineAndroid={androidSettingsOpen}
        busy={busy}
        current={current}
        themeMode={themeMode}
        setThemeMode={setThemeMode}
        defaultTone={composeTone}
        setDefaultTone={setComposeTone}
        onOpenShortcuts={() => {
          setDrawer("none");
          setShortcutsOpen(true);
        }}
        libraryLocation={libraryAdmin.libraryLocation}
        snapshots={libraryAdmin.snapshots}
        selectedSnapshot={libraryAdmin.selectedSnapshot}
        setSelectedSnapshot={libraryAdmin.setSelectedSnapshot}
        jumpToUpdate={jumpToUpdate}
        onJumpedToUpdate={() => setJumpToUpdate(false)}
        latestRelease={latestRelease}
        onReleaseInfo={setLatestRelease}
        autoTabClick={autoTabClick}
        setAutoTabClick={setAutoTabClick}
        studioTone={libraryAdmin.studioTone}
        setStudioTone={libraryAdmin.setStudioTone}
        toneSources={libraryAdmin.toneSources}
        desktopTray={desktopTray}
        setDesktopTray={setDesktopTray}
        withDesktopSave={withDesktopSave}
        perform={perform}
        message={message}
        scheduleLibraryDirectory={libraryAdmin.scheduleLibraryDirectory}
        cleanupUnusedAudio={libraryAdmin.cleanupUnusedAudio}
        exportLibraryBackup={libraryAdmin.exportLibraryBackup}
        triggerRestoreZip={() => platform.androidPractice ? restoreZipRef.current?.click() : libraryAdmin.pickDesktopLibraryBackup()}
        createManualSnapshot={libraryAdmin.createManualSnapshot}
        restoreSelectedSnapshot={libraryAdmin.restoreSelectedSnapshot}
        importLegacyBacking={libraryAdmin.importLegacyBacking}
        onMigrateLegacyDirectory={() => {
          void pickLegacyWpfDirectory().then((dir) => {
            if (dir) {
              setDrawer("none");
              runLegacyDirectoryMigration(dir);
            }
          });
        }}
        changeSoundFont={libraryAdmin.changeSoundFont}
      />
    </Suspense>
  );

  const tabWorkbenchNode = tabTarget !== null && current ? (
    <Suspense fallback={lazyFallback}>
      <TabWorkbench
        key={`${openedVersion}-${tabTarget}-${tabInitialBar}`}
        inline={!mobileTask}
        backLabel={returnToPracticeRef.current ? "返回练琴" : "返回谱面"}
        initialSection={tabTarget}
        initialBar={tabInitialBar}
        initialTone={composeTone}
        onToneChange={changeGuitarTone}
        hasBacking={!!current.backing}
        feedback={mode === "compose" ? status : undefined}
        history={current.history}
        moveHistory={history}
        score={current.score}
        busy={busy}
        message={message}
        close={() => {
          setTabTarget(null);
          tabSyncHintShownRef.current = false;
          if (returnToPracticeRef.current) {
            returnToPracticeRef.current = false;
            const returnTarget = practiceReturnTargetRef.current;
            practiceReturnTargetRef.current = null;
            const latest = useSession.getState().current;
            if (latest && returnTarget && returnTarget.id === latest.id && latest.score.TabSections[returnTarget.section]) {
              const maxBar = Math.max(0, (latest.score.TabSections[returnTarget.section]?.Bars.length ?? 1) - 1);
              const safeBar = Math.min(returnTarget.bar, maxBar);
              updatePracticeTabCursor({
                id: latest.id,
                revision: latest.revision,
                section: returnTarget.section,
                bar: safeBar,
                column: 0,
              });
              setChosenSection(returnTarget.section);
              setRevealTab(returnTarget.section);
              switchMode("practice");
              message(`已返回练琴位置（第 ${safeBar + 1} 小节）。`);
            } else {
              switchMode("practice");
              message("已返回练琴。");
            }
          }
        }}
        loadMidiSteps={(section) => invoke("tab_midi_steps", { id: current.id, revision: current.revision, section })}
        startPreview={(options) => perform(async () => {
          await playAndroidTabPreview("editor-tab", current.id, (generation) => invoke("start_tab_preview", {
            generation,
            request: {
              id: current.id, revision: current.revision, fromEditor: true, ...options,
              clickVolume: autoTabClick ? readPracticeGain("metronome") : null,
            },
          }));
          return true as const;
        })}
        stopPreview={() => perform(async () => { await invoke("stop_tab_preview"); return true as const; })}
        commitTab={async (edit) => {
          const selected = useSession.getState().current;
          const revision = selected?.revision;
          const edited = await mutateState("edit_tab", { edit }, "已保存六线谱。");
          if (edited && edited.revision !== revision && selected?.backing && STRUCTURAL_TAB_EDIT_KINDS.has(edit.kind) && !tabSyncHintShownRef.current) {
            tabSyncHintShownRef.current = true;
            toast("六线谱结构已变化，练琴时建议核对伴奏对齐。", { duration: 4500 });
          }
          return edited && { ...edited, changed: edited.revision !== revision };
        }}
      />
    </Suspense>
  ) : null;

  return (
    <NearbyProvider>
    <StudioInspectorHostProvider host={inspectorHost} mobile={mobileTask} onCountChange={setInspectorCount}>
    <div className="flex h-full flex-col overflow-clip bg-[var(--canvas)] text-foreground"
      data-android-layout={androidLayout}
      data-mobile-task={mobileTask || undefined}
      data-android-settings={androidSettingsOpen || undefined}
      onClick={(event) => {
        // Pointer selection should not turn Space into a second click on a song,
        // beat control or fret. Preserve native keyboard activation and menus.
        if (androidSettingsOpen || !event.detail || (mode !== "practice" && mode !== "drill")) return;
        const button = event.target instanceof Element ? event.target.closest("button") : null;
        if (button && button === document.activeElement &&
          !button.closest('dialog,[role=dialog]:not([data-dock-popover=nonmodal]),[role=menu],[aria-haspopup],[role=tab],[role=combobox]')) {
          viewport.scoreScroll.current?.focus({ preventScroll: true });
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
        if (file && !busy) scoreIo.importFile(file);
      }}>
      {/* Hidden global file inputs */}
      <input ref={importFileRef} id="file" type="file" hidden accept=".json,.db,.zip,.xianpu,.xianpupack,.lrc,.txt,.gp3,.gp4,.gp5,.gpx,.gp,.png,.jpg,.jpeg,.webp" onChange={scoreIo.importScore} />
      <input ref={legacyDbRef} id="legacy-backup" type="file" hidden accept=".db,.json" onChange={scoreIo.importBackup} />
      {platform.androidPractice && <input ref={libraryAdmin.soundFontPicker} type="file" hidden
        accept=".sf2,application/octet-stream" onChange={libraryAdmin.acceptSoundFontUpload} />}
      <input ref={restoreZipRef} id="restore-library-backup" type="file" hidden accept=".zip" onChange={libraryAdmin.restoreLibraryBackup} />

      <StudioHeader
        mode={mode}
        practiceFullscreen={practiceFullscreen}
        hiddenForSettings={androidSettingsOpen}
        compactAndroid={singlePane}
        sidebarOpen={sidebarOpen}
        setSidebarOpen={setSidebarOpenManual}
        libraryCount={libraryAdmin.libraryCount}
        current={current}
        busy={busy}
        menu={menu}
        setMenu={setMenu}
        drawer={drawer}
        isDark={isDark}
        toggleTheme={toggleTheme}
        toggleDrawer={toggleDrawer}
        onOpenCommandPalette={() => setCommandOpen(true)}
        onTriggerImportFile={() => importFileRef.current?.click()}
        onTriggerLegacyDb={() => legacyDbRef.current?.click()}
        onOpenAiImport={() => { setFretboardSolo(undefined); setArrangeCurrentSong(false); toggleDrawer("ai"); }}
        onCreateBlank={libraryAdmin.createBlankScore}
        onHistory={(action) => void history(action)}
        undoLabel={current && historyLabels.scoreId === current.id ? historyLabels.undo[historyLabels.undo.length - 1] : undefined}
        redoLabel={current && historyLabels.scoreId === current.id ? historyLabels.redo[historyLabels.redo.length - 1] : undefined}
        saveStatus={composeSaveStatus}
        onSaveCurrent={saveCurrentScore}
        perform={perform}
        layout={layout}
        printLayout={printLayout}
        diagramsPending={diagramsPending}
        onExportFile={(ext) => scoreIo.exportFile(ext)}
        canStepSong={canStepSong}
        onStepSong={stepSong}
        songScope={songScope}
        onClearSongFilters={clearAllSongFilters}
        onOpenRehearsalSetlist={() => { closeSideDrawers(); rehearsal.setOpen(true); }}
      />

      <div className="studio-workspace-shell flex min-h-0 flex-1 overflow-hidden" data-settings-page={androidSettingsOpen || undefined}>
        {!phoneNav && !(mode === "practice" && practiceFullscreen) && <WorkspaceNav compactRail={androidLayout === "short"} openSettings={() => toggleDrawer("settings")} openShortcuts={() => setShortcutsOpen(true)} update={latestRelease?.hasUpdate ? latestRelease.latestVersion : undefined} mode={mode} switchMode={switchMode} settingsActive={androidSettingsOpen || desktopSettingsOpen} inlineSettings />}
        {sidebarOpen && !(mode === "practice" && practiceFullscreen) && (
          <LibrarySidebar
            mode={mode}
            busy={busy}
            current={current}
            width={libraryWidth}
            onResize={resizeLibrary}
            query={query}
            onQueryChange={setQuery}
            favoritesOnly={favoritesOnly}
            onToggleFavorites={() => { setCategory(""); setFavoritesOnly((v) => !v); }}
            backingOnly={backingOnly}
            onToggleBackingOnly={() => setBackingOnly((v) => !v)}
            sort={librarySort}
            onSortChange={handleLibrarySortChange}
            onResetFilters={() => { setFavoritesOnly(false); setBackingOnly(false); setCategory(""); }}
            category={category}
            onSelectCategory={(item) => { setFavoritesOnly(false); setCategory((c) => c === item ? "" : item); }}
            categoryCounts={libraryAdmin.categoryCounts}
            libraryCount={libraryAdmin.libraryCount}
            favoriteCount={libraryAdmin.favoriteCount}
            backingCount={libraryAdmin.backingCount}
            rows={libraryAdmin.rows}
            recentSongs={recentSongs}
            libraryResultsRef={libraryResults}
            onScrollTopChange={(top) => { libraryScroll.current.top = top; }}
            onOpenScore={(id) => void libraryAdmin.openLibraryScore(id).then((opened) => {
              if (opened && singlePane) setSidebarOpen(false);
            })}
            onCreateBlank={libraryAdmin.createBlankScore}
            onLibraryAction={(id, action) => void libraryAdmin.libraryAction(id, action)}
            onToggleCurrentFavorite={() => void mutate("set_score_favorite", { favorite: !score?.Favorite },
              score?.Favorite ? "已取消收藏。" : "已收藏曲谱。")}
            onChangeCategory={libraryAdmin.changeLibraryCategory}
            onOpenNewCategory={() => libraryAdmin.setNewCategory("")}
            onAllowDrop={libraryAdmin.allowLibraryDrop}
            onDropSong={libraryAdmin.placeLibrarySong}
          />
        )}

        <div className="studio-workspace-content flex min-h-0 min-w-0 flex-1 flex-col" inert={androidSettingsOpen}>
          {desktopSettingsOpen ? (
            <StudioInlineView
              label="设置与曲库备份"
              backLabel="返回工作区"
              busy={busy}
              feedback={status}
              onBack={() => { if (!busy) setDrawer("none"); }}
            >
              {settingsContent}
            </StudioInlineView>
          ) : inlineTabEditorOpen ? tabWorkbenchNode : null}
          <main ref={viewport.scoreScroll} tabIndex={-1} hidden={fullCanvasInlineOpen} className={`${fullCanvasInlineOpen ? "hidden" : "flex"} min-h-0 min-w-0 flex-1 flex-col overflow-y-auto ${mode === "drill" || mode === "theory" ? "bg-card" : mode === "practice" ? "px-4 pt-3 pb-24" : "px-4 py-2.5"}`}>
            {scoreIo.guitarPro && (
              <form className="guitar-pro-track" onSubmit={(event) => {
                event.preventDefault();
                const index = Number(new FormData(event.currentTarget).get("track"));
                if (scoreIo.guitarPro) void perform(() => scoreIo.importGuitarProTrack(scoreIo.guitarPro!, index));
              }}>
                <label>Guitar Pro 轨道 <NativeSelect name="track" disabled={busy}>
                  {scoreIo.guitarPro.tracks.map((staff, index) => (
                    <option key={index} value={index}>
                      {staff.track.index + 1} · {staff.track.name.trim() || "吉他"} · {staff.bars.length} 小节
                    </option>
                  ))}
                </NativeSelect></label>
                <Button type="submit" disabled={busy}>导入并练习</Button>
                <Button type="button" variant="outline" disabled={busy} onClick={() => {
                  scoreIo.setGuitarPro(undefined);
                  message("已取消 Guitar Pro 导入。");
                }}>取消</Button>
              </form>
            )}

            {mode === "drill" && (
              <Suspense fallback={lazyFallback}>
                <TheoryStudio key="mode-drill" mode="drill" initialPanel="drill"
                  initialTone={composeTone}
                  onToneChange={(next) => { setComposeTone(next); localStorage.setItem("stringnote.composeTone", next); }}
                  insertDrill={current && !busy ? async (source) => {
                    const updated = await mutate("edit_tab", { edit: { kind: "insertSection", source, placement: { kind: "outro" } } },
                      "练习六线谱已插入当前曲谱末尾，可撤销。");
                    if (updated) { setRevealTab(updated.TabSections.length - 1); switchMode("compose"); }
                  } : undefined}
                  songContext={{ key: current?.score.SelectedKey || current?.score.OriginalKey, capo: current?.score.Capo, fingeringKey: !!current?.score.SelectedKey }}
                  close={() => switchMode("compose")} message={message} saveDrill={(drill) => {
                    void perform(async () => {
                      const bytes = new TextEncoder().encode(JSON.stringify(drill));
                      open(await invokeBinary<OpenScore>("import_score", bytes));
                      refreshLibrary();
                      message("练习六线谱已存入曲库。");
                    });
                  }} />
              </Suspense>
            )}

            {mode === "theory" && (
              <Suspense fallback={lazyFallback}>
                <TheoryStudio key="mode-theory" mode="theory"
                  initialPanel={inspectChord ? "anatomy" : songGroove ? "groove" : "lessons"}
                  initialChord={inspectChord}
                  initialTone={composeTone}
                  onToneChange={(next) => { setComposeTone(next); localStorage.setItem("stringnote.composeTone", next); }}
                  songGroove={songGroove}
                  onOpenTuner={() => toggleDrawer("tuner")}
                  songContext={{ key: current?.score.SelectedKey || current?.score.OriginalKey, capo: current?.score.Capo, fingeringKey: !!current?.score.SelectedKey }}
                  deckBridge={{ currentTitle: current ? current.score.Title || "未命名曲谱" : undefined, busy, transfer: scoreIo.transferDeckToScore }}
                  onSoloFromFretboard={(context) => { setArrangeCurrentSong(false); setFretboardSolo(context); setDrawer("ai"); }}
                  canInsertGrooveInterlude={!!current?.score.Lines.length}
                  insertGroove={songGroove && current ? async (source, kind) => {
                    const placement = kind === "interlude"
                      ? { kind, afterLine: Math.min(3, current.score.Lines.length - 1) } : { kind };
                    const updated = await mutate("edit_tab", { edit: { kind: "insertSection", source, placement } },
                      `已插入伴奏六线谱，共 ${source.Bars.length} 小节，可撤销。`);
                    if (updated) { setRevealTab(updated.TabSections.length - 1); switchMode("compose"); }
                  } : undefined}
                  close={() => switchMode("compose")} message={message} saveDrill={(drill) => {
                    void perform(async () => {
                      const bytes = new TextEncoder().encode(JSON.stringify(drill));
                      open(await invokeBinary<OpenScore>("import_score", bytes));
                      refreshLibrary();
                      message("练习六线谱已存入曲库。");
                    });
                  }} />
              </Suspense>
            )}

            {(mode === "compose" || mode === "practice") && (
              current ? (
                <div className="mx-auto flex w-full max-w-[1140px] flex-col gap-2.5">
                  {mode === "compose" && (
                    <AndroidDisclosure key={current.id} compact={mobileTask} label="写谱工具"
                      hint="改词 · 和弦 · 编排 · 排版" forceOpen={composeTab !== "none" || tabToolsOpen || Boolean(lineArrangement)}>
                    <ComposeToolbar
                      compactAndroid={mobileTask}
                      categories={libraryAdmin.categories}
                      arrangementControl={
                        <ScoreArrangement key={`${openedVersion}-${lineArrangement?.seq ?? 0}`}
                          score={current.score} busy={busy} feedback={status} initialPanel={lineArrangement?.panel}
                          onPanelClose={() => setLineArrangement(undefined)}
                          focusLine={lineArrangement?.line ?? focusLine?.index}
                          previewEdits={(edits) => perform(() => invoke<Score>("preview_lyric_structure",
                            { id: current.id, revision: current.revision, edits }))}
                          edit={async (edit, reveal) => {
                            const changed = await mutate("edit_lyric_structure", { edit }, edit.kind === "batch" ? "已应用段落编排。"
                              : edit.kind === "insertPart" ? "已插入段落。"
                              : edit.kind === "setPartRepeat" ? "已保存段落反复次数。"
                              : edit.kind === "foldDuplicatePart" ? "已将重复段折为反复引用。"
                              : edit.kind === "setPartTitle" ? (edit.title.trim() ? "已更新段落标题。" : "已并入上一段。")
                              : edit.kind === "remove" ? "已移除反复引用行。"
                              : edit.kind === "autoSegment" ? ({ score: nextScore }) => {
                                const count = nextScore.Lines.filter((line, index) => line.PartTitle !== current.score.Lines[index].PartTitle).length;
                                return count ? `已识别并标记 ${count} 处段落起点。` : "没有发现需要新增的段落起点。";
                              }
                              : edit.kind === "stackParts" || edit.kind === "stackSelectedParts" ? "已合并为叠行歌词。"
                              : edit.kind === "copyPartChords" ? "已复制和弦到勾选段。"
                              : edit.kind === "updateStackedRows" ? "已保存叠行歌词。"
                              : edit.kind === "expandStacked" ? "已按遍次展开叠行歌词。" : "已调整段落顺序。");
                            if (changed && reveal !== undefined) {
                              setRevealLine(reveal);
                              setFocusLine((previous) => ({ index: reveal, seq: (previous?.seq ?? 0) + 1 }));
                            }
                            return changed;
                          }}
                          action={(action) => {
                            if (action === "batch") { closeSideDrawers(); void libraryAdmin.libraryAction(current.id, "lyrics"); }
                            else if (action === "compact") libraryAdmin.compactSongLyrics(current);
                            else if (action === "tab") setTabToolsOpen(true);
                            else setTransposeOpen(true);
                          }} />
                      }
                      tabSection={tabSection}
                      selectSection={setChosenSection}
                      current={current}
                      busy={busy}
                      status={status}
                      openedVersion={openedVersion}
                      stamp={stamp}
                      setStamp={setStamp}
                      lyricTool={lyricTool}
                      setLyricTool={setLyricTool}
                      pickedChord={pickedChord}
                      setPickedChord={setPickedChord}
                      paletteLabel={paletteLabel}
                      customKey={customKey}
                      palette={palette}
                      customChords={allCustomChords}
                      composeVoicings={composeVoicings}
                      setEditingPaletteChord={(entry) => { if (entry) closeSideDrawers(); setEditingPaletteChord(entry); }}
                      onRemoveCustomChord={async (key, name) => {
                        let ok = false;
                        try {
                          const updated = await invoke<CustomPaletteChord[]>("remove_library_custom_chord", { key, name });
                          setLibraryCustomChords(updated);
                          ok = true;
                        } catch { /* ignore if not in library */ }
                        if (current.score.CustomChordPalette?.some((e) => e.key.toLowerCase() === key.toLowerCase() && e.name.toLowerCase() === name.toLowerCase())) {
                          const mutated = await mutate("remove_score_palette_chord", { key, name }, `已从 ${key} 调移除自定义和弦「${name}」。`);
                          ok = ok || Boolean(mutated);
                        } else if (ok) {
                          message(`已从整库 ${key} 调移除自定义和弦「${name}」。`);
                        }
                        return ok;
                      }}
                      setAddingChord={(next) => {
                        setAddingChord((prev) => {
                          const resolved = typeof next === "function" ? next(prev) : next;
                          if (resolved) closeSideDrawers();
                          return resolved;
                        });
                      }}
                      columnMode={columnMode}
                      chordDisplay={chordDisplay}
                      overview={overview}
                      composeTone={composeTone}
                      setComposeTone={(next) => {
                        const resolved = typeof next === "function" ? next(composeTone) : next;
                        changeGuitarTone(resolved);
                      }}
                      onOptimizeVoicings={optimizeComposeVoicings}
                      setChordToolbar={setChordToolbar}
                      tabToolsOpen={tabToolsOpen}
                      setTabToolsOpen={setTabToolsOpen}
                      focusLine={focusLine}
                      previewedTab={previewedTab}
                      onInsertTabSection={insertTabSection}
                      onOpenSongGroove={() => {
                        void import("@/theory-groove").then(({ scoreGrooveProgression }) => {
                          setSongGroove(scoreGrooveProgression(current.score));
                          switchMode("theory");
                        });
                      }}
                      onOpenAiSolo={() => { setFretboardSolo(undefined); setArrangeCurrentSong(true); setDrawer("ai"); }}
                      onTogglePaperTabPreview={togglePaperTabPreview}
                      onSelectTabTarget={(section) => openTabEditorAt(section, 0)}
                      onOpenBulkLyrics={() => { closeSideDrawers(); void libraryAdmin.libraryAction(current.id, "lyrics"); }}
                      onEnterPractice={() => switchMode("practice")}
                      composeTab={composeTab}
                      setComposeTab={setComposeTab}
                      layout={layout}
                      printFitsPng={printLayout?.fitsPng}
                      readingMode={readingMode}
                      onChangeReadingMode={handleReadingModeChange}
                      paged={viewport.paged}
                      a4={viewport.a4}
                      setA4={viewport.setA4}
                      pageIndex={viewport.pageIndex}
                      onTurnScorePage={viewport.turnScorePage}
                      mutate={mutate}
                    />
                    </AndroidDisclosure>
                  )}
                  <ScorePaperStage
                    categories={libraryAdmin.categories}
                    saveFingeringSuggestion={async (entry) => {
                      try {
                        const result = await invoke<CustomPaletteChord[]>("save_library_fingering_suggestion", { entry });
                        setLibraryCustomChords(result);
                        message("已应用这一处，并加入常用候选。");
                      } catch (err) {
                        message("已应用这一处，常用候选未更新：" + String(err), true);
                      }
                    }}
                    compactAndroid={mobileTask}
                    mode={mode}
                    current={current}
                    busy={busy}
                    status={status}
                    openedVersion={openedVersion}
                    paged={viewport.paged}
                    pageIndex={viewport.pageIndex}
                    setPage={viewport.setPage}
                    activeZoom={viewport.activeZoom}
                    layout={layout}
                    paperViewport={viewport.paperViewport}
                    canvas={viewport.canvas}
                    focusLine={focusLine}
                    setFocusLine={setFocusLine}
                    setLineArrangement={setLineArrangement}
                    setRevealLine={setRevealLine}
                    setRevealTab={setRevealTab}
                    tabTarget={tabTarget}
                    setTabTarget={(next) => {
                      if (typeof next === "number") setTabInitialBar(0);
                      setTabTarget(next);
                    }}
                    tabSection={tabSection}
                    practiceTabActive={practiceTransport.kind === "tab"}
                    previewedTab={previewedTab}
                    clearPaperTabPreview={clearPaperTabPreview}
                    onSyncPaperTabPaused={syncPaperTabPaused}
                    onTabPositionChange={handleTabPositionChange}
                    onSeekPaperTabBar={seekPaperTabBar}
                    chordToolbar={chordToolbar}
                    pickedChord={pickedChord}
                    setPickedChord={setPickedChord}
                    palette={palette}
                    stamp={stamp}
                    composeVoicings={composeVoicings}
                    composeTone={composeTone}
                    lyricTool={lyricTool}
                    setLyricTool={setLyricTool}
                    practiceScroll={practiceScroll}
                    onOpenHarmony={() => toggleDrawer("harmony")}
                    onOpenTranspose={() => setTransposeOpen(true)}
                    onOptimizeVoicings={optimizeComposeVoicings}
                    onInsertTabSection={insertTabSection}
                    onOpenLyricEditor={() => setComposeTab("score")}
                    onOpenBulkLyricsEditor={() => { closeSideDrawers(); void libraryAdmin.libraryAction(current.id, "lyrics"); }}
                    onOpenAiImport={() => { setFretboardSolo(undefined); setArrangeCurrentSong(false); setDrawer("ai"); }}
                    onTogglePaperTabPreview={togglePaperTabPreview}
                    onRemovePaperTab={removePaperTab}
                    onSaveHeader={saveScoreHeader}
                    onLyricDraftChange={handleLyricDraftChange}
                    mutate={mutate}
                    message={message}
                  />
                </div>
              ) : (
                <StudioWelcome
                  busy={busy}
                  onImportFile={() => importFileRef.current?.click()}
                  onCreateBlank={libraryAdmin.createBlankScore}
                  onOpenTheory={() => switchMode("theory")}
                />
              )
            )}
          </main>

          {mode === "practice" && !fullCanvasInlineOpen && (
            <PracticeDock
              compactAndroid={mobileTask}
              rehearsalControls={<RehearsalTransport setlist={rehearsal} currentId={current?.id} busy={busy} step={stepSong} />}
              zoomControls={mobileTask ? zoomControls : undefined}
              pageControls={mobileTask ? practicePageControls : undefined}
              tabSection={tabSection}
              selectSection={setChosenSection}
              previewing={previewedTab?.id === current?.id && !!previewedTab}
              previewPaused={previewedTab?.id === current?.id && Boolean(previewedTab?.paused)}
              tabPreparing={tabPreviewPreparing}
              toggleTab={() => {
                if (previewedTab?.id === current?.id && previewedTab) {
                  void togglePaperTabPause(previewedTab.section);
                } else {
                  const resumeBar = current
                    && practiceTabCursorRef.current?.id === current.id
                    && practiceTabCursorRef.current.revision === current.revision
                    && practiceTabCursorRef.current.section === tabSection
                    ? practiceTabCursorRef.current.bar
                    : undefined;
                  void startPaperTabPreview(tabSection, resumeBar);
                }
              }}
              stopTab={() => {
                updatePracticeTabCursor(null);
                void stopPaperTabPreview();
              }}
              current={current}
              rows={libraryAdmin.rows}
              busy={busy}
              openedVersion={openedVersion}
              composeTone={composeTone}
              onToneChange={changeGuitarTone}
              autoTabClick={autoTabClick}
              practicePrimaryMode={practicePrimaryMode}
              setPracticePrimaryMode={setPracticePrimaryMode}
              onTogglePrimaryScroll={togglePrimaryPracticeScroll}
              practiceScroll={practiceScroll}
              setPracticeScroll={setPracticeScroll}
              practiceScrollSpeed={practiceScrollSpeed}
              setPracticeScrollSpeed={setPracticeScrollSpeed}
              practiceMixerOpen={practiceMixerOpen}
              setPracticeMixerOpen={setPracticeMixerOpen}
              canPracticeFullscreen={canPracticeFullscreen}
              practiceFullscreen={practiceFullscreen}
              onChangeFullscreen={changePracticeFullscreen}
              readingMode={readingMode}
              onChangeReadingMode={handleReadingModeChange}
              onOpenTuner={() => toggleDrawer("tuner")}
              onSyncScoreBpm={(bpm) => void saveScoreHeader({ kind: "bpm", value: bpm })}
              onOpenShortcuts={() => setShortcutsOpen(true)}
              onEditFromPractice={editFromPractice}
              onAttachBacking={scoreIo.attachBacking}
              onDetachBacking={scoreIo.detachBacking}
              onExportPack={() => scoreIo.exportFile("xianpu.zip")}
              onExitPractice={() => switchMode("compose")}
              perform={perform}
              message={message}
            />
          )}
        </div>
        <div ref={setInspectorHost} className={desktopSettingsOpen || androidSettingsOpen ? "hidden" : "studio-inspector-host contents"} />
        {androidSettingsOpen && <AndroidSettingsPage busy={busy} close={() => { if (!busy) setDrawer("none"); }}>{settingsContent}</AndroidSettingsPage>}
      </div>

      {/* Modals & Workbenches */}
      {mode === "practice" && rehearsal.open && (
        <RehearsalSetlistDialog setlist={rehearsal} currentId={current?.id}
          busy={busy} openSong={libraryAdmin.openLibraryScore} />
      )}
      <LibraryDialogs
        busy={busy}
        status={status}
        current={current}
        categories={libraryAdmin.categories}
        categoryCounts={libraryAdmin.categoryCounts}
        newCategory={libraryAdmin.newCategory}
        setNewCategory={libraryAdmin.setNewCategory}
        onCreateCategory={(label) => {
          void perform(async () => {
            await invoke("create_library_category", { label });
            refreshLibrary();
            libraryAdmin.setNewCategory(undefined);
            message(`已新建分类「${label}」。`);
          });
        }}
        libraryDelete={libraryAdmin.libraryDelete}
        setLibraryDelete={libraryAdmin.setLibraryDelete}
        onConfirmDelete={(id) => void libraryAdmin.libraryAction(id, "delete", true)}
        libraryEdit={libraryAdmin.libraryEdit}
        setLibraryEdit={libraryAdmin.setLibraryEdit}
        onSubmitEdit={async (edit) => {
          if (current?.id === edit.id) {
            const updated = edit.kind === "lyrics"
              ? await mutate("edit_lyric_structure", { edit: { kind: "replaceAllLyrics", text: edit.text } }, "已保存歌词。", edit)
              : await mutate("edit_score_details", ({ score: activeScore }) => ({ details: {
                title: edit.kind === "rename" ? edit.text : activeScore.Title,
                artist: activeScore.Artist ?? "",
                category: edit.kind === "category" ? edit.text : activeScore.Category ?? "",
              } }), edit.kind === "rename" ? "已重命名曲谱。" : "已更新曲谱分类。", edit);
            return Boolean(updated);
          }
          const saved = await perform(async () => {
            if (edit.kind === "lyrics") {
              await invoke<ScoreState>("edit_lyric_structure", {
                id: edit.id,
                revision: edit.revision,
                edit: { kind: "replaceAllLyrics", text: edit.text },
              });
              message(`已保存《${edit.title || "未命名曲谱"}》的歌词。`);
            } else {
              await invoke<ScoreState>("edit_score_details", {
                id: edit.id,
                revision: edit.revision,
                details: {
                  title: edit.kind === "rename" ? edit.text : edit.title,
                  artist: edit.artist ?? "",
                  category: edit.kind === "category" ? edit.text : (edit.category ?? ""),
                },
              });
              message(edit.kind === "rename" ? `已重命名为《${edit.text.trim()}》。` : "已更新曲谱分类。");
            }
            refreshLibrary();
            return true;
          });
          return Boolean(saved);
        }}
        onQuickMoveCategory={async (edit, item, value) => {
          if (edit.kind !== "category") return false;
          if (current?.id === edit.id) {
            const updated = await mutate("edit_score_details", ({ score: activeScore }) => ({ details: {
              title: activeScore.Title, artist: activeScore.Artist ?? "", category: value,
            } }), `已移动到「${item}」。`, edit);
            return Boolean(updated);
          }
          const saved = await perform(async () => {
            await invoke<ScoreState>("edit_score_details", {
              id: edit.id,
              revision: edit.revision,
              details: {
                title: edit.title,
                artist: edit.artist ?? "",
                category: value,
              },
            });
            refreshLibrary();
            message(`已将《${edit.title || "未命名曲谱"}》移动到「${item}」。`);
            return true;
          });
          return Boolean(saved);
        }}
      />

      {transposeOpen && current && mode === "compose" && (
        <Suspense fallback={null}>
          <TransposeScoreDialog key={openedVersion} currentKey={paletteLabel} busy={busy} feedback={status}
            close={() => setTransposeOpen(false)}
            transpose={(edit) => mutate("transpose_score", { edit }, ({ score: updated }) => `已移调至 ${updated.SelectedKey}。`)} />
        </Suspense>
      )}

      {(addingChord || editingPaletteChord) && current && mode === "compose" && (
        <AddPaletteChord key={openedVersion} keyName={customKey} initial={editingPaletteChord} tone={composeTone} busy={busy} feedback={status}
          nonstandardTuning={hasNonstandardChordTuning(current.score)}
          close={() => { setAddingChord(false); setEditingPaletteChord(undefined); }}
          save={async (entry) => {
            try {
              const savedLibrary = await invoke<CustomPaletteChord[]>("save_library_custom_chord", { entry });
              setLibraryCustomChords(savedLibrary);
            } catch (err) {
              message(`保存整库自定义和弦失败：${String(err)}`, true);
              return false;
            }
            const scoreEntry = { key: entry.key, name: entry.name, frets: entry.frets };
            if (!await mutate("add_score_palette_chord", { entry: scoreEntry }, `已保存 ${entry.name} 至整库与当前曲谱（${entry.key} 调）。`)) return false;
            setPickedChord(entry.name);
            setLyricTool(false);
            return true;
          }} />
      )}

      {legacyPrompt && (
        <LegacyMigrationDialog
          detection={legacyPrompt}
          busy={busy}
          feedback={status}
          onMigrate={(dir) => runLegacyDirectoryMigration(dir)}
          onPickOther={() => {
            void pickLegacyWpfDirectory().then((dir) => {
              if (dir) runLegacyDirectoryMigration(dir);
            });
          }}
          onDismiss={() => {
            localStorage.setItem("stringnote.legacyMigrationDismissed", "dismissed");
            setLegacyPrompt(null);
          }}
        />
      )}

      {paperTabDelete && (
        <ConfirmDialog
          label="删除六线谱"
          confirmLabel="删除段落"
          busy={busy}
          feedback={status}
          close={() => setPaperTabDelete(null)}
          onConfirm={confirmRemovePaperTab}
        >
          确定删除六线谱段落「<strong>{paperTabDelete.title || "未命名段落"}</strong>」吗？删除后可通过撤销恢复。
        </ConfirmDialog>
      )}

      {clipboardShare && (
        <ClipboardShareDialog
          candidate={clipboardShare}
          busy={busy}
          feedback={status}
          onClose={() => setClipboardShare(null)}
          onImport={async () => {
            const target = clipboardShare.score;
            if (!(await flushLyricDraft())) return;
            void perform(async () => {
              const bytes = new TextEncoder().encode(JSON.stringify(target));
              open(await invokeBinary<OpenScore>("import_score", bytes));
              switchMode("compose");
              refreshLibrary();
              setClipboardShare(null);
              message(`已从剪贴板导入曲谱《${target.Title?.trim() || "未命名曲谱"}》。`);
            });
          }}
        />
      )}

      {mobileTask && tabWorkbenchNode}

      {drawer !== "none" && !androidSettingsOpen && (drawer !== "harmony" || mode === "compose" || mode === "practice") && (
        <StudioDrawerDialog
          drawer={drawer}
          mode={mode}
          mobileTask={mobileTask}
          androidPractice={platform.androidPractice}
          current={current}
          busy={busy}
          drawerBusy={drawerBusy}
          status={status}
          composeTone={composeTone}
          shareInitialTab={shareInitialTab}
          arrangeCurrentSong={arrangeCurrentSong}
          fretboardSolo={fretboardSolo}
          settingsContent={settingsContent}
          setDrawer={setDrawer}
          setDrawerBusy={setDrawerBusy}
          setInspectChord={setInspectChord}
          setRevealTab={setRevealTab}
          switchMode={switchMode}
          perform={perform}
          mutate={mutate}
          open={open}
          refreshLibrary={refreshLibrary}
          onImportFile={scoreIo.importFile}
          onExportScore={() => scoreIo.exportFile("xianpu.json")}
          message={message}
        />
      )}

      {commandOpen && (
        <Suspense fallback={null}>
          <CommandPalette
            open={commandOpen}
            onClose={() => setCommandOpen(false)}
            mode={mode}
            songs={libraryAdmin.rows}
            hasScore={Boolean(current)}
            isDark={isDark}
            onSelectSong={libraryAdmin.openLibraryScore}
            onSwitchMode={switchMode}
            onAction={(action) => {
              if (action === "theme") toggleTheme();
              else if (action === "new") libraryAdmin.createBlankScore();
              else if (action === "shortcuts") setShortcutsOpen(true);
              else if (action === "harmony" && mode !== "compose" && mode !== "practice") {
                switchMode("compose");
                setDrawer("harmony");
              } else toggleDrawer(action);
            }}
          />
        </Suspense>
      )}
      {shortcutsOpen && (
        <Suspense fallback={null}>
          <ShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
        </Suspense>
      )}
      <NearbyIncomingPrompt busy={busy} shareDialogOpen={drawer === "share"}
        onOpenLanShare={() => { if (!checkPublishedScore()) return; setShareInitialTab("lan"); setDrawer("share"); }}
        onImported={refreshLibrary} message={message} />
      <Toaster theme={isDark ? "dark" : "light"} position={mobileTask ? "top-center" : undefined} />

      <footer data-mobile-quiet={androidSettingsOpen || (mobileTask && mode !== "compose") || undefined} className="studio-status flex h-8 shrink-0 items-center justify-between border-t border-border bg-card px-4 text-xs">
        <p id="status" role="status" data-error={footerStatus.error} title={footerStatus.text} className={`m-0 truncate ${mobileTask ? "sr-only" : ""} ${footerStatus.error ? "text-destructive" : "text-muted-foreground"}`}>{footerStatus.text}</p>
        <div className="flex min-w-0 items-center gap-2 text-muted-foreground">
          {mode === "practice" && !mobileTask && rehearsal.active && rehearsal.neighbors.next && (
            <span className="max-w-48 truncate text-[11px] text-muted-foreground"
              title={`曲单下一首：${rehearsal.titles.get(rehearsal.neighbors.next)?.trim() || "未命名曲谱"}`}>
              下一首：{rehearsal.titles.get(rehearsal.neighbors.next)?.trim() || "未命名曲谱"}
            </span>
          )}
          {!mobileTask && !fullCanvasInlineOpen && practicePageControls}
          {(mode === "compose" || mode === "practice") && !fullCanvasInlineOpen && (!mobileTask || mode === "compose") && zoomControls}
        </div>
      </footer>
      {phoneNav && !(mode === "practice" && practiceFullscreen) && <WorkspaceNav bottom
        mode={mode} switchMode={switchMode} openSettings={() => toggleDrawer("settings")} inlineSettings settingsActive={androidSettingsOpen} />}
    </div>
    </StudioInspectorHostProvider>
    </NearbyProvider>
  );
}
