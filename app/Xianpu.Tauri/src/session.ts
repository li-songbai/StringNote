import { create } from "zustand";
import type { Score } from "./score";
import type { TabBar, TabSection, tabColumnExpression } from "./tab";

export interface BackingInfo {
  bpm: number;
  syncOffset: number;
  loopA: number | null;
  loopB: number | null;
  speedRatio?: number | null;
  trackName?: string;
}

export type ScoreState = {
  revision: number;
  score: Score;
  history: { step: number; canUndo: boolean; canRedo: boolean };
  backing?: BackingInfo | null;
};
export type OpenScore = ScoreState & { id: string; backing: BackingInfo | null };
export type Message = (text: string, error?: boolean) => void;

export const practiceVolumeDefaults = { audition: 75, backing: 70, metronome: 70 } as const;

type PracticeVolumeChannel = keyof typeof practiceVolumeDefaults;

/** Perceptual (audio-taper) curve mapping UI slider 0–100% to linear gain 0–1 across Rust and Web Audio. */
export function volumePercentToGain(percent: number): number {
  if (!Number.isFinite(percent) || percent <= 0) return 0;
  if (percent >= 100) return 1;
  return Math.pow(percent / 100, 1.8);
}

function initialPracticeVolume(channel: PracticeVolumeChannel): number {
  try {
    const saved = globalThis.localStorage?.getItem(`stringnote.volume.${channel}`);
    const value = saved == null ? Number.NaN : Number(saved);
    return Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : practiceVolumeDefaults[channel];
  } catch {
    return practiceVolumeDefaults[channel];
  }
}

export const usePracticeVolumes = create<Record<PracticeVolumeChannel, number>>(() => ({
  audition: initialPracticeVolume("audition"),
  backing: initialPracticeVolume("backing"),
  metronome: initialPracticeVolume("metronome"),
}));

export function readPracticeVolume(channel: PracticeVolumeChannel): number {
  return usePracticeVolumes.getState()[channel];
}

export function readPracticeGain(channel: PracticeVolumeChannel): number {
  return volumePercentToGain(readPracticeVolume(channel));
}

export function savePracticeVolume(channel: PracticeVolumeChannel, volume: number) {
  if (!Number.isFinite(volume)) return;
  const next = Math.min(100, Math.max(0, volume));
  usePracticeVolumes.setState({ [channel]: next });
  try { globalThis.localStorage?.setItem(`stringnote.volume.${channel}`, String(next)); }
  catch { /* still update the volume for this session */ }
}

export function resetPracticeVolumes(channels: readonly PracticeVolumeChannel[] = ["audition", "backing", "metronome"]) {
  for (const channel of channels) {
    savePracticeVolume(channel, practiceVolumeDefaults[channel]);
  }
}
export type GuitarTone = "steel" | "nylon" | "electric" | "overdrive";
export const guitarTones: { value: GuitarTone; label: string }[] = [
  { value: "steel", label: "木吉他" }, { value: "nylon", label: "古典尼龙" },
  { value: "electric", label: "电吉他清音" }, { value: "overdrive", label: "电吉他过载" },
];
export type Transpose = { kind: "semitones"; amount: number } | { kind: "keys"; fromKey: string; toKey: string };
export type TabColumnMark = "dotted" | "accent" | "palmMute" | "letRing" | "rest";
export type TabTechniqueShortcut = "bend" | "vibrato" | "tap" | "harmonic" | "ghostNote" | "slideOut";
export type TabEdit = { kind: "addSection"; placement?: TabPlacement } | { kind: "addBar"; section: number }
  | { kind: "insertSection"; placement: TabPlacement; source: TabSection }
  | { kind: "setVisibility"; visible: boolean }
  | { kind: "duplicateSection"; section: number }
  | { kind: "configureBar"; section: number; bar: number; settings: TabBarSettings }
  | { kind: "applyBarPattern"; section: number; bar: number; pattern: "strum44" | "arpeggio44" | "arpeggio34" }
  | { kind: "resizeGrid"; section: number; bar?: number; columns: number }
  | { kind: "shiftSlot"; section: number; bar: number; column: number; insert: boolean }
  | { kind: "importAscii"; section: number; text: string }
  | { kind: "importFragment"; section: number; text: string }
  | { kind: "setChordMark"; section: number; bar: number; column: number; text: string }
  | { kind: "insertBar"; section: number; afterBar: number }
  | { kind: "duplicateBar" | "removeBar" | "clearBar"; section: number; bar: number }
  | { kind: "duplicateBarBlock"; section: number; startBar: number; endBar: number; afterBar: number }
  | { kind: "pasteBar"; section: number; bar: number; source: TabBar }
  | { kind: "configureSection"; section: number; title: string; placement: TabPlacement;
      timeSignature?: string; showRhythmStems?: boolean; openStringMidi?: number[] }
  | { kind: "removeSection"; section: number }
  | { kind: "setRhythm"; section: number; bar: number; column: number; duration: number; dotted: boolean; rest: boolean;
      expression?: ReturnType<typeof tabColumnExpression> }
  | { kind: "toggleColumnMark"; section: number; bar: number; column: number; mark: TabColumnMark }
  | { kind: "setArticulation"; section: number; bar: number; column: number; stringIndex: number; technique?: number; link?: number;
      grace?: { fret: string; link: number } }
  | { kind: "cycleNoteTechnique"; section: number; bar: number; column: number; stringIndex: number; shortcut: TabTechniqueShortcut }
  | { kind: "setConnectedFret"; section: number; bar: number; column: number; stringIndex: number; fret: number;
      grace?: { fret: string; link: 1 | 2 | 3 } }
  | { kind: "moveFret"; section: number; bar: number; column: number; stringIndex: number; targetString: number }
  | { kind: "setFret"; section: number; bar: number; column: number; stringIndex: number; fret: string };
export type TabPlacement = { kind: "intro" | "outro" } | { kind: "interlude"; afterLine: number };
export type TabBarSettings = {
  marker: string; timeSignature: string; repeatStart: boolean; repeatEnd: boolean; repeatCount: number; alternateEnding: number;
  preserveImportedEnding?: boolean;
};

export const useSession = create<{
  current: OpenScore | null;
  open: (current: OpenScore) => void;
  clear: () => void;
  acceptEdit: (id: string, edited: ScoreState) => void;
}>((set) => ({
  current: null,
  open: (current) => set({ current }),
  clear: () => set({ current: null }),
  acceptEdit: (id, edited) => set(({ current }) =>
    current?.id === id ? {
      current: {
        ...current,
        ...edited,
        backing: edited.backing !== undefined ? edited.backing : current.backing,
      },
    } : {},
  ),
}));

export type GuideVisit = { section: number; bar: number; start: number; end: number; columns: [number, number, number, number][] };
export type GuideTimeline = { visits: GuideVisit[]; loop: [number, number] | null; idle?: boolean };
export type GuideAction = { kind: "seek"; seconds: number } | { kind: "loop"; range: [number, number] };

export const usePlaybackClock = create<{
  seconds: number | null; duration: number; guide: GuideTimeline | null; guideAction: GuideAction | null;
}>(() => ({
  seconds: null,
  duration: 0,
  guide: null,
  guideAction: null,
}));
