import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { PracticePrimaryMode, StudioMode } from "@/api/studio-types";
import { readSongTone, rememberSongTone } from "@/backing-tempo";
import { syncAndroidSystemBars } from "@/platform/android";
import {
  readAutoTabClickPreference,
  readComposeTonePreference,
  readPracticePrimaryModePreference,
  saveComposeTonePreference,
  savePracticePrimaryModePreference,
} from "@/services/preferences";
import {
  guitarTones,
  usePracticeVolumes,
  useSession,
  volumePercentToGain,
  type GuitarTone,
} from "@/session";
import { applyTheme, loadThemeMode, saveThemeMode, type ThemeMode } from "@/theme";

export interface UseWorkspaceThemeAudioOptions {
  currentId?: string;
  mode: StudioMode;
  androidPractice: boolean;
  message: (text: string, error?: boolean) => void;
}

export function useWorkspaceThemeAudio({ currentId, mode, androidPractice, message }: UseWorkspaceThemeAudioOptions) {
  const validGuitarTones = useMemo(() => guitarTones.map(({ value }) => value), []);
  const [composeTone, setComposeTone] = useState<GuitarTone>(() => readComposeTonePreference(guitarTones.map(({ value }) => value), "steel"));
  const changeGuitarTone = useCallback((next: GuitarTone) => {
    setComposeTone(next);
    saveComposeTonePreference(next);
    const activeId = useSession.getState().current?.id;
    if (activeId) rememberSongTone(activeId, next);
  }, []);
  useEffect(() => {
    if (!currentId) return;
    const remembered = readSongTone(currentId, validGuitarTones);
    if (remembered) setComposeTone(remembered);
  }, [currentId, validGuitarTones]);

  const [autoTabClick, setAutoTabClick] = useState(() => readAutoTabClickPreference());
  const [practicePrimaryMode, setPracticePrimaryModeState] = useState<PracticePrimaryMode>(() => readPracticePrimaryModePreference());
  const setPracticePrimaryMode = useCallback((next: PracticePrimaryMode) => {
    setPracticePrimaryModeState(next);
    savePracticePrimaryModePreference(next);
  }, []);

  const [themeMode, setThemeMode] = useState<ThemeMode>(() => loadThemeMode());
  const [isDark, setIsDark] = useState(() => applyTheme(loadThemeMode()));
  useEffect(() => {
    setIsDark(applyTheme(themeMode));
    saveThemeMode(themeMode);
    if (themeMode !== "system") return;
    const media = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!media) return;
    const onChange = () => setIsDark(applyTheme("system"));
    media.addEventListener?.("change", onChange);
    return () => media.removeEventListener?.("change", onChange);
  }, [themeMode]);
  useEffect(() => { if (androidPractice) syncAndroidSystemBars(isDark); }, [androidPractice, isDark]);
  const toggleTheme = useCallback(() => setThemeMode((prev) => (prev === "dark" ? "light" : "dark")), []);

  const auditionVolume = usePracticeVolumes((value) => value.audition);
  const backingVolume = usePracticeVolumes((value) => value.backing);
  const metronomeVolume = usePracticeVolumes((value) => value.metronome);
  useEffect(() => { void invoke("set_score_audition_volume", { volume: volumePercentToGain(auditionVolume) }).catch((e) => message(String(e), true)); }, [auditionVolume, message]);
  useEffect(() => { void invoke("set_backing_volume", { volume: volumePercentToGain(backingVolume) }).catch((e) => message(String(e), true)); }, [backingVolume, message]);
  useEffect(() => { void invoke("set_metronome_volume", { volume: volumePercentToGain(metronomeVolume) }).catch((e) => message(String(e), true)); }, [metronomeVolume, message]);
  useEffect(() => { if (mode === "practice" && !androidPractice) void invoke("warmup_audio_output").catch(() => undefined); }, [mode, androidPractice]);

  return {
    composeTone, setComposeTone, changeGuitarTone, autoTabClick, setAutoTabClick,
    practicePrimaryMode, setPracticePrimaryMode, themeMode, setThemeMode, isDark, toggleTheme,
  };
}
