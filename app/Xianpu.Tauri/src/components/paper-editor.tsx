import { ContextMenu } from "radix-ui";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { usePlatform } from "@/platform";
import { hasNonstandardChordTuning, paletteKeyName, selectedVoicing, type CustomPaletteChord, type Voicings } from "@/chord-diagram";
import type { ActiveLyricDraft } from "@/lyric-draft";
import { nextScorePageSlot, nextScoreSlot, scoreEditRows, type Score, type ScoreLayout } from "@/score";
import type { GuitarTone, Message } from "@/session";
import {
  canCopyScoreLine,
  chordDragType,
  countMatchingChords,
  findLyricAnchorRow,
  nextEditableScoreLine,
  usePaperChordActions,
  usePaperLyricDraft,
  usePaperPicker,
  type DraggedChord,
} from "@/features/compose";
import type { ChordEdit } from "./score-editor";
import type { DialogFeedback } from "./studio-dialog";
import { FingeringAssist } from "./fingering-assist";
import { ChordDiagram } from "./paper-editor/paper-chord-diagram";
import { usePerfCommit } from "@/components/perf-profiler";
import { PaperChordPicker } from "./paper-editor/paper-chord-picker";
import { PaperChordToolbar, PaperContextMenu } from "./paper-editor/paper-context-menus";
import { PaperHitLayer, type PaperHitHandlers } from "./paper-editor/paper-hit-layer";
import { PaperLyricOverlay } from "./paper-editor/paper-lyric-overlay";
import { PaperReflowZoomBar } from "./paper-editor/paper-reflow-zoom-bar";
import {
  PaperConfirmAndReplaceDialogs,
  PaperVoicingDialog,
  type ChordReplacementState,
  type VoicingDialogState,
} from "./paper-editor/paper-voicing-dialog";

export { chordDragType };

export function dragChord(event: DragEvent, chord: DraggedChord) {
  event.dataTransfer.effectAllowed = "index" in chord ? "move" : "copy";
  event.dataTransfer.setData(chordDragType, JSON.stringify(chord));
}

export interface PaperEditorProps {
  scoreId?: string;
  score: Score;
  layout: ScoreLayout;
  page?: number;
  showPage: (page: number) => void;
  busy: boolean;
  activeLine?: number;
  chordToolbar: HTMLElement | null;
  optimizeVoicings: () => void;
  feedback: DialogFeedback;
  quickChord: string;
  setQuickChord: (name: string) => void;
  palette: string[];
  stamp: boolean;
  voicings: Voicings;
  message: Message;
  tone: GuitarTone;
  arrangeAt: (panel: "insert" | "stack" | "order", line: number) => void;
  insertTabAt: (line?: number) => void;
  lyricTool: boolean;
  finishLyricTool: () => void;
  revealLyricLine: (line: number) => void;
  selectLine: (line: number) => void;
  editLyric: (line: number, text: string) => Promise<Score | undefined>;
  editAlternate: (line: number, verse: number, text: string) => Promise<Score | undefined>;
  splitLyric: (line: number, text: string, position: number) => Promise<Score | undefined>;
  mergeLyric: (first: number) => Promise<Score | undefined>;
  editChord: (line: number, edit: ChordEdit, onApplied?: () => void) => Promise<Score | undefined>;
  saveFingeringSuggestion: (entry: CustomPaletteChord) => Promise<void>;
  moveChord: (line: number, index: number, position: number, before: boolean, targetLine?: number) => Promise<Score | undefined>;
  onLyricDraftChange?: (draft: ActiveLyricDraft | null) => void;
}

function restorePaperElementFocus(
  container: HTMLElement | null,
  anchor: HTMLElement | null | undefined,
  line: number,
  position: number,
  preferSlot = false,
) {
  const focusNow = () => {
    if (!preferSlot && anchor?.isConnected) { anchor.focus({ preventScroll: true }); return true; }
    const slotBtn = container?.querySelector<HTMLButtonElement>(`[data-lyric-slot][data-line="${line}"][data-position="${position}"]`)
      ?? container?.querySelector<HTMLButtonElement>(`[data-lyric-slot][data-line="${line}"]`);
    if (slotBtn?.isConnected) { slotBtn.focus({ preventScroll: true }); return true; }
    return false;
  };
  focusNow();
  requestAnimationFrame(() => {
    const active = document.activeElement;
    if (!active || active === document.body) focusNow();
  });
}

function advancePaperSlotFocus(params: {
  rows: ReturnType<typeof scoreEditRows>;
  score: Score;
  layout: ScoreLayout;
  page?: number;
  line: number;
  position: number;
  fallbackAnchor?: HTMLElement | null;
  container: HTMLElement | null;
  setPendingFocus: (next: { page: number; row: number; slot: number }) => void;
  showPage: (page: number) => void;
}) {
  const { rows, score, layout, page, line, position, fallbackAnchor, container, setPendingFocus, showPage } = params;
  const rowIndex = rows.findIndex((r) => r.line === line && r.slots.some((s) => s.position === position));
  const slotIndex = rowIndex >= 0 ? rows[rowIndex].slots.findIndex((s) => s.position === position) : -1;
  if (rowIndex >= 0 && slotIndex >= 0) {
    const nextLoc = nextScoreSlot(rows, score, rowIndex, slotIndex, "ArrowRight", false);
    const nextRow = nextLoc ? rows[nextLoc.row] : undefined;
    const nextPos = nextRow?.slots[nextLoc!.slot]?.position;
    if (nextRow && nextPos !== undefined) { restorePaperElementFocus(container, undefined, nextRow.line, nextPos, true); return; }
    if (page !== undefined) {
      const nextPage = nextScorePageSlot(layout, score, page, rows[rowIndex], slotIndex, "ArrowRight", false);
      if (nextPage) { setPendingFocus(nextPage); showPage(nextPage.page); return; }
    }
  }
  restorePaperElementFocus(container, fallbackAnchor, line, position);
}

export function PaperEditor(props: PaperEditorProps) {
  const {
    scoreId = "", score, layout, page, showPage, busy, quickChord, setQuickChord,
    palette, stamp, voicings, message, tone, arrangeAt, insertTabAt, feedback,
    lyricTool, finishLyricTool, revealLyricLine, selectLine, editLyric, splitLyric,
    mergeLyric, editChord, moveChord, activeLine, chordToolbar, optimizeVoicings,
    editAlternate, saveFingeringSuggestion, onLyricDraftChange,
  } = props;
  const { rows, alternateRows } = useMemo(() => {
    const all = scoreEditRows(layout, page, true);
    return { rows: all.filter(row => !row.verse), alternateRows: all.filter(row => row.verse) };
  }, [layout, page]);
  const editorRef = useRef<HTMLDivElement>(null);
  const pickerFeedback = useRef(feedback);
  const pendingFocus = useRef<{ page: number; row: number; slot: number } | null>(null);
  const { androidPractice, macosShell } = usePlatform();
  usePerfCommit("PaperEditor");
  const shortcutKey = macosShell ? "⌘" : "Ctrl";

  const [zoomedLine, setZoomedLine] = useState<number>();
  const [contextLine, setContextLine] = useState<number>();
  const [contextChord, setContextChord] = useState<{ line: number; index: number; anchor: HTMLElement }>();
  const [clearChords, setClearChords] = useState(false);
  const [replacement, setReplacement] = useState<ChordReplacementState>();
  const [assist, setAssist] = useState<{ line: number; index: number; anchor: HTMLElement; name: string; position: number; before: boolean; shapeId: string }>();
  const [voicingDialog, setVoicingDialog] = useState<VoicingDialogState>();
  const [focusedSlot, setFocusedSlot] = useState<{ row: number; slot: number }>({ row: 0, slot: 0 });
  const [focusedChordKey, setFocusedChordKey] = useState<string | null>(null);

  const restorePaperFocus = (anchor: HTMLElement | null | undefined, line: number, position: number, preferSlot = false) =>
    restorePaperElementFocus(editorRef.current, anchor, line, position, preferSlot);
  const focusNextSlotFrom = (line: number, position: number, fallbackAnchor?: HTMLElement | null) =>
    advancePaperSlotFocus({
      rows, score, layout, page, line, position, fallbackAnchor,
      container: editorRef.current, setPendingFocus: (next) => { pendingFocus.current = next; }, showPage,
    });

  const dismissPickerRef = useRef<() => void>(() => {});
  const lyricDraft = usePaperLyricDraft({
    scoreId, score, busy, message, selectLine, finishLyricTool, revealLyricLine,
    editLyric, editAlternate, splitLyric, onDismissPicker: () => dismissPickerRef.current(),
    onLyricDraftChange, onAfterClose: (line, at) => restorePaperFocus(undefined, line, at, true),
  });
  const pickerState = usePaperPicker({
    score, busy, androidPractice, quickChord, setQuickChord, selectLine,
    keepPendingLyric: lyricDraft.keepPendingLyric, clearLyric: () => lyricDraft.cancelLyricDraft(false),
    editChord, onCaptureFeedback: () => { pickerFeedback.current = feedback; },
    onRestoreFocus: (target, options) => {
      if (options?.advance) focusNextSlotFrom(target.line, target.position, target.anchor);
      else restorePaperFocus(target.anchor, target.line, target.position);
    },
  });
  dismissPickerRef.current = () => pickerState.setPicker(undefined);

  const chordActions = usePaperChordActions({
    score, busy, macosShell, voicings, tone, message, selectLine, editChord, moveChord,
    dismissPicker: () => pickerState.setPicker(undefined),
    onFocusSlot: (line, position) => editorRef.current?.querySelector<HTMLButtonElement>(
      `[data-lyric-slot][data-line="${line}"][data-position="${position}"]`,
    )?.focus({ preventScroll: true }),
  });

  useEffect(() => { if (!layout.isReflow) setZoomedLine(undefined); }, [layout.isReflow]);
  useLayoutEffect(() => {
    const location = pendingFocus.current;
    if (!location || location.page !== page) return;
    pendingFocus.current = null;
    editorRef.current?.querySelector<HTMLButtonElement>(
      `[data-lyric-slot][data-row="${location.row}"][data-slot="${location.slot}"]`,
    )?.focus();
  }, [page]);

  const openFingeringAssist = (line: number, index: number, anchor: HTMLElement) => {
    const row = score.Lines[line];
    const chord = row?.Chords[index];
    if (busy || !chord || row.IsReferenceLine) return;
    pickerState.setPicker(undefined);
    selectLine(line);
    setAssist({ line, index, anchor, name: chord.Name, position: chord.Position, before: !!chord.BeforeChar, shapeId: chord.ShapeId ?? "" });
  };
  const showVoicingDialog = (line: number, index: number, anchor: HTMLElement) => {
    const chord = score.Lines[line]?.Chords[index];
    const shape = chord ? selectedVoicing(voicings[chord.Name], chord.ShapeId) : undefined;
    if (busy || !chord || !shape) return;
    pickerState.setPicker(undefined);
    selectLine(line);
    setVoicingDialog({ line, index, anchor, selectedId: shape.id, all: false });
  };
  const navigate = (event: ReactKeyboardEvent<HTMLButtonElement>, rowIndex: number, slotIndex: number) => {
    const key = event.key;
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Tab"].includes(key)) return;
    const location = nextScoreSlot(rows, score, rowIndex, slotIndex, key, event.shiftKey);
    const next = location && editorRef.current?.querySelector<HTMLButtonElement>(
      `[data-lyric-slot][data-row="${location.row}"][data-slot="${location.slot}"]`,
    );
    if (!next && page !== undefined) {
      const nextPage = nextScorePageSlot(layout, score, page, rows[rowIndex], slotIndex, key, event.shiftKey);
      if (nextPage) { event.preventDefault(); pendingFocus.current = nextPage; showPage(nextPage.page); return; }
    }
    if (next || key !== "Tab") event.preventDefault();
    next?.focus();
  };

  const firstChordLine = score.Lines.findIndex((line) => !line.IsReferenceLine && line.Chords.length > 0);
  const selectedChordIndex = pickerState.activeChord && pickerState.activeChord.line === activeLine
    ? score.Lines[pickerState.activeChord.line]?.Chords.findIndex(
        (chord) => chord.Position === pickerState.activeChord!.position && !!chord.BeforeChar === pickerState.activeChord!.before,
      ) ?? -1
    : -1;
  const quickCopyTarget = activeLine === undefined || lyricTool || stamp || !canCopyScoreLine(score, activeLine)
    ? -1 : nextEditableScoreLine(score, activeLine);
  const shapes = pickerState.existing && Object.hasOwn(voicings, pickerState.existing.Name)
    ? voicings[pickerState.existing.Name]?.filter((shape) => !shape.suggestionOnly)
    : undefined;
  const selected = selectedVoicing(shapes, pickerState.shapeId);
  const lyricRow = findLyricAnchorRow(rows, alternateRows, lyricDraft.lyric);
  const assistChord = assist && score.Lines[assist.line]?.Chords[assist.index];
  const hitHandlersRef = useRef<PaperHitHandlers>({} as PaperHitHandlers);
  hitHandlersRef.current = {
    isBusy: () => busy,
    isDraggable: () => !androidPractice,
    setDropSlot: chordActions.setDropSlot,
    setFocusedSlot: (next) => setFocusedSlot((prev) => prev.row === next.row && prev.slot === next.slot ? prev : next),
    setFocusedChordKey,
    selectLine,
    onDragChord: dragChord,
    onDropChord: chordActions.dropChord,
    onOpenChord: pickerState.openChord,
    onStampChord: (line, position, chordName) => void editChord(line, { kind: "set", name: chordName, position, beforeChar: false }),
    onRepeatLastChord: (line, position, anchor) => {
      if (busy || score.Lines[line]?.IsReferenceLine) return;
      if (quickChord.trim()) {
        void editChord(line, { kind: "set", name: quickChord.trim(), position, beforeChar: false })
          .then((saved) => { if (saved) restorePaperFocus(anchor, line, position); });
      } else {
        pickerState.openChord({ line, position }, anchor);
      }
    },
    onOpenFingeringAssist: openFingeringAssist,
    onShowVoicingDialog: showVoicingDialog,
    onAudition: chordActions.audition,
    onStartLyric: lyricDraft.startLyric,
    onHandleLineChordShortcut: chordActions.handleLineChordShortcut,
    onRemoveChordFromKeyboard: chordActions.removeChordFromKeyboard,
    onNavigate: navigate,
  };
  const stableHitHandlers = useMemo<PaperHitHandlers>(() => ({
    isBusy: () => hitHandlersRef.current.isBusy(),
    isDraggable: () => hitHandlersRef.current.isDraggable(),
    setDropSlot: (s) => hitHandlersRef.current.setDropSlot(s),
    setFocusedSlot: (s) => hitHandlersRef.current.setFocusedSlot(s),
    setFocusedChordKey: (k) => hitHandlersRef.current.setFocusedChordKey(k),
    selectLine: (l) => hitHandlersRef.current.selectLine(l),
    onDragChord: (e, c) => hitHandlersRef.current.onDragChord(e, c),
    onDropChord: (e, s) => hitHandlersRef.current.onDropChord(e, s),
    onOpenChord: (s, a, i, seed, mode) => hitHandlersRef.current.onOpenChord(s, a, i, seed, mode),
    onStampChord: (l, p, n) => hitHandlersRef.current.onStampChord(l, p, n),
    onRepeatLastChord: (l, p, a) => hitHandlersRef.current.onRepeatLastChord(l, p, a),
    onOpenFingeringAssist: (l, i, a) => hitHandlersRef.current.onOpenFingeringAssist(l, i, a),
    onShowVoicingDialog: (l, i, a) => hitHandlersRef.current.onShowVoicingDialog(l, i, a),
    onAudition: (c) => hitHandlersRef.current.onAudition(c),
    onStartLyric: (l, a, v) => hitHandlersRef.current.onStartLyric(l, a, v),
    onHandleLineChordShortcut: (e, i) => hitHandlersRef.current.onHandleLineChordShortcut(e, i),
    onRemoveChordFromKeyboard: (e, l, i, p) => hitHandlersRef.current.onRemoveChordFromKeyboard(e, l, i, p),
    onNavigate: (e, r, s) => hitHandlersRef.current.onNavigate(e, r, s),
  }), []);

  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>
        <div ref={editorRef} onContextMenu={(event) => {
          if (event.defaultPrevented) return;
          const chordEl = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-chord-index]") : null;
          if (chordEl && !busy) {
            pickerState.setPicker(undefined);
            setContextLine(undefined);
            const line = Number(chordEl.dataset.chordLine);
            const index = Number(chordEl.dataset.chordIndex);
            const placement = score.Lines[line]?.Chords[index];
            pickerState.setActiveChord(placement ? { line, position: placement.Position, before: !!placement.BeforeChar } : undefined);
            selectLine(line);
            setContextChord({ line, index, anchor: chordEl });
            return;
          }
          setContextChord(undefined);
          const target = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-lyric-slot]") : null;
          const row = target ? rows[Number(target.dataset.row)] : undefined;
          if (!row || busy) { event.preventDefault(); return; }
          pickerState.setPicker(undefined);
          pickerState.setActiveChord(undefined);
          setContextLine(row.line);
        }}>
          {layout.isReflow && !lyricDraft.lyric && activeLine !== undefined && (
            <PaperReflowZoomBar score={score} activeLine={activeLine} zoomedLine={zoomedLine} setZoomedLine={setZoomedLine}
              stamp={stamp} quickChord={quickChord} busy={busy} onStartLyric={lyricDraft.startLyric}
              onStampChord={(line, position, chordName) => void editChord(line, { kind: "set", name: chordName, position, beforeChar: false })}
              onOpenChord={pickerState.openChord} />
          )}
          <PaperHitLayer editorRef={editorRef} score={score} layout={layout} page={page} rows={rows} alternateRows={alternateRows}
            voicings={voicings} lyricTool={lyricTool} stamp={stamp} quickChord={stamp ? quickChord : ""}
            dropSlot={chordActions.dropSlot} focusedSlot={focusedSlot} focusedChordKey={focusedChordKey}
            handlers={stableHitHandlers} />
          {lyricDraft.lyric && lyricRow && (
            <PaperLyricOverlay score={score} lyric={lyricDraft.lyric} lyricRow={lyricRow} androidPractice={androidPractice}
              busy={busy} feedback={feedback} onChangeText={lyricDraft.updateLyricText} onSubmit={lyricDraft.submitLyricDraft}
              onCancel={() => lyricDraft.cancelLyricDraft(true)} onSplit={lyricDraft.splitCurrentLyric}
              onStepLine={lyricDraft.stepLyricLine} onAddAlternate={lyricDraft.addAlternateVerse} />
          )}
          {pickerState.picker && (
            <PaperChordPicker score={score} picker={pickerState.picker} pickerForm={pickerState.pickerForm}
              existing={pickerState.existing} shapes={shapes} selected={selected} name={pickerState.name}
              setName={pickerState.setName} before={pickerState.before} setBefore={pickerState.setBefore}
              setShapeId={pickerState.setShapeId} applyAllVoicings={pickerState.applyAllVoicings}
              setApplyAllVoicings={pickerState.setApplyAllVoicings}
              sameChordCount={countMatchingChords(score, pickerState.existing?.Name)} palette={palette} busy={busy}
              androidPractice={androidPractice} feedback={feedback} capturedFeedback={pickerFeedback.current}
              onClose={() => { if (!busy) { const p = pickerState.picker; pickerState.setPicker(undefined); if (p) restorePaperFocus(p.anchor, p.line, p.position); } }}
              onSaveChord={pickerState.savePickerChord} onApplyVoicing={(all) => pickerState.applyVoicing(selected, all)}
              onToggleBefore={async () => {
                const p = pickerState.picker;
                if (!p || p.index === undefined || !pickerState.existing) return;
                if (!(await moveChord(p.line, p.index, p.position, !pickerState.existing.BeforeChar))) return;
                pickerState.setPicker(undefined);
                restorePaperFocus(p.anchor, p.line, p.position);
              }}
              onRemoveChord={async () => {
                const p = pickerState.picker;
                if (!p || p.index === undefined) return;
                if (await editChord(p.line, { kind: "remove", chordIndex: p.index })) {
                  pickerState.setPicker(undefined);
                  restorePaperFocus(undefined, p.line, p.position, true);
                }
              }}
              onOpenFingeringAssist={openFingeringAssist} onAudition={chordActions.audition} />
          )}
        </div>
      </ContextMenu.Trigger>
      <PaperChordToolbar chordToolbar={chordToolbar} score={score} activeLine={activeLine} busy={busy}
        shortcutKey={shortcutKey} copiedLine={chordActions.copiedLine} firstChordLine={firstChordLine}
        selectedChordIndex={selectedChordIndex} showQuickCopy={quickCopyTarget >= 0 && activeLine !== undefined}
        quickCopyTarget={quickCopyTarget} onCopyLine={chordActions.copyLineChords} onPasteLine={chordActions.pasteLineChords}
        onOptimizeVoicings={optimizeVoicings}
        onRemoveSelectedChord={() => { if (activeLine !== undefined && selectedChordIndex >= 0) void editChord(activeLine, { kind: "remove", chordIndex: selectedChordIndex }); }}
        onOpenClearChords={() => setClearChords(true)}
        onRequestCopyNext={() => { if (!busy && quickCopyTarget >= 0 && activeLine !== undefined) chordActions.requestCopyToNextLine(activeLine); }} />
      <PaperConfirmAndReplaceDialogs score={score} busy={busy} feedback={feedback} firstChordLine={firstChordLine}
        copyNextConfirm={chordActions.copyNextConfirm} setCopyNextConfirm={chordActions.setCopyNextConfirm}
        onCopyToNextLine={chordActions.copyToNextLine} clearChords={clearChords} setClearChords={setClearChords}
        replacement={replacement} setReplacement={setReplacement} editChord={editChord} />
      {assist && assistChord?.Name === assist.name && (
        <FingeringAssist key={`${assist.line}:${assist.index}:${assist.name}`} name={assist.name}
          keyName={paletteKeyName(score.SelectedKey || score.OriginalKey || "C")}
          cached={Array.isArray(voicings[assist.name]) ? voicings[assist.name] : undefined}
          existing={selectedVoicing(voicings[assist.name], assistChord.ShapeId)}
          nonstandard={hasNonstandardChordTuning(score)} capo={String(score.Capo ?? "")}
          tone={tone} busy={busy} feedback={feedback}
          close={() => { const target = assist; setAssist(undefined); restorePaperFocus(target.anchor, target.line, target.position); }}
          preview={(shape) => <ChordDiagram name={assist.name} shape={shape} />}
          apply={async (entry, reuse) => {
            if (!entry.frets || score.Lines[assist.line]?.IsReferenceLine) return false;
            const fingers = entry.frets.map((fret, i) => ((fret ?? 0) > 0 ? (entry.fingers?.[i] ?? 0) : 0));
            const saved = await editChord(assist.line, {
              kind: "setLocalFingering", chordIndex: assist.index, expectedName: assist.name,
              expectedPosition: assist.position, expectedBeforeChar: assist.before, expectedShapeId: assist.shapeId,
              frets: entry.frets, fingers,
            });
            if (!saved) return false;
            if (reuse) await saveFingeringSuggestion({ ...entry, fingers });
            return true;
          }} />
      )}
      {voicingDialog && (
        <PaperVoicingDialog score={score} voicings={voicings} voicingDialog={voicingDialog} setVoicingDialog={setVoicingDialog}
          tone={tone} busy={busy} feedback={feedback} message={message} editChord={editChord}
          onAudition={chordActions.audition}
          onClose={() => { const target = voicingDialog; const pos = score.Lines[target.line]?.Chords[target.index]?.Position ?? 0; setVoicingDialog(undefined); restorePaperFocus(target.anchor, target.line, pos); }} />
      )}
      <PaperContextMenu score={score} voicings={voicings} busy={busy} shortcutKey={shortcutKey}
        copiedLine={chordActions.copiedLine} contextChord={contextChord} contextLine={contextLine}
        onAudition={chordActions.audition} onAuditionLine={chordActions.auditionLine}
        onOpenChord={pickerState.openChord} onOpenReplacement={setReplacement}
        onOpenFingeringAssist={openFingeringAssist} onShowVoicingDialog={showVoicingDialog} editChord={editChord}
        onCopyLine={chordActions.copyLineChords} onPasteLine={chordActions.pasteLineChords}
        onRequestCopyToNextLine={chordActions.requestCopyToNextLine} onStartLyric={lyricDraft.startLyric}
        onMergeLyric={mergeLyric} arrangeAt={arrangeAt} insertTabAt={insertTabAt} />
    </ContextMenu.Root>
  );
}
