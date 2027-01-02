import { create, useStore } from "zustand";
import { scoreSession } from "./services/score-session";
export type {
  BackingInfo, Message, OpenScore, ScoreState, TabBarSettings, TabColumnMark, TabEdit,
  TabPlacement, TabTechniqueShortcut, Transpose,
} from "./api/score-types";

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
export type ToneCategory = "steel" | "nylon" | "electric" | "overdrive";
export type GuitarTone = ToneCategory | (string & {});
export const guitarTones: { value: ToneCategory; label: string }[] = [
  { value: "steel", label: "木吉他" }, { value: "nylon", label: "古典尼龙" },
  { value: "electric", label: "电吉他清音" }, { value: "overdrive", label: "电吉他过载" },
];
const TONE_ID_RE = /^(?:builtin:|usr-)[a-zA-Z0-9_-]{1,72}$/;
export function isToneCategory(value: unknown): value is ToneCategory {
  return value === "steel" || value === "nylon" || value === "electric" || value === "overdrive";
}
export function isValidToneKey(value: unknown): value is GuitarTone {
  return typeof value === "string" && (isToneCategory(value) || TONE_ID_RE.test(value));
}
export function toneCategoryForKey(
  tone: string,
  presets?: readonly { id: string; category: string }[],
): ToneCategory {
  if (isToneCategory(tone)) return tone;
  const matched = presets?.find((p) => p.id === tone)?.category;
  if (isToneCategory(matched)) return matched;
  const lower = tone.toLowerCase();
  if (lower.includes("nylon")) return "nylon";
  if (lower.includes("overdrive") || lower.includes("blues") || lower.includes("rock") || lower.includes("lead")) {
    return "overdrive";
  }
  if (lower.includes("electric")) return "electric";
  return "steel";
}
// React sees a read-only projection. Only the session service commits results.
export const useSession = Object.assign(
  <T>(select: (state: ReturnType<typeof scoreSession.getState>) => T) => useStore(scoreSession, select),
  { getState: scoreSession.getState },
);

import type { GuideVisit } from "./api/ipc-types";
export type { GuideVisit };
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
