import { NearbyIncomingPrompt, NearbyProvider } from "@/components/nearby-foreground";
import { AndroidSettingsPage, useAndroidSettingsBack } from "@/platform/android-settings-page";
import { AndroidDisclosure } from "@/platform/android-disclosure";
import { invokeBinary } from "@/platform/binary-ipc";
import { getAppVersion } from "@/app-version";
import { invoke } from "@tauri-apps/api/core";
import { ChevronLeft, ChevronRight, FilePlus2, FolderOpen, Guitar, Mic, QrCode, Sparkles, ZoomIn, ZoomOut } from "lucide-react";
import { toast } from "sonner";
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AddPaletteChord } from "@/components/add-palette-chord";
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
import { StudioDialog } from "@/components/studio-dialog";
import { StudioHeader, WorkspaceNav } from "@/components/studio-header";
import { ScoreArrangement } from "@/components/score-arrangement";
import type { FretboardSoloContext } from "@/components/theory-studio";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { NativeSelect } from "@/components/ui/native-select";
import { Toaster } from "@/components/ui/sonner";
import { combineCustomChords, hasNonstandardChordTuning, mergeCustomVoicings, paletteKeyName, selectedVoicing, type CustomPaletteChord, type Voicings } from "@/chord-diagram";
import { decodeShareInput, looksLikeShareInput } from "@/share-code";
import { maintainDrillProgress } from "@/drill-progress-store";
import { maintainNotebook } from "@/notebook-store";
import { maintainRealSongDeck } from "@/real-song-deck";
import { commonChordPalette, type CapoRecommendation } from "@/harmony";
import { readRecentLibrary, rememberRecentSong, writeRecentLibrary } from "@/library-recent";
import { editableScoreLayout, layoutScore, type Score } from "@/score";
import { createSerialQueue, describeComposeCommand, QUEUEABLE_COMPOSE_COMMANDS, STRUCTURAL_TAB_EDIT_KINDS } from "@/command-queue";
import { findActiveGuideBar, readSongTone, rememberSongTone, scoreBaseBpmMismatch } from "@/backing-tempo";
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
import { playAndroidTabPreview, readAndroidClipboard, releaseAndroidAudio, subscribeAndroidBeforePause, syncAndroidSystemBars, useAndroidIncoming } from "@/platform/android";
import type { scoreGrooveProgression } from "@/theory-groove";
import { isSameScoreRevision, revealLibraryRow, type ComposeTab, type LibrarySort, type OverlayDrawer, type ScoreRevision, type StudioMode } from "@/api/studio-types";
import { useDesktopBridge } from "@/hooks/use-desktop-bridge";
import { useLibraryAdmin } from "@/hooks/use-library-admin";
import { useScoreIo } from "@/hooks/use-score-io";
import { useScoreViewport } from "@/hooks/use-score-viewport";

const AiImport = lazy(() => import("@/components/ai-import").then((m) => ({ default: m.AiImport })));
const CommandPalette = lazy(() => import("@/components/command-palette").then((m) => ({ default: m.CommandPalette })));
const HarmonyAssistant = lazy(() => import("@/components/harmony-assistant").then((m) => ({ default: m.HarmonyAssistant })));
const SettingsPanel = lazy(() => import("@/components/settings-panel").then((m) => ({ default: m.SettingsPanel })));
const SharePanel = lazy(() => import("@/components/share-panel").then((m) => ({ default: m.SharePanel })));
const ShortcutsDialog = lazy(() => import("@/components/shortcuts-dialog").then((m) => ({ default: m.ShortcutsDialog })));
const TabWorkbench = lazy(() => import("@/components/tab-workbench").then((m) => ({ default: m.TabWorkbench })));
const TheoryStudio = lazy(() => import("@/components/theory-studio").then((m) => ({ default: m.TheoryStudio })));
const TransposeScoreDialog = lazy(() => import("@/components/transpose-score-dialog").then((m) => ({ default: m.TransposeScoreDialog })));
const Tuner = lazy(() => import("@/components/tuner").then((m) => ({ default: m.Tuner })));
const lazyFallback = <div className="flex items-center justify-center p-8 text-xs text-muted-foreground">正在加载模块…</div>;

export function App() {
  const current = useSession((state) => state.current);
  const score = current?.score;
  const [status, setStatus] = useState({ text: "就绪 · 请选择曲谱或导入新曲目。", error: false });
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
  const tabSyncHintShownRef = useRef(false);
  const platform = usePlatform();
  const androidLayout = useAndroidLayout();
  const androidSettingsOpen = platform.androidPractice && drawer === "settings";
  useAndroidSettingsBack(androidSettingsOpen, () => {
    if (!busy) setDrawer((prev) => prev === "settings" ? "none" : prev);
  }, busy);
  const phoneNav = androidLayout === "phone";
  const mobileTask = phoneNav || androidLayout === "short";
  const singlePane = androidLayout !== undefined && androidLayout !== "expanded";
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
  const captureScrollAnchorRef = useRef<() => void>(() => undefined);
  const [arrangeCurrentSong, setArrangeCurrentSong] = useState(false);
  const [fretboardSolo, setFretboardSolo] = useState<FretboardSoloContext>();
  const [chosenSection, setChosenSection] = useState(0);
  const tabSection = Math.min(chosenSection, Math.max(0, (score?.TabSections.length ?? 0) - 1));
  const [previewedTab, setPreviewedTab] = useState<{ id: string; section: number } | null>(null);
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
  const [clipboardShare, setClipboardShare] = useState<{ score: Score; raw: string } | null>(null);
  const [legacyPrompt, setLegacyPrompt] = useState<LegacyLibraryDetection | null>(null);
  const legacyCheckedRef = useRef(false);
  const seenClipboardShare = useRef("");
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
  const voicingRequest = useMemo(() => JSON.stringify([...new Set(score?.Lines.flatMap((line) =>
    line.Chords.map((chord) => chord.Name)))].sort()), [score]);
  const diagramsPending = (overview || chordDisplay === "diagram" || chordDisplay === "first-diagram")
    && voicingRequest !== "[]" && voicingRequestDone !== voicingRequest;
  const composeVoicings = useMemo(() => allCustomChords.length
    ? mergeCustomVoicings(voicings, JSON.parse(voicingRequest), allCustomChords, customKey)
    : voicings, [voicings, voicingRequest, allCustomChords, customKey]);
  const activeVoicings = composeVoicings;
  const printLayout = useMemo(() => score ? layoutScore(document.createElement("canvas"), score, {
    voicings: activeVoicings, mode: chordDisplay, overview, columnMode: activeColumnMode,
  }) : undefined, [score, activeVoicings, chordDisplay, overview, activeColumnMode]);
  const layout = useMemo(() => printLayout && mode === "compose" ? editableScoreLayout(printLayout) : printLayout,
    [printLayout, mode]);
  const palette = commonChordPalette(paletteLabel);
  for (const entry of allCustomChords) {
    if (entry.key.toLowerCase() === customKey.toLowerCase()
      && !palette.some((name) => name.toLowerCase() === entry.name.toLowerCase())) {
      palette.push(entry.name);
    }
  }

  // Notifications & volume sync
  const message = useCallback((text: string, error = false) => {
    setStatus({ text, error });
    if (error) toast.error(text, { duration: 4200 });
    else if (text && !text.startsWith("正在")) toast(text, { duration: 2400 });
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
    let checking = false;
    let disposed = false;
    let retry: number | undefined;
    const checkClipboard = async (remaining = 1) => {
      if (disposed || checking || busyRef.current || drawer !== "none" || commandOpen || clipboardShare
        || document.visibilityState === "hidden") return;
      if (!platform.androidPractice && !navigator.clipboard?.readText) return;
      checking = true;
      try {
        const item = platform.androidPractice ? await readAndroidClipboard() : undefined;
        if (item && !item.focused) {
          if (remaining) retry = window.setTimeout(() => void checkClipboard(remaining - 1), 300);
          return;
        }
        const text = (item ? item.text ?? "" : await navigator.clipboard.readText()).trim();
        if (disposed || !text || text === seenClipboardShare.current || !looksLikeShareInput(text)) return;
        const decoded = await decodeShareInput(text);
        if (!disposed) {
          seenClipboardShare.current = text;
          setClipboardShare({ score: decoded, raw: text });
        }
      } catch {
        // Permission or damaged contents: the manual paste form gives a specific error.
      } finally {
        checking = false;
      }
    };
    const onFocus = () => { window.clearTimeout(retry); void checkClipboard(); };
    window.addEventListener("focus", onFocus);
    if (platform.androidPractice) {
      document.addEventListener("visibilitychange", onFocus);
      onFocus();
    }
    return () => {
      disposed = true;
      window.clearTimeout(retry);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [drawer, commandOpen, clipboardShare, platform.androidPractice]);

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

  const switchMode = useCallback((next: StudioMode) => {
    if (platform.androidPractice) setDrawer((prev) => prev === "settings" ? "none" : prev);
    if (next !== "theory") setSongGroove(undefined);
    if (next === mode) return;
    if ((mode === "compose" || mode === "practice") && (next === "compose" || next === "practice")) {
      captureScrollAnchorRef.current();
    }
    setMode(next);
    if (next === "drill" || next === "theory") setDrawer((prev) => prev === "harmony" ? "none" : prev);
    setMenu("none");
    setComposeTab("none");
    setPracticeScroll(false);
    setPracticeMixerOpen(false);
    setLibraryPreferences((previous) => ({ ...previous, compact: false, wideOther: false }));
  }, [mode, platform.androidPractice]);

  const toggleDrawer = useCallback((target: Exclude<OverlayDrawer, "none">, shareTab: "export" | "import" | "lan" = "export") => {
    if (target === "harmony" && mode !== "compose" && mode !== "practice") return;
    if (target === "share") setShareInitialTab(shareTab);
    setMenu("none");
    setDrawer((prev) => prev === target ? "none" : target);
  }, [mode]);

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
    tabSyncHintShownRef.current = false;
    setHistoryLabels({ scoreId: opened.id, undo: [], redo: [] });
    setFocusLine(undefined);
    setLineArrangement(undefined);
    setLyricTool(false);
    setStamp(false);
    setPickedChord("");
    setOpenedVersion((version) => version + 1);
    useSession.getState().open(opened);
    setRecentSongs((items) => rememberRecentSong(items, opened.id, opened.score.Title));
    if (mode === "drill" || mode === "theory") switchMode("compose");
  }, [mode, setViewportPage, switchMode]);


  // 2. Score I/O (import, export, Guitar Pro, backing, deck bridge)
  const scoreIo = useScoreIo({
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
    const hit = findActiveGuideBar(clock.guide?.visits, clock.seconds);
    const hasTabs = active.score.TabSections.length > 0 && active.score.ShowTabSections !== false;
    const isTabOnly = active.score.Lines.length === 0 && hasTabs;
    if (hit && active.score.TabSections[hit.section]) {
      returnToPracticeRef.current = true;
      switchMode("compose");
      setRevealTab(hit.section);
      openTabEditorAt(hit.section, hit.bar);
      return;
    }
    if (isTabOnly) {
      returnToPracticeRef.current = true;
      switchMode("compose");
      setRevealTab(tabSection);
      openTabEditorAt(tabSection, 0);
      return;
    }
    switchMode("compose");
    toast("已切到写谱并保留当前位置", {
      duration: 5000,
      action: { label: "返回练琴", onClick: () => switchMode("practice") },
    });
  }, [openTabEditorAt, switchMode, tabSection]);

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

  const togglePaperTabPreview = useCallback(async (section: number) => {
    await perform(async () => {
      const selected = useSession.getState().current;
      if (!selected) return;
      if (previewedTab?.id === selected.id && previewedTab.section === section) {
        await invoke("stop_tab_preview");
        clearPaperTabPreview();
        message("已停止六线谱试听。");
        return;
      }
      setChosenSection(section);
      const bpm = selected.score.Bpm ?? 0;
      await playAndroidTabPreview("paper-tab", selected.id, (generation) => invoke("start_tab_preview", {
        generation,
        request: {
          id: selected.id, revision: selected.revision, section, tone: composeTone,
          bpm: bpm >= 24 && bpm <= 240 ? bpm : 80,
          clickVolume: autoTabClick ? readPracticeGain("metronome") : null,
        },
      }));
      setPreviewedTab({ id: selected.id, section });
      message("正在试听六线谱。");
    });
  }, [autoTabClick, clearPaperTabPreview, composeTone, message, perform, previewedTab]);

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

  const saveCurrentScore = useCallback(() => void perform(async () => {
    const active = useSession.getState().current;
    if (!active) return;
    // Edits are stored immediately. Explicit Save verifies the current
    // revision without rotating full-library backup points.
    await invoke("export_score", { id: active.id, revision: active.revision });
    message("当前曲谱已同步至本地曲库。");
  }), [message, perform]);

  const currentSongIndex = useMemo(
    () => (current ? libraryAdmin.rows.findIndex((row) => row.id === current.id) : -1),
    [current, libraryAdmin.rows],
  );
  const rehearsal = useRehearsalSetlist(current?.id, libraryVersion, mode === "practice", message);
  const rehearsalPrev = rehearsal.neighbors.prev;
  const rehearsalNext = rehearsal.neighbors.next;
  const rehearsalActive = rehearsal.active;
  const canStepSong = rehearsalActive ? { prev: !!rehearsalPrev, next: !!rehearsalNext } : {
    prev: currentSongIndex > 0,
    next: currentSongIndex >= 0 && currentSongIndex + 1 < libraryAdmin.rows.length,
  };
  const stepSong = useCallback((delta: -1 | 1) => {
    if (rehearsalActive) {
      const id = delta === -1 ? rehearsalPrev : rehearsalNext;
      if (id) void libraryAdmin.openLibraryScore(id);
      return;
    }
    if (currentSongIndex < 0) return;
    const target = libraryAdmin.rows[currentSongIndex + delta];
    if (target) void libraryAdmin.openLibraryScore(target.id);
  }, [currentSongIndex, libraryAdmin, rehearsalActive, rehearsalPrev, rehearsalNext]);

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
    setSidebarOpen,
    setComposeTone,
    setAutoTabClick,
    setPracticeScroll,
    switchMode,
    adjustZoom: viewport.adjustZoom,
    resetZoom: viewport.resetZoom,
    saveCurrentScore,
    history,
    perform,
    open,
    refreshLibrary,
    togglePaperTabPreview,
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
              <Button type="button" size="sm" variant="ghost" className="h-6 px-1.5" disabled={viewport.activeZoom <= (mode === "compose" ? viewport.minComposeZoom : 70)}
                aria-label="缩小谱面" title="Ctrl/⌘ + -" onClick={() => viewport.adjustZoom(-10)}><ZoomOut className="size-3.5" /></Button>
              <Button type="button" size="sm" variant="ghost" className="h-6 px-2 text-xs tabular-nums"
                title="Ctrl/⌘ + 0 适应窗口" onClick={viewport.resetZoom}>
                {(mode === "compose" ? viewport.composeZoom === undefined : viewport.practiceZoom === undefined) ? "适应 " : ""}{Math.round(viewport.activeZoom)}%
              </Button>
              <Button type="button" size="sm" variant="ghost" className="h-6 px-1.5" disabled={viewport.activeZoom >= (mode === "compose" ? 200 : 150)}
                aria-label="放大谱面" title="Ctrl/⌘ + +" onClick={() => viewport.adjustZoom(10)}><ZoomIn className="size-3.5" /></Button>
              <Button type="button" size="sm" variant="outline" className="h-6 px-2"
                onClick={viewport.resetZoom}>适应</Button>
            </>
  );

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

  return (
    <NearbyProvider>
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
        setSidebarOpen={setSidebarOpen}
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
        onSaveCurrent={saveCurrentScore}
        perform={perform}
        layout={layout}
        printLayout={printLayout}
        diagramsPending={diagramsPending}
        onExportFile={(ext) => scoreIo.exportFile(ext)}
        canStepSong={canStepSong}
        onStepSong={stepSong}
      />

      <div className="studio-workspace-shell flex min-h-0 flex-1 overflow-hidden" data-settings-page={androidSettingsOpen || undefined}>
        {!phoneNav && !(mode === "practice" && practiceFullscreen) && <WorkspaceNav compactRail={androidLayout === "short"} openSettings={() => toggleDrawer("settings")} openShortcuts={() => setShortcutsOpen(true)} update={latestRelease?.hasUpdate ? latestRelease.latestVersion : undefined} mode={mode} switchMode={switchMode} settingsActive={androidSettingsOpen} inlineSettings={platform.androidPractice} />}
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
          <main ref={viewport.scoreScroll} tabIndex={-1} className={`flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto ${mode === "drill" || mode === "theory" ? "bg-card" : "px-4 py-2.5"}`}>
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
                <div className={`mx-auto flex w-full flex-col gap-2 ${mode === "compose" ? "max-w-[1520px]" : practiceFullscreen ? "max-w-[1680px]" : "max-w-[1440px]"}`}>
                  {mode === "compose" && (
                    <AndroidDisclosure key={current.id} compact={mobileTask} label="写谱工具"
                      hint="改词 · 和弦 · 编排 · 排版" forceOpen={composeTab !== "none" || tabToolsOpen || Boolean(lineArrangement)}>
                    <ComposeToolbar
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
                            if (action === "batch") void libraryAdmin.libraryAction(current.id, "lyrics");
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
                      setEditingPaletteChord={setEditingPaletteChord}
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
                      setAddingChord={setAddingChord}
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
                      onEnterPractice={() => switchMode("practice")}
                      composeTab={composeTab}
                      setComposeTab={setComposeTab}
                      layout={layout}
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
                    previewedTab={previewedTab}
                    clearPaperTabPreview={clearPaperTabPreview}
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
                    onOpenAiImport={() => { setFretboardSolo(undefined); setArrangeCurrentSong(false); setDrawer("ai"); }}
                    onTogglePaperTabPreview={togglePaperTabPreview}
                    onRemovePaperTab={removePaperTab}
                    onSaveHeader={saveScoreHeader}
                    mutate={mutate}
                    message={message}
                  />
                </div>
              ) : (
                <Card className="studio-welcome">
                  <svg className="welcome-neck" viewBox="0 0 480 112" aria-hidden="true">
                    {[36, 118, 195, 268, 337, 402, 464].map(x => (
                      <line key={x} x1={x} x2={x} y1="12" y2="100" stroke="currentColor" strokeWidth={x === 36 ? 5 : 1.5} />
                    ))}
                    {[16, 32, 48, 64, 80, 96].map((y, i) => (
                      <line key={y} x2="480" y1={y} y2={y} stroke="currentColor" strokeWidth={1 + i * .24} />
                    ))}
                    {[[77, 32], [157, 64], [232, 80]].map(([x, y], i) => (
                      <g key={x}>
                        <circle cx={x} cy={y} r="12" fill="var(--brand)" />
                        <text x={x} y={y + 4} textAnchor="middle" fill="var(--primary-fg)" fontSize="12" fontWeight="bold">{i + 1}</text>
                      </g>
                    ))}
                  </svg>
                  <div className="grid justify-items-center gap-2 px-4">
                    <h2 className="text-xl font-semibold">弦笺 · StringNote</h2>
                    <p className="text-sm text-muted-foreground">从曲库选一首歌，或开始写一份新谱。</p>
                  </div>
                  <div className="flex flex-wrap justify-center gap-2 px-4">
                    <Button type="button" disabled={busy} onClick={() => importFileRef.current?.click()}>
                      <FolderOpen aria-hidden="true" />导入曲谱
                    </Button>
                    <Button type="button" variant="outline" disabled={busy} onClick={libraryAdmin.createBlankScore}>
                      <FilePlus2 aria-hidden="true" />新建曲谱
                    </Button>
                  </div>
                  <Button type="button" size="sm" variant="ghost" className="text-muted-foreground" onClick={() => switchMode("theory")}>
                    <Guitar aria-hidden="true" />打开乐理指板
                  </Button>
                </Card>
              )
            )}
          </main>

          {mode === "practice" && (
            <PracticeDock
              compactAndroid={mobileTask}
              rehearsalControls={<RehearsalTransport setlist={rehearsal} currentId={current?.id} busy={busy} step={stepSong} />}
              zoomControls={mobileTask ? zoomControls : undefined}
              pageControls={mobileTask ? practicePageControls : undefined}
              tabSection={tabSection}
              selectSection={setChosenSection}
              previewing={previewedTab?.id === current?.id && !!previewedTab}
              toggleTab={() => void togglePaperTabPreview(previewedTab?.id === current?.id && previewedTab ? previewedTab.section : tabSection)}
              current={current}
              rows={libraryAdmin.rows}
              busy={busy}
              openedVersion={openedVersion}
              composeTone={composeTone}
              onToneChange={changeGuitarTone}
              autoTabClick={autoTabClick}
              practiceScroll={practiceScroll}
              setPracticeScroll={setPracticeScroll}
              practiceScrollSpeed={practiceScrollSpeed}
              setPracticeScrollSpeed={setPracticeScrollSpeed}
              practiceMixerOpen={practiceMixerOpen}
              setPracticeMixerOpen={setPracticeMixerOpen}
              canPracticeFullscreen={canPracticeFullscreen}
              practiceFullscreen={practiceFullscreen}
              onChangeFullscreen={changePracticeFullscreen}
              onOpenTuner={() => toggleDrawer("tuner")}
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
          const updated = edit.kind === "lyrics"
            ? await mutate("edit_lyric_structure", { edit: { kind: "replaceAllLyrics", text: edit.text } }, "已保存歌词。", edit)
            : await mutate("edit_score_details", ({ score }) => ({ details: {
              title: edit.kind === "rename" ? edit.text : score.Title,
              artist: score.Artist ?? "",
              category: edit.kind === "category" ? edit.text : score.Category ?? "",
            } }), edit.kind === "rename" ? "已重命名曲谱。" : "已更新曲谱分类。", edit);
          return Boolean(updated);
        }}
        onQuickMoveCategory={async (edit, item, value) => {
          if (edit.kind !== "category") return false;
          const updated = await mutate("edit_score_details", ({ score }) => ({ details: {
            title: score.Title, artist: score.Artist ?? "", category: value,
          } }), `已移动到「${item}」。`, edit);
          return Boolean(updated);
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
        <StudioDialog
          label="删除六线谱"
          appearance="danger"
          close={() => { if (!busy) setPaperTabDelete(null); }}
          editor={{ busy, feedback: status }}
        >
          <div className="grid gap-4 p-5">
            <p className="studio-dialog-warning m-0 text-sm">
              确定删除六线谱段落「<strong>{paperTabDelete.title || "未命名段落"}</strong>」吗？删除后可通过撤销恢复。
            </p>
            <div className="studio-dialog-actions">
              <Button type="button" variant="outline" autoFocus disabled={busy} onClick={() => setPaperTabDelete(null)}>取消</Button>
              <Button type="button" variant="destructive" disabled={busy} onClick={() => void confirmRemovePaperTab()}>删除段落</Button>
            </div>
          </div>
        </StudioDialog>
      )}

      {clipboardShare && (
        <StudioDialog
          label="检测到剪贴板中的弦笺分享曲谱"
          icon={QrCode}
          description="来自微信/QQ 或其他设备的分享口令，可直接导入本地曲库并打开编辑。"
          close={() => { if (!busy) setClipboardShare(null); }}
          editor={{ busy, feedback: status }}
        >
          <div className="grid gap-4 p-5">
            <div className="rounded-xl border border-[var(--tint-border)] bg-accent/65 px-4 py-3.5">
              <div className="break-words text-base font-bold text-foreground">
                《{clipboardShare.score.Title?.trim() || "未命名曲谱"}》
              </div>
              <div className="mt-1 flex flex-wrap gap-2 text-xs text-muted-foreground">
                {clipboardShare.score.Artist?.trim() && <span className="break-words">原唱：{clipboardShare.score.Artist.trim()}</span>}
                {(clipboardShare.score.SelectedKey || clipboardShare.score.OriginalKey) && (
                  <span>调号：{clipboardShare.score.SelectedKey || clipboardShare.score.OriginalKey}</span>
                )}
                {clipboardShare.score.Capo && <span>变调夹：{clipboardShare.score.Capo}</span>}
                <span>
                  {clipboardShare.score.Lines.length} 行歌词 · {clipboardShare.score.TabSections.length} 段六线谱
                </span>
              </div>
            </div>
            <div className="studio-dialog-actions">
              <Button type="button" variant="outline" disabled={busy} onClick={() => setClipboardShare(null)}>忽略</Button>
              <Button type="button" disabled={busy} onClick={() => {
                const target = clipboardShare.score;
                void perform(async () => {
                  const bytes = new TextEncoder().encode(JSON.stringify(target));
                  open(await invokeBinary<OpenScore>("import_score", bytes));
                  switchMode("compose");
                  refreshLibrary();
                  setClipboardShare(null);
                  message(`已从剪贴板导入曲谱《${target.Title?.trim() || "未命名曲谱"}》。`);
                });
              }}>{busy ? "正在导入…" : "立即导入曲库"}</Button>
            </div>
          </div>
        </StudioDialog>
      )}

      {tabTarget !== null && current && (
        <Suspense fallback={lazyFallback}>
          <TabWorkbench key={`${openedVersion}-${tabTarget}-${tabInitialBar}`} initialSection={tabTarget} initialBar={tabInitialBar} initialTone={composeTone} onToneChange={changeGuitarTone} hasBacking={!!current.backing}
            feedback={mode === "compose" ? status : undefined}
            history={current.history} moveHistory={history}
            score={current.score} busy={busy} message={message}
            close={() => {
              setTabTarget(null);
              tabSyncHintShownRef.current = false;
              if (returnToPracticeRef.current) {
                returnToPracticeRef.current = false;
                toast("改谱已保存", {
                  duration: 6000,
                  action: { label: "返回练琴", onClick: () => switchMode("practice") },
                });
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
            }} />
        </Suspense>
      )}

      {drawer !== "none" && !androidSettingsOpen && (drawer !== "harmony" || mode === "compose" || mode === "practice") && (
        <StudioDialog key={drawer}
          label={{
            tuner: "吉他调音器",
            share: "分享与导入曲谱",
            harmony: `选调与和声 · ${current?.score.Title || "当前曲谱"}`,
            ai: "AI 识谱与编排",
            settings: "设置",
          }[drawer]}
          icon={{
            tuner: Mic,
            share: QrCode,
            harmony: Sparkles,
            ai: Sparkles,
            settings: undefined,
          }[drawer]}
          size={drawer === "settings" ? undefined : drawer === "ai" ? "score" : "tool"}
          layout={drawer === "settings" ? "scroll" : "fixed"}
          editor={{
            busy: busy || drawerBusy,
            feedback: drawer === "settings" || drawer === "ai" || drawer === "harmony" ? status : undefined,
          }}
          appearance={drawer === "settings" ? "settings" : undefined}
          className={drawer === "tuner" ? "android-tuner-dialog" : ["ai", "share", "harmony"].includes(drawer) ? "android-tool-dialog" : undefined}
          description={{
            tuner: mobileTask ? undefined : "选择调弦方式，自动识弦或点击单弦锁定并试听基准音。",
            share: mobileTask ? undefined : "通过口令、二维码、曲谱文件或局域网与好友互传曲谱。",
            harmony: "比较变调夹位置和横按次数，查看各段和弦的调内功能与借用关系。",
            ai: "① 选模式并复制提示词 → ② 发给外部 AI → ③ 粘贴谱面 JSON，预检后再确认导入。",
            settings: "管理曲库、备份、声音和窗口偏好。",
          }[drawer]}
          close={() => { if (!busy && !drawerBusy) { setDrawerBusy(false); setDrawer("none"); } }}>
          {drawer === "tuner" && <Suspense fallback={lazyFallback}><Tuner compactAndroid={mobileTask} onClose={() => { if (!busy) setDrawer("none"); }} /></Suspense>}
          {drawer === "settings" && (
            settingsContent
          )}
          {drawer === "share" && (
            <Suspense fallback={lazyFallback}>
              <SharePanel score={current?.score} initialTab={shareInitialTab} busy={busy}
                onBusyChange={setDrawerBusy}
                close={() => { if (!busy && !drawerBusy) setDrawer("none"); }} message={message}
                nearbyScore={current ? { id: current.id, revision: current.revision, hasBacking: !!current.backing } : undefined}
                onLanImported={refreshLibrary}
                onImportFile={scoreIo.importFile}
                onExportScore={() => scoreIo.exportFile("xianpu.json")}
                onImport={async (incoming) => !!await perform(async () => {
                  const bytes = new TextEncoder().encode(JSON.stringify(incoming));
                  open(await invokeBinary<OpenScore>("import_score", bytes));
                  if (platform.androidPractice) switchMode("compose");
                  refreshLibrary();
                  message(`已从分享导入《${incoming.Title || "未命名歌曲"}》。`);
                  return true;
                })} />
            </Suspense>
          )}
          {drawer === "harmony" && current && (
            <Suspense fallback={lazyFallback}>
              <HarmonyAssistant score={current.score} busy={busy} close={() => { if (!busy) setDrawer("none"); }}
                onInspectChord={(chordName) => {
                  if (busy) return;
                  setDrawer("none");
                  setInspectChord(chordName);
                  switchMode("theory");
                }}
                onAudition={mode === "compose" ? (names, capo) => void perform(async () => {
                  const candidates = await invoke<Voicings>("score_chord_voicings", { names: [...new Set(names)] });
                  const frets = names.flatMap((name) => {
                    const shape = selectedVoicing(candidates[name]);
                    return shape ? [shape.frets] : [];
                  });
                  if (!frets.length) { message("没有可试听的和弦指法。", true); return; }
                  if (frets.length === 1) await invoke("audition_score_chord", { frets: frets[0], capo, tone: composeTone });
                  else await invoke("audition_score_progression", { frets, capo, tone: composeTone, bpm: current.score.Bpm || 92 });
                }) : undefined}
                onApplyCapo={(rec: CapoRecommendation) => {
                  void perform(async () => {
                    const selected = useSession.getState().current;
                    if (!selected) return;
                    const detailed = await invoke<ScoreState>("apply_capo_recommendation", {
                      id: selected.id, revision: selected.revision, toKey: rec.playKey, capo: rec.capo,
                    });
                    useSession.getState().acceptEdit(selected.id, detailed);
                    setLibraryVersion((version) => version + 1);
                    message(`已切换为 ${rec.playKey} 调指法 · 变调夹 ${rec.capo} 品（可撤销）。`);
                  });
                }} />
            </Suspense>
          )}
          {drawer === "ai" && (
            <Suspense fallback={lazyFallback}>
              <AiImport key={JSON.stringify([arrangeCurrentSong, fretboardSolo])}
                arrangeCurrentSong={arrangeCurrentSong} initialArrangement={fretboardSolo}
                busy={busy} onBusyChange={setDrawerBusy}
                scoreId={current?.id} revision={current?.revision} currentTitle={current?.score.Title}
                close={() => { if (!busy && !drawerBusy) setDrawer("none"); }}
                message={message} importScore={async (incoming, target, preserveIntro, summary) => {
                  if (target) {
                    const edited = await mutate("append_ai_score", { incoming, preserveIntro }, `已追加谱面，可撤销。 ${summary}`, target);
                    if (edited) {
                      if (mode === "compose" && incoming.TabSections.length) {
                        setRevealTab(edited.TabSections.length - incoming.TabSections.length);
                      }
                      setDrawer("none");
                    }
                    return !!edited;
                  } else {
                    return !!await perform(async () => {
                      const bytes = new TextEncoder().encode(JSON.stringify(incoming));
                      open(await invokeBinary<OpenScore>("import_score", bytes));
                      refreshLibrary();
                      setDrawer("none");
                      message(`已导入 AI 识谱结果，并存入曲库。 ${summary}`);
                      return true;
                    });
                  }
                }} />
            </Suspense>
          )}
        </StudioDialog>
      )}

      {commandOpen && (
        <Suspense fallback={null}>
          <CommandPalette
            open={commandOpen}
            onClose={() => setCommandOpen(false)}
            songs={libraryAdmin.rows}
            hasScore={Boolean(current)}
            isDark={isDark}
            onSelectSong={libraryAdmin.openLibraryScore}
            onSwitchMode={switchMode}
            onAction={(action) => {
              if (action === "theme") toggleTheme();
              else if (action === "new") libraryAdmin.createBlankScore();
              else if (action === "shortcuts") setShortcutsOpen(true);
              else toggleDrawer(action);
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
        onOpenLanShare={() => { setShareInitialTab("lan"); setDrawer("share"); }}
        onImported={refreshLibrary} message={message} />
      <Toaster theme={isDark ? "dark" : "light"} position={mobileTask ? "top-center" : undefined} />

      <footer data-mobile-quiet={androidSettingsOpen || (mobileTask && mode !== "compose") || undefined} className="studio-status flex h-8 shrink-0 items-center justify-between border-t border-border bg-card px-4 text-xs">
        <p id="status" role="status" data-error={status.error} title={status.text} className={`m-0 truncate ${mobileTask ? "sr-only" : ""} ${status.error ? "text-destructive" : "text-muted-foreground"}`}>{status.text}</p>
        <div className="flex min-w-0 items-center gap-2 text-muted-foreground">
          {mode === "practice" && !mobileTask && rehearsal.active && rehearsal.neighbors.next && (
            <span className="max-w-48 truncate text-[11px] text-muted-foreground"
              title={`曲单下一首：${rehearsal.titles.get(rehearsal.neighbors.next)?.trim() || "未命名曲谱"}`}>
              下一首：{rehearsal.titles.get(rehearsal.neighbors.next)?.trim() || "未命名曲谱"}
            </span>
          )}
          {!mobileTask && practicePageControls}
          {(mode === "compose" || mode === "practice") && (!mobileTask || mode === "compose") && zoomControls}
        </div>
      </footer>
      {phoneNav && !(mode === "practice" && practiceFullscreen) && <WorkspaceNav bottom
        mode={mode} switchMode={switchMode} openSettings={() => toggleDrawer("settings")} inlineSettings settingsActive={androidSettingsOpen} />}
    </div>
    </NearbyProvider>
  );
}
