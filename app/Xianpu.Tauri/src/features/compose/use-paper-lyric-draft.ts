import { useEffect, useRef, useState } from "react";
import type { ActiveLyricDraft } from "@/lyric-draft";
import type { Score } from "@/score";
import type { Message } from "@/session";
import type { PaperLyricDraft } from "./paper-editor-model";

export interface UsePaperLyricDraftParams {
  scoreId: string;
  score: Score;
  busy: boolean;
  message: Message;
  selectLine: (line: number) => void;
  finishLyricTool: () => void;
  revealLyricLine: (line: number) => void;
  editLyric: (line: number, text: string) => Promise<Score | undefined>;
  editAlternate: (line: number, verse: number, text: string) => Promise<Score | undefined>;
  splitLyric: (line: number, text: string, position: number) => Promise<Score | undefined>;
  onDismissPicker: () => void;
  onLyricDraftChange?: (draft: ActiveLyricDraft | null) => void;
  onAfterClose?: (line: number, at: number) => void;
}

function buildLyricNavigationActions(
  params: UsePaperLyricDraftParams,
  lyric: PaperLyricDraft | undefined,
  setLyric: (next: PaperLyricDraft | undefined) => void,
  setLyricSaveError: (err: boolean) => void,
  beginLyric: (line: number, at: number, verse?: number) => void,
) {
  const { score, busy, revealLyricLine, editLyric, splitLyric } = params;
  const splitCurrentLyric = async (selectionStart: number) => {
    if (!lyric || busy || lyric.verse) return;
    const next = await splitLyric(lyric.line, lyric.text, selectionStart);
    if (next) {
      setLyricSaveError(false);
      setLyric({ line: lyric.line + 1, at: 0, text: next.Lines[lyric.line + 1].Text });
    } else setLyricSaveError(true);
  };
  const stepLyricLine = async (delta: -1 | 1) => {
    if (!lyric || busy || lyric.verse) return;
    const target = lyric.line + delta;
    if (!score.Lines[target] || score.Lines[target].IsReferenceLine) return;
    if (lyric.text !== score.Lines[lyric.line].Text && !(await editLyric(lyric.line, lyric.text))) {
      setLyricSaveError(true);
      return;
    }
    setLyricSaveError(false);
    revealLyricLine(target);
    beginLyric(target, 0);
  };
  const addAlternateVerse = async () => {
    if (!lyric || busy || lyric.verse || !lyric.text.trim()) return;
    if (lyric.text !== score.Lines[lyric.line].Text && !(await editLyric(lyric.line, lyric.text))) {
      setLyricSaveError(true);
      return;
    }
    setLyricSaveError(false);
    beginLyric(lyric.line, 0, score.Lines[lyric.line].AltLyrics.length + 1);
  };
  return { splitCurrentLyric, stepLyricLine, addAlternateVerse };
}

export function usePaperLyricDraft(params: UsePaperLyricDraftParams) {
  const {
    scoreId, score, busy, message, selectLine, finishLyricTool,
    editLyric, editAlternate, onDismissPicker, onLyricDraftChange, onAfterClose,
  } = params;
  const [lyric, setLyric] = useState<PaperLyricDraft>();
  const [lyricSaveError, setLyricSaveError] = useState(false);

  const lyricBaseline = lyric
    ? (lyric.verse ? score.Lines[lyric.line]?.AltLyrics[lyric.verse - 1] ?? "" : score.Lines[lyric.line]?.Text ?? "")
    : "";
  const lyricDirty = Boolean(lyric && lyric.text !== lyricBaseline);

  const submitRef = useRef<() => Promise<boolean>>(async () => true);
  submitRef.current = async () => {
    if (!lyric) return true;
    const closed = { line: lyric.line, at: lyric.at };
    if (!lyricDirty) { setLyricSaveError(false); setLyric(undefined); onAfterClose?.(closed.line, closed.at); return true; }
    const saved = lyric.verse
      ? await editAlternate(lyric.line, lyric.verse, lyric.text)
      : await editLyric(lyric.line, lyric.text);
    if (saved) { setLyricSaveError(false); setLyric(undefined); onAfterClose?.(closed.line, closed.at); return true; }
    setLyricSaveError(true);
    return false;
  };

  useEffect(() => {
    if (!onLyricDraftChange) return;
    if (!lyric) { onLyricDraftChange(null); return; }
    onLyricDraftChange({
      scoreId, line: lyric.line, verse: lyric.verse ?? 0,
      dirty: lyricDirty, error: lyricSaveError, flush: () => submitRef.current(),
    });
  }, [onLyricDraftChange, scoreId, lyric, lyricDirty, lyricSaveError]);
  useEffect(() => () => { onLyricDraftChange?.(null); }, [onLyricDraftChange]);

  const keepPendingLyric = () => {
    if (!lyricDirty && !lyricSaveError) return false;
    message("本句歌词尚未保存，请先保存或取消本次修改。", true);
    return true;
  };
  const beginLyric = (line: number, at: number, verse = 0) => {
    if (busy || score.Lines[line]?.IsReferenceLine) return;
    selectLine(line);
    onDismissPicker();
    setLyricSaveError(false);
    setLyric({ line, at, verse, text: verse ? score.Lines[line].AltLyrics[verse - 1] ?? "" : score.Lines[line].Text });
    finishLyricTool();
  };
  const nav = buildLyricNavigationActions(params, lyric, setLyric, setLyricSaveError, beginLyric);

  return {
    lyric,
    lyricSaveError,
    lyricDirty,
    submitLyricDraft: () => submitRef.current(),
    keepPendingLyric,
    beginLyric,
    startLyric: (line: number, at: number, verse = 0) => { if (!keepPendingLyric()) beginLyric(line, at, verse); },
    cancelLyricDraft: (restoreFocus = false) => {
      const closedTarget = restoreFocus && lyric ? { line: lyric.line, at: lyric.at } : undefined;
      setLyricSaveError(false);
      setLyric(undefined);
      if (closedTarget) onAfterClose?.(closedTarget.line, closedTarget.at);
    },
    updateLyricText: (text: string) => {
      if (lyricSaveError) setLyricSaveError(false);
      setLyric((prev) => (prev ? { ...prev, text } : prev));
    },
    ...nav,
  };
}
