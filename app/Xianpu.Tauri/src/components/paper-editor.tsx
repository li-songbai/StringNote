import { usePlatform } from "@/platform";
import { scoreClipboardShortcut } from "@/platform/macos";
import { invoke } from "@tauri-apps/api/core";
import { ChevronDown } from "lucide-react";
import { ContextMenu, DropdownMenu } from "radix-ui";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type DragEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { nextScorePageSlot, nextScoreSlot, scoreEditRows, scoreOverviewTargets, type Chord, type Score, type ScoreLayout } from "@/score";
import type { GuitarTone, Message } from "@/session";
import { chordAlternatives, detectBarres, hasNonstandardChordTuning, paletteKeyName, selectedVoicing, type CustomPaletteChord, type Voicing, type Voicings } from "@/chord-diagram";
import { resolveChordPickerPrimaryAction, type ActiveLyricDraft } from "@/lyric-draft";
import { paperPopupPosition, visiblePaperAnchor } from "@/popup-position";
import { scorePartStarts, type ChordEdit } from "./score-editor";
import { ConfirmDialog, StudioDialog, StudioInspector, type DialogFeedback } from "./studio-dialog";
import { FingeringAssist } from "./fingering-assist";

export const chordDragType = "application/x-stringnote-chord";
type DraggedChord = { name: string } | { line: number; index: number };
type Slot = { line: number; position: number };
function visibleChordAnchor(anchor: HTMLElement) {
  if (!anchor.isConnected) return;
  return visiblePaperAnchor(anchor.getBoundingClientRect(),
    { top: 0, left: 0, right: window.innerWidth, bottom: window.innerHeight },
    anchor.closest("main")?.getBoundingClientRect(),
    anchor.closest("[data-score-paper-viewport]")?.getBoundingClientRect());
}
const chordNameKey = (name: string) => name.trim().replaceAll("♯", "#").replaceAll("♭", "b").toLowerCase();
function handPosition(shape: Voicing) {
  const fretted = shape.frets.filter((fret): fret is number => fret !== null && fret > 0);
  return fretted.length ? Math.min(...fretted) : 1;
}

export function dragChord(event: DragEvent, chord: DraggedChord) {
  event.dataTransfer.effectAllowed = "index" in chord ? "move" : "copy";
  event.dataTransfer.setData(chordDragType, JSON.stringify(chord));
}

function ChordDiagram({ name, shape }: { name: string; shape: Voicing }) {
  const { frets, fingers } = shape;
  const base = Math.max(1, Math.min(...frets.filter((fret): fret is number => fret !== null && fret > 0)));
  const first = Math.max(...frets.map((fret) => fret ?? 0)) <= 4 ? 1 : base;
  const rows = Math.max(4, Math.max(...frets.map((fret) => fret ?? 0)) - first + 1);
  const barres = detectBarres(shape);
  return <svg role="img" aria-label={`${name} 左手指法，从六弦到一弦`} width="124" height={32 + rows * 16}
    viewBox={`0 0 124 ${32 + rows * 16}`}>
    {first > 1 && <text fill="var(--muted)" x="22" y="34" textAnchor="end" fontSize="10" fontWeight="600">{first}品</text>}
    {Array.from({ length: rows + 1 }, (_, row) =>
      <line key={row} x1="30" x2="105" y1={22 + row * 16} y2={22 + row * 16}
        stroke="currentColor" strokeWidth={row === 0 && first === 1 ? 3 : 1} />)}
    {frets.map((fret, index) => {
      const x = 30 + index * 15;
      return <g key={`str-${index}`}>
        <line x1={x} x2={x} y1="22" y2={22 + rows * 16} stroke="currentColor" />
        {(fret === null || fret === 0) && <text fill={fret === 0 ? "var(--brand-ink)" : "var(--muted)"} x={x} y="13"
          textAnchor="middle" fontSize="11.5">{fret === null ? "×" : "○"}</text>}
      </g>;
    })}
    {barres.map((barre) => {
      const x1 = 30 + barre.from * 15;
      const x2 = 30 + barre.to * 15;
      const cy = 30 + (barre.fret - first) * 16;
      return <g key={`barre-${barre.fret}-${barre.from}`}>
        <rect x={x1 - 4.4} y={cy - 4.4} width={x2 - x1 + 8.8} height="8.8" rx="4.4" fill="var(--brand)" />
        {barre.finger > 0 && <text x={(x1 + x2) / 2} y={cy + 2.8} textAnchor="middle" fill="var(--primary-fg)" fontSize="8" fontWeight="600">{barre.finger}</text>}
      </g>;
    })}
    {frets.map((fret, index) => {
      if (!fret || barres.some((barre) => barre.fret === fret && index >= barre.from && index <= barre.to)) return null;
      const x = 30 + index * 15;
      const cy = 30 + (fret - first) * 16;
      return <g key={`dot-${index}`}>
        <circle cx={x} cy={cy} r="5" fill="var(--brand)" />
        {!!fingers[index] && <text x={x} y={cy + 3} textAnchor="middle" fill="var(--primary-fg)" fontSize="8" fontWeight="600">{fingers[index]}</text>}
      </g>;
    })}
  </svg>;
}

export function PaperEditor({ scoreId = "", score, layout, page, showPage, busy, quickChord, setQuickChord, palette, stamp, voicings, message, tone, arrangeAt, insertTabAt, feedback,
  lyricTool, finishLyricTool, revealLyricLine, selectLine, editLyric, splitLyric, mergeLyric, editChord, moveChord,
  activeLine, chordToolbar, optimizeVoicings, editAlternate, saveFingeringSuggestion, onLyricDraftChange }: {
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
  editChord: (line: number, edit: ChordEdit) => Promise<Score | undefined>;
  saveFingeringSuggestion: (entry: CustomPaletteChord) => Promise<void>;
  moveChord: (line: number, index: number, position: number, before: boolean, targetLine?: number) => Promise<Score | undefined>;
  onLyricDraftChange?: (draft: ActiveLyricDraft | null) => void;
}) {
  const rows = useMemo(() => scoreEditRows(layout, page), [layout, page]);
  const alternateRows = useMemo(() => scoreEditRows(layout, page, true).filter((row) => row.verse), [layout, page]);
  const editor = useRef<HTMLDivElement>(null);
  const { androidPractice, macosShell } = usePlatform();
  const shortcutKey = macosShell ? "⌘" : "Ctrl";
  const pickerForm = useRef<HTMLFormElement>(null);
  const pickerFeedback = useRef(feedback);
  const pendingFocus = useRef<{ page: number; row: number; slot: number } | null>(null);
  const [lyric, setLyric] = useState<{ line: number; at: number; text: string; verse?: number }>();
  const [lyricSaveError, setLyricSaveError] = useState(false);
  const [zoomedLine, setZoomedLine] = useState<number>();
  const [picker, setPicker] = useState<(Slot & {
    x: number; y: number; above: boolean; maxHeight: number; index?: number; anchor: HTMLElement;
  })>();
  const [shapeId, setShapeId] = useState("");
  const [applyAllVoicings, setApplyAllVoicings] = useState(false);
  const [name, setName] = useState("");
  const [before, setBefore] = useState(false);
  const [dropSlot, setDropSlot] = useState<Slot>();
  const [contextLine, setContextLine] = useState<number>();
  const [contextChord, setContextChord] = useState<{ line: number; index: number; anchor: HTMLElement }>();
  const [activeChord, setActiveChord] = useState<{ line: number; position: number; before: boolean }>();
  const [clearChords, setClearChords] = useState(false);
  const firstChordLine = score.Lines.findIndex((line) => !line.IsReferenceLine && line.Chords.length > 0);
  const selectedChordIndex = activeChord && activeChord.line === activeLine
    ? score.Lines[activeChord.line]?.Chords.findIndex((chord) => chord.Position === activeChord.position && !!chord.BeforeChar === activeChord.before) ?? -1
    : -1;
  const menuChord = contextChord && score.Lines[contextChord.line]?.Chords[contextChord.index];
  const menuShapes = menuChord && Array.isArray(voicings[menuChord.Name]) ? voicings[menuChord.Name].filter(shape => !shape.suggestionOnly) : undefined;
  const menuShape = selectedVoicing(menuShapes, menuChord?.ShapeId);
  const menuShapeIndex = Math.max(0, menuShapes?.findIndex((shape) => shape.id === menuShape?.id) ?? -1);
  const nextMenuShapeIndex = menuShapes?.length ? (menuShapeIndex + 1) % menuShapes.length : 0;
  const nextMenuShape = menuShapes && menuShapes.length > 1 ? menuShapes[nextMenuShapeIndex] : undefined;
  const menuLine = contextChord && score.Lines[contextChord.line];
  const menuLineSummary = menuLine?.Chords.map((chord) => chord.Name).join(" - ");
  const [replacement, setReplacement] = useState<{ line: number; index: number; source: string; name: string; count: number }>();
  const [assist, setAssist] = useState<{ line: number; index: number; anchor: HTMLElement; name: string; position: number; before: boolean; shapeId: string }>();
  const assistChord = assist && score.Lines[assist.line]?.Chords[assist.index];
  function openFingeringAssist(line: number, index: number, anchor: HTMLElement) {
    const row = score.Lines[line];
    const chord = row?.Chords[index];
    if (busy || !chord || row.IsReferenceLine) return;
    setPicker(undefined);
    selectLine(line);
    setAssist({ line, index, anchor, name: chord.Name, position: chord.Position,
      before: !!chord.BeforeChar, shapeId: chord.ShapeId ?? "" });
  }
  function closeFingeringAssist() {
    if (!assist) return;
    setAssist(undefined);
    requestAnimationFrame(() => assist.anchor.focus({ preventScroll: true }));
  }
  const [voicingDialog, setVoicingDialog] = useState<{ line: number; index: number; anchor: HTMLElement; selectedId: string; all: boolean; alternative?: string }>();
  const dialogChord = voicingDialog && score.Lines[voicingDialog.line]?.Chords[voicingDialog.index];
  const dialogShapes = dialogChord && Array.isArray(voicings[dialogChord.Name]) ? voicings[dialogChord.Name].filter(shape => !shape.suggestionOnly) : undefined;
  const dialogShape = selectedVoicing(dialogShapes, voicingDialog?.selectedId);
  const neighborPositions = useMemo(() => {
    if (!voicingDialog) return [];
    const anchors = score.Lines.flatMap((line, at) => line.IsReferenceLine ? [] :
      line.Chords.map((chord, index) => ({ chord, line: at, index })));
    const index = anchors.findIndex((anchor) => anchor.line === voicingDialog.line && anchor.index === voicingDialog.index);
    if (index < 0) return [];
    return [anchors[index - 1], anchors[index + 1]].flatMap((anchor, side) => {
      if (!anchor) return [];
      const shape = selectedVoicing(voicings[anchor.chord.Name], anchor.chord.ShapeId);
      return shape ? [{ label: side === 0 ? "前" : "后", name: anchor.chord.Name, shape, fret: handPosition(shape) }] : [];
    });
  }, [score, voicingDialog?.line, voicingDialog?.index, voicings]);
  const beforeChord = neighborPositions.find(item => item.label === "前");
  const afterChord = neighborPositions.find(item => item.label === "后");
  const alternatives = useMemo(() => chordAlternatives(dialogChord?.Name ?? "", beforeChord?.name, afterChord?.name),
    [dialogChord?.Name, beforeChord?.name, afterChord?.name]);
  const [variants, setVariants] = useState<Voicings>({});
  useEffect(() => {
    if (!alternatives.length) return;
    let cancelled = false;
    void invoke<Voicings>("score_chord_voicings", { names: alternatives.map(item => item.name) })
      .then(result => { if (!cancelled) setVariants(result); })
      .catch(error => { if (!cancelled) message(String(error), true); });
    return () => { cancelled = true; };
  }, [alternatives, message]);
  const alternative = voicingDialog?.alternative;
  const previewShape = alternative ? variants[alternative]?.[0] : dialogShape;
  const shiftedFrets = (shape: Voicing) => neighborPositions.reduce((sum, neighbor) =>
    sum + Math.abs(handPosition(shape) - neighbor.fret), 0);
  const nearest = dialogShapes?.length && neighborPositions.length
    ? Math.min(...dialogShapes.map(shiftedFrets)) : undefined;
  const sameChordCount = menuChord ? score.Lines.reduce((count, row) =>
    row.IsReferenceLine ? count : count + row.Chords.filter((chord) => chordNameKey(chord.Name) === chordNameKey(menuChord.Name)).length, 0) : 0;
  const dialogSameChordCount = dialogChord ? score.Lines.reduce((count, row) =>
    row.IsReferenceLine ? count : count + row.Chords.filter((chord) => chordNameKey(chord.Name) === chordNameKey(dialogChord.Name)).length, 0) : 0;
  const [copiedLine, setCopiedLine] = useState<Score["Lines"][number]>();
  const [copyNextConfirm, setCopyNextConfirm] = useState<{ from: number; to: number; score: Score; returnFocus?: HTMLElement | null }>();
  const [focusedSlot, setFocusedSlot] = useState<{ row: number; slot: number }>({ row: 0, slot: 0 });
  const [focusedChordKey, setFocusedChordKey] = useState<string | null>(null);
  function showVoicingDialog(line: number, index: number, anchor: HTMLElement) {
    const chord = score.Lines[line]?.Chords[index];
    if (busy || !chord) return;
    const shape = selectedVoicing(voicings[chord.Name], chord.ShapeId);
    if (!shape) return;
    setPicker(undefined);
    selectLine(line);
    setVoicingDialog({ line, index, anchor, selectedId: shape.id, all: false });
  }

  function closeVoicingDialog() {
    if (!voicingDialog) return;
    setVoicingDialog(undefined);
    requestAnimationFrame(() => voicingDialog.anchor.focus({ preventScroll: true }));
  }

  async function saveDialogVoicing(shape: Voicing) {
    if (!voicingDialog || busy || score.Lines[voicingDialog.line]?.IsReferenceLine) return;
    if (alternative && dialogChord) {
      if (await editChord(voicingDialog.line, { kind: "set", name: alternative, position: dialogChord.Position,
        beforeChar: !!dialogChord.BeforeChar })) closeVoicingDialog();
      return;
    }
    if (await editChord(voicingDialog.line, { kind: "setVoicing", chordIndex: voicingDialog.index,
      shapeId: shape.id, all: voicingDialog.all })) closeVoicingDialog();
  }
  const starts = useMemo(() => scorePartStarts(score), [score]);
  function canMergeAt(first: number) {
    const left = score.Lines[first];
    const right = score.Lines[first + 1];
    return !!left && !!right && !left.IsReferenceLine && !right.IsReferenceLine
      && !score.TabSections.some((tab) => (tab.Kind === 1 || tab.Kind === "Interlude") && tab.InsertAfterLineIndex === first);
  }
  const contextPart = contextLine === undefined ? -1 : starts.filter((start) => start <= contextLine).length - 1;
  const contextStart = starts[contextPart];
  const contextPartLength = contextPart < 0 ? 0
    : (starts[contextPart + 1] ?? score.Lines.length) - contextStart;
  const contextPartTitle = score.Lines[contextStart]?.PartTitle?.trim()
    || (starts.length === 1 ? "全曲" : `段落 ${contextPart + 1}`);

  function canCopyLine(index: number) {
    const line = score.Lines[index];
    return !!line && !line.IsReferenceLine && line.Chords.length > 0;
  }

  function nextEditableLine(index: number) {
    return score.Lines.findIndex((line, at) => at > index && !line.IsReferenceLine);
  }

  function copyLineChords(index: number) {
    if (busy || !canCopyLine(index)) return;
    setCopiedLine(score.Lines[index]);
    message(`已复制本句和弦。可在目标句右键粘贴，或按 ${shortcutKey}+V。`);
  }

  async function pasteLineChords(index: number, source = copiedLine, wholePart = false) {
    if (busy || !source || !score.Lines[index] || score.Lines[index].IsReferenceLine) return;
    const updated = await editChord(index, { kind: "pasteLine", sourceText: source.Text, chords: source.Chords, wholePart });
    if (!updated) return;
    selectLine(index);
    setPicker(undefined);
  }

  function copyToNextLine(index: number, returnFocus?: HTMLElement | null) {
    const next = nextEditableLine(index);
    if (next < 0 || !canCopyLine(index) || busy) return;
    const source = score.Lines[index];
    setCopiedLine(source);
    void pasteLineChords(next, source).then(() => {
      if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    });
  }

  function requestCopyToNextLine(fromLine: number, trigger?: HTMLElement | null) {
    if (busy || !canCopyLine(fromLine)) return;
    const targetLine = nextEditableLine(fromLine);
    if (targetLine < 0) return;
    const returnFocus = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    if (score.Lines[targetLine].Chords.length > 0) {
      setCopyNextConfirm({ from: fromLine, to: targetLine, score, returnFocus });
    } else {
      copyToNextLine(fromLine, returnFocus);
    }
  }

  const quickCopyTarget = activeLine === undefined || lyricTool || stamp || !canCopyLine(activeLine)
    ? -1 : nextEditableLine(activeLine);
  const showQuickCopy = quickCopyTarget >= 0 && activeLine !== undefined;

  function requestCopyNext() {
    if (busy || !showQuickCopy || activeLine === undefined) return;
    requestCopyToNextLine(activeLine);
  }

  function handleLineChordShortcut(event: ReactKeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.defaultPrevented || event.nativeEvent.isComposing || busy) return false;
    const key = scoreClipboardShortcut(event, macosShell);
    if (key === "c" && canCopyLine(index)) {
      if (!event.repeat) copyLineChords(index);
    } else if (key === "v" && copiedLine && !score.Lines[index]?.IsReferenceLine) {
      if (!event.repeat) void pasteLineChords(index);
    } else if (key === "d" && canCopyLine(index) && nextEditableLine(index) >= 0) {
      if (!event.repeat) requestCopyToNextLine(index, event.currentTarget);
    } else return false;
    event.preventDefault();
    return true;
  }

  function keepPendingLyric() {
    if (!lyricDirty && !lyricSaveError) return false;
    message("本句歌词尚未保存，请先保存或取消本次修改。", true);
    return true;
  }

  function openChord(slot: Slot, anchor: HTMLElement, index?: number, seed = quickChord) {
    if (busy || (index === undefined && score.Lines[slot.line].IsReferenceLine)) return;
    if (keepPendingLyric()) return;
    const rect = visibleChordAnchor(anchor);
    if (!rect) return;
    selectLine(slot.line);
    const chord = index === undefined ? undefined : score.Lines[slot.line].Chords[index];
    setActiveChord(chord ? { line: slot.line, position: chord.Position, before: !!chord.BeforeChar } : undefined);
    setLyric(undefined);
    setLyricSaveError(false);
    setName(chord?.Name ?? seed);
    setBefore(chord?.BeforeChar ?? false);
    setShapeId(chord?.ShapeId ?? "");
    setApplyAllVoicings(false);
    pickerFeedback.current = feedback;
    setPicker({ ...slot, index, anchor, ...paperPopupPosition(rect,
      { width: window.innerWidth, height: window.innerHeight }, chord ? 420 : 260) });
  }

  useEffect(() => {
    if (!picker || androidPractice) return;
    const close = (event: PointerEvent) => {
      if (!busy && event.target instanceof Element && !event.target.closest("[data-paper-control]")) setPicker(undefined);
    };
    window.addEventListener("pointerdown", close);
    const escape = (event: KeyboardEvent) => {
      if (!busy && event.key === "Escape" && !event.isComposing) {
        setPicker(undefined);
        picker.anchor.focus({ preventScroll: true });
      }
    };
    window.addEventListener("keydown", escape);
    const reposition = (event: Event) => {
      if (event.target instanceof Node && pickerForm.current?.contains(event.target)) return;
      const { anchor } = picker;
      const rect = visibleChordAnchor(anchor);
      if (!rect) {
        setPicker(undefined);
        return;
      }
      const position = paperPopupPosition(rect, { width: window.innerWidth, height: window.innerHeight },
        picker.index === undefined ? 260 : 420);
      setPicker((current) => current && current.anchor === anchor ? { ...current, ...position } : current);
    };
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", escape);
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
    };
  }, [picker, busy, androidPractice]);

  function startLyric(line: number, at: number, verse = 0) {
    if (!keepPendingLyric()) beginLyric(line, at, verse);
  }

  function beginLyric(line: number, at: number, verse = 0) {
    if (busy || score.Lines[line].IsReferenceLine) return;
    selectLine(line);
    setPicker(undefined);
    setLyricSaveError(false);
    setLyric({ line, at, verse, text: verse ? score.Lines[line].AltLyrics[verse - 1] ?? "" : score.Lines[line].Text });
    finishLyricTool();
  }

  function cancelLyricDraft() {
    setLyricSaveError(false);
    setLyric(undefined);
  }

  const lyricBaseline = lyric
    ? (lyric.verse ? score.Lines[lyric.line]?.AltLyrics[lyric.verse - 1] ?? "" : score.Lines[lyric.line]?.Text ?? "")
    : "";
  const lyricDirty = Boolean(lyric && lyric.text !== lyricBaseline);

  const lyricSubmitRef = useRef<() => Promise<boolean>>(async () => true);
  lyricSubmitRef.current = async () => {
    if (!lyric) return true;
    if (!lyricDirty) {
      setLyricSaveError(false);
      setLyric(undefined);
      return true;
    }
    const saved = lyric.verse
      ? await editAlternate(lyric.line, lyric.verse, lyric.text)
      : await editLyric(lyric.line, lyric.text);
    if (saved) {
      setLyricSaveError(false);
      setLyric(undefined);
      return true;
    }
    setLyricSaveError(true);
    return false;
  };

  useEffect(() => {
    if (!onLyricDraftChange) return;
    if (!lyric) {
      onLyricDraftChange(null);
      return;
    }
    onLyricDraftChange({
      scoreId,
      line: lyric.line,
      verse: lyric.verse ?? 0,
      dirty: lyricDirty,
      error: lyricSaveError,
      flush: () => lyricSubmitRef.current(),
    });
  }, [onLyricDraftChange, scoreId, lyric, lyricDirty, lyricSaveError]);

  useEffect(() => () => { onLyricDraftChange?.(null); }, [onLyricDraftChange]);

  async function dropChord(event: DragEvent, slot: Slot) {
    if (!event.dataTransfer.types.includes(chordDragType)) return;
    event.preventDefault();
    event.stopPropagation();
    setDropSlot(undefined);
    if (busy) return;
    let source: DraggedChord;
    try { source = JSON.parse(event.dataTransfer.getData(chordDragType)); } catch { return; }
    if (!source || typeof source !== "object") return;
    if ("index" in source) {
      const chord = score.Lines[source.line]?.Chords[source.index];
      if (chord && (source.line !== slot.line || chord.Position !== slot.position)) {
        await moveChord(source.line, source.index, slot.position, chord.BeforeChar, slot.line);
      }
    } else if ("name" in source && typeof source.name === "string") {
      await editChord(slot.line, { kind: "set", name: source.name, position: slot.position, beforeChar: false });
    }
    setPicker(undefined);
  }

  const existing = picker && picker.index !== undefined ? score.Lines[picker.line]?.Chords[picker.index] : undefined;
  const pickerReadOnly = busy || !picker || !!score.Lines[picker.line]?.IsReferenceLine;
  const oppositeOccupied = !!existing && !!picker && score.Lines[picker.line]?.Chords.some(
    (chord) => chord.Position === existing.Position && chord.BeforeChar !== existing.BeforeChar);
  async function savePickerChord(chordName: string) {
    if (!picker || pickerReadOnly || !chordName.trim()) return;
    if (!await editChord(picker.line, {
      kind: "set", name: chordName, position: picker.position, beforeChar: existing?.BeforeChar ?? before,
    })) return;
    setQuickChord(chordName.trim());
    setPicker(undefined);
    picker.anchor.focus({ preventScroll: true });
  }
  const shapes = existing && Object.hasOwn(voicings, existing.Name) ? voicings[existing.Name]?.filter(shape => !shape.suggestionOnly) : undefined;
  const selected = selectedVoicing(shapes, shapeId);
  const lyricRows = lyric && [...rows, ...alternateRows].filter((row) => row.line === lyric.line);
  const lyricRow = lyric && (lyricRows?.filter((row) => row.verse === (lyric.verse ?? 0) &&
    (row.slots[0]?.position ?? 0) <= lyric.at).at(-1) ?? lyricRows?.at(-1));

  useLayoutEffect(() => {
    const location = pendingFocus.current;
    if (!location || location.page !== page) return;
    pendingFocus.current = null;
    editor.current?.querySelector<HTMLButtonElement>(
      `[data-lyric-slot][data-row="${location.row}"][data-slot="${location.slot}"]`)?.focus();
  }, [page]);

  function navigate(event: ReactKeyboardEvent<HTMLButtonElement>, rowIndex: number, slotIndex: number) {
    const key = event.key;
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Tab"].includes(key)) return;
    const location = nextScoreSlot(rows, score, rowIndex, slotIndex, key, event.shiftKey);
    const next = location && editor.current
      ?.querySelector<HTMLButtonElement>(`[data-lyric-slot][data-row="${location.row}"][data-slot="${location.slot}"]`);
    if (!next && page !== undefined) {
      const location = nextScorePageSlot(layout, score, page, rows[rowIndex], slotIndex, key, event.shiftKey);
      if (location) {
        event.preventDefault();
        pendingFocus.current = location;
        showPage(location.page);
        return;
      }
    }
    if (next || key !== "Tab") event.preventDefault();
    next?.focus();
  }

  function removeChordFromKeyboard(event: ReactKeyboardEvent<HTMLButtonElement>, line: number, index: number, position: number) {
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey ||
      (event.key !== "Delete" && event.key !== "Backspace") || index < 0 ||
      busy || score.Lines[line]?.IsReferenceLine) return;
    event.preventDefault();
    if (event.repeat) return;
    void editChord(line, { kind: "remove", chordIndex: index }).then((updated) => {
      if (updated && (document.activeElement === document.body || document.activeElement === event.target)) {
        editor.current?.querySelector<HTMLButtonElement>(
          `[data-lyric-slot][data-line="${line}"][data-position="${position}"]`)?.focus({ preventScroll: true });
      }
    });
  }

  async function applyVoicing(all: boolean) {
    if (!picker || picker.index === undefined || !selected || busy) return;
    if (await editChord(picker.line, { kind: "setVoicing", chordIndex: picker.index, shapeId: selected.id, all })) {
      setPicker(undefined);
      picker.anchor.focus({ preventScroll: true });
    }
  }

  function audition(chord: Chord, shape = selectedVoicing(voicings[chord.Name], chord.ShapeId)) {
    if (!shape) {
      message(`${chord.Name} 暂无可试听的指法。`, true);
      return;
    }
    void invoke("audition_score_chord", { frets: shape.frets, capo: String(score.Capo ?? ""), tone })
      .then(() => message(`试听 ${chord.Name}`))
      .catch((error) => message(String(error), true));
  }

  function auditionLine(index: number) {
    const frets = [...score.Lines[index].Chords]
      .sort((a, b) => a.Position - b.Position || Number(b.BeforeChar) - Number(a.BeforeChar))
      .flatMap((chord) => {
        const shape = selectedVoicing(voicings[chord.Name], chord.ShapeId);
        return shape ? [shape.frets] : [];
      });
    if (!frets.length) { message("本句暂无可试听的和弦。", true); return; }
    void invoke("audition_score_progression", { frets, capo: String(score.Capo ?? ""), tone, bpm: score.Bpm || 80 })
      .then(() => message(`试听第 ${index + 1} 句和弦进行。`))
      .catch((error) => message(String(error), true));
  }
  const pickerSameChordCount = existing ? score.Lines.reduce((count, row) =>
    row.IsReferenceLine ? count : count + row.Chords.filter((chord) => chordNameKey(chord.Name) === chordNameKey(existing.Name)).length, 0) : 0;
  const pickerPrimaryAction = resolveChordPickerPrimaryAction({
    existingName: existing?.Name,
    draftName: name,
    hasSelectedVoicing: Boolean(existing && selected),
    selectedShapeId: selected?.id,
    applyAll: applyAllVoicings,
    sameChordCount: pickerSameChordCount,
  });

  async function submitPickerForm() {
    if (pickerPrimaryAction.kind === "voicing") {
      await applyVoicing(pickerPrimaryAction.all);
      return;
    }
    await savePickerChord(name);
  }

  const pickerCanApplyAll = Boolean(
    picker && existing && selected && pickerPrimaryAction.kind === "voicing"
    && !selected.id.startsWith("pinned:") && pickerSameChordCount > 1,
  );
  const pickerVoicingControls = picker && existing && selected && pickerPrimaryAction.kind === "voicing" ? (
    <div className="grid gap-1.5">
      <Button size="sm" type="button" variant="outline" onClick={() => audition(existing, selected)}>试听当前把位</Button>
      {pickerCanApplyAll && (
        <label className="flex cursor-pointer items-center gap-2 rounded-md border border-border/70 bg-secondary/40 px-2.5 py-1.5 text-xs">
          <input type="checkbox" className="size-3.5 shrink-0 accent-[var(--brand)]"
            disabled={busy || score.Lines[picker.line].IsReferenceLine}
            checked={applyAllVoicings}
            onChange={(event) => setApplyAllVoicings(event.target.checked)} />
          <span>同步替换全曲同名「{existing.Name}」（共 {pickerSameChordCount} 处）</span>
        </label>
      )}
    </div>
  ) : null;

  useEffect(() => {
    if (!layout.isReflow) setZoomedLine(undefined);
  }, [layout.isReflow]);

  const reflowZoomBar = (() => {
    if (!layout.isReflow || lyric || activeLine === undefined) return null;
    const line = score.Lines[activeLine];
    if (!line || line.IsReferenceLine) return null;
    const expanded = zoomedLine === activeLine;
    const chars: { position: number; text: string }[] = [];
    let offset = 0;
    for (const ch of line.Text) {
      chars.push({ position: offset, text: ch });
      offset += ch.length;
    }
    chars.push({ position: line.Text.length, text: "" });
    return (
      <div
        data-paper-control
        className="sticky top-2 z-20 mx-2 my-1.5"
        role="region"
        aria-label={`第 ${activeLine + 1} 句放大选字`}
      >
        {!expanded ? (
          <div className="inline-flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-card/95 px-2.5 py-1 text-xs shadow-sm backdrop-blur-xs">
            <span className="font-medium text-muted-foreground">第 {activeLine + 1} 句</span>
            <Button type="button" size="xs" variant="secondary" disabled={busy}
              onClick={() => setZoomedLine(activeLine)}>放大选字</Button>
            <Button type="button" size="xs" variant="outline" disabled={busy}
              onClick={() => startLyric(activeLine, 0)}>改词</Button>
          </div>
        ) : (
          <div className="grid gap-2 rounded-xl border border-[var(--tint-border)] bg-card/98 p-2.5 shadow-lg backdrop-blur-xs">
            <div className="flex items-center justify-between gap-2 text-xs">
              <strong className="font-semibold text-foreground">
                第 {activeLine + 1} 句 · {stamp && quickChord ? `点字放置 ${quickChord}` : "点字填和弦"}
              </strong>
              <div className="flex items-center gap-1">
                <Button type="button" size="xs" variant="outline" disabled={busy}
                  onClick={() => { setZoomedLine(undefined); startLyric(activeLine, 0); }}>改词</Button>
                <Button type="button" size="xs" variant="ghost" onClick={() => setZoomedLine(undefined)}>收起</Button>
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="本句逐字选位">
              {chars.map(({ position, text }) => {
                const slotChords = line.Chords
                  .map((chord, idx) => ({ chord, idx }))
                  .filter(({ chord }) => chord.Position === position);
                const primary = slotChords.find(({ chord }) => !chord.BeforeChar) ?? slotChords[0];
                const labelText = text.trim() || (position >= line.Text.length ? "行末" : "空");
                return (
                  <button
                    key={position}
                    type="button"
                    disabled={busy}
                    aria-label={`第 ${activeLine + 1} 句 ${labelText}${primary ? `，已有 ${primary.chord.Name}` : ""}`}
                    onClick={(event) => {
                      if (stamp && quickChord) {
                        void editChord(activeLine, { kind: "set", name: quickChord, position, beforeChar: false });
                      } else {
                        openChord({ line: activeLine, position }, event.currentTarget, primary?.idx);
                      }
                    }}
                    className={`flex min-h-[46px] min-w-[38px] cursor-pointer flex-col items-center justify-between rounded-md border px-1.5 py-1 text-center transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                      primary
                        ? "border-[var(--tint-border)] bg-accent/70 text-foreground"
                        : "border-border bg-secondary/45 text-foreground hover:border-primary/50 hover:bg-accent/40"
                    }`}
                  >
                    <span className="min-h-[14px] text-[11px] font-bold leading-tight text-[var(--brand-ink)]">
                      {slotChords.map(({ chord }) => (chord.BeforeChar ? `前:${chord.Name}` : chord.Name)).join(" ")}
                    </span>
                    <span className={`leading-none ${text.trim() ? "text-base font-medium" : "text-[11px] text-muted-foreground"}`}>
                      {labelText}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    );
  })();

  return <ContextMenu.Root>
    <ContextMenu.Trigger asChild><div ref={editor} onContextMenu={(event) => {
      if (event.defaultPrevented) return;
      const chord = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-chord-index]") : null;
      if (chord && !busy) {
        setPicker(undefined);
        setContextLine(undefined);
        const line = Number(chord.dataset.chordLine);
        const index = Number(chord.dataset.chordIndex);
        const placement = score.Lines[line]?.Chords[index];
        setActiveChord(placement ? { line, position: placement.Position, before: !!placement.BeforeChar } : undefined);
        selectLine(line);
        setContextChord({ line, index, anchor: chord });
        return;
      }
      setContextChord(undefined);
      const target = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-lyric-slot]") : null;
      const row = target ? rows[Number(target.dataset.row)] : undefined;
      if (!row || busy) { event.preventDefault(); return; }
      setPicker(undefined);
      setActiveChord(undefined);
      setContextLine(row.line);
    }}>
    {reflowZoomBar}
    {scoreOverviewTargets(layout, page).map(({ line, index, name, x, width, top, height }, targetIndex) => {
      const editable = line >= 0;
      const chord = editable ? score.Lines[line]?.Chords[index] : { Name: name, Position: 0, BeforeChar: false };
      if (!chord) return null;
      return <button key={`${line}-${index}-${name}-${targetIndex}`} type="button" data-paper-control data-overview-chord={targetIndex}
        tabIndex={targetIndex === 0 ? 0 : -1}
        className="paper-slot cursor-pointer"
        style={{ left: `${x}%`, width: `${width}%`, top: `${top}%`, height: `${height}%` }}
        aria-label={`谱首 ${chord.Name} · 试听`} title={editable ? "单击试听，右键选择把位（方向键切换谱首和弦）" : "单击试听（六线谱段落和弦）"}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          const items = Array.from(editor.current?.querySelectorAll<HTMLButtonElement>("button[data-overview-chord]") ?? []);
          const currentIdx = items.indexOf(event.currentTarget);
          if (currentIdx < 0) return;
          const nextItem = items[event.key === "ArrowLeft" ? currentIdx - 1 : currentIdx + 1];
          if (!nextItem) return;
          event.preventDefault();
          nextItem.focus();
        }}
        onClick={() => audition(chord)}
        onContextMenu={(event) => {
          event.preventDefault();
          if (editable) showVoicingDialog(line, index, event.currentTarget);
        }} />;
    })}
    {alternateRows.map((row) => <button key={`${row.line}-${row.verse}-${row.slots[0]?.position}`}
      type="button" className="paper-slot" data-paper-control tabIndex={-1} aria-label={`原位编辑第 ${row.verse + 1} 遍歌词`}
      style={{ left: `${row.left}%`, right: `${row.right}%`, top: `${row.lyricTop}%`, height: `${row.lyricHeight}%` }}
      onClick={() => { if (lyricTool) startLyric(row.line, row.slots[0].position, row.verse); }}
      onDoubleClick={() => startLyric(row.line, row.slots[0].position, row.verse)}
      onKeyDown={(event) => {
        if (event.key === "F2" || event.key === "Enter") {
          event.preventDefault();
          startLyric(row.line, row.slots[0].position, row.verse);
        }
      }} />)}
    {(() => {
      const firstPrimaryChordKey = (() => {
        for (const r of rows) {
          const hit = r.chords.find((c) => c.height === r.chordHeight);
          if (hit) return `${r.line}-${hit.index}`;
        }
        return null;
      })();
      const hasFocusedChord = Boolean(
        focusedChordKey && rows.some((r) => r.chords.some((c) => c.height === r.chordHeight && `${r.line}-${c.index}` === focusedChordKey)),
      );
      const activeChordTabKey = hasFocusedChord ? focusedChordKey : firstPrimaryChordKey;
      const activeSlotRow = rows[focusedSlot.row] ? focusedSlot.row : 0;
      const activeSlotCol = rows[activeSlotRow]?.slots[focusedSlot.slot] ? focusedSlot.slot : 0;
      return rows.map((row, rowIndex) => <div key={`${row.line}-${row.slots[0]?.position}`}>
      {row.chords.map(({ index, x, width, top, height }) => {
        const chord = score.Lines[row.line].Chords[index];
        const missing = !score.Lines[row.line].IsReferenceLine && !selectedVoicing(voicings[chord.Name], chord.ShapeId);
        const chordKey = `${row.line}-${index}`;
        const isPrimaryBox = height === row.chordHeight;
        return <button key={`${index}-${height}`} type="button" data-paper-control data-score-shortcut-scope
          data-chord-line={row.line} data-chord-index={index} data-chord-primary={isPrimaryBox || undefined}
          data-needs-fingering={missing || undefined}
          tabIndex={isPrimaryBox && chordKey === activeChordTabKey ? 0 : -1}
          className="paper-slot cursor-grab" style={{ left: `${x}%`, width: `${width}%`, top: `${top}%`, height: `${height}%` }}
          title={missing ? chord.Name + " · 点击补指法图" : chord.Name + " · Alt+单击试听，右键打开菜单，拖动换位"}
          aria-label={chord.Name + (missing ? " · 补指法图" : " 左手指法")}
          draggable={!busy} onDragStart={(event) => dragChord(event, { line: row.line, index })}
          onFocus={() => {
            if (isPrimaryBox) setFocusedChordKey(chordKey);
            selectLine(row.line);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
              const items = Array.from(editor.current?.querySelectorAll<HTMLButtonElement>("button[data-chord-primary]") ?? []);
              const currentIdx = items.indexOf(event.currentTarget);
              if (currentIdx >= 0) {
                const nextItem = items[event.key === "ArrowLeft" ? currentIdx - 1 : currentIdx + 1];
                if (nextItem) {
                  event.preventDefault();
                  nextItem.focus();
                  return;
                }
              }
            }
            if (!handleLineChordShortcut(event, row.line)) removeChordFromKeyboard(event, row.line, index, chord.Position);
          }}
          onClick={(event) => {
            if (missing) openFingeringAssist(row.line, index, event.currentTarget);
            else if (event.altKey) audition(chord);
            else openChord({ line: row.line, position: chord.Position }, event.currentTarget, index);
          }} />;
      })}
      {row.slots.map(({ position, x, width }, index) => {
        const line = score.Lines[row.line];
        const label = Array.from(line.Text.slice(position))[0]?.trim() || (position >= line.Text.length ? "行末" : "空格");
        const slot = { line: row.line, position };
        return <button key={position} type="button" data-paper-control data-lyric-slot data-score-shortcut-scope
          data-row={rowIndex} data-slot={index} data-line={row.line} data-position={position}
          tabIndex={rowIndex === activeSlotRow && index === activeSlotCol ? 0 : -1}
          aria-label={`第 ${row.line + 1} 行 ${label}，填和弦，F2 改词`}
          className={`paper-slot ${dropSlot?.line === row.line && dropSlot.position === position ? "paper-drop-slot" : ""}`}
          style={{ left: `${x}%`, width: `${width}%`, top: `${row.lyricTop}%`, height: `${row.lyricHeight}%` }}
          onFocus={() => {
            setFocusedSlot({ row: rowIndex, slot: index });
            selectLine(row.line);
          }}
          onClick={(event) => {
            if (lyricTool) startLyric(row.line, position);
            else if (stamp && quickChord && !busy && !line.IsReferenceLine) {
              if (event.detail <= 1) void editChord(row.line, { kind: "set", name: quickChord, position, beforeChar: false });
            }
            else if (event.detail <= 1) openChord(slot, event.currentTarget);
          }}
          onDoubleClick={() => { if (!stamp) startLyric(row.line, position); }}
          onKeyDown={(event) => {
            if (handleLineChordShortcut(event, row.line)) return;
            if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
            const onCharIndex = line.Chords.findIndex((chord) => chord.Position === position && !chord.BeforeChar);
            const chordIndex = onCharIndex >= 0 ? onCharIndex
              : line.Chords.findIndex((chord) => chord.Position === position);
            if (event.key === "F2") {
              event.preventDefault();
              startLyric(row.line, position);
            } else if (event.key === "Delete" || event.key === "Backspace") {
              removeChordFromKeyboard(event, row.line, chordIndex, position);
            } else if ((event.key === "Enter" || event.key === " ") && !lyricTool) {
              event.preventDefault();
              if (!event.repeat) {
                const chord = line.Chords[chordIndex];
                if (chord && !selectedVoicing(voicings[chord.Name], chord.ShapeId) && !line.IsReferenceLine)
                  openFingeringAssist(row.line, chordIndex, event.currentTarget);
                else openChord(slot, event.currentTarget, chordIndex < 0 ? undefined : chordIndex);
              }
            } else if (/^[A-Ga-g]$/.test(event.key)) {
              event.preventDefault();
              openChord(slot, event.currentTarget, undefined, event.key.toUpperCase());
            } else navigate(event, rowIndex, index);
          }}
          onDragOver={(event) => {
            if (busy || !event.dataTransfer.types.includes(chordDragType)) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = event.dataTransfer.effectAllowed === "move" ? "move" : "copy";
            setDropSlot(slot);
          }}
          onDragLeave={() => setDropSlot(undefined)}
          onDrop={(event) => void dropChord(event, slot)} />;
      })}
    </div>);
    })()}
    {lyric && lyricRow && (androidPractice ? (
      <StudioDialog label={lyric.verse ? `编辑第 ${lyric.verse + 1} 遍叠行歌词` : "编辑本句歌词"} editor={{ busy, feedback }}
        close={() => { if (!busy) cancelLyricDraft(); }}>
        <form className="grid gap-3 p-5" onSubmit={async (event) => {
          event.preventDefault();
          if (busy) return;
          await lyricSubmitRef.current();
        }}>
          <Input autoFocus aria-label="原位歌词" value={lyric.text} disabled={busy}
            onChange={(event) => { if (lyricSaveError) setLyricSaveError(false); setLyric({ ...lyric, text: event.target.value }); }} />
          <div className="studio-dialog-actions">
            {!lyric.verse && <Button size="sm" type="button" variant="outline" className="mr-auto" disabled={busy || !lyric.text.trim()}
              onClick={async () => {
                if (lyric.text !== score.Lines[lyric.line].Text && !await editLyric(lyric.line, lyric.text)) {
                  setLyricSaveError(true);
                  return;
                }
                setLyricSaveError(false);
                beginLyric(lyric.line, 0, score.Lines[lyric.line].AltLyrics.length + 1);
              }}>＋ 叠行</Button>}
            <Button size="sm" type="button" variant="outline" disabled={busy} onClick={cancelLyricDraft}>取消</Button>
            <Button size="sm" type="submit" disabled={busy}>保存</Button>
          </div>
        </form>
      </StudioDialog>
    ) : <form key={`${lyric.line}-${lyric.verse ?? 0}`} className="paper-lyric-form" style={{
      top: `${lyricRow.lyricTop}%`, left: `${Math.min(lyricRow.left, 55)}%`,
      right: `${score.ColumnMode === 2 ? lyricRow.right : 5}%`,
    }} onSubmit={async (event) => {
      event.preventDefault();
      if (busy) return;
      await lyricSubmitRef.current();
    }} onKeyDown={(event) => {
      if (event.key === "Escape" && !event.nativeEvent.isComposing && !busy) cancelLyricDraft();
      if (event.key === "Enter" && event.nativeEvent.isComposing) event.preventDefault();
    }}>
      <Input autoFocus aria-label="原位歌词" title="Shift+Enter 断句，↑/↓ 切句" className="min-w-[140px] flex-1" value={lyric.text} readOnly={busy}
        onChange={(event) => { if (lyricSaveError) setLyricSaveError(false); setLyric({ ...lyric, text: event.target.value }); }}
        onKeyDown={async (event) => {
          if (busy || lyric.verse || event.nativeEvent.isComposing) return;
          if (event.key === "Enter" && event.shiftKey) {
            event.preventDefault();
            const next = await splitLyric(lyric.line, lyric.text, event.currentTarget.selectionStart ?? lyric.text.length);
            if (next) {
              setLyricSaveError(false);
              setLyric({ line: lyric.line + 1, at: 0, text: next.Lines[lyric.line + 1].Text });
            } else setLyricSaveError(true);
          } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            const line = lyric.line + (event.key === "ArrowUp" ? -1 : 1);
            if (!score.Lines[line] || score.Lines[line].IsReferenceLine) return;
            event.preventDefault();
            if (lyric.text !== score.Lines[lyric.line].Text && !await editLyric(lyric.line, lyric.text)) {
              setLyricSaveError(true);
              return;
            }
            setLyricSaveError(false);
            revealLyricLine(line);
            beginLyric(line, 0);
          }
        }} />
      <div className="flex shrink-0 items-center gap-1">
        {!lyric.verse && <Button size="sm" type="button" variant="outline" disabled={busy || !lyric.text.trim()}
          onClick={async () => {
            if (lyric.text !== score.Lines[lyric.line].Text && !await editLyric(lyric.line, lyric.text)) {
              setLyricSaveError(true);
              return;
            }
            setLyricSaveError(false);
            beginLyric(lyric.line, 0, score.Lines[lyric.line].AltLyrics.length + 1);
          }}>＋ 叠行</Button>}
        <Button size="sm" type="button" variant="ghost" disabled={busy} onClick={cancelLyricDraft}>取消</Button>
        <Button size="sm" type="submit" disabled={busy}>保存</Button>
      </div>
    </form>)}
    {picker && score.Lines[picker.line] && (() => {
      const pickerAsModal = androidPractice || picker.maxHeight < 320;
      const pickerTitle = existing ? `${existing.Name} · 和弦与把位` : "插入和弦";
      const closePicker = () => {
        if (busy) return;
        setPicker(undefined);
        picker.anchor.focus({ preventScroll: true });
      };
      return createPortal(<PaperPickerSurface modal={pickerAsModal} android={androidPractice} label={pickerTitle} busy={busy} close={closePicker}><form ref={pickerForm} data-paper-control aria-label="谱面和弦"
        className={androidPractice ? "android-paper-form" : pickerAsModal ? "flex min-h-0 flex-auto flex-col overflow-hidden bg-card" : "fixed z-50 flex max-h-[calc(100dvh-16px)] w-[292px] max-w-[calc(100vw-16px)] flex-col overflow-hidden rounded-xl border border-border bg-card text-foreground shadow-xl"}
        style={pickerAsModal ? undefined : { left: picker.x, maxHeight: picker.maxHeight, ...(picker.above ? { bottom: picker.y } : { top: picker.y }) }}
        onSubmit={(event) => {
          event.preventDefault();
          void submitPickerForm();
        }} onKeyDown={(event) => {
          if (!pickerAsModal && !busy && event.key === "Escape" && !event.nativeEvent.isComposing) closePicker();
        }}>
        {!pickerAsModal && (
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
            <h3 className="m-0 truncate text-sm font-semibold">{pickerTitle}</h3>
          </div>
        )}
        <div className={androidPractice ? "android-paper-scroll" : "grid min-h-0 flex-auto gap-2 overflow-y-auto p-3"}>
        {feedback.error && feedback !== pickerFeedback.current && <p className="m-0 rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive" role="alert">{feedback.text}</p>}
        <Input autoFocus={!androidPractice && (picker.index === undefined || !selected)} aria-label="谱面和弦名称" placeholder="例如 C、Am7、G/B"
          disabled={busy || score.Lines[picker.line].IsReferenceLine}
          value={name} onChange={(event) => setName(event.target.value)} />
        {!score.Lines[picker.line].IsReferenceLine && <div className="flex flex-wrap gap-1" role="group" aria-label="本调常用和弦">
          {palette.map((chord) => <Button key={chord} type="button" size="xs" disabled={busy}
            variant={chord === name ? "default" : "outline"} onClick={() => void savePickerChord(chord)}>{chord}</Button>)}
        </div>}
        {existing && picker.index !== undefined && !score.Lines[picker.line].IsReferenceLine &&
          <Button type="button" size="sm" variant="outline" disabled={busy || oppositeOccupied} onClick={async () => {
            if (picker.index === undefined || !await moveChord(picker.line, picker.index, picker.position, !existing.BeforeChar)) return;
            setPicker(undefined);
            picker.anchor.focus({ preventScroll: true });
          }}>{oppositeOccupied ? "另一字位已有和弦" : existing.BeforeChar ? "移到字上" : "移到字前"}</Button>}
        {existing ? selected ? <>
          <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="选择和弦把位">
            {shapes?.map((shape, index) => <button key={shape.id} type="button" disabled={busy}
              autoFocus={!androidPractice && shape.id === selected.id} aria-pressed={shape.id === selected.id}
              className="grid min-w-0 justify-items-center rounded-md border border-border py-1 text-xs hover:bg-muted aria-pressed:border-primary aria-pressed:bg-accent aria-pressed:text-accent-foreground [&_svg]:max-w-full"
              onClick={() => setShapeId(shape.id)}>
              <span>{shape.family ? `${shape.family} 型` : `指法 ${index + 1}`}{shape.id === selectedVoicing(shapes, existing.ShapeId)?.id ? " · 当前" : ""}</span>
              <ChordDiagram name={existing.Name} shape={shape} />
            </button>)}
          </div>
          {picker.index !== undefined && !score.Lines[picker.line].IsReferenceLine &&
            <Button size="sm" type="button" variant="outline" disabled={busy} onClick={() =>
              openFingeringAssist(picker.line, picker.index!, picker.anchor)}>自选或手画指法</Button>}
          {pickerVoicingControls}
        </> : !score.Lines[picker.line].IsReferenceLine && picker.index !== undefined ?
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() =>
            openFingeringAssist(picker.line, picker.index!, picker.anchor)}>补指法图</Button> :
          <p className="text-sm text-muted-foreground">暂无可用指法</p> :
          <label className="flex cursor-pointer items-center gap-2 text-sm"><input type="checkbox" className="size-4 shrink-0" disabled={busy} checked={before}
            onChange={(event) => setBefore(event.target.checked)} />放在字前</label>}
        </div>
        <div className={androidPractice ? "android-paper-footer" : "flex shrink-0 flex-wrap items-center justify-end gap-1.5 border-t border-border bg-card px-3 py-2"}>
          {picker.index !== undefined && <Button size="sm" type="button" variant="ghost" className={androidPractice ? "android-paper-delete" : "mr-auto text-destructive hover:bg-destructive/10 hover:text-destructive"} disabled={busy || score.Lines[picker.line].IsReferenceLine}
            onClick={async () => {
              if (picker.index !== undefined && await editChord(picker.line, { kind: "remove", chordIndex: picker.index })) {
                setPicker(undefined);
                picker.anchor.focus({ preventScroll: true });
              }
            }}>删除</Button>}
          {!androidPractice && <Button size="sm" type="button" variant="outline" disabled={busy} onClick={closePicker}>关闭</Button>}
          <Button size="sm" type="submit" disabled={busy || score.Lines[picker.line].IsReferenceLine || !name.trim()}>
            {pickerPrimaryAction.label}
          </Button>
        </div>
      </form></PaperPickerSurface>, document.body);
    })()}
    </div></ContextMenu.Trigger>
    {chordToolbar && createPortal(<div className="inline-flex flex-wrap items-center gap-1.5"><DropdownMenu.Root>
      <DropdownMenu.Trigger asChild><Button type="button" size="sm" variant="outline" disabled={busy}>和弦<ChevronDown className="size-3.5 opacity-70" aria-hidden="true" /></Button></DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="library-menu" align="start" collisionPadding={8}>
          <DropdownMenu.Item className="library-menu-item" disabled={activeLine === undefined || !canCopyLine(activeLine)}
            onSelect={() => { if (activeLine !== undefined) copyLineChords(activeLine); }}>复制当前句和弦（{shortcutKey}+C）</DropdownMenu.Item>
          <DropdownMenu.Item className="library-menu-item" disabled={!copiedLine || activeLine === undefined || !score.Lines[activeLine] || score.Lines[activeLine].IsReferenceLine}
            onSelect={() => { if (activeLine !== undefined) void pasteLineChords(activeLine); }}>粘贴句和弦（{shortcutKey}+V）</DropdownMenu.Item>
          <DropdownMenu.Separator className="library-menu-separator" />
          <DropdownMenu.Item className="library-menu-item" disabled={firstChordLine < 0}
            onSelect={optimizeVoicings}>智能顺畅编配全曲把位</DropdownMenu.Item>
          <DropdownMenu.Item className="library-menu-item text-destructive focus:text-destructive" disabled={selectedChordIndex < 0 || activeLine === undefined || !!score.Lines[activeLine]?.IsReferenceLine}
            onSelect={() => { if (activeLine !== undefined && selectedChordIndex >= 0) void editChord(activeLine, { kind: "remove", chordIndex: selectedChordIndex }); }}>
            删除选中和弦（Delete）
          </DropdownMenu.Item>
          <DropdownMenu.Item className="library-menu-item text-destructive focus:text-destructive" disabled={firstChordLine < 0}
            onSelect={() => setClearChords(true)}>清空整首歌词全部和弦…</DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
      {showQuickCopy && <Button type="button" size="sm" variant="outline" disabled={busy}
        title={`将第 ${activeLine + 1} 句的和弦复制到第 ${quickCopyTarget + 1} 句，不修改歌词`}
        onClick={requestCopyNext}>复制到下一句</Button>}
    </div>, chordToolbar)}
    {copyNextConfirm && <ConfirmDialog
      label="替换下一句和弦"
      confirmLabel={`替换第 ${copyNextConfirm.to + 1} 句和弦`}
      busy={busy}
      confirmDisabled={copyNextConfirm.score !== score}
      feedback={feedback}
      close={() => {
        const focusTarget = copyNextConfirm.returnFocus;
        setCopyNextConfirm(undefined);
        requestAnimationFrame(() => { if (focusTarget?.isConnected) focusTarget.focus({ preventScroll: true }); });
      }}
      onConfirm={() => {
        const action = copyNextConfirm;
        setCopyNextConfirm(undefined);
        copyToNextLine(action.from, action.returnFocus);
      }}
    >
      <div className="grid gap-1.5">
        <strong>第 {copyNextConfirm.to + 1} 句已有和弦。</strong>
        <span className="text-muted-foreground">
          将用第 {copyNextConfirm.from + 1} 句的和弦（{score.Lines[copyNextConfirm.from]?.Chords.map((c) => c.Name).join(" - ") || "无"}）
          替换第 {copyNextConfirm.to + 1} 句现有的（{score.Lines[copyNextConfirm.to]?.Chords.map((c) => c.Name).join(" - ") || "无"}），不改歌词，可撤销。
        </span>
        {copyNextConfirm.score !== score && <p role="alert" className="m-0 text-xs text-destructive">曲谱已变化，请关闭后重新选句。</p>}
      </div>
    </ConfirmDialog>}
    {clearChords && <ConfirmDialog
      label="清空和弦"
      confirmLabel="确定清空"
      busy={busy}
      confirmDisabled={firstChordLine < 0}
      feedback={feedback}
      close={() => setClearChords(false)}
      onConfirm={async () => {
        if (await editChord(firstChordLine, { kind: "clearAll" })) setClearChords(false);
      }}
    >
      确定清空整首歌词上的 <strong>{score.Lines.reduce((count, line) => count + line.Chords.length, 0)}</strong> 处和弦标记？歌词和六线谱会保留，可撤销。
    </ConfirmDialog>}
    {assist && assistChord?.Name === assist.name && <FingeringAssist
      key={assist.line + ":" + assist.index + ":" + assist.name}
      name={assist.name} keyName={paletteKeyName(score.SelectedKey || score.OriginalKey || "C")}
      cached={Array.isArray(voicings[assist.name]) ? voicings[assist.name] : undefined} existing={selectedVoicing(voicings[assist.name], assistChord.ShapeId)}
      nonstandard={hasNonstandardChordTuning(score)} capo={String(score.Capo ?? "")}
      tone={tone} busy={busy} feedback={feedback} close={closeFingeringAssist}
      preview={shape => <ChordDiagram name={assist.name} shape={shape} />}
      apply={async (entry, reuse) => {
        if (!entry.frets || score.Lines[assist.line]?.IsReferenceLine) return false;
        const fingers = entry.frets.map((fret, i) => (fret ?? 0) > 0 ? (entry.fingers?.[i] ?? 0) : 0);
        const saved = await editChord(assist.line, { kind: "setLocalFingering", chordIndex: assist.index,
          expectedName: assist.name, expectedPosition: assist.position,
          expectedBeforeChar: assist.before, expectedShapeId: assist.shapeId, frets: entry.frets, fingers });
        if (!saved) return false;
        if (reuse) await saveFingeringSuggestion({ ...entry, fingers });
        return true;
      }} />}
    {voicingDialog && dialogChord && dialogShape && <StudioInspector
      label={dialogChord.Name + " · 指法与和声"}
      subtitle="单击试听，双击应用把位 · 改和弦只影响当前一处"
      wide
      busy={busy}
      feedback={feedback}
      mobileClassName="studio-grip-dialog"
      close={closeVoicingDialog}
    >
      <div className="grip-panel studio-dialog-body">
        {alternatives.length > 0 && <section>
          <h3>低音与色彩 <small>{[beforeChord?.name, alternative ?? dialogChord.Name, afterChord?.name].filter(Boolean).join("  →  ")}</small></h3>
          <div className="chord-colors">
            {alternatives.map(item => {
              const shape = variants[item.name]?.[0];
              return shape && <button type="button" key={item.name} disabled={busy} aria-pressed={alternative === item.name}
                onClick={() => {
                  setVoicingDialog({ ...voicingDialog, alternative: item.name, all:false });
                  audition({ ...dialogChord, Name:item.name }, shape);
                }}><strong>{item.name}</strong><small>{item.walk ? "下行 " : ""}{item.hint}</small></button>;
            })}
          </div>
        </section>}
        <h3>{dialogChord.Name} 的按法 <small>选择原和弦指法可取消改和弦</small></h3>
        <div className="grip-grid" role="group" aria-label="候选把位">
          {dialogShapes?.map((shape, index) => <button key={shape.id} type="button" disabled={busy}
            autoFocus={shape.id === dialogShape.id} aria-pressed={!alternative && shape.id === dialogShape.id}
            className="min-w-0 text-sm [&_svg]:max-w-full"
            onClick={() => {
              setVoicingDialog({ ...voicingDialog, alternative: undefined, selectedId: shape.id });
              audition(dialogChord, shape);
            }} onDoubleClick={() => void saveDialogVoicing(shape)}>
            <span>{shape.family ? `${shape.family} 型` : `指法 ${index + 1}`}{shape.id === selectedVoicing(dialogShapes, dialogChord.ShapeId)?.id ? " · 当前" : ""}</span>
            <ChordDiagram name={dialogChord.Name} shape={shape} />
            {neighborPositions.length > 0 && <span className="text-xs text-muted-foreground">
              {neighborPositions.map(({ label, fret }) => `${label}移 ${Math.abs(handPosition(shape) - fret)} 品`).join(" · ")}
            </span>}
            <small>{nearest !== undefined && shiftedFrets(shape) === nearest ? "衔接推荐" :
              shape.frets.filter(f => (f ?? 0) > 0).length <= 3 && Math.max(...shape.frets.map(f => f ?? 0)) <= 3
                ? "简易按法" : handPosition(shape) + " 品起"}</small>
          </button>)}
        </div>
      </div>
      <div className="grip-footer studio-dialog-footer justify-between">
        {alternative && previewShape ? <div className="grip-preview"><ChordDiagram name={alternative} shape={previewShape} />
          <strong>{dialogChord.Name} → {alternative} · 仅此处</strong></div> : (!dialogShape.id.startsWith("pinned:") && dialogSameChordCount > 1) ? <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={voicingDialog.all} disabled={busy || score.Lines[voicingDialog.line]?.IsReferenceLine}
            onChange={(event) => setVoicingDialog({ ...voicingDialog, all: event.target.checked })} />
          同步替换全曲同名「{dialogChord.Name}」（共 {dialogSameChordCount} 处）
        </label> : <span className="text-xs text-muted-foreground">仅修改当前这一处把位</span>}
        <div className="flex flex-wrap justify-end gap-1.5">
          <Button type="button" size="sm" variant="outline" disabled={busy || !previewShape} onClick={() => {
            const frets = [beforeChord?.shape, previewShape, afterChord?.shape].flatMap(shape => shape ? [shape.frets] : []);
            void invoke("audition_score_progression", { frets, capo: String(score.Capo ?? ""), tone, bpm: score.Bpm || 80 })
              .catch(error => message(String(error), true));
          }}>试听衔接</Button>
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={closeVoicingDialog}>取消</Button>
          <Button type="button" size="sm" disabled={busy || score.Lines[voicingDialog.line]?.IsReferenceLine}
            onClick={() => void saveDialogVoicing(dialogShape)}>
            {alternative ? "换为 " + alternative : voicingDialog.all && dialogSameChordCount > 1 ? `应用把位（全曲 ${dialogSameChordCount} 处）` : "应用此把位"}
          </Button>
        </div>
      </div>
    </StudioInspector>}
    {replacement && <StudioDialog
      label="批量替换全曲和弦"
      description="仅替换全曲歌词中的同名和弦标记，保留位置与歌词，支持撤销。"
      size="confirm"
      editor={{ busy, feedback }}
      close={() => { if (!busy) setReplacement(undefined); }}
    >
      <form className="grid gap-3.5 p-4" onSubmit={async (event) => {
        event.preventDefault();
        if (busy || !replacement.name.trim() || chordNameKey(replacement.name) === chordNameKey(replacement.source)) return;
        if (await editChord(replacement.line, { kind: "replaceAll", chordIndex: replacement.index, name: replacement.name })) {
          setReplacement(undefined);
        }
      }}>
        <label htmlFor="paper-replace-chord" className="text-sm">将全曲 {replacement.count} 处「{replacement.source}」替换为</label>
        <Input autoFocus id="paper-replace-chord" maxLength={32} placeholder="例如 F#7、G#m7"
          value={replacement.name} disabled={busy} onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setReplacement({ ...replacement, name: event.target.value })} />
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setReplacement(undefined)}>取消</Button>
          <Button type="submit" size="sm" disabled={busy || !replacement.name.trim() ||
            chordNameKey(replacement.name) === chordNameKey(replacement.source)}>全曲替换</Button>
        </div>
      </form>
    </StudioDialog>}
    <ContextMenu.Portal>
      <ContextMenu.Content className="library-menu" collisionPadding={8}>
        {contextChord && menuChord && <>
          {menuShape &&
            <ContextMenu.Item className="library-menu-item" onSelect={() => audition(menuChord)}>试听此和弦（{menuChord.Name}）</ContextMenu.Item>}
          <ContextMenu.Item className="library-menu-item" onSelect={() => openChord(
            { line: contextChord.line, position: menuChord.Position }, contextChord.anchor, contextChord.index,
          )}>修改和弦（{menuChord.Name}）…</ContextMenu.Item>
          {sameChordCount >= 2 && <ContextMenu.Item className="library-menu-item"
            disabled={score.Lines[contextChord.line].IsReferenceLine} onSelect={() => setReplacement({
              line: contextChord.line, index: contextChord.index, source: menuChord.Name,
              name: menuChord.Name, count: sameChordCount,
            })}>批量替换全曲「{menuChord.Name}」（{sameChordCount} 处）…</ContextMenu.Item>}
          {!menuShape && <ContextMenu.Item className="library-menu-item" disabled={score.Lines[contextChord.line].IsReferenceLine}
            onSelect={() => openFingeringAssist(contextChord.line, contextChord.index, contextChord.anchor)}>补指法图…</ContextMenu.Item>}
          {!!menuShape && !!menuShapes?.length && <ContextMenu.Item className="library-menu-item"
            onSelect={() => showVoicingDialog(contextChord.line, contextChord.index, contextChord.anchor)}>
            选择把位指法图（{menuShapes.length} 种）…
          </ContextMenu.Item>}
          {nextMenuShape && menuShapes && <ContextMenu.Item className="library-menu-item"
            disabled={score.Lines[contextChord.line].IsReferenceLine} onSelect={async () => {
              if (await editChord(contextChord.line, { kind: "setVoicing", chordIndex: contextChord.index,
                shapeId: nextMenuShape.id, all: sameChordCount > 1 })) audition(menuChord, nextMenuShape);
            }}>{sameChordCount > 1 ? "切换全曲指法把位" : "切换指法把位"}
            （{menuShapeIndex + 1}/{menuShapes.length} → {nextMenuShapeIndex + 1}
            {sameChordCount > 1 ? `，共 ${sameChordCount} 处` : ""}）
          </ContextMenu.Item>}
          <ContextMenu.Item className="library-menu-item text-destructive focus:text-destructive" disabled={score.Lines[contextChord.line].IsReferenceLine}
            onSelect={() => void editChord(contextChord.line, { kind: "remove", chordIndex: contextChord.index })}>删除此和弦</ContextMenu.Item>
          <ContextMenu.Separator className="library-menu-separator" />
          {!!menuLine && menuLine.Chords.length >= 2 && <ContextMenu.Item className="library-menu-item"
            textValue="试听本句和弦进行" onSelect={() => auditionLine(contextChord.line)}>
            <span className="block truncate">试听本句和弦进行（{menuLineSummary}）</span>
          </ContextMenu.Item>}
          <ContextMenu.Item className="library-menu-item" disabled={!canCopyLine(contextChord.line)} textValue="复制本句和弦"
            onSelect={() => copyLineChords(contextChord.line)}>
            <span className="block truncate">复制本句和弦（{menuLineSummary}）</span>
          </ContextMenu.Item>
          {nextEditableLine(contextChord.line) >= 0 && <ContextMenu.Item className="library-menu-item"
            disabled={!canCopyLine(contextChord.line)} onSelect={() => requestCopyToNextLine(contextChord.line, contextChord.anchor)}>
            复制本句和弦到下一句（{shortcutKey}+D）
          </ContextMenu.Item>}
        </>}
        {contextLine !== undefined && <>
          <ContextMenu.Item className="library-menu-item" disabled={busy || !canCopyLine(contextLine)}
            onSelect={() => copyLineChords(contextLine)}>复制本句和弦</ContextMenu.Item>
          <ContextMenu.Item className="library-menu-item" disabled={busy || !copiedLine || score.Lines[contextLine]?.IsReferenceLine}
            onSelect={() => void pasteLineChords(contextLine)}>粘贴和弦到本句</ContextMenu.Item>
          {copiedLine && contextPartLength >= 2 && !score.Lines[contextLine]?.IsReferenceLine &&
            <ContextMenu.Item className="library-menu-item" disabled={busy}
              onSelect={() => void pasteLineChords(contextLine, copiedLine, true)}>
              粘贴和弦到本段全部句（{contextPartTitle} · {contextPartLength} 句）
            </ContextMenu.Item>}
          <ContextMenu.Item className="library-menu-item" disabled={busy || !canCopyLine(contextLine) || nextEditableLine(contextLine) < 0}
            onSelect={() => requestCopyToNextLine(contextLine)}>复制本句和弦到下一句</ContextMenu.Item>
          <ContextMenu.Separator className="library-menu-separator" />
          <ContextMenu.Item className="library-menu-item" disabled={busy || !score.Lines[contextLine]?.Chords.length}
            onSelect={() => auditionLine(contextLine)}>试听本句和弦进行</ContextMenu.Item>
          <ContextMenu.Item className="library-menu-item" disabled={busy || score.Lines[contextLine]?.IsReferenceLine}
            onSelect={() => startLyric(contextLine, 0)}>原位编辑本句歌词…</ContextMenu.Item>
          {canMergeAt(contextLine - 1) && <ContextMenu.Item className="library-menu-item" disabled={busy}
            onSelect={() => void mergeLyric(contextLine - 1)}>与上一句合并</ContextMenu.Item>}
          {canMergeAt(contextLine) && <ContextMenu.Item className="library-menu-item" disabled={busy}
            onSelect={() => void mergeLyric(contextLine)}>与下一句合并</ContextMenu.Item>}
          <ContextMenu.Item className="library-menu-item" disabled={busy || score.Lines[contextLine]?.IsReferenceLine}
            onSelect={() => arrangeAt("stack", contextLine)}>编辑本句叠行歌词…</ContextMenu.Item>
          <ContextMenu.Item className="library-menu-item" disabled={busy}
            onSelect={() => arrangeAt("insert", contextLine)}>在此句后插入段落…</ContextMenu.Item>
          <ContextMenu.Item className="library-menu-item" disabled={busy}
            onSelect={() => arrangeAt("order", contextLine)}>整理段落与重复段…</ContextMenu.Item>
          <ContextMenu.Separator className="library-menu-separator" />
          <ContextMenu.Item className="library-menu-item" disabled={busy}
            onSelect={() => insertTabAt(contextLine)}>在此句后插入六线谱间奏…</ContextMenu.Item>
          <ContextMenu.Item className="library-menu-item" disabled={busy}
            onSelect={() => insertTabAt()}>在谱首插入六线谱前奏…</ContextMenu.Item>
        </>}
      </ContextMenu.Content>
    </ContextMenu.Portal>
  </ContextMenu.Root>;
}


function PaperPickerSurface({ modal, android, label, busy, close, children }: {
  modal: boolean;
  android: boolean;
  label: string;
  busy: boolean;
  close: () => void;
  children: ReactNode;
}) {
  return modal ? (
    <StudioDialog
      label={label}
      size="editor"
      layout="fixed"
      editor={{ busy }}
      className={android ? "android-paper-chord-dialog" : undefined}
      close={close}
    >
      {children}
    </StudioDialog>
  ) : <>{children}</>;
}
