/**
 * P1-5 Batch 3 + A4 · Practice & Tuner feature domain barrel.
 *
 * Groups playback coordination, backing alignment, rehearsal setlist navigation,
 * practice segments, and microphone tuner device lifecycle while keeping cross-
 * workspace handoffs strictly limited to `{ scoreId, revision, position }` targets.
 */

export interface PracticeWorkspaceTarget {
  scoreId: string;
  revision: number;
  tabSection?: number;
  lineIndex?: number;
}

export {
  createTunerDeviceController,
  type ActiveTunerCapture,
  type TunerAudioContextLike,
  type TunerDeviceController,
  type TunerDevicePorts,
  type TunerInputDevice,
  type TunerStartResult,
} from "@/services/tuner-device";
export { createBackingBinding, type BackingBindingService } from "@/services/backing-binding";
export { useRehearsalSetlist } from "@/hooks/use-rehearsal-setlist";
export * from "@/practice-segments";
export * from "@/rehearsal-setlist";
export * from "@/backing-tempo";
export * from "./backing-model";
export * from "./backing-controller";
export * from "./use-backing-clock";
export * from "./use-backing-transport";
export * from "./use-backing-settings";
