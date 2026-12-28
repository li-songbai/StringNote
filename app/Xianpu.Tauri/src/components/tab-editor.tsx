import { usePlatform } from "@/platform";
import { scoreClipboardShortcut } from "@/platform/macos";
import { releaseAndroidAudio, subscribeAndroidBeforePause } from "@/platform/android";
import { invoke } from "@tauri-apps/api/core";
import { ChevronDown, SlidersHorizontal } from "lucide-react";
import { ContextMenu, DropdownMenu } from "radix-ui";
import { chooseSaveDestination as save } from "@/platform/file-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { NativeSelect } from "@/components/ui/native-select";
import type { Score } from "@/score";
import { type GuitarTone, type Message, type ScoreState, type TabBarSettings, type TabEdit } from "@/session";
import { tabArticulation, tabColumnExpression, tabColumnMark, tabColumns, tabDuration, tabTechniques, tabTitle, tabTuning } from "@/tab";
import { guitarTunings, noteName } from "@/tunings";
import { exportTabMidi, type TabMidiStep } from "@/midi-export";
import type { TabBar, TabSection } from "@/tab";
import { normalizeTabBlock, remapTabLoopForInsertion } from "@/tab-block";
import { BACKING_MAX_BPM, BACKING_MIN_BPM, SCORE_MAX_BPM, SCORE_MIN_BPM } from "@/backing-tempo";
import { TabBlockBar } from "./tab-editor/tab-block-bar";
import { TabContextMenuContent } from "./tab-editor/tab-context-menu";
import {
  barPatterns,
  barSettings,
  clampPreviewBpm,
  columnMarkKeys,
  connectionKeys,
  connectionLabels,
  options,
  techniqueKeys,
  timeSignatures,
  type BarPattern,
  type FretConnection,
  type HistoryDirection,
  type TabLoop,
  type TabPreviewStatus,
  type TabSelection,
} from "./tab-editor/tab-editor-utils";
import { TabInspector } from "./tab-editor/tab-inspector";
import { TabSectionSettings } from "./tab-editor/tab-section-settings";
import { TabStaffPreview } from "./tab-editor/tab-staff-preview";
import { TabToolbar } from "./tab-editor/tab-toolbar";

let nextEditorPreviewSession = 0;

export function TabEditor({ score, busy: editingBusy, commitTab, history, moveHistory, close,
  startPreview, stopPreview, previewGeneration, loadMidiSteps, message, initialSection = 0, initialBar = 0, initialTone = "steel", onToneChange, hasBacking = false, onBusyChange }: {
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
  previewGeneration: { readonly current: number | undefined };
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
  const [pendingPattern, setPendingPattern] = useState<{ measure: TabBar; id: BarPattern }>();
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
  const [showStems, setShowStems] = useState(true);
  const [countIn, setCountIn] = useState(false);
  const [previewBpm, setPreviewBpm] = useState(String(clampPreviewBpm(score.Bpm && score.Bpm > 0 ? score.Bpm : 92)));
  const [previewSpeed, setPreviewSpeed] = useState(100);
  const effectiveBpm = Math.min(BACKING_MAX_BPM, Math.max(BACKING_MIN_BPM, Number(previewBpm) * previewSpeed / 100));
  const [previewTone, setPreviewTone] = useState<GuitarTone>(initialTone);
  const [playingSettings, setPlayingSettings] = useState<{ bpm: number; tone: GuitarTone; countIn: boolean }>();
  const loopRequest = useRef<{ session: string; revision: number; bpm: number; tone: GuitarTone } | undefined>(undefined);
  const [pendingLoopRevision, setPendingLoopRevision] = useState<number>();
  const [activeLoopRevision, setActiveLoopRevision] = useState(0);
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
  const columns = measure && track ? tabColumns(track, measure) : 0;
  const displayedBar = playhead?.bar ?? selectedBar;
  const displayedMeasure = track?.Bars[displayedBar] ?? measure;
  const displayedColumns = track && displayedMeasure ? tabColumns(track, displayedMeasure) : columns;
  const displayedNotes = new Map(displayedMeasure?.Notes.map((item) => [`${item.StringIndex}-${item.Column}`, item]));
  const highlightedColumn = playhead ? Math.min(playhead.column, displayedColumns - 1) : -1;
  const staffLoopAnchor = useRef<number | null>(null);
  useEffect(() => { staffLoopAnchor.current = null; }, [selectedSection, barCount]);
  const staffPreview = useRef<HTMLDivElement>(null);
  const selectedColumn = Math.min(column, columns - 1);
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
  const note = measure?.Notes.slice().reverse().find((item) =>
    item.Column === selectedColumn && item.StringIndex === stringIndex);
  const rhythm = measure?.ColumnMetas.slice().reverse().find((item) => item.Column === selectedColumn);
  const currentArticulation = tabArticulation(note);
  const savedGraceFret = note?.GraceFret?.trim() ?? "";
  const pitchedNote = /^\d{1,2}$/.test(note?.Fret.trim() ?? "") && !rhythm?.IsRest;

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
        const status = await invoke<TabPreviewStatus>("tab_preview_status", { generation: previewGeneration.current });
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
  }, [previewing, message, previewGeneration]);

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
  }, [note, selectedSection, selectedBar, selectedColumn, stringIndex]);

  useEffect(() => {
    setTitle(track?.Title ?? "");
    setShowStems(track?.ShowRhythmStems !== false);
  }, [track, selectedSection]);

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
    const fretValue = previous?.cell === gridCell ? previous.fret : note?.Fret.trim();
    const hasFret = fretValue !== undefined && /^\d{1,2}$/.test(fretValue) && Number(fretValue) <= 36;
    if (!hasFret && fretValue && fretValue !== "/") return;
    updateArmedConnection({ cell: gridCell, connection: !hasFret && key === "/"
      ? { kind: "slideIn" }
      : { kind: "grace", fret: hasFret ? fretValue : "0", link } });
    recentDigit.current = undefined;
  }

  function shiftSlot(insert: boolean) {
    if (!measure || busy) return;
    void editTab({ kind: "shiftSlot", section: selectedSection, bar: selectedBar, column: selectedColumn, insert },
      (saved, before) => ({
        ...before,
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

  const canPreview = !!track?.Bars.length && Number.isInteger(Number(previewBpm))
    && Number(previewBpm) >= SCORE_MIN_BPM && Number(previewBpm) <= SCORE_MAX_BPM;
  const loopEnabled = !!loopBars;
  const nextPreviewSettings = Boolean(previewing && playingSettings &&
    (playingSettings.countIn !== countIn || (!loopEnabled &&
      (playingSettings.bpm !== effectiveBpm || playingSettings.tone !== previewTone))));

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

  function focusGridCell(targetColumn: number, string = stringIndex) {
    requestAnimationFrame(() => gridScroller.current
      ?.querySelector<HTMLButtonElement>(`[data-cell="${string}-${targetColumn}"]`)?.focus());
  }

  function handleStaffHit(hit: { bar: number; column: number; string: number }, event: MouseEvent<HTMLCanvasElement>) {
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
      <TabToolbar
        score={score}
        track={track}
        measure={measure}
        selectedSection={selectedSection}
        selectedBar={selectedBar}
        barCount={barCount}
        busy={busy}
        pending={pending}
        previewing={previewing}
        canPreview={canPreview}
        previewButton={previewButton}
        previewBpm={previewBpm}
        setPreviewBpm={setPreviewBpm}
        previewSpeed={previewSpeed}
        setPreviewSpeed={setPreviewSpeed}
        effectiveBpm={effectiveBpm}
        previewTone={previewTone}
        onSelectTone={(nextTone) => {
          setPreviewTone(nextTone);
          onToneChange?.(nextTone);
        }}
        countIn={countIn}
        setCountIn={setCountIn}
        loopBars={loopBars}
        markLoop={markLoop}
        blockOpen={blockOpen}
        onToggleBlock={() => { setBlockOpen(!blockOpen); setBlockPicks(undefined); setCopiedBlock(undefined); setBlockHint(""); }}
        sectionSettingsOpen={sectionSettingsOpen}
        onToggleSectionSettings={() => setSectionSettingsOpen((open) => !open)}
        onSelectSection={(next) => {
          resetGridInput();
          setSection(next); setBar(0); setColumn(0); setString(0); setLoop(undefined);
        }}
        onAddSection={async () => {
          const edited = await editTab({ kind: "addSection" });
          if (edited) { setSection(edited.TabSections.length - 1); setBar(0); setColumn(0); setString(0); }
        }}
        onAddBar={async () => {
          await editTab({ kind: "addBar", section: selectedSection },
            (saved, before) => ({ ...before, bar: saved.TabSections[selectedSection].Bars.length - 1,
              column: 0, string: 0, loop: remapLoopAfterBarEdit(barCount, true) }));
        }}
        onTogglePreview={() => void togglePreview()}
        playhead={playhead}
        countInBeat={countInBeat}
        pendingLoopRevision={pendingLoopRevision}
        activeLoopRevision={activeLoopRevision}
        nextPreviewSettings={nextPreviewSettings}
      />

      {track && blockOpen && (
        <TabBlockBar
          sourceBlock={sourceBlock}
          blockPicks={blockPicks}
          blockRange={blockRange}
          selectedBar={selectedBar}
          blockHint={blockHint}
          busy={busy}
          hasBacking={hasBacking}
          androidPractice={androidPractice}
          onPickEdge={pickBlockEdge}
          onCopyBlock={copyBlock}
          onInsertBlock={() => void insertBlock()}
          onReset={() => { setBlockPicks(undefined); setCopiedBlock(undefined); setBlockHint(""); }}
        />
      )}

      {track && sectionSettingsOpen && (
        <TabSectionSettings
          score={score}
          track={track}
          selectedSection={selectedSection}
          tuning={tuning}
          tuningPreset={tuningPreset}
          title={title}
          setTitle={setTitle}
          showStems={showStems}
          setShowStems={setShowStems}
          busy={busy}
          onSaveSection={(edit) => void editTab(edit)}
          onRemoveSection={async () => !!(await editTab({ kind: "removeSection", section: selectedSection }))}
          onClose={() => setSectionSettingsOpen(false)}
        />
      )}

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
          <TabStaffPreview
            staffPreview={staffPreview}
            track={track}
            selectedSection={selectedSection}
            selectedBar={selectedBar}
            selectedColumn={selectedColumn}
            stringIndex={stringIndex}
            showStems={showStems}
            previewing={previewing}
            playheadBar={playhead?.bar}
            highlightedColumn={highlightedColumn}
            shownBlock={shownBlock}
            loopBars={loopBars}
            busy={busy}
            onHitCell={handleStaffHit}
          />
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
                const techniqueLabel = tabTechniques[articulation.technique];
                const grace = item?.GraceFret ? `${item.GraceFret} ${connectionLabels[articulation.graceLink as keyof typeof connectionLabels]}` : "";
                const annotation = [grace, techniqueLabel].filter(Boolean).join(" · ");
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
        <TabContextMenuContent
          androidPractice={androidPractice}
          note={note}
          rhythm={rhythm}
          currentArticulation={currentArticulation}
          pitchedNote={pitchedNote}
          savedGraceFret={savedGraceFret}
          selectedSection={selectedSection}
          selectedBar={selectedBar}
          selectedColumn={selectedColumn}
          copiedBar={!!copiedBar}
          barCount={barCount}
          focusTabField={focusTabField}
          setCellArticulation={setCellArticulation}
          setCellRhythm={setCellRhythm}
          queueGridEdit={queueGridEdit}
          setNote={setNote}
          shiftSlot={shiftSlot}
          copyBar={copyBar}
          pasteBar={() => void pasteBar()}
          duplicateBar={() => void duplicateBar()}
          insertBar={() => void insertBar()}
          removeBar={() => void removeBar()}
        />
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

        <TabInspector
          inspectorTab={inspectorTab}
          setInspectorTab={setInspectorTab}
          narrowInspectorOpen={narrowInspectorOpen}
          track={track}
          measure={measure}
          selectedSection={selectedSection}
          selectedBar={selectedBar}
          selectedColumn={selectedColumn}
          columns={columns}
          stringIndex={stringIndex}
          setBar={setBar}
          setColumn={setColumn}
          setString={setString}
          fret={fret}
          setFret={setFret}
          note={note}
          rhythm={rhythm}
          savedChordMark={savedChordMark}
          busy={busy}
          fragment={fragment}
          setFragment={setFragment}
          fragmentBusy={fragmentBusy}
          canPreview={canPreview}
          onSetNote={setNote}
          onMoveFret={(delta) => void moveFret(delta)}
          onEditTab={(edit) => editTab(edit)}
          onApplyBarPattern={applyBarPattern}
          onPendingPattern={setPendingPattern}
          onImportFragment={() => void importFragment()}
          onExportFragment={(midi) => void exportFragment(midi)}
        />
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
