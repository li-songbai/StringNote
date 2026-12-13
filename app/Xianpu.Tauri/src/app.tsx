import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { confirm, open as selectPath, save } from "@tauri-apps/plugin-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import {
  BookOpen, Compass, Download, Flame, FolderOpen, Guitar, Maximize2, Minimize2,
  Music, PenLine, Plus, Redo2, Settings, Share2, Sparkles, Star, Undo2, Upload, ZoomIn, ZoomOut,
} from "lucide-react";
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, DragEvent } from "react";
import { ContextMenu, DropdownMenu } from "radix-ui";
import { Backing } from "@/components/backing";
import { AddPaletteChord } from "@/components/add-palette-chord";
import { AiImport } from "@/components/ai-import";
import { HarmonyAssistant } from "@/components/harmony-assistant";
import { Metronome } from "@/components/metronome";
import { LibraryRowMenu, type LibraryAction } from "@/components/library-row-menu";
import { LibraryCategoryMenu } from "@/components/library-category-menu";
import { PaperEditor, dragChord } from "@/components/paper-editor";
import { ScoreEditor } from "@/components/score-editor";
import { ScoreArrangement } from "@/components/score-arrangement";
import { TransposeScoreDialog } from "@/components/transpose-score-dialog";
import { PaperTabPlayhead, ScorePlayhead } from "@/components/score-playhead";
import { ScoreDetails } from "@/components/score-details";
import { ScoreHeader } from "@/components/score-header";
import { SharePanel } from "@/components/share-panel";
import { TabWorkbench } from "@/components/tab-workbench";
import { StudioDialog } from "@/components/studio-dialog";
import { Tuner } from "@/components/tuner";
import { TheoryStudio, type FretboardSoloContext } from "@/components/theory-studio";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { StudioSelect } from "@/components/studio-select";
import type { GuitarProImport } from "@/guitar-pro";
import { maintainRealSongDeck, type DeckBridgeInput } from "@/real-song-deck";
import { maintainNotebook } from "@/notebook-store";
import { maintainDrillProgress } from "@/drill-progress-store";
import type { CapoRecommendation } from "@/harmony";
import { exportScoreMidi, type TabMidiStep } from "@/midi-export";
import { setWebAudioMuted } from "@/web-audio-output";
import { canvasPng, printScore, renderPdf } from "@/print";
import { drawScore, editableScoreLayout, hitTestScore, layoutScore, scorePageForLine, scorePageForTabPosition,
  scorePaperWidth, tabPreviewBoxes, type Score } from "@/score";
import { mergeCustomVoicings, paletteKeyName, selectedVoicing, type CustomPaletteChord, type Voicings } from "@/chord-diagram";
import { scoreGrooveProgression } from "@/theory-groove";
import { commonChordPalette } from "@/harmony";
import { guitarTones, readPracticeVolume, savePracticeVolume, usePracticeVolumes, useSession, type BackingInfo, type GuitarTone, type OpenScore, type ScoreState, type TabPlacement } from "@/session";
import { decodeScoreFromImageBytes } from "@/share-card";
import { decodeShareInput, embedScoreInPng, encodeShareToken, encodeStealthMessage, looksLikeShareInput } from "@/share-code";
import { planWrittenLyricsCompaction } from "@/ai-lyrics";
import { tabKind, tabTitle } from "@/tab";
import { readRecentLibrary, rememberRecentSong, writeRecentLibrary } from "@/library-recent";

type LibrarySummary = { id: string; title: string; artist: string; category: string; favorite: boolean; key: string; capo: string; has_backing: boolean; backing_bytes?: number | null; legacy_updated_at?: string | null };
type LibraryCategoryCount = { label: string; songs: number; favorites: number };
const librarySongDrag = "application/x-stringnote-library-song";
type StudioMode = "compose" | "practice" | "drill" | "theory";
const numberedModes: Record<string, StudioMode> = { "1": "compose", "2": "practice", "3": "drill", "4": "theory" };
const functionKeyModes: Record<string, StudioMode> = { F5: "practice", F6: "theory", F7: "drill" };
type ComposeTab = "none" | "score" | "details";
type OverlayDrawer = "none" | "ai" | "tuner" | "harmony" | "share" | "settings";

function libraryDate(value?: string | null) {
  const parts = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(value ?? "");
  return parts && Number(parts[1]) > 1 ? `${parts[2]}-${parts[3]} ${parts[4]}:${parts[5]}` : "";
}

function revealLibraryRow(list: HTMLUListElement, row: HTMLButtonElement) {
  const box = list.getBoundingClientRect();
  const item = row.getBoundingClientRect();
  const top = box.top + list.clientTop;
  const bottom = top + list.clientHeight;
  if (item.top < top) list.scrollTop += item.top - top;
  else if (item.bottom > bottom) list.scrollTop += item.bottom - bottom;
}

function takeFile(event: ChangeEvent<HTMLInputElement>) {
  const file = event.currentTarget.files?.item(0);
  event.currentTarget.value = "";
  return file;
}

async function upload(file: File, limit: number) {
  if (file.size > limit * 1024 * 1024) throw new Error(`文件超过 ${limit} MiB。`);
  return file.arrayBuffer();
}

function namedUpload(name: string, bytes: ArrayBuffer) {
  const prefix = new TextEncoder().encode(name.replaceAll("\0", ""));
  const payload = new Uint8Array(prefix.length + 1 + bytes.byteLength);
  payload.set(prefix);
  payload.set(new Uint8Array(bytes), prefix.length + 1);
  return payload;
}

export function App() {
  const current = useSession((state) => state.current);
  const score = current?.score;
  const [status, setStatus] = useState({ text: "就绪 · 请选择曲谱或导入新曲目。", error: false });
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const importFileRef = useRef<HTMLInputElement>(null);
  const legacyDbRef = useRef<HTMLInputElement>(null);
  const restoreZipRef = useRef<HTMLInputElement>(null);
  const autoOpenedRef = useRef(false);
  const [revealLine, setRevealLine] = useState<number>();
  const [revealTab, setRevealTab] = useState<number>();

  const [query, setQuery] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [category, setCategory] = useState("");
  const [tabToolsOpen, setTabToolsOpen] = useState(false);
  const [chordToolbar, setChordToolbar] = useState<HTMLDivElement | null>(null);
  const [categoryCounts, setCategoryCounts] = useState<LibraryCategoryCount[]>([]);
  const [newCategory, setNewCategory] = useState<string>();
  const categories = categoryCounts.map((item) => item.label);
  const libraryCount = categoryCounts.reduce((sum, item) => sum + item.songs, 0);
  const favoriteCount = categoryCounts.reduce((sum, item) => sum + item.favorites, 0);
  const [rows, setRows] = useState<LibrarySummary[]>([]);
  const [recentSongs, setRecentSongs] = useState(readRecentLibrary);
  useEffect(() => { writeRecentLibrary(recentSongs); }, [recentSongs]);
  const snapshotsAnchor = useRef<HTMLHeadingElement>(null);
  const jumpToSnapshots = useRef(false);
  const [libraryVersion, setLibraryVersion] = useState(0);
  const [libraryEdit, setLibraryEdit] = useState<{ kind: "rename" | "category" | "lyrics"; text: string }>();
  const [libraryDelete, setLibraryDelete] = useState<OpenScore>();
  const [openedVersion, setOpenedVersion] = useState(0);

  const [mode, setMode] = useState<StudioMode>("compose");
  const [composeTab, setComposeTab] = useState<ComposeTab>("none");
  const [tabTarget, setTabTarget] = useState<number | null>(null);
  const [arrangeCurrentSong, setArrangeCurrentSong] = useState(false);
  const [fretboardSolo, setFretboardSolo] = useState<FretboardSoloContext>();
  const [tabMenu, setTabMenu] = useState<number | null>(null);
  const [tabHover, setTabHover] = useState<{ top: number; height: number }>();
  const [previewedTab, setPreviewedTab] = useState<{ id: string; section: number } | null>(null);
  const clearPaperTabPreview = useCallback(() => setPreviewedTab(null), []);
  const [focusLine, setFocusLine] = useState<{ index: number; seq: number }>();
  const [pickedChord, setPickedChord] = useState("");
  const [lyricTool, setLyricTool] = useState(false);
  const [stamp, setStamp] = useState(false);
  const [transposeOpen, setTransposeOpen] = useState(false);
  const [lineArrangement, setLineArrangement] = useState<{ panel: "insert" | "stack" | "order"; line: number; seq: number }>();
  const [addingChord, setAddingChord] = useState(false);
  const [editingPaletteChord, setEditingPaletteChord] = useState<CustomPaletteChord>();
  const [composeTone, setComposeTone] = useState<GuitarTone>(() =>
    guitarTones.find(({ value }) => value === localStorage.getItem("stringnote.composeTone"))?.value ?? "steel");
  const chordDisplay = score?.ChordDisplayMode ?? "first-diagram";
  const overview = score?.ShowChordGuide ?? true;
  const [voicings, setVoicings] = useState<Voicings>({});
  const [voicingRequestDone, setVoicingRequestDone] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const libraryResults = useRef<HTMLUListElement>(null);
  const libraryScroll = useRef({
    element: null as HTMLUListElement | null, top: 0, filter: "", revealed: -1,
  });
  const [libraryWidth, setLibraryWidth] = useState(244);
  const libraryDragStart = useRef<{ pointerId: number; x: number; width: number }>(null);
  const resizeLibrary = (width: number) => setLibraryWidth(Math.max(170, Math.min(420, width)));
  const [practiceMixerOpen, setPracticeMixerOpen] = useState(false);
  const auditionVolume = usePracticeVolumes((value) => value.audition);
  const backingVolume = usePracticeVolumes((value) => value.backing);
  const metronomeVolume = usePracticeVolumes((value) => value.metronome);
  const [practiceVolumePortal, setPracticeVolumePortal] = useState<HTMLDivElement | null>(null);
  const [practiceMeterPortal, setPracticeMeterPortal] = useState<HTMLDivElement | null>(null);
  const [practiceMeterButtonPortal, setPracticeMeterButtonPortal] = useState<HTMLDivElement | null>(null);
  const [practiceScroll, setPracticeScroll] = useState(false);
  const [practiceFullscreen, setPracticeFullscreen] = useState(false);
  const fullscreenSwitching = useRef(false);
  const [practiceScrollSpeed, setPracticeScrollSpeed] = useState(38);
  const libraryBeforePractice = useRef(true);
  const [songGroove, setSongGroove] = useState<ReturnType<typeof scoreGrooveProgression>>();
  const switchMode = useCallback((next: StudioMode) => {
    if (next !== "theory") setSongGroove(undefined);
    if (next === mode) return;
    if (mode === "compose") libraryBeforePractice.current = sidebarOpen;
    setMode(next);
    if (next === "drill" || next === "theory") setDrawer((current) => current === "harmony" ? "none" : current);
    setMenu("none");
    setComposeTab("none");
    setPracticeScroll(false);
    setPracticeMixerOpen(false);
    setSidebarOpen(next === "compose" && libraryBeforePractice.current);
  }, [mode, sidebarOpen]);
  const [drawer, setDrawer] = useState<OverlayDrawer>("none");
  useEffect(() => {
    if (drawer !== "ai") setFretboardSolo(undefined);
  }, [drawer]);
  const [menu, setMenu] = useState<"none" | "import" | "export">("none");

  const [a4, setA4] = useState(false);
  const [page, setPage] = useState(0);
  const [zoom, setZoom] = useState(100);
  const [composeZoom, setComposeZoom] = useState<number>();
  const [fitZoom, setFitZoom] = useState(100);
  const paperViewport = useRef<HTMLDivElement>(null);
  const scoreScroll = useRef<HTMLElement>(null);
  const hasScore = current !== null;
  const activeZoom = mode === "compose" ? composeZoom ?? fitZoom : zoom;
  const adjustZoom = useCallback((step: number) => {
    if (mode === "compose") {
      setComposeZoom((manual) => Math.max(50, Math.min(200, Math.round(((manual ?? fitZoom) + step) / 5) * 5)));
    } else {
      setZoom((value) => Math.max(70, Math.min(150, value + step)));
    }
  }, [mode, fitZoom]);
  const resetZoom = useCallback(() => {
    if (mode === "compose") setComposeZoom(undefined);
    else setZoom(100);
  }, [mode]);

  useLayoutEffect(() => {
    const viewport = paperViewport.current;
    if (!hasScore || mode !== "compose" || !viewport) return;
    const measure = () => setFitZoom(Math.max(50, Math.min(100, viewport.clientWidth * 100 / scorePaperWidth)));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [hasScore, mode]);

  useEffect(() => {
    const viewport = paperViewport.current;
    if (!hasScore || mode !== "compose" || !viewport) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey || event.deltaY === 0) return;
      event.preventDefault();
      adjustZoom(event.deltaY < 0 ? 10 : -10);
    };
    viewport.addEventListener("wheel", onWheel, { passive: false });
    return () => viewport.removeEventListener("wheel", onWheel);
  }, [adjustZoom, hasScore, mode]);

  const [guitarPro, setGuitarPro] = useState<GuitarProImport>();

  const voicingRequest = useMemo(() => JSON.stringify([...new Set(score?.Lines.flatMap((line) =>
    line.Chords.map((chord) => chord.Name)))].sort()), [score]);
  const diagramsPending = (overview || chordDisplay === "diagram" || chordDisplay === "first-diagram")
    && voicingRequest !== "[]" && voicingRequestDone !== voicingRequest;
  const columnMode = score?.ColumnMode === 1 || score?.ColumnMode === 2 ? score.ColumnMode : 0;
  const activeColumnMode = mode === "compose" ? columnMode : undefined;
  const paletteLabel = score?.SelectedKey?.trim() || score?.OriginalKey?.trim() || "C";
  const customKey = paletteKeyName(paletteLabel);
  const composeVoicings = useMemo(() => score?.CustomChordPalette?.length
    ? mergeCustomVoicings(voicings, JSON.parse(voicingRequest), score.CustomChordPalette, customKey)
    : voicings, [voicings, voicingRequest, score?.CustomChordPalette, customKey]);
  const activeVoicings = mode === "compose" ? composeVoicings : voicings;
  const printLayout = useMemo(() => score ? layoutScore(document.createElement("canvas"), score, {
    voicings: activeVoicings, mode: chordDisplay, overview, columnMode: activeColumnMode,
  }) : undefined, [score, activeVoicings, chordDisplay, overview, activeColumnMode]);
  const layout = useMemo(() => printLayout && mode === "compose" ? editableScoreLayout(printLayout) : printLayout,
    [printLayout, mode]);
  const palette = commonChordPalette(paletteLabel);
  for (const entry of score?.CustomChordPalette ?? []) {
    if (entry.key === customKey && !palette.some((name) => name.toLowerCase() === entry.name.toLowerCase())) palette.push(entry.name);
  }
  const paged = !!layout && (a4 || !layout.fitsPng);
  const pageIndex = layout ? Math.min(page, layout.pages.length - 1) : 0;
  const scoreId = current?.id;
  useLayoutEffect(() => {
    if (!scoreId || mode !== "compose") return;
    if (scoreScroll.current) scoreScroll.current.scrollTop = 0;
    if (paperViewport.current) paperViewport.current.scrollLeft = 0;
  }, [scoreId, mode]);

  function turnScorePage(nextPage: number) {
    setPage(nextPage);
    if (scoreScroll.current) scoreScroll.current.scrollTop = 0;
  }
  useEffect(() => {
    const viewport = paperViewport.current;
    const scroll = scoreScroll.current;
    if (!hasScore || mode !== "compose" || !viewport || !scroll) return;
    let pan: { pointer: number; buttons: number; x: number; y: number; left: number; top: number } | undefined;
    const start = (event: PointerEvent) => {
      if (event.pointerType !== "mouse" || (event.button !== 0 && event.button !== 1) || pan || !(event.target instanceof Element) ||
        !event.target.closest(".score-preview") || event.target.closest("input, textarea, select, [contenteditable]")) return;
      if (event.button === 0) {
        if (event.target !== canvas.current || !layout) return;
        const bounds = canvas.current.getBoundingClientRect();
        if (!bounds.width || !bounds.height || hitTestScore(layout,
          (event.clientY - bounds.top) / bounds.height, paged ? pageIndex : undefined,
          (event.clientX - bounds.left) / bounds.width)) return;
      } else {
        event.preventDefault();
        viewport.setPointerCapture(event.pointerId);
        viewport.dataset.panning = "true";
      }
      pan = { pointer: event.pointerId, buttons: event.button === 1 ? 4 : 1, x: event.clientX, y: event.clientY,
        left: viewport.scrollLeft, top: scroll.scrollTop };
    };
    const end = (event?: PointerEvent) => {
      if (!pan || (event && pan.pointer !== event.pointerId)) return;
      const { pointer } = pan;
      pan = undefined;
      delete viewport.dataset.panning;
      if (viewport.hasPointerCapture(pointer)) viewport.releasePointerCapture(pointer);
    };
    const move = (event: PointerEvent) => {
      if (!pan || pan.pointer !== event.pointerId) return;
      if (!(event.buttons & pan.buttons)) { end(event); return; }
      const dx = event.clientX - pan.x;
      const dy = event.clientY - pan.y;
      if (!viewport.hasPointerCapture(event.pointerId)) {
        if (Math.hypot(dx, dy) < 4) return;
        viewport.setPointerCapture(event.pointerId);
        viewport.dataset.panning = "true";
      }
      viewport.scrollLeft = pan.left - dx;
      scroll.scrollTop = pan.top - dy;
    };
    viewport.addEventListener("pointerdown", start);
    viewport.addEventListener("pointermove", move);
    viewport.addEventListener("pointerup", end);
    viewport.addEventListener("pointercancel", end);
    viewport.addEventListener("pointerleave", clearUncapturedPan);
    viewport.addEventListener("lostpointercapture", end);
    function clearUncapturedPan(event: PointerEvent) {
      if (!viewport?.hasPointerCapture(event.pointerId)) end(event);
    }
    return () => {
      end();
      viewport.removeEventListener("pointerdown", start);
      viewport.removeEventListener("pointermove", move);
      viewport.removeEventListener("pointerup", end);
      viewport.removeEventListener("pointercancel", end);
      viewport.removeEventListener("pointerleave", clearUncapturedPan);
      viewport.removeEventListener("lostpointercapture", end);
    };
  }, [hasScore, layout, mode, pageIndex, paged]);
  useLayoutEffect(() => {
    if (revealLine === undefined || !layout) return;
    const nextPage = scorePageForLine(layout, revealLine);
    if (paged && nextPage >= 0) setPage(nextPage);
    setRevealLine(undefined);
  }, [layout, paged, revealLine]);

  const message = useCallback((text: string, error = false) => setStatus({ text, error }), []);
  useEffect(() => {
    void invoke("set_score_audition_volume", { volume: auditionVolume / 100 })
      .catch((error) => message(String(error), true));
  }, [auditionVolume, message]);
  useEffect(() => {
    void invoke("set_backing_volume", { volume: backingVolume / 100 })
      .catch((error) => message(String(error), true));
  }, [backingVolume, message]);
  useEffect(() => {
    void invoke("set_metronome_volume", { volume: metronomeVolume / 100 })
      .catch((error) => message(String(error), true));
  }, [metronomeVolume, message]);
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
  const [autoTabClick, setAutoTabClick] = useState(() => localStorage.getItem("stringnote.autoTabClick") === "on");
  const [desktopTray, setDesktopTray] = useState<{ available: boolean; closeToTray: boolean; practiceFullscreen: boolean }>();
  const changePracticeFullscreen = useCallback((enabled: boolean) => {
    if (!desktopTray?.practiceFullscreen || fullscreenSwitching.current) return;
    fullscreenSwitching.current = true;
    void invoke("set_practice_fullscreen", { enabled })
      .then(() => {
        fullscreenSwitching.current = false;
        setPracticeFullscreen(enabled);
      }, (error) => {
        fullscreenSwitching.current = false;
        message(String(error), true);
      });
  }, [desktopTray?.practiceFullscreen, message]);
  useEffect(() => {
    if (mode !== "practice" && practiceFullscreen) changePracticeFullscreen(false);
  }, [mode, practiceFullscreen, changePracticeFullscreen]);
  useEffect(() => {
    let cancelled = false;
    const unsubscribers: (() => void)[] = [];
    function track(listenResult: Promise<() => void>) {
      void listenResult.then((unsubscribe) => {
        if (cancelled) unsubscribe();
        else unsubscribers.push(unsubscribe);
      }).catch(() => undefined);
    }
    track(listen("stringnote-tray-tuner", () => {
      setMenu("none");
      setDrawer("tuner");
    }));
    track(listen("stringnote-tray-settings", () => { setMenu("none"); setDrawer("settings"); }));
    track(listen<string>("stringnote-tray-tone", ({ payload }) => {
      const tone = guitarTones.find(({ value }) => value === payload)?.value;
      if (tone) {
        setComposeTone(tone);
        localStorage.setItem("stringnote.composeTone", tone);
      }
    }));
    track(listen("stringnote-tray-follow", () => {
      const enabled = localStorage.getItem("stringnote.autoTabClick") !== "on";
      localStorage.setItem("stringnote.autoTabClick", enabled ? "on" : "off");
      setAutoTabClick(enabled);
    }));
    track(listen<NonNullable<typeof desktopTray>>("stringnote-tray-status", ({ payload }) => setDesktopTray(payload)));
    track(listen<boolean>("stringnote-tray-mute", ({ payload }) => setWebAudioMuted(payload)));
    track(listen<string>("stringnote-tray-error", ({ payload }) => message(payload, true)));
    void invoke<NonNullable<typeof desktopTray>>("desktop_tray_status").then((status) => {
      if (!cancelled) setDesktopTray(status);
    }).catch(() => undefined);
    return () => { cancelled = true; unsubscribers.forEach((unsubscribe) => unsubscribe()); };
  }, [message]);
  useEffect(() => {
    let dispose: (() => void) | undefined;
    let active = true;
    void listen<StudioMode>("stringnote-tray-workspace", ({ payload }) => {
      if (!active || !["compose", "practice", "drill", "theory"].includes(payload)) return;
      setDrawer("none");
      switchMode(payload);
    }).then((unlisten) => { if (active) dispose = unlisten; else unlisten(); }).catch(() => undefined);
    return () => { active = false; dispose?.(); };
  }, [switchMode]);
  const [libraryLocation, setLibraryLocation] = useState<{
    current: string; defaultPath: string; nativeDirectoryControls: boolean; pendingParent?: string | null; lockedByEnv: boolean; warning?: string | null;
  }>();
  useEffect(() => {
    let cancelled = false;
    void invoke<NonNullable<typeof libraryLocation>>("library_location").then((location) => {
      if (!cancelled) {
        setLibraryLocation(location);
        if (location.warning) message(location.warning, true);
      }
    }).catch((error) => { if (!cancelled) message(String(error), true); });
    return () => { cancelled = true; };
  }, [message]);
  const [studioTone, setStudioTone] = useState<boolean>();
  useEffect(() => {
    if (drawer !== "settings") return;
    let cancelled = false;
    void invoke<boolean>("studio_tone_status").then((value) => { if (!cancelled) setStudioTone(value); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [drawer]);
  const [toneSources, setToneSources] = useState<{ source?: string | null; problem?: string | null }[]>([]);
  useEffect(() => {
    if (drawer !== "settings") return;
    let cancelled = false;
    void invoke<typeof toneSources>("soundfont_sources").then((sources) => {
      if (!cancelled) setToneSources(sources);
    }).catch((error) => { if (!cancelled) message(String(error), true); });
    return () => { cancelled = true; };
  }, [drawer, message]);
  const [snapshotVersion, setSnapshotVersion] = useState(0);
  const [snapshots, setSnapshots] = useState<{ id: string; createdAt: number; kind: "auto" | "manual" | "safety" }[]>([]);
  const [selectedSnapshot, setSelectedSnapshot] = useState("");
  useEffect(() => {
    if (!libraryVersion) return;
    const timer = setTimeout(() => {
      void invoke("create_library_snapshot", { manual: false }).then(() => setSnapshotVersion((version) => version + 1))
        .catch((error) => message("曲库已保存，自动快照未能创建：" + String(error), true));
    }, 8000);
    return () => clearTimeout(timer);
  }, [libraryVersion, message]);
  useEffect(() => {
    if (drawer !== "settings") return;
    let cancelled = false;
    void invoke<typeof snapshots>("list_library_snapshots").then((items) => {
      if (!cancelled) {
        setSnapshots(items);
        setSelectedSnapshot((id) => items.some((item) => item.id === id) ? id : items[0]?.id ?? "");
      }
    }).catch((error) => { if (!cancelled) message(String(error), true); });
    return () => { cancelled = true; };
  }, [drawer, snapshotVersion, message]);
  const refreshLibrary = () => setLibraryVersion((version) => version + 1);
  const toggleDrawer = (target: Exclude<OverlayDrawer, "none">) => {
    if (target === "harmony" && mode !== "compose" && mode !== "practice") return;
    setMenu("none");
    setDrawer((prev) => prev === target ? "none" : target);
  };

  useEffect(() => {
    let cancelled = false;
    void invoke<LibraryCategoryCount[]>("list_library_categories").then((items) => {
      if (cancelled) return;
      setCategoryCounts(items);
      setCategory((selected) => items.some((item) => item.label === selected) ? selected : "");
    }).catch((error) => {
      if (!cancelled) message(String(error), true);
    });
    return () => { cancelled = true; };
  }, [libraryVersion, message]);

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const results = await invoke<LibrarySummary[]>("search_library", { query, favoritesOnly, category: category || null });
        if (!cancelled) setRows(results);
      } catch (error) {
        if (!cancelled) message(String(error), true);
      }
    }, query ? 150 : 0);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [query, favoritesOnly, category, libraryVersion, message]);

  const libraryFilterKey = JSON.stringify([query.trim(), favoritesOnly, category]);
  useLayoutEffect(() => {
    const list = libraryResults.current;
    if (!list) return;
    const saved = libraryScroll.current;
    const filterChanged = saved.filter !== libraryFilterKey;
    if (filterChanged) {
      list.scrollTop = 0;
      saved.top = 0;
      saved.filter = libraryFilterKey;
      // Changing filters should start at the top, rather than scrolling to a
      // song that was already open before the filter was applied.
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
  }, [libraryFilterKey, current?.id, openedVersion, rows, sidebarOpen, practiceFullscreen, mode]);

  // Reopen the last score if it still exists; do not interrupt a manual selection.
  useEffect(() => {
    if (autoOpenedRef.current || current || !rows.length) return;
    autoOpenedRef.current = true;
    const fallback = rows[0].id;
    const recent = recentSongs[0]?.id;
    void (async () => {
      let opened: OpenScore;
      try {
        opened = await invoke<OpenScore>("open_library_score", { id: recent ?? fallback });
      } catch {
        if (!recent || recent === fallback) return;
        setRecentSongs((items) => items.filter((item) => item.id !== recent));
        opened = await invoke<OpenScore>("open_library_score", { id: fallback });
      }
      if (useSession.getState().current) return;
      setPage(0);
      setOpenedVersion((v) => v + 1);
      useSession.getState().open(opened);
    })().catch(() => {});
  }, [rows, current, recentSongs]);

  useEffect(() => {
    if (drawer !== "settings" || !jumpToSnapshots.current) return;
    const frame = requestAnimationFrame(() => {
      const target = snapshotsAnchor.current;
      if (!target) return;
      jumpToSnapshots.current = false;
      target.scrollIntoView({ block: "start" });
      target.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [drawer]);

  useLayoutEffect(() => {
    if (!layout || !canvas.current || (mode !== "compose" && mode !== "practice")) return;
    drawScore(canvas.current, layout, paged ? pageIndex : undefined);
  }, [layout, paged, pageIndex, mode]);

  useLayoutEffect(() => {
    if (revealTab === undefined || tabTarget !== null || !layout || !canvas.current || !scoreScroll.current || mode !== "compose") return;
    if (paged) {
      const targetPage = scorePageForTabPosition(layout, revealTab, 0, 0);
      if (targetPage >= 0 && targetPage !== pageIndex) {
        setPage(targetPage);
        return;
      }
    }
    const box = tabPreviewBoxes(layout, revealTab, paged ? pageIndex : undefined)[0];
    if (box) {
      const paper = canvas.current.getBoundingClientRect();
      const scroller = scoreScroll.current;
      scroller.scrollTop += paper.top + paper.height * box.yPercent / 100 - scroller.getBoundingClientRect().top - 16;
    }
    setRevealTab(undefined);
  }, [layout, mode, pageIndex, paged, revealTab, tabTarget]);

  const perform = useCallback(async <T,>(action: () => Promise<T>): Promise<T | undefined> => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      return await action();
    } catch (error) {
      message(String(error), true);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [message]);

  const mutateState = useCallback((command: string, args: Record<string, unknown>, feedback: string | ((edited: ScoreState) => string)) => {
    return perform(async () => {
      const selected = useSession.getState().current;
      if (!selected) return;
      const edited = await invoke<ScoreState>(command, { id: selected.id, revision: selected.revision, ...args });
      useSession.getState().acceptEdit(selected.id, edited);
      message(typeof feedback === "string" ? feedback : feedback(edited));
      setLibraryVersion((version) => version + 1);
      return edited;
    });
  }, [message, perform]);

  const mutate = useCallback(async (...args: Parameters<typeof mutateState>) => (await mutateState(...args))?.score, [mutateState]);

  const history = useCallback(async (action: "undo" | "redo") => {
    const state = useSession.getState().current?.history;
    if (action === "undo" ? !state?.canUndo : !state?.canRedo) return;
    return mutateState("move_score_history", { action }, action === "undo" ? "已撤销谱面编辑。" : "已重做谱面编辑。");
  }, [mutateState]);

  function optimizeComposeVoicings(score: Score) {
    void mutate("optimize_score_voicings", {}, ({ score: updated }) => {
      const changed = updated.Lines.reduce((count, line, index) => count + line.Chords.filter((chord, chordIndex) =>
        chord.ShapeId !== score.Lines[index].Chords[chordIndex].ShapeId).length, 0);
      return changed ? `已优化 ${changed} 处和弦把位。` : "当前可优化的和弦把位无需调整。";
    });
  }

  function createBlankScore() {
    void perform(async () => {
      const targetCategory = categories.includes(category) && category !== "未分类" ? category : "弹唱";
      open(await invoke<OpenScore>("create_score", { category: targetCategory }));
      setQuery("");
      setFavoritesOnly(false);
      setCategory(targetCategory);
      refreshLibrary();
      message(`已在「${targetCategory}」新建曲谱。`);
    });
  }

  const saveCurrentScore = useCallback(() => void perform(async () => {
    const active = useSession.getState().current;
    if (!active) return;
    await invoke("export_score", { id: active.id, revision: active.revision });
    try {
      await invoke("create_library_snapshot", { manual: false });
      setSnapshotVersion((version) => version + 1);
      message("当前曲谱已保存，已创建历史快照。");
    } catch (error) {
      message("当前曲谱已保存，但未创建历史快照：" + String(error), true);
    }
  }), [perform, message]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented) return;
      const focus = event.target instanceof Element ? event.target : null;
      if (event.key === "F11" && mode === "practice" && desktopTray?.practiceFullscreen
        && !focus?.closest("dialog[open], [role=menu]")) {
        event.preventDefault();
        if (!event.repeat) changePracticeFullscreen(!practiceFullscreen);
        return;
      }
      if (event.key === "Escape") {
        if (focus?.closest("dialog[open], [role=menu]")) return;
        if (mode === "practice" && practiceFullscreen && drawer === "none" && menu === "none" && !practiceMixerOpen
          && !focus?.closest("input, textarea, select, [contenteditable], .practice-backing-pair")) {
          event.preventDefault();
          changePracticeFullscreen(false);
          return;
        }
        setDrawer("none");
        setMenu("none");
        setComposeTab("none");
        setPracticeMixerOpen(false);
        setLyricTool(false);
        setStamp(false);
        return;
      }
      if (!event.defaultPrevented && !event.altKey && !event.shiftKey &&
        !(event.target instanceof Element && event.target.closest("dialog[open], input, textarea, select, [contenteditable], [role=menu]"))) {
        const modifier = event.ctrlKey || event.metaKey;
        const next = modifier ? numberedModes[event.key] : functionKeyModes[event.key];
        if (next) {
          event.preventDefault();
          if (!event.repeat && !busyRef.current) switchMode(!modifier && next === mode ? "compose" : next);
          return;
        }
      }
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "s" && mode === "compose") {
        event.preventDefault();
        if (event.target instanceof HTMLInputElement && event.target.closest(".score-header")) {
          event.target.blur();
          return;
        }
        const lyricForm = event.target instanceof HTMLElement
          ? event.target.closest<HTMLFormElement>("form.paper-lyric-form") : null;
        if (lyricForm) {
          lyricForm.requestSubmit();
          return;
        }
        saveCurrentScore();
        return;
      }
      if (key === "f") {
        event.preventDefault();
        setSidebarOpen(true);
        requestAnimationFrame(() => document.getElementById("library-query")?.focus());
        return;
      }
      if (key === "=" || key === "+") {
        event.preventDefault();
        adjustZoom(10);
        return;
      }
      if (key === "-") {
        event.preventDefault();
        adjustZoom(-10);
        return;
      }
      if (key === "0") {
        event.preventDefault();
        resetZoom();
        return;
      }
      if (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable]")) return;
      if (key !== "z" && key !== "y") return;
      event.preventDefault();
      history(key === "y" || event.shiftKey ? "redo" : "undo");
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [adjustZoom, history, mode, resetZoom, saveCurrentScore, switchMode, desktopTray?.practiceFullscreen,
    practiceFullscreen, changePracticeFullscreen, drawer, menu, practiceMixerOpen]);

  function open(opened: OpenScore) {
    setComposeTab("none");
    setPracticeScroll(false);
    setPage(0);
    setRevealTab(undefined);
    setTabTarget(null);
    setTabMenu(null);
    setFocusLine(undefined);
    setLineArrangement(undefined);
    setLyricTool(false);
    setStamp(false);
    setPickedChord("");
    setOpenedVersion((version) => version + 1);
    useSession.getState().open(opened);
    setRecentSongs((items) => rememberRecentSong(items, opened.id, opened.score.Title));
    if (mode === "drill" || mode === "theory") switchMode("compose");
  }

  const [externalOpenVersion, setExternalOpenVersion] = useState(0);
  useEffect(() => {
    let cancelled = false;
    let dispose: (() => void) | undefined;
    void listen("stringnote-platform-open", () => setExternalOpenVersion((version) => version + 1)).then((unlisten) => {
      if (cancelled) unlisten();
      else {
        dispose = unlisten;
        setExternalOpenVersion((version) => version + 1);
      }
    }).catch(() => undefined);
    return () => { cancelled = true; dispose?.(); };
  }, []);
  const processExternalOpen = useEffectEvent(async () => {
    if (busyRef.current) return;
    const ticket = await invoke<{ id: number; name: string } | null>("pending_platform_open");
    if (!ticket) return;
    await perform(async () => {
      if (!await confirm(`导入「${ticket.name}」并存到当前曲库？现有曲谱不会被覆盖。`, { title: "从 Windows 打开曲谱" })) {
        await invoke("dismiss_platform_open", { id: ticket.id });
        return;
      }
      const imported = await invoke<OpenScore>("import_platform_open", { id: ticket.id });
      autoOpenedRef.current = true;
      open(imported);
      refreshLibrary();
      message(`已打开「${ticket.name}」并存入曲库。`);
    });
  });
  useEffect(() => {
    if (busy) return;
    void processExternalOpen().catch((error) => message(String(error), true));
  }, [busy, externalOpenVersion, message]);

  function importScore(event: ChangeEvent<HTMLInputElement>) {
    const file = takeFile(event);
    if (file) importFile(file);
  }

  function importFile(file: File) {
    void perform(async () => {
      setGuitarPro(undefined);
      if (/\.(gp[345]|gpx|gp)$/i.test(file.name)) {
        const bytes = await upload(file, 16);
        const { loadGuitarPro } = await import("@/guitar-pro");
        const imported = loadGuitarPro(bytes, file.name);
        if (imported.tracks.length === 1) await importGuitarProTrack(imported, 0);
        else {
          setGuitarPro(imported);
          message("请选择要导入的 Guitar Pro 轨道。");
        }
        return;
      }
      if (/\.(png|jpe?g|webp)$/i.test(file.name)) {
        const bytes = new Uint8Array(await upload(file, 32));
        const extracted = await decodeScoreFromImageBytes(bytes, file.type || "image/png");
        open(await invoke<OpenScore>("import_score", new TextEncoder().encode(JSON.stringify(extracted))));
        message(`已从图片还原曲谱《${extracted.Title || file.name}》，并存入曲库。`);
        refreshLibrary();
        return;
      }
      const lyric = /\.(lrc|txt)$/i.test(file.name);
      if (/\.db$/i.test(file.name)) {
        await importLegacyBytes(await upload(file, 128));
        return;
      }
      const bytes = await upload(file, lyric ? 2 : 64);
      if (lyric) {
        open(await invoke<OpenScore>("import_lyrics", namedUpload(file.name.slice(0, -4), bytes)));
      } else {
        if (/\.json$/i.test(file.name)) {
          const document: unknown = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes)));
          if (document && typeof document === "object" && ("Songs" in document || "songs" in document)) {
            await importLegacyBytes(bytes);
            return;
          }
        }
        open(await invoke<OpenScore>("import_score", bytes));
      }
      message(`已打开 ${file.name}，并存入曲库。`);
      refreshLibrary();
    });
  }

  async function importGuitarProTrack(imported: GuitarProImport, index: number) {
    const { convertGuitarPro } = await import("@/guitar-pro");
    const { bytes, warnings } = convertGuitarPro(imported, imported.tracks[index]);
    open(await invoke<OpenScore>("import_score", bytes));
    setGuitarPro(undefined);
    refreshLibrary();
    message([`已导入 ${imported.name}，并存入曲库。`, ...warnings].join(" "));
  }

  function detachBacking() {
    void perform(async () => {
      const selected = useSession.getState().current;
      if (!selected?.backing) return;
      const name = selected.backing.trackName || "当前伴奏";
      if (!await confirm(`解除「${selected.score.Title}」与「${name}」的绑定？本曲的伴奏循环和对齐设置也会清除；不会删除曲谱、原始音频或独立真歌库中的歌曲。`, {
        title: "解除伴奏绑定", kind: "warning",
      })) return;
      const updated = await invoke<OpenScore>("detach_backing", { id: selected.id, revision: selected.revision });
      if (useSession.getState().current?.id !== selected.id) return;
      useSession.getState().open(updated);
      setOpenedVersion((version) => version + 1);
      refreshLibrary();
      message("已解除本曲的伴奏绑定。");
    });
  }

  function attachBacking(event: ChangeEvent<HTMLInputElement>) {
    const file = takeFile(event);
    if (!file) return;
    void perform(async () => {
      const selected = useSession.getState().current;
      if (!selected) return;
      const bytes = await upload(file, 64);
      const updated = await invoke<OpenScore>("attach_backing", namedUpload(file.name, bytes), {
        headers: { "x-score-id": selected.id, "x-score-revision": String(selected.revision) },
      });
      useSession.getState().open(updated);
      setOpenedVersion((version) => version + 1);
      refreshLibrary();
      message("伴奏已保存到曲库。");
    });
  }

  function transferDeckToScore(input: DeckBridgeInput, createNew: boolean) {
    void perform(async () => {
      const current = useSession.getState().current;
      if (createNew && input.tonic === undefined) throw new Error("请先在真歌扒谱里确认调号。");
      if (!createNew && !current) throw new Error("请先选中一张曲谱，或新建曲谱。");
      if (!createNew && current?.backing && !await confirm(
        `替换《${current.score.Title || "未命名曲谱"}》当前绑定的伴奏及其练曲设置？曲谱内容不会被替换。`,
        { title: "替换曲谱伴奏", kind: "warning" },
      )) return;
      const bytes = await upload(input.file, 64);
      const target = !createNew && current ? { id: current.id, revision: current.revision } : null;
      const header = JSON.stringify({
        filename: input.file.name,
        target,
        loopRange: input.loopRange,
        speed: input.speed,
        tonic: input.tonic ?? null,
        minor: input.minor,
      });
      const updated = await invoke<OpenScore>("bind_deck_track", namedUpload(header, bytes));
      if (createNew) {
        setQuery("");
        setFavoritesOnly(false);
        setCategory("");
        open(updated);
      } else {
        useSession.getState().open(updated);
        setOpenedVersion((version) => version + 1);
      }
      refreshLibrary();
      const loopText = input.loopRange ? "，已带入 A–B 循环" : "";
      message(createNew ? `已新建《${updated.score.Title}》并绑定原曲${loopText}。`
        : `原曲已绑定到《${updated.score.Title || "未命名曲谱"}》${loopText}，可切到「上琴练曲」。`);
    });
  }

  function importBackup(event: ChangeEvent<HTMLInputElement>) {
    const file = takeFile(event);
    if (!file) return;
    void perform(async () => importLegacyBytes(await upload(file, 128)));
  }

  async function importLegacyBytes(bytes: Awaited<ReturnType<typeof upload>>) {
    const result = await invoke<{ added: number; skipped: number; backing_tracks: number; first_added_id: string | null; wal_mode?: boolean }>(
      "import_legacy_library", bytes,
    );
    setQuery("");
    setFavoritesOnly(false);
    setCategory("");
    refreshLibrary();
    if (result.first_added_id) open(await invoke<OpenScore>("open_library_score", { id: result.first_added_id }));
    const tracks = result.backing_tracks ? `。发现 ${result.backing_tracks} 条旧音频记录，可到设置中补绑旧版伴奏` : "";
    const walTip = result.wal_mode ? "（提示：检测到直接读取了 WAL 运行库，建议先关闭旧版或使用旧版「导出备份」以免遗漏未落盘改动）" : "";
    message(`已导入 ${result.added} 首，跳过 ${result.skipped} 首已导入曲谱${tracks}。${walTip}`);
  }

  function scheduleLibraryDirectory(action: "choose" | "default" | "cancel") {
    void perform(async () => {
      let parent: string | null = null;
      if (action === "choose") {
        const picked = await selectPath({ title: "选择新曲库的上级目录（会创建独立子文件夹）", directory: true, multiple: false });
        if (typeof picked !== "string") return;
        parent = picked;
      }
      if (action !== "cancel") {
        const destination = parent ?? libraryLocation?.defaultPath ?? "默认应用目录";
        if (!await confirm(`下次启动时，把当前曲库复制到「${destination}」下新建的独立文件夹。校验通过才切换，原目录和目标已有文件都不动。继续？`, {
          title: "安排曲库目录迁移", kind: "warning",
        })) return;
      }
      const result = await invoke<NonNullable<typeof libraryLocation>>("schedule_library_directory", {
        parent, toDefault: action === "default",
      });
      setLibraryLocation(result);
      message(action === "cancel" ? "已取消待迁移安排。" : "已安排迁移。重启弦笺时才会复制和切换。");
    });
  }

  function changeSoundFont(tone: GuitarTone, reset = false) {
    void perform(async () => {
      const index = guitarTones.findIndex((entry) => entry.value === tone);
      if (index < 0) return;
      const path = reset ? null : await selectPath({
        title: `选择「${guitarTones[index].label}」的 SoundFont`,
        filters: [{ name: "SoundFont 2", extensions: ["sf2"] }], multiple: false,
      });
      if (!reset && typeof path !== "string") return;
      await invoke(reset ? "reset_soundfont" : "import_soundfont", reset ? { tone } : { tone, path });
      setToneSources(await invoke<typeof toneSources>("soundfont_sources"));
      message(reset ? "已恢复该音色的默认值。" : "自定义音色已保存，下次试听生效。");
    });
  }

  function cleanupUnusedAudio() {
    void perform(async () => {
      const plan = await invoke<{ files: number; bytes: number; token: string }>("preview_media_cleanup");
      if (!plan.files) { message("没有可清理的冗余音频。"); return; }
      const size = (plan.bytes / 1024 / 1024).toFixed(2);
      if (!await confirm(`永久清理 ${plan.files} 份未被曲谱、真歌库或历史快照引用的托管音频（约 ${size} MiB）？不会删除外部原文件。`, {
        title: "清理冗余音频", kind: "warning",
      })) return;
      const result = await invoke<{ files: number; bytes: number; failed: number }>("cleanup_unused_media", { token: plan.token });
      message(`已清理 ${result.files} 份音频，释放 ${(result.bytes / 1024 / 1024).toFixed(2)} MiB${result.failed ? `；另有 ${result.failed} 份未清理` : ""}。`, result.failed > 0);
    });
  }

  function createManualSnapshot() {
    void perform(async () => {
      await maintainRealSongDeck(() => maintainDrillProgress(() => maintainNotebook(
        () => invoke("create_library_snapshot", { manual: true }),
      )));
      setSnapshotVersion((version) => version + 1);
      message("已创建手动历史快照。");
    });
  }

  function restoreSelectedSnapshot() {
    if (!selectedSnapshot) return;
    const id = selectedSnapshot;
    void perform(async () => {
      if (!await confirm("恢复会把曲谱和伴奏关联还原到选中时间。当前曲库会先留一份安全快照；真歌库、收集本和练功记录会合并。是否继续？",
        { title: "恢复历史快照", kind: "warning" })) return;
      await maintainRealSongDeck(() => maintainDrillProgress(() => maintainNotebook(
        () => invoke("restore_library_snapshot", { id }), true,
      ), true), true);
      autoOpenedRef.current = false;
      useSession.getState().clear();
      setOpenedVersion((version) => version + 1);
      setPage(0);
      setSnapshotVersion((version) => version + 1);
      refreshLibrary();
      message("已恢复历史快照，恢复前的曲库已另存为安全快照。");
    });
  }

  function importLegacyBacking(songId: string | null = null) {
    void perform(async () => {
      const dbPath = await selectPath({ title: "选择旧版弦笺导出的数据库备份", multiple: false,
        filters: [{ name: "旧版 SQLite 曲库备份", extensions: ["db", "sqlite", "sqlite3"] }] });
      if (typeof dbPath !== "string") return;
      const sourceDirectory = await selectPath({
        title: "选择旧版曲库根目录（含 assets/audio）", directory: true, multiple: false,
      });
      if (typeof sourceDirectory !== "string") return;
      const migrate = () => invoke<{
        boundIds: string[]; alreadyBound: number; unmatched: number; unavailable: number;
        independentAdded: number; independentExisting: number;
      }>("import_legacy_backing", { dbPath, sourceDirectory, songId });
      const result = songId === null ? await maintainRealSongDeck(migrate, true) : await migrate();
      refreshLibrary();
      const selected = useSession.getState().current;
      if (selected && result.boundIds.includes(selected.id)) {
        const updated = await invoke<OpenScore>("open_library_score", { id: selected.id });
        useSession.getState().open(updated);
        setOpenedVersion((value) => value + 1);
      }
      if (songId !== null) {
        message(result.boundIds.length ? "已补绑当前曲谱的旧伴奏。"
          : result.alreadyBound ? "当前曲谱已有伴奏，未覆盖。"
          : result.unavailable ? "找到了对应的旧记录，但原音频缺失或校验失败。"
          : "这份旧库没有当前曲谱的伴奏记录。");
        return;
      }
      const skipped = [
        result.alreadyBound ? `已有绑定 ${result.alreadyBound} 条` : "",
        result.unmatched ? `未匹配旧曲谱 ID ${result.unmatched} 条` : "",
        result.unavailable ? `音频缺失、校验失败或无法播放 ${result.unavailable} 条` : "",
        result.independentExisting ? `已有独立真歌 ${result.independentExisting} 首` : "",
      ].filter(Boolean);
      message(`已补绑 ${result.boundIds.length} 首曲谱的伴奏、补迁 ${result.independentAdded} 首独立真歌${skipped.length ? `；跳过：${skipped.join("，")}` : ""}。`);
    });
  }

  function exportLibraryBackup() {
    void perform(async () => {
      const path = await save({
        defaultPath: "stringnote-backup.zip",
        filters: [{ name: "弦笺整库备份", extensions: ["zip"] }],
      });
      if (!path) return;
      const archive = await maintainRealSongDeck(() =>
        maintainDrillProgress(() => maintainNotebook(() => invoke<ArrayBuffer>("export_library_backup"))));
      await writeFile(path, new Uint8Array(archive));
      message("已导出整库备份，包含收集本、练功历史和真歌库。");
    });
  }

  function restoreLibraryBackup(event: ChangeEvent<HTMLInputElement>) {
    const file = takeFile(event);
    if (!file) return;
    void perform(async () => {
      if (!await confirm("恢复备份会替换当前曲谱和伴奏。收集本、练功历史和真歌库会合并，同一张卡片或同一首真歌保留本机设置。是否继续？", { title: "恢复整库备份", kind: "warning" })) return;
      const bytes = await upload(file, 512);
      const result = await maintainRealSongDeck(() => maintainDrillProgress(() => maintainNotebook(
        () => invoke<{ songs: number; assets: number; notebook_cards: number; drill_records: number; real_songs: number }>("restore_library_backup", bytes),
        true,
      ), true), true);
      useSession.getState().clear();
      setOpenedVersion((version) => version + 1);
      setPage(0);
      message(`已恢复整库备份：${result.songs} 首曲谱、${result.assets} 份音频资源；收集本 ${result.notebook_cards} 张，练功记录 ${result.drill_records} 项，真歌 ${result.real_songs} 首（合并后）。`);
      refreshLibrary();
    });
  }

  function openLibraryScore(id: string) {
    void perform(async () => {
      open(await invoke<OpenScore>("open_library_score", { id }));
      message("已打开曲库曲谱。");
    });
  }

  function compactSongLyrics(target: OpenScore) {
    const edit = planWrittenLyricsCompaction(target.score, document.createElement("canvas"));
    void mutate("edit_lyric_structure", { edit }, edit.joins.length
      ? `已清理歌词空格并合并 ${edit.joins.length} 处短句。` : "已清理歌词冗余空格。");
  }

  function allowLibraryDrop(event: DragEvent) {
    if (busy || mode !== "compose" || !event.dataTransfer.types.includes(librarySongDrag)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  }

  async function changeLibraryCategory(source: string, next: string | null) {
    const outcome = await perform(async () => {
      const currentId = useSession.getState().current?.id ?? null;
      try {
        const result = await invoke<{ affected: number; current: ScoreState | null }>("change_library_category", {
          source, renameTo: next, currentId,
        });
        if (currentId && result.current) useSession.getState().acceptEdit(currentId, result.current);
        setCategory((selected) => selected.toLowerCase() === source.toLowerCase() ? next ?? "弹唱" : selected);
        refreshLibrary();
        message(next ? `分类已重命名为「${next}」，更新 ${result.affected} 首曲谱。`
          : `已删除分类「${source}」，${result.affected} 首曲谱已移入「弹唱」。`);
        return { saved: true };
      } catch (reason) { return { saved: false, error: String(reason) }; }
    });
    if (outcome?.error) throw new Error(outcome.error);
    return outcome?.saved ?? false;
  }

  function placeLibrarySong(event: DragEvent, destination: { category: string } | { favorite: true }) {
    const id = event.dataTransfer.getData(librarySongDrag);
    if (!id || busy || mode !== "compose") return;
    event.preventDefault();
    void perform(async () => {
      const active = useSession.getState().current;
      const target = active?.id === id ? active : await invoke<OpenScore>("open_library_score", { id });
      if (target !== active) open(target);
      const args = { id, revision: target.revision };
      const edited = "favorite" in destination
        ? await invoke<ScoreState>("set_score_favorite", { ...args, favorite: true })
        : await invoke<ScoreState>("edit_score_details", { ...args, details: {
          title: target.score.Title, artist: target.score.Artist ?? "",
          category: destination.category === "未分类" ? "" : destination.category,
        } });
      useSession.getState().acceptEdit(id, edited);
      refreshLibrary();
      message("favorite" in destination ? "已收藏曲谱。" : `已移动到「${destination.category}」。`);
    });
  }

  async function libraryAction(id: string, action: LibraryAction, deleteConfirmed = false) {
    const active = useSession.getState().current;
    const target = active?.id === id ? active : await perform(async () => {
      const selected = await invoke<OpenScore>("open_library_score", { id });
      open(selected);
      return selected;
    });
    if (!target) return;
    if (action === "rename" || action === "category" || action === "lyrics") {
      setLibraryEdit({ kind: action, text: action === "rename" ? target.score.Title
        : action === "category" ? target.score.Category ?? "" : target.score.Lines.map((line) =>
          line.PartTitle?.trim() ? `--- ${line.PartTitle.trim()} ---\n${line.Text}` : line.Text).join("\n") });
    } else if (action === "favorite") {
      await mutate("set_score_favorite", { favorite: !target.score.Favorite }, target.score.Favorite ? "已取消收藏。" : "已收藏曲谱。");
    } else if (action === "compact") {
      compactSongLyrics(target);
    } else if (action === "json" || action === "pack") {
      exportFile(action === "json" ? "xianpu.json" : "xianpu.zip", target);
    } else if (action === "shareCard") {
      setDrawer("share");
    } else if (action === "delete" && !deleteConfirmed) {
      setLibraryDelete(target);
    } else {
      await perform(async () => {
        const args = { id: target.id, revision: target.revision };
        if (action === "duplicate") {
          open(await invoke<OpenScore>("duplicate_library_score", args));
          refreshLibrary();
          message("已创建曲谱副本。");
        } else if (action === "delete") {
          await invoke("delete_library_score", args);
          setRecentSongs((items) => items.filter((item) => item.id !== target.id));
          setLibraryDelete(undefined);
          useSession.getState().clear();
          refreshLibrary();
          const next = rows.find((row) => row.id !== target.id);
          if (next) open(await invoke<OpenScore>("open_library_score", { id: next.id }));
          message("已删除曲谱。");
        } else if (action === "shareCode") {
          await navigator.clipboard.writeText(await encodeStealthMessage(target.score));
          message("已复制两行隐形口令。");
        }
      });
    }
  }

  function exportFile(extension: "xianpu.json" | "xianpu.zip" | "png" | "pdf" | "mid", selected = current) {
    setMenu("none");
    void perform(async () => {
      if (!selected || (extension === "png" && !printLayout?.fitsPng) || (extension === "pdf" && !printLayout)
        || (diagramsPending && (extension === "png" || extension === "pdf"))) return;
      const title = selected.score.Title.trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/, "");
      const filters = {
        "xianpu.json": { name: "弦笺曲谱", extensions: ["json"] },
        "xianpu.zip": { name: "弦笺练琴包", extensions: ["zip"] },
        png: { name: "PNG", extensions: ["png"] },
        pdf: { name: "PDF", extensions: ["pdf"] },
        mid: { name: "标准 MIDI", extensions: ["mid"] },
      };
      const path = await save({ defaultPath: `${title || "弦笺曲谱"}.${extension}`, filters: [filters[extension]] });
      if (!path) return;
      let bytes: Uint8Array;
      if (extension === "pdf" && printLayout) {
        bytes = await renderPdf(printLayout, (index) => message(`正在生成第 ${index} / ${printLayout.pages.length} 页…`));
      } else if (extension === "png" && printLayout) {
        const output = document.createElement("canvas");
        drawScore(output, printLayout);
        const rawPng = new Uint8Array(await (await canvasPng(output)).arrayBuffer());
        bytes = await embedScoreInPng(rawPng, selected.score);
      } else if (extension === "mid") {
        const playback: TabMidiStep[][] = [];
        for (const [section, tab] of selected.score.TabSections.entries()) {
          playback[section] = tab.Bars?.length
            ? await invoke<TabMidiStep[]>("tab_midi_steps", { id: selected.id, revision: selected.revision, section })
            : [];
        }
        bytes = exportScoreMidi(selected.score, playback);
      } else if (extension === "xianpu.zip") {
        const archive = await invoke<ArrayBuffer>("export_practice_pack", { id: selected.id, revision: selected.revision });
        bytes = new Uint8Array(archive);
      } else {
        const json = await invoke<string>("export_score", { id: selected.id, revision: selected.revision });
        bytes = new TextEncoder().encode(json);
      }
      await writeFile(path, bytes);
      message({
        "xianpu.json": "已导出曲谱。",
        "xianpu.zip": "已导出练琴包。",
        png: "已导出高清 PNG（含隐形曲谱数据）。",
        pdf: "已导出 A4 PDF。",
        mid: "已导出标准 MIDI 文件。",
      }[extension]);
    });
  }

  useEffect(() => {
    if (!previewedTab) return;
    if (previewedTab.id !== current?.id) {
      clearPaperTabPreview();
    } else if ((mode !== "compose" && mode !== "practice") || tabTarget !== null || score?.ShowTabSections === false) {
      clearPaperTabPreview();
      void invoke("stop_tab_preview").catch((error) => message(String(error), true));
    }
  }, [previewedTab, current?.id, mode, tabTarget, score?.ShowTabSections, clearPaperTabPreview, message]);

  async function insertTabSection(placement: TabPlacement) {
    const edited = await mutate("edit_tab", { edit: { kind: "addSection", placement } }, "已插入六线谱段落。");
    if (edited) {
      const index = edited.TabSections.length - 1;
      setTabTarget(index);
      setRevealTab(index);
    }
  }

  async function togglePaperTabPreview(section: number) {
    await perform(async () => {
      const selected = useSession.getState().current;
      if (!selected) return;
      if (previewedTab?.id === selected.id && previewedTab.section === section) {
        await invoke("stop_tab_preview");
        clearPaperTabPreview();
        message("已停止六线谱试听。");
        return;
      }
      const bpm = selected.score.Bpm ?? 0;
      await invoke("start_tab_preview", {
        id: selected.id, revision: selected.revision, section, tone: composeTone,
        bpm: bpm >= 24 && bpm <= 240 ? bpm : 80,
        clickVolume: autoTabClick ? readPracticeVolume("metronome") / 100 : null,
      });
      setPreviewedTab({ id: selected.id, section });
      message("正在试听六线谱。");
    });
  }

  async function removePaperTab(section: number, title: string) {
    if (!await confirm(`删除「${title}」？`, { title: "删除六线谱", kind: "warning" })) return;
    if (previewedTab && previewedTab.id === current?.id) {
      await invoke("stop_tab_preview");
      clearPaperTabPreview();
    }
    await mutate("edit_tab", { edit: { kind: "removeSection", section } }, "已删除六线谱段落。");
  }


  const practiceSpace = useEffectEvent((event: KeyboardEvent) => {
    if (mode !== "practice" || !current || current.backing || event.defaultPrevented || event.repeat ||
        event.code !== "Space" || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.isComposing ||
        document.querySelector("dialog[open]") ||
        (event.target instanceof Element && event.target.closest("input, textarea, select, button, [contenteditable], [role=menu]"))) return;
    event.preventDefault();
    if (busyRef.current) return;
    if (previewedTab?.id === current.id) {
      void togglePaperTabPreview(previewedTab.section);
      return;
    }
    const paper = scoreScroll.current;
    const firstTab = current.score.TabSections[0];
    if (firstTab && current.score.ShowTabSections !== false && paper &&
        paper.scrollHeight - paper.clientHeight <= 2) {
      void togglePaperTabPreview(0);
    } else {
      setPracticeScroll((active) => !active);
    }
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => practiceSpace(event);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    const paper = scoreScroll.current;
    if (mode !== "practice" || !practiceScroll || !scoreId || !paper) return;
    let frame = 0;
    let last = 0;
    let position = paper.scrollTop;
    const tick = (now: number) => {
      if (last && now - last < 500) {
        if (Math.abs(position - paper.scrollTop) > 2) position = paper.scrollTop;
        position += practiceScrollSpeed * (now - last) / 1000;
        const max = Math.max(0, paper.scrollHeight - paper.clientHeight);
        if (position >= max) {
          paper.scrollTop = max;
          setPracticeScroll(false);
          message("已滚动至当前谱面末尾，自动滚屏已停止。");
          return;
        }
        paper.scrollTop = position;
      }
      last = now;
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [mode, practiceScroll, practiceScrollSpeed, scoreId, message]);

  useEffect(() => {
    if (mode !== "compose") return;
    const paste = (event: ClipboardEvent) => {
      if (event.defaultPrevented || busyRef.current || document.querySelector("dialog[open]") ||
        (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable], [role=menu]"))) return;
      const clipboard = event.clipboardData;
      if (!clipboard) return;
      const text = clipboard.getData("text/plain");
      const token = looksLikeShareInput(text);
      const image = token ? null : Array.from(clipboard.items)
        .find((item) => item.kind === "file" && item.type.startsWith("image/"))?.getAsFile();
      if (!token && !image) return;
      event.preventDefault();
      void perform(async () => {
        const score = image
          ? await decodeScoreFromImageBytes(new Uint8Array(await upload(image, 32)), image.type)
          : await decodeShareInput(text);
        const bytes = new TextEncoder().encode(JSON.stringify(score));
        open(await invoke<OpenScore>("import_score", bytes));
        refreshLibrary();
        message(`已从剪贴板导入《${score.Title || "未命名曲谱"}》。`);
      });
    };
    window.addEventListener("paste", paste);
    return () => window.removeEventListener("paste", paste);
  });

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-zinc-100 text-zinc-900"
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
        if (file && !busy) importFile(file);
      }}>
      {/* Hidden global file inputs */}
      <input ref={importFileRef} id="file" type="file" hidden accept=".json,.db,.zip,.lrc,.txt,.gp3,.gp4,.gp5,.gpx,.gp,.png,.jpg,.jpeg,.webp" onChange={importScore} />
      <input ref={legacyDbRef} id="legacy-backup" type="file" hidden accept=".db,.json" onChange={importBackup} />
      <input ref={restoreZipRef} id="restore-library-backup" type="file" hidden accept=".zip" onChange={restoreLibraryBackup} />

      {/* Top Studio Header */}
      <header className="studio-header" hidden={mode === "practice" && practiceFullscreen}>
        <div className="studio-header-start">
          <Button type="button" size="sm" variant="outline"
            className="h-8 rounded-full border-zinc-200 bg-zinc-50 px-3 text-xs font-semibold text-zinc-800 hover:bg-zinc-100"
            aria-controls="studio-library" aria-expanded={sidebarOpen} onClick={() => setSidebarOpen((v) => !v)}>
            <BookOpen className="size-3.5 text-[#236B46]" />曲库 ({libraryCount})
          </Button>
          {mode === "practice" && score?.Title && (
            <span className="studio-header-song" title={score.Title}>· {score.Title}</span>
          )}
          {mode === "compose" && <>
          <DropdownMenu.Root modal={false} open={menu === "import"} onOpenChange={(open) => {
            setMenu((current) => open ? "import" : current === "import" ? "none" : current);
          }}>
            <DropdownMenu.Trigger asChild>
            <Button type="button" size="sm" variant="outline" disabled={busy}
              className="h-8 rounded-full border-[#C5E0CF] bg-[#EEF6F1] px-3 text-xs font-semibold text-[#236B46] hover:bg-[#E1EFE7]">
              <Plus className="size-3.5" />导入 ▾
            </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="library-menu studio-file-menu" align="start" sideOffset={5} collisionPadding={8}>
                <DropdownMenu.Item className="library-menu-item studio-file-menu-item"
                  onSelect={() => { setMenu("none"); importFileRef.current?.click(); }}>
                  <FolderOpen className="size-3.5 text-[#236B46]" />文件 (GP / LRC / JSON / PNG)
                </DropdownMenu.Item>
                <DropdownMenu.Item className="library-menu-item studio-file-menu-item"
                  onSelect={() => { setFretboardSolo(undefined); setArrangeCurrentSong(false); toggleDrawer("ai"); }}>
                  <Sparkles className="size-3.5 text-[#236B46]" />AI 识谱与编排
                </DropdownMenu.Item>
                <DropdownMenu.Item className="library-menu-item studio-file-menu-item"
                  onSelect={() => toggleDrawer("share")}>
                  <Share2 className="size-3.5 text-[#236B46]" />口令 / 二维码名片卡
                </DropdownMenu.Item>
                <DropdownMenu.Item className="library-menu-item studio-file-menu-item"
                  onSelect={() => { setMenu("none"); legacyDbRef.current?.click(); }}>
                  <Upload className="size-3.5 text-zinc-500" />导入旧版曲库（.db / .json）
                </DropdownMenu.Item>
                {mode === "compose" && <DropdownMenu.Item className="library-menu-item studio-file-menu-item"
                  disabled={busy} onSelect={() => { setMenu("none"); createBlankScore(); }}>
                  <Plus className="size-3.5 text-[#236B46]" />新建空白曲谱
                </DropdownMenu.Item>}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
          <Button id="undo" type="button" size="sm" variant="ghost" className="h-8 w-8 p-0 text-zinc-600"
            disabled={busy || !current?.history.canUndo}
            onClick={() => history("undo")} title="撤销 (Ctrl/⌘+Z)"><Undo2 className="size-3.5" /></Button>
          <Button id="redo" type="button" size="sm" variant="ghost" className="h-8 w-8 p-0 text-zinc-600"
            disabled={busy || !current?.history.canRedo}
            onClick={() => history("redo")} title="重做 (Ctrl/⌘+Y)"><Redo2 className="size-3.5" /></Button>
          </>}
        </div>

        {/* 4-Mode Segmented Switcher (01-editor-workspace.png style) */}
        <nav aria-label="工作区模式" className="studio-modes">
          {([
            { id: "compose", label: "写谱编曲", icon: PenLine },
            { id: "practice", label: "上琴练曲", icon: Music },
            { id: "drill", label: "每日练功", icon: Flame },
            { id: "theory", label: "扒谱与指板", icon: Compass },
          ] as const).map(({ id, label, icon: Icon }) => {
            const active = mode === id;
            return (
              <button key={id} type="button" aria-pressed={active}
                onClick={() => switchMode(id)}
                className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-3 text-xs transition ${
                  active
                    ? "bg-white font-semibold text-zinc-900 shadow-xs"
                    : "font-medium text-zinc-500 hover:text-zinc-800"
                }`}>
                <Icon className={`size-3.5 ${active ? "text-[#236B46]" : ""}`} />{label}
              </button>
            );
          })}
        </nav>

        {/* Right Tools & Export */}
        <div className="studio-header-actions">
          {current && mode === "compose" && <ScoreArrangement key={`${openedVersion}-${lineArrangement?.seq ?? 0}`}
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
                : edit.kind === "autoSegment" ? ({ score }) => {
                  const count = score.Lines.filter((line, index) => line.PartTitle !== current.score.Lines[index].PartTitle).length;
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
              if (action === "batch") void libraryAction(current.id, "lyrics");
              else if (action === "compact") compactSongLyrics(current);
              else if (action === "tab") setTabToolsOpen(true);
              else setTransposeOpen(true);
            }} />}
          {current && mode === "compose" && <Button type="button" size="sm" variant="ghost" disabled={busy}
            onClick={saveCurrentScore} title="保存到曲库（Ctrl+S）">保存</Button>}
          {current && mode === "practice" && (
            <Button type="button" size="sm" variant={drawer === "harmony" ? "secondary" : "ghost"}
              className="h-8 px-2.5 text-xs text-zinc-700" disabled={busy}
              onClick={() => toggleDrawer("harmony")}>★ 选调/和声</Button>
          )}
          {(mode === "compose" || mode === "practice") && <DropdownMenu.Root modal={false} open={menu === "export"} onOpenChange={(open) => {
            setMenu((current) => open ? "export" : current === "export" ? "none" : current);
          }}>
            <DropdownMenu.Trigger asChild>
            <Button type="button" size="sm" disabled={busy || !current}
              className="h-8 rounded-full bg-zinc-900 px-3.5 text-xs font-medium text-white hover:bg-zinc-800">
              <Download className="size-3.5" />导出 ▾
            </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="library-menu studio-file-menu" align="end" sideOffset={5} collisionPadding={8}>
                {current && <>
                {mode === "compose" && <>
                  <DropdownMenu.Item className="library-menu-item studio-file-menu-item"
                    onSelect={() => { setMenu("none"); void libraryAction(current.id, "shareCode"); }}>复制隐形分享口令</DropdownMenu.Item>
                  <DropdownMenu.Item className="library-menu-item studio-file-menu-item"
                    onSelect={() => { setMenu("none"); void libraryAction(current.id, "shareCard"); }}>生成二维码名片卡</DropdownMenu.Item>
                  <DropdownMenu.Item className="library-menu-item studio-file-menu-item"
                    onSelect={() => {
                      setMenu("none");
                      void perform(async () => {
                        await navigator.clipboard.writeText(await encodeShareToken(current.score));
                        message("已复制纯文本备用口令。");
                      });
                    }}>复制纯文本备用口令</DropdownMenu.Item>
                </>}
                <DropdownMenu.Item id="save-png" className="library-menu-item studio-file-menu-item"
                  disabled={!layout?.fitsPng || diagramsPending} onSelect={() => exportFile("png")}>导出高清 PNG</DropdownMenu.Item>
                <DropdownMenu.Item id="save-pdf" className="library-menu-item studio-file-menu-item"
                  disabled={!layout || diagramsPending} onSelect={() => exportFile("pdf")}>导出 A4 PDF</DropdownMenu.Item>
                {mode === "compose" && <DropdownMenu.Item className="library-menu-item studio-file-menu-item"
                  disabled={!printLayout || diagramsPending || busy} onSelect={() => {
                    if (!printLayout) return;
                    setMenu("none");
                    void perform(async () => printScore(printLayout));
                  }}>打印 A4 谱面（矢量）…</DropdownMenu.Item>}
                <DropdownMenu.Item id="save-midi" className="library-menu-item studio-file-menu-item"
                  onSelect={() => exportFile("mid")}>导出标准 MIDI</DropdownMenu.Item>
                <DropdownMenu.Item id="save-score" className="library-menu-item studio-file-menu-item"
                  onSelect={() => exportFile("xianpu.json")}>导出 .xianpu.json</DropdownMenu.Item>
                {current.backing && (
                  <DropdownMenu.Item className="library-menu-item studio-file-menu-item"
                    onSelect={() => exportFile("xianpu.zip")}>导出练琴包 (.zip)</DropdownMenu.Item>
                )}
                <DropdownMenu.Item className="library-menu-item studio-file-menu-item"
                  onSelect={() => toggleDrawer("share")}>口令 / 二维码名片卡</DropdownMenu.Item>
                </>}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>}
          <Button type="button" size="sm" variant={drawer === "tuner" ? "secondary" : "ghost"}
            className="h-8 px-2.5 text-xs text-zinc-700"
            onClick={() => toggleDrawer("tuner")}>
            <Guitar className="size-3.5" />调音
          </Button>
          <Button id="open-settings" type="button" size="sm" variant={drawer === "settings" ? "secondary" : "ghost"}
            className="h-8 px-2.5 text-xs text-zinc-700" aria-haspopup="dialog"
            onClick={() => toggleDrawer("settings")}>
            <Settings className="size-3.5" />设置
          </Button>
          <Button id="toggle-focus" type="button" size="sm" variant="ghost" className="h-8 w-8 p-0 text-zinc-600"
            onClick={() => setSidebarOpen((v) => !v)} aria-pressed={!sidebarOpen} title={sidebarOpen ? "隐藏曲库，专注看谱" : "恢复曲库栏"}>
            {sidebarOpen ? <Maximize2 className="size-3.5" /> : <Minimize2 className="size-3.5" />}
          </Button>
        </div>
      </header>

      {/* Main Studio Body */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Library Sidebar */}
        {sidebarOpen && !(mode === "practice" && practiceFullscreen) && (
          <>
          <aside id="studio-library" className="studio-library flex shrink-0 flex-col border-r border-zinc-200 bg-zinc-50"
            style={{ width: libraryWidth, maxWidth: "55%" }}>
            <div className="studio-library-head">
              <span className="studio-library-caption">本地曲库
                <span className="studio-library-count">{category || favoritesOnly || query.trim() ? `${rows.length >= 200 ? "200+" : rows.length}/${libraryCount}` : libraryCount}</span>
              </span>
              <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={busy}
                onClick={createBlankScore}>
                <Plus className="size-3" />新建
              </Button>
              <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={busy || !current}
                onClick={() => current && void libraryAction(current.id, "duplicate")}>副本</Button>
            </div>
            <div className="grid gap-2 border-b border-zinc-100 p-2.5">
              <Input id="library-query" type="search" value={query} placeholder="搜索歌名、原唱、歌词或和弦…"
                className="h-8 text-xs" onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "ArrowDown" || event.nativeEvent.isComposing) return;
                  const list = libraryResults.current;
                  const row = list?.querySelector<HTMLButtonElement>(".studio-library-row:not(:disabled)");
                  if (!list || !row) return;
                  event.preventDefault();
                  row.focus({ preventScroll: true });
                  revealLibraryRow(list, row);
                }} />
              <div className="flex flex-wrap gap-1">
                <Button type="button" size="sm" className="h-6 rounded-full px-2.5 text-[11px]"
                  variant={!favoritesOnly && !category ? "default" : "outline"}
                  onClick={() => { setFavoritesOnly(false); setCategory(""); }}>全部 <span className="opacity-70">{libraryCount}</span></Button>
                <Button type="button" size="sm" className="h-6 rounded-full px-2.5 text-[11px]"
                  variant={favoritesOnly ? "default" : "outline"}
                  onDragOver={allowLibraryDrop} onDrop={(event) => placeLibrarySong(event, { favorite: true })}
                  onClick={() => { setCategory(""); setFavoritesOnly((v) => !v); }}>★ 收藏 <span className="opacity-70">{favoriteCount}</span></Button>
                {categoryCounts.map(({ label: item, songs }) => (
                  <LibraryCategoryMenu key={item} category={item} enabled={mode === "compose"} busy={busy} change={changeLibraryCategory}>
                  <Button type="button" size="sm" className="h-6 rounded-full px-2.5 text-[11px]"
                    variant={category === item ? "default" : "outline"}
                    onDragOver={allowLibraryDrop} onDrop={(event) => placeLibrarySong(event, { category: item })}
                    onClick={() => { setFavoritesOnly(false); setCategory((c) => c === item ? "" : item); }}>
                    {item} <span className="opacity-70">{songs}</span>
                  </Button>
                  </LibraryCategoryMenu>
                ))}
                <DropdownMenu.Root>
                  <DropdownMenu.Trigger asChild>
                    <Button type="button" size="sm" variant="outline" className="h-6 rounded-full px-2.5 text-[11px]"
                      disabled={busy}>最近打开 ▾</Button>
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content className="library-menu" align="start" sideOffset={4} collisionPadding={8}>
                      {!recentSongs.length && <DropdownMenu.Item className="library-menu-item" disabled>暂无最近打开记录</DropdownMenu.Item>}
                      {recentSongs.map((item) => <DropdownMenu.Item key={item.id} className="library-menu-item"
                        onSelect={() => openLibraryScore(item.id)}>{rows.find((row) => row.id === item.id)?.title || item.title}</DropdownMenu.Item>)}
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu.Root>
                {mode === "compose" && <Button type="button" size="sm" variant="outline"
                  className="h-6 rounded-full px-2.5 text-[11px]" disabled={busy}
                  onClick={() => setNewCategory("")}>＋ 分类</Button>}
              </div>
            </div>
            <ul ref={libraryResults} id="library-results" aria-label="曲库搜索结果" className="studio-library-results"
              onScroll={(event) => { libraryScroll.current.top = event.currentTarget.scrollTop; }}
              onKeyDown={(event) => {
                if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
                const origin = event.target instanceof Element ? event.target.closest(".studio-library-row") : null;
                if (!origin || !["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
                const list = event.currentTarget;
                const buttons = Array.from(list.querySelectorAll<HTMLButtonElement>(".studio-library-row:not(:disabled)"));
                const index = buttons.findIndex((button) => button === origin);
                if (index < 0) return;
                const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
                  : Math.max(0, Math.min(buttons.length - 1, index + (event.key === "ArrowUp" ? -1 : 1)));
                event.preventDefault();
                buttons[next].focus({ preventScroll: true });
                revealLibraryRow(list, buttons[next]);
              }}>
              {rows.length ? rows.map((row) => {
                const active = row.id === current?.id;
                const updated = libraryDate(row.legacy_updated_at);
                return (
                  <li key={row.id}>
                    <LibraryRowMenu favorite={row.favorite} hasBacking={row.has_backing} backingBytes={row.backing_bytes}
                      busy={busy || mode !== "compose"} onAction={(action) => void libraryAction(row.id, action)}>
                    <button type="button" disabled={busy} aria-current={active}
                      draggable={mode === "compose" && !busy} onDragStart={(event) => {
                        event.dataTransfer.effectAllowed = "move";
                        event.dataTransfer.setData(librarySongDrag, row.id);
                      }}
                      onClick={() => openLibraryScore(row.id)}
                      className="studio-library-row">
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="truncate text-sm font-semibold">{row.title || "未命名歌曲"}</span>
                        {row.key && <span className="ml-auto shrink-0 rounded border border-[#C5E0CF] bg-[#EEF6F1] px-1.5 text-[11px] font-semibold text-[#236B46]">
                          {row.key}{Number.parseInt(row.capo.match(/\d+/)?.[0] ?? "0", 10) > 0 ? ` · ${row.capo.match(/\d+/)?.[0]}品` : ""}
                        </span>}
                        {row.favorite && <Star className="size-3 shrink-0 fill-amber-400 text-amber-400" />}
                      </div>
                      <div className="studio-library-meta">
                        <span className="truncate">{[row.artist || "未知歌手", row.category || "未分类"].join(" · ")}</span>
                        {updated && <time dateTime={row.legacy_updated_at ?? undefined} title="旧曲谱记录时间">{updated}</time>}
                      </div>
                    </button>
                    </LibraryRowMenu>
                  </li>
                );
              }) : (
                <li className="px-2 py-6 text-center text-xs text-zinc-400">
                  {query.trim() || favoritesOnly || category ? "没有匹配曲谱。" : "曲库暂无曲谱，点击左上角导入或新建。"}
                </li>
              )}
            </ul>
            {mode === "compose" && current && <div className="studio-library-actions">
              {current && (
                <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={busy}
                  onClick={() => void mutate("set_score_favorite", { favorite: !score?.Favorite },
                    score?.Favorite ? "已取消收藏。" : "已收藏曲谱。")}>
                  <Star className={`size-3 ${score?.Favorite ? "fill-amber-400 text-amber-400" : ""}`} />
                  {score?.Favorite ? "已藏" : "收藏"}
                </Button>
              )}
              {current && mode === "compose" && <>
                <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={busy}
                  onClick={() => void libraryAction(current.id, "rename")}>重命名</Button>
                <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={busy}
                  onClick={() => void libraryAction(current.id, "lyrics")}>改词</Button>
                <Button type="button" size="sm" variant="outline" className="studio-library-delete" disabled={busy}
                  onClick={() => void libraryAction(current.id, "delete")}>删除</Button>
              </>}
            </div>}
            {mode === "compose" && <div className="studio-library-backups" aria-label="曲库备份">
              <Button id="export-library-backup" type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs"
                disabled={busy} onClick={exportLibraryBackup}>导出备份</Button>
              <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs"
                disabled={busy} onClick={() => restoreZipRef.current?.click()}>恢复备份</Button>
              <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" disabled={busy}
                onClick={() => { jumpToSnapshots.current = true; setDrawer("settings"); }}>历史快照</Button>
            </div>}
          </aside>
          <div role="separator" aria-label="调整曲库宽度" aria-orientation="vertical" aria-controls="studio-library"
            aria-valuemin={170} aria-valuemax={420} aria-valuenow={libraryWidth} tabIndex={0}
            className="w-1 shrink-0 cursor-col-resize touch-none bg-zinc-100 hover:bg-[#C5E0CF] focus-visible:bg-[#C5E0CF]"
            onPointerDown={(event) => {
              if (event.button !== 0 || !event.isPrimary) return;
              event.preventDefault();
              libraryDragStart.current = { pointerId: event.pointerId, x: event.clientX, width: libraryWidth };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              const start = libraryDragStart.current;
              if (start?.pointerId === event.pointerId) resizeLibrary(start.width + event.clientX - start.x);
            }}
            onLostPointerCapture={() => { libraryDragStart.current = null; }}
            onKeyDown={(event) => {
              const width = event.key === "ArrowLeft" ? libraryWidth - 10
                : event.key === "ArrowRight" ? libraryWidth + 10
                : event.key === "Home" ? 170 : event.key === "End" ? 420 : null;
              if (width !== null) { event.preventDefault(); event.stopPropagation(); resizeLibrary(width); }
            }} />
          </>
        )}

        {/* Right Workspace: the practice dock does not overlay the scrollable score. */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <main ref={scoreScroll} className={`flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto ${mode === "drill" || mode === "theory" ? "bg-white" : "p-4"}`}>
          {guitarPro && <form className="guitar-pro-track" onSubmit={(event) => {
            event.preventDefault();
            const index = Number(new FormData(event.currentTarget).get("track"));
            void perform(() => importGuitarProTrack(guitarPro, index));
          }}>
            <label>Guitar Pro 轨道 <NativeSelect name="track" disabled={busy}>
              {guitarPro.tracks.map((staff, index) => <option key={index} value={index}>
                {staff.track.index + 1} · {staff.track.name.trim() || "吉他"} · {staff.bars.length} 小节
              </option>)}
            </NativeSelect></label>
            <Button type="submit" disabled={busy}>导入轨道</Button>
            <Button type="button" variant="outline" disabled={busy} onClick={() => {
              setGuitarPro(undefined);
              message("已取消 Guitar Pro 导入。");
            }}>取消</Button>
          </form>}

          {/* Mode: 每日练功 */}
          {mode === "drill" && (
            <TheoryStudio key="mode-drill" mode="drill" initialPanel="drill"
              insertDrill={current && !busy ? async (source) => {
                const updated = await mutate("edit_tab", { edit: { kind: "insertSection", source, placement: { kind: "outro" } } },
                  "练习六线谱已插入当前曲谱末尾，可撤销。");
                if (updated) {
                  setRevealTab(updated.TabSections.length - 1);
                  switchMode("compose");
                }
              } : undefined}
              songContext={{ key: current?.score.SelectedKey || current?.score.OriginalKey, capo: current?.score.Capo, fingeringKey: !!current?.score.SelectedKey }}
              close={() => switchMode("compose")} message={message} saveDrill={(drill) => {
              void perform(async () => {
                const bytes = new TextEncoder().encode(JSON.stringify(drill));
                open(await invoke<OpenScore>("import_score", bytes));
                refreshLibrary();
                message("练习六线谱已存入曲库。");
              });
            }} />
          )}

          {/* Mode: 扒谱与指板 */}
          {mode === "theory" && (
            <TheoryStudio key="mode-theory" mode="theory" initialPanel={songGroove ? "groove" : "lessons"} songGroove={songGroove}
              onOpenTuner={() => toggleDrawer("tuner")}
              songContext={{ key: current?.score.SelectedKey || current?.score.OriginalKey, capo: current?.score.Capo, fingeringKey: !!current?.score.SelectedKey }}
              deckBridge={{ currentTitle: current ? current.score.Title || "未命名曲谱" : undefined, busy, transfer: transferDeckToScore }}
              onSoloFromFretboard={(context) => {
                setArrangeCurrentSong(false);
                setFretboardSolo(context);
                setDrawer("ai");
              }}
              canInsertGrooveInterlude={!!current?.score.Lines.length}
              insertGroove={songGroove && current ? async (source, kind) => {
                const placement = kind === "interlude"
                  ? { kind, afterLine: Math.min(3, current.score.Lines.length - 1) } : { kind };
                const updated = await mutate("edit_tab", { edit: { kind: "insertSection", source, placement } },
                  `已插入伴奏六线谱，共 ${source.Bars.length} 小节，可撤销。`);
                if (updated) {
                  setRevealTab(updated.TabSections.length - 1);
                  switchMode("compose");
                }
              } : undefined}
              close={() => switchMode("compose")} message={message} saveDrill={(drill) => {
              void perform(async () => {
                const bytes = new TextEncoder().encode(JSON.stringify(drill));
                open(await invoke<OpenScore>("import_score", bytes));
                refreshLibrary();
                message("练习六线谱已存入曲库。");
              });
            }} />
          )}

          {/* Mode: 写谱编曲 / 上琴练曲 */}
          {(mode === "compose" || mode === "practice") && (
            <>
              {current ? (
                <div className={`mx-auto flex w-full flex-col gap-3 ${mode === "compose" ? "max-w-[1240px]" : practiceFullscreen ? "max-w-[1460px]" : "max-w-[1040px]"}`}>
                  {/* Compose Editor Toolbar & Expandable Drawer */}
                  {mode === "compose" && (
                    <Card className="compose-toolbar gap-0 border-zinc-200" aria-label="写谱工具栏">
                      <div className="compose-palette" aria-label="常用和弦与编辑方式">
                        <div className="compose-palette-mode">
                          <Button type="button" size="sm" variant={stamp ? "default" : "outline"} aria-pressed={stamp}
                            disabled={busy || current.score.Lines.length === 0}
                            title="持续在歌词字位放置当前和弦，Esc 退出"
                            onClick={() => {
                              setLyricTool(false);
                              if (!pickedChord) setPickedChord(palette[0]);
                              setStamp((active) => !active);
                            }}>{stamp ? `连点 ${pickedChord}` : "连点"}</Button>
                          <Button type="button" size="sm" variant={lyricTool ? "default" : "outline"}
                            disabled={busy || current.score.Lines.length === 0} aria-pressed={lyricTool}
                            onClick={() => { setStamp(false); setLyricTool((active) => !active); }}
                            title="点击后，在谱面点一行即可改词">{lyricTool ? "点歌词改词" : "改词"}</Button>
                          <span className="compose-palette-label">{paletteLabel} 调常用和弦：</span>
                        </div>
                        <div className="compose-palette-chords">
                          {palette.map((chord) => {
                            const custom = current.score.CustomChordPalette?.find((entry) => entry.key === customKey &&
                              entry.name.toLowerCase() === chord.toLowerCase());
                            return <ContextMenu.Root key={chord}><ContextMenu.Trigger asChild disabled={busy}>
                            <Button type="button" size="sm" variant={pickedChord === chord ? "default" : "outline"}
                              className={`h-7 rounded-lg px-2.5 text-xs font-semibold ${pickedChord === chord ? "" : "bg-zinc-50"}`}
                              draggable={!busy} disabled={busy} aria-pressed={pickedChord === chord}
                              title={`拖到歌词插入 ${chord}，或选中后点字填入`}
                              onDragStart={(event) => dragChord(event, { name: chord })}
                              onClick={() => {
                                setLyricTool(false);
                                setPickedChord((picked) => !stamp && picked === chord ? "" : chord);
                              }}>{chord}</Button>
                            </ContextMenu.Trigger><ContextMenu.Portal>
                              <ContextMenu.Content className="library-menu" collisionPadding={8}>
                                <ContextMenu.Item className="library-menu-item" onSelect={() => setEditingPaletteChord(custom ?? {
                                  name: chord, key: customKey, frets: selectedVoicing(composeVoicings[chord])?.frets ?? null,
                                })}>自定义「{chord}」左手按法…</ContextMenu.Item>
                                {custom && <ContextMenu.Item className="library-menu-item" onSelect={async () => {
                                  if (await mutate("remove_score_palette_chord", { key: customKey, name: chord }, `已从 ${customKey} 调移除自定义和弦。`)) {
                                    setPickedChord((current) => current === chord ? "" : current);
                                  }
                                }}>从 {customKey} 调移除「{chord}」</ContextMenu.Item>}
                              </ContextMenu.Content>
                            </ContextMenu.Portal></ContextMenu.Root>;
                          })}
                          <Button type="button" size="xs" variant="outline" className="h-7 rounded-lg border-[#C5E0CF] bg-[#EEF6F1] text-[#236B46]"
                            disabled={busy} onClick={() => setAddingChord(true)}>＋ 加和弦</Button>
                        </div>
                      </div>
                      <div className="compose-tools">
                          <label className="flex items-center gap-1 text-zinc-500">
                            排版
                            <StudioSelect label="谱面排版" value={columnMode} disabled={busy}
                              options={[[0, "合行紧凑"], [1, "逐句单行"], [2, "双栏对照"]]}
                              onChange={(value) => void mutate("set_score_column_mode", { mode: Number(value) }, "已保存谱面排版。")} />
                          </label>
                          <label className="flex items-center gap-1 text-zinc-500">显示
                            <StudioSelect label="和弦显示" value={chordDisplay} disabled={busy}
                              options={[["name", "和弦名"], ["diagram", "指法图"], ["first-diagram", "首现指法图"], ["degree", "级数"]]}
                              onChange={(mode) => void mutate("set_score_chord_presentation", { mode, overview }, "已保存和弦显示方式。")} />
                          </label>
                          <Button type="button" size="sm" variant={overview ? "default" : "outline"} aria-pressed={overview} disabled={busy}
                            onClick={() => void mutate("set_score_chord_presentation", { mode: chordDisplay, overview: !overview },
                              overview ? "已隐藏谱首和弦图。" : "已显示谱首和弦图。")}>谱首和弦图</Button>
                          <label className="flex items-center gap-1 text-zinc-500">
                            音色
                            <StudioSelect label="写谱试听音色" value={composeTone}
                              options={guitarTones.map(({value, label}) => [value, label])}
                              onChange={(value) => {
                                const tone = value as GuitarTone;
                                setComposeTone(tone);
                                localStorage.setItem("stringnote.composeTone", tone);
                              }} />
                          </label>
                          <span className="compose-toolbar-divider" aria-hidden="true" />
                          <Button type="button" size="sm" variant="outline"
                            disabled={busy || !current.score.Lines.some((line) => line.Chords.length)}
                            onClick={() => optimizeComposeVoicings(current.score)}>顺畅把位</Button>
                          <div ref={setChordToolbar} />
                          <DropdownMenu.Root open={tabToolsOpen} onOpenChange={setTabToolsOpen}>
                            <DropdownMenu.Trigger asChild>
                              <Button type="button" size="sm" variant="outline" disabled={busy} className="compose-add-tab" title="添加或编辑六线谱">
                                ＋ 六线谱
                              </Button>
                            </DropdownMenu.Trigger>
                            <DropdownMenu.Portal>
                              <DropdownMenu.Content className="library-menu" align="start" sideOffset={4} collisionPadding={8}>
                                <DropdownMenu.Item className="library-menu-item"
                                  onSelect={() => void insertTabSection({ kind: "intro" })}>添加前奏六线谱…</DropdownMenu.Item>
                                <DropdownMenu.Item className="library-menu-item" disabled={!current.score.Lines.length}
                                  onSelect={() => {
                                    const count = current.score.Lines.length;
                                    const index = focusLine?.index;
                                    const afterLine = index !== undefined && index >= 0 && index < count
                                      ? index : Math.max(0, Math.floor(count / 2) - 1);
                                    void insertTabSection({ kind: "interlude", afterLine });
                                  }}>添加间奏六线谱…</DropdownMenu.Item>
                                <DropdownMenu.Item className="library-menu-item"
                                  onSelect={() => void insertTabSection({ kind: "outro" })}>添加尾奏六线谱…</DropdownMenu.Item>
                                <DropdownMenu.Separator className="library-menu-separator" />
                                <DropdownMenu.Item className="library-menu-item"
                                  disabled={!current.score.Lines.some((line) => !line.IsReferenceLine && line.Chords.some((chord) => chord.Name.trim()))}
                                  onSelect={() => {
                                    setSongGroove(scoreGrooveProgression(current.score));
                                    switchMode("theory");
                                  }}>用本曲和弦生成伴奏六线谱…</DropdownMenu.Item>
                                <DropdownMenu.Item className="library-menu-item"
                                  onSelect={() => { setFretboardSolo(undefined); setArrangeCurrentSong(true); setDrawer("ai"); }}>
                                  AI 按本曲和弦编间奏 Solo…
                                </DropdownMenu.Item>
                                {current.score.TabSections.length > 0 && <>
                                  <DropdownMenu.Separator className="library-menu-separator" />
                                  <DropdownMenu.CheckboxItem className="library-menu-item" checked={current.score.ShowTabSections !== false}
                                    onCheckedChange={(visible) => void mutate("edit_tab", { edit: { kind: "setVisibility", visible } },
                                      visible ? "已显示谱面的六线谱。" : "已隐藏谱面的六线谱。")}>
                                    <DropdownMenu.ItemIndicator>✓ </DropdownMenu.ItemIndicator>在谱面上显示六线谱
                                  </DropdownMenu.CheckboxItem>
                                  {current.score.TabSections.map((section, index) => {
                                    const kind = tabKind(section);
                                    const anchor = section.InsertAfterLineIndex ?? -1;
                                    const position = kind === "intro" ? "开头" : kind === "outro" ? "结尾"
                                      : anchor >= 0 ? `第 ${anchor + 1} 句后` : "句间";
                                    return <DropdownMenu.Group key={index}>
                                      <DropdownMenu.Separator className="library-menu-separator" />
                                      <DropdownMenu.Item className="library-menu-item" disabled={current.score.ShowTabSections === false}
                                        onSelect={() => void togglePaperTabPreview(index)}>
                                        {previewedTab?.id === current.id && previewedTab.section === index ? "停止试听" : "试听"}「{tabTitle(section)}」
                                      </DropdownMenu.Item>
                                      <DropdownMenu.Item className="library-menu-item" onSelect={() => setTabTarget(index)}>
                                        编辑「{tabTitle(section)}」（{position} · {section.Bars.length} 小节）
                                      </DropdownMenu.Item>
                                    </DropdownMenu.Group>;
                                  })}
                                </>}
                              </DropdownMenu.Content>
                            </DropdownMenu.Portal>
                          </DropdownMenu.Root>
                          <div className="compose-document-tools" aria-label="编辑与页面">
                            <Button type="button" size="sm" variant="outline" aria-haspopup="dialog" disabled={busy}
                              onClick={() => setComposeTab("score")}>词与和弦编辑</Button>
                            <Button type="button" size="sm" variant="outline" aria-haspopup="dialog" disabled={busy}
                              onClick={() => setComposeTab("details")}>曲谱信息</Button>
                            <Button type="button" size="sm" variant="outline" disabled={busy || !layout?.fitsPng}
                              aria-pressed={paged} onClick={() => setA4(!a4)}>{paged ? "连续预览" : "A4 分页"}</Button>
                          </div>
                          {paged && (
                            <nav id="a4-controls" aria-label="A4 分页">
                              <Button id="a4-previous" type="button" size="sm" variant="outline" disabled={pageIndex === 0}
                                onClick={() => turnScorePage(pageIndex - 1)}>上一页</Button>
                              <output id="a4-page" aria-live="polite">{layout ? `${pageIndex + 1} / ${layout.pages.length}` : ""}</output>
                              <Button id="a4-next" type="button" size="sm" variant="outline"
                                disabled={!layout || pageIndex >= layout.pages.length - 1}
                                onClick={() => turnScorePage(pageIndex + 1)}>下一页</Button>
                            </nav>
                          )}
                      </div>
                      {composeTab === "details" && (
                        <StudioDialog key={`details-${openedVersion}`} label="曲谱信息" returnToScore editor={{ busy: false, feedback: status }}
                          close={() => setComposeTab("none")}>
                          <ScoreDetails score={current.score} busy={busy}
                            saveDetails={(details) => void mutate("edit_score_details", { details }, "已保存曲谱信息。")} />
                        </StudioDialog>
                      )}
                      {composeTab === "score" && (
                        <StudioDialog key={`score-${openedVersion}`} label="词与和弦编辑" returnToScore editor={{ busy: false, feedback: status }}
                          close={() => setComposeTab("none")}>
                          <ScoreEditor score={current.score} busy={busy} focusLine={focusLine}
                            editLyric={(lineIndex, text, alternate) => void mutate("edit_lyric", { lineIndex, text, alternate }, "已修改歌词。")}
                            editStructure={(edit) => mutate("edit_lyric_structure", { edit }, {
                              insert: "已插入歌词行。", remove: "已删除歌词行。", setPartTitle: "已更新段落标题。",
                              swapParts: "已调整段落顺序。", split: "已断句。", insertPart: "已插入段落。",
                              replaceAllLyrics: "已保存整首歌词。", compactLayout: "已整理歌词排版。",
                              setPartRepeat: "已保存段落反复次数。",
                              stackParts: "已合并为叠行歌词。",
                              stackSelectedParts: "已合并为叠行歌词。",
                              expandStacked: "已按遍次展开叠行歌词。",
                              copyPartChords: "已复制和弦到勾选段。",
                              updateStackedRows: "已保存叠行歌词。",
                              batch: "已应用段落编排。",
                              autoSegment: "已自动识别段落。",
                              foldDuplicatePart: "已将重复段折为反复引用。",
                            }[edit.kind])}
                            editChord={(lineIndex, edit) => void mutate("edit_chord", { lineIndex, edit },
                              edit.kind === "remove" ? "已删除和弦。" : "已保存和弦。")}
                            moveChord={(lineIndex, chordIndex, position, beforeChar) =>
                              void mutate("move_chord", { lineIndex, chordIndex, position, beforeChar }, "已移动和弦。")}
                            transpose={(edit) => void mutate("transpose_score", { edit }, ({ score: edited }) =>
                              `已移调至 ${edited.SelectedKey}。`)} />
                        </StudioDialog>
                      )}
                    </Card>
                  )}

                  {/* Score Paper */}
                  <section id="paper" aria-label="谱面预览" className="min-w-0 overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-xs">
                    {mode === "compose" && <ScoreHeader key={openedVersion} score={current.score} busy={busy} paged={paged}
                      openHarmony={() => toggleDrawer("harmony")}
                      saveText={(field, value) => mutate("edit_score_details", { details: {
                        title: field === "title" ? value : current.score.Title,
                        artist: field === "artist" ? value : current.score.Artist ?? "",
                        category: current.score.Category ?? "",
                      } }, field === "title" ? "已保存曲名。" : "已保存原唱。")}
                      openTranspose={() => setTransposeOpen(true)}
                      transposeSemitone={(amount) => void mutate("transpose_score", { edit: { kind: "semitones", amount } },
                        ({ score: updated }) => `已移调至 ${updated.SelectedKey}。`)}
                      save={(edit) => mutate("edit_score_header", { edit }, {
                        originalKey: "已保存原调。", selectedKey: "已保存选调。", capo: "已保存变调夹。", bpm: "已保存 BPM。",
                      }[edit.kind])} />}
                    <div ref={paperViewport} data-score-paper-viewport className="w-full overflow-x-auto">
                    <div className="score-preview mx-auto" style={{ width: mode === "compose" ? scorePaperWidth * activeZoom / 100 : `${zoom}%` }}>
                      <ContextMenu.Root>
                      <ContextMenu.Trigger asChild disabled={busy || mode !== "compose"}>
                      <canvas ref={canvas} id="score" role="img" onPointerLeave={() => setTabHover(undefined)}
                        onPointerMove={(event) => {
                          const rect = event.currentTarget.getBoundingClientRect();
                          const hit = mode === "compose" && !busy && layout && rect.width && rect.height
                            ? hitTestScore(layout, (event.clientY - rect.top) / rect.height, paged ? pageIndex : undefined,
                              (event.clientX - rect.left) / rect.width) : null;
                          setTabHover((previous) => hit?.kind !== "tab" ? undefined
                            : previous?.top === hit.top && previous.height === hit.height ? previous : hit);
                        }} onContextMenu={(event) => {
                        const rect = event.currentTarget.getBoundingClientRect();
                        const hit = layout && rect.width > 0 && rect.height > 0
                          ? hitTestScore(layout, (event.clientY - rect.top) / rect.height, paged ? pageIndex : undefined,
                            (event.clientX - rect.left) / rect.width) : null;
                        if (hit?.kind !== "tab") { event.preventDefault(); return; }
                        setTabMenu(hit.tabSection);
                      }} onClick={(event) => {
                        if (!layout || mode !== "compose" || busy) return;
                        const rect = event.currentTarget.getBoundingClientRect();
                        if (rect.height <= 0) return;
                        const hit = hitTestScore(layout, (event.clientY - rect.top) / rect.height, paged ? pageIndex : undefined,
                          (event.clientX - rect.left) / rect.width);
                        if (!hit) return;
                        if (hit.kind === "line") {
                          setFocusLine((prev) => prev?.index === hit.lineIndex
                            ? prev : { index: hit.lineIndex, seq: (prev?.seq ?? 0) + 1 });
                        } else {
                          setTabTarget(hit.tabSection);
                        }
                      }} />
                      </ContextMenu.Trigger>
                      {tabMenu !== null && current.score.TabSections[tabMenu] && <ContextMenu.Portal>
                        <ContextMenu.Content className="library-menu" collisionPadding={8}>
                          <ContextMenu.Item className="library-menu-item" onSelect={() => void togglePaperTabPreview(tabMenu)}>
                            {previewedTab?.id === current.id && previewedTab.section === tabMenu ? "停止试听此段六线谱" : "试听此段六线谱"}
                          </ContextMenu.Item>
                          <ContextMenu.Separator className="library-menu-separator" />
                          <ContextMenu.Item className="library-menu-item" onSelect={() => setTabTarget(tabMenu)}>
                            编辑六线谱「{tabTitle(current.score.TabSections[tabMenu])}」…
                          </ContextMenu.Item>
                          <ContextMenu.Item className="library-menu-item" onSelect={async () => {
                            const edited = await mutate("edit_tab", { edit: { kind: "duplicateSection", section: tabMenu } }, "已复制六线谱段落。");
                            if (edited) setRevealTab(edited.TabSections.length - 1);
                          }}>复制此六线谱段落</ContextMenu.Item>
                          <ContextMenu.Separator className="library-menu-separator" />
                          <ContextMenu.Item className="library-menu-item text-red-600" onSelect={() => {
                            void removePaperTab(tabMenu, tabTitle(current.score.TabSections[tabMenu])).catch((error) => message(String(error), true));
                          }}>删除此六线谱段落</ContextMenu.Item>
                        </ContextMenu.Content>
                      </ContextMenu.Portal>}
                      </ContextMenu.Root>
                      {mode === "compose" && !busy && tabHover && <div aria-hidden="true"
                        className="pointer-events-none absolute inset-x-[4%] rounded-md border border-[#C5E0CF] bg-[#236B46]/5"
                        style={{ top: `${tabHover.top}%`, height: `${tabHover.height}%` }}>
                        <span className="absolute right-2 top-1 text-[11px] text-[#236B46]">点击编辑 · 右键试听</span>
                      </div>}
                      {layout && mode === "compose" && <PaperEditor feedback={status}
                        key={openedVersion}
                        score={current.score} layout={layout} page={paged ? pageIndex : undefined} busy={busy}
                        activeLine={focusLine?.index} chordToolbar={chordToolbar}
                        optimizeVoicings={() => optimizeComposeVoicings(current.score)}
                        showPage={setPage}
                        quickChord={pickedChord} setQuickChord={setPickedChord} palette={palette} stamp={stamp} voicings={composeVoicings} message={message} tone={composeTone}
                        lyricTool={lyricTool} finishLyricTool={() => setLyricTool(false)}
                        insertTabAt={(line) => void insertTabSection(line === undefined
                          ? { kind: "intro" } : { kind: "interlude", afterLine: line })}
                        arrangeAt={(panel, line) => {
                          setFocusLine((previous) => ({ index: line, seq: (previous?.seq ?? 0) + 1 }));
                          setLineArrangement((previous) => ({ panel, line, seq: (previous?.seq ?? 0) + 1 }));
                        }}
                        selectLine={(index) => setFocusLine((previous) => previous?.index === index
                          ? previous : { index, seq: (previous?.seq ?? 0) + 1 })}
                        revealLyricLine={setRevealLine}
                        editLyric={(lineIndex, text) => mutate("edit_lyric", { lineIndex, text, alternate: null }, "已修改歌词。")}
                        editAlternate={(index, verse, text) => {
                          const line = current.score.Lines[index];
                          const alternate = [...line.AltLyrics];
                          if (text.trim()) alternate[verse - 1] = text;
                          else alternate.splice(verse - 1, 1);
                          return mutate("edit_lyric_structure", { edit: { kind: "updateStackedRows",
                            rows: [{ index, text: line.Text, alternate }] } }, "已保存叠行歌词。");
                        }}
                        splitLyric={async (index, text, position) => {
                          const edited = await mutate("edit_lyric_structure", { edit: { kind: "split", index, text, position } }, "已断句。");
                          if (edited) setRevealLine(index + 1);
                          return edited;
                        }}
                        mergeLyric={async (index) => {
                          const edited = await mutate("edit_lyric_structure", { edit: { kind: "mergeAdjacent", index } }, "已合并歌词。");
                          if (edited) setRevealLine(index);
                          return edited;
                        }}
                        editChord={(lineIndex, edit) => mutate("edit_chord", { lineIndex, edit },
                          edit.kind === "remove" ? "已删除和弦。" : edit.kind === "setVoicing" ? "已切换把位。"
                            : edit.kind === "pasteLine" ? (edit.wholePart ? "已粘贴和弦到本段全部句。" : `已粘贴和弦到第 ${lineIndex + 1} 句。`)
                            : edit.kind === "replaceAll" ? "已批量替换全曲和弦。"
                            : edit.kind === "clearAll" ? "已清空歌词和弦标记。" : "已保存和弦。")}
                        moveChord={(lineIndex, chordIndex, position, beforeChar, targetLineIndex) =>
                          mutate("move_chord", { lineIndex, chordIndex, position, beforeChar, targetLineIndex }, "已移动和弦。")} />}
                      {layout && mode === "practice" && <ScorePlayhead layout={layout} page={paged ? pageIndex : undefined} showPage={setPage} follow={!practiceScroll} />}
                      {layout && tabTarget === null && previewedTab?.id === current.id &&
                        <PaperTabPlayhead key={`${current.id}:${previewedTab.section}`} layout={layout} page={paged ? pageIndex : undefined}
                          section={previewedTab.section} showPage={setPage} finished={clearPaperTabPreview} />}
                    </div>
                    </div>
                  </section>
                </div>
              ) : (
                <Card className="mx-auto my-12 flex max-w-md flex-col items-center gap-3 p-8 text-center">
                  <Guitar className="size-10 text-[#236B46]" />
                  <h2 className="text-base font-semibold">欢迎使用弦笺 · StringNote</h2>
                  <p className="text-xs text-zinc-500">从左侧曲库选择一首曲谱，或点击上方「导入 / 新建」开始制谱与练琴。</p>
                  <div className="flex gap-2">
                    <Button type="button" size="sm" onClick={() => importFileRef.current?.click()}>导入曲谱</Button>
                    <Button type="button" size="sm" variant="outline" onClick={() => switchMode("theory")}>打开乐理指板</Button>
                  </div>
                </Card>
              )}
            </>
          )}
        </main>
        {/* Same reading order as the WPF practice dock: tools first, then the bound track. */}
        {mode === "practice" && (
          <section className="practice-dock" aria-label="练琴专注模式">
            <div className="practice-dock-primary">
              <span className="practice-dock-caption"><Music aria-hidden="true" />练琴专注模式</span>
              <Button type="button" className="practice-dock-button practice-dock-scroll" variant="outline"
                disabled={!current} aria-pressed={practiceScroll}
                title={current?.backing ? "自动滚屏；空格键控制伴奏" : "自动滚屏；空格键可开始或暂停"}
                onClick={() => setPracticeScroll((active) => !active)}>
                {practiceScroll ? "暂停滚屏" : "滚屏"}
              </Button>
              {current?.backing ? <div ref={setPracticeMeterButtonPortal} /> : <Metronome key={openedVersion} scoreBpm={score?.Bpm} message={message}
                meterPortal={practiceMeterPortal} volumePortal={practiceVolumePortal} />}
              <div className="practice-volume-slot">
                <Button type="button" className="practice-dock-button" variant="outline"
                  aria-expanded={practiceMixerOpen} onClick={() => setPracticeMixerOpen((open) => !open)}>音量</Button>
                {practiceMixerOpen && <div className="practice-volume-panel" aria-label="练琴音量">
                  <label>吉他试听 <Input type="range" min={0} max={100} value={auditionVolume}
                    onChange={(event) => {
                      const next = event.currentTarget.valueAsNumber;
                      savePracticeVolume("audition", next);
                    }} /></label>
                  <div className="practice-volume-controls" ref={setPracticeVolumePortal} />
                </div>}
              </div>
              <Button type="button" className="practice-dock-button" variant="outline"
                onClick={() => toggleDrawer("tuner")}>调音</Button>
              {current && (
                <label className="picker practice-dock-button practice-audio-picker">
                  {current.backing ? "更换伴奏" : "绑定伴奏"}
                  <input type="file" aria-label={current.backing ? "更换伴奏" : "绑定伴奏"} accept=".wav,.mp3,.flac,.ogg,.m4a,.mp4"
                    disabled={busy} onChange={attachBacking} />
                </label>
              )}
              {desktopTray?.practiceFullscreen && <Button type="button" className="practice-dock-button" variant="outline"
                aria-pressed={practiceFullscreen} title={practiceFullscreen ? "退出全屏（F11 / Esc）" : "全屏看谱（F11）"}
                onClick={() => changePracticeFullscreen(!practiceFullscreen)}>
                {practiceFullscreen ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
                {practiceFullscreen ? "退出全屏" : "全屏"}
              </Button>}
              <Button type="button" className="practice-dock-button" variant="outline" title="回到写谱编曲（F5）"
                onClick={() => switchMode("compose")}>退出练琴</Button>
            </div>
            {current?.backing && <Backing key={openedVersion} info={current.backing} message={message}
              scoreId={current.id} revision={current.revision} sections={current.score.ShowTabSections === false ? [] : current.score.TabSections}
              songTitle={current.score.Title.trim() || rows.find((row) => row.id === current.id)?.title} defaultTone={composeTone}
              volumePortal={practiceVolumePortal} meterPortal={practiceMeterPortal} meterButtonPortal={practiceMeterButtonPortal}
              onDetach={detachBacking} autoClick={autoTabClick}
              saveSettings={async (bpm, syncOffset, loopRange, speedRatio) => {
                const saved = await perform(async () => {
                  const selected = useSession.getState().current;
                  if (!selected || selected.id !== current.id || !selected.backing) throw new Error("当前曲谱已切换。");
                  const [revision, backing] = await invoke<[number, BackingInfo]>("save_practice_settings", {
                    id: selected.id, revision: selected.revision, bpm, syncOffset, loopRange, speedRatio,
                  });
                  if (useSession.getState().current?.id === selected.id) {
                    useSession.getState().open({ ...selected, revision, backing });
                  }
                  return true;
                });
                if (!saved) throw new Error("练琴设置未保存，请重试。");
                message("已保存练琴设置。");
              }}
              exportPack={() => exportFile("xianpu.zip")} exportDisabled={busy} />}
          </section>
        )}
        </div>
      </div>

      {newCategory !== undefined && <StudioDialog label="新建分类" close={() => setNewCategory(undefined)} editor={{ busy, feedback: status }}>
        <form className="grid gap-3 p-4" onSubmit={(event) => {
          event.preventDefault();
          const label = newCategory.trim();
          if (!label) return;
          void perform(async () => {
            await invoke("create_library_category", { label });
            refreshLibrary();
            setNewCategory(undefined);
            message(`已新建分类「${label}」。`);
          });
        }}>
          <label htmlFor="new-library-category">分类名称</label>
          <Input autoFocus required id="new-library-category" value={newCategory} disabled={busy}
            onChange={(event) => setNewCategory(event.target.value)} />
          <div className="studio-dialog-actions">
            <Button type="button" variant="outline" disabled={busy} onClick={() => setNewCategory(undefined)}>取消</Button>
            <Button type="submit" disabled={busy || !newCategory.trim()}>新建</Button>
          </div>
        </form>
      </StudioDialog>}

      {libraryDelete && <StudioDialog label="删除曲谱" appearance="danger" close={() => setLibraryDelete(undefined)} editor={{ busy, feedback: status }}>
        <div className="grid gap-4 p-4">
          <p className="studio-dialog-warning">确定从本地曲库删除《<strong>{libraryDelete.score.Title}</strong>》？</p>
          <div className="studio-dialog-actions">
            <Button type="button" variant="outline" autoFocus disabled={busy} onClick={() => setLibraryDelete(undefined)}>取消</Button>
            <Button type="button" variant="destructive" disabled={busy}
              onClick={() => void libraryAction(libraryDelete.id, "delete", true)}>删除曲谱</Button>
          </div>
        </div>
      </StudioDialog>}
      {libraryEdit && current && <StudioDialog close={() => setLibraryEdit(undefined)} editor={{ busy, feedback: status }}
        label={libraryEdit.kind === "rename" ? "重命名曲谱" : libraryEdit.kind === "category" ? "移动到分类" : "批量编辑歌词"}>
        <form className="grid gap-3 p-4" onSubmit={async (event) => {
          event.preventDefault();
          const edit = libraryEdit;
          const updated = edit.kind === "lyrics"
            ? await mutate("edit_lyric_structure", { edit: { kind: "replaceAllLyrics", text: edit.text } }, "已保存歌词。")
            : await mutate("edit_score_details", { details: {
              title: edit.kind === "rename" ? edit.text : current.score.Title,
              artist: current.score.Artist ?? "",
              category: edit.kind === "category" ? edit.text : current.score.Category ?? "",
            } }, edit.kind === "rename" ? "已重命名曲谱。" : "已更新曲谱分类。");
          if (updated) setLibraryEdit(undefined);
        }}>
          {libraryEdit.kind === "lyrics" ? <>
            <p className="text-sm font-medium">《{current.score.Title}》</p>
            <label htmlFor="library-edit">歌词（每句一行，可用 [主歌] 分段或粘贴 LRC）</label>
            <textarea autoFocus id="library-edit" rows={14} disabled={busy}
              className="w-full min-h-32 max-h-[50vh] resize-y rounded-md border p-3 leading-relaxed"
              value={libraryEdit.text} onChange={(event) => setLibraryEdit({ ...libraryEdit, text: event.target.value })} />
          </> : <>
            {libraryEdit.kind === "category" && <p className="text-sm">《{current.score.Title}》 · 当前分类 {current.score.Category || "未分类"}</p>}
            {libraryEdit.kind === "category" && <div className="grid max-h-60 gap-1 overflow-auto" aria-label="已有分类">
              {["未分类", ...categories.filter((item) => item !== "未分类")].map((item) => {
                const value = item === "未分类" ? "" : item;
                const currentCategory = (current.score.Category || "未分类") === item;
                const count = categoryCounts.find((category) => category.label === item)?.songs ?? 0;
                return <Button key={item} type="button" size="sm" disabled={busy} className="justify-between"
                  variant={currentCategory ? "default" : "outline"} aria-pressed={currentCategory}
                  onClick={async () => {
                    const updated = await mutate("edit_score_details", { details: {
                      title: current.score.Title, artist: current.score.Artist ?? "", category: value,
                    } }, `已移动到「${item}」。`);
                    if (updated) setLibraryEdit(undefined);
                  }}><span>{item}</span><span>{currentCategory ? "当前 · " : ""}{count} 首</span></Button>;
              })}
            </div>}
            <label htmlFor="library-edit">{libraryEdit.kind === "rename" ? "请输入新的歌曲名称" : "输入分类名称，留空为未分类"}</label>
            <Input autoFocus id="library-edit" value={libraryEdit.text} required={libraryEdit.kind === "rename"} disabled={busy}
              onFocus={(event) => { if (libraryEdit.kind === "rename") event.currentTarget.select(); }}
              list={libraryEdit.kind === "category" ? "library-edit-categories" : undefined}
              onChange={(event) => setLibraryEdit({ ...libraryEdit, text: event.target.value })} />
            <datalist id="library-edit-categories">{categories.filter((item) => item !== "未分类").map((item) => <option key={item} value={item} />)}</datalist>
          </>}
          <div className="studio-dialog-actions">
            <Button type="button" variant="outline" disabled={busy} onClick={() => setLibraryEdit(undefined)}>取消</Button>
            <Button type="submit" disabled={busy || (libraryEdit.kind === "rename" && !libraryEdit.text.trim())}>保存</Button>
          </div>
        </form>
      </StudioDialog>}

      {transposeOpen && current && mode === "compose" && <TransposeScoreDialog key={openedVersion}
        currentKey={paletteLabel} busy={busy} feedback={status} close={() => setTransposeOpen(false)}
        transpose={(edit) => mutate("transpose_score", { edit }, ({ score: updated }) => `已移调至 ${updated.SelectedKey}。`)} />}

      {(addingChord || editingPaletteChord) && current && mode === "compose" && <AddPaletteChord key={openedVersion} keyName={customKey}
        initial={editingPaletteChord} busy={busy} feedback={status}
        close={() => { setAddingChord(false); setEditingPaletteChord(undefined); }} save={async (entry) => {
          if (!await mutate("add_score_palette_chord", { entry }, `已添加常用和弦 ${entry.name}。`)) return false;
          setPickedChord(entry.name);
          setLyricTool(false);
          return true;
        }} />}

      {tabTarget !== null && current && <TabWorkbench key={openedVersion} initialSection={tabTarget} initialTone={composeTone}
        feedback={mode === "compose" ? status : undefined}
        history={current.history} moveHistory={history}
        score={current.score} busy={busy} message={message} close={() => setTabTarget(null)}
        loadMidiSteps={(section) => invoke("tab_midi_steps", { id: current.id, revision: current.revision, section })}
        startPreview={(options) => perform(async () => {
          await invoke("start_tab_preview", { id: current.id, revision: current.revision, fromEditor: true, ...options,
            clickVolume: autoTabClick ? readPracticeVolume("metronome") / 100 : null });
          return true as const;
        })}
        stopPreview={() => perform(async () => {
          await invoke("stop_tab_preview");
          return true as const;
        })}
        commitTab={async (edit) => {
          const revision = useSession.getState().current?.revision;
          const edited = await mutateState("edit_tab", { edit }, "已保存六线谱。");
          return edited && { ...edited, changed: edited.revision !== revision };
        }} />}

      {/* Centered Studio Modal Overlay (03 / 05 / 07 / 15) */}
      {drawer !== "none" && (drawer !== "harmony" || mode === "compose" || mode === "practice") && (
        <StudioDialog key={drawer} label={{ tuner: "调音器", share: "分享曲谱", harmony: "选调与和声", ai: "AI 识谱与编排", settings: "设置" }[drawer]}
          editor={drawer === "settings" ? { busy, feedback: status } : undefined}
          appearance={drawer === "settings" ? "settings" : undefined}
          description={drawer === "settings" ? "管理曲库、备份、声音和窗口偏好。" : undefined}
          feedback={drawer === "ai" ? status : undefined}
          close={() => { if (!busy) setDrawer("none"); }}>
            {drawer === "tuner" && <Tuner onClose={() => setDrawer("none")} />}
            {drawer === "settings" && <div className="settings-workspace">
              <nav className="settings-jump-list" aria-label="设置分区">
                {([["settings-storage", "存放位置"], ["settings-backup", "整库备份"], ["settings-snapshots", "历史快照"],
                  ["settings-migration", "旧版迁移"], ["settings-audio", "声音与窗口"]] as const).map(([id, name]) =>
                  <Button key={id} type="button" size="sm" variant="ghost" onClick={() => {
                    const heading = document.getElementById(id);
                    heading?.scrollIntoView({ block: "start" });
                    heading?.focus({ preventScroll: true });
                  }}>{name}</Button>)}
              </nav>
              <section className="settings-card" aria-labelledby="settings-storage">
                <h3 id="settings-storage" tabIndex={-1}>曲库存放位置</h3>
              {libraryLocation?.nativeDirectoryControls && <div className="space-y-2">
                <p className="break-all text-xs">当前曲库：{libraryLocation.current}</p>
                {libraryLocation.warning && <p className="text-xs text-red-600">{libraryLocation.warning}</p>}
                {libraryLocation.pendingParent && <p className="break-all text-xs">下次启动时迁移至：{libraryLocation.pendingParent} 下的新文件夹</p>}
                {libraryLocation.lockedByEnv && <p className="text-xs">当前使用隔离曲库目录，不能从这里切换。</p>}
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" variant="outline" disabled={busy}
                    onClick={() => void perform(() => invoke("open_library_directory"))}>打开目录</Button>
                  <Button type="button" size="sm" variant="outline" disabled={busy || libraryLocation.lockedByEnv}
                    onClick={() => scheduleLibraryDirectory("choose")}>更改目录</Button>
                  <Button type="button" size="sm" variant="outline"
                    disabled={busy || libraryLocation.lockedByEnv || libraryLocation.current === libraryLocation.defaultPath}
                    onClick={() => scheduleLibraryDirectory("default")}>迁回默认位置</Button>
                  {libraryLocation.pendingParent && <Button type="button" size="sm" variant="outline" disabled={busy}
                    onClick={() => scheduleLibraryDirectory("cancel")}>取消待迁移</Button>}
                </div>
              </div>}
                <p>清理只检查当前曲库托管的冗余音频，不处理你手动保存在外面的文件。</p>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" variant="outline" disabled={busy}
                    onClick={cleanupUnusedAudio}>检查冗余音频…</Button>
                </div>
              </section>
              <section className="settings-card" aria-labelledby="settings-backup">
                <h3 id="settings-backup" tabIndex={-1}>整库备份（ZIP）</h3>
                <p>适合换机或留存，包含曲谱、伴奏和编辑历史，也包含收集本、练功历史和真歌库。</p>
                <p className="settings-warning">恢复会替换当前曲谱与伴奏，导入前会再次确认。</p>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" disabled={busy} onClick={exportLibraryBackup}>导出整库备份</Button>
                  <Button type="button" size="sm" variant="outline" disabled={busy}
                    onClick={() => restoreZipRef.current?.click()}>从 ZIP 恢复…</Button>
                </div>
              </section>
              <section className="settings-card" aria-labelledby="settings-snapshots">
                <h3 id="settings-snapshots" ref={snapshotsAnchor} tabIndex={-1}>历史快照（本机）</h3>
                <p>用于回到这台电脑之前的曲库状态。快照不复制原音频，不能代替跨机 ZIP 备份。</p>
              <p className="text-xs text-zinc-600">保留最近 5 份自动快照。恢复前会先留安全快照。</p>
              <div className="flex flex-wrap items-center gap-2">
                <StudioSelect label="历史快照" value={snapshots.length ? selectedSnapshot : "none"} disabled={!snapshots.length || busy}
                  options={snapshots.length ? snapshots.map((item) => [item.id,
                    `${new Date(item.createdAt).toLocaleString()} · ${item.kind === "auto" ? "自动" : item.kind === "manual" ? "手动" : "恢复前"}`])
                    : [["none", "暂无快照"]]} onChange={setSelectedSnapshot} />
                <Button type="button" size="sm" variant="outline" disabled={busy}
                  onClick={createManualSnapshot}>立即创建快照</Button>
                <Button type="button" size="sm" variant="outline" disabled={busy || !selectedSnapshot}
                  onClick={restoreSelectedSnapshot}>恢复选中快照</Button>
              </div>
              </section>
              <section className="settings-card" aria-labelledby="settings-migration">
                <h3 id="settings-migration" tabIndex={-1}>旧版伴奏与真歌</h3>
                <p>需要旧版数据库备份和原曲库目录。补迁不会重导曲谱，也不覆盖已有伴奏。</p>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" variant="outline" disabled={busy}
                    onClick={() => importLegacyBacking()}>补迁旧版伴奏和真歌</Button>
                  <Button type="button" size="sm" variant="outline" disabled={busy || !current || !!current.backing}
                    onClick={() => { if (current) importLegacyBacking(current.id); }}>只补当前曲谱伴奏</Button>
                </div>
              </section>
              <section className="settings-card" aria-labelledby="settings-audio">
                <h3 id="settings-audio" tabIndex={-1}>独立音量、吉他音色与窗口</h3>
                <div className="settings-volume-sliders" aria-label="独立音量">
                  {([["audition", "吉他试听", auditionVolume], ["backing", "伴奏", backingVolume],
                    ["metronome", "节拍器", metronomeVolume]] as const).map(([channel, label, volume]) =>
                    <label key={channel}>
                      <span>{label}</span>
                      <Input type="range" min={0} max={100} value={volume} aria-valuetext={`${volume}%`}
                        onChange={(event) => savePracticeVolume(channel, event.currentTarget.valueAsNumber)} />
                      <span aria-hidden="true">{volume}%</span>
                    </label>)}
                </div>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={autoTabClick} onChange={(event) => {
                  setAutoTabClick(event.target.checked);
                  localStorage.setItem("stringnote.autoTabClick", event.target.checked ? "on" : "off");
                }} />试听六线谱或播放伴奏时自动跟拍
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={studioTone ?? false} disabled={busy || studioTone === undefined}
                  onChange={(event) => {
                    const enabled = event.target.checked;
                    void perform(async () => {
                      setStudioTone(await invoke<boolean>("set_studio_tone", { enabled }));
                      message("音箱与箱体润色设置已保存，下次试听生效。");
                    });
                  }} />音箱与箱体润色
              </label>
              {guitarTones.map(({ value, label }, index) => {
                const state = toneSources[index];
                return <div key={value} className="flex flex-wrap items-center gap-2">
                  <span>{label}：{state?.source ?? "内置音色"}</span>
                  {state?.problem && <small className="text-red-600">上次音色载入失败，已回退内置：{state.problem}</small>}
                  <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void perform(async () => {
                    await invoke("audition_score_chord", { frets: [null, 3, 2, 0, 1, 0], capo: "", tone: value });
                  })}>试听</Button>
                  <Button type="button" size="sm" variant="outline" disabled={busy}
                    onClick={() => changeSoundFont(value)}>替换 .sf2</Button>
                  <Button type="button" size="sm" variant="outline" disabled={busy || (!state?.source && !state?.problem)}
                    onClick={() => changeSoundFont(value, true)}>恢复默认</Button>
                </div>;
              })}
              {desktopTray?.available && <label className="flex items-center gap-2">
                <input type="checkbox" checked={desktopTray.closeToTray} disabled={busy} onChange={(event) => {
                  const enabled = event.target.checked;
                  void perform(async () => {
                    setDesktopTray(await invoke<NonNullable<typeof desktopTray>>("set_close_to_tray", { enabled }));
                    message(enabled ? "关闭窗口时会隐藏到托盘，可从托盘退出。" : "关闭窗口时将退出弦笺。");
                  });
                }} />关闭窗口时隐藏到系统托盘
              </label>}
              </section>
            </div>}
            {drawer === "share" && <SharePanel score={current?.score} busy={busy} close={() => setDrawer("none")} message={message}
              onImport={(incoming) => {
                void perform(async () => {
                  const bytes = new TextEncoder().encode(JSON.stringify(incoming));
                  open(await invoke<OpenScore>("import_score", bytes));
                  refreshLibrary();
                  message(`已从分享导入《${incoming.Title || "未命名歌曲"}》。`);
                });
              }} />}
            {drawer === "harmony" && current && <HarmonyAssistant score={current.score} busy={busy}
              close={() => setDrawer("none")}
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
              }} />}
            {drawer === "ai" && <AiImport key={JSON.stringify([arrangeCurrentSong, fretboardSolo])}
              arrangeCurrentSong={arrangeCurrentSong} initialArrangement={fretboardSolo}
              busy={busy} scoreId={current?.id} revision={current?.revision} close={() => setDrawer("none")}
              message={message} importScore={async (incoming, append, preserveIntro, summary) => {
                if (append) {
                  const edited = await mutate("append_ai_score", { incoming, preserveIntro }, `已追加谱面，可撤销。 ${summary}`);
                  if (edited) {
                    if (mode === "compose" && incoming.TabSections.length) {
                      setRevealTab(edited.TabSections.length - incoming.TabSections.length);
                    }
                    setDrawer("none");
                  }
                } else {
                  await perform(async () => {
                    const bytes = new TextEncoder().encode(JSON.stringify(incoming));
                    open(await invoke<OpenScore>("import_score", bytes));
                    refreshLibrary();
                    setDrawer("none");
                    message(`已导入 AI 识谱结果，并存入曲库。 ${summary}`);
                  });
                }
              }} />}
        </StudioDialog>
      )}

      {/* Bottom Status Bar */}
      <footer className="flex h-8 shrink-0 items-center justify-between border-t border-zinc-200 bg-white px-4 text-xs">
        <p id="status" role="status" title={status.text} className={`m-0 truncate ${status.error ? "text-red-600" : "text-zinc-500"}`}>{status.text}</p>
        <div className="flex min-w-0 items-center gap-1 text-zinc-600">
          {mode === "practice" && <div className="practice-footer-controls">
            <label>滚速 <NativeSelect size="sm" aria-label="自动滚屏速度" value={practiceScrollSpeed}
              onChange={(event) => setPracticeScrollSpeed(Number(event.currentTarget.value))}>
              <option value={14}>极慢</option><option value={24}>慢速</option><option value={38}>中速</option>
              <option value={54}>较快</option><option value={74}>快速</option>
            </NativeSelect></label>
            <div className="practice-meter-controls" ref={setPracticeMeterPortal} />
          </div>}
          {(mode === "compose" || mode === "practice") && <>
          <Button type="button" size="sm" variant="ghost" className="h-6 px-1.5" disabled={activeZoom <= (mode === "compose" ? 50 : 70)}
            aria-label="缩小谱面" title="Ctrl/⌘ + -" onClick={() => adjustZoom(-10)}><ZoomOut className="size-3.5" /></Button>
          <Button type="button" size="sm" variant="ghost" className="h-6 px-2 text-xs tabular-nums"
            title={mode === "compose" ? "Ctrl/⌘ + 0 适应窗口" : "Ctrl/⌘ + 0 重置 100%"} onClick={resetZoom}>
            {mode === "compose" && composeZoom === undefined ? "适应 " : ""}{Math.round(activeZoom)}%
          </Button>
          <Button type="button" size="sm" variant="ghost" className="h-6 px-1.5" disabled={activeZoom >= (mode === "compose" ? 200 : 150)}
            aria-label="放大谱面" title="Ctrl/⌘ + +" onClick={() => adjustZoom(10)}><ZoomIn className="size-3.5" /></Button>
          <Button type="button" size="sm" variant="outline" className="h-6 px-2"
            onClick={resetZoom}>{mode === "compose" ? "适应" : "重置缩放"}</Button>
          </>}
        </div>
      </footer>
    </div>
  );
}
