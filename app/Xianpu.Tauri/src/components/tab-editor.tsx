import { ContextMenu } from "radix-ui";
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent } from "react";
import { usePlatform } from "@/platform";
import { scoreClipboardShortcut } from "@/platform/macos";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  buildTabEditorActions,
  resolveTabFieldInspectorTab,
  useTabEditorPreview,
  type ArmedConnectionState,
  type RecentDigitState,
} from "@/features/compose";
import type { TabMidiStep } from "@/midi-export";
import type { Score } from "@/score";
import type { GuitarTone, Message, ScoreState, TabEdit } from "@/session";
import { tabArticulation, tabColumnMark, tabColumns, tabTuning, type TabBar, type TabSection } from "@/tab";
import { normalizeTabBlock } from "@/tab-block";
import { guitarTunings } from "@/tunings";
import { TabBarControls } from "./tab-editor/tab-bar-controls";
import { TabBlockBar } from "./tab-editor/tab-block-bar";
import { TabContextMenuContent } from "./tab-editor/tab-context-menu";
import {
  barSettings,
  columnMarkKeys,
  connectionKeys,
  techniqueKeys,
  type BarPattern,
  type HistoryDirection,
  type TabLoop,
  type TabSelection,
} from "./tab-editor/tab-editor-utils";
import { TabInspector } from "./tab-editor/tab-inspector";
import { TabNoteGrid } from "./tab-editor/tab-note-grid";
import { TabSectionSettings } from "./tab-editor/tab-section-settings";
import { TabStaffPreview } from "./tab-editor/tab-staff-preview";
import { TabToolbar } from "./tab-editor/tab-toolbar";

export interface TabEditorProps {
  score: Score;
  busy: boolean;
  commitTab: (edit: TabEdit) => Promise<(ScoreState & { changed: boolean }) | undefined>;
  history: ScoreState["history"];
  moveHistory: (action: HistoryDirection) => Promise<ScoreState | undefined>;
  close: () => void;
  startPreview: (options: {
    section: number; bpm: number; tone: GuitarTone; countIn: boolean; loopBars?: [number, number]; editorSession: string;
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
}

interface TabGridKeyDownParams {
  previewing: boolean;
  pending: boolean;
  busy: boolean;
  hasGridWrites: boolean;
  macosShell: boolean;
  blockOpen: boolean;
  pendingConnection: boolean;
  selectedSection: number;
  selectedBar: number;
  selectedColumn: number;
  stringIndex: number;
  hasNote: boolean;
  staffPreview: HTMLDivElement | null;
  copyBlock: () => void;
  copyBar: () => void;
  insertBlock: () => Promise<void>;
  pasteBar: () => Promise<void>;
  duplicateBar: () => Promise<void>;
  typeFret: (key: string) => void;
  armConnection: (key: string, link: 1 | 2 | 3) => void;
  resetGridInput: () => void;
  queueGridEdit: (edit: TabEdit) => void;
  moveGridCell: (key: string, backwards: boolean) => boolean;
  shiftSlot: (insert: boolean) => void;
  setNote: (fret: string) => void;
}

function handleTabGridKeyDown(event: ReactKeyboardEvent<HTMLDivElement>, params: TabGridKeyDownParams) {
  if (event.defaultPrevented || params.previewing || (params.pending && !params.hasGridWrites) || event.altKey
    || event.nativeEvent.isComposing || (event.target !== params.staffPreview && !(event.target instanceof HTMLButtonElement))) return;
  const clipboard = scoreClipboardShortcut(event, params.macosShell);
  if (clipboard) {
    if (params.busy) return;
    event.preventDefault();
    if (event.repeat) return;
    if (clipboard === "c") { if (params.blockOpen) params.copyBlock(); else params.copyBar(); }
    if (clipboard === "v") { if (params.blockOpen) void params.insertBlock(); else void params.pasteBar(); }
    if (clipboard === "d") void params.duplicateBar();
    return;
  }
  if (event.metaKey) return;
  if (!event.ctrlKey && /^[0-9x]$/i.test(event.key)) {
    event.preventDefault();
    if (!event.repeat) params.typeFret(event.key.toLowerCase());
    return;
  }
  const connection = event.ctrlKey ? undefined : connectionKeys.get(event.key.toLowerCase());
  if (connection) { event.preventDefault(); if (!event.repeat) params.armConnection(event.key.toLowerCase(), connection); return; }
  if (event.key === "Escape" && params.pendingConnection) { event.preventDefault(); event.stopPropagation(); params.resetGridInput(); return; }
  const mark = event.ctrlKey ? undefined : columnMarkKeys.get(event.code === "Period" && event.shiftKey ? ">" : event.key.toLowerCase());
  if (mark) {
    event.preventDefault();
    if (!event.repeat) { params.resetGridInput(); params.queueGridEdit({ kind: "toggleColumnMark", section: params.selectedSection, bar: params.selectedBar, column: params.selectedColumn, mark }); }
    return;
  }
  const shortcut = event.ctrlKey ? undefined : techniqueKeys.get(event.key.toLowerCase());
  if (shortcut) {
    event.preventDefault();
    if (!event.repeat && (params.hasNote || params.hasGridWrites)) {
      params.resetGridInput();
      params.queueGridEdit({ kind: "cycleNoteTechnique", section: params.selectedSection, bar: params.selectedBar, column: params.selectedColumn, stringIndex: params.stringIndex, shortcut });
    }
    return;
  }
  if (!event.ctrlKey && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Tab", " "].includes(event.key)) {
    if (params.moveGridCell(event.key, event.key === "Tab" && event.shiftKey)) event.preventDefault();
    return;
  }
  if (params.busy) return;
  if ((event.key === "Insert" && !event.ctrlKey) || (event.key === "Delete" && event.shiftKey && !event.ctrlKey) || (event.key === "Backspace" && event.ctrlKey)) {
    event.preventDefault();
    if (!event.repeat) params.shiftSlot(event.key === "Insert");
    return;
  }
  if (!event.ctrlKey && (event.key === "Delete" || event.key === "Backspace")) {
    event.preventDefault(); params.resetGridInput();
    if (params.hasNote) params.setNote("");
  }
}

export function TabEditor(props: TabEditorProps) {
  const {
    score, busy: editingBusy, commitTab, history, moveHistory, close,
    startPreview, stopPreview, previewGeneration, loadMidiSteps, message,
    initialSection = 0, initialBar = 0, initialTone = "steel", onToneChange,
    hasBacking = false, onBusyChange,
  } = props;
  const { androidPractice, macosShell } = usePlatform();
  const shortcutKey = macosShell ? "⌘" : "Ctrl";
  const [section, setSection] = useState(initialSection);
  const [bar, setBar] = useState(() => Math.max(0, initialBar));
  const [column, setColumn] = useState(0);
  const [stringIndex, setString] = useState(0);
  const [fret, setFret] = useState("");
  const [copiedBar, setCopiedBar] = useState<{ source: TabBar; number: number }>();
  const [blockOpen, setBlockOpen] = useState(false);
  const [blockPicks, setBlockPicks] = useState<{ first: number; last?: number }>();
  const [copiedBlock, setCopiedBlock] = useState<{ track: TabSection; range: [number, number] }>();
  const [blockHint, setBlockHint] = useState("");
  const [pendingPattern, setPendingPattern] = useState<{ measure: TabBar; id: BarPattern }>();
  const [fragment, setFragment] = useState<File>();
  const [fragmentBusy, setFragmentBusy] = useState(false);
  const [title, setTitle] = useState("");
  const [showStems, setShowStems] = useState(true);
  const [loop, setLoop] = useState<TabLoop>();
  const [armedConnection, setArmedConnection] = useState<ArmedConnectionState>();
  const [sectionSettingsOpen, setSectionSettingsOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<"note" | "rhythm" | "bar">("note");
  const [narrowInspectorOpen, setNarrowInspectorOpen] = useState(false);

  const mountedRef = useRef(false);
  const previewButton = useRef<HTMLButtonElement>(null);
  const gridScroller = useRef<HTMLDivElement>(null);
  const staffPreview = useRef<HTMLDivElement>(null);
  const staffLoopAnchor = useRef<number | null>(null);
  const gridWrites = useRef<Promise<void> | undefined>(undefined);
  const blockInsertBusy = useRef(false);
  const recentDigit = useRef<RecentDigitState | undefined>(undefined);
  const armedConnectionRef = useRef<ArmedConnectionState | undefined>(undefined);
  const selectionHistory = useRef(new Map<number, { before: TabSelection; after: TabSelection }>());

  const selectedSection = Math.min(section, score.TabSections.length - 1);
  const track = score.TabSections[selectedSection];
  const barCount = track?.Bars.length ?? 0;
  const loopBars = loop?.section === selectedSection && loop.count === barCount ? loop.bars : undefined;
  const pending = editingBusy || fragmentBusy;

  const preview = useTabEditorPreview({
    scoreBpm: score.Bpm, initialTone, track, selectedSection, loopBars, pending,
    hasPendingGridWrites: () => Boolean(gridWrites.current), mountedRef, previewButton, staffPreview,
    previewGeneration, startPreview, stopPreview, message,
  });
  const busy = pending || preview.previewing;
  const tuning = tabTuning(track);
  const tuningPreset = Object.keys(guitarTunings).find((key) =>
    guitarTunings[key as keyof typeof guitarTunings].midi.every((pitch, index) => pitch === tuning[index])) ?? "custom";
  const selectedBar = Math.min(bar, barCount - 1);
  const measure = track?.Bars[selectedBar];
  const sourceBlock = copiedBlock?.track === track ? copiedBlock : undefined;
  const blockRange = blockPicks?.last !== undefined ? normalizeTabBlock(blockPicks.first, blockPicks.last, barCount) : undefined;
  const shownBlock = blockOpen && (blockRange ?? (blockPicks ? [blockPicks.first, blockPicks.first] : undefined));
  const columns = measure && track ? tabColumns(track, measure) : 0;
  const displayedBar = preview.playhead?.bar ?? selectedBar;
  const displayedMeasure = track?.Bars[displayedBar] ?? measure;
  const displayedColumns = track && displayedMeasure ? tabColumns(track, displayedMeasure) : columns;
  const displayedNotes = new Map(displayedMeasure?.Notes.map((item) => [`${item.StringIndex}-${item.Column}`, item]));
  const highlightedColumn = preview.playhead ? Math.min(preview.playhead.column, displayedColumns - 1) : -1;
  const selectedColumn = Math.min(column, columns - 1);
  const gridCell = `${selectedSection}/${selectedBar}/${selectedColumn}/${stringIndex}`;
  const pendingConnection = armedConnection?.cell === gridCell ? armedConnection.connection : undefined;
  const chordMarks = new Map(measure?.ChordMarks?.map((mark) => [mark.Column, mark.Text]));
  const columnMarks = new Map(measure?.ColumnMetas.map((meta) => [meta.Column, tabColumnMark(meta)]));
  const displayedChordMarks = displayedMeasure === measure ? chordMarks : new Map(displayedMeasure?.ChordMarks?.map((mark) => [mark.Column, mark.Text]));
  const displayedColumnMarks = displayedMeasure === measure ? columnMarks : new Map(displayedMeasure?.ColumnMetas.map((meta) => [meta.Column, tabColumnMark(meta)]));
  const note = measure?.Notes.slice().reverse().find((item) => item.Column === selectedColumn && item.StringIndex === stringIndex);
  const rhythm = measure?.ColumnMetas.slice().reverse().find((item) => item.Column === selectedColumn);
  const currentArticulation = tabArticulation(note);
  const pitchedNote = /^\d{1,2}$/.test(note?.Fret.trim() ?? "") && !rhythm?.IsRest;

  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  useEffect(() => { onBusyChange?.(fragmentBusy); return () => onBusyChange?.(false); }, [fragmentBusy, onBusyChange]);
  useEffect(() => {
    setLoop((cur) => (cur?.section === selectedSection && cur.count === barCount ? cur : undefined));
    setBlockPicks(undefined); setCopiedBlock(undefined); setBlockHint("");
    staffLoopAnchor.current = null;
  }, [selectedSection, barCount]);
  useEffect(() => {
    if (copiedBlock && copiedBlock.track !== track) {
      setCopiedBlock(undefined); setBlockPicks(undefined); setBlockHint("谱段已改变，请重新选范围。");
    }
  }, [copiedBlock, track]);
  useEffect(() => {
    const scroller = gridScroller.current;
    const cell = scroller?.querySelector("[data-playing=true]");
    if (!scroller || !cell) return;
    const bounds = scroller.getBoundingClientRect();
    const target = cell.getBoundingClientRect();
    if (target.left < bounds.left) scroller.scrollLeft += target.left - bounds.left - 8;
    else if (target.right > bounds.right) scroller.scrollLeft += target.right - bounds.right + 8;
  }, [displayedBar, highlightedColumn]);
  useEffect(() => { setFret(note?.Fret ?? ""); }, [note, selectedSection, selectedBar, selectedColumn, stringIndex]);
  useEffect(() => { setTitle(track?.Title ?? ""); setShowStems(track?.ShowRhythmStems !== false); }, [track, selectedSection]);

  const actions = buildTabEditorActions({
    score, track, measure, note, rhythm, selectedSection, selectedBar, selectedColumn, columns, barCount,
    stringIndex, gridCell, loop, loopBars, busy, pending, previewing: preview.previewing, hasBacking, title,
    effectiveBpm: preview.effectiveBpm, previewTone: preview.previewTone, fragment, fragmentBusy, copiedBar,
    sourceBlock, blockRange, history, mountedRef, gridScroller, staffPreview, gridWrites, blockInsertBusy,
    recentDigit, armedConnectionRef, selectionHistory, commitTab, moveHistory,
    stopPreviewIfRunning: preview.stopPreviewIfRunning, loadMidiSteps, message,
    setSection, setBar, setColumn, setString, setLoop, setArmedConnection, setCopiedBar, setBlockOpen,
    setBlockPicks, setCopiedBlock, setBlockHint, setPendingPattern, setFragment, setFragmentBusy, barSettingsOf: barSettings,
  });

  const focusTabField = (id: string) => {
    setInspectorTab(resolveTabFieldInspectorTab(id));
    setNarrowInspectorOpen(true);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const field = document.getElementById(id);
      if (!field) return;
      const details = field.closest("details");
      if (details) details.open = true;
      field.focus();
    }));
  };
  const handleStaffHit = (hit: { bar: number; column: number; string: number }, event: MouseEvent<HTMLCanvasElement>) => {
    if (blockOpen && event.type === "click" && !preview.previewing) {
      if (!sourceBlock) {
        setBlockHint("");
        setBlockPicks((prev) => (event.shiftKey
          ? { first: prev?.first ?? Math.max(selectedBar, 0), last: hit.bar }
          : prev && prev.last === undefined ? { ...prev, last: hit.bar } : { first: hit.bar }));
      }
    } else if (event.type === "click" && event.shiftKey && !preview.previewing && selectedBar >= 0) {
      const anchor = staffLoopAnchor.current ?? selectedBar;
      setLoop({ section: selectedSection, count: barCount, bars: [Math.min(anchor, hit.bar), Math.max(anchor, hit.bar)] });
      staffLoopAnchor.current = anchor;
    } else staffLoopAnchor.current = hit.bar;
    actions.resetGridInput(); setBar(hit.bar); setColumn(hit.column); setString(hit.string);
  };

  return (
    <>
      <Card id="tab-editor" className="panel" onKeyDown={(event) => {
        const key = event.key.toLowerCase();
        if (!event.defaultPrevented && !event.nativeEvent.isComposing && (event.ctrlKey || event.metaKey) && !event.altKey
          && (key === "z" || key === "y") && !(event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable], [role=menu]"))) {
          event.preventDefault(); event.stopPropagation();
          if (!event.repeat) void actions.changeHistory(key === "y" || event.shiftKey ? "redo" : "undo");
          return;
        }
        if (event.altKey && !event.ctrlKey && !event.metaKey && ["ArrowUp", "ArrowDown"].includes(event.key)) {
          event.preventDefault(); void actions.moveFret(event.key === "ArrowUp" ? -1 : 1);
          return;
        }
        if (event.key === "F5") { event.preventDefault(); void preview.togglePreview(); }
      }}>
        <TabToolbar score={score} track={track} measure={measure} selectedSection={selectedSection} selectedBar={selectedBar}
          barCount={barCount} busy={busy} pending={pending} previewing={preview.previewing} canPreview={preview.canPreview}
          previewButton={previewButton} previewBpm={preview.previewBpm} setPreviewBpm={preview.setPreviewBpm}
          previewSpeed={preview.previewSpeed} setPreviewSpeed={preview.setPreviewSpeed} effectiveBpm={preview.effectiveBpm}
          previewTone={preview.previewTone} onSelectTone={(t) => { preview.setPreviewTone(t); onToneChange?.(t); }}
          countIn={preview.countIn} setCountIn={preview.setCountIn} loopBars={loopBars} markLoop={actions.markLoop}
          blockOpen={blockOpen} onToggleBlock={() => { setBlockOpen(!blockOpen); setBlockPicks(undefined); setCopiedBlock(undefined); setBlockHint(""); }}
          sectionSettingsOpen={sectionSettingsOpen} onToggleSectionSettings={() => setSectionSettingsOpen((open) => !open)}
          onSelectSection={(next) => { actions.resetGridInput(); setSection(next); setBar(0); setColumn(0); setString(0); setLoop(undefined); }}
          onAddSection={async () => { const edited = await actions.editTab({ kind: "addSection" }); if (edited) { setSection(edited.TabSections.length - 1); setBar(0); setColumn(0); setString(0); } }}
          onAddBar={async () => { await actions.editTab({ kind: "addBar", section: selectedSection }, (saved, before) => ({ ...before, bar: saved.TabSections[selectedSection].Bars.length - 1, column: 0, string: 0, loop: actions.remapLoop(barCount, true) })); }}
          onTogglePreview={() => void preview.togglePreview()} playhead={preview.playhead} countInBeat={preview.countInBeat}
          pendingLoopRevision={preview.pendingLoopRevision} activeLoopRevision={preview.activeLoopRevision} nextPreviewSettings={preview.nextPreviewSettings} />

        {track && blockOpen && (
          <TabBlockBar sourceBlock={sourceBlock} blockPicks={blockPicks} blockRange={blockRange} selectedBar={selectedBar}
            blockHint={blockHint} busy={busy} hasBacking={hasBacking} androidPractice={androidPractice}
            onPickEdge={actions.pickBlockEdge} onCopyBlock={actions.copyBlock} onInsertBlock={() => void actions.insertBlock()}
            onReset={() => { setBlockPicks(undefined); setCopiedBlock(undefined); setBlockHint(""); }} />
        )}
        {track && sectionSettingsOpen && (
          <TabSectionSettings score={score} track={track} selectedSection={selectedSection} tuning={tuning} tuningPreset={tuningPreset}
            title={title} setTitle={setTitle} showStems={showStems} setShowStems={setShowStems} busy={busy}
            onSaveSection={(edit) => void actions.editTab(edit)}
            onRemoveSection={async () => !!(await actions.editTab({ kind: "removeSection", section: selectedSection }))}
            onClose={() => setSectionSettingsOpen(false)} />
        )}
        {measure && track && (
          <form id="tab-form" className="grid min-w-0 gap-3 lg:grid-cols-[minmax(0,1fr)_316px] lg:items-start" onSubmit={(event) => { event.preventDefault(); actions.setNote(fret); }}>
            <div className="grid min-w-0 gap-2.5">
              <TabBarControls track={track} measure={measure} selectedSection={selectedSection} selectedBar={selectedBar}
                busy={busy} fragmentBusy={fragmentBusy} canPreview={preview.canPreview}
                narrowInspectorOpen={narrowInspectorOpen} setNarrowInspectorOpen={setNarrowInspectorOpen}
                onSelectBar={(nextBar) => { actions.resetGridInput(); setBar(nextBar); setColumn(0); setString(0); }}
                onUpdateBarRepeat={actions.updateBarRepeat} onEditTab={(edit) => void actions.editTab(edit)}
                onSelectPattern={(id) => { if (measure.Notes.length || measure.ColumnMetas.length) { setPendingPattern({ measure, id }); focusTabField("tab-pattern-options"); } else void actions.applyBarPattern(id); }}
                onFocusTabField={focusTabField} onExportFragment={(midi) => void actions.exportFragment(midi)} />
              <ContextMenu.Root>
                <ContextMenu.Trigger asChild disabled={busy}>
                  <div className="tab-grid-editor grid min-w-0 gap-2" data-score-shortcut-scope
                    onContextMenu={(event) => { if (!(event.target instanceof Element) || !event.target.closest("[data-cell], [data-tab-staff]")) event.preventDefault(); }}
                    onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) actions.resetGridInput(); }}
                    onKeyDown={(event) => handleTabGridKeyDown(event, {
                      previewing: preview.previewing, pending, busy, hasGridWrites: Boolean(gridWrites.current),
                      macosShell, blockOpen, pendingConnection: Boolean(pendingConnection), selectedSection,
                      selectedBar, selectedColumn, stringIndex, hasNote: Boolean(note), staffPreview: staffPreview.current,
                      copyBlock: actions.copyBlock, copyBar: actions.copyBar, insertBlock: actions.insertBlock,
                      pasteBar: actions.pasteBar, duplicateBar: actions.duplicateBar, typeFret: actions.typeFret,
                      armConnection: actions.armConnection, resetGridInput: actions.resetGridInput,
                      queueGridEdit: actions.queueGridEdit, moveGridCell: actions.moveGridCell,
                      shiftSlot: actions.shiftSlot, setNote: actions.setNote,
                    })}>
                    <TabStaffPreview staffPreview={staffPreview} track={track} selectedSection={selectedSection} selectedBar={selectedBar}
                      selectedColumn={selectedColumn} stringIndex={stringIndex} showStems={showStems} previewing={preview.previewing}
                      playheadBar={preview.playhead?.bar} highlightedColumn={highlightedColumn} shownBlock={shownBlock}
                      loopBars={loopBars} busy={busy} onHitCell={handleStaffHit} />
                    <TabNoteGrid gridScroller={gridScroller} displayedBar={displayedBar} displayedColumns={displayedColumns}
                      displayedChordMarks={displayedChordMarks} displayedColumnMarks={displayedColumnMarks} displayedNotes={displayedNotes}
                      tuning={tuning} previewing={preview.previewing} selectedBar={selectedBar} selectedColumn={selectedColumn}
                      stringIndex={stringIndex} highlightedColumn={highlightedColumn} busy={busy} hasGridWrites={Boolean(gridWrites.current)}
                      pendingConnection={pendingConnection} androidPractice={androidPractice} shortcutKey={shortcutKey}
                      note={note} copiedBarNumber={copiedBar?.number} barCount={barCount}
                      patternToConfirm={pendingPattern?.measure === measure ? pendingPattern.id : undefined}
                      onSelectCell={(cell, str) => { actions.resetGridInput(); setColumn(cell); setString(str); }}
                      onSetNote={actions.setNote} onFocusTabField={focusTabField} onShiftSlot={actions.shiftSlot}
                      onInsertBar={() => void actions.insertBar()} onCopyBar={actions.copyBar} onPasteBar={() => void actions.pasteBar()}
                      onDuplicateBar={() => void actions.duplicateBar()} onRemoveBar={() => void actions.removeBar()}
                      onApplyPattern={(pattern) => void actions.applyBarPattern(pattern)} onCancelPattern={() => setPendingPattern(undefined)} />
                  </div>
                </ContextMenu.Trigger>
                <TabContextMenuContent androidPractice={androidPractice} note={note} rhythm={rhythm}
                  currentArticulation={currentArticulation} pitchedNote={pitchedNote} savedGraceFret={note?.GraceFret?.trim() ?? ""}
                  selectedSection={selectedSection} selectedBar={selectedBar} selectedColumn={selectedColumn}
                  copiedBar={!!copiedBar} barCount={barCount} focusTabField={focusTabField}
                  setCellArticulation={actions.setCellArticulation} setCellRhythm={actions.setCellRhythm}
                  queueGridEdit={actions.queueGridEdit} setNote={actions.setNote} shiftSlot={actions.shiftSlot}
                  copyBar={actions.copyBar} pasteBar={() => void actions.pasteBar()} duplicateBar={() => void actions.duplicateBar()}
                  insertBar={() => void actions.insertBar()} removeBar={() => void actions.removeBar()} />
              </ContextMenu.Root>
            </div>
            <TabInspector inspectorTab={inspectorTab} setInspectorTab={setInspectorTab} narrowInspectorOpen={narrowInspectorOpen}
              track={track} measure={measure} selectedSection={selectedSection} selectedBar={selectedBar}
              selectedColumn={selectedColumn} columns={columns} stringIndex={stringIndex} setBar={setBar}
              setColumn={setColumn} setString={setString} fret={fret} setFret={setFret} note={note} rhythm={rhythm}
              savedChordMark={chordMarks.get(selectedColumn) ?? ""} busy={busy} fragment={fragment} setFragment={setFragment}
              fragmentBusy={fragmentBusy} canPreview={preview.canPreview} onSetNote={actions.setNote}
              onMoveFret={(delta) => void actions.moveFret(delta)} onEditTab={(edit) => actions.editTab(edit)}
              onApplyBarPattern={actions.applyBarPattern} onPendingPattern={setPendingPattern}
              onImportFragment={() => void actions.importFragment()} onExportFragment={(midi) => void actions.exportFragment(midi)} />
          </form>
        )}
      </Card>
      <footer className="tab-workbench-footer">
        <span className="text-xs">修改即时保存</span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="outline" disabled={pending || !history.canUndo} onClick={() => void actions.changeHistory("undo")}>撤销</Button>
          <Button type="button" size="sm" variant="outline" disabled={pending || !history.canRedo} onClick={() => void actions.changeHistory("redo")}>重做</Button>
          <Button type="button" size="sm" disabled={pending} onClick={close}>完成</Button>
        </div>
      </footer>
    </>
  );
}
