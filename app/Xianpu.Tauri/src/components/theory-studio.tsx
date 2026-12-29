import { invoke } from "@tauri-apps/api/core";
import { SlidersHorizontal } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { StudioDialog } from "@/components/studio-dialog";
import { TheoryDrill } from "@/components/theory-drill";
import { TheoryGroove } from "@/components/theory-groove";
import type { LessonSync } from "@/components/theory-lessons";
import type { AnatomyNote, AnatomyPlayback } from "@/components/theory-workbench";
import { TheoryBoardCommands, TheoryBoardHeaderBar, TheoryBoardParameters, TheoryWorkbenchNav } from "@/components/theory/theory-board-controls";
import { TheoryFretboardView } from "@/components/theory/theory-fretboard-view";
import { TheoryWorkbenchStage } from "@/components/theory/theory-workbench-stage";
import {
  buildAuditionShapeSequence,
  buildCoordinateOutlines,
  buildDrillTrajectories,
  buildDrillWindowOutline,
  buildLessonSpotlightRect,
  cagedLetter,
  capoNumber,
  CHORD_NAMES,
  FRET_GRID_TEMPLATE,
  FRET_NUMBERS,
  FRET_WEIGHTS,
  fretLeft,
  fretRight,
  preserveBoardPosition,
  TOTAL_FRET_WEIGHT,
  type ChordShape,
  type FretboardSoloContext,
  type FretLabelMode,
  type TheoryLayer,
  type TheoryPanel,
  type TuningId,
} from "@/components/theory/fretboard-geometry";
import {
  drillStats,
  initializeDrillProgress,
  lessonQuizWindow,
  useDrillProgress,
  useTheoryAudition,
  useTheoryChordQueries,
  type DrillBoardConstraint,
  type DrillBoardSpotlight,
  type DrillPositionBounds,
  type DrillStep,
  type LessonProgression,
} from "@/features/theory";
import { chordDegreeName, parseKeyName } from "@/harmony";
import { changeNotebook, flushNotebook, initializeNotebook, useNotebook } from "@/notebook-store";
import { usePlatform } from "@/platform";
import { AndroidDisclosure } from "@/platform/android-disclosure";
import { activeShapeFrets, androidFretWindow, androidLearningFretWindow, drillPreferredFrets } from "@/platform/android-fretboard";
import { scrollWithinViewport, useAndroidLayout, useAndroidLearningSplit } from "@/platform/android-layout";
import { invokeBinary } from "@/platform/binary-ipc";
import type { DeckBridge, DeckKeyChoice } from "@/real-song-deck";
import type { Score } from "@/score";
import type { GuitarTone, Message } from "@/session";
import { cagedPositionBands, cagedPositions, MAX_FRET, pitchClass, pitchNames, scalePitches, scales, threeNotePositions, type ScaleId } from "@/theory";
import type { JamTargetPitchClasses } from "@/theory-coaches";
import type { ProgressionStep, scoreGrooveProgression } from "@/theory-groove";
import { legacyNotebookCards, mergeNotebookCards, notebookSummary, type NotebookSnapshot as Snapshot } from "@/theory-notebook";
import { useFretboardWood } from "@/theme";
import { guitarTunings } from "@/tunings";
import "./theory-studio.css";

export type { FretboardSoloContext };

const recentWorkbenchPanel: Record<"drill" | "theory", TheoryPanel | undefined> = { drill: undefined, theory: undefined };

export function TheoryStudio({
  close, message, saveDrill, insertDrill, mode = "theory", initialPanel = "lessons", initialChord,
  initialTone = "steel", onToneChange, songGroove, insertGroove, canInsertGrooveInterlude,
  songContext, onOpenTuner, onSoloFromFretboard, deckBridge,
}: {
  close: () => void; message: Message; saveDrill: (score: Score) => void;
  insertDrill?: ComponentProps<typeof TheoryDrill>["insert"]; mode?: "drill" | "theory";
  initialPanel?: TheoryPanel; initialChord?: string; initialTone?: GuitarTone;
  onToneChange?: (tone: GuitarTone) => void; songGroove?: ReturnType<typeof scoreGrooveProgression>;
  insertGroove?: ComponentProps<typeof TheoryGroove>["insert"]; canInsertGrooveInterlude?: boolean;
  songContext?: { key?: string | null; capo?: string | number | null; fingeringKey?: boolean };
  onOpenTuner?: () => void; onSoloFromFretboard?: (context: FretboardSoloContext) => void; deckBridge?: DeckBridge;
}) {
  void close;
  const [freeTuningId, setTuning] = useState<TuningId>("standard");
  const [freeRoot, setRoot] = useState(songGroove?.root ?? 0);
  const [freeScale, setScale] = useState<ScaleId>(songGroove?.minor ? "natural_minor" : "major");
  const [freeLayer, setLayer] = useState<TheoryLayer>("scale");
  const [freePosition, setPositionId] = useState("");
  const [labels, setLabels] = useState<FretLabelMode>("degree");
  const [freeCapo, setCapo] = useState(0);
  const [capsules, setCapsules] = useState(false);
  const [importingNotes, setImportingNotes] = useState(false);
  const notesImport = useRef(false);
  const [compact, setCompact] = useState(() => window.innerHeight <= 860);
  const [boardCollapsed, setBoardCollapsed] = useState(false);
  const [isShortViewport, setIsShortViewport] = useState(() => window.innerHeight <= 680);
  const [boardControlsOpen, setBoardControlsOpen] = useState(() => !(mode === "drill" && window.innerHeight <= 680));
  const boardControlsTouchedRef = useRef(false);
  const boardViewTouchedRef = useRef(false);
  const [muted, setMuted] = useState(false);
  const [tone, setTone] = useState<GuitarTone>(initialTone);
  const [warmupRequest, requestWarmup] = useState(0);
  const [noteId, setNoteId] = useState("");
  const [wood, setWood] = useFretboardWood();
  const [selected, setSelected] = useState<{ string: number; fret: number; seq: number; stepKey?: string }>();
  const [freeChord, setChord] = useState(initialChord || "C");
  const [customAnatomyShape, setCustomAnatomyShape] = useState<ChordShape | null>(null);
  const [picked, setPicked] = useState<ChordShape>(Array(6).fill(null));
  const [panel, setPanel] = useState<TheoryPanel>(() => initialChord ? "anatomy" : songGroove ? initialPanel : recentWorkbenchPanel[mode] ?? initialPanel);
  const [grooveMounted, setGrooveMounted] = useState(panel === "groove");
  const [addedChord, setAddedChord] = useState<{ id: number; step: ProgressionStep }>();
  const [importedGrooveChords, setImportedGrooveChords] = useState<{ id: number; steps: ProgressionStep[] }>();
  const [jamTarget, setJamTarget] = useState<JamTargetPitchClasses | null>(null);
  const [lessonBoard, setLessonBoard] = useState<LessonSync | null>(null);
  const [earFretPick, setEarFretPick] = useState<{ pc: number; seq: number }>();
  const [hoveredCell, setHoveredCell] = useState<{ string: number; fret: number; midi: number } | null>(null);
  const [deckKey, setDeckKey] = useState<DeckKeyChoice>();
  const [deckFretPick, setDeckFretPick] = useState<{ pc: number }>();
  const [drillStep, setDrillStep] = useState<DrillStep | null>(null);
  const [drillNext, setDrillNext] = useState<DrillStep | null>(null);
  const [drillPreRoll, setDrillPreRoll] = useState(false);
  const [drillHighSpeed, setDrillHighSpeed] = useState(false);
  const [drillPreviewStep, setDrillPreviewStep] = useState<DrillStep | null>(null);
  const [drillPreviewNext, setDrillPreviewNext] = useState<DrillStep | null>(null);
  const [showTrajectory, setShowTrajectory] = useState(true);
  const [drillBoardLock, setDrillBoardLock] = useState<DrillBoardConstraint>("none");
  const [drillSpotlight, setDrillSpotlight] = useState<DrillBoardSpotlight | null>(null);
  const [drillFocused, setDrillFocused] = useState(false);
  const [grooveShape, setGrooveShape] = useState<ChordShape | null>(null);
  const [boardToolsOpen, setBoardToolsOpen] = useState(false);
  const [boardSettingsOpen, setBoardSettingsOpen] = useState(false);
  const [androidBoardChoice, setAndroidBoardChoice] = useState<"auto" | "all" | number>("auto");
  const [androidDrillBoard, setAndroidDrillBoard] = useState<boolean>();

  const preFocusBoardCollapsed = useRef<boolean | null>(null);
  const boardCollapsedRef = useRef(boardCollapsed);
  boardCollapsedRef.current = boardCollapsed;
  const drillFocusedRef = useRef(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const workbenchId = useId();

  const { androidPractice } = usePlatform();
  const sizeClass = useAndroidLayout();
  const landscapeLearning = useAndroidLearningSplit();
  const compactAndroid = sizeClass === "phone" || sizeClass === "short";
  const mobileFretControls = compactAndroid || sizeClass === "medium";
  const notes = useNotebook((state) => state.cards);
  const notebookReady = useNotebook((state) => state.ready);
  const notebookLocked = useNotebook((state) => state.locked);
  const notebookSaveState = useNotebook((state) => state.saveState);
  const note = notes.find((item) => item.id === noteId) ?? notes[0];
  const drillRecords = useDrillProgress((state) => state.sessions);
  const oldDrillRecords = useDrillProgress((state) => state.legacy);
  const drillReady = useDrillProgress((state) => state.ready);
  const dailySummary = useMemo(() => drillStats(drillRecords, "", new Date(), oldDrillRecords), [drillRecords, oldDrillRecords]);

  const currentLesson = panel === "lessons" ? lessonBoard : null;
  const tuningId = currentLesson?.tuningId ?? freeTuningId;
  const capo = currentLesson?.capo ?? freeCapo;
  const root = currentLesson?.root ?? freeRoot;
  const scale = currentLesson?.scale ?? freeScale;
  const layer = currentLesson?.mode ?? freeLayer;
  const positionId = currentLesson?.position ?? freePosition;
  const chord = currentLesson?.chord ?? freeChord;
  const tuning = useMemo(() => guitarTunings[tuningId].midi.map((open) => open + capo), [tuningId, capo]);
  const queryKey = `${chord}:${tuning.join(",")}`;
  const requestedChord = currentLesson ? currentLesson.chord : layer === "chord" ? chord : undefined;
  const pinnedLessonShape = currentLesson?.frets;

  const { animated, audition, cancelAudition } = useTheoryAudition(muted, tone, message);
  const { shapes, shapeKey, shapeIndex, setShapeIndex, pendingShape, identified, loading } = useTheoryChordQueries({
    requestedChord, pinnedLessonShape, queryKey, tuning, layer, picked, message,
  });

  useEffect(() => {
    const onResize = () => {
      const short = window.innerHeight <= 680;
      setIsShortViewport(short);
      if (!boardViewTouchedRef.current && short) setCompact(true);
      if (!boardControlsTouchedRef.current) setBoardControlsOpen(!(mode === "drill" && short));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [mode]);
  useEffect(() => { setTone(initialTone); }, [initialTone]);
  useEffect(() => {
    if (!initialChord) return;
    setChord(initialChord); setCustomAnatomyShape(null); setPanel("anatomy"); setLayer("chord");
  }, [initialChord]);
  useEffect(() => {
    recentWorkbenchPanel[mode] = panel;
    if (panel === "lessons" && !boardViewTouchedRef.current && window.innerHeight <= 780) setCompact(true);
    if (panel === "anatomy") setLayer((curr) => curr === "identify" ? curr : "chord");
    if (mode === "drill") void initializeDrillProgress().catch(() => undefined);
    if (panel === "notebook") {
      void initializeNotebook().catch((err) => message("无法读取乐理收集本：" + String(err), true));
      return () => { void flushNotebook().catch((err) => message("收集本尚未保存：" + String(err), true)); };
    }
  }, [message, mode, panel]);
  useEffect(() => { if (currentLesson) cancelAudition(); }, [cancelAudition, currentLesson?.stepKey, currentLesson?.chord, pinnedLessonShape]);
  useLayoutEffect(() => {
    if (!compactAndroid) return;
    const viewport = stageRef.current?.closest("main");
    if (viewport) viewport.scrollTop = 0;
    if (window.scrollY !== 0) window.scrollTo(0, 0);
  }, [mode, compactAndroid, landscapeLearning]);

  const setBoardPosition = (pos: string) => currentLesson ? setLessonBoard((c) => c ? { ...c, position: pos } : c) : setPositionId(pos);
  const selectBoardView = useCallback((next: "full" | "compact" | "hidden") => {
    boardViewTouchedRef.current = true; setBoardCollapsed(next === "hidden"); if (next !== "hidden") setCompact(next === "compact");
  }, []);
  const showDrillStep = useCallback((step: DrillStep | null, next?: DrillStep | null, meta?: { preRoll?: boolean; highSpeed?: boolean }) => {
    setDrillStep(step); setDrillNext(next ?? null); setDrillPreRoll(Boolean(meta?.preRoll)); setDrillHighSpeed(Boolean(meta?.highSpeed));
    if (step || next) { setDrillPreviewStep(null); setDrillPreviewNext(null); }
  }, []);
  const showDrillPreview = useCallback((step: DrillStep | null, next?: DrillStep | null) => { setDrillPreviewStep(step); setDrillPreviewNext(next ?? null); }, []);
  const handleDrillFocusChange = useCallback((focused: boolean) => {
    if (drillFocusedRef.current === focused) return;
    drillFocusedRef.current = focused; setDrillFocused(focused);
    if (focused) preFocusBoardCollapsed.current = boardCollapsedRef.current;
    else if (preFocusBoardCollapsed.current !== null) { setBoardCollapsed(preFocusBoardCollapsed.current); preFocusBoardCollapsed.current = null; }
  }, []);
  const toggleFocusBoard = useCallback(() => {
    if (compactAndroid) setAndroidDrillBoard((c) => !(c ?? !!drillStep));
    else setBoardCollapsed((c) => !c);
  }, [compactAndroid, drillStep]);

  const boardView: "full" | "compact" | "hidden" = boardCollapsed ? "hidden" : compact ? "compact" : "full";
  const drillFocusActive = panel === "drill" && drillFocused;
  const boardIsCollapsed = !landscapeLearning && boardCollapsed;
  const showAndroidBoard = mode !== "drill" || (androidDrillBoard ?? !!drillStep);
  const boardKey = panel === "deck" ? deckKey : undefined;
  const boardRoot = boardKey?.root ?? root;
  const boardScale = boardKey ? (boardKey.minor ? "natural_minor" : "major") : scale;
  const displayDrillStep = panel === "drill" ? (drillStep ?? drillPreviewStep) : null;
  const displayDrillNext = panel === "drill" ? ((drillStep || drillNext) ? drillNext : drillPreviewNext) : null;
  const isDrillPreviewing = panel === "drill" && !drillStep && !drillNext && Boolean(drillPreviewStep);
  const liveDrillKey = displayDrillStep?.key;
  const effectiveBoardRoot = liveDrillKey ?? boardRoot;
  const drillLock: DrillBoardConstraint = panel === "drill" ? drillBoardLock : "none";
  const activeDrillSpotlight = panel === "drill" ? drillSpotlight : null;
  const activeChainShape = panel === "drill" && drillLock === "caged-all" ? displayDrillStep?.shape : undefined;
  const boardLayer: TheoryLayer = drillLock === "off" ? "scale" : drillLock === "caged-all" ? "caged" : panel === "deck" && (layer === "chord" || layer === "identify") ? "scale" : layer;
  const boardPositionId = drillLock !== "none" ? "" : positionId;
  const positions = boardLayer === "caged" ? cagedPositions(boardRoot, boardScale, tuning) : boardLayer === "3nps" ? threeNotePositions(boardRoot, boardScale, tuning) : [];
  const active = positions.find((p) => p.id === boardPositionId) ?? (boardPositionId ? positions.find((p) => p.id.startsWith(boardPositionId + ":")) : undefined);
  const cagedFocus = boardLayer === "caged" ? cagedLetter(boardPositionId) : undefined;
  const focusedCoordinate = boardLayer === "caged" ? !!cagedFocus : boardLayer === "3nps" && !!active;
  const focusFrets = focusedCoordinate && active
    ? (boardLayer === "caged" ? (active.bands ?? cagedPositionBands(active.id))?.flat() ?? active.frets.flat() : active.frets.flat())
    : activeDrillSpotlight?.kind === "window" ? [activeDrillSpotlight.minFret, activeDrillSpotlight.maxFret] : undefined;
  const lessonShape = currentLesson?.chord ? currentLesson.frets ?? shapes[0] : undefined;
  const activeShape = grooveShape ?? (boardLayer === "chord" ? (currentLesson ? lessonShape : panel === "anatomy" && customAnatomyShape ? customAnatomyShape : shapes[shapeIndex]) : boardLayer === "identify" ? picked : undefined);
  const lessonChordPitches = currentLesson?.showChordTones && lessonShape ? new Set(lessonShape.flatMap((fret, s) => fret === null ? [] : [pitchClass(tuning[s] + fret)])) : undefined;
  const activeLessonFocus = currentLesson?.focus;
  const lessonFretRange = activeLessonFocus?.minFret !== undefined || activeLessonFocus?.maxFret !== undefined ? [activeLessonFocus.minFret ?? 0, activeLessonFocus.maxFret ?? MAX_FRET] : undefined;
  const usesOpenStrings = compactAndroid && androidBoardChoice === "auto" && lessonFretRange?.[0] === 0 && lessonFretRange?.[1] === 0;
  const boardFocusFrets = currentLesson
    ? lessonQuizWindow(currentLesson.quiz, tuning, lessonFretRange ?? focusFrets ?? activeShapeFrets(lessonShape))
    : (panel === "drill" ? drillPreferredFrets(focusFrets, drillStep, drillNext) : undefined) ?? focusFrets;
  const anatomyWindowShape = boardLayer === "identify" ? activeShapeFrets(picked) : activeShapeFrets(panel === "anatomy" ? (customAnatomyShape ?? shapes[shapeIndex]) : grooveShape);
  const [firstFret, lastFret] = mobileFretControls ? androidLearningFretWindow(androidBoardChoice, boardFocusFrets, anatomyWindowShape, MAX_FRET) : androidFretWindow(androidPractice ? boardFocusFrets : undefined, MAX_FRET);
  const fittedFrets = androidPractice ? FRET_NUMBERS.slice(firstFret, lastFret + 1) : FRET_NUMBERS;
  const fittedFocus = androidPractice && (firstFret > 0 || lastFret < MAX_FRET);
  const xStart = androidPractice ? fretLeft(firstFret) : 0;
  const xWidth = androidPractice ? fretRight(lastFret) - xStart : TOTAL_FRET_WEIGHT;
  const coordinateOutlines = buildCoordinateOutlines({ boardLayer, positions, boardPositionId, active, cagedFocus, fittedFocus, hasLesson: Boolean(currentLesson), firstFret, lastFret, xStart, xWidth, activeChainShape });
  const drillWindowOutline = useMemo(() => buildDrillWindowOutline({ spotlight: activeDrillSpotlight, firstFret, lastFret, xStart, xWidth, liveDrillKey, nextDrillKey: displayDrillStep?.nextKey }), [activeDrillSpotlight, displayDrillStep?.nextKey, firstFret, lastFret, liveDrillKey, xStart, xWidth]);
  const drillTrajectories = useMemo(() => buildDrillTrajectories({ enabled: panel === "drill" && showTrajectory && !(drillHighSpeed && !isDrillPreviewing), displayDrillStep, displayDrillNext }), [displayDrillNext, displayDrillStep, drillHighSpeed, isDrillPreviewing, panel, showTrajectory]);
  const lessonSpotlightRect = useMemo(() => buildLessonSpotlightRect(activeLessonFocus), [activeLessonFocus]);
  const practiceFrets = panel === "drill" ? active?.frets.flat() : undefined;
  const practiceBounds = useMemo<DrillPositionBounds | undefined>(() => practiceFrets?.length ? [Math.min(...practiceFrets), Math.max(...practiceFrets)] : undefined, [practiceFrets]);
  const allowed = scalePitches(effectiveBoardRoot, boardScale);
  const fingerPosition = active ?? (activeChainShape ? positions.find((p) => p.id.startsWith(`${activeChainShape}:`)) : panel === "drill" && (boardLayer === "3nps" || boardLayer === "caged") ? positions[0] : undefined);
  const fingerAnchorFret = activeDrillSpotlight?.kind === "window" ? Math.max(1, activeDrillSpotlight.minFret) : fingerPosition?.frets.flat().filter((f) => f > 0).reduce<number | undefined>((m, f) => m === undefined ? f : Math.min(m, f), undefined);

  const selectPanel = (target: TheoryPanel) => {
    cancelAudition(); setDrillStep(null); setDrillNext(null); setDrillPreRoll(false); setDrillHighSpeed(false);
    setDrillPreviewStep(null); setDrillPreviewNext(null); setGrooveShape(null); setCustomAnatomyShape(null);
    if (target !== "lessons") setLessonBoard(null);
    if (target !== "groove") setJamTarget(null);
    if (target !== "ear") requestWarmup(0);
    if (target === "groove") setGrooveMounted(true);
    if (target === "anatomy" && panel !== "anatomy") setLayer("chord");
    else if (target !== "anatomy" && layer === "identify") setLayer("scale");
    setPanel(target);
  };
  const playShape = (scaleOnly = false) => {
    const { sequence, interval } = buildAuditionShapeSequence({ tuning, boardRoot, allowed, shape: scaleOnly ? undefined : activeShape, active, focus: activeLessonFocus });
    if (!sequence.length) return;
    setBoardCollapsed(false); cancelAudition();
    void audition(sequence.map((p) => p.midi), interval, sequence);
  };
  const playTriad = () => {
    if (currentLesson?.chord && !lessonShape) { message("指法尚未准备好，请稍后再试听。", true); return; }
    const points = (lessonShape ?? activeShape)?.flatMap((fret, s) => fret === null ? [] : [{ fret, string: s }]);
    if (points?.length) { void audition(points.map((p) => tuning[p.string] + p.fret), 0.035, points); return; }
    void audition([0, scales[boardScale].minor ? 3 : 4, 7].map((s) => 48 + boardRoot + s), 0.035);
  };
  const playLessonProgression = (progression: LessonProgression) => {
    if (!currentLesson || muted) return;
    if (currentLesson.tuningId !== "standard") { message("这段进行只提供标准调弦按法。", true); return; }
    cancelAudition();
    void invoke("audition_score_progression", { frets: progression.frets, capo: String(capo), tone, bpm: 100 }).catch((e) => message("和弦进行试听失败：" + String(e), true));
  };
  const getSnapshot = (): Snapshot => ({ tuningId, root, scale, layer, positionId, capo, labels, chord, picked, shapeIndex, capsules });
  const captureNote = async () => {
    const snapshot = getSnapshot(); const id = crypto.randomUUID();
    try { await initializeNotebook(); } catch (err) { message("无法读取乐理收集本：" + String(err), true); return; }
    if (changeNotebook((cards) => [{ id, title: pitchNames[root] + " " + scales[scale].label, tag: layer === "chord" || layer === "identify" ? "和弦" : layer === "caged" ? "CAGED" : "音阶", body: "", summary: notebookSummary(snapshot), snapshot }, ...cards], message)) {
      setNoteId(id); setPanel("notebook");
    }
  };
  const importOldNotes = async (file: File) => {
    if (notesImport.current || file.size > 128 * 1024 * 1024) { if (file.size > 128 * 1024 * 1024) message("旧版备份超过 128 MiB。", true); return; }
    notesImport.current = true; setImportingNotes(true);
    try {
      const incoming = await legacyNotebookCards(await invokeBinary<unknown[]>("read_legacy_theory_notes", new Uint8Array(await file.arrayBuffer())));
      const { added, merged, skipped } = mergeNotebookCards(useNotebook.getState().cards, incoming);
      if (!incoming.length) { message("这份备份里没有收集本卡片。"); return; }
      if (added.length && !changeNotebook(() => merged, message)) return;
      if (added.length) { await flushNotebook(); setNoteId(added[0].id); }
      message(`旧版收集本：导入 ${added.length} 张，跳过 ${skipped} 张已有卡片。`);
    } catch (err) { message("无法导入旧版收集本：" + String(err), true); }
    finally { notesImport.current = false; setImportingNotes(false); }
  };
  const syncScore = () => {
    if (!songContext?.key) return;
    const parsed = parseKeyName(songContext.key); const nextCapo = capoNumber(songContext.capo);
    const concertRoot = pitchClass(parsed.root + (songContext.fingeringKey ? nextCapo : 0));
    const nextScale = parsed.minor !== scales[scale].minor ? (parsed.minor ? "natural_minor" : "major") : scale;
    const nextTuning = guitarTunings[tuningId].midi.map((open) => open + nextCapo);
    setRoot(concertRoot); if (nextScale !== scale) setScale(nextScale); setCapo(nextCapo);
    setPositionId(preserveBoardPosition(freePosition, freeLayer, concertRoot, nextScale, nextTuning)); setGrooveShape(null);
    if (panel === "anatomy") { setChord(CHORD_NAMES[concertRoot] + (parsed.minor ? "m" : "")); setLayer("chord"); }
    else if (layer === "chord" || layer === "identify") setLayer("scale");
    message("已同步当前曲谱调性与变调夹。");
  };

  const boardCommands = (
    <TheoryBoardCommands
      mode={mode} workbenchId={workbenchId} compactAndroid={compactAndroid} landscapeLearning={landscapeLearning}
      boardToolsOpen={boardToolsOpen} boardIsCollapsed={boardIsCollapsed} isShortViewport={isShortViewport}
      boardControlsOpen={boardControlsOpen} boardView={boardView} wood={wood} onChangeWood={setWood}
      tone={tone} onChangeTone={(next) => { setTone(next); onToneChange?.(next); }}
      tuningId={tuningId} capo={capo} layer={layer} capsules={capsules} onToggleCapsules={() => setCapsules(!capsules)}
      showTrajectory={showTrajectory} onToggleTrajectory={() => setShowTrajectory(!showTrajectory)}
      muted={muted} onToggleMuted={(v) => { cancelAudition(); setMuted(v); }} hasLesson={Boolean(currentLesson)}
      canSyncScore={Boolean(songContext?.key)} onSyncScore={syncScore}
      onChangeTuning={(nextTuningId) => { setTuning(nextTuningId); setPositionId(preserveBoardPosition(freePosition, freeLayer, freeRoot, freeScale, guitarTunings[nextTuningId].midi.map((o) => o + freeCapo))); setSelected(undefined); }}
      onChangeCapo={(nextCapo) => { setCapo(nextCapo); setPositionId(preserveBoardPosition(freePosition, freeLayer, freeRoot, freeScale, guitarTunings[freeTuningId].midi.map((o) => o + nextCapo))); }}
      onPlayShape={() => playShape()} onPlayTriad={playTriad}
      onToggleBoardControls={() => { boardControlsTouchedRef.current = true; setBoardControlsOpen((o) => !o); }}
      onSelectBoardView={selectBoardView}
    />
  );
  const boardControls = (
    <TheoryBoardParameters
      hasBoardKey={Boolean(boardKey)} root={root} scale={scale} labels={labels} boardLayer={boardLayer}
      cagedControl={boardLayer === "caged" ? cagedFocus ?? "all" : "off"} drillLock={drillLock}
      hasLesson={Boolean(currentLesson)} compactAndroid={compactAndroid} active={active} positions={positions}
      tuningId={tuningId} capo={capo} capsules={capsules}
      onChangeRoot={(nextRoot) => { setRoot(nextRoot); setPositionId(preserveBoardPosition(freePosition, freeLayer, nextRoot, freeScale, tuning)); }}
      onChangeScale={(nextScale) => { setScale(nextScale); setPositionId(preserveBoardPosition(freePosition, freeLayer, freeRoot, nextScale, tuning)); }}
      onChangeLabels={setLabels}
      onSelectCagedLayer={() => { if (drillLock === "none" && boardLayer !== "caged") { setLayer("caged"); setPositionId(""); setGrooveShape(null); } }}
      onSelect3npsLayer={() => { if (drillLock === "none" && boardLayer !== "3nps") { setLayer("3nps"); setPositionId(""); setGrooveShape(null); setCapsules(false); } }}
      onSelectCagedControl={(next) => { if (!next || drillLock !== "none") return; if (!currentLesson) setLayer(next === "off" ? "scale" : "caged"); setBoardPosition(next === "off" || next === "all" ? "" : next); if (!currentLesson) setAndroidBoardChoice("auto"); setGrooveShape(null); }}
      onSelect3npsPosition={(next) => { if (next) { setBoardPosition(next === "all" ? "" : next); if (!currentLesson) setAndroidBoardChoice("auto"); } }}
      onChangeTuning={(nextTuningId) => { setTuning(nextTuningId); setPositionId(preserveBoardPosition(freePosition, freeLayer, freeRoot, freeScale, guitarTunings[nextTuningId].midi.map((o) => o + freeCapo))); setSelected(undefined); }}
      onToggleCapsules={() => setCapsules(!capsules)}
      onChangeCapo={(nextCapo) => { setCapo(nextCapo); setPositionId(preserveBoardPosition(freePosition, freeLayer, freeRoot, freeScale, guitarTunings[freeTuningId].midi.map((o) => o + nextCapo))); }}
    />
  );
  const triggerSoloFromFretboard = () => {
    if (!onSoloFromFretboard) return;
    const range = active?.frets.flat() ?? [];
    onSoloFromFretboard({ key: CHORD_NAMES[root] + (scales[scale].minor ? "m" : ""), tuning: tuningId, minFret: range.length ? Math.min(...range) : compactAndroid && fittedFocus ? firstFret : 5, maxFret: range.length ? Math.max(...range) : compactAndroid && fittedFocus ? lastFret : 12 });
  };

  return (
    <section className="theory-studio" data-drill-focus={drillFocusActive ? "true" : undefined} data-android-learning={compactAndroid ? mode : undefined} data-android-landscape-learning={landscapeLearning || undefined} aria-label={mode === "theory" ? "扒谱与指板" : "每日练功"}>
      <div className="theory-board-card" data-board-view={boardView} data-android-board={compactAndroid || undefined} hidden={(compactAndroid && !showAndroidBoard) || (drillFocusActive && !landscapeLearning && boardIsCollapsed)} id={workbenchId + "-board"}>
        {!drillFocusActive && (
          <TheoryBoardHeaderBar
            mode={mode} effectiveBoardRoot={effectiveBoardRoot} boardRoot={boardRoot} boardScale={boardScale}
            liveDrillKey={liveDrillKey} displayDrillStep={displayDrillStep} currentLesson={currentLesson}
            lessonShape={lessonShape} lessonChordPitches={lessonChordPitches} capo={capo} boardLayer={boardLayer}
            cagedFocus={cagedFocus} active={active} positionsCount={positions.length} activeDrillSpotlight={activeDrillSpotlight}
            labels={labels} fingerAnchorFret={fingerAnchorFret} activeJam={panel === "groove" ? jamTarget : null}
            wood={wood} hoveredCell={hoveredCell} compactAndroid={compactAndroid} landscapeLearning={landscapeLearning}
            boardToolsOpen={boardToolsOpen} boardIsCollapsed={boardIsCollapsed} boardCommands={boardCommands}
            onPlayShape={() => playShape()} onExpandBoard={() => setBoardCollapsed(false)}
            onOpenBoardSettings={() => setBoardSettingsOpen(true)} onToggleBoardTools={() => setBoardToolsOpen(!boardToolsOpen)}
            onJumpToStage={() => { stageRef.current?.focus({ preventScroll: true }); scrollWithinViewport(stageRef.current); }}
          />
        )}
        {!landscapeLearning && !boardIsCollapsed && !usesOpenStrings && activeLessonFocus?.hint && (
          <div className="inline-flex w-fit items-center gap-1.5 rounded-full border border-[var(--tint-border)] bg-accent/85 px-2.5 py-0.5 text-[11px] font-medium text-accent-foreground">
            <span className="size-1.5 rounded-full bg-primary" />{activeLessonFocus.hint}
          </div>
        )}
        {!boardIsCollapsed && (
          <TheoryFretboardView
            tuning={tuning} wood={wood} effectiveCompact={compact || drillFocusActive} androidPractice={androidPractice}
            compactAndroid={compactAndroid} mobileFretControls={mobileFretControls} landscapeLearning={landscapeLearning}
            fittedFocus={fittedFocus} fittedFrets={fittedFrets} firstFret={firstFret} lastFret={lastFret}
            boardViewBox={[xStart, 0, xWidth, 60].join(" ")}
            fittedGrid={androidPractice ? "32px " + fittedFrets.map((f) => `minmax(0, ${FRET_WEIGHTS[f]}fr)`).join(" ") : FRET_GRID_TEMPLATE}
            usesOpenStrings={usesOpenStrings}
            selectFretWindow={mobileFretControls && !fittedFocus && !currentLesson?.quiz && boardLayer !== "identify" && panel !== "deck" && panel !== "ear"}
            androidBoardChoice={androidBoardChoice} onSelectAndroidBoardChoice={setAndroidBoardChoice}
            currentLesson={currentLesson} focusedCoordinate={focusedCoordinate} activeDrillSpotlight={activeDrillSpotlight}
            boardLayer={boardLayer} boardPositionId={boardPositionId} drillLock={drillLock} onSelectBoardPosition={setBoardPosition}
            coordinateOutlines={coordinateOutlines} drillWindowOutline={drillWindowOutline} lessonSpotlightRect={lessonSpotlightRect}
            drillTrajectories={drillTrajectories} capsules={capsules} picked={picked}
            onToggleIdentifyOpenString={(s, open) => { setPicked((p) => p.map((v, r) => r === s ? (v === 0 ? null : 0) : v)); if (picked[s] !== 0) void audition([open]); }}
            lessonShape={lessonShape} lessonChordPitches={lessonChordPitches} activeJam={panel === "groove" ? jamTarget : null}
            activeShape={activeShape} allowed={allowed} chord={chord} identified={identified} boardRoot={boardRoot}
            displayDrillStep={displayDrillStep} displayDrillNext={displayDrillNext} isDrillPreviewing={isDrillPreviewing}
            drillPreRoll={drillPreRoll} animated={animated} selected={selected} labels={labels}
            fingerAnchorFret={fingerAnchorFret} fingerPosition={fingerPosition} panel={panel}
            onHoverCell={setHoveredCell} onAuditionMidi={(m) => void audition(m)}
            onClickCell={({ string, fret, midi, pc, hadDrag }) => {
              const shouldSelectWindow = mobileFretControls && !fittedFocus && !currentLesson?.quiz && boardLayer !== "identify" && panel !== "deck" && panel !== "ear";
              if (shouldSelectWindow) { setAndroidBoardChoice(fret <= 5 ? 0 : fret <= 11 ? 6 : 12); return; }
              if (boardLayer === "identify") { setPicked((p) => p.map((v, r) => r === string ? (v === fret ? null : fret) : v)); void audition([midi]); }
              else { setSelected((prev) => ({ string, fret, seq: (prev?.seq ?? 0) + 1, stepKey: currentLesson?.stepKey })); if (!hadDrag) void audition([midi]); }
              if (panel === "deck") setDeckFretPick({ pc });
              if (panel === "ear") setEarFretPick((prev) => ({ pc, seq: (prev?.seq ?? 0) + 1 }));
            }}
          />
        )}
        {!landscapeLearning && !boardIsCollapsed && !drillFocusActive && (compactAndroid || boardControlsOpen) && (
          <div id={`${workbenchId}-board-controls`}>
            <AndroidDisclosure compact={compactAndroid} label="调号和把位" hint={boardLayer === "3nps" ? "3NPS" : boardLayer === "caged" ? "CAGED" : compactAndroid && fittedFocus ? `${firstFret}–${lastFret} 品` : "全指板"}>
              {boardControls}
            </AndroidDisclosure>
          </div>
        )}
      </div>

      {!drillFocusActive && (
        <TheoryWorkbenchNav
          mode={mode} workbenchId={workbenchId} panel={panel} compactAndroid={compactAndroid}
          landscapeLearning={landscapeLearning} boardToolsOpen={boardToolsOpen} showAndroidBoard={showAndroidBoard}
          drillReady={drillReady} dailySummary={dailySummary}
          onSelectPanel={(id) => { setAndroidBoardChoice("auto"); selectPanel(id); }}
          onToggleAndroidDrillBoard={() => setAndroidDrillBoard(!showAndroidBoard)}
          onStartEarWarmup={() => { selectPanel("ear"); requestWarmup((n) => n + 1); }}
          canSoloFromFretboard={Boolean(onSoloFromFretboard)} onSoloFromFretboard={triggerSoloFromFretboard}
          onCaptureNote={() => void captureNote()}
        />
      )}
      {landscapeLearning && boardSettingsOpen && (
        <StudioDialog label="指板设置" icon={SlidersHorizontal} className="android-board-settings-dialog" close={() => setBoardSettingsOpen(false)} editor={{ busy: false }}>
          {boardControls}{boardCommands}
          {mode === "theory" && (
            <div className="theory-workbench-actions">
              {onSoloFromFretboard && <button type="button" onClick={triggerSoloFromFretboard}>按当前把位编 Solo</button>}
              <button type="button" onClick={() => void captureNote()}>收藏当前指板</button>
            </div>
          )}
        </StudioDialog>
      )}
      <TheoryWorkbenchStage
        stageRef={stageRef} workbenchId={workbenchId} panel={panel} compactAndroid={compactAndroid} landscapeLearning={landscapeLearning}
        root={root} scale={scale} boardScale={boardScale} boardLayer={boardLayer} layer={layer} tuning={tuning} tone={tone}
        activePositionId={active?.id ?? ""} practiceBounds={practiceBounds} boardVisible={compactAndroid ? showAndroidBoard : !boardIsCollapsed}
        onBoardConstraint={setDrillBoardLock} onBoardSpotlight={setDrillSpotlight}
        onSelectDrillLayer={(nextLayer) => { setLayer(nextLayer); setPositionId(nextLayer === "3nps" ? "0" : ""); setAndroidBoardChoice("auto"); setGrooveShape(null); if (nextLayer === "3nps") setCapsules(false); }}
        onSyncDrillScale={(drillScale) => { if (drillScale !== "chromatic" && drillScale !== scale) { setScale(drillScale); setPositionId(preserveBoardPosition(freePosition, freeLayer, freeRoot, drillScale, tuning)); } }}
        onSelectDrillShape={(letter, drillScale) => { if (drillScale && drillScale !== "chromatic" && drillScale !== scale) setScale(drillScale); setLayer("caged"); setPositionId(letter); setAndroidBoardChoice("auto"); setGrooveShape(null); }}
        onDrillStep={showDrillStep} onDrillPreviewStep={showDrillPreview} onDrillFocusChange={handleDrillFocusChange}
        onToggleFocusBoard={!landscapeLearning ? toggleFocusBoard : undefined} saveDrill={saveDrill} insertDrill={insertDrill}
        grooveMounted={grooveMounted} addedChord={addedChord} importedGrooveChords={importedGrooveChords} songGroove={songGroove}
        insertGroove={insertGroove} canInsertGrooveInterlude={canInsertGrooveInterlude} onGrooveShape={setGrooveShape} onJamTarget={setJamTarget}
        onInspectGrooveChord={(name) => { setChord(name); setCustomAnatomyShape(null); setBoardCollapsed(false); selectPanel("anatomy"); }}
        warmupRequest={warmupRequest} earFretPick={earFretPick}
        onExportEarToGroove={(steps) => { setImportedGrooveChords((prev) => ({ id: (prev?.id ?? 0) + 1, steps })); setGrooveMounted(true); selectPanel("groove"); message(`已将 4 小节盲扒进行（${steps.map((s) => s.chord).join(" → ")}）导入「进行与律动」。`); }}
        deckFretPick={deckFretPick} onPreviewDeckKey={setDeckKey} deckBridge={deckBridge}
        chord={chord} picked={picked} identified={identified} shapes={shapes} customAnatomyShape={customAnatomyShape}
        shapeIndex={shapeIndex} anatomyLoading={layer === "chord" && (loading || queryKey !== shapeKey)}
        onReverseAnatomy={(reverse) => { setCustomAnatomyShape(null); setLayer(reverse ? "identify" : "chord"); }}
        onChangeAnatomyChord={(name) => { setCustomAnatomyShape(null); setChord(name); setLayer("chord"); }}
        onClearPicked={() => setPicked(Array(6).fill(null))} onSelectShapeIndex={(index) => { setCustomAnatomyShape(null); setShapeIndex(index); }}
        onCustomAnatomyVoicing={setCustomAnatomyShape}
        onAuditionAnatomy={(points: AnatomyNote[], style: AnatomyPlayback) => { cancelAudition(); void audition(points.map(({ string, fret }) => tuning[string] + fret), style === "strum" ? 0.018 : style === "arpeggio" ? 0.16 : 0, points); }}
        onAddAnatomyToGroove={(name, frets) => {
          const step: ProgressionStep = { chord: name, roman: chordDegreeName(name, CHORD_NAMES[root] + (scales[scale].minor ? "m" : "")), beats: 4, voicing: { frets: [...frets], tuning: [...tuning] } };
          setAddedChord((prev) => ({ id: (prev?.id ?? 0) + 1, step })); selectPanel("groove"); message(`已将 ${name} 的当前把位追加到和弦进行。`);
        }}
        notebookReady={notebookReady} notes={notes} activeNote={note} importingNotes={importingNotes} notebookLocked={notebookLocked} notebookSaveState={notebookSaveState}
        onSelectNoteId={setNoteId} onCaptureNote={() => void captureNote()}
        onRestoreNote={(saved) => {
          setDrillStep(null); setDrillNext(null); setGrooveShape(null); setRoot(saved.root); setScale(saved.scale); setCapo(saved.capo);
          setCapsules(saved.capsules ?? false); setLabels(saved.labels); setTuning(saved.tuningId); setLayer(saved.layer);
          setPositionId(saved.positionId); setChord(saved.chord); setPicked(saved.picked);
          if (layer === saved.layer && chord === saved.chord && tuningId === saved.tuningId && capo === saved.capo) setShapeIndex(Math.min(saved.shapeIndex, Math.max(0, shapes.length - 1)));
          else pendingShape.current = saved.shapeIndex;
        }}
        onRemoveNote={(id) => { changeNotebook((cards) => cards.filter((item) => item.id !== id), message); }}
        onImportOldNotes={(file) => void importOldNotes(file)}
        onRetrySaveNotebook={() => void flushNotebook().catch((err) => message("收集本尚未保存：" + String(err), true))}
        onReplaceNoteSnapshot={() => { if (!note) return; const snapshot = getSnapshot(); changeNotebook((cards) => cards.map((item) => item.id === note.id ? { ...item, snapshot, summary: notebookSummary(snapshot) } : item), message); }}
        onPatchNote={(patch) => { changeNotebook((cards) => cards.map((item) => item.id === note?.id ? { ...item, ...patch } : item), message); }}
        onLoadNotebook={() => void initializeNotebook().catch((err) => message("无法读取乐理收集本：" + String(err), true))}
        selectedCell={selected} onSyncFromLesson={setLessonBoard}
        onPlayLessonScale={() => playShape(true)} onPlayLessonChord={playTriad}
        onPlayLessonProgression={playLessonProgression} onOpenTuner={onOpenTuner} message={message}
      />
    </section>
  );
}
