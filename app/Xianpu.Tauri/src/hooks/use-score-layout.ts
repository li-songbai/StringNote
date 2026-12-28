import { useMemo } from "react";
import { resolveScreenReflowWidth, type ReadingMode } from "@/reading-mode";
import { editableScoreLayout, layoutScore, type Score } from "@/score";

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
  const screenReflowWidth = useMemo(
    () => resolveScreenReflowWidth({ readingMode, viewportWidth: paperViewportWidth, a4 }),
    [a4, paperViewportWidth, readingMode],
  );
  const printLayout = useMemo(() => score ? layoutScore(document.createElement("canvas"), score, {
    voicings: activeVoicings, mode: chordDisplay, overview, columnMode: activeColumnMode,
  }) : undefined, [score, activeVoicings, chordDisplay, overview, activeColumnMode]);
  const screenLayout = useMemo(() => {
    if (!score) return undefined;
    if (screenReflowWidth === undefined) return printLayout;
    return layoutScore(document.createElement("canvas"), score, {
      voicings: activeVoicings, mode: chordDisplay, overview, columnMode: 1, screenWidth: screenReflowWidth,
    });
  }, [score, screenReflowWidth, printLayout, activeVoicings, chordDisplay, overview]);
  const layout = useMemo(() => screenLayout && composing ? editableScoreLayout(screenLayout) : screenLayout,
    [screenLayout, composing]);
  return { printLayout, layout };
}
