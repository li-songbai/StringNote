import { createLatestQuery } from "@/services/concurrency";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useState } from "react";
import {
  combineCustomChords,
  hasNonstandardChordTuning,
  mergeCustomVoicings,
  paletteKeyName,
  type CustomPaletteChord,
  type Voicings,
} from "@/chord-diagram";
import { commonChordPalette } from "@/harmony";
import type { ReadingMode } from "@/reading-mode";
import type { Score } from "@/score";
import type { Message } from "@/session";
import { useScoreLayout } from "@/hooks/use-score-layout";
import type { StudioMode } from "@/api/studio-types";

export interface UseComposeVoicingsOptions {
  score: Score | undefined;
  mode: StudioMode;
  libraryVersion: number;
  readingMode: ReadingMode;
  paperViewportWidth: number;
  a4: boolean;
  message: Message;
}

/**
 * Compose voicing resolution & shared score layout domain hook.
 *
 * Guarantees Compose, Practice, PNG, and A4 PDF all derive from the exact same
 * chord voicing set and `printLayout` rules without leaking live editing state.
 */
export function useComposeVoicings({
  score,
  mode,
  libraryVersion,
  readingMode,
  paperViewportWidth,
  a4,
  message,
}: UseComposeVoicingsOptions) {
  const [voicings, setVoicings] = useState<Voicings>({});
  const [voicingRequestDone, setVoicingRequestDone] = useState("");
  const [libraryCustomChords, setLibraryCustomChords] = useState<CustomPaletteChord[]>([]);

  const chordDisplay = score?.ChordDisplayMode ?? "first-diagram";
  const overview = score?.ShowChordGuide ?? true;
  const columnMode: 0 | 1 | 2 = score?.ColumnMode === 1 || score?.ColumnMode === 2 ? score.ColumnMode : 0;
  const activeColumnMode = mode === "compose" ? columnMode : undefined;
  const paletteLabel = score?.SelectedKey?.trim() || score?.OriginalKey?.trim() || "C";
  const customKey = paletteKeyName(paletteLabel);

  const allCustomChords = useMemo(
    () => combineCustomChords(libraryCustomChords, score?.CustomChordPalette),
    [libraryCustomChords, score?.CustomChordPalette],
  );

  const voicingRequest = useMemo(() => {
    const includeTabChords = score && score.ShowTabSections !== false && !hasNonstandardChordTuning(score);
    return JSON.stringify([...new Set([
      ...(score?.Lines.flatMap((line) => line.Chords.map((chord) => chord.Name)) ?? []),
      ...(includeTabChords
        ? score.TabSections.flatMap((section) => section.Bars.flatMap((bar) => (bar.ChordMarks ?? []).map((mark) => mark.Text.trim())))
        : []),
    ].filter(Boolean))].sort());
  }, [score]);

  const diagramsPending = (overview || chordDisplay === "diagram" || chordDisplay === "first-diagram")
    && voicingRequest !== "[]" && voicingRequestDone !== voicingRequest;

  const activeVoicings = useMemo(
    () => allCustomChords.length
      ? mergeCustomVoicings(voicings, JSON.parse(voicingRequest) as string[], allCustomChords, customKey)
      : voicings,
    [voicings, voicingRequest, allCustomChords, customKey],
  );

  const { printLayout, layout } = useScoreLayout(score, {
    voicings: activeVoicings,
    mode: chordDisplay,
    overview,
    columnMode: activeColumnMode,
  }, { readingMode, paperViewportWidth, a4, composing: mode === "compose" });

  const palette = useMemo(() => {
    const list = commonChordPalette(paletteLabel);
    for (const entry of allCustomChords) {
      if (entry.key.toLowerCase() === customKey.toLowerCase()
        && !list.some((name) => name.toLowerCase() === entry.name.toLowerCase())) {
        list.push(entry.name);
      }
    }
    return list;
  }, [paletteLabel, allCustomChords, customKey]);

  useEffect(() => {
    let cancelled = false;
    void invoke<CustomPaletteChord[]>("list_library_custom_chords")
      .then((entries) => { if (!cancelled) setLibraryCustomChords(entries); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [libraryVersion]);

  const voicingQuery = useMemo(() => createLatestQuery<Voicings>(), []);
  useEffect(() => {
    const names: string[] = JSON.parse(voicingRequest);
    if (!names.length) {
      voicingQuery.cancel();
      return;
    }
    void voicingQuery.run(() => invoke<Voicings>("score_chord_voicings", { names })).then((result) => {
      if (result.stale) return;
      if (result.ok) {
        setVoicings(result.value);
        setVoicingRequestDone(voicingRequest);
      } else {
        setVoicingRequestDone(voicingRequest);
        message(`无法载入部分和弦指法。 ${String(result.error)}`, true);
      }
    });
    return () => voicingQuery.cancel();
  }, [voicingRequest, message, voicingQuery]);

  return {
    libraryCustomChords,
    setLibraryCustomChords,
    chordDisplay,
    overview,
    columnMode,
    paletteLabel,
    customKey,
    allCustomChords,
    diagramsPending,
    activeVoicings,
    printLayout,
    layout,
    palette,
  };
}
