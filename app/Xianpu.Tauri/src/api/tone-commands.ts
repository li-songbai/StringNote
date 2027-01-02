import { invoke } from "@tauri-apps/api/core";
import { encodeBinaryBase64Payload, encodeNamedBinaryFrame } from "./binary-framing";
import type {
  AbMode,
  DeleteAssetResult,
  Sf2PresetInfo,
  StudioSessionKey,
  ToneAssetMeta,
  ToneCatalog,
  ToneImportOutcome,
  TonePresetSpec,
  ToneStudioStartRequest,
} from "./tone-types";

function invokeNamedUpload<T>(
  command: string,
  filename: string,
  bytes: Uint8Array,
  androidPractice: boolean,
): Promise<T> {
  const frame = encodeNamedBinaryFrame(filename, bytes);
  return androidPractice
    ? invoke<T>(command, { ...encodeBinaryBase64Payload(frame) })
    : invoke<T>(command, frame);
}

export function fetchToneCatalog(): Promise<ToneCatalog> {
  return invoke<ToneCatalog>("tone_catalog");
}

export function saveTonePreset(preset: TonePresetSpec): Promise<TonePresetSpec> {
  return invoke<TonePresetSpec>("tone_save_preset", { preset });
}

export function deleteTonePreset(presetId: string): Promise<void> {
  return invoke<void>("tone_delete_preset", { presetId });
}

export function toggleToneFavorite(presetId: string, favorite: boolean): Promise<boolean> {
  return invoke<boolean>("tone_toggle_favorite", { presetId, favorite });
}

export function setToneCategoryDefault(category: string, presetId: string | null): Promise<void> {
  return invoke<void>("tone_set_category_default", { category, presetId });
}

export function inspectSf2Asset(assetId: string): Promise<Sf2PresetInfo[]> {
  return invoke<Sf2PresetInfo[]>("tone_inspect_sf2_asset", { assetId });
}

export function inspectSf2Path(path: string): Promise<Sf2PresetInfo[]> {
  return invoke<Sf2PresetInfo[]>("tone_inspect_sf2_path", { path });
}

export function importSf2Path(path: string): Promise<[ToneAssetMeta, Sf2PresetInfo[]]> {
  return invoke<[ToneAssetMeta, Sf2PresetInfo[]]>("tone_import_sf2_path", { path });
}

export function importSf2Upload(
  filename: string,
  bytes: Uint8Array,
  androidPractice: boolean,
): Promise<[ToneAssetMeta, Sf2PresetInfo[]]> {
  return invokeNamedUpload<[ToneAssetMeta, Sf2PresetInfo[]]>(
    "tone_import_sf2_upload",
    filename,
    bytes,
    androidPractice,
  );
}

export function importIrPath(path: string): Promise<ToneAssetMeta> {
  return invoke<ToneAssetMeta>("tone_import_ir_path", { path });
}

export function importIrUpload(
  filename: string,
  bytes: Uint8Array,
  androidPractice: boolean,
): Promise<ToneAssetMeta> {
  return invokeNamedUpload<ToneAssetMeta>("tone_import_ir_upload", filename, bytes, androidPractice);
}

export function importNamPath(path: string): Promise<ToneAssetMeta> {
  return invoke<ToneAssetMeta>("tone_import_nam_path", { path });
}

export function importNamUpload(
  filename: string,
  bytes: Uint8Array,
  androidPractice: boolean,
): Promise<ToneAssetMeta> {
  return invokeNamedUpload<ToneAssetMeta>("tone_import_nam_upload", filename, bytes, androidPractice);
}

export function deleteToneAsset(assetId: string, rebindToBuiltin: boolean): Promise<DeleteAssetResult> {
  return invoke<DeleteAssetResult>("tone_delete_asset", { assetId, rebindToBuiltin });
}

export function exportToneRecipe(presetId: string, preset?: TonePresetSpec): Promise<string> {
  return invoke<string>("tone_export_recipe", { presetId, preset: preset ?? null });
}

export function importToneRecipeText(json: string): Promise<ToneImportOutcome> {
  return invoke<ToneImportOutcome>("tone_import_recipe_text", { json });
}

export function exportTonePackToPath(
  presetId: string,
  includeExternalAssets: boolean,
  path: string,
  preset?: TonePresetSpec,
): Promise<number> {
  return invoke<number>("tone_export_pack_path", {
    presetId,
    preset: preset ?? null,
    includeExternalAssets,
    path,
  });
}

export function exportTonePackBytes(
  presetId: string,
  includeExternalAssets: boolean,
  preset?: TonePresetSpec,
): Promise<ArrayBuffer> {
  return invoke<ArrayBuffer>("tone_export_pack_bytes", {
    presetId,
    preset: preset ?? null,
    includeExternalAssets,
  });
}

export function importTonePackPath(path: string): Promise<ToneImportOutcome> {
  return invoke<ToneImportOutcome>("tone_import_pack_path", { path });
}

export function importTonePackUpload(
  filename: string,
  bytes: Uint8Array,
  androidPractice: boolean,
): Promise<ToneImportOutcome> {
  return invokeNamedUpload<ToneImportOutcome>(
    "tone_import_pack_upload",
    filename,
    bytes,
    androidPractice,
  );
}

export function startToneStudioLoop(request: ToneStudioStartRequest): Promise<boolean> {
  return invoke<boolean>("tone_studio_start", { request });
}

export function updateToneStudioDsp(
  draft: TonePresetSpec,
  assetsChanged: boolean,
  draftVersion?: number,
  session?: StudioSessionKey,
): Promise<void> {
  return invoke<void>("tone_studio_update_dsp", {
    draft,
    assetsChanged,
    draftVersion: draftVersion ?? null,
    session: session ?? null,
  });
}

export function updateToneStudioStage1(
  draft: TonePresetSpec,
  draftVersion?: number,
  session?: StudioSessionKey,
): Promise<void> {
  return invoke<void>("tone_studio_update_stage1", {
    draft,
    draftVersion: draftVersion ?? null,
    session: session ?? null,
  });
}

export function setToneStudioAb(mode: AbMode, session?: StudioSessionKey): Promise<boolean> {
  return invoke<boolean>("tone_studio_set_ab", { mode, session: session ?? null });
}

export function setToneStudioPaused(paused: boolean, session?: StudioSessionKey): Promise<boolean> {
  return invoke<boolean>("tone_studio_set_paused", { paused, session: session ?? null });
}

export function stopToneStudioLoop(session?: StudioSessionKey): Promise<void> {
  return invoke<void>("tone_studio_stop", { session: session ?? null });
}
