import { useMemo, useRef } from "react";
import { resolveScreenReflowWidth, type ReadingMode } from "@/reading-mode";
import { editableScoreLayout, layoutScore, type Score, type ScoreLayout } from "@/score";

export function useScoreLayout(
  score: Score | undefined,
  { voicings: activeVoicings, mode: chordDisplay, overview, columnMode: activeColumnMode }: NonNullable<Parameters<typeof layoutScore>[2]>,
  { readingMode, paperViewportWidth, a4, composing }: {
    readingMode: ReadingMode;
    paperViewportWidth: number;
    a4: boolean;
    composing: boolean;
  },
) {
  const measureCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const prevPrintLayoutRef = useRef<ScoreLayout | undefined>(undefined);
  const prevScreenLayoutRef = useRef<ScoreLayout | undefined>(undefined);
  if (!measureCanvasRef.current) {
    measureCanvasRef.current = document.createElement("canvas");
  }

  const screenReflowWidth = useMemo(
    () => resolveScreenReflowWidth({ readingMode, viewportWidth: paperViewportWidth, a4 }),
    [a4, paperViewportWidth, readingMode],
  );
  const printLayout = useMemo(() => {
    if (!score) {
      prevPrintLayoutRef.current = undefined;
      return undefined;
    }
    const next = layoutScore(
      measureCanvasRef.current!,
      score,
      { voicings: activeVoicings, mode: chordDisplay, overview, columnMode: activeColumnMode },
      prevPrintLayoutRef.current,
    );
    prevPrintLayoutRef.current = next;
    return next;
  }, [score, activeVoicings, chordDisplay, overview, activeColumnMode]);
  const screenLayout = useMemo(() => {
    if (!score) {
      prevScreenLayoutRef.current = undefined;
      return undefined;
    }
    if (screenReflowWidth === undefined) {
      prevScreenLayoutRef.current = undefined;
      return printLayout;
    }
    const next = layoutScore(
      measureCanvasRef.current!,
      score,
      { voicings: activeVoicings, mode: chordDisplay, overview, columnMode: 1, screenWidth: screenReflowWidth },
      prevScreenLayoutRef.current,
    );
    prevScreenLayoutRef.current = next;
    return next;
  }, [score, screenReflowWidth, printLayout, activeVoicings, chordDisplay, overview]);
  const layout = useMemo(() => screenLayout && composing ? editableScoreLayout(screenLayout) : screenLayout,
    [screenLayout, composing]);
  return { printLayout, layout };
}
