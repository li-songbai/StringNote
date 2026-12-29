import { AndroidDisclosure } from "@/platform/android-disclosure";
import { StudioDialog } from "@/components/studio-dialog";
import { scrollWithinViewport, useAndroidLayout, useAndroidLearningSplit } from "@/platform/android-layout";
import { usePlatform } from "@/platform";
import { activeShapeFrets, androidFretWindow, androidLearningFretWindow, drillPreferredFrets } from "@/platform/android-fretboard";
import { invokeBinary } from "@/platform/binary-ipc";
import { webAudioOutput } from "@/web-audio-output";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { AudioLines, BookOpen, Bookmark, ChevronDown, Clock3, Grid2X2, Guitar, Headphones, ListMusic, Play, RefreshCw, SlidersHorizontal, Sparkles, Volume2, VolumeX, Zap } from "lucide-react";
import { initializeDrillProgress, useDrillProgress } from "@/drill-progress-store";
import { drillStats } from "@/theory-drill-log";
import { Button } from "@/components/ui/button";
import { Toggle } from "@/components/ui/toggle";
import { Card } from "@/components/ui/card";
import { StudioSelect } from "@/components/studio-select";
import { cagedPositionBands, cagedPositions, degreeLabel, MAX_FRET, pitchClass, pitchNames, scalePitches, scales, threeNotePositions, type ScaleId } from "@/theory";
import { guitarTunings, midiFrequency, noteName } from "@/tunings";
import { guitarTones, readPracticeGain, type GuitarTone, type Message } from "@/session";
import { useFretboardWood, type FretboardWood } from "@/theme";
import type { Score } from "@/score";
import { TheoryDrill } from "@/components/theory-drill";
import { TheoryGroove } from "@/components/theory-groove";
import type { ComponentProps } from "react";
import type { ProgressionStep, scoreGrooveProgression } from "@/theory-groove";
import { EarTrainer } from "@/components/ear-trainer";
import { RealSongDeck } from "@/components/real-song-deck";
import type { DeckBridge, DeckKeyChoice } from "@/real-song-deck";
import { TheoryLessons, type LessonSync } from "@/components/theory-lessons";
import { lessonQuizWindow, type LessonProgression } from "@/theory-lessons";
import type { JamTargetPitchClasses } from "@/theory-coaches";
import { cagedShapeColors, cagedShapeMeta, drillFingerLabel, drillPresets, type DrillBoardConstraint, type DrillBoardSpotlight, type DrillPositionBounds, type DrillStep } from "@/theory-drill";
import { chordDegreeName, parseKeyName } from "@/harmony";
import { ChordAnatomy, StudioPills, TheoryNotebook, type AnatomyNote, type AnatomyPlayback } from "@/components/theory-workbench";
import { legacyNotebookCards, mergeNotebookCards, notebookSummary, type NotebookSnapshot as Snapshot } from "@/theory-notebook";
import { changeNotebook, flushNotebook, initializeNotebook, useNotebook } from "@/notebook-store";
import { createTheoryTaskGate } from "@/services/theory-session";
import "./theory-studio.css";

type Tuning = keyof typeof guitarTunings;
const npsColors = ["#2F6B48", "#3B72D2", "#7850C5", "#AD6106", "#C01D66", "#087D96", "#568511"];
const cagedColors = cagedShapeColors;
type CagedLetter = keyof typeof cagedColors;
const cagedLetters = Object.keys(cagedColors) as CagedLetter[];
function cagedLetter(positionId: string): CagedLetter | undefined {
  const name = positionId.split(":")[0];
  return cagedLetters.find((letter) => letter === name);
}

type Layer = "scale" | "caged" | "3nps" | "chord" | "identify";
type Panel = "none" | "drill" | "groove" | "ear" | "lessons" | "anatomy" | "deck" | "notebook";
type LabelMode = "degree" | "name" | "interval" | "finger";
const recentWorkbenchPanel: Record<"drill" | "theory", Panel | undefined> = { drill: undefined, theory: undefined };
export type FretboardSoloContext = { key: string; tuning: Tuning; minFret: number; maxFret: number };
const intervalLabels = ["纯一", "小二", "大二", "小三", "大三", "纯四", "增四", "纯五", "小六", "大六", "小七", "大七"];
const compactIntervalLabels = ["1", "♭2", "2", "♭3", "3", "4", "♯4", "5", "♭6", "6", "♭7", "7"];
const chordNames = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
function capoNumber(value: string | number | null | undefined) {
  const num = typeof value === "number" ? value : Number(value?.match(/\d+/)?.[0] ?? 0);
  return Number.isFinite(num) ? Math.min(12, Math.max(0, Math.trunc(num))) : 0;
}
type Shape = (number | null)[];
const fretNumbers = Array.from({ length: MAX_FRET + 1 }, (_, index) => index);
const fretMarkers = new Set([3, 5, 7, 9, 12, 15, 17]);
// Instrument-grade tapered fret widths (0 = compact open lane, 1..17 = realistic acoustic scale taper).
const fretWeights = [5.2, 9.6, 9.1, 8.6, 8.2, 7.8, 7.4, 7.0, 6.7, 6.4, 6.1, 5.8, 5.5, 5.3, 5.1, 4.9, 4.7, 4.5] as const;
const fretEdges: number[] = [0];
for (const weight of fretWeights) fretEdges.push(fretEdges[fretEdges.length - 1] + weight);
const totalFretWeight = fretEdges[fretEdges.length - 1];
const fretLeft = (fret: number) => fretEdges[Math.max(0, Math.min(MAX_FRET, fret))];
const fretRight = (fret: number) => fretEdges[Math.max(0, Math.min(MAX_FRET, fret)) + 1];
const fretCenter = (fret: number) => (fretLeft(fret) + fretRight(fret)) / 2;
const fretGridTemplate = `38px ${fretWeights.map((w) => `${w}fr`).join(" ")}`;

export function TheoryStudio({
  close,
  message,
  saveDrill,
  insertDrill,
  mode = "theory",
  initialPanel = "lessons",
  initialChord,
  initialTone = "steel",
  onToneChange,
  songGroove,
  insertGroove,
  canInsertGrooveInterlude,
  songContext,
  onOpenTuner,
  onSoloFromFretboard,
  deckBridge,
}: {
  close: () => void;
  message: Message;
  saveDrill: (score: Score) => void;
  insertDrill?: ComponentProps<typeof TheoryDrill>["insert"];
  mode?: "drill" | "theory";
  initialPanel?: Panel;
  initialChord?: string;
  initialTone?: GuitarTone;
  onToneChange?: (tone: GuitarTone) => void;
  songGroove?: ReturnType<typeof scoreGrooveProgression>;
  insertGroove?: ComponentProps<typeof TheoryGroove>["insert"];
  canInsertGrooveInterlude?: boolean;
  songContext?: { key?: string | null; capo?: string | number | null; fingeringKey?: boolean };
  onOpenTuner?: () => void;
  onSoloFromFretboard?: (context: FretboardSoloContext) => void;
  deckBridge?: DeckBridge;
}) {
  const [freeTuningId, setTuning] = useState<Tuning>("standard");
  const [freeRoot, setRoot] = useState(songGroove?.root ?? 0);
  const [freeScale, setScale] = useState<ScaleId>(songGroove?.minor ? "natural_minor" : "major");
  const [freeLayer, setLayer] = useState<Layer>("scale");
  const [freePosition, setPositionId] = useState("");
  const [labels, setLabels] = useState<LabelMode>("degree");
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
  useEffect(() => {
    const onResize = () => {
      const short = window.innerHeight <= 680;
      setIsShortViewport(short);
      if (!boardViewTouchedRef.current && short) {
        setCompact(true);
      }
      if (!boardControlsTouchedRef.current) {
        setBoardControlsOpen(!(mode === "drill" && short));
      }
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [mode]);
  const boardView: "full" | "compact" | "hidden" = boardCollapsed ? "hidden" : compact ? "compact" : "full";
  const selectBoardView = useCallback((next: "full" | "compact" | "hidden") => {
    boardViewTouchedRef.current = true;
    setBoardCollapsed(next === "hidden");
    if (next !== "hidden") setCompact(next === "compact");
  }, []);
  const [muted, setMuted] = useState(false);
  const [tone, setTone] = useState<GuitarTone>(initialTone);
  useEffect(() => { setTone(initialTone); }, [initialTone]);
  const [warmupRequest, requestWarmup] = useState(0);
  const notes = useNotebook((state) => state.cards);
  const notebookReady = useNotebook((state) => state.ready);
  const notebookLocked = useNotebook((state) => state.locked);
  const notebookSaveState = useNotebook((state) => state.saveState);
  const [noteId, setNoteId] = useState("");
  const note = notes.find((item) => item.id === noteId) ?? notes[0];
  const [animated, setAnimated] = useState<{ string: number; fret: number }>();
  const timers = useRef<number[]>([]);
  const pendingShape = useRef(0);
  const [wood, setWood] = useFretboardWood();
  const [selected, setSelected] = useState<{ string: number; fret: number; seq: number; stepKey?: string }>();
  const [freeChord, setChord] = useState(initialChord || "C");
  const [fetchedShapes, setShapes] = useState<Shape[]>([]);
  const [shapeKey, setShapeKey] = useState("");
  const [shapeIndex, setShapeIndex] = useState(0);
  const [customAnatomyShape, setCustomAnatomyShape] = useState<Shape | null>(null);
  const [picked, setPicked] = useState<Shape>(Array(6).fill(null));
  const [identified, setIdentified] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [panel, setPanel] = useState<Panel>(() =>
    initialChord ? "anatomy" : songGroove ? initialPanel : recentWorkbenchPanel[mode] ?? initialPanel,
  );
  const [grooveMounted, setGrooveMounted] = useState(panel === "groove");
  const [addedChord, setAddedChord] = useState<{ id: number; step: ProgressionStep }>();
  const [importedGrooveChords, setImportedGrooveChords] = useState<{ id: number; steps: ProgressionStep[] }>();
  const [jamTarget, setJamTarget] = useState<JamTargetPitchClasses | null>(null);
  const [lessonBoard, setLessonBoard] = useState<LessonSync | null>(null);
  const currentLesson = panel === "lessons" ? lessonBoard : null;
  const tuningId = currentLesson?.tuningId ?? freeTuningId;
  const capo = currentLesson?.capo ?? freeCapo;
  const root = currentLesson?.root ?? freeRoot;
  const scale = currentLesson?.scale ?? freeScale;
  const layer = currentLesson?.mode ?? freeLayer;
  const positionId = currentLesson?.position ?? freePosition;
  const chord = currentLesson?.chord ?? freeChord;
  const setBoardPosition = (position: string) => {
    if (currentLesson) setLessonBoard(current => current ? { ...current, position } : current);
    else setPositionId(position);
  };
  function preservePosition(nextRoot: number, nextScale: ScaleId, nextTuning: number[]) {
    if (!freePosition) return "";
    if (freeLayer === "caged") {
      const letter = cagedLetter(freePosition);
      return letter && cagedPositions(nextRoot, nextScale, nextTuning).some((item) => item.id.startsWith(`${letter}:`))
        ? letter
        : "";
    }
    if (freeLayer === "3nps") {
      return threeNotePositions(nextRoot, nextScale, nextTuning).some((item) => item.id === freePosition)
        ? freePosition
        : "";
    }
    return "";
  }
  const [earFretPick, setEarFretPick] = useState<{ pc: number; seq: number }>();
  const [hoveredCell, setHoveredCell] = useState<{ string: number; fret: number; midi: number } | null>(null);
  const [focusedFretCell, setFocusedFretCell] = useState<{ string: number; fret: number }>({ string: 5, fret: 0 });
  const fretboardGridRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const lastDragKey = useRef("");
  useEffect(() => {
    if (!initialChord) return;
    setChord(initialChord);
    setCustomAnatomyShape(null);
    setPanel("anatomy");
    setLayer("chord");
  }, [initialChord]);
  useEffect(() => {
    const endDrag = () => {
      draggingRef.current = false;
      lastDragKey.current = "";
    };
    window.addEventListener("pointerup", endDrag);
    window.addEventListener("pointercancel", endDrag);
    return () => {
      window.removeEventListener("pointerup", endDrag);
      window.removeEventListener("pointercancel", endDrag);
    };
  }, []);
  useEffect(() => { recentWorkbenchPanel[mode] = panel; }, [mode, panel]);
  useEffect(() => {
    if (panel === "lessons" && !boardViewTouchedRef.current && window.innerHeight <= 780) {
      setCompact(true);
    }
  }, [panel]);
  useEffect(() => { if (panel === "anatomy") setLayer((current) => current === "identify" ? current : "chord"); }, [panel]);
  const drillRecords = useDrillProgress((state) => state.sessions);
  const oldDrillRecords = useDrillProgress((state) => state.legacy);
  const drillReady = useDrillProgress((state) => state.ready);
  useEffect(() => {
    if (mode === "drill") void initializeDrillProgress().catch(() => undefined);
  }, [mode]);
  const dailySummary = useMemo(() => drillStats(drillRecords, "", new Date(), oldDrillRecords), [drillRecords, oldDrillRecords]);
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
  const preFocusBoardCollapsed = useRef<boolean | null>(null);
  const showDrillStep = useCallback((
    step: DrillStep | null,
    next?: DrillStep | null,
    meta?: { preRoll?: boolean; highSpeed?: boolean },
  ) => {
    setDrillStep(step);
    setDrillNext(next ?? null);
    setDrillPreRoll(Boolean(meta?.preRoll));
    setDrillHighSpeed(Boolean(meta?.highSpeed));
    if (step || next) {
      setDrillPreviewStep(null);
      setDrillPreviewNext(null);
    }
  }, []);
  const showDrillPreview = useCallback((step: DrillStep | null, next?: DrillStep | null) => {
    setDrillPreviewStep(step);
    setDrillPreviewNext(next ?? null);
  }, []);
  const [grooveShape, setGrooveShape] = useState<Shape | null>(null);
  const audio = useRef<AudioContext | null>(null);
  const tuning = useMemo(() => guitarTunings[tuningId].midi.map((open) => open + capo), [tuningId, capo]);
  const { androidPractice } = usePlatform();
  const sizeClass = useAndroidLayout();
  const compactAndroid = sizeClass === "phone" || sizeClass === "short";
  const mobileFretControls = compactAndroid || sizeClass === "medium";
  const [boardToolsOpen, setBoardToolsOpen] = useState(false);
  const landscapeLearning = useAndroidLearningSplit();
  const [boardSettingsOpen, setBoardSettingsOpen] = useState(false);
  const drillFocusActive = panel === "drill" && drillFocused;
  const effectiveCompact = compact || drillFocusActive;
  const boardIsCollapsed = !landscapeLearning && boardCollapsed;
  const [androidBoardChoice, setAndroidBoardChoice] = useState<"auto" | "all" | number>("auto");
  const [androidDrillBoard, setAndroidDrillBoard] = useState<boolean>();
  const showAndroidBoard = mode !== "drill" || (androidDrillBoard ?? !!drillStep);
  const boardCollapsedRef = useRef(boardCollapsed);
  boardCollapsedRef.current = boardCollapsed;
  const drillFocusedRef = useRef(false);
  const handleDrillFocusChange = useCallback((focused: boolean) => {
    if (drillFocusedRef.current === focused) return;
    drillFocusedRef.current = focused;
    setDrillFocused(focused);
    if (focused) {
      preFocusBoardCollapsed.current = boardCollapsedRef.current;
    } else if (preFocusBoardCollapsed.current !== null) {
      const restore = preFocusBoardCollapsed.current;
      preFocusBoardCollapsed.current = null;
      setBoardCollapsed(restore);
    }
  }, []);
  const toggleFocusBoard = useCallback(() => {
    if (compactAndroid) setAndroidDrillBoard((current) => !(current ?? !!drillStep));
    else setBoardCollapsed((current) => !current);
  }, [compactAndroid, drillStep]);
  const stageRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!compactAndroid) return;
    const viewport = stageRef.current?.closest("main");
    if (viewport) viewport.scrollTop = 0;
    if (window.scrollY !== 0) window.scrollTo(0, 0);
  }, [mode, compactAndroid, landscapeLearning]);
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
  const boardLayer = drillLock === "off" ? "scale"
    : drillLock === "caged-all" ? "caged"
    : panel === "deck" && (layer === "chord" || layer === "identify") ? "scale" : layer;
  const boardPositionId = drillLock !== "none" ? "" : positionId;
  const positions = boardLayer === "caged" ? cagedPositions(boardRoot, boardScale, tuning)
    : boardLayer === "3nps" ? threeNotePositions(boardRoot, boardScale, tuning) : [];
  const active = positions.find((position) => position.id === boardPositionId) ?? (boardPositionId ? positions.find((position) => position.id.startsWith(boardPositionId + ":")) : undefined);
  const cagedFocus = boardLayer === "caged" ? cagedLetter(boardPositionId) : undefined;
  const cagedControl = boardLayer === "caged" ? cagedFocus ?? "all" : "off";
  const focusedCoordinate = boardLayer === "caged" ? !!cagedFocus : boardLayer === "3nps" && !!active;
  const focusFrets = focusedCoordinate && active
    ? (boardLayer === "caged" ? (active.bands ?? cagedPositionBands(active.id))?.flat() ?? active.frets.flat() : active.frets.flat())
    : activeDrillSpotlight?.kind === "window" ? [activeDrillSpotlight.minFret, activeDrillSpotlight.maxFret] : undefined;
  const queryKey = `${chord}:${tuning.join(",")}`;
  const shapes = shapeKey === queryKey ? fetchedShapes : [];
  const lessonShape = currentLesson?.chord ? currentLesson.frets ?? shapes[0] : undefined;
  const activeShape = grooveShape ?? (
    boardLayer === "chord"
      ? (currentLesson ? lessonShape : panel === "anatomy" && customAnatomyShape ? customAnatomyShape : shapes[shapeIndex])
      : boardLayer === "identify" ? picked : undefined
  );
  const lessonChordPitches = currentLesson?.showChordTones && lessonShape
    ? new Set(lessonShape.flatMap((fret, string) => fret === null ? [] : [pitchClass(tuning[string] + fret)])) : undefined;
  const activeLessonFocus = currentLesson?.focus;
  const lessonFretRange = activeLessonFocus?.minFret !== undefined || activeLessonFocus?.maxFret !== undefined
    ? [activeLessonFocus.minFret ?? 0, activeLessonFocus.maxFret ?? MAX_FRET] : undefined;
  const usesOpenStrings = compactAndroid && androidBoardChoice === "auto" && lessonFretRange?.[0] === 0 && lessonFretRange?.[1] === 0;
  const drillFocusFrets = panel === "drill" ? drillPreferredFrets(focusFrets, drillStep, drillNext) : undefined;
  const lessonWindow = currentLesson ? lessonQuizWindow(currentLesson.quiz, tuning, lessonFretRange ?? focusFrets ?? activeShapeFrets(lessonShape)) : undefined;
  const boardFocusFrets = currentLesson ? lessonWindow : drillFocusFrets ?? focusFrets;
  const anatomyWindowShape = boardLayer === "identify"
    ? activeShapeFrets(picked)
    : activeShapeFrets(panel === "anatomy" ? (customAnatomyShape ?? shapes[shapeIndex]) : grooveShape);
  const [firstFret, lastFret] = mobileFretControls
    ? androidLearningFretWindow(androidBoardChoice, boardFocusFrets, anatomyWindowShape, MAX_FRET)
    : androidFretWindow(androidPractice ? boardFocusFrets : undefined, MAX_FRET);
  const fittedFrets = androidPractice ? fretNumbers.slice(firstFret, lastFret + 1) : fretNumbers;
  const activeFretCell = {
    string: Math.max(0, Math.min(5, focusedFretCell.string)),
    fret: fittedFrets.includes(focusedFretCell.fret) ? focusedFretCell.fret : (fittedFrets[0] ?? 0),
  };
  const fittedFocus = androidPractice && (firstFret > 0 || lastFret < MAX_FRET);
  const selectFretWindow = mobileFretControls && !fittedFocus && !currentLesson?.quiz
    && boardLayer !== "identify" && panel !== "deck" && panel !== "ear";
  const xStart = androidPractice ? fretLeft(firstFret) : 0;
  const xWidth = androidPractice ? fretRight(lastFret) - xStart : totalFretWeight;
  const boardViewBox = [xStart, 0, xWidth, 60].join(" ");
  const fittedGrid = androidPractice
    ? "32px " + fittedFrets.map(fret => "minmax(0, " + fretWeights[fret] + "fr)").join(" ")
    : fretGridTemplate;
  const coordinateOutlines = ["caged", "3nps"].includes(boardLayer) ? positions.flatMap((position) => {
    const letter = cagedLetter(position.id);
    const isNps = boardLayer === "3nps";
    const exactCaged = !isNps && boardPositionId.includes(":") && active;
    if (isNps ? (active && position.id !== active.id)
      : exactCaged ? position.id !== active.id
      : (!letter || (cagedFocus && letter !== cagedFocus))) return [];
    if (fittedFocus && active?.id !== position.id && (active || !currentLesson)) return [];
    const bands = isNps ? position.frets.map((frets) => [frets[0], frets[frets.length - 1]] as const) : (position.bands ?? cagedPositionBands(position.id));
    if (!bands) return [];
    if (!bands.some(([low, high]) => high >= firstFret && low <= lastFret)) return [];
    const topDown = [...bands].reverse();
    const rightEdge = topDown.flatMap(([, last], row) => [[fretRight(last) - 0.35, row * 10 + 0.5], [fretRight(last) - 0.35, row * 10 + 9.5]]);
    const leftEdge = topDown.flatMap(([first], row) => [[fretLeft(first) + 0.35, row * 10 + 0.5], [fretLeft(first) + 0.35, row * 10 + 9.5]]).reverse();
    const low = Math.min(...bands.map(([first]) => first)), high = Math.max(...bands.map(([, last]) => last));
    const marker = isNps ? `${Number(position.id) + 1} 把` : `${letter} 形`;
    const color = isNps ? npsColors[Number(position.id)] : cagedColors[letter!];
    const label = isNps ? `第 ${Number(position.id) + 1} 把 · ${position.label}` : position.label;
    const chainState = activeChainShape && !isNps ? (letter === activeChainShape ? "active" : "dim") : undefined;
    return [{ position, marker, label, color, chainState, path: [...rightEdge, ...leftEdge].map((pair) => pair.join(",")).join(" "),
      center: Math.max(4, Math.min(96, (((fretLeft(low) + fretRight(high)) / 2 - xStart) / xWidth) * 100)) }];
  }) : [];
  const drillWindowOutline = useMemo(() => {
    if (activeDrillSpotlight?.kind !== "window") return null;
    if (activeDrillSpotlight.maxFret < firstFret || activeDrillSpotlight.minFret > lastFret) return null;
    const low = Math.max(firstFret, activeDrillSpotlight.minFret);
    const high = Math.min(lastFret, activeDrillSpotlight.maxFret);
    const x1 = fretLeft(low) + 0.35;
    const x2 = fretRight(high) - 0.35;
    const keySuffix = liveDrillKey !== undefined
      ? ` · ${pitchNames[liveDrillKey]} 调${displayDrillStep?.nextKey !== undefined ? ` → ${pitchNames[displayDrillStep.nextKey]}` : ""}`
      : "";
    return {
      x: x1,
      w: Math.max(1, x2 - x1),
      label: activeDrillSpotlight.label + keySuffix,
      center: Math.max(4, Math.min(96, (((x1 + x2) / 2 - xStart) / xWidth) * 100)),
    };
  }, [activeDrillSpotlight, displayDrillStep?.nextKey, firstFret, lastFret, liveDrillKey, xStart, xWidth]);
  const practiceFrets = panel === "drill" ? active?.frets.flat() : undefined;
  const practiceLow = practiceFrets?.length ? Math.min(...practiceFrets) : undefined;
  const practiceHigh = practiceFrets?.length ? Math.max(...practiceFrets) : undefined;
  const practiceBounds = useMemo<DrillPositionBounds | undefined>(() => practiceLow === undefined || practiceHigh === undefined
    ? undefined : [practiceLow, practiceHigh], [practiceLow, practiceHigh]);
  const allowed = scalePitches(effectiveBoardRoot, boardScale);
  const activeJam = panel === "groove" ? jamTarget : null;
  const fingerPosition = useMemo(() => {
    if (active) return active;
    if (activeChainShape) return positions.find((p) => p.id.startsWith(`${activeChainShape}:`));
    if (panel === "drill" && (boardLayer === "3nps" || boardLayer === "caged")) return positions[0];
    return undefined;
  }, [active, activeChainShape, boardLayer, panel, positions]);
  const fingerAnchorFret = useMemo(() => {
    if (activeDrillSpotlight?.kind === "window") return Math.max(1, activeDrillSpotlight.minFret);
    if (fingerPosition) {
      const nonOpen = fingerPosition.frets.flat().filter((f) => f > 0);
      if (nonOpen.length) return Math.min(...nonOpen);
    }
    return undefined;
  }, [activeDrillSpotlight, fingerPosition]);
  const drillTrajectories = useMemo(() => {
    if (panel !== "drill" || !showTrajectory || (drillHighSpeed && !isDrillPreviewing)) return [];
    if (!displayDrillStep?.notes.length || !displayDrillNext?.notes.length) return [];
    const curNotes = displayDrillStep.notes;
    const nxtNotes = displayDrillNext.notes;
    const count = Math.min(curNotes.length, nxtNotes.length);
    const paths: { key: string; d: string; kind: "move" | "slide" | "legato" }[] = [];
    for (let i = 0; i < count; i++) {
      const cur = curNotes[i];
      const nxt = nxtNotes[i];
      if (!cur || !nxt || (cur.string === nxt.string && cur.fret === nxt.fret)) continue;
      const x1 = fretCenter(cur.fret);
      const y1 = (5 - cur.string) * 10 + 5;
      const x2 = fretCenter(nxt.fret);
      const y2 = (5 - nxt.string) * 10 + 5;
      const sameString = cur.string === nxt.string;
      const link = displayDrillStep.link ?? (displayDrillStep.slide ? "Slide" : undefined);
      const kind: "move" | "slide" | "legato" = sameString && link === "Slide" ? "slide"
        : sameString && (link === "HammerOn" || link === "PullOff") ? "legato"
        : "move";
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2 - (sameString ? (kind === "move" ? 4.6 : 4.2) : 2.5);
      paths.push({
        key: `${cur.string}:${cur.fret}->${nxt.string}:${nxt.fret}:${i}`,
        d: `M ${x1} ${y1} Q ${mx} ${my} ${x2} ${y2}`,
        kind,
      });
    }
    return paths;
  }, [panel, showTrajectory, drillHighSpeed, isDrillPreviewing, displayDrillStep, displayDrillNext]);
  const lessonSpotlightRect = useMemo(() => {
    if (!activeLessonFocus) return null;
    const hasFrets = activeLessonFocus.minFret !== undefined || activeLessonFocus.maxFret !== undefined;
    const hasStrings = Boolean(activeLessonFocus.strings?.length);
    if (!hasFrets && !hasStrings) return null;
    const minF = Math.max(0, activeLessonFocus.minFret ?? 0);
    const maxF = Math.min(MAX_FRET, activeLessonFocus.maxFret ?? MAX_FRET);
    const rows = hasStrings
      ? activeLessonFocus.strings!.map((s) => 5 - s)
      : [0, 5];
    const minRow = Math.max(0, Math.min(...rows));
    const maxRow = Math.min(5, Math.max(...rows));
    const x = fretLeft(minF) + 0.3;
    const w = Math.max(1, fretRight(maxF) - fretLeft(minF) - 0.6);
    const y = minRow * 10 + 0.6;
    const h = (maxRow - minRow + 1) * 10 - 1.2;
    return { x, y, w, h };
  }, [activeLessonFocus]);

  const auditionRun = useRef(0);
  function cancelAudition() {
    auditionRun.current += 1;
    timers.current.forEach((timer) => window.clearTimeout(timer));
    timers.current = [];
    setAnimated(undefined);
    void invoke("stop_theory_audition").catch(() => undefined);
    const context = audio.current;
    audio.current = null;
    if (context) void context.close().catch(() => {});
  }

  const loadNotebook = useCallback(async () => {
    try { await initializeNotebook(); return true; }
    catch (error) { message("无法读取乐理收集本：" + String(error), true); return false; }
  }, [message]);

  const saveNotebookNow = useCallback(() => {
    void flushNotebook().catch((error) => message("收集本尚未保存：" + String(error), true));
  }, [message]);

  useEffect(() => {
    if (panel !== "notebook") return;
    void loadNotebook();
    return saveNotebookNow;
  }, [loadNotebook, panel, saveNotebookNow]);

  const getSnapshot = (): Snapshot => ({ tuningId, root, scale, layer, positionId, capo, labels, chord, picked, shapeIndex, capsules });

  async function importOldNotes(file: File) {
    if (notesImport.current) return;
    if (file.size > 128 * 1024 * 1024) { message("旧版备份超过 128 MiB。", true); return; }
    notesImport.current = true;
    setImportingNotes(true);
    try {
      const raw = await invokeBinary<unknown[]>("read_legacy_theory_notes", new Uint8Array(await file.arrayBuffer()));
      const incoming = await legacyNotebookCards(raw);
      const { added, merged, skipped } = mergeNotebookCards(useNotebook.getState().cards, incoming);
      if (!incoming.length) { message("这份备份里没有收集本卡片。"); return; }
      if (added.length && !changeNotebook(() => merged, message)) return;
      if (added.length) { await flushNotebook(); setNoteId(added[0].id); }
      message(`旧版收集本：导入 ${added.length} 张，跳过 ${skipped} 张已有卡片。`);
    } catch (error) { message("无法导入旧版收集本：" + String(error), true); }
    finally { notesImport.current = false; setImportingNotes(false); }
  }

  async function captureNote() {
    const snapshot = getSnapshot();
    const summary = notebookSummary(snapshot);
    const id = crypto.randomUUID();
    if (!await loadNotebook()) return;
    if (changeNotebook((cards) => [{ id, title: pitchNames[root] + " " + scales[scale].label,
      tag: layer === "chord" || layer === "identify" ? "和弦" : layer === "caged" ? "CAGED" : "音阶", body: "", summary, snapshot }, ...cards], message)) {
      setNoteId(id);
      setPanel("notebook");
    }
  }

  function restoreNote(saved: Snapshot) {
    setDrillStep(null);
    setDrillNext(null);
    setGrooveShape(null);
    setRoot(saved.root);
    setScale(saved.scale);
    setCapo(saved.capo);
    setCapsules(saved.capsules ?? false);
    setLabels(saved.labels);
    setTuning(saved.tuningId);
    setLayer(saved.layer);
    setPositionId(saved.positionId);
    setChord(saved.chord);
    setPicked(saved.picked);
    if (layer === saved.layer && chord === saved.chord && tuningId === saved.tuningId && capo === saved.capo) {
      setShapeIndex(Math.min(saved.shapeIndex, Math.max(0, shapes.length - 1)));
    } else {
      pendingShape.current = saved.shapeIndex;
    }
  }

  function syncScore() {
    if (!songContext?.key) return;
    const parsed = parseKeyName(songContext.key);
    const nextCapo = capoNumber(songContext.capo);
    const concertRoot = pitchClass(parsed.root + (songContext.fingeringKey ? nextCapo : 0));
    const nextScale = parsed.minor !== scales[scale].minor ? (parsed.minor ? "natural_minor" : "major") : scale;
    const nextTuning = guitarTunings[tuningId].midi.map((open) => open + nextCapo);
    setRoot(concertRoot);
    if (nextScale !== scale) setScale(nextScale);
    setCapo(nextCapo);
    setPositionId(preservePosition(concertRoot, nextScale, nextTuning));
    setGrooveShape(null);
    if (panel === "anatomy") { setChord(chordNames[concertRoot] + (parsed.minor ? "m" : "")); setLayer("chord"); }
    else if (layer === "chord" || layer === "identify") setLayer("scale");
    message("已同步当前曲谱调性与变调夹。");
  }

  const selectPanel = (target: Panel) => {
    cancelAudition();
    setDrillStep(null);
    setDrillNext(null);
    setDrillPreRoll(false);
    setDrillHighSpeed(false);
    setDrillPreviewStep(null);
    setDrillPreviewNext(null);
    setGrooveShape(null);
    setCustomAnatomyShape(null);
    if (target !== "lessons") setLessonBoard(null);
    if (target !== "groove") setJamTarget(null);
    if (target !== "ear") requestWarmup(0);
    if (target === "groove") setGrooveMounted(true);
    if (target === "anatomy" && panel !== "anatomy") setLayer("chord");
    else if (target !== "anatomy" && layer === "identify") setLayer("scale");
    setPanel(target);
  };

  function addAnatomyChord(name: string, frets: Shape) {
    const step: ProgressionStep = { chord: name, roman: chordDegreeName(name, chordNames[root] + (scales[scale].minor ? "m" : "")), beats: 4,
      voicing: { frets: [...frets], tuning: [...tuning] } };
    setAddedChord((previous) => ({ id: (previous?.id ?? 0) + 1, step }));
    selectPanel("groove");
    message(`已将 ${name} 的当前把位追加到和弦进行。`);
  }

  function auditionAnatomy(points: AnatomyNote[], style: AnatomyPlayback) {
    cancelAudition();
    void audition(points.map(({ string, fret }) => tuning[string] + fret), style === "strum" ? .018 : style === "arpeggio" ? .16 : 0, points);
  }

  const syncFromLesson = useCallback((sync: LessonSync) => { setLessonBoard(sync); }, []);
  const requestedChord = currentLesson ? currentLesson.chord : layer === "chord" ? chord : undefined;
  const pinnedLessonShape = currentLesson?.frets;

  const chordShapesGate = useMemo(() => createTheoryTaskGate(), []);
  const chordIdentifyGate = useMemo(() => createTheoryTaskGate(), []);

  useEffect(() => {
    if (!requestedChord || pinnedLessonShape) {
      chordShapesGate.invalidate();
      setLoading(false);
      return;
    }
    setShapes([]);
    setShapeIndex(0);
    setLoading(true);
    const timer = window.setTimeout(() => {
      void chordShapesGate.run(() => invoke<Shape[]>("theory_chord_shapes", { name: requestedChord, tuning }))
        .then((res) => {
          if (res.stale) return;
          if (res.ok) {
            setShapes(res.value);
            setShapeKey(queryKey);
            setShapeIndex(Math.min(pendingShape.current, Math.max(0, res.value.length - 1)));
            pendingShape.current = 0;
          } else {
            setShapes([]);
            setShapeKey(queryKey);
            message(String(res.error), true);
          }
          setLoading(false);
        });
    }, 140);
    return () => {
      chordShapesGate.invalidate();
      window.clearTimeout(timer);
    };
  }, [requestedChord, pinnedLessonShape, queryKey, tuning, message, chordShapesGate]);

  useEffect(() => {
    if (layer !== "identify") {
      chordIdentifyGate.invalidate();
      return;
    }
    setIdentified([]);
    const notes = picked.flatMap((fret, string) => fret === null ? [] : [tuning[string] + fret]);
    void chordIdentifyGate.run(() => invoke<string[]>("theory_identify_chord", { notes }))
      .then((res) => {
        if (res.stale) return;
        if (res.ok) setIdentified(res.value);
        else message(String(res.error), true);
      });
    return () => { chordIdentifyGate.invalidate(); };
  }, [layer, picked, tuning, message, chordIdentifyGate]);

  useEffect(() => () => {
    timers.current.forEach((timer) => window.clearTimeout(timer));
    void invoke("stop_theory_audition").catch(() => undefined);
    const context = audio.current;
    audio.current = null;
    if (context) void context.close().catch(() => {});
  }, []);

  async function audition(midi: number[], interval = 0.23, points: { string: number; fret: number }[] = []) {
    if (!midi.length || muted) return;
    const runId = ++auditionRun.current;
    const intervalMs = Math.max(0, Math.round(interval * 1000));
    const scheduleVisuals = () => {
      if (!points.length || auditionRun.current !== runId) return;
      points.forEach((point, index) => {
        timers.current.push(window.setTimeout(() => {
          if (auditionRun.current === runId) setAnimated(point);
        }, (0.015 + index * interval) * 1000));
      });
      timers.current.push(window.setTimeout(() => {
        if (auditionRun.current === runId) setAnimated(undefined);
      }, (midi.length * interval + 0.18) * 1000));
    };
    try {
      await invoke("audition_theory_notes", { midis: midi.map((n) => Math.max(24, Math.min(108, Math.round(n)))), intervalMs, tone });
      scheduleVisuals();
      return;
    } catch {
      // Fallback to Web Audio when running in browser preview without Tauri backend.
    }
    try {
      const context = audio.current ?? new AudioContext();
      audio.current = context;
      await context.resume();
      if (audio.current !== context || auditionRun.current !== runId) return;
      scheduleVisuals();
      const wave: OscillatorType = tone === "nylon" ? "sine" : tone === "overdrive" ? "sawtooth" : "triangle";
      const auditionGain = readPracticeGain("audition");
      if (auditionGain <= 0) return;
      midi.forEach((note, index) => {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        const time = context.currentTime + 0.015 + index * interval;
        oscillator.type = wave;
        oscillator.frequency.value = midiFrequency(note, 440);
        gain.gain.setValueAtTime(0.001, time);
        gain.gain.exponentialRampToValueAtTime(Math.max(0.002, (wave === "sawtooth" ? 0.085 : 0.15) * auditionGain), time + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.001, time + 0.32);
        oscillator.connect(gain).connect(webAudioOutput(context));
        oscillator.start(time);
        oscillator.stop(time + 0.33);
      });
    } catch (error) {
      message(`指板试听失败：${String(error)}`, true);
    }
  }

  function playShape(scaleOnly = false) {
    const shape = scaleOnly ? undefined : activeShape;
    const focus = activeLessonFocus;
    const hasLessonFocus = Boolean(
      focus && (focus.strings?.length || focus.minFret !== undefined || focus.maxFret !== undefined),
    );
    const inFocus = (string: number, fret: number) => {
      if (!hasLessonFocus || !focus) return true;
      if (focus.strings?.length && !focus.strings.includes(string)) return false;
      if (focus.minFret !== undefined && fret < focus.minFret) return false;
      if (focus.maxFret !== undefined && fret > focus.maxFret) return false;
      return true;
    };
    const candidates = tuning.flatMap((open, string) => fretNumbers.flatMap((fret) => {
      const midi = open + fret;
      if (!shape && !inFocus(string, fret)) return [];
      const visible = shape ? shape[string] === fret
        : active ? active.frets[string].includes(fret) : allowed.has(pitchClass(midi));
      return visible ? [{ midi, string, fret }] : [];
    })).sort((a, b) => a.midi - b.midi || a.string - b.string);
    const playFullPosition = Boolean(!shape && active);
    const first = shape || hasLessonFocus || playFullPosition
      ? candidates[0]?.midi
      : candidates.find((candidate) => pitchClass(candidate.midi) === boardRoot)?.midi ?? candidates[0]?.midi;
    if (first === undefined) return;
    const sequence = candidates.filter((candidate, i) =>
      (i === 0 || candidates[i - 1].midi !== candidate.midi) &&
      (shape || hasLessonFocus || playFullPosition || (candidate.midi >= first && candidate.midi <= first + 12)),
    );
    setBoardCollapsed(false);
    cancelAudition();
    void audition(sequence.map((point) => point.midi), hasLessonFocus && sequence.length <= 8 ? 0.32 : 0.23, sequence);
  }

  function playTriad() {
    if (currentLesson?.chord && !lessonShape) {
      message("指法尚未准备好，请稍后再试听。", true);
      return;
    }
    const points = (lessonShape ?? activeShape)?.flatMap((fret, string) => fret === null ? [] : [{ fret, string }]);
    if (points?.length) { void audition(points.map((point) => tuning[point.string] + point.fret), .035, points); return; }
    void audition([0, scales[boardScale].minor ? 3 : 4, 7].map((step) => 48 + boardRoot + step), .035);
  }

  // The lesson currently supplies standard-tuning shapes. Use the existing
  // native grouped playback; a cadence is not one strum of flattened notes.
  function playLessonProgression(progression: LessonProgression) {
    if (!currentLesson || muted) return;
    if (currentLesson.tuningId !== "standard") {
      message("这段进行只提供标准调弦按法。", true);
      return;
    }
    cancelAudition();
    void invoke("audition_score_progression", { frets: progression.frets, capo: String(capo), tone, bpm: 100 })
      .catch(error => message("和弦进行试听失败：" + String(error), true));
  }
  useEffect(() => {
    if (currentLesson) cancelAudition();
  }, [currentLesson?.stepKey, currentLesson?.chord, pinnedLessonShape]);

  const workbenchId = useId();
  const tabs = mode === "drill"
    ? [
      { id: "drill", label: `指板练功房 (${drillPresets.length})`, icon: Zap },
      { id: "ear", label: "六阶练耳训练", icon: AudioLines },
    ] as const
    : [
      { id: "lessons", label: "28 节乐理课", icon: BookOpen },
      { id: "groove", label: "进行与律动", icon: ListMusic },
      { id: "anatomy", label: "和弦解剖", icon: Grid2X2 },
      { id: "deck", label: "真歌扒谱定调", icon: Headphones },
      { id: "notebook", label: "收集本", icon: Bookmark },
    ] as const;

  const boardAdvancedSettings = (
    <div className="grid gap-3 text-xs">
      <div className="grid gap-1.5">
        <span className="font-medium text-muted-foreground">木色与试听音色</span>
        <div className="flex flex-wrap items-center gap-2">
          <StudioPills<FretboardWood> value={wood} onChange={setWood} label="指板木色" options={[["ebony", "乌木"], ["rosewood", "玫瑰木"], ["maple", "枫木"]]} />
          <StudioSelect label="指板试听音色" value={tone}
            options={guitarTones.map(({ value, label }) => [value, label])}
            onChange={(value) => {
              const next = value as GuitarTone;
              setTone(next);
              onToneChange?.(next);
            }} />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <label className="grid gap-1 text-muted-foreground">调弦
          <StudioSelect label="指板调弦" value={tuningId} disabled={!!currentLesson} onChange={(value) => {
            const nextTuningId = value as Tuning;
            const nextTuning = guitarTunings[nextTuningId].midi.map((open) => open + freeCapo);
            setTuning(nextTuningId); setPositionId(preservePosition(freeRoot, freeScale, nextTuning)); setSelected(undefined);
          }} options={Object.entries(guitarTunings).map(([id, value]) => [id, value.label])} />
        </label>
        <label className="grid gap-1 text-muted-foreground">变调夹 (Capo)
          <StudioSelect label="指板变调夹" value={capo} disabled={!!currentLesson}
            onChange={(value) => {
              const nextCapo = Number(value);
              const nextTuning = guitarTunings[freeTuningId].midi.map((open) => open + nextCapo);
              setCapo(nextCapo); setPositionId(preservePosition(freeRoot, freeScale, nextTuning));
            }}
            options={Array.from({ length: 13 }, (_, index) => [index, index === 0 ? "不夹" : index + " 品"] as const)} />
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2">
        {layer === "caged" && (
          <Button type="button" size="xs" variant={capsules ? "secondary" : "outline"}
            aria-pressed={capsules} onClick={() => setCapsules(!capsules)}>双音胶囊</Button>
        )}
        {mode === "drill" && (
          <Button type="button" size="xs" variant={showTrajectory ? "secondary" : "outline"}
            aria-pressed={showTrajectory} onClick={() => setShowTrajectory(!showTrajectory)}
            title="播放或悬停六线谱时，在指板上显示音符移动/滑音轨迹线">轨迹线</Button>
        )}
        <Button type="button" size="xs" variant="outline" disabled={!songContext?.key || !!currentLesson} onClick={syncScore}>
          <RefreshCw className="size-3.5" aria-hidden="true" />同步曲谱调号
        </Button>
        <Button type="button" size="xs" variant={muted ? "secondary" : "outline"} aria-pressed={muted}
          onClick={() => { cancelAudition(); setMuted(!muted); }}
          aria-label="指板静音" title={muted ? "取消静音" : "静音"}>
          {muted ? <VolumeX className="size-3.5" aria-hidden="true" /> : <Volume2 className="size-3.5" aria-hidden="true" />}
          {muted ? "取消静音" : "静音"}
        </Button>
      </div>
    </div>
  );

  void close;
  const boardCommands = (
    <div className="fretboard-commands" hidden={compactAndroid && !landscapeLearning && !boardToolsOpen} aria-label="指板工具">
      <div className="fretboard-command-group" role="group" aria-label="试听">
        <Button type="button" size="sm" variant="secondary" className="fretboard-audition" hidden={compactAndroid} onClick={() => playShape()}>
          <Play aria-hidden="true" />播指型
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={playTriad}><AudioLines aria-hidden="true" />听和弦</Button>
      </div>
      <div className="fretboard-command-group" role="group" aria-label="指板视图与设置">
        {!compactAndroid && !boardIsCollapsed && (isShortViewport || mode === "drill") && (
          <Button
            type="button"
            size="sm"
            variant={boardControlsOpen ? "secondary" : "outline"}
            aria-expanded={boardControlsOpen}
            aria-controls={`${workbenchId}-board-controls`}
            title={boardControlsOpen ? "收起调号、音阶与把位参数条" : "展开调号、音阶与把位参数条"}
            onClick={() => {
              boardControlsTouchedRef.current = true;
              setBoardControlsOpen((open) => !open);
            }}
          >
            <span>调号/把位</span>
            <ChevronDown className={`size-3.5 transition-transform ${boardControlsOpen ? "rotate-180" : ""}`} aria-hidden="true" />
          </Button>
        )}
        {!compactAndroid ? (
          <Popover>
            <PopoverTrigger asChild>
              <Button type="button" size="sm" variant="outline" aria-label="指板设置">
                <SlidersHorizontal className="size-3.5" aria-hidden="true" />设置
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" sideOffset={6} collisionPadding={10}
              className="w-[min(310px,calc(100vw-20px))] rounded-xl border-border bg-card p-3.5 text-card-foreground shadow-lg">
              {boardAdvancedSettings}
            </PopoverContent>
          </Popover>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5">
            <StudioPills<FretboardWood> value={wood} onChange={setWood} label="指板木色" options={[["ebony", "乌木"], ["rosewood", "玫瑰木"], ["maple", "枫木"]]} />
            {landscapeLearning ? <StudioSelect label="指板试听音色" value={tone}
              options={guitarTones.map(({ value, label }) => [value, label])} onChange={(value) => {
                const next = value as GuitarTone; setTone(next); onToneChange?.(next);
              }} /> : <Select value={tone} onValueChange={(value) => {
              const next = value as GuitarTone;
              setTone(next);
              onToneChange?.(next);
            }}>
              <SelectTrigger size="sm" className="fretboard-tone-trigger" aria-label="指板试听音色">
                <Guitar aria-hidden="true" /><SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" sideOffset={6} collisionPadding={10} className="studio-control-menu">
                {guitarTones.map(({ value, label }) => (
                  <SelectItem key={value} value={value}>{label}</SelectItem>
                ))}
              </SelectContent>
            </Select>}
            <Button type="button" size="sm" variant="ghost" disabled={!songContext?.key || !!currentLesson} onClick={syncScore}><RefreshCw aria-hidden="true" />同步曲谱</Button>
          </div>
        )}
        {!landscapeLearning && (
          <ToggleGroup
            type="single"
            size="sm"
            className="studio-segmented"
            aria-label="指板高度视图"
            value={boardView}
            onValueChange={(value) => {
              if (value === "full" || value === "compact" || value === "hidden") {
                selectBoardView(value);
              }
            }}
          >
            <ToggleGroupItem value="full" title="显示完整高度指板">完整</ToggleGroupItem>
            <ToggleGroupItem value="compact" title="紧凑指板高度，留出更多下方内容空间">紧凑</ToggleGroupItem>
            <ToggleGroupItem value="hidden" title="隐藏指板，专注下方课程或练功区">隐藏</ToggleGroupItem>
          </ToggleGroup>
        )}
        {(muted || compactAndroid) && (
          <Toggle type="button" size="sm" pressed={muted} onPressedChange={(value) => { cancelAudition(); setMuted(value); }}
            aria-label={muted ? "取消静音" : "指板静音"} title={muted ? "取消静音" : "静音"}>
            {muted ? <VolumeX aria-hidden="true" /> : <Volume2 aria-hidden="true" />}{muted ? "静音中" : "静音"}
          </Toggle>
        )}
      </div>
    </div>
  );
  const boardControls = (
<div className="theory-controls border-t border-border/80 pt-1.5">
          {boardKey ? <span className="text-xs text-muted-foreground">指板跟随真歌选调</span> : <>
          <label>调号 <StudioSelect label="指板调号" value={root} disabled={!!currentLesson}
            options={pitchNames.map((name, index) => [index, name])}
            onChange={(value) => {
              const nextRoot = Number(value);
              setRoot(nextRoot); setPositionId(preservePosition(nextRoot, freeScale, tuning));
            }} /></label>
          <StudioSelect label="音阶" value={scale} disabled={!!currentLesson}
            options={Object.entries(scales).map(([id, value]) => [id, value.label])}
            onChange={(value) => {
              const nextScale = value as ScaleId;
              setScale(nextScale); setPositionId(preservePosition(freeRoot, nextScale, tuning));
            }} /></>}
          <StudioPills<LabelMode> label="指板标注" value={labels} onChange={setLabels} options={[["degree", "音级"], ["name", "音名"], ["interval", "音程"], ["finger", "指法"]]} />
          <ToggleGroup type="single" size="sm" variant="outline" aria-label="指板坐标" value={boardLayer === "3nps" ? "3nps" : "caged"} disabled={!!currentLesson || drillLock !== "none"}>
            <ToggleGroupItem value="caged" className="h-7 text-[11px]" title={drillLock === "off" ? "当前练习不按把位手型生成" : drillLock === "caged-all" ? "全颈串联依次经过全部五个手型" : "显示 CAGED 五把位"}
              onClick={() => { if (drillLock === "none" && boardLayer !== "caged") { setLayer("caged"); setPositionId(""); setGrooveShape(null); } }}>CAGED</ToggleGroupItem>
            <ToggleGroupItem value="3nps" className="h-7 text-[11px]" title={drillLock !== "none" ? "当前练习不支持切换 3NPS 把位" : "显示每弦三音把位"}
              onClick={() => { if (drillLock === "none" && boardLayer !== "3nps") { setLayer("3nps"); setPositionId(""); setGrooveShape(null); setCapsules(false); } }}>3NPS</ToggleGroupItem>
          </ToggleGroup>
          {boardLayer !== "3nps" && (!currentLesson || boardLayer === "caged") && <ToggleGroup type="single" size="sm" className="studio-segmented fretboard-caged-controls" aria-label="CAGED 把位"
            disabled={drillLock !== "none"}
            value={cagedControl} onValueChange={(next) => {
              if (!next || drillLock !== "none") return;
              if (!currentLesson) setLayer(next === "off" ? "scale" : "caged");
              setBoardPosition(next === "off" || next === "all" ? "" : next); if (!currentLesson) setAndroidBoardChoice("auto");
              setGrooveShape(null);
            }}>
            <ToggleGroupItem value="off" title={drillLock === "off" ? "当前练习不按单一把位手型生成，已自动关闭" : "隐藏 CAGED 把位框"} disabled={!!currentLesson || drillLock !== "none"}>关</ToggleGroupItem>
            <ToggleGroupItem value="all" title={drillLock === "caged-all" ? "全颈串联显示全部五个手型" : "显示全指板的 CAGED 把位"} disabled={drillLock !== "none"}>全</ToggleGroupItem>
            {cagedLetters.map((letter) => {
              const solfege = cagedShapeMeta.find((item) => item.letter === letter)?.solfege;
              return <ToggleGroupItem value={letter} disabled={drillLock !== "none"}
                title={drillLock !== "none" ? (drillLock === "caged-all" ? "全颈串联依次经过全部五个手型" : "当前练习不按把位手型生成") : solfege ? `聚焦 ${letter} 形（${solfege} 型）` : `聚焦 ${letter} 形`} key={letter}
                style={{ color: cagedControl === letter ? "#fff" : cagedColors[letter], backgroundColor: cagedControl === letter ? cagedColors[letter] : undefined }}>
                {compactAndroid || !solfege ? letter : `${letter}·${solfege}`}
              </ToggleGroupItem>;
            })}
          </ToggleGroup>}
          {boardLayer === "3nps" && <ToggleGroup type="single" size="sm" className="studio-segmented fretboard-nps-controls" aria-label="3NPS 把位"
            value={active?.id ?? "all"} onValueChange={(next) => { if (next) { setBoardPosition(next === "all" ? "" : next); if (!currentLesson) setAndroidBoardChoice("auto"); } }}>
            <ToggleGroupItem value="all" title="显示全指板的 3NPS 把位">全</ToggleGroupItem>
            {npsColors.map((color, index) => {
              const id = String(index), option = positions.find((position) => position.id === id);
              return <ToggleGroupItem key={id} value={id} disabled={!option}
                title={option ? `第 ${index + 1} 把 · ${option.label}` : "当前调弦下该把位超出可见品位"}
                style={active?.id === id ? { color: "white", backgroundColor: color } : undefined}>{index + 1} 把</ToggleGroupItem>;
            })}
          </ToggleGroup>}
          {compactAndroid && <>
            <label>调弦 <StudioSelect label="指板调弦" value={tuningId} disabled={!!currentLesson} onChange={(value) => {
              const nextTuningId = value as Tuning;
              const nextTuning = guitarTunings[nextTuningId].midi.map((open) => open + freeCapo);
              setTuning(nextTuningId); setPositionId(preservePosition(freeRoot, freeScale, nextTuning)); setSelected(undefined);
            }} options={Object.entries(guitarTunings).map(([id, value]) => [id, value.label])} /></label>
            {boardLayer === "caged" && <Button type="button" size="sm" variant={capsules ? "secondary" : "outline"}
              aria-pressed={capsules} onClick={() => setCapsules(!capsules)}>双音胶囊</Button>}
            <label>Capo <StudioSelect label="指板变调夹" value={capo} disabled={!!currentLesson}
              onChange={(value) => {
                const nextCapo = Number(value);
                const nextTuning = guitarTunings[freeTuningId].midi.map((open) => open + nextCapo);
                setCapo(nextCapo); setPositionId(preservePosition(freeRoot, freeScale, nextTuning));
              }}
              options={Array.from({ length: 13 }, (_, index) => [index, index === 0 ? "不夹" : index + " 品"] as const)} /></label>
          </>}
        </div>
  );
  const theoryActions = <>
{onSoloFromFretboard && <Button type="button" variant="ghost" size="sm" onClick={() => {
              const range = active?.frets.flat() ?? [];
              onSoloFromFretboard({ key: chordNames[root] + (scales[scale].minor ? "m" : ""), tuning: tuningId,
                minFret: range.length ? Math.min(...range) : compactAndroid && fittedFocus ? firstFret : 5, maxFret: range.length ? Math.max(...range) : compactAndroid && fittedFocus ? lastFret : 12 });
            }}><Sparkles aria-hidden="true" />按当前把位编 Solo</Button>}
            <Button type="button" variant="ghost" size="sm" onClick={captureNote}><Bookmark aria-hidden="true" />收藏当前指板</Button>
  </>;

  return (
    <section className="theory-studio" data-drill-focus={drillFocusActive ? "true" : undefined} data-android-learning={compactAndroid ? mode : undefined} data-android-landscape-learning={landscapeLearning || undefined} aria-label={mode === "theory" ? "扒谱与指板" : "每日练功"}>
      <div className="theory-board-card" data-board-view={boardView} data-android-board={compactAndroid || undefined} hidden={(compactAndroid && !showAndroidBoard) || (drillFocusActive && !landscapeLearning && boardIsCollapsed)} id={workbenchId + "-board"}>
        {!drillFocusActive && <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="m-0 text-[17px] font-bold tracking-[-0.015em] text-foreground">
              {pitchNames[effectiveBoardRoot]} · {scales[boardScale].label}
            </h2>
            {liveDrillKey !== undefined && displayDrillStep?.nextKey !== undefined && (
              <span className="rounded-full border border-[var(--tint-border)] bg-accent px-2 py-0.5 text-[11px] font-semibold text-accent-foreground">
                原地转调 · 下一调 {pitchNames[displayDrillStep.nextKey]}
              </span>
            )}
            {currentLesson && lessonShape && boardLayer !== "chord" && <span className="text-xs font-medium text-muted-foreground">
              {currentLesson.chord} · {lessonChordPitches ? "内音" : "指型"}有外圈
            </span>}
            {currentLesson && capo > 0 && <span className="text-xs font-medium text-muted-foreground">变调夹 {capo} 品 · 显示相对品位</span>}
            {boardLayer === "caged" && <span className="fretboard-caged-focus" style={{ color: cagedFocus ? cagedColors[cagedFocus] : undefined }}>
              {cagedFocus ? `聚焦 ${active?.label ?? cagedFocus + " 形"}` : "CAGED 全指板"}
            </span>}
            {boardLayer === "3nps" && <span className="fretboard-caged-focus" style={{ color: active ? npsColors[Number(active.id)] : undefined }}>
              {active ? `3NPS · 第 ${Number(active.id) + 1} 把 · ${active.label}` : `3NPS · 每弦三音 · 全 ${positions.length} 把`}
            </span>}
            {activeDrillSpotlight && (
              <span className="fretboard-caged-focus" style={{ color: "var(--brand-ink)" }}>
                练习把位 · {activeDrillSpotlight.label}
              </span>
            )}
            {labels === "finger" && fingerAnchorFret === undefined && (
              <span className="fretboard-caged-focus text-amber-700 dark:text-amber-300">
                指法模式 · 请选择单一把位或固定品窗查看 1–4 指
              </span>
            )}
            <div className="fretboard-legend relative flex flex-wrap items-center gap-3 text-xs text-muted-foreground" hidden={compactAndroid && (!boardToolsOpen || landscapeLearning)}>
              {activeJam ? (
                <>
                  <span className="inline-flex items-center gap-1.5 font-medium text-foreground"><i className="inline-block size-2.5 rounded-full bg-orange-500" />和弦根音</span>
                  <span className="inline-flex items-center gap-1.5 font-medium text-foreground"><i className="inline-block size-2.5 rounded-full bg-[var(--brand-ink)]" />和弦内音</span>
                  <span className="inline-flex items-center gap-1.5 font-medium text-foreground"><i className="inline-block size-2.5 rounded-full bg-amber-500" />特征色彩音</span>
                  <span className="inline-flex items-center gap-1.5"><i className={`inline-block size-2.5 rounded-full border ${wood === "maple" ? "border-zinc-500 bg-white" : "border-[#758496] bg-[#4A5563]"}`} />经过音</span>
                </>
              ) : (
                <>
                  <span className="inline-flex items-center gap-1.5"><i className="inline-block size-2.5 rounded-full bg-orange-500" />根音 1</span>
                  <span className="inline-flex items-center gap-1.5"><i className="inline-block size-2.5 rounded-full bg-violet-500" />三音 3/♭3</span>
                  <span className="inline-flex items-center gap-1.5"><i className="inline-block size-2.5 rounded-full bg-[var(--brand-ink)]" />五音 5</span>
                  <span className="inline-flex items-center gap-1.5"><i className={`inline-block size-2.5 rounded-full border ${wood === "maple" ? "border-zinc-500 bg-white" : "border-[#758496] bg-[#4A5563]"}`} />音阶音</span>
                </>
              )}
              {hoveredCell && (
                <span className="pointer-events-none absolute inset-0 flex items-center bg-card font-mono text-xs font-semibold text-accent-foreground">
                  {6 - hoveredCell.string}弦{hoveredCell.fret}品 · {noteName(hoveredCell.midi)} ({intervalLabels[pitchClass(hoveredCell.midi - boardRoot)]})
                </span>
              )}
            </div>
          </div>
          {compactAndroid && <div className="android-board-quick">
            <Button type="button" size="sm" variant="outline" onClick={() => playShape()}><Play aria-hidden="true" />播指型</Button>
            {boardIsCollapsed && (
              <Button type="button" size="sm" variant="secondary" onClick={() => setBoardCollapsed(false)}>
                <ChevronDown aria-hidden="true" />显示指板
              </Button>
            )}
            {landscapeLearning
              ? <Button type="button" size="sm" variant="outline" aria-haspopup="dialog" onClick={() => setBoardSettingsOpen(true)}>指板设置</Button>
              : <Button type="button" size="sm" variant="ghost" aria-expanded={boardToolsOpen}
                onClick={() => setBoardToolsOpen(!boardToolsOpen)}>工具</Button>}
            {!landscapeLearning && <Button type="button" size="sm" variant="ghost" onClick={() => {
              stageRef.current?.focus({ preventScroll: true });
              scrollWithinViewport(stageRef.current);
            }}>{mode === "drill" ? "到练习区" : "到内容区"}</Button>}
          </div>}
          {!landscapeLearning && boardCommands}
        </div>}

        {!landscapeLearning && !boardIsCollapsed && !usesOpenStrings && activeLessonFocus?.hint && (
          <div className="inline-flex w-fit items-center gap-1.5 rounded-full border border-[var(--tint-border)] bg-accent/85 px-2.5 py-0.5 text-[11px] font-medium text-accent-foreground">
            <span className="size-1.5 rounded-full bg-primary" />
            {activeLessonFocus.hint}
          </div>
        )}

        {/* 0-17 Fretboard */}
        {mobileFretControls && !boardIsCollapsed && !usesOpenStrings && (
          <div className="android-fret-windows" role="group" aria-label="指板显示范围">
            {[0, 6, 12].map((fret) => <button key={fret} type="button"
              aria-pressed={fittedFocus && (androidBoardChoice === fret || (androidBoardChoice === "auto" && firstFret === fret && lastFret === fret + 5))}
              onClick={() => setAndroidBoardChoice(fret)}>{fret}–{fret + 5} 品</button>)}
            <button type="button" aria-pressed={!fittedFocus}
              onClick={() => setAndroidBoardChoice(!fittedFocus ? 0 : "all")}>
              {!fittedFocus ? "全览地图" : "返回全览"}
            </button>
            {currentLesson && androidBoardChoice !== "auto" && <button type="button" onClick={() => setAndroidBoardChoice("auto")}>跟随课程</button>}
            {!currentLesson && (focusedCoordinate || activeDrillSpotlight?.kind === "window") && typeof androidBoardChoice !== "string" && <button type="button" onClick={() => setAndroidBoardChoice("auto")}>跟随把位</button>}
          </div>
        )}
        {mobileFretControls && !boardIsCollapsed && !usesOpenStrings && !fittedFocus && (
          <p className="text-[11.5px] text-muted-foreground" role="status">
            {currentLesson?.quiz || boardLayer === "identify" || panel === "deck" || panel === "ear"
              ? "全览点选：可直接点音；如果格子太小，用上方品位按钮放大。"
              : "全览把位地图：点击任意品位区间进入 6 品清晰窗口试听，随时可一键返回全览。"}
          </p>
        )}
        {compactAndroid && usesOpenStrings && !boardIsCollapsed && (
          <div className="android-open-string-panel" aria-label="空弦试听">
            <div><strong>认识六根空弦</strong><small>从 6 弦到 1 弦，点按试听</small></div>
            <div className="android-open-strings">
              {tuning.map((midi, string) => <button key={string} type="button"
                aria-label={(6 - string) + " 弦空弦 " + noteName(midi)}
                aria-pressed={selected?.string === string && selected.fret === 0}
                onClick={() => {
                  setSelected((prev) => ({ string, fret: 0, seq: (prev?.seq ?? 0) + 1, stepKey: currentLesson?.stepKey }));
                  void audition([midi]);
                }}><span>{6 - string} 弦</span><strong>{noteName(midi)}</strong></button>)}
            </div>
            <button className="android-open-string-full" type="button" onClick={() => setAndroidBoardChoice("all")}>查看全指板</button>
          </div>
        )}
        {!boardIsCollapsed && !usesOpenStrings && <div className="fretboard-scroll" data-compact={effectiveCompact || undefined}
          data-android-fit={androidPractice ? (fittedFocus ? "position" : "all") : undefined}
          data-android-fit-wide={androidPractice && fittedFocus && fittedFrets.length > 6 ? "" : undefined}>
          <div ref={fretboardGridRef} className="theory-fretboard" style={{ gridTemplateColumns: fittedGrid }}
            role="grid" data-wood={wood} data-caged={coordinateOutlines.length > 0 || !!drillWindowOutline || undefined}
            aria-label="六弦指板（方向键移动品位，回车或空格试听）">
            {(!!coordinateOutlines.length || !!drillWindowOutline) && <div className="fretboard-caged-overlay" aria-label="可见指板把位">
              <svg viewBox={boardViewBox} preserveAspectRatio="none" aria-hidden="true">
                {coordinateOutlines.map(({ position, color, path, chainState }) => <polygon key={position.id} points={path}
                  fill={color} fillOpacity={chainState === "active" ? .22 : chainState === "dim" ? .03 : focusedCoordinate ? .14 : .065}
                  stroke={color} strokeOpacity={chainState === "active" ? .95 : chainState === "dim" ? .24 : focusedCoordinate ? .8 : .5}
                  strokeWidth={chainState === "active" ? 2.2 : chainState === "dim" ? 1 : focusedCoordinate ? 1.65 : 1.2} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />)}
                {drillWindowOutline && <rect x={drillWindowOutline.x} y={0.5} width={drillWindowOutline.w} height={59}
                  rx={0.6} fill="#2F855A" fillOpacity={0.13}
                  stroke="#3DA870" strokeOpacity={0.82} strokeWidth={1.65} vectorEffect="non-scaling-stroke" />}
              </svg>
              {coordinateOutlines.map(({ position, marker, color, label, center, chainState }) => <button key={position.id} type="button" className="fretboard-caged-mark"
                disabled={drillLock !== "none"}
                data-chain-state={chainState}
                title={label} aria-label={label} aria-pressed={boardPositionId === position.id}
                style={{ left: `clamp(24px, ${center}%, calc(100% - 24px))`, backgroundColor: color }}
                onClick={() => { if (drillLock === "none") setBoardPosition(boardPositionId === position.id ? "" : position.id); }}>{marker}</button>)}
              {drillWindowOutline && <span className="fretboard-caged-mark"
                style={{ left: `clamp(24px, ${drillWindowOutline.center}%, calc(100% - 24px))`, backgroundColor: "#2F855A", cursor: "default" }}>
                {drillWindowOutline.label}
              </span>}
            </div>}
            {lessonSpotlightRect && (
              <div className="fretboard-trajectory-overlay" aria-hidden="true">
                <svg viewBox={boardViewBox} preserveAspectRatio="none">
                  <rect
                    x={lessonSpotlightRect.x}
                    y={lessonSpotlightRect.y}
                    width={lessonSpotlightRect.w}
                    height={lessonSpotlightRect.h}
                    rx="1.6"
                    fill="rgba(35, 107, 70, 0.06)"
                    stroke="#236b46"
                    strokeWidth="1.6"
                    strokeDasharray="4 2.5"
                    vectorEffect="non-scaling-stroke"
                  />
                </svg>
              </div>
            )}
            {drillTrajectories.length > 0 && (
              <div className="fretboard-trajectory-overlay" aria-hidden="true">
                <svg viewBox={boardViewBox} preserveAspectRatio="none">
                  <defs>
                    <marker id="drill-arrow-head" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                      <path d="M 0 1 L 7 4 L 0 7 z" fill="#2563eb" />
                    </marker>
                    <marker id="drill-arrow-slide" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="5.5" markerHeight="5.5" orient="auto-start-reverse">
                      <path d="M 0 1 L 7 4 L 0 7 z" fill="#d97706" />
                    </marker>
                    <marker id="drill-arrow-legato" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="5.5" markerHeight="5.5" orient="auto-start-reverse">
                      <path d="M 0 1 L 7 4 L 0 7 z" fill="#16a34a" />
                    </marker>
                  </defs>
                  {drillTrajectories.map((traj) => (
                    <path
                      key={traj.key}
                      d={traj.d}
                      fill="none"
                      stroke={traj.kind === "slide" ? "#d97706" : traj.kind === "legato" ? "#16a34a" : "#2563eb"}
                      strokeWidth={traj.kind === "move" ? "1.65" : "2.1"}
                      strokeDasharray={traj.kind === "move" ? "3.5 2.2" : undefined}
                      markerEnd={traj.kind === "slide" ? "url(#drill-arrow-slide)" : traj.kind === "legato" ? "url(#drill-arrow-legato)" : "url(#drill-arrow-head)"}
                      vectorEffect="non-scaling-stroke"
                    />
                  ))}
                </svg>
              </div>
            )}
            {[...tuning].reverse().map((open, index) => {
              const string = 5 - index;
              const spans = capsules && boardLayer === "caged" ? coordinateOutlines.map(({ position }) => position)
                .map((item) => item.frets[string]).filter((frets) => frets.length >= 2)
                .map((frets) => [Math.min(...frets), Math.max(...frets)]) : [];
              return <div className="theory-string" key={string}>
                {boardLayer === "identify" ? <button type="button" className="theory-string-name fretboard-string-badge cursor-pointer"
                  aria-label={(index + 1) + " 弦：切换空弦或哑音"} aria-pressed={picked[string] === 0}
                  onClick={() => { setPicked((previous) => previous.map((value, row) => row === string ? value === 0 ? null : 0 : value)); if (picked[string] !== 0) void audition([open]); }}>
                  <small>{index + 1}</small><strong>{noteName(open).replace(/-?\d+$/, "")}</strong>
                </button>
                  : <span className="theory-string-name fretboard-string-badge" title={noteName(open)}>
                      <small>{index + 1}</small><strong>{noteName(open).replace(/-?\d+$/, "")}</strong>
                    </span>}
                {fittedFrets.map((fret) => {
                  const midi = open + fret;
                  const spansHere = spans.filter(([left, right]) => left <= fret && right >= fret);
                  const capsuleEdge = spansHere.length ? [
                    spansHere.every(([left]) => fret === left) ? "start" : "",
                    spansHere.every(([, right]) => fret === right) ? "end" : "",
                  ].filter(Boolean).join(" ") || "inside" : undefined;
                  const pc = pitchClass(midi);
                  const cellKey = `${string}:${fret}`;
                  const inDrillSpotlight = !activeDrillSpotlight ? true
                    : activeDrillSpotlight.kind === "window"
                      ? fret >= activeDrillSpotlight.minFret && fret <= activeDrillSpotlight.maxFret
                      : activeDrillSpotlight.keys.has(cellKey);
                  const drillSpotlightDot = activeDrillSpotlight?.kind === "window"
                    ? activeDrillSpotlight.chromatic && inDrillSpotlight
                    : Boolean(activeDrillSpotlight && inDrillSpotlight);
                  const lessonVoicing = !!lessonShape && boardLayer !== "chord" && (lessonChordPitches ? lessonChordPitches.has(pc) : lessonShape[string] === fret);
                  const visible = lessonVoicing || drillSpotlightDot || (activeJam
                    ? (activeJam.roots.includes(pc) || activeJam.chordTones.includes(pc) || activeJam.colorTones.includes(pc) || allowed.has(pc))
                    : activeShape ? activeShape[string] === fret
                      : boardLayer === "chord" ? false : allowed.has(pc) ||
                        (boardLayer === "3nps" && coordinateOutlines.some(({ position }) => position.frets[string].includes(fret))));
                  const focusedFret = lessonVoicing || (activeDrillSpotlight
                    ? inDrillSpotlight
                    : !focusedCoordinate || !coordinateOutlines.length ||
                      coordinateOutlines.some(({ position }) => position.frets[string].includes(fret)));
                  const chordName = boardLayer === "chord" ? chord : boardLayer === "identify" ? identified[0] : undefined;
                  const displayRoot = displayDrillStep?.key ?? (chordName ? parseKeyName(chordName).root : boardRoot);
                  const semi = pitchClass(midi - displayRoot);
                  const role = !visible ? undefined : semi === 0 ? "root" : (semi === 3 || semi === 4) ? "third" : semi === 7 ? "fifth" : "scale";
                  const jamRole = activeJam && visible
                    ? (activeJam.roots.includes(pc) ? "root" : activeJam.chordTones.includes(pc) ? "chord" : activeJam.colorTones.includes(pc) ? "color" : "passing")
                    : undefined;
                  const lessonDim = Boolean(activeLessonFocus && (
                    (activeLessonFocus.strings?.length && !activeLessonFocus.strings.includes(string)) ||
                    (activeLessonFocus.minFret !== undefined && fret < activeLessonFocus.minFret) ||
                    (activeLessonFocus.maxFret !== undefined && fret > activeLessonFocus.maxFret)
                  ));
                  const playing = (animated?.string === string && animated.fret === fret) || displayDrillStep?.notes.some((note) => note.string === string && note.fret === fret);
                  const nextUp = !playing && displayDrillNext?.notes.some((note) => note.string === string && note.fret === fret);
                  const fingerText = labels === "finger" && fingerAnchorFret !== undefined
                    ? drillFingerLabel(fret, fingerAnchorFret, boardLayer === "3nps" ? fingerPosition?.frets[string] : undefined)
                    : undefined;
                  return <button type="button" className="theory-cell" key={fret}
                    tabIndex={activeFretCell.string === string && activeFretCell.fret === fret ? 0 : -1}
                    data-cell-string={string} data-cell-fret={fret}
                    aria-label={`${index + 1} 弦 ${fret} 品 ${noteName(midi)}`}
                    title={`${index + 1} 弦 ${fret} 品 · ${noteName(midi)} · ${intervalLabels[semi]}${fingerText ? ` · 建议 ${fingerText} 指` : ""}（按住拖动可滑音试听）`}
                    aria-pressed={boardLayer === "identify" ? visible : selected?.string === string && selected.fret === fret}
                    data-scale={visible || undefined} data-role={role} data-jam-role={jamRole} data-open={fret === 0 || undefined}
                    data-string-row={index} data-last-fret={fret === MAX_FRET || undefined}
                    data-inlay={(fret === 12 ? index === 1 || index === 3 : fretMarkers.has(fret) && index === 2) || undefined}
                    data-caged-context={!activeShape && !focusedFret || undefined}
                    data-lesson-dim={lessonDim || undefined} data-lesson-voicing={lessonVoicing || undefined}
                    data-practice={playing || undefined} data-practice-accent={playing && displayDrillStep?.accent ? "" : undefined}
                    data-practice-preview={playing && isDrillPreviewing ? "" : undefined}
                    data-practice-next={nextUp || undefined}
                    data-practice-preroll={nextUp && drillPreRoll ? "" : undefined}
                    data-caged-capsule={capsuleEdge}
                    data-anatomy-voicing={panel === "anatomy" && activeShape && visible ? "" : undefined}
                    onFocus={() => setFocusedFretCell({ string, fret })}
                    onKeyDown={(event) => {
                      if (event.altKey || event.ctrlKey || event.metaKey) return;
                      const fretIdx = fittedFrets.indexOf(fret);
                      let nextString = string;
                      let nextFretIdx = fretIdx;
                      if (event.key === "ArrowLeft") nextFretIdx = Math.max(0, fretIdx - 1);
                      else if (event.key === "ArrowRight") nextFretIdx = Math.min(fittedFrets.length - 1, fretIdx + 1);
                      else if (event.key === "ArrowUp") nextString = Math.min(5, string + 1);
                      else if (event.key === "ArrowDown") nextString = Math.max(0, string - 1);
                      else if (event.key === "Home") nextFretIdx = 0;
                      else if (event.key === "End") nextFretIdx = fittedFrets.length - 1;
                      else return;
                      const nextFret = fittedFrets[nextFretIdx];
                      if (nextFret === undefined || (nextString === string && nextFret === fret)) return;
                      event.preventDefault();
                      setFocusedFretCell({ string: nextString, fret: nextFret });
                      fretboardGridRef.current
                        ?.querySelector<HTMLButtonElement>(`button[data-cell-string="${nextString}"][data-cell-fret="${nextFret}"]`)
                        ?.focus();
                    }}
                    onPointerDown={(event) => {
                      if (selectFretWindow) return;
                      if (event.button !== 0 || boardLayer === "identify") return;
                      if (event.pointerType !== "touch") {
                        draggingRef.current = true;
                        lastDragKey.current = cellKey;
                      }
                      void audition([midi]);
                    }}
                    onPointerEnter={() => {
                      setHoveredCell({ string, fret, midi });
                      if (!draggingRef.current || boardLayer === "identify" || lastDragKey.current === cellKey) return;
                      lastDragKey.current = cellKey;
                      void audition([midi]);
                    }}
                    onPointerLeave={() => {
                      setHoveredCell((prev) => prev && prev.string === string && prev.fret === fret ? null : prev);
                    }}
                    onClick={() => {
                      if (selectFretWindow) {
                        const zone = fret <= 5 ? 0 : fret <= 11 ? 6 : 12;
                        setAndroidBoardChoice(zone);
                        return;
                      }
                      if (boardLayer === "identify") {
                        setPicked((previous) => previous.map((value, row) => row === string ? value === fret ? null : fret : value));
                        void audition([midi]);
                      } else {
                        setSelected((prev) => ({ string, fret, seq: (prev?.seq ?? 0) + 1, stepKey: currentLesson?.stepKey }));
                        if (!lastDragKey.current) void audition([midi]);
                      }
                      if (panel === "deck") setDeckFretPick({ pc });
                      if (panel === "ear") setEarFretPick((prev) => ({ pc, seq: (prev?.seq ?? 0) + 1 }));
                    }}>
                    {(visible || playing || nextUp) && <span>{labels === "name" ? pitchNames[pc] : labels === "interval" ? (compactAndroid && (!fittedFocus || landscapeLearning) ? compactIntervalLabels[semi] : intervalLabels[semi]) : fingerText ?? degreeLabel(midi, displayRoot)}</span>}
                  </button>;
                })}
              </div>;
            })}
            <span />
            {fittedFrets.map((fret) => (
              <span className="theory-fret-number" data-fret-marker={fretMarkers.has(fret) || undefined} key={fret}>
                <span>{fret}</span>
              </span>
            ))}
          </div>
        </div>}

        {!landscapeLearning && !boardIsCollapsed && !drillFocusActive && (compactAndroid || boardControlsOpen) && (
          <div id={`${workbenchId}-board-controls`}>
            <AndroidDisclosure compact={compactAndroid} label="调号和把位"
              hint={boardLayer === "3nps" ? "3NPS" : boardLayer === "caged" ? "CAGED" : compactAndroid && fittedFocus ? firstFret + "–" + lastFret + " 品" : "全指板"}>{boardControls}</AndroidDisclosure>
          </div>
        )}
      </div>

      {!drillFocusActive && <div className="theory-workbench-nav">
        <div className="theory-workbench-tabs" role="tablist" aria-label={mode === "drill" ? "每日练功分区" : "扒谱与指板分区"}
          onKeyDown={(event) => {
            if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=tab]"));
            const index = buttons.findIndex((button) => button === event.target);
            if (index < 0) return;
            const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
              : event.key === "ArrowLeft" ? (index - 1 + buttons.length) % buttons.length
                : event.key === "ArrowRight" ? (index + 1) % buttons.length : -1;
            if (next < 0) return;
            event.preventDefault();
            buttons[next]?.focus();
          }}>
          {tabs.map(({ id, label, icon: Icon }) => <button key={id} id={`${workbenchId}-${id}`} type="button" role="tab"
            aria-selected={panel === id} aria-controls={`${workbenchId}-panel`} tabIndex={panel === id ? 0 : -1}
            onClick={() => { setAndroidBoardChoice("auto"); selectPanel(id); }}><Icon aria-hidden="true" />{compactAndroid ? ({
              drill: "练功房", ear: "练耳", lessons: "乐理课", groove: "律动", anatomy: "和弦", deck: "扒谱", notebook: "收藏",
            })[id] : label}</button>)}
        </div>
        {mode === "drill" ? <div className="theory-workbench-actions">
            {compactAndroid && <Button type="button" variant="outline" size="sm" aria-controls={workbenchId + "-board"}
              aria-expanded={showAndroidBoard} onClick={() => setAndroidDrillBoard(!showAndroidBoard)}>{showAndroidBoard ? "收起指板" : "显示指板"}</Button>}
            {drillReady && <span className="theory-daily-summary">
              今日 {Math.round(dailySummary.todaySeconds / 60)} 分钟
              {dailySummary.streak > 0 ? ` · 连续 ${dailySummary.streak} 天` : ""}
            </span>}
            {panel !== "ear" && (
              <Button type="button" variant="ghost" size="sm" onClick={() => { selectPanel("ear"); requestWarmup((n) => n + 1); }}>
                <Clock3 aria-hidden="true" />5 分钟练耳热身
              </Button>
            )}
          </div>
          : <div className="theory-workbench-actions" hidden={compactAndroid && (!boardToolsOpen || landscapeLearning)}>{theoryActions}
          </div>}
      </div>}

      {landscapeLearning && boardSettingsOpen && (
        <StudioDialog label="指板设置" icon={SlidersHorizontal} className="android-board-settings-dialog" close={() => setBoardSettingsOpen(false)} editor={{ busy: false }}>
          {boardControls}
          {boardCommands}
          {mode === "theory" && <div className="theory-workbench-actions">{theoryActions}</div>}
        </StudioDialog>
      )}
      <div className="theory-workbench-stage outline-none focus:outline-none" data-android-landscape-stage={landscapeLearning || undefined} ref={stageRef} tabIndex={compactAndroid ? -1 : undefined} id={`${workbenchId}-panel`} role="tabpanel" aria-labelledby={`${workbenchId}-${panel}`}>
      {panel === "drill" && <TheoryDrill root={root} boardScale={boardScale} boardLayer={boardLayer === "3nps" ? "3nps" : "caged"} tuning={tuning} tone={tone} position={active?.id ?? ""} positionBounds={practiceBounds}
        onBoardConstraint={setDrillBoardLock}
        onBoardSpotlight={setDrillSpotlight}
        onSelectLayer={(nextLayer) => {
          setLayer(nextLayer);
          setPositionId(nextLayer === "3nps" ? "0" : "");
          setAndroidBoardChoice("auto");
          setGrooveShape(null);
          if (nextLayer === "3nps") setCapsules(false);
        }}
        onSyncScale={(drillScale) => {
          if (drillScale === "chromatic" || drillScale === scale) return;
          setScale(drillScale);
          setPositionId(preservePosition(freeRoot, drillScale, tuning));
        }}
        onSelectShape={(letter, drillScale) => {
          if (drillScale && drillScale !== "chromatic" && drillScale !== scale) setScale(drillScale);
          setLayer("caged");
          setPositionId(letter);
          setAndroidBoardChoice("auto");
          setGrooveShape(null);
        }}
        onStep={showDrillStep}
        onPreviewStep={showDrillPreview}
        onFocusChange={handleDrillFocusChange}
        boardVisible={compactAndroid ? showAndroidBoard : !boardIsCollapsed}
        onToggleBoard={!landscapeLearning ? toggleFocusBoard : undefined}
        save={saveDrill} insert={insertDrill} message={message} />}
      {grooveMounted && <Card className="studio-groove-pane min-h-0 flex-1 overflow-y-auto rounded-2xl border-border p-5" style={{ boxShadow: "var(--shadow-card)" }} hidden={panel !== "groove"}><TheoryGroove root={root} minor={scales[scale].minor} scaleId={scale} tuning={tuning} tone={tone}
        active={panel === "groove"} addedChord={addedChord} importedChords={importedGrooveChords}
        initialSteps={songGroove?.steps} initialBpm={songGroove?.bpm} insert={insertGroove} canInsertInterlude={canInsertGrooveInterlude}
        onShape={setGrooveShape} onJamTarget={setJamTarget}
        onInspectChord={(chordName) => {
          setChord(chordName);
          setCustomAnatomyShape(null);
          setBoardCollapsed(false);
          selectPanel("anatomy");
        }}
        save={saveDrill} message={message} /></Card>}
      {panel === "ear" && <EarTrainer root={root} minor={scales[scale].minor} tone={tone} message={message} warmupRequest={warmupRequest}
        fretPick={earFretPick}
        onExportToGroove={(steps) => {
          setImportedGrooveChords((prev) => ({ id: (prev?.id ?? 0) + 1, steps }));
          setGrooveMounted(true);
          selectPanel("groove");
          message(`已将 4 小节盲扒进行（${steps.map((s) => s.chord).join(" → ")}）导入「进行与律动」。`);
        }} />}
      {panel === "deck" && <RealSongDeck message={message} minor={scales[scale].minor} tone={tone} fretPick={deckFretPick} previewKey={setDeckKey} bridge={deckBridge} compactMobile={compactAndroid && !landscapeLearning} />}
      {panel === "anatomy" && <ChordAnatomy root={root} degrees={scales[scale].intervals} tuning={tuning}
        reverse={layer === "identify"} onReverse={(reverse) => { setCustomAnatomyShape(null); setLayer(reverse ? "identify" : "chord"); }}
        chord={chord} onChord={(name) => { setCustomAnatomyShape(null); setChord(name); setLayer("chord"); }} picked={picked} onClear={() => setPicked(Array(6).fill(null))}
        matches={identified} shapes={shapes} shape={customAnatomyShape ?? shapes[shapeIndex]} shapeIndex={shapeIndex}
        onShape={(index) => { setCustomAnatomyShape(null); setShapeIndex(index); }}
        onCustomVoicing={(frets) => setCustomAnatomyShape(frets)}
        loading={layer === "chord" && (loading || queryKey !== shapeKey)} play={auditionAnatomy} addToGroove={addAnatomyChord}
        compactMobile={compactAndroid && !landscapeLearning} />}
      {panel === "notebook" && (notebookReady ? <TheoryNotebook<Snapshot> notes={notes} active={note} onSelect={setNoteId} onAdd={() => void captureNote()}
        onRestore={restoreNote} onRemove={(id) => { changeNotebook((cards) => cards.filter((item) => item.id !== id), message); }}
        importing={importingNotes} onImport={(file) => void importOldNotes(file)}
        locked={notebookLocked} saveState={notebookSaveState} onRetrySave={saveNotebookNow}
        onReplaceSnapshot={() => {
          if (!note) return;
          const snapshot = getSnapshot();
          changeNotebook((cards) => cards.map((item) => item.id === note.id ? { ...item, snapshot, summary: notebookSummary(snapshot) } : item), message);
        }}
        onChange={(patch) => { changeNotebook((cards) => cards.map((item) => item.id === note?.id ? { ...item, ...patch } : item), message); }} />
        : <Button type="button" variant="outline" onClick={() => void loadNotebook()}>读取收集本 / 重试</Button>)}
      {panel === "lessons" && <TheoryLessons tuning={tuning} lastClick={selected} onSync={syncFromLesson}
        onPlayScale={() => playShape(true)} onPlayChord={playTriad} onPlayProgression={playLessonProgression} onOpenTuner={onOpenTuner} />}
      </div>
    </section>
  );
}
