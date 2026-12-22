import { usePlatform } from "@/platform";
import { scoreClipboardShortcut } from "@/platform/macos";
import { releaseAndroidAudio, subscribeAndroidBeforePause } from "@/platform/android";
import { invoke } from "@tauri-apps/api/core";
import { ChevronDown, Play, Settings2, SlidersHorizontal, Square } from "lucide-react";
import { ContextMenu, DropdownMenu } from "radix-ui";
import { chooseSaveDestination as save } from "@/platform/file-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { StudioSelect } from "@/components/studio-select";
import type { Score } from "@/score";
import { guitarTones, type GuitarTone, type Message, type ScoreState, type TabBarSettings, type TabColumnMark, type TabEdit, type TabTechniqueShortcut } from "@/session";
import { hitTabStaff, layoutTabRows, tabArticulation, tabColumnExpression, tabColumnMark, tabColumnOffset, tabColumns, tabDuration, tabKind, tabLinkOptions, tabStrumOptions, tabTechniques, tabTitle, tabTuning } from "@/tab";
import { guitarTunings, noteName } from "@/tunings";
import { exportTabMidi, type TabMidiStep } from "@/midi-export";
import type { TabBar, TabSection } from "@/tab";
import { normalizeTabBlock, remapTabLoopForInsertion } from "@/tab-block";
import { BACKING_MAX_BPM, BACKING_MIN_BPM, clampScoreBpm, SCORE_MAX_BPM, SCORE_MIN_BPM } from "@/backing-tempo";
import { scorePaletteForTheme } from "@/score-palette";
import { useDarkTheme } from "@/theme";

const options = (length: number, suffix = "") => Array.from({ length }, (_, index) =>
  <option key={index} value={index}>{index + 1}{suffix}</option>);
const previewSpeeds = [50, 70, 85, 100];
const timeSignatures = ["4/4", "3/4", "6/8", "2/4", "5/4", "7/8", "12/8"];
const columnMarkKeys = new Map<string, TabColumnMark>([
  [".", "dotted"], [">", "accent"], ["m", "palmMute"], ["l", "letRing"], ["r", "rest"],
]);
const techniqueKeys = new Map<string, TabTechniqueShortcut>([
  ["b", "bend"], ["v", "vibrato"], ["~", "vibrato"], ["t", "tap"],
  ["n", "harmonic"], ["g", "ghostNote"], ["\\", "slideOut"],
]);

type BarPattern = Extract<TabEdit, { kind: "applyBarPattern" }>["pattern"];
type TabPreviewStatus = { kind: "countIn"; beat: number; total: number }
  | { kind: "playing"; bar: number; column: number; revision: number } | { kind: "finished" };
let nextEditorPreviewSession = 0;
type FretConnection = { kind: "grace"; fret: string; link: 1 | 2 | 3 } | { kind: "slideIn" };
const connectionKeys = new Map<string, 1 | 2 | 3>([["h", 1], ["p", 2], ["s", 3], ["/", 3]]);
const connectionLabels = { 1: "击弦", 2: "勾弦", 3: "滑音", 4: "连线" };
const barPatterns: { id: BarPattern; label: string }[] = [
  { id: "strum44", label: "4/4 扫弦 ↓ ↓↑ ↑↓↑" },
  { id: "arpeggio44", label: "4/4 分解 53231323" },
  { id: "arpeggio34", label: "3/4 分解 532123" },
];
const clampPreviewBpm = clampScoreBpm;

function barSettings(bar?: TabBar): TabBarSettings {
  return {
    marker: bar?.Marker ?? "", timeSignature: bar?.TimeSignature ?? "",
    repeatStart: bar?.RepeatStart ?? false, repeatEnd: bar?.RepeatEnd ?? false,
    repeatCount: Math.max(2, Math.min(16, bar?.RepeatCount ?? 2)),
    alternateEnding: Math.max(0, Math.min(2, bar?.AlternateEnding ?? 0)),
    preserveImportedEnding: !bar?.AlternateEnding && Number.isInteger(bar?.AlternateEndingMask)
      && (bar?.AlternateEndingMask ?? 0) > 0 && (bar?.AlternateEndingMask ?? 0) <= 255,
  };
}

type TabLoop = { section: number; count: number; bars: [number, number] };
type TabSelection = { section: number; bar: number; column: number; string: number; loop?: TabLoop };
type HistoryDirection = "undo" | "redo";

export function TabEditor({ score, busy: editingBusy, commitTab, history, moveHistory, close,
  startPreview, stopPreview, loadMidiSteps, message, initialSection = 0, initialBar = 0, initialTone = "steel", onToneChange, hasBacking = false, onBusyChange }: {
  score: Score;
  busy: boolean;
  commitTab: (edit: TabEdit) => Promise<(ScoreState & { changed: boolean }) | undefined>;
  history: ScoreState["history"];
  moveHistory: (action: HistoryDirection) => Promise<ScoreState | undefined>;
  close: () => void;
  startPreview: (options: {
    section: number;
    bpm: number;
    tone: GuitarTone;
    countIn: boolean;
    loopBars?: [number, number];
    editorSession: string;
  }) => Promise<true | undefined>;
  stopPreview: () => Promise<true | undefined>;
  loadMidiSteps: (section: number) => Promise<TabMidiStep[]>;
  message: Message;
  initialSection?: number;
  initialBar?: number;
  initialTone?: GuitarTone;
  onToneChange?: (tone: GuitarTone) => void;
  hasBacking?: boolean;
  onBusyChange?: (busy: boolean) => void;
}) {
  const { androidPractice, macosShell } = usePlatform();
  const shortcutKey = macosShell ? "⌘" : "Ctrl";
  const [section, setSection] = useState(initialSection);
  const [bar, setBar] = useState(() => Math.max(0, initialBar));
  const [copiedBar, setCopiedBar] = useState<{ source: TabBar; number: number }>();
  const [blockOpen, setBlockOpen] = useState(false);
  const [blockPicks, setBlockPicks] = useState<{ first: number; last?: number }>();
  const [copiedBlock, setCopiedBlock] = useState<{ track: TabSection; range: [number, number] }>();
  const [blockHint, setBlockHint] = useState("");
  const blockInsertBusy = useRef(false);
  const [column, setColumn] = useState(0);
  const [stringIndex, setString] = useState(0);
  const [fret, setFret] = useState("");
  const [technique, setTechnique] = useState(0);
  const [link, setLink] = useState(0);
  const [graceFret, setGraceFret] = useState("");
  const [graceLink, setGraceLink] = useState(3);
  const [duration, setDuration] = useState(0);
  const [dotted, setDotted] = useState(false);
  const [rest, setRest] = useState(false);
  const [expression, setExpression] = useState(() => tabColumnExpression(undefined));
  const [chordMark, setChordMark] = useState("");
  const [pendingPattern, setPendingPattern] = useState<{ measure: TabBar; id: BarPattern }>();
  const [wholeGrid, setWholeGrid] = useState(false);
  const [gridColumns, setGridColumns] = useState<string>();
  const [confirmTrim, setConfirmTrim] = useState(false);
  const [deleteSection, setDeleteSection] = useState<TabSection>();
  const [ascii, setAscii] = useState("");
  const [fragment, setFragment] = useState<File>();
  const [fragmentBusy, setFragmentBusy] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [countInBeat, setCountInBeat] = useState<{ beat: number; total: number }>();
  const returnToStaff = useRef(false);
  const [playhead, setPlayhead] = useState<{ bar: number; column: number }>();
  const previewButton = useRef<HTMLButtonElement>(null);
  const gridScroller = useRef<HTMLDivElement>(null);
  const gridWrites = useRef<Promise<void> | undefined>(undefined);
  const recentDigit = useRef<{ cell: string; fret: string; time: number; connection?: FretConnection } | undefined>(undefined);
  const [armedConnection, setArmedConnection] = useState<{ cell: string; connection: FretConnection }>();
  const armedConnectionRef = useRef<typeof armedConnection>(undefined);
  const pending = editingBusy || fragmentBusy;
  const busy = pending || previewing;
  useEffect(() => {
    onBusyChange?.(fragmentBusy);
    return () => onBusyChange?.(false);
  }, [fragmentBusy, onBusyChange]);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const [title, setTitle] = useState("");
  const [sectionMeter, setSectionMeter] = useState("4/4");
  const [showStems, setShowStems] = useState(true);
  const [tuningChoice, setTuningChoice] = useState<string>();
  const [placement, setPlacement] = useState<ReturnType<typeof tabKind>>("outro");
  const [afterLine, setAfterLine] = useState(-1);
  const [countIn, setCountIn] = useState(false);
  const [previewBpm, setPreviewBpm] = useState(String(clampPreviewBpm(score.Bpm && score.Bpm > 0 ? score.Bpm : 92)));
  const [previewSpeed, setPreviewSpeed] = useState(100);
  const effectiveBpm = Math.min(BACKING_MAX_BPM, Math.max(BACKING_MIN_BPM, Number(previewBpm) * previewSpeed / 100));
  const [previewTone, setPreviewTone] = useState<GuitarTone>(initialTone);
  const [playingSettings, setPlayingSettings] = useState<{ bpm: number; tone: GuitarTone; countIn: boolean }>();
  const loopRequest = useRef<{ session: string; revision: number; bpm: number; tone: GuitarTone } | undefined>(undefined);
  const [pendingLoopRevision, setPendingLoopRevision] = useState<number>();
  const [activeLoopRevision, setActiveLoopRevision] = useState(0);
  const [settings, setSettings] = useState(() => barSettings());
  const selectedSection = Math.min(section, score.TabSections.length - 1);
  const track = score.TabSections[selectedSection];
  const [loop, setLoop] = useState<TabLoop>();
  const selectionHistory = useRef(new Map<number, { before: TabSelection; after: TabSelection }>());
  const barCount = track?.Bars.length ?? 0;
  const loopBars = loop?.section === selectedSection && loop.count === barCount ? loop.bars : undefined;
  useEffect(() => {
    setLoop((current) => current?.section === selectedSection && current.count === barCount ? current : undefined);
  }, [selectedSection, barCount]);
  const tuning = tabTuning(track);
  const tuningPreset = Object.keys(guitarTunings).find((key) =>
    guitarTunings[key as keyof typeof guitarTunings].midi.every((pitch, index) => pitch === tuning[index])) ?? "custom";
  const selectedBar = Math.min(bar, (track?.Bars.length ?? 0) - 1);
  const measure = track?.Bars[selectedBar];
  const sourceBlock = copiedBlock?.track === track ? copiedBlock : undefined;
  const blockRange = blockPicks?.last !== undefined ? normalizeTabBlock(blockPicks.first, blockPicks.last, barCount) : undefined;
  const shownBlock = blockOpen && (blockRange ?? (blockPicks ? [blockPicks.first, blockPicks.first] : undefined));
  useEffect(() => {
    setBlockPicks(undefined);
    setCopiedBlock(undefined);
    setBlockHint("");
  }, [selectedSection, barCount]);
  useEffect(() => setSettings(barSettings(measure)), [measure]);
  const columns = measure && track ? tabColumns(track, measure) : 0;
  const displayedBar = playhead?.bar ?? selectedBar;
  const displayedMeasure = track?.Bars[displayedBar] ?? measure;
  const displayedColumns = track && displayedMeasure ? tabColumns(track, displayedMeasure) : columns;
  const displayedNotes = new Map(displayedMeasure?.Notes.map((item) => [`${item.StringIndex}-${item.Column}`, item]));
  const highlightedColumn = playhead ? Math.min(playhead.column, displayedColumns - 1) : -1;
  const staffLoopAnchor = useRef<number | null>(null);
  useEffect(() => { staffLoopAnchor.current = null; }, [selectedSection, barCount]);
  const staffPreview = useRef<HTMLDivElement>(null);
  const staffCanvases = useRef(new Map<number, HTMLCanvasElement>());
  const [staffSize, setStaffSize] = useState({ width: 0, scale: 1 });
  const hasStaff = !!track;
  useLayoutEffect(() => {
    const viewport = staffPreview.current;
    if (!viewport) return;
    const measure = () => {
      const width = Math.floor(viewport.clientWidth);
      const scale = Math.min(3, window.devicePixelRatio || 1);
      setStaffSize((previous) => previous.width === width && previous.scale === scale ? previous : { width, scale });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    window.addEventListener("resize", measure);
    return () => { observer.disconnect(); window.removeEventListener("resize", measure); };
  }, [hasStaff]);
  const selectedColumn = Math.min(column, columns - 1);
  const staffWidth = staffSize.width;
  const staffRows = useMemo(() => track && staffWidth >= 100
    ? layoutTabRows({ ...track, ShowRhythmStems: showStems }, 10, staffWidth - 20, true, staffWidth >= 1000 ? 3 : staffWidth >= 525 ? 2 : 1)
    : [], [track, showStems, staffWidth]);
  const activeStaffBar = previewing ? playhead?.bar : selectedBar;
  const activeStaffColumn = previewing ? highlightedColumn : selectedColumn;
  const activeStaffRow = staffRows.findIndex((row) => row.boxes.some((box) =>
    box.bar === activeStaffBar && activeStaffColumn >= box.first && activeStaffColumn < box.end));
  const isDark = useDarkTheme();
  useLayoutEffect(() => {
    const palette = scorePaletteForTheme(isDark);
    staffRows.forEach((row, index) => {
      const canvas = staffCanvases.current.get(index);
      const context = canvas?.getContext("2d");
      if (!canvas || !context) return;
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.setTransform(canvas.width / staffWidth, 0, 0, canvas.height / row.height, 0, 0);
      row.draw(context, 0, palette);
    });
  }, [staffRows, staffWidth, staffSize.scale, isDark]);
  useEffect(() => {
    const viewport = staffPreview.current;
    const row = staffCanvases.current.get(activeStaffRow);
    if (!viewport || !row) return;
    const bounds = viewport.getBoundingClientRect();
    const staffBounds = row.getBoundingClientRect();
    if (staffBounds.top < bounds.top) viewport.scrollTop += staffBounds.top - bounds.top;
    else if (staffBounds.bottom > bounds.bottom) viewport.scrollTop += staffBounds.bottom - bounds.bottom;
  }, [activeStaffRow, selectedSection, staffWidth]);
  const gridValue = gridColumns ?? String(wholeGrid ? (track?.ColumnsPerBar || 8) : columns);
  const requestedColumns = Number(gridValue);
  const validGridSize = Number.isInteger(requestedColumns) && requestedColumns >= (wholeGrid ? 4 : 1) && requestedColumns <= 64;
  const trimmedBars = (wholeGrid ? track?.Bars ?? [] : measure ? [measure] : []).filter((bar) =>
    bar.Notes.some((note) => note.Column >= requestedColumns) ||
    bar.ColumnMetas.some((meta) => meta.Column >= requestedColumns) ||
    bar.ChordMarks?.some((mark) => mark.Column >= requestedColumns)).length;
  useEffect(() => { setGridColumns(undefined); setConfirmTrim(false); }, [measure, track, wholeGrid]);
  const gridCell = `${selectedSection}/${selectedBar}/${selectedColumn}/${stringIndex}`;
  const pendingConnection = armedConnection?.cell === gridCell ? armedConnection.connection : undefined;
  const chordMarks = new Map(measure?.ChordMarks?.map((mark) => [mark.Column, mark.Text]));
  const columnMarks = new Map(measure?.ColumnMetas.map((meta) => [meta.Column, tabColumnMark(meta)]));
  const savedChordMark = chordMarks.get(selectedColumn) ?? "";
  const displayedChordMarks = displayedMeasure === measure ? chordMarks
    : new Map(displayedMeasure?.ChordMarks?.map((mark) => [mark.Column, mark.Text]));
  const displayedColumnMarks = displayedMeasure === measure ? columnMarks
    : new Map(displayedMeasure?.ColumnMetas.map((meta) => [meta.Column, tabColumnMark(meta)]));
  const patternToConfirm = pendingPattern?.measure === measure ? pendingPattern?.id : undefined;
  const chordMarkChanged = chordMark.trim() !== savedChordMark.trim();
  useEffect(() => setChordMark(savedChordMark), [savedChordMark, selectedSection, selectedBar, selectedColumn]);
  const note = measure?.Notes.slice().reverse().find((item) =>
    item.Column === selectedColumn && item.StringIndex === stringIndex);
  const rhythm = measure?.ColumnMetas.slice().reverse().find((item) => item.Column === selectedColumn);
  const savedExpression = tabColumnExpression(rhythm);
  const expressionChanged = expression.tuplet !== savedExpression.tuplet || expression.strum !== savedExpression.strum ||
    expression.accent !== savedExpression.accent || expression.palmMute !== savedExpression.palmMute ||
    expression.letRing !== savedExpression.letRing;
  const currentArticulation = tabArticulation(note);
  const savedGraceFret = note?.GraceFret?.trim() ?? "";
  const pitchedNote = /^\d{1,2}$/.test(note?.Fret.trim() ?? "") && !rhythm?.IsRest;
  const graceText = graceFret.trim();
  const validGrace = !graceText || (pitchedNote && /^\d{1,2}$/.test(graceText) && Number(graceText) <= 36);
  const graceChanged = graceText !== savedGraceFret || (!!graceText && graceLink !== currentArticulation.graceLink);
  useEffect(() => {
    const dispose = subscribeAndroidBeforePause(() => {
      loopRequest.current = undefined;
      setPlayhead(undefined);
      setCountInBeat(undefined);
      setPendingLoopRevision(undefined);
      setPreviewing(false);
    });
    return () => { dispose(); releaseAndroidAudio("editor-tab"); };
  }, []);

  useEffect(() => {
    if (!previewing) releaseAndroidAudio("editor-tab");
  }, [previewing]);

  useEffect(() => {
    if (!previewing) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const status = await invoke<TabPreviewStatus>("tab_preview_status");
        if (cancelled) return;
        if (status.kind === "finished") {
          loopRequest.current = undefined;
          setPlayhead(undefined);
          setPreviewing(false);
          return;
        }
        if (status.kind === "playing") {
          setActiveLoopRevision(status.revision);
          setCountInBeat(undefined);
          setPlayhead((previous) => previous?.bar === status.bar && previous.column === status.column
            ? previous : { bar: status.bar, column: status.column });
        } else {
          setCountInBeat((previous) => previous?.beat === status.beat && previous.total === status.total ? previous : status);
        }
        timer = setTimeout(poll, 16);
      } catch (error) {
        if (cancelled) return;
        loopRequest.current = undefined;
        setPlayhead(undefined);
        setPreviewing(false);
        message(String(error), true);
      }
    }
    void poll();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [previewing, message]);
  useEffect(() => {
    if (previewing) previewButton.current?.focus();
    else if (returnToStaff.current) {
      returnToStaff.current = false;
      staffPreview.current?.focus({ preventScroll: true });
    }
  }, [previewing]);
  useEffect(() => {
    const scroller = gridScroller.current;
    const cell = scroller?.querySelector("[data-playing=true]");
    if (!scroller || !cell) return;
    const bounds = scroller.getBoundingClientRect();
    const target = cell.getBoundingClientRect();
    if (target.left < bounds.left) scroller.scrollLeft += target.left - bounds.left - 8;
    else if (target.right > bounds.right) scroller.scrollLeft += target.right - bounds.right + 8;
  }, [displayedBar, highlightedColumn]);
  useEffect(() => {
    setFret(note?.Fret ?? "");
    const articulation = tabArticulation(note);
    setTechnique(articulation.technique);
    setLink(articulation.link);
    setGraceFret(note?.GraceFret?.trim() ?? "");
    setGraceLink(articulation.graceLink);
  }, [note, selectedSection, selectedBar, selectedColumn, stringIndex]);
  useEffect(() => {
    setDuration(tabDuration(rhythm));
    setDotted(rhythm?.Dotted ?? false);
    setRest(rhythm?.IsRest ?? false);
    setExpression(tabColumnExpression(rhythm));
  }, [rhythm, selectedSection, selectedBar, selectedColumn]);
  useEffect(() => {
    setTitle(track?.Title ?? "");
    setSectionMeter(track?.TimeSignature?.trim() || "4/4");
    setShowStems(track?.ShowRhythmStems !== false);
    setTuningChoice(undefined);
    setPlacement(track ? tabKind(track) : "outro");
    const anchor = track?.InsertAfterLineIndex ?? -1;
    setAfterLine(anchor >= 0 && anchor < score.Lines.length ? anchor : -1);
  }, [track, selectedSection, score.Lines.length]);

  function applySelection(selection: TabSelection) {
    resetGridInput();
    setSection(selection.section);
    setBar(selection.bar);
    setColumn(selection.column);
    setString(selection.string);
    setLoop(selection.loop);
  }

  async function editTab(edit: TabEdit, nextSelection?: (saved: Score, before: TabSelection) => TabSelection) {
    const before: TabSelection = { section: selectedSection, bar: selectedBar, column: selectedColumn,
      string: stringIndex, loop: loopBars ? loop : undefined };
    const edited = await commitTab(edit);
    if (!edited) return;
    const { step } = edited.history;
    if (edited.changed) {
      for (const key of selectionHistory.current.keys()) {
        if (key >= step || key <= step - 50) selectionHistory.current.delete(key);
      }
    }
    if (nextSelection) {
      const after = nextSelection(edited.score, before);
      if (edited.changed) selectionHistory.current.set(step, { before, after });
      applySelection(after);
    }
    return edited.score;
  }

  async function changeHistory(action: HistoryDirection) {
    if (pending || gridWrites.current || !(action === "undo" ? history.canUndo : history.canRedo)) return;
    const gridHadFocus = gridScroller.current?.contains(document.activeElement);
    if (previewing) {
      if (!await stopPreview()) return;
      loopRequest.current = undefined;
      setPreviewing(false);
      setPlayhead(undefined);
    }
    const edited = await moveHistory(action);
    if (!edited) return;
    const step = edited.history.step + (action === "undo" ? 1 : 0);
    const selection = selectionHistory.current.get(step)?.[action === "undo" ? "before" : "after"];
    if (selection) {
      applySelection(selection);
      if (gridHadFocus) focusGridCell(selection.column, selection.string);
    } else resetGridInput();
  }

  const setNote = (value: string) => {
    if (measure) void editTab({
      kind: "setFret", section: selectedSection, bar: selectedBar, column: selectedColumn, stringIndex, fret: value,
    });
  };

  function queueGridEdit(edit: TabEdit) {
    const write = (gridWrites.current ?? Promise.resolve()).then(async () => {
      if (mounted.current) await editTab(edit);
    }).finally(() => {
      if (gridWrites.current === write) gridWrites.current = undefined;
    });
    gridWrites.current = write;
  }

  function typeFret(key: string) {
    const now = performance.now();
    const previous = recentDigit.current;
    const armed = armedConnectionRef.current;
    const pending = armed?.cell === gridCell ? armed.connection : undefined;
    const joined = !pending && previous?.cell === gridCell && now - previous.time < 900
      ? previous.fret + key : "";
    const pair = /^[1-3]\d$/.test(joined) && Number(joined) <= 36;
    const value = pair ? joined : key;
    const connection = key === "x" ? undefined : pending ?? (pair ? previous?.connection : undefined);
    recentDigit.current = { cell: gridCell, fret: value, time: now, connection };
    updateArmedConnection(undefined);
    const position = { section: selectedSection, bar: selectedBar, column: selectedColumn, stringIndex };
    queueGridEdit(connection
      ? { kind: "setConnectedFret", ...position, fret: Number(value),
          grace: connection.kind === "grace" ? { fret: connection.fret, link: connection.link } : undefined }
      : { kind: "setFret", ...position, fret: value });
  }

  function updateArmedConnection(armed: typeof armedConnection) {
    armedConnectionRef.current = armed;
    setArmedConnection(armed);
  }

  function resetGridInput() {
    recentDigit.current = undefined;
    updateArmedConnection(undefined);
  }

  function armConnection(key: string, link: 1 | 2 | 3) {
    const previous = recentDigit.current;
    const fret = previous?.cell === gridCell ? previous.fret : note?.Fret.trim();
    const hasFret = fret !== undefined && /^\d{1,2}$/.test(fret) && Number(fret) <= 36;
    if (!hasFret && fret && fret !== "/") return;
    updateArmedConnection({ cell: gridCell, connection: !hasFret && key === "/"
      ? { kind: "slideIn" }
      : { kind: "grace", fret: hasFret ? fret : "0", link } });
    recentDigit.current = undefined;
  }
  function shiftSlot(insert: boolean) {
    if (!measure || busy) return;
    void editTab({ kind: "shiftSlot", section: selectedSection, bar: selectedBar, column: selectedColumn, insert },
      (saved, before) => ({
        ...before,
        // Ripple edits preserve existing bar boundaries; overflow can only append a new bar.
        loop: before.loop && { ...before.loop, count: saved.TabSections[before.section].Bars.length },
      }));
  }
  async function importFragment() {
    if (!fragment || fragmentBusy || busy) return;
    setFragmentBusy(true);
    try {
      if (fragment.size > 16 * 1024 * 1024) throw Error("六线谱片段不能超过 16 MiB。");
      const text = await fragment.text();
      if (!mounted.current) return;
      if (await editTab({ kind: "importFragment", section: selectedSection, text })) {
        setFragment(undefined); setBar(0); setColumn(0); setString(0);
      }
    } catch (error) {
      message(String(error), true);
    } finally {
      setFragmentBusy(false);
    }
  }
  async function exportFragment(midi = false) {
    if (!track || fragmentBusy || busy) return;
    setFragmentBusy(true);
    try {
      const fragmentTitle = title.trim() || tabTitle(track);
      const name = fragmentTitle.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/, "");
      const bytes = midi
        ? exportTabMidi(fragmentTitle, effectiveBpm, track.TimeSignature || "4/4", previewTone,
          await loadMidiSteps(selectedSection), track.Bars)
        : new TextEncoder().encode(JSON.stringify({ ...track, Title: fragmentTitle, CapoFretOverride: track.CapoFretOverride ?? null }, null, 2));
      if (!mounted.current) return;
      const path = await save({ defaultPath: `${name || "六线谱片段"}.${midi ? "mid" : "xianputab.json"}`,
        filters: [{ name: midi ? "标准 MIDI" : "六线谱片段", extensions: [midi ? "mid" : "json"] }] });
      if (!path || !mounted.current) return;
      await writeFile(path, bytes);
      message(midi ? "已导出当前谱段 MIDI。" : "已导出六线谱片段。");
    } catch (error) {
      message(String(error), true);
    } finally {
      setFragmentBusy(false);
    }
  }
  async function applyBarPattern(pattern: BarPattern) {
    if (busy || !measure) return;
    if (await editTab({ kind: "applyBarPattern", section: selectedSection, bar: selectedBar, pattern })) {
      setPendingPattern(undefined);
      setColumn(0);
    }
  }
  function saveChordMark() {
    if (measure && !busy && chordMarkChanged) {
      void editTab({ kind: "setChordMark", section: selectedSection, bar: selectedBar, column: selectedColumn, text: chordMark });
    }
  }
  const canPreview = !!track?.Bars.length && Number.isInteger(Number(previewBpm))
    && Number(previewBpm) >= SCORE_MIN_BPM && Number(previewBpm) <= SCORE_MAX_BPM;
  const loopEnabled = !!loopBars;
  const nextPreviewSettings = previewing && playingSettings &&
    (playingSettings.countIn !== countIn || (!loopEnabled &&
      (playingSettings.bpm !== effectiveBpm || playingSettings.tone !== previewTone)));

  useEffect(() => {
    const current = loopRequest.current;
    if (!previewing || !loopEnabled || !canPreview || !current ||
      (current.bpm === effectiveBpm && current.tone === previewTone)) return;
    const next = { ...current, revision: current.revision + 1, bpm: effectiveBpm, tone: previewTone };
    loopRequest.current = next;
    setPendingLoopRevision(next.revision);
    void invoke("update_tab_editor_loop", next).catch((error) => {
      if (!mounted.current || loopRequest.current !== next) return;
      setPendingLoopRevision(undefined);
      message(String(error), true);
    });
  }, [previewing, loopEnabled, canPreview, effectiveBpm, previewTone, message]);

  async function togglePreview() {
    if (pending || gridWrites.current) return;
    if (previewing) {
      if (await stopPreview()) {
        loopRequest.current = undefined;
        setPlayhead(undefined);
        setPreviewing(false);
      }
    } else if (canPreview) {
      const settings = { bpm: effectiveBpm, tone: previewTone, countIn };
      const session = `${performance.timeOrigin}-${++nextEditorPreviewSession}`;
      if (await startPreview({ section: selectedSection, loopBars, editorSession: session, ...settings })) {
        loopRequest.current = { session, revision: 0, bpm: settings.bpm, tone: settings.tone };
        setActiveLoopRevision(0);
        setPendingLoopRevision(undefined);
        setPlayingSettings(settings);
        setCountInBeat(undefined);
        returnToStaff.current = true;
        setPreviewing(true);
      }
    }
  }

  function focusGridCell(column: number, string = stringIndex) {
    requestAnimationFrame(() => gridScroller.current
      ?.querySelector<HTMLButtonElement>(`[data-cell="${string}-${column}"]`)?.focus());
  }

  function selectStaffCell(event: MouseEvent<HTMLCanvasElement>, rowIndex: number) {
    if (busy) return false;
    const row = staffRows[rowIndex];
    if (!row) return false;
    const hit = hitTabStaff(row.boxes, staffWidth, row.height, event.currentTarget.getBoundingClientRect(), event.clientX, event.clientY);
    if (!hit) return false;
    if (blockOpen && event.type === "click" && !previewing) {
      if (!sourceBlock) {
        setBlockHint("");
        setBlockPicks((previous) => event.shiftKey
          ? { first: previous?.first ?? Math.max(selectedBar, 0), last: hit.bar }
          : previous && previous.last === undefined ? { ...previous, last: hit.bar } : { first: hit.bar });
      }
    } else if (event.type === "click" && event.shiftKey && !previewing && selectedBar >= 0) {
      const anchor = staffLoopAnchor.current ?? selectedBar;
      setLoop({ section: selectedSection, count: barCount,
        bars: [Math.min(anchor, hit.bar), Math.max(anchor, hit.bar)] });
      staffLoopAnchor.current = anchor;
    } else {
      staffLoopAnchor.current = hit.bar;
    }
    resetGridInput();
    setBar(hit.bar);
    setColumn(hit.column);
    setString(hit.string);
    return true;
  }

  const [sectionSettingsOpen, setSectionSettingsOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<"note" | "rhythm" | "bar">("note");
  const [narrowInspectorOpen, setNarrowInspectorOpen] = useState(false);

  function focusTabField(id: string) {
    if (["tab-duration", "tab-tuplet", "tab-strum"].includes(id)) setInspectorTab("rhythm");
    else if (["tab-meter", "tab-marker", "tab-grid-size", "tab-pattern-options", "tab-ascii", "tab-fragment-file"].includes(id)) setInspectorTab("bar");
    else setInspectorTab("note");
    setNarrowInspectorOpen(true);
    const focus = () => {
      const field = document.getElementById(id);
      if (!field) return;
      const details = field.closest("details");
      if (details) details.open = true;
      field.focus();
    };
    requestAnimationFrame(() => requestAnimationFrame(focus));
  }

  function moveGridCell(key: string, backwards: boolean) {
    let nextBar = selectedBar;
    let nextColumn = selectedColumn;
    const nextString = Math.max(0, Math.min(5, stringIndex
      + Number(key === "ArrowDown") - Number(key === "ArrowUp")));
    const step = key === "ArrowLeft" || backwards ? -1 : 1;
    if (key !== "ArrowUp" && key !== "ArrowDown") {
      nextColumn += step;
      if (nextColumn < 0 && nextBar > 0) {
        nextBar--;
        nextColumn = tabColumns(track, track.Bars[nextBar]) - 1;
      } else if (nextColumn >= columns && nextBar + 1 < track.Bars.length) {
        nextBar++;
        nextColumn = 0;
      } else {
        nextColumn = Math.max(0, Math.min(columns - 1, nextColumn));
      }
    }
    if (key === "Tab" && nextBar === selectedBar && nextColumn === selectedColumn) return false;
    resetGridInput();
    setBar(nextBar);
    setColumn(nextColumn);
    setString(nextString);
    if (document.activeElement !== staffPreview.current) focusGridCell(nextColumn, nextString);
    return true;
  }

  useEffect(() => {
    if (copiedBlock && copiedBlock.track !== track) {
      setCopiedBlock(undefined);
      setBlockPicks(undefined);
      setBlockHint("谱段已改变，请重新选范围。");
    }
  }, [copiedBlock, track]);

  function pickBlockEdge(edge: "first" | "last") {
    if (selectedBar < 0 || busy || sourceBlock) return;
    setBlockHint("");
    setBlockPicks((previous) => edge === "first"
      ? { first: selectedBar, ...(previous?.last !== undefined && { last: previous.last }) }
      : { first: previous?.first ?? selectedBar, last: selectedBar });
  }

  function copyBlock() {
    if (!track || !blockRange || busy) return;
    setCopiedBlock({ track, range: blockRange });
    setBlockHint("");
  }

  async function insertBlock() {
    if (!sourceBlock || busy || selectedBar < 0 || gridWrites.current || blockInsertBusy.current) return;
    blockInsertBusy.current = true;
    const [startBar, endBar] = sourceBlock.range;
    const afterBar = selectedBar;
    const size = endBar - startBar + 1;
    const remapped = loopBars && remapTabLoopForInsertion(loopBars, afterBar, size);
    try {
      const saved = await editTab({ kind: "duplicateBarBlock", section: selectedSection, startBar, endBar, afterBar },
        (result, before) => ({ ...before, bar: afterBar + 1, column: 0,
          loop: remapped ? { section: selectedSection, count: result.TabSections[selectedSection].Bars.length, bars: remapped } : undefined }));
      if (!saved || !mounted.current) return;
      setBlockOpen(false);
      message(`已插入 ${size} 个小节，可一次撤销。${loopBars && !remapped ? "插入点切开了试听循环，请重选 A–B。" : ""}${hasBacking ? "伴奏文件未变，请重新核对同步。" : ""}`);
      focusGridCell(0);
    } finally {
      blockInsertBusy.current = false;
    }
  }

  function copyBar() {
    if (busy || !measure) return;
    setCopiedBar({ source: { ...measure, ColumnCount: columns }, number: selectedBar + 1 });
    focusGridCell(selectedColumn);
  }

  async function pasteBar() {
    if (busy || !measure || !copiedBar) return;
    if (await editTab({ kind: "pasteBar", section: selectedSection, bar: selectedBar, source: copiedBar.source },
      (_, before) => ({ ...before, column: 0 }))) focusGridCell(0);
  }

  async function duplicateBar() {
    if (busy || !measure) return;
    if (await editTab({ kind: "duplicateBar", section: selectedSection, bar: selectedBar },
      (_, before) => ({ ...before, bar: selectedBar + 1, column: 0,
        loop: remapLoopAfterBarEdit(selectedBar + 1, true) }))) focusGridCell(0);
  }

  function remapLoopAfterBarEdit(at: number, insert: boolean): TabLoop | undefined {
    if (!loopBars) return;
    const [start, end] = loopBars;
    if (!insert && start === end && at === start) {
      return;
    }
    const bars: [number, number] = insert
      ? [start + Number(at <= start), end + Number(at <= end)]
      : [start - Number(at < start), end - Number(at <= end)];
    return { section: selectedSection, count: barCount + (insert ? 1 : -1), bars };
  }

  async function insertBar() {
    if (busy) return;
    await editTab({ kind: "insertBar", section: selectedSection, afterBar: selectedBar },
      (_, before) => ({ ...before, bar: selectedBar + 1, column: 0,
        loop: remapLoopAfterBarEdit(selectedBar + 1, true) }));
  }

  async function removeBar() {
    if (busy || barCount <= 1) return;
    await editTab({ kind: "removeBar", section: selectedSection, bar: selectedBar },
      (saved, before) => ({ ...before, bar: Math.min(selectedBar, saved.TabSections[selectedSection].Bars.length - 1),
        column: 0, loop: remapLoopAfterBarEdit(selectedBar, false) }));
  }

  function setCellArticulation(change: { technique: number } | { link: number }) {
    if (!note || busy) return;
    void editTab({ kind: "setArticulation", section: selectedSection, bar: selectedBar,
      column: selectedColumn, stringIndex, ...change });
  }

  function setCellRhythm(change: { duration: number } | { strum: number } | { tuplet: number }) {
    if (busy) return;
    const savedExpression = tabColumnExpression(rhythm);
    const nextExpression = "duration" in change ? undefined : { ...savedExpression, ...change };
    void editTab({ kind: "setRhythm", section: selectedSection, bar: selectedBar, column: selectedColumn,
      duration: "duration" in change ? change.duration : tabDuration(rhythm),
      dotted: !!rhythm?.Dotted, rest: !!rhythm?.IsRest, expression: nextExpression });
  }

  function markLoop() {
    if (!track || !measure || busy || previewing) return;
    if (!loopBars) {
      setLoop({ section: selectedSection, count: barCount, bars: [selectedBar, selectedBar] });
    } else if (loopBars[0] === loopBars[1] && loopBars[0] !== selectedBar) {
      setLoop({ section: selectedSection, count: barCount,
        bars: [Math.min(loopBars[0], selectedBar), Math.max(loopBars[0], selectedBar)] });
    } else {
      setLoop(undefined);
    }
  }

  function updateBarRepeat(change: Partial<Pick<TabBarSettings, "repeatStart" | "repeatEnd" | "repeatCount" | "alternateEnding" | "preserveImportedEnding">>) {
    if (!measure || busy) return;
    void editTab({ kind: "configureBar", section: selectedSection, bar: selectedBar,
      settings: { ...barSettings(measure), ...change } });
  }

  async function moveFret(delta: number) {
    const targetString = stringIndex + delta;
    if (busy || !note || targetString < 0 || targetString > 5) return;
    const edited = await editTab({
      kind: "moveFret", section: selectedSection, bar: selectedBar, column: selectedColumn, stringIndex, targetString,
    });
    if (!edited) return;
    setString(targetString);
    requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(`#tab-editor [data-cell="${targetString}-${selectedColumn}"]`)?.focus());
  }

  return (
    <>
    <Card id="tab-editor" className="panel" onKeyDown={(event) => {
      const key = event.key.toLowerCase();
      if (!event.defaultPrevented && !event.nativeEvent.isComposing && (event.ctrlKey || event.metaKey) && !event.altKey
        && (key === "z" || key === "y")
        && !(event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable], [role=menu]"))) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) void changeHistory(key === "y" || event.shiftKey ? "redo" : "undo");
        return;
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey && ["ArrowUp", "ArrowDown"].includes(event.key)) {
        event.preventDefault();
        void moveFret(event.key === "ArrowUp" ? -1 : 1);
        return;
      }
      if (event.key !== "F5") return;
      event.preventDefault();
      void togglePreview();
    }}>
      <div className="tab-inline-bar flex flex-wrap items-center gap-2 border-b border-border pb-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <label htmlFor="tab-section" className="text-xs font-medium text-muted-foreground">谱段</label>
          <NativeSelect id="tab-section" size="sm" value={selectedSection} disabled={busy || !track} onChange={(event) => {
            resetGridInput();
            setSection(Number(event.target.value)); setBar(0); setColumn(0); setString(0); setLoop(undefined);
          }}>
            {score.TabSections.map((item, index) => <option key={index} value={index}>{tabTitle(item)}</option>)}
          </NativeSelect>
          <Button id="tab-add-section" type="button" size="sm" variant="outline" disabled={busy} onClick={async () => {
            const edited = await editTab({ kind: "addSection" });
            if (edited) { setSection(edited.TabSections.length - 1); setBar(0); setColumn(0); setString(0); }
          }}>＋ 谱段</Button>
          <Button id="tab-add-bar" type="button" size="sm" variant="outline" disabled={busy || !track} onClick={async () => {
            await editTab({ kind: "addBar", section: selectedSection },
              (saved, before) => ({ ...before, bar: saved.TabSections[selectedSection].Bars.length - 1,
                column: 0, string: 0, loop: remapLoopAfterBarEdit(barCount, true) }));
          }}>＋ 小节</Button>
          {track && (
            <Button type="button" size="sm" variant={sectionSettingsOpen ? "secondary" : "outline"}
              aria-expanded={sectionSettingsOpen} onClick={() => setSectionSettingsOpen((open) => !open)}>
              <Settings2 className="size-3.5" aria-hidden="true" />谱段设置
            </Button>
          )}
        </div>
        {(track || previewing) && <div className="tab-actions tab-workbench-preview ml-auto items-center" role="group" aria-label="试听控制">
          <Button ref={previewButton} type="button" size="sm" variant={previewing ? "destructive" : "default"}
            disabled={pending || (!previewing && !canPreview)} onClick={() => void togglePreview()}>
            {previewing ? <Square className="size-3.5" aria-hidden="true" /> : <Play className="size-3.5" aria-hidden="true" />}
            {previewing ? (loopBars ? "停止循环" : "停止试听") : (loopBars ? "循环试听" : "试听")}
          </Button>
          <div className="inline-flex items-center gap-1">
            <label htmlFor="tab-preview-bpm" className="text-xs text-muted-foreground">BPM</label>
            <Button type="button" size="xs" variant="outline" className="h-7 w-7 p-0" aria-label="减慢 5 BPM" disabled={pending}
              onClick={() => setPreviewBpm(String(clampPreviewBpm((Number(previewBpm) || 92) - 5)))}>−</Button>
            <Input id="tab-preview-bpm" type="number" className="h-7 w-16 px-1.5 text-center text-xs" min={SCORE_MIN_BPM} max={SCORE_MAX_BPM} step="1"
              value={previewBpm} disabled={pending}
              onChange={(event) => setPreviewBpm(event.target.value)} />
            <Button type="button" size="xs" variant="outline" className="h-7 w-7 p-0" aria-label="加快 5 BPM" disabled={pending}
              onClick={() => setPreviewBpm(String(clampPreviewBpm((Number(previewBpm) || 92) + 5)))}>＋</Button>
          </div>
          <div role="group" aria-label="练习速度" className="inline-flex items-center gap-0.5 rounded-lg border border-border bg-secondary/50 p-0.5">
            {previewSpeeds.map((speed) => <Button key={speed} type="button" size="xs"
              className="h-6 px-2 text-xs"
              variant={previewSpeed === speed ? "secondary" : "ghost"}
              aria-pressed={previewSpeed === speed} disabled={pending}
              onClick={() => setPreviewSpeed(speed)}>{speed === 100 ? "原速" : speed + "%"}</Button>)}
          </div>
          {canPreview && <output className="text-xs tabular-nums text-muted-foreground">{Math.round(effectiveBpm)} BPM</output>}
          <StudioSelect id="tab-preview-tone" label="六线谱试听音色" value={previewTone} disabled={pending}
            options={guitarTones.map(({ value, label }) => [value, label])}
            onChange={(value) => {
              const nextTone = value as GuitarTone;
              setPreviewTone(nextTone);
              onToneChange?.(nextTone);
            }} />
          <Button type="button" size="sm" variant={countIn ? "secondary" : "outline"} aria-pressed={countIn} disabled={pending}
            title="开始试听时按首个小节的拍号敲一小节预备拍"
            onClick={() => setCountIn(!countIn)}>预备拍</Button>
          <Button type="button" size="sm" variant={loopBars ? "secondary" : "outline"} aria-pressed={!!loopBars} disabled={!measure || busy || previewing}
            title="用当前小节设置 A，换一小节再点设置 B，再次点击清除"
            onClick={markLoop}>{!loopBars ? "A–B 循环" : loopBars[0] === loopBars[1] && selectedBar !== loopBars[0]
              ? "设终点 B" : `循环 ${loopBars[0] + 1}${loopBars[0] !== loopBars[1] ? `–${loopBars[1] + 1}` : ""}`}</Button>
          {track && <Button type="button" size="sm" variant={blockOpen ? "secondary" : "outline"} aria-pressed={blockOpen}
            disabled={busy || barCount < 2} onClick={() => { setBlockOpen(!blockOpen); setBlockPicks(undefined); setCopiedBlock(undefined); setBlockHint(""); }}>
            {blockOpen ? "退出小节块" : "小节块"}
          </Button>}
          {previewing && <span className="text-xs font-medium text-primary">{playhead ? `第 ${playhead.bar + 1} 小节`
            : countInBeat ? `预备拍 ${countInBeat.beat}/${countInBeat.total}` : "启动试听…"}</span>}
          {previewing && pendingLoopRevision !== undefined && activeLoopRevision < pendingLoopRevision &&
            <span className="text-xs text-muted-foreground">新速度/音色将在下轮生效</span>}
          {nextPreviewSettings && <span className="text-xs text-muted-foreground">新设置下次试听生效</span>}
        </div>}
      </div>

      {track && blockOpen && <section className="grid min-w-0 gap-1.5 rounded-lg border border-border bg-secondary/55 px-2 py-1.5"
        aria-label="复制连续小节">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span role="status" className="min-w-0 flex-1 text-xs font-semibold">
            {sourceBlock ? `已复制第 ${sourceBlock.range[0] + 1}–${sourceBlock.range[1] + 1} 小节 · 插到第 ${selectedBar + 1} 小节后`
              : blockPicks?.last !== undefined && !blockRange ? "请选择 2–64 个连续小节"
              : blockRange ? `已选第 ${blockRange[0] + 1}–${blockRange[1] + 1} 小节`
              : blockPicks ? `起点：第 ${blockPicks.first + 1} 小节，请再选终点`
              : "在谱面点选起止小节"}
          </span>
          {!sourceBlock && <>
            <Button type="button" size="sm" variant="outline" onClick={() => pickBlockEdge("first")} disabled={busy}>设当前为起点</Button>
            <Button type="button" size="sm" variant="outline" onClick={() => pickBlockEdge("last")} disabled={busy || !blockPicks}>设当前为终点</Button>
            <Button type="button" size="sm" onClick={copyBlock} disabled={!blockRange || busy}>复制所选小节</Button>
          </>}
          {sourceBlock && <Button type="button" size="sm" onClick={() => void insertBlock()} disabled={busy}>插到当前小节后</Button>}
          {(sourceBlock || blockPicks) && <Button type="button" size="sm" variant="ghost" disabled={busy}
            onClick={() => { setBlockPicks(undefined); setCopiedBlock(undefined); setBlockHint(""); }}>重选</Button>}
        </div>
        <p className="m-0 text-xs text-muted-foreground">{sourceBlock
          ? `先点目标小节，再按插入。不覆盖原小节。${hasBacking ? "伴奏文件不变，插入后需核对同步。" : ""}`
          : androidPractice ? "点两次选范围；也可以用当前小节设起止。"
          : "点两次选范围，也支持 Shift＋点击；不改变 A–B 试听范围。"}</p>
        {blockHint && <p role="status" className="m-0 text-xs text-muted-foreground">{blockHint}</p>}
      </section>}
      {track && sectionSettingsOpen && <form className="grid gap-3 rounded-xl border border-border bg-secondary/45 p-3 sm:grid-cols-2 lg:grid-cols-4" aria-label="谱段设置" onSubmit={(event) => {
        event.preventDefault();
        void editTab({
          kind: "configureSection", section: selectedSection, title,
          placement: placement === "interlude" ? { kind: placement, afterLine } : { kind: placement },
          timeSignature: sectionMeter !== (track.TimeSignature?.trim() || "4/4") ? sectionMeter : undefined,
          showRhythmStems: showStems !== (track.ShowRhythmStems !== false) ? showStems : undefined,
          openStringMidi: tuningChoice && tuningChoice !== tuningPreset
            ? guitarTunings[tuningChoice as keyof typeof guitarTunings]?.midi : undefined,
        });
      }}>
        <label className="grid gap-1 text-xs text-muted-foreground" htmlFor="tab-title">
          谱段名称
          <Input id="tab-title" className="h-8 text-xs" value={title} onChange={(event) => setTitle(event.target.value)} disabled={busy} />
        </label>
        <label className="grid gap-1 text-xs text-muted-foreground" htmlFor="tab-section-meter">
          谱段拍号
          <Input id="tab-section-meter" className="h-8 text-xs" value={sectionMeter} disabled={busy} placeholder="例如 4/4 或 6/8"
            onChange={(event) => setSectionMeter(event.target.value)} />
        </label>
        <label className="grid gap-1 text-xs text-muted-foreground" htmlFor="tab-section-tuning">
          谱段调弦
          <NativeSelect id="tab-section-tuning" size="sm" value={tuningChoice ?? tuningPreset} disabled={busy}
            onChange={(event) => setTuningChoice(event.target.value)}>
            {tuningPreset === "custom" && <option value="custom">原谱调弦（{tuning.map(noteName).join(" ")}）</option>}
            {Object.entries(guitarTunings).map(([key, info]) => <option key={key} value={key}>{info.label}</option>)}
          </NativeSelect>
        </label>
        <label className="grid gap-1 text-xs text-muted-foreground" htmlFor="tab-placement">
          谱段位置
          <NativeSelect id="tab-placement" size="sm" value={placement} disabled={busy} onChange={(event) => {
            const value = event.target.value;
            if (value === "intro" || value === "interlude" || value === "outro") setPlacement(value);
          }}>
            <option value="intro">前奏</option>
            <option value="interlude" disabled={!score.Lines.length}>间奏</option>
            <option value="outro">尾奏</option>
          </NativeSelect>
        </label>
        {placement === "interlude" && (
          <label className="grid gap-1 text-xs text-muted-foreground sm:col-span-2" htmlFor="tab-anchor">
            插在歌词行之后
            <NativeSelect id="tab-anchor" size="sm" value={afterLine} disabled={busy}
              onChange={(event) => setAfterLine(Number(event.target.value))}>
              <option value={-1} disabled>请选择歌词行</option>
              {score.Lines.map((line, index) => <option key={index} value={index}>
                {index + 1} · {line.Text || line.PartTitle || "空行"}
              </option>)}
            </NativeSelect>
          </label>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-2 lg:col-span-4">
          <label className="check text-xs"><Input type="checkbox" className="h-4 w-4" checked={showStems} disabled={busy}
            onChange={(event) => setShowStems(event.target.checked)} />显示节奏符干</label>
          <div className="tab-actions">
            <Button type="submit" size="sm" disabled={busy || (placement === "interlude" && afterLine < 0)}>
              保存谱段
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={busy}
              onClick={() => setDeleteSection(track)}>删除谱段</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setSectionSettingsOpen(false)}>收起</Button>
          </div>
        </div>
        {deleteSection === track && <div className="tab-actions studio-dialog-warning items-center sm:col-span-2 lg:col-span-4" role="group" aria-label="确认删除谱段">
          <span>删除「{tabTitle(track)}」？</span>
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setDeleteSection(undefined)}>取消</Button>
          <Button type="button" size="sm" variant="destructive" disabled={busy} onClick={async () => {
            if (await editTab({ kind: "removeSection", section: selectedSection })) {
              setDeleteSection(undefined);
              setSectionSettingsOpen(false);
            }
          }}>确认删除</Button>
        </div>}
      </form>}

      {measure && <form id="tab-form" className="grid min-w-0 gap-3 lg:grid-cols-[minmax(0,1fr)_316px] lg:items-start" onSubmit={(event) => { event.preventDefault(); setNote(fret); }}>
        {/* Left Main Stage: Bar Strip + Staff Preview + 6-String Grid + Quick Frets */}
        <div className="grid min-w-0 gap-2.5">
        <div className="tab-inline-bar flex flex-wrap items-center gap-1.5">
          <label htmlFor="tab-bar" className="text-xs font-medium text-muted-foreground">小节</label>
          <NativeSelect id="tab-bar" size="sm" value={selectedBar} disabled={busy}
            onChange={(event) => { resetGridInput(); setBar(Number(event.target.value)); setColumn(0); setString(0); }}>
            {options(track.Bars.length)}
          </NativeSelect>
          <Button type="button" size="xs" variant={measure.RepeatStart ? "secondary" : "outline"} aria-pressed={!!measure.RepeatStart} disabled={busy}
            onClick={() => updateBarRepeat({ repeatStart: !measure.RepeatStart })}>||: 起点</Button>
          <Button type="button" size="xs" variant={measure.RepeatEnd ? "secondary" : "outline"} aria-pressed={!!measure.RepeatEnd} disabled={busy}
            onClick={() => updateBarRepeat({ repeatEnd: !measure.RepeatEnd })}>:|| 终点</Button>
          {measure.RepeatEnd && (
            <NativeSelect size="xs" aria-label="当前小节反复次数" value={barSettings(measure).repeatCount} disabled={busy}
              onChange={(event) => updateBarRepeat({ repeatCount: Number(event.target.value) })}>
              {Array.from({ length: 15 }, (_, index) => index + 2).map((count) => <option key={count} value={count}>×{count}</option>)}
            </NativeSelect>
          )}
          <NativeSelect size="xs" aria-label="当前小节反复房号"
            value={barSettings(measure).preserveImportedEnding ? "imported" : barSettings(measure).alternateEnding} disabled={busy}
            onChange={(event) => updateBarRepeat({ alternateEnding: Number(event.target.value), preserveImportedEnding: false })}>
            {barSettings(measure).preserveImportedEnding && <option value="imported" disabled>
              原谱多房号（{Array.from({ length: 8 }, (_, i) => i + 1)
                .filter(pass => ((measure?.AlternateEndingMask ?? 0) & (1 << (pass - 1))) !== 0).join("、")}）
            </option>}
            <option value={0}>无跳房</option><option value={1}>一房</option><option value={2}>二房</option>
          </NativeSelect>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild><Button type="button" size="xs" variant="outline" disabled={busy}>拍号<ChevronDown className="size-3 opacity-70" aria-hidden="true" /></Button></DropdownMenu.Trigger>
            <DropdownMenu.Content className="library-menu" align="start">
              {Array.from(new Set(["", ...timeSignatures, measure.TimeSignature ?? ""])).map((signature) => (
                <DropdownMenu.CheckboxItem key={signature} className="library-menu-item"
                  checked={(measure.TimeSignature ?? "") === signature} onSelect={() => {
                    if ((measure.TimeSignature ?? "") !== signature) void editTab({
                      kind: "configureBar", section: selectedSection, bar: selectedBar,
                      settings: { ...barSettings(measure), timeSignature: signature },
                    });
                  }}>
                  {signature || "沿用段落拍号"}
                  <DropdownMenu.ItemIndicator className="ml-auto">✓</DropdownMenu.ItemIndicator>
                </DropdownMenu.CheckboxItem>
              ))}
              <DropdownMenu.Separator className="library-menu-separator" />
              <DropdownMenu.Item className="library-menu-item" onSelect={() => focusTabField("tab-meter")}>打开小节属性…</DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Root>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild><Button type="button" size="xs" variant="outline" disabled={busy}>模板<ChevronDown className="size-3 opacity-70" aria-hidden="true" /></Button></DropdownMenu.Trigger>
            <DropdownMenu.Content className="library-menu" align="start">
              {barPatterns.map(({ id, label }) => <DropdownMenu.Item key={id} className="library-menu-item" onSelect={() => {
                if (measure.Notes.length || measure.ColumnMetas.length) {
                  setPendingPattern({ measure, id });
                  focusTabField("tab-pattern-options");
                } else void applyBarPattern(id);
              }}>{label}</DropdownMenu.Item>)}
            </DropdownMenu.Content>
          </DropdownMenu.Root>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild><Button type="button" size="xs" variant="outline" disabled={busy || fragmentBusy}>导入/导出<ChevronDown className="size-3 opacity-70" aria-hidden="true" /></Button></DropdownMenu.Trigger>
            <DropdownMenu.Content className="library-menu" align="start">
              <DropdownMenu.Item className="library-menu-item" onSelect={() => focusTabField("tab-ascii")}>导入 ASCII 文本谱…</DropdownMenu.Item>
              <DropdownMenu.Item className="library-menu-item" onSelect={() => focusTabField("tab-fragment-file")}>导入六线谱片段…</DropdownMenu.Item>
              <DropdownMenu.Separator className="library-menu-separator" />
              <DropdownMenu.Item className="library-menu-item" onSelect={() => void exportFragment()}>导出六线谱片段…</DropdownMenu.Item>
              <DropdownMenu.Item className="library-menu-item" disabled={!canPreview} onSelect={() => void exportFragment(true)}>导出标准 MIDI…</DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Root>
          <Button type="button" size="xs" variant="outline"
            disabled={busy || (!measure.Notes.length && !measure.ColumnMetas.length && !(measure.ChordMarks?.length))}
            title="清空当前小节的所有品位、时值与和弦标记（可撤销）"
            onClick={() => {
              void editTab({ kind: "clearBar", section: selectedSection, bar: selectedBar });
            }}>清空小节</Button>
          <Button type="button" size="xs" variant={narrowInspectorOpen ? "secondary" : "outline"}
            className="ml-auto lg:hidden" aria-expanded={narrowInspectorOpen}
            onClick={() => setNarrowInspectorOpen((v) => !v)}>
            <SlidersHorizontal className="size-3.5" aria-hidden="true" />
            {narrowInspectorOpen ? "收起检查器" : "当前格检查器"}
          </Button>
        </div>
        <ContextMenu.Root>
        <ContextMenu.Trigger asChild disabled={busy}>
        <div className="tab-grid-editor grid min-w-0 gap-2" data-score-shortcut-scope onContextMenu={(event) => {
          if (!(event.target instanceof Element) ||
            !event.target.closest("[data-cell], [data-tab-staff]")) event.preventDefault();
        }}
            onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) resetGridInput(); }}
            onKeyDown={(event) => {
              if (event.defaultPrevented || previewing || (pending && !gridWrites.current) || event.altKey || event.nativeEvent.isComposing
                || (event.target !== staffPreview.current && !(event.target instanceof HTMLButtonElement))) return;
              const clipboard = scoreClipboardShortcut(event, macosShell);
              if (clipboard) {
                if (busy) return;
                event.preventDefault();
                if (event.repeat) return;
                if (clipboard === "c") { if (blockOpen) copyBlock(); else copyBar(); }
                if (clipboard === "v") { if (blockOpen) void insertBlock(); else void pasteBar(); }
                if (clipboard === "d") void duplicateBar();
                return;
              }
              if (event.metaKey) return;
              if (!event.ctrlKey && /^[0-9x]$/i.test(event.key)) {
                event.preventDefault();
                if (!event.repeat) typeFret(event.key.toLowerCase());
                return;
              }
              const connection = event.ctrlKey ? undefined : connectionKeys.get(event.key.toLowerCase());
              if (connection) {
                event.preventDefault();
                if (!event.repeat) armConnection(event.key.toLowerCase(), connection);
                return;
              }
              if (event.key === "Escape" && pendingConnection) {
                event.preventDefault();
                event.stopPropagation();
                resetGridInput();
                return;
              }
              const mark = event.ctrlKey ? undefined : columnMarkKeys.get(
                event.code === "Period" && event.shiftKey ? ">" : event.key.toLowerCase(),
              );
              if (mark) {
                event.preventDefault();
                if (!event.repeat) {
                  resetGridInput();
                  queueGridEdit({ kind: "toggleColumnMark", section: selectedSection, bar: selectedBar, column: selectedColumn, mark });
                }
                return;
              }
              const shortcut = event.ctrlKey ? undefined : techniqueKeys.get(event.key.toLowerCase());
              if (shortcut) {
                event.preventDefault();
                if (!event.repeat && (note || gridWrites.current)) {
                  resetGridInput();
                  queueGridEdit({ kind: "cycleNoteTechnique", section: selectedSection, bar: selectedBar,
                    column: selectedColumn, stringIndex, shortcut });
                }
                return;
              }
              if (!event.ctrlKey && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Tab", " "].includes(event.key)) {
                if (moveGridCell(event.key, event.key === "Tab" && event.shiftKey)) {
                  event.preventDefault();
                }
                return;
              }
              if (busy) return;
              if ((event.key === "Insert" && !event.ctrlKey) ||
                (event.key === "Delete" && event.shiftKey && !event.ctrlKey) ||
                (event.key === "Backspace" && event.ctrlKey)) {
                event.preventDefault();
                if (!event.repeat) shiftSlot(event.key === "Insert");
                return;
              }
              if (event.ctrlKey) return;
              if (event.key === "Delete" || event.key === "Backspace") {
                event.preventDefault();
                resetGridInput();
                if (note) setNote("");
              }
            }}>
          <div ref={staffPreview} tabIndex={0} role="group"
            className="tab-staff-preview max-h-[55vh] min-w-0 overflow-x-hidden overflow-y-auto rounded-md border border-border bg-[var(--score-paper)] focus-visible:outline-2 focus-visible:outline-primary"
            aria-label={`整段六线谱，可点格输入品位；当前第 ${selectedBar + 1} 小节，第 ${selectedColumn + 1} 格，${stringIndex + 1} 弦`}>
            {staffRows.map((row, index) => {
              const box = index === activeStaffRow ? row.boxes.find((item) =>
                item.bar === activeStaffBar && activeStaffColumn >= item.first && activeStaffColumn < item.end) : undefined;
              const selectionWidth = box
                ? Math.min(16, tabColumnOffset(box, activeStaffColumn + 1) - tabColumnOffset(box, activeStaffColumn)) : 0;
              return <div key={index} className="relative min-w-0">
                <canvas width={Math.ceil(staffWidth * staffSize.scale)} height={Math.ceil(row.height * staffSize.scale)} data-tab-staff
                  style={{ height: row.height }}
                  ref={(element) => {
                    if (element) staffCanvases.current.set(index, element);
                    else staffCanvases.current.delete(index);
                  }}
                  className="block w-full cursor-crosshair"
                  aria-label={`六线谱第 ${index + 1} 行`}
                  onClick={(event) => {
                    if (selectStaffCell(event, index)) staffPreview.current?.focus({ preventScroll: true });
                  }}
                  onContextMenu={(event) => {
                    if (selectStaffCell(event, index)) staffPreview.current?.focus({ preventScroll: true });
                    else event.preventDefault();
                  }} />
                {shownBlock && row.boxes.filter((part) => part.bar >= shownBlock[0] && part.bar <= shownBlock[1]).map((part) => (
                  <span key={`block-${part.bar}-${part.first}`} aria-hidden="true"
                    className="pointer-events-none absolute rounded-sm border border-amber-600/60 bg-amber-300/20"
                    style={{ left: `${part.left / staffWidth * 100}%`, width: `${part.width / staffWidth * 100}%`,
                      top: part.top - 2, height: part.height + 4 }} />
                ))}
                {loopBars && row.boxes.filter((part) => part.bar >= loopBars[0] && part.bar <= loopBars[1]).map((part) => (
                  <span key={`${part.bar}-${part.first}`} aria-hidden="true"
                    className="pointer-events-none absolute border-y border-primary/35 bg-primary/10"
                    style={{
                      left: `${part.left / staffWidth * 100}%`, width: `${part.width / staffWidth * 100}%`,
                      top: `${(part.top - 4) / row.height * 100}%`,
                      height: `${(part.height + 8) / row.height * 100}%`,
                    }}>
                    {part.bar === loopBars[0] && part.first === 0 &&
                      <span className="absolute -bottom-4 left-1 text-[10px] font-semibold text-primary">A</span>}
                    {loopBars[0] !== loopBars[1] && part.bar === loopBars[1] &&
                      part.end === tabColumns(track, track.Bars[part.bar]) &&
                      <span className="absolute -bottom-4 right-1 text-[10px] font-semibold text-primary">B</span>}
                  </span>
                ))}
                {box && <span aria-hidden="true" className={previewing
                  ? "pointer-events-none absolute w-0.5 -translate-x-1/2 bg-primary"
                  : "pointer-events-none absolute h-2.5 -translate-x-1/2 -translate-y-1/2 rounded-[2px] border border-primary"}
                  style={{
                    left: `${(box.left + tabColumnOffset(box, activeStaffColumn + .5)) / staffWidth * 100}%`,
                    width: previewing ? undefined : selectionWidth,
                    top: `${(previewing ? box.top - 5 : box.top + stringIndex * box.height / 5) / row.height * 100}%`,
                    height: previewing ? `${(box.height + 10) / row.height * 100}%` : undefined,
                  }} />}
              </div>;
            })}
          </div>
          <div className="tab-grid-scroll" ref={gridScroller}>
          <div className="tab-note-grid" style={{ gridTemplateColumns: `3rem repeat(${displayedColumns}, 2.25rem)` }}
            aria-label={`第 ${displayedBar + 1} 小节六线谱网格`}>
            <span />
            {Array.from({ length: displayedColumns }, (_, index) => <span className="tab-grid-count" key={index}>{index + 1}</span>)}
            {[{ label: "和弦", marks: displayedChordMarks }, { label: "节奏", marks: displayedColumnMarks }].map(({ label, marks }) =>
              Array.from(marks.values()).some(Boolean) && <div className="tab-grid-string" key={label}>
                <span className="text-xs">{label}</span>
                {Array.from({ length: displayedColumns }, (_, index) => {
                  const mark = marks.get(index);
                  return <span className="truncate px-0.5 text-xs" key={index} title={mark}>{mark}</span>;
                })}
              </div>)}
            {Array.from({ length: 6 }, (_, index) => <div className="tab-grid-string" key={index}>
              <span title={`第 ${index + 1} 弦空弦音`} className="text-xs">{index + 1} 弦 {noteName(tuning[5 - index])}</span>
              {Array.from({ length: displayedColumns }, (_, cell) => {
                const item = displayedNotes.get(`${index}-${cell}`);
                const articulation = tabArticulation(item);
                const technique = tabTechniques[articulation.technique];
                const grace = item?.GraceFret ? `${item.GraceFret} ${connectionLabels[articulation.graceLink as keyof typeof connectionLabels]}` : "";
                const annotation = [grace, technique].filter(Boolean).join(" · ");
                const active = !previewing && selectedColumn === cell && stringIndex === index;
                return <button type="button" key={cell} disabled={busy && !gridWrites.current} className="tab-grid-cell" aria-pressed={active}
                  data-cell={`${index}-${cell}`} data-playing={highlightedColumn === cell || undefined} tabIndex={active ? 0 : -1}
                  aria-label={`第 ${cell + 1} 格，${index + 1} 弦${item ? `，${item.Fret}` : ""}${annotation ? `，${annotation}` : ""}`}
                  title={annotation || undefined}
                  onContextMenu={() => { resetGridInput(); setColumn(cell); setString(index); }}
                  onClick={() => { resetGridInput(); setColumn(cell); setString(index); }}>
                  {item && <span>{item.Fret}{annotation && <small className="tab-grid-technique" aria-hidden="true">{annotation}</small>}</span>}
                </button>;
              })}
            </div>)}
          </div>
        </div>
        </div>
        </ContextMenu.Trigger>
        <ContextMenu.Content className="library-menu" collisionPadding={8}>
          <ContextMenu.Item className="library-menu-item" onSelect={() => focusTabField("tab-fret")}>编辑品位…</ContextMenu.Item>
          {androidPractice ? <>
            <ContextMenu.Item className="library-menu-item" disabled={!note} onSelect={() => focusTabField("tab-technique")}>演奏技巧…</ContextMenu.Item>
            <ContextMenu.Item className="library-menu-item" disabled={!note} onSelect={() => focusTabField("tab-link")}>连接下一音…</ContextMenu.Item>
            <ContextMenu.Item className="library-menu-item" onSelect={() => focusTabField("tab-duration")}>完整节奏设置…</ContextMenu.Item>
          </> : <>
          <ContextMenu.Sub>
            <ContextMenu.SubTrigger className="library-menu-item" disabled={!note}>演奏技巧 ›</ContextMenu.SubTrigger>
            <ContextMenu.SubContent className="library-menu max-h-[60vh] overflow-auto" sideOffset={4}>
              {tabTechniques.map((label, value) => <ContextMenu.CheckboxItem key={value} className="library-menu-item"
                checked={currentArticulation.technique === value} onSelect={() => setCellArticulation({ technique: value })}>
                {label || "无技巧"}<ContextMenu.ItemIndicator className="ml-auto">✓</ContextMenu.ItemIndicator>
              </ContextMenu.CheckboxItem>)}
              <ContextMenu.Separator className="library-menu-separator" />
              <ContextMenu.Item className="library-menu-item" onSelect={() => focusTabField("tab-grace-fret")}
                disabled={!pitchedNote && !savedGraceFret}>设置装饰音…</ContextMenu.Item>
            </ContextMenu.SubContent>
          </ContextMenu.Sub>
          <ContextMenu.Sub>
            <ContextMenu.SubTrigger className="library-menu-item" disabled={!note}>连接下一音 ›</ContextMenu.SubTrigger>
            <ContextMenu.SubContent className="library-menu" sideOffset={4}>
              {tabLinkOptions.map((label, value) => <ContextMenu.CheckboxItem key={value} className="library-menu-item"
                checked={currentArticulation.link === value} onSelect={() => setCellArticulation({ link: value })}>
                {label || "无连接"}<ContextMenu.ItemIndicator className="ml-auto">✓</ContextMenu.ItemIndicator>
              </ContextMenu.CheckboxItem>)}
            </ContextMenu.SubContent>
          </ContextMenu.Sub>
          <ContextMenu.Sub>
            <ContextMenu.SubTrigger className="library-menu-item">拍位节奏 ›</ContextMenu.SubTrigger>
            <ContextMenu.SubContent className="library-menu" sideOffset={4}>
              {[0, 1, 2, 4, 8, 16, 32, 64].map((value) => <ContextMenu.CheckboxItem key={value} className="library-menu-item"
                checked={tabDuration(rhythm) === value} onSelect={() => setCellRhythm({ duration: value })}>
                {value === 0 ? "自动时值" : value === 1 ? "全音符" : `${value} 分音符`}
                <ContextMenu.ItemIndicator className="ml-auto">✓</ContextMenu.ItemIndicator>
              </ContextMenu.CheckboxItem>)}
              <ContextMenu.Separator className="library-menu-separator" />
              <ContextMenu.CheckboxItem className="library-menu-item" checked={!!rhythm?.Dotted}
                onSelect={() => queueGridEdit({ kind: "toggleColumnMark", section: selectedSection, bar: selectedBar,
                  column: selectedColumn, mark: "dotted" })}>
                附点<ContextMenu.ItemIndicator className="ml-auto">✓</ContextMenu.ItemIndicator>
              </ContextMenu.CheckboxItem>
              {([
                ["accent", "重音"], ["palmMute", "掌根闷音 P.M."], ["letRing", "延响 let ring"],
              ] as const).map(([mark, label]) => <ContextMenu.CheckboxItem key={mark} className="library-menu-item"
                disabled={!!rhythm?.IsRest} checked={tabColumnExpression(rhythm)[mark]}
                onSelect={() => queueGridEdit({ kind: "toggleColumnMark", section: selectedSection, bar: selectedBar,
                  column: selectedColumn, mark })}>
                {label}<ContextMenu.ItemIndicator className="ml-auto">✓</ContextMenu.ItemIndicator>
              </ContextMenu.CheckboxItem>)}
              <ContextMenu.Sub>
                <ContextMenu.SubTrigger className="library-menu-item">扫弦与琶音 ›</ContextMenu.SubTrigger>
                <ContextMenu.SubContent className="library-menu" sideOffset={4}>
                  {tabStrumOptions.map((label, value) => <ContextMenu.CheckboxItem key={value} className="library-menu-item"
                    disabled={!!rhythm?.IsRest} checked={tabColumnExpression(rhythm).strum === value}
                    onSelect={() => setCellRhythm({ strum: value })}>
                    {label}<ContextMenu.ItemIndicator className="ml-auto">✓</ContextMenu.ItemIndicator>
                  </ContextMenu.CheckboxItem>)}
                </ContextMenu.SubContent>
              </ContextMenu.Sub>
              <ContextMenu.Sub>
                <ContextMenu.SubTrigger className="library-menu-item">连音组 ›</ContextMenu.SubTrigger>
                <ContextMenu.SubContent className="library-menu" sideOffset={4}>
                  {[0, 2, 3, 4, 5, 6, 7].map((value) => <ContextMenu.CheckboxItem key={value} className="library-menu-item"
                    checked={tabColumnExpression(rhythm).tuplet === value} onSelect={() => setCellRhythm({ tuplet: value })}>
                    {value ? `${value} 连音` : "无连音组"}<ContextMenu.ItemIndicator className="ml-auto">✓</ContextMenu.ItemIndicator>
                  </ContextMenu.CheckboxItem>)}
                </ContextMenu.SubContent>
              </ContextMenu.Sub>
              <ContextMenu.Item className="library-menu-item" onSelect={() => focusTabField("tab-duration")}>完整节奏设置…</ContextMenu.Item>
            </ContextMenu.SubContent>
          </ContextMenu.Sub>
          </>}
          <ContextMenu.Item className="library-menu-item" onSelect={() => focusTabField("tab-chord-mark")}>和弦标记…</ContextMenu.Item>
          <ContextMenu.Item className="library-menu-item" disabled={!note} onSelect={() => setNote("")}>删除音符</ContextMenu.Item>
          <ContextMenu.Separator className="library-menu-separator" />
          <ContextMenu.Item className="library-menu-item" onSelect={() => shiftSlot(true)}>插入拍位，后续右移</ContextMenu.Item>
          <ContextMenu.Item className="library-menu-item" onSelect={() => shiftSlot(false)}>删除拍位，后续左移</ContextMenu.Item>
          <ContextMenu.Separator className="library-menu-separator" />
          <ContextMenu.Item className="library-menu-item" onSelect={copyBar}>复制小节</ContextMenu.Item>
          <ContextMenu.Item className="library-menu-item" disabled={!copiedBar} onSelect={() => void pasteBar()}>粘贴小节</ContextMenu.Item>
          <ContextMenu.Item className="library-menu-item" onSelect={() => void duplicateBar()}>复制并追加小节</ContextMenu.Item>
          <ContextMenu.Item className="library-menu-item" onSelect={() => void insertBar()}>后插空白小节</ContextMenu.Item>
          <ContextMenu.Item className="library-menu-item" disabled={barCount <= 1} onSelect={() => void removeBar()}>删除本小节</ContextMenu.Item>
        </ContextMenu.Content>
        </ContextMenu.Root>
        <div className="tab-actions items-center">
          <strong className="text-xs">第 {selectedBar + 1} 小节 · 第 {selectedColumn + 1} 格 · {stringIndex + 1} 弦</strong>
          {pendingConnection && <span role="status" className="rounded bg-accent px-1.5 py-0.5 text-xs text-accent-foreground">{pendingConnection.kind === "slideIn"
            ? "滑入 · 输入主音品位"
            : `${pendingConnection.fret} 品 ${connectionLabels[pendingConnection.link]} · 输入主音品位`}</span>}
          <div className="flex flex-wrap items-center gap-1">
            {[0, 1, 2, 3, 4, 5, 7, 9, 12, "x"].map((value) =>
              <Button type="button" key={value} size="xs" variant="outline" className="h-7 min-w-7 px-2 font-mono text-xs" disabled={busy}
                onClick={() => setNote(String(value))}>{value}</Button>)}
          </div>
        </div>
        {androidPractice && <div className="tab-actions" aria-label="触屏音符操作">
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => focusTabField("tab-fret")}>编辑品位</Button>
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => focusTabField("tab-duration")}>节奏设置</Button>
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => focusTabField("tab-chord-mark")}>和弦标记</Button>
          <Button type="button" size="sm" variant="outline" disabled={busy || !note} onClick={() => setNote("")}>删除音符</Button>
        </div>}
        <div className="tab-actions">
          <Button type="button" size="xs" variant="outline" disabled={busy} title="Insert，后续内容跨小节右移"
            onClick={() => shiftSlot(true)}>插入一格</Button>
          <Button type="button" size="xs" variant="outline" disabled={busy} title="Shift+Delete，后续内容跨小节左移"
            onClick={() => shiftSlot(false)}>删除本格</Button>
          <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => void insertBar()}>后插小节</Button>
          <Button type="button" size="xs" variant="outline" disabled={busy} title={`${shortcutKey}+C`} onClick={copyBar}>复制小节</Button>
          <Button type="button" size="xs" variant="outline" disabled={busy || !copiedBar}
            title={copiedBar ? `用第 ${copiedBar.number} 小节覆盖当前小节，保留源网格（${shortcutKey}+V）` : "先复制小节"}
            onClick={() => void pasteBar()}>粘贴小节</Button>
          <Button type="button" size="xs" variant="outline" disabled={busy} title={`${shortcutKey}+D`}
            onClick={() => void duplicateBar()}>复制并追加</Button>
          <Button type="button" size="xs" variant="outline" disabled={busy || barCount <= 1} onClick={() => void removeBar()}>删除本节</Button>
        </div>
        {patternToConfirm && <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-secondary/50 p-2 text-xs">
          <span>套用「{barPatterns.find(({ id }) => id === patternToConfirm)?.label}」会替换本小节的音符和节奏标记（可撤销）。</span>
          <Button type="button" size="xs" disabled={busy} onClick={() => void applyBarPattern(patternToConfirm)}>替换本小节</Button>
          <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => setPendingPattern(undefined)}>取消</Button>
        </div>}
        </div>

        {/* Right Current-Cell Inspector (always visible on wide, toggleable on narrow) */}
        <aside aria-label="当前格属性检查器"
          className={`${narrowInspectorOpen ? "grid" : "hidden"} gap-3 rounded-xl border border-border bg-secondary/35 p-3 lg:grid`}>
          <div role="tablist" aria-label="检查器分区" className="grid grid-cols-3 gap-1 rounded-lg bg-secondary p-1">
            {([
              ["note", "音符技巧"],
              ["rhythm", "节奏表情"],
              ["bar", "小节工具"],
            ] as const).map(([key, label]) => (
              <button key={key} type="button" role="tab" aria-selected={inspectorTab === key}
                className={`cursor-pointer rounded-md px-2 py-1.5 text-xs font-medium transition-colors ${inspectorTab === key ? "bg-card text-foreground shadow-2xs" : "text-muted-foreground hover:text-foreground"}`}
                onClick={() => setInspectorTab(key)}>
                {label}
              </button>
            ))}
          </div>

          {inspectorTab === "note" && (
            <div className="grid gap-2.5">
              <div className="tab-address">
                <div className="grid gap-1">
                  <label htmlFor="tab-column" className="text-xs text-muted-foreground">列</label>
                  <NativeSelect id="tab-column" size="sm" value={selectedColumn} disabled={busy}
                    onChange={(event) => setColumn(Number(event.target.value))}>{options(columns)}</NativeSelect>
                </div>
                <div className="grid gap-1">
                  <label htmlFor="tab-string" className="text-xs text-muted-foreground">弦</label>
                  <NativeSelect id="tab-string" size="sm" value={stringIndex} disabled={busy}
                    onChange={(event) => setString(Number(event.target.value))}>{options(6, " 弦")}</NativeSelect>
                </div>
              </div>
              <div className="grid gap-1">
                <label htmlFor="tab-fret" className="text-xs text-muted-foreground">品位（0–36，x 闷音）</label>
                <div className="flex gap-1.5">
                  <Input id="tab-fret" className="h-8 text-xs" value={fret} disabled={busy} placeholder="0–36，x 为闷音"
                    onChange={(event) => setFret(event.target.value)} />
                  <Button type="submit" size="sm" disabled={busy}>写入</Button>
                  <Button id="tab-erase" type="button" size="sm" variant="outline" disabled={busy || !note}
                    onClick={() => setNote("")}>清除</Button>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <Button type="button" size="xs" variant="outline" disabled={busy || !note || stringIndex === 0}
                  onClick={() => void moveFret(-1)}>同音换高弦</Button>
                <Button type="button" size="xs" variant="outline" disabled={busy || !note || stringIndex === 5}
                  onClick={() => void moveFret(1)}>同音换低弦</Button>
              </div>
              {note ? (
                <div className="grid gap-2 border-t border-border pt-2.5">
                  <div className="grid gap-1">
                    <label htmlFor="tab-technique" className="text-xs text-muted-foreground">演奏技巧</label>
                    <NativeSelect id="tab-technique" size="sm" value={technique} disabled={busy}
                      onChange={(event) => setTechnique(Number(event.target.value))}>
                      {tabTechniques.map((label, value) => <option key={value} value={value}>{label || "无"}</option>)}
                    </NativeSelect>
                  </div>
                  <div className="grid gap-1">
                    <label htmlFor="tab-link" className="text-xs text-muted-foreground">连到同弦下一音</label>
                    <NativeSelect id="tab-link" size="sm" value={link} disabled={busy}
                      onChange={(event) => setLink(Number(event.target.value))}>
                      {tabLinkOptions.map((label, value) => <option key={value} value={value}>{label || "无"}</option>)}
                    </NativeSelect>
                  </div>
                  {(pitchedNote || savedGraceFret) && (
                    <div className="grid grid-cols-2 gap-1.5">
                      <label className="grid gap-1 text-xs text-muted-foreground" htmlFor="tab-grace-fret">
                        装饰音品位
                        <Input id="tab-grace-fret" className="h-8 text-xs" inputMode="numeric" placeholder="留空移除" value={graceFret}
                          disabled={busy} aria-invalid={!validGrace} onChange={(event) => setGraceFret(event.target.value)} />
                      </label>
                      <label className="grid gap-1 text-xs text-muted-foreground" htmlFor="tab-grace-link">
                        装饰音接入
                        <NativeSelect id="tab-grace-link" size="sm" value={graceLink} disabled={busy || !graceText || !validGrace}
                          onChange={(event) => setGraceLink(Number(event.target.value))}>
                          <option value={3}>滑入 S</option>
                          <option value={1}>击入 H</option>
                          <option value={2}>勾入 P</option>
                          <option value={4}>连线</option>
                        </NativeSelect>
                      </label>
                    </div>
                  )}
                  <Button type="button" size="sm" variant="outline" disabled={busy || !validGrace ||
                    (technique === currentArticulation.technique && link === currentArticulation.link && !graceChanged)}
                    onClick={() => {
                      void editTab({
                        kind: "setArticulation", section: selectedSection, bar: selectedBar, column: selectedColumn, stringIndex,
                        technique: technique === currentArticulation.technique ? undefined : technique,
                        link: link === currentArticulation.link ? undefined : link,
                        grace: graceChanged ? { fret: graceText, link: graceLink } : undefined,
                      });
                    }}>保存演奏标记</Button>
                </div>
              ) : (
                <p className="rounded-lg border border-dashed border-border px-2.5 py-2 text-xs text-muted-foreground">
                  选中或录入音符后，可在此设置推弦、揉弦、击勾滑与装饰音。
                </p>
              )}
              <div className="grid gap-1 border-t border-border pt-2.5">
                <label htmlFor="tab-chord-mark" className="text-xs text-muted-foreground">本列和弦标记</label>
                <div className="flex gap-1.5">
                  <Input id="tab-chord-mark" className="h-8 min-w-0 flex-1 text-xs" value={chordMark} disabled={busy}
                    placeholder="如 C、Am7，留空移除" maxLength={32}
                    onChange={(event) => setChordMark(event.target.value)} onKeyDown={(event) => {
                      if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                        event.preventDefault();
                        saveChordMark();
                      }
                    }} />
                  <Button type="button" size="sm" variant="outline" disabled={busy || !chordMarkChanged} onClick={saveChordMark}>保存</Button>
                </div>
              </div>
            </div>
          )}

          {inspectorTab === "rhythm" && (
            <div className="grid gap-2.5">
              <div className="grid gap-1">
                <label htmlFor="tab-duration" className="text-xs text-muted-foreground">本列时值</label>
                <NativeSelect id="tab-duration" size="sm" value={duration} disabled={busy}
                  onChange={(event) => setDuration(Number(event.target.value))}>
                  <option value={0}>自动</option>
                  <option value={1}>全音符</option>
                  <option value={2}>二分音符</option>
                  {[4, 8, 16, 32, 64].map((value) => <option key={value} value={value}>{value} 分音符</option>)}
                </NativeSelect>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <label className="check text-xs"><Input type="checkbox" className="h-4 w-4" checked={dotted} disabled={busy}
                  onChange={(event) => setDotted(event.target.checked)} />附点</label>
                <label className="check text-xs"><Input type="checkbox" className="h-4 w-4" checked={rest} disabled={busy}
                  onChange={(event) => setRest(event.target.checked)} />休止（清空本列）</label>
              </div>
              <div className="grid gap-1">
                <label htmlFor="tab-tuplet" className="text-xs text-muted-foreground">本列连音组</label>
                <NativeSelect id="tab-tuplet" size="sm" value={expression.tuplet} disabled={busy}
                  onChange={(event) => setExpression({ ...expression, tuplet: Number(event.target.value) })}>
                  <option value={0}>无连音组</option>
                  {[2, 3, 4, 5, 6, 7].map((value) => <option key={value} value={value}>{value} 连音</option>)}
                </NativeSelect>
              </div>
              <div className="grid gap-1">
                <label htmlFor="tab-strum" className="text-xs text-muted-foreground">本列扫弦与琶音</label>
                <NativeSelect id="tab-strum" size="sm" value={expression.strum} disabled={busy || rest}
                  onChange={(event) => setExpression({ ...expression, strum: Number(event.target.value) })}>
                  {tabStrumOptions.map((label, value) => <option key={value} value={value}>{label}</option>)}
                </NativeSelect>
              </div>
              <div className="grid gap-1.5 border-t border-border pt-2">
                <label className="check text-xs"><Input type="checkbox" className="h-4 w-4" checked={expression.accent} disabled={busy || rest}
                  onChange={(event) => setExpression({ ...expression, accent: event.target.checked })} />重音</label>
                <label className="check text-xs"><Input type="checkbox" className="h-4 w-4" checked={expression.palmMute} disabled={busy || rest}
                  onChange={(event) => setExpression({ ...expression, palmMute: event.target.checked })} />掌根闷音 P.M.</label>
                <label className="check text-xs"><Input type="checkbox" className="h-4 w-4" checked={expression.letRing} disabled={busy || rest}
                  onChange={(event) => setExpression({ ...expression, letRing: event.target.checked })} />延响 let ring</label>
              </div>
              <Button type="button" size="sm" disabled={busy}
                onClick={() => void editTab({
                  kind: "setRhythm", section: selectedSection, bar: selectedBar, column: selectedColumn,
                  duration, dotted, rest, expression: expressionChanged ? expression : undefined,
                })}>保存本列节奏</Button>
            </div>
          )}

          {inspectorTab === "bar" && (
            <div className="grid gap-2.5 text-xs">
              <div className="grid gap-1.5">
                <label htmlFor="tab-grid-size" className="text-muted-foreground">网格格数</label>
                <div className="flex flex-wrap gap-1.5">
                  <NativeSelect size="sm" aria-label="网格调整范围" value={wholeGrid ? "section" : "bar"} disabled={busy}
                    onChange={(event) => setWholeGrid(event.target.value === "section")}>
                    <option value="bar">当前小节</option><option value="section">整个谱段</option>
                  </NativeSelect>
                  <Input id="tab-grid-size" type="number" min={wholeGrid ? 4 : 1} max={64} className="h-8 w-16 text-xs"
                    value={gridValue} disabled={busy} onChange={(event) => {
                      setGridColumns(event.target.value); setConfirmTrim(false);
                    }} />
                  <Button type="button" size="sm" variant="outline" disabled={busy || !validGridSize} onClick={async () => {
                    if (trimmedBars && !confirmTrim) { setConfirmTrim(true); return; }
                    if (await editTab({ kind: "resizeGrid", section: selectedSection, bar: wholeGrid ? undefined : selectedBar, columns: requestedColumns })) {
                      setColumn((position) => Math.min(position, requestedColumns - 1));
                    }
                  }}>{confirmTrim ? "确认裁切" : "应用"}</Button>
                </div>
                {confirmTrim && <p className="text-xs text-muted-foreground" role="status">
                  {trimmedBars} 个小节超出新格数的内容将被移除（可撤销）。
                </p>}
              </div>
              <div className="grid grid-cols-2 gap-1.5 border-t border-border pt-2">
                <label className="grid gap-1 text-muted-foreground" htmlFor="tab-marker">
                  小节标记
                  <Input id="tab-marker" className="h-8 text-xs" value={settings.marker} disabled={busy}
                    onChange={(event) => setSettings({ ...settings, marker: event.target.value })} />
                </label>
                <label className="grid gap-1 text-muted-foreground" htmlFor="tab-meter">
                  小节拍号
                  <Input id="tab-meter" className="h-8 text-xs" list="tab-meter-presets" value={settings.timeSignature} disabled={busy} placeholder="沿用段拍号"
                    onChange={(event) => setSettings({ ...settings, timeSignature: event.target.value })} />
                </label>
                <datalist id="tab-meter-presets">
                  {timeSignatures.map((signature) => <option key={signature} value={signature} />)}
                </datalist>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" size="xs" variant="outline" disabled={busy}
                  onClick={() => void editTab({ kind: "configureBar", section: selectedSection, bar: selectedBar, settings })}>
                  保存小节属性
                </Button>
                {settings.timeSignature && (
                  <Button type="button" size="xs" variant="ghost" disabled={busy}
                    onClick={() => setSettings({ ...settings, timeSignature: "" })}>沿用段拍号</Button>
                )}
              </div>
              <div id="tab-pattern-options" className="grid gap-1.5 border-t border-border pt-2">
                <span className="font-medium text-foreground">小节节奏模板</span>
                <div className="flex flex-wrap gap-1.5">
                  {barPatterns.map(({ id, label }) => <Button key={id} type="button" size="xs" variant="outline"
                    disabled={busy} onClick={() => measure.Notes.length || measure.ColumnMetas.length
                      ? setPendingPattern({ measure, id }) : void applyBarPattern(id)}>{label}</Button>)}
                </div>
              </div>
              <div className="grid gap-1.5 border-t border-border pt-2">
                <label htmlFor="tab-ascii" className="font-medium text-foreground">导入 ASCII 文本谱</label>
                <Textarea id="tab-ascii" className="min-h-20 font-mono text-xs"
                  placeholder="e|---0---|"
                  value={ascii} disabled={busy} onChange={(event) => setAscii(event.target.value)} />
                <Button className="justify-self-start" type="button" size="xs" variant="outline" disabled={busy || !ascii.trim()}
                  onClick={async () => {
                    if (await editTab({ kind: "importAscii", section: selectedSection, text: ascii })) {
                      setAscii(""); setBar(0); setColumn(0); setString(0);
                    }
                  }}>导入并替换本谱段</Button>
              </div>
              <div className="grid gap-1.5 border-t border-border pt-2">
                <span className="font-medium text-foreground">六线谱片段导入与导出</span>
                <Input id="tab-fragment-file" type="file" className="h-8 text-xs" aria-label="选择六线谱片段" accept=".json,application/json" disabled={busy || fragmentBusy}
                  onChange={(event) => {
                    setFragment(event.currentTarget.files?.[0]);
                    event.currentTarget.value = "";
                  }} />
                {fragment && <span className="truncate text-xs text-muted-foreground">{fragment.name}</span>}
                <div className="flex flex-wrap gap-1.5">
                  <Button type="button" size="xs" variant="outline" disabled={busy || fragmentBusy || !fragment}
                    onClick={() => void importFragment()}>导入片段</Button>
                  <Button type="button" size="xs" variant="outline" disabled={busy || fragmentBusy}
                    onClick={() => void exportFragment()}>导出片段</Button>
                  <Button type="button" size="xs" variant="outline" disabled={busy || !canPreview}
                    onClick={() => void exportFragment(true)}>导出 MIDI</Button>
                </div>
              </div>
            </div>
          )}
        </aside>
      </form>}
    </Card>
    <footer className="tab-workbench-footer">
      <span className="text-xs">修改即时保存</span>
      <div className="ml-auto flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" disabled={pending || !history.canUndo}
          onClick={() => void changeHistory("undo")}>撤销</Button>
        <Button type="button" size="sm" variant="outline" disabled={pending || !history.canRedo}
          onClick={() => void changeHistory("redo")}>重做</Button>
        <Button type="button" size="sm" disabled={pending} onClick={close}>完成</Button>
      </div>
    </footer>
    </>
  );
}
