import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import type { ChordEdit } from "@/api/score-types";
import { selectedVoicing, type Voicing, type Voicings } from "@/chord-diagram";
import { paperPopupPosition, visiblePaperAnchor } from "@/popup-position";
import { scoreClipboardShortcut } from "@/platform/macos";
import type { Chord, Score } from "@/score";
import type { GuitarTone, Message } from "@/session";
import {
  canCopyScoreLine,
  chordDragType,
  nextEditableScoreLine,
  parseDraggedChordPayload,
  resolveChordDropAction,
  type PaperSlot,
} from "./paper-editor-model";

export type PaperPickerState = PaperSlot & {
  x: number;
  y: number;
  above: boolean;
  maxHeight: number;
  index?: number;
  anchor: HTMLElement;
};

export type CopyNextConfirmState = {
  from: number;
  to: number;
  score: Score;
  returnFocus?: HTMLElement | null;
};

function visibleChordAnchor(anchor: HTMLElement) {
  if (!anchor.isConnected) return;
  return visiblePaperAnchor(
    anchor.getBoundingClientRect(),
    { top: 0, left: 0, right: window.innerWidth, bottom: window.innerHeight },
    anchor.closest("main")?.getBoundingClientRect(),
    anchor.closest("[data-score-paper-viewport]")?.getBoundingClientRect(),
  );
}

function usePickerDismissAndReposition(
  picker: PaperPickerState | undefined,
  setPicker: (next: PaperPickerState | undefined | ((prev: PaperPickerState | undefined) => PaperPickerState | undefined)) => void,
  pickerForm: RefObject<HTMLFormElement | null>,
  busy: boolean,
  androidPractice: boolean,
) {
  useEffect(() => {
    if (!picker || androidPractice) return;
    const close = (event: PointerEvent) => {
      if (!busy && event.target instanceof Element && !event.target.closest("[data-paper-control]")) setPicker(undefined);
    };
    const escape = (event: KeyboardEvent) => {
      if (!busy && event.key === "Escape" && !event.isComposing) {
        setPicker(undefined);
        picker.anchor.focus({ preventScroll: true });
      }
    };
    const reposition = (event: Event) => {
      if (event.target instanceof Node && pickerForm.current?.contains(event.target)) return;
      const rect = visibleChordAnchor(picker.anchor);
      if (!rect) { setPicker(undefined); return; }
      const position = paperPopupPosition(
        rect, { width: window.innerWidth, height: window.innerHeight }, picker.index === undefined ? 260 : 420,
      );
      setPicker((current) => (current && current.anchor === picker.anchor ? { ...current, ...position } : current));
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", escape);
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", escape);
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
    };
  }, [picker, setPicker, pickerForm, busy, androidPractice]);
}

export function usePaperPicker(params: {
  score: Score;
  busy: boolean;
  androidPractice: boolean;
  quickChord: string;
  setQuickChord: (name: string) => void;
  selectLine: (line: number) => void;
  keepPendingLyric: () => boolean;
  clearLyric: () => void;
  editChord: (line: number, edit: ChordEdit) => Promise<Score | undefined>;
  onCaptureFeedback: () => void;
}) {
  const {
    score, busy, androidPractice, quickChord, setQuickChord,
    selectLine, keepPendingLyric, clearLyric, editChord, onCaptureFeedback,
  } = params;
  const pickerForm = useRef<HTMLFormElement>(null);
  const [picker, setPicker] = useState<PaperPickerState>();
  const [shapeId, setShapeId] = useState("");
  const [applyAllVoicings, setApplyAllVoicings] = useState(false);
  const [name, setName] = useState("");
  const [before, setBefore] = useState(false);
  const [activeChord, setActiveChord] = useState<{ line: number; position: number; before: boolean }>();

  usePickerDismissAndReposition(picker, setPicker, pickerForm, busy, androidPractice);

  const openChord = (slot: PaperSlot, anchor: HTMLElement, index?: number, seed = quickChord) => {
    if (busy || (index === undefined && score.Lines[slot.line].IsReferenceLine)) return;
    if (keepPendingLyric()) return;
    const rect = visibleChordAnchor(anchor);
    if (!rect) return;
    selectLine(slot.line);
    const chord = index === undefined ? undefined : score.Lines[slot.line].Chords[index];
    setActiveChord(chord ? { line: slot.line, position: chord.Position, before: !!chord.BeforeChar } : undefined);
    clearLyric();
    setName(chord?.Name ?? seed);
    setBefore(chord?.BeforeChar ?? false);
    setShapeId(chord?.ShapeId ?? "");
    setApplyAllVoicings(false);
    onCaptureFeedback();
    setPicker({
      ...slot, index, anchor,
      ...paperPopupPosition(rect, { width: window.innerWidth, height: window.innerHeight }, chord ? 420 : 260),
    });
  };
  const existing = picker && picker.index !== undefined ? score.Lines[picker.line]?.Chords[picker.index] : undefined;
  const savePickerChord = async (chordName: string) => {
    if (!picker || busy || !!score.Lines[picker.line]?.IsReferenceLine || !chordName.trim()) return;
    if (!(await editChord(picker.line, {
      kind: "set", name: chordName, position: picker.position, beforeChar: existing?.BeforeChar ?? before,
    }))) return;
    setQuickChord(chordName.trim());
    setPicker(undefined);
    picker.anchor.focus({ preventScroll: true });
  };
  const applyVoicing = async (selected: Voicing | undefined, all: boolean) => {
    if (!picker || picker.index === undefined || !selected || busy) return;
    if (await editChord(picker.line, { kind: "setVoicing", chordIndex: picker.index, shapeId: selected.id, all })) {
      setPicker(undefined);
      picker.anchor.focus({ preventScroll: true });
    }
  };
  return {
    pickerForm, picker, setPicker, shapeId, setShapeId, applyAllVoicings, setApplyAllVoicings,
    name, setName, before, setBefore, activeChord, setActiveChord, existing,
    openChord, savePickerChord, applyVoicing,
  };
}

function buildAuditionActions(score: Score, voicings: Voicings, tone: GuitarTone, message: Message) {
  const audition = (chord: Chord, shape = selectedVoicing(voicings[chord.Name], chord.ShapeId)) => {
    if (!shape) { message(`${chord.Name} 暂无可试听的指法。`, true); return; }
    void invoke("audition_score_chord", { frets: shape.frets, capo: String(score.Capo ?? ""), tone })
      .then(() => message(`试听 ${chord.Name}`))
      .catch((error) => message(String(error), true));
  };
  const auditionLine = (index: number) => {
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
  };
  return { audition, auditionLine };
}

function buildChordClipboardActions(params: {
  score: Score;
  busy: boolean;
  macosShell: boolean;
  copiedLine: Score["Lines"][number] | undefined;
  setCopiedLine: (line: Score["Lines"][number]) => void;
  setCopyNextConfirm: (next: CopyNextConfirmState | undefined) => void;
  selectLine: (line: number) => void;
  editChord: (line: number, edit: ChordEdit) => Promise<Score | undefined>;
  dismissPicker: () => void;
  message: Message;
}) {
  const { score, busy, macosShell, copiedLine, setCopiedLine, setCopyNextConfirm, selectLine, editChord, dismissPicker, message } = params;
  const shortcutKey = macosShell ? "⌘" : "Ctrl";
  const copyLineChords = (index: number) => {
    if (busy || !canCopyScoreLine(score, index)) return;
    setCopiedLine(score.Lines[index]);
    message(`已复制本句和弦。可在目标句右键粘贴，或按 ${shortcutKey}+V。`);
  };
  const pasteLineChords = async (index: number, source = copiedLine, wholePart = false) => {
    if (busy || !source || !score.Lines[index] || score.Lines[index].IsReferenceLine) return;
    const updated = await editChord(index, { kind: "pasteLine", sourceText: source.Text, chords: source.Chords, wholePart });
    if (!updated) return;
    selectLine(index);
    dismissPicker();
  };
  const copyToNextLine = (index: number, returnFocus?: HTMLElement | null) => {
    const next = nextEditableScoreLine(score, index);
    if (next < 0 || !canCopyScoreLine(score, index) || busy) return;
    const source = score.Lines[index];
    setCopiedLine(source);
    void pasteLineChords(next, source).then(() => {
      if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    });
  };
  const requestCopyToNextLine = (fromLine: number, trigger?: HTMLElement | null) => {
    if (busy || !canCopyScoreLine(score, fromLine)) return;
    const targetLine = nextEditableScoreLine(score, fromLine);
    if (targetLine < 0) return;
    const returnFocus = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    if (score.Lines[targetLine].Chords.length > 0) setCopyNextConfirm({ from: fromLine, to: targetLine, score, returnFocus });
    else copyToNextLine(fromLine, returnFocus);
  };
  const handleLineChordShortcut = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || busy) return false;
    const key = scoreClipboardShortcut(event, macosShell);
    if (key === "c" && canCopyScoreLine(score, index)) { if (!event.repeat) copyLineChords(index); }
    else if (key === "v" && copiedLine && !score.Lines[index]?.IsReferenceLine) { if (!event.repeat) void pasteLineChords(index); }
    else if (key === "d" && canCopyScoreLine(score, index) && nextEditableScoreLine(score, index) >= 0) {
      if (!event.repeat) requestCopyToNextLine(index, event.currentTarget);
    } else return false;
    event.preventDefault();
    return true;
  };
  return { copyLineChords, pasteLineChords, copyToNextLine, requestCopyToNextLine, handleLineChordShortcut };
}

export function usePaperChordActions(params: {
  score: Score;
  busy: boolean;
  macosShell: boolean;
  voicings: Voicings;
  tone: GuitarTone;
  message: Message;
  selectLine: (line: number) => void;
  editChord: (line: number, edit: ChordEdit) => Promise<Score | undefined>;
  moveChord: (line: number, index: number, position: number, before: boolean, targetLine?: number) => Promise<Score | undefined>;
  dismissPicker: () => void;
  onFocusSlot: (line: number, position: number) => void;
}) {
  const { score, busy, macosShell, voicings, tone, message, selectLine, editChord, moveChord, dismissPicker, onFocusSlot } = params;
  const [copiedLine, setCopiedLine] = useState<Score["Lines"][number]>();
  const [copyNextConfirm, setCopyNextConfirm] = useState<CopyNextConfirmState>();
  const [dropSlot, setDropSlot] = useState<PaperSlot>();
  const clipboard = buildChordClipboardActions({
    score, busy, macosShell, copiedLine, setCopiedLine, setCopyNextConfirm, selectLine, editChord, dismissPicker, message,
  });
  const dropChord = async (event: DragEvent, slot: PaperSlot) => {
    if (!event.dataTransfer.types.includes(chordDragType)) return;
    event.preventDefault();
    event.stopPropagation();
    setDropSlot(undefined);
    if (busy) return;
    const source = parseDraggedChordPayload(event.dataTransfer.getData(chordDragType));
    if (!source) return;
    const action = resolveChordDropAction(source, slot, score);
    if (action.kind === "move") {
      await moveChord(action.fromLine, action.index, action.position, action.beforeChar, action.targetLine);
    } else if (action.kind === "set") {
      await editChord(action.line, { kind: "set", name: action.name, position: action.position, beforeChar: false });
    }
    dismissPicker();
  };
  const removeChordFromKeyboard = (event: ReactKeyboardEvent<HTMLButtonElement>, line: number, index: number, position: number) => {
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey
      || (event.key !== "Delete" && event.key !== "Backspace") || index < 0 || busy || score.Lines[line]?.IsReferenceLine) return;
    event.preventDefault();
    if (event.repeat) return;
    void editChord(line, { kind: "remove", chordIndex: index }).then((updated) => {
      if (updated && (document.activeElement === document.body || document.activeElement === event.target)) {
        onFocusSlot(line, position);
      }
    });
  };
  return {
    copiedLine, copyNextConfirm, setCopyNextConfirm, dropSlot, setDropSlot,
    ...clipboard, dropChord, removeChordFromKeyboard, ...buildAuditionActions(score, voicings, tone, message),
  };
}
