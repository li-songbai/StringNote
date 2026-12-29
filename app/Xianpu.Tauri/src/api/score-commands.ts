import { invoke } from "@tauri-apps/api/core";
import { invokeBinary } from "../platform/binary-ipc";
import type { LyricMidiPitches, TabMidiStep } from "../midi-export";
import {
  activationHeaders,
  attachBackingHeaders,
  buildAttachBackingFrame,
  buildDeckBridgeFrame,
  type DeckBridgeHeader,
} from "./binary-framing";
import {
  buildBackingPositionArgs,
  buildBeginBackingArgs,
  buildEditScoreHeaderArgs,
  buildMoveScoreHistoryArgs,
  buildOpenLibraryScoreArgs,
  buildPreviewBackingGuideArgs,
  buildPrewarmTabPreviewArgs,
  buildSavePracticeSettingsArgs,
  buildSeekBackingArgs,
  buildStartBackingArgs,
  buildStartTabPreviewArgs,
  normalizeIpcError,
  type BackingGuidePreviewResponse,
  type BackingPositionResponse,
  type BackingStartRequestPayload,
  type BackingStartResponse,
  type LegacyBackingImportResult,
  type LegacyLibraryImportResult,
  type LibraryRestoreBackupResult,
  type LibraryRestoreSnapshotResult,
  type MetronomeStatus,
  type PreviewBackingGuideRequest,
  type PrewarmTabPreviewPayload,
  type SavePracticeSettingsPayload,
  type SavePracticeSettingsResponse,
  type StartMetronomeRequest,
  type StartTabPreviewPayload,
  type TabPreviewStatus,
} from "./ipc-types";
import type {
  ActiveScoreSnapshot,
  HeaderScoreState,
  HistoryAction,
  OpenScore,
  ScoreCommands,
  ScoreHeaderEdit,
  ScoreRevision,
  ScoreState,
} from "./score-types";

export { activationHeaders };

// ---------------------------------------------------------------------------
// Group 1: Score Activation & Editing
// ---------------------------------------------------------------------------

export function openLibraryScoreCommand(id: string, activationSeq?: number) {
  return invoke<OpenScore>("open_library_score", { ...buildOpenLibraryScoreArgs(id, activationSeq) })
    .catch((error) => {
      throw normalizeIpcError(error);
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

export function sendEdit<K extends keyof ScoreCommands>(command: K, payload: ScoreCommands[K] & ScoreRevision) {
  return invoke<ScoreState>(command, payload);
}

export function editScoreHeaderCommand(target: ScoreRevision, edit: ScoreHeaderEdit) {
  return invoke<HeaderScoreState>("edit_score_header", { ...buildEditScoreHeaderArgs(target, edit) });
}

export function moveScoreHistoryCommand(target: ScoreRevision, action: HistoryAction) {
  return invoke<HeaderScoreState>("move_score_history", { ...buildMoveScoreHistoryArgs(target, action) });
}

// ---------------------------------------------------------------------------
// Group 2: Import & Export
// ---------------------------------------------------------------------------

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

export function importLegacyLibraryCommand(bytes: Uint8Array | ArrayBuffer) {
  return invokeBinary<LegacyLibraryImportResult>("import_legacy_library", bytes);
}

export function importLegacyBackingCommand(dbPath: string, sourceDirectory: string, songId: string | null) {
  return invoke<LegacyBackingImportResult>("import_legacy_backing", { dbPath, sourceDirectory, songId });
}

export function restoreLibrarySnapshotCommand(id: string, activationSeq?: number) {
  return invoke<LibraryRestoreSnapshotResult>("restore_library_snapshot", {
    id,
    ...(activationSeq === undefined ? {} : { activationSeq }),
  }).catch((error) => {
    throw normalizeIpcError(error);
  });
}

export function restoreLibraryBackupCommand(bytes: Uint8Array | ArrayBuffer, activationSeq?: number) {
  const headers = activationHeaders(activationSeq);
  return invokeBinary<LibraryRestoreBackupResult>(
    "restore_library_backup",
    bytes,
    headers ? { headers } : undefined,
  ).catch((error) => {
    throw normalizeIpcError(error);
  });
}

export function restoreLibraryBackupFromPathCommand(path: string, activationSeq?: number) {
  return invoke<LibraryRestoreBackupResult>("restore_library_backup_from_path", {
    path,
    ...(activationSeq === undefined ? {} : { activationSeq }),
  }).catch((error) => {
    throw normalizeIpcError(error);
  });
}

export function exportScoreCommand(id: string, revision: number) {
  return invoke<string>("export_score", { id, revision });
}

export function exportPracticePackCommand(id: string, revision: number) {
  return invoke<ArrayBuffer>("export_practice_pack", { id, revision });
}

export function androidSharePackCommand(id: string, revision: number) {
  return invoke<void>("android_share_pack", { id, revision });
}

export function tabMidiStepsCommand(id: string, revision: number, section: number) {
  return invoke<TabMidiStep[]>("tab_midi_steps", { id, revision, section });
}

export function lyricMidiPitchesCommand(id: string, revision: number) {
  return invoke<LyricMidiPitches>("lyric_midi_pitches", { id, revision });
}

// ---------------------------------------------------------------------------
// Group 3: Backing Binding & Practice Settings
// ---------------------------------------------------------------------------

export function attachBackingCommand(target: ScoreRevision, filename: string, bytes: Uint8Array | ArrayBuffer) {
  return invokeBinary<OpenScore>(
    "attach_backing",
    buildAttachBackingFrame(filename, bytes),
    { headers: attachBackingHeaders(target) },
  );
}

export function detachBackingCommand(target: ScoreRevision) {
  return invoke<OpenScore>("detach_backing", { id: target.id, revision: target.revision });
}

export function bindDeckTrackCommand(
  header: DeckBridgeHeader,
  bytes: Uint8Array | ArrayBuffer,
  activationSeq?: number,
) {
  const headers = activationHeaders(activationSeq);
  return invokeBinary<OpenScore>(
    "bind_deck_track",
    buildDeckBridgeFrame(header, bytes),
    headers ? { headers } : undefined,
  );
}

export function sendPracticeSettings(request: SavePracticeSettingsPayload) {
  return invoke<SavePracticeSettingsResponse>("save_practice_settings", { ...buildSavePracticeSettingsArgs(request) });
}

// ---------------------------------------------------------------------------
// Group 4: Audio Playback Coordination
// ---------------------------------------------------------------------------

export function backingDurationCommand(scoreId?: string) {
  return invoke<number>("backing_duration", scoreId === undefined ? {} : { scoreId });
}

export function beginBackingCommand(scoreId: string, owner: string, expectedGeneration: number | null = null) {
  return invoke<number>("begin_backing", { ...buildBeginBackingArgs(scoreId, owner, expectedGeneration) });
}

export function startBackingCommand(request: BackingStartRequestPayload) {
  return invoke<BackingStartResponse>("start_backing", { ...buildStartBackingArgs(request) });
}

export function backingPositionCommand(scoreId?: string, generation?: number) {
  return invoke<BackingPositionResponse>("backing_position", { ...buildBackingPositionArgs(scoreId, generation) });
}

export function seekBackingCommand(scoreId: string, owner: string, seconds: number, generation?: number) {
  return invoke<void>("seek_backing", { ...buildSeekBackingArgs(scoreId, owner, seconds, generation) });
}

export function pauseBackingCommand(paused: boolean, generation: number) {
  return invoke<void>("pause_backing", { paused, generation });
}

export function stopBackingCommand(scoreId: string, owner: string) {
  return invoke<void>("stop_backing", { scoreId, owner });
}

export function setBackingClickGainCommand(volume: number) {
  return invoke<void>("set_backing_click_gain", { volume });
}

export function previewBackingGuideCommand(request: PreviewBackingGuideRequest) {
  return invoke<BackingGuidePreviewResponse>("preview_backing_guide", { ...buildPreviewBackingGuideArgs(request) });
}

export function startTabPreviewCommand(generation: number, request: StartTabPreviewPayload) {
  return invoke<void>("start_tab_preview", { ...buildStartTabPreviewArgs(generation, request) });
}

export function prewarmTabPreviewCommand(request: PrewarmTabPreviewPayload) {
  return invoke<void>("prewarm_tab_preview", { ...buildPrewarmTabPreviewArgs(request) });
}

export function stopTabPreviewCommand(generation?: number) {
  return invoke<void>("stop_tab_preview", generation === undefined ? {} : { generation });
}

export function setTabPreviewPausedCommand(generation: number, paused: boolean) {
  return invoke<TabPreviewStatus>("set_tab_preview_paused", { generation, paused });
}

export function seekTabPreviewCommand(generation: number, bar: number, column: number | null = null) {
  return invoke<TabPreviewStatus>("seek_tab_preview", { generation, bar, column });
}

export function tabPreviewStatusCommand(generation?: number) {
  return invoke<TabPreviewStatus>("tab_preview_status", generation === undefined ? {} : { generation });
}

export function metronomeStatusCommand() {
  return invoke<MetronomeStatus>("metronome_status");
}

export function startMetronomeCommand(request: StartMetronomeRequest) {
  return invoke<void>("start_metronome", { ...request });
}

export function stopMetronomeCommand() {
  return invoke<void>("stop_metronome");
}

export function releaseScoreMetronomeCommand() {
  return invoke<void>("release_score_metronome");
}
