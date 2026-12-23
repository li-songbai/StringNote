import type { GuitarTone } from "@/session";
import type { TabSection } from "@/tab";

export function formatTime(value: number): string {
  const centiseconds = Math.max(0, Math.round(value * 100));
  return `${Math.floor(centiseconds / 6000)}:${((centiseconds % 6000) / 100).toFixed(2).padStart(5, "0")}`;
}

export function seekableTime(seconds: number, duration: number, loopRange: [number, number] | null): number {
  const min = loopRange?.[0] ?? 0;
  const end = loopRange?.[1] ?? duration;
  const max = Math.max(min, end - Math.min(0.001, (end - min) / 2));
  return Math.max(min, Math.min(seconds, max));
}

export function initialMeter(sections: TabSection[]): number {
  const meter = sections[0]?.Bars[0]?.TimeSignature || sections[0]?.TimeSignature;
  return meter === "6/8" ? 6 : meter === "3/4" ? 3 : meter === "2/4" ? 2 : 4;
}

export const rememberedCueByScore = new Map<string, number>();

export type BackingFollow = {
  enabled: boolean;
  click: boolean;
  meter: number;
  section: string;
  tone: GuitarTone;
};

export type StartOptions = {
  paused?: boolean;
  position?: number;
  offset?: number;
  speed?: number;
  bpm?: number;
  follow?: BackingFollow;
};
