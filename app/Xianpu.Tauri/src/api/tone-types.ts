export type ToneCategory = "steel" | "nylon" | "electric" | "overdrive";
export type SustainMode = "natural_ring" | "strict_written";
export type AmpMode = "off" | "clean" | "edge" | "crunch" | "lead" | "nam";
export type DelaySubdivision = "quarter" | "eighth" | "dotted8" | "triplet";
export type SourceTrait =
  | "acoustic_dry"
  | "nylon_dry"
  | "electric_clean"
  | "electric_di"
  | "processed_external";
export type AbMode = "baseline_a" | "draft_b" | "dry_bypass";
export type ToneAssetKind = "sf2" | "ir" | "nam";

export interface ToneMacro {
  brightness: number;
  body: number;
  dynamics: number;
  space: number;
  drive: number;
}

export interface ToneEq {
  hpfHz: number;
  lowDb: number;
  midHz: number;
  midDb: number;
  highDb: number;
  presenceDb: number;
}

export interface ToneCompressor {
  amount: number;
}

export interface ToneAmp {
  mode: AmpMode;
  namAssetId?: string | null;
  gain: number;
  tone: number;
}

export interface ToneCabinetIr {
  assetId?: string | null;
  mix: number;
}

export interface ToneModulation {
  chorusMix: number;
  delayMix: number;
  delaySubdivision: DelaySubdivision;
}

export interface ToneReverb {
  mix: number;
  roomSize: number;
  damping: number;
}

export interface PerformanceSpec {
  sustainMode: SustainMode;
  pickIntensity: number;
  velocitySpread: number;
  strumTightness: number;
  palmMuteDepth: number;
  roundRobin: boolean;
  humanizeTimingMs: number;
}

export interface ToneDspConfig {
  bypass: boolean;
  legacyClassic: boolean;
  macro: ToneMacro;
  eq: ToneEq;
  compressor: ToneCompressor;
  amp: ToneAmp;
  cabinetIr: ToneCabinetIr;
  modulation: ToneModulation;
  reverb: ToneReverb;
  stereoWidth: number;
}

export interface ToneSourceRef {
  kind: "builtin" | "external" | string;
  assetId: string;
  assetSha256?: string | null;
  bank: number;
  program: number;
  sourceTrait: SourceTrait;
}

export interface TonePresetSpec {
  schemaVersion: number;
  minEngineVersion: string;
  id: string;
  name: string;
  author: string;
  category: ToneCategory | string;
  favorite: boolean;
  builtin: boolean;
  source: ToneSourceRef;
  performance: PerformanceSpec;
  dsp: ToneDspConfig;
}

export interface ToneAssetMeta {
  id: string;
  kind: ToneAssetKind;
  name: string;
  sha256: string;
  bytes: number;
  createdAt: number;
  summary: string;
}

export interface BuiltinIrInfo {
  id: string;
  name: string;
  category: string;
}

export interface ToneCatalog {
  presets: TonePresetSpec[];
  assets: ToneAssetMeta[];
  categoryDefaults: Record<string, string>;
  readOnly: boolean;
  builtinIrs: BuiltinIrInfo[];
}

export interface Sf2PresetInfo {
  bank: number;
  program: number;
  name: string;
  minKey: number;
  maxKey: number;
  missingGuitarNotes: number;
  velocityLayers: number;
  silent: boolean;
  recommendedCategory?: string | null;
}

export interface DeleteAssetResult {
  deleted: boolean;
  affectedPresets: string[];
}

export interface ToneImportOutcome {
  preset: TonePresetSpec;
  warnings: string[];
}

export interface StudioSessionKey {
  clientId: string;
  seq: number;
}

export interface ToneStudioStartRequest {
  template: "score" | "arpeggio" | "strum" | "alternate" | "mute_bend";
  scoreId?: string | null;
  revision?: number | null;
  section?: number | null;
  loopBars?: [number, number] | null;
  bpm?: number | null;
  baseline: TonePresetSpec;
  draft: TonePresetSpec;
  abMode?: AbMode;
  session?: StudioSessionKey | null;
}
