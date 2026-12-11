import { create } from "zustand";
import type { Score } from "./score";

export interface BackingInfo {
  bpm: number;
  syncOffset: number;
  loopA: number | null;
  loopB: number | null;
}

export type ScoreState = { revision: number; score: Score; history: { canUndo: boolean; canRedo: boolean } };
export type OpenScore = ScoreState & { id: string; backing: BackingInfo | null };
export type Message = (text: string, error?: boolean) => void;
export type Transpose = { kind: "semitones"; amount: number } | { kind: "keys"; fromKey: string; toKey: string };
export type TabEdit = { kind: "addSection" } | { kind: "addBar"; section: number }
  | { kind: "configureBar"; section: number; bar: number; settings: TabBarSettings }
  | { kind: "insertBar"; section: number; afterBar: number }
  | { kind: "duplicateBar" | "removeBar"; section: number; bar: number }
  | { kind: "configureSection"; section: number; title: string; placement: TabPlacement }
  | { kind: "removeSection"; section: number }
  | { kind: "setRhythm"; section: number; bar: number; column: number; duration: number; dotted: boolean; rest: boolean }
  | { kind: "setArticulation"; section: number; bar: number; column: number; stringIndex: number; technique?: number; link?: number }
  | { kind: "setFret"; section: number; bar: number; column: number; stringIndex: number; fret: string };
export type TabPlacement = { kind: "intro" | "outro" } | { kind: "interlude"; afterLine: number };
export type TabBarSettings = {
  marker: string; timeSignature: string; repeatStart: boolean; repeatEnd: boolean; repeatCount: number; alternateEnding: number;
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
    current?.id === id ? { current: { ...current, ...edited } } : {},
  ),
}));

export type GuideVisit = { bar: number; start: number; end: number; columns: [number, number, number, number][] };
export type GuideTimeline = { section: number; visits: GuideVisit[]; loop: [number, number] | null };
export type GuideAction = { kind: "seek"; seconds: number } | { kind: "loop"; range: [number, number] };

export const usePlaybackClock = create<{
  seconds: number | null; duration: number; guide: GuideTimeline | null; guideAction: GuideAction | null;
}>(() => ({
  seconds: null,
  duration: 0,
  guide: null,
  guideAction: null,
}));
