import { invoke } from "@tauri-apps/api/core";
import { invokeBinary } from "../platform/binary-ipc";
import type {
  ActiveScoreSnapshot,
  BackingInfo,
  OpenScore,
  PracticeSettings,
  ScoreCommands,
  ScoreState,
} from "./score-types";
import type { ScoreRevision } from "./studio-types";

export function activationHeaders(activationSeq?: number): Record<string, string> | undefined {
  return activationSeq === undefined ? undefined : { "x-activation-seq": String(activationSeq) };
}

export function openLibraryScoreCommand(id: string, activationSeq?: number) {
  return invoke<OpenScore>("open_library_score", {
    id,
    ...(activationSeq === undefined ? {} : { activationSeq }),
  });
}

export function activePlaybackScoreCommand() {
  return invoke<ActiveScoreSnapshot>("active_playback_score");
}

export function createScoreCommand(category: string, activationSeq?: number) {
  return invoke<OpenScore>("create_score", {
    category,
    ...(activationSeq === undefined ? {} : { activationSeq }),
  });
}

export function duplicateLibraryScoreCommand(id: string, revision: number, activationSeq?: number) {
  return invoke<OpenScore>("duplicate_library_score", {
    id,
    revision,
    ...(activationSeq === undefined ? {} : { activationSeq }),
  });
}

export function deleteLibraryScoreCommand(id: string, revision: number) {
  return invoke<void>("delete_library_score", { id, revision });
}

export function importScoreBytesCommand(bytes: Uint8Array | ArrayBuffer, activationSeq?: number) {
  const headers = activationHeaders(activationSeq);
  return invokeBinary<OpenScore>("import_score", bytes, headers ? { headers } : undefined);
}

export function importLyricsBytesCommand(bytes: Uint8Array | ArrayBuffer, activationSeq?: number) {
  const headers = activationHeaders(activationSeq);
  return invokeBinary<OpenScore>("import_lyrics", bytes, headers ? { headers } : undefined);
}

export function importPlatformOpenCommand(id: number, activationSeq?: number) {
  return invoke<OpenScore>("import_platform_open", {
    id,
    ...(activationSeq === undefined ? {} : { activationSeq }),
  });
}

export function androidImportIncomingCommand(token: string, accept: boolean, activationSeq?: number) {
  return invoke<OpenScore | null>("android_import_incoming", {
    token,
    accept,
    ...(activationSeq === undefined ? {} : { activationSeq }),
  });
}

export function sendEdit<K extends keyof ScoreCommands>(command: K, payload: ScoreCommands[K] & ScoreRevision) {
  return invoke<ScoreState>(command, payload);
}

export function sendPracticeSettings(request: PracticeSettings & ScoreRevision) {
  return invoke<[number, BackingInfo]>("save_practice_settings", { request });
}
