import type { AmpMode, Sf2PresetInfo, ToneAssetMeta, ToneCatalog, ToneMacro, TonePresetSpec } from "@/api/tone-types";

export const TONE_CATEGORY_LABELS: Record<string, string> = {
  steel: "民谣木吉他",
  nylon: "古典尼龙",
  electric: "电吉他清音",
  overdrive: "电吉他过载",
};

export function categoryLabel(category: string): string {
  return TONE_CATEGORY_LABELS[category] ?? "自定义";
}

export interface ToneSelectOption {
  value: string;
  label: string;
  isDefault?: boolean;
}

export interface ToneSelectGroup {
  category: string;
  label: string;
  items: ToneSelectOption[];
}

const TONE_CATEGORY_ORDER = ["steel", "nylon", "electric", "overdrive"] as const;

function inferToneCategory(tone: string): (typeof TONE_CATEGORY_ORDER)[number] {
  if (tone === "steel" || tone === "nylon" || tone === "electric" || tone === "overdrive") return tone;
  const lower = tone.toLowerCase();
  if (lower.includes("nylon")) return "nylon";
  if (lower.includes("overdrive") || lower.includes("blues") || lower.includes("rock") || lower.includes("lead")) {
    return "overdrive";
  }
  if (lower.includes("electric")) return "electric";
  return "steel";
}

export function buildToneSelectGroups(catalog: ToneCatalog | null): ToneSelectGroup[] {
  if (!catalog || catalog.presets.length === 0) {
    return [{
      category: "builtin",
      label: "内置音色",
      items: [
        { value: "steel", label: "木吉他" },
        { value: "nylon", label: "古典尼龙" },
        { value: "electric", label: "电吉他清音" },
        { value: "overdrive", label: "电吉他过载" },
      ],
    }];
  }
  const groups: ToneSelectGroup[] = [];
  const custom = catalog.presets.filter((p) => !p.builtin);
  if (custom.length > 0) {
    groups.push({
      category: "custom",
      label: "我的自定义音色",
      items: custom.map((p) => ({
        value: p.id,
        label: p.name,
        isDefault: catalog.categoryDefaults[p.category] === p.id,
      })),
    });
  }
  for (const cat of TONE_CATEGORY_ORDER) {
    const items = catalog.presets
      .filter((p) => p.builtin && p.category === cat)
      .map((p) => ({
        value: p.id,
        label: p.name,
        isDefault: catalog.categoryDefaults[cat] === p.id,
      }));
    if (items.length > 0) {
      groups.push({ category: cat, label: TONE_CATEGORY_LABELS[cat], items });
    }
  }
  return groups;
}

export function resolveActiveToneKey(tone: string, catalog: ToneCatalog | null): string {
  if (!catalog || catalog.presets.length === 0) return tone;
  if (tone === "steel" || tone === "nylon" || tone === "electric" || tone === "overdrive") {
    return catalog.categoryDefaults[tone]
      ?? catalog.presets.find((p) => p.category === tone)?.id
      ?? catalog.presets[0].id;
  }
  if (catalog.presets.some((p) => p.id === tone)) return tone;
  const cat = inferToneCategory(tone);
  return catalog.categoryDefaults[cat]
    ?? catalog.categoryDefaults.steel
    ?? catalog.presets[0].id;
}

export function toneLabelForKey(tone: string, catalog: ToneCatalog | null): string {
  const resolved = resolveActiveToneKey(tone, catalog);
  const preset = catalog?.presets.find((p) => p.id === resolved);
  if (preset) return preset.name;
  return TONE_CATEGORY_LABELS[tone] ?? tone;
}

export function formatAssetSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes))} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

export function clonePreset(preset: TonePresetSpec): TonePresetSpec {
  return JSON.parse(JSON.stringify(preset)) as TonePresetSpec;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * Deterministic macro-knob mapping so simple users can shape tone with 4-5 intuitive sliders
 * while keeping advanced EQ / Compressor / Amp / Reverb fields transparently synchronized.
 */
export function applyMacroToPreset(
  preset: TonePresetSpec,
  patch: Partial<ToneMacro>,
): TonePresetSpec {
  const next = clonePreset(preset);
  const m: ToneMacro = {
    brightness: clamp(patch.brightness ?? next.dsp.macro.brightness, 0, 1),
    body: clamp(patch.body ?? next.dsp.macro.body, 0, 1),
    dynamics: clamp(patch.dynamics ?? next.dsp.macro.dynamics, 0, 1),
    space: clamp(patch.space ?? next.dsp.macro.space, 0, 1),
    drive: clamp(patch.drive ?? next.dsp.macro.drive, 0, 1),
  };
  next.dsp.macro = m;
  next.dsp.legacyClassic = false;

  if (patch.brightness !== undefined) {
    const b = m.brightness - 0.5;
    next.dsp.eq.highDb = Number((b * 15.0).toFixed(1));
    next.dsp.eq.presenceDb = Number((b * 11.0).toFixed(1));
    next.dsp.amp.tone = Number(clamp(0.18 + m.brightness * 0.78, 0, 1).toFixed(2));
  }
  if (patch.body !== undefined) {
    const w = m.body - 0.5;
    next.dsp.eq.lowDb = Number((w * 13.0).toFixed(1));
    next.dsp.eq.hpfHz = Math.round(clamp(120 - m.body * 72, 45, 140));
    if (next.category === "steel" || next.category === "nylon") {
      next.dsp.cabinetIr.mix = Number(clamp(0.08 + m.body * 0.60, 0, 0.85).toFixed(2));
    }
  }
  if (patch.dynamics !== undefined) {
    next.performance.pickIntensity = Number(clamp(0.18 + m.dynamics * 0.76, 0.1, 0.95).toFixed(2));
    next.dsp.compressor.amount = Number(clamp(0.05 + m.dynamics * 0.63, 0, 0.85).toFixed(2));
  }
  if (patch.space !== undefined) {
    next.dsp.reverb.mix = Number(clamp(m.space * 0.74, 0, 0.78).toFixed(2));
    next.dsp.reverb.roomSize = Number(clamp(0.20 + m.space * 0.68, 0.15, 0.92).toFixed(2));
    next.dsp.reverb.damping = Number(clamp(0.68 - m.space * 0.34, 0.25, 0.80).toFixed(2));
    next.dsp.stereoWidth = Number(clamp(0.12 + m.space * 0.76, 0, 0.92).toFixed(2));
  }
  if (patch.drive !== undefined) {
    next.dsp.amp.gain = Number(m.drive.toFixed(2));
    if (next.dsp.amp.mode !== "nam") {
      let mode: AmpMode = next.dsp.amp.mode;
      if (m.drive <= 0.05) mode = next.category === "electric" || next.category === "overdrive" ? "clean" : "off";
      else if (m.drive < 0.35) mode = "clean";
      else if (m.drive < 0.62) mode = "edge";
      else if (m.drive < 0.82) mode = "crunch";
      else mode = "lead";
      next.dsp.amp.mode = mode;
    }
  }
  return next;
}

export function isStage1Changed(prev: TonePresetSpec, next: TonePresetSpec): boolean {
  return (
    prev.category !== next.category ||
    prev.source.kind !== next.source.kind ||
    prev.source.assetId !== next.source.assetId ||
    prev.source.bank !== next.source.bank ||
    prev.source.program !== next.source.program ||
    prev.dsp.legacyClassic !== next.dsp.legacyClassic ||
    prev.performance.sustainMode !== next.performance.sustainMode ||
    Math.abs(prev.performance.pickIntensity - next.performance.pickIntensity) > 1e-3 ||
    Math.abs(prev.performance.velocitySpread - next.performance.velocitySpread) > 1e-3 ||
    Math.abs(prev.performance.strumTightness - next.performance.strumTightness) > 1e-3 ||
    Math.abs(prev.performance.palmMuteDepth - next.performance.palmMuteDepth) > 1e-3 ||
    prev.performance.roundRobin !== next.performance.roundRobin
  );
}

export function isDspAssetsChanged(prev: TonePresetSpec, next: TonePresetSpec): boolean {
  return (
    prev.dsp.cabinetIr.assetId !== next.dsp.cabinetIr.assetId ||
    prev.dsp.amp.namAssetId !== next.dsp.amp.namAssetId ||
    prev.dsp.amp.mode !== next.dsp.amp.mode
  );
}

export function isAudioSpecChanged(prev: TonePresetSpec, next: TonePresetSpec): boolean {
  return (
    prev.category !== next.category ||
    JSON.stringify(prev.source) !== JSON.stringify(next.source) ||
    JSON.stringify(prev.performance) !== JSON.stringify(next.performance) ||
    JSON.stringify(prev.dsp) !== JSON.stringify(next.dsp)
  );
}

export function isPresetDirty(baseline: TonePresetSpec, draft: TonePresetSpec): boolean {
  return JSON.stringify(baseline) !== JSON.stringify(draft);
}

export function sanitizePresetTitle(raw: string, fallback = "我的自定义音色"): string {
  const cleaned = raw.replace(/[\r\n\t]/g, " ").trim().slice(0, 60);
  return cleaned || fallback;
}

/**
 * Binds a newly imported SF2 / IR / NAM asset onto the user's current tuning draft while
 * preserving every unsaved EQ, amp, modulation, reverb, and performance tweak (T02).
 */
export function applyImportedAssetToDraft(
  draft: TonePresetSpec,
  kind: "sf2" | "ir" | "nam",
  meta: ToneAssetMeta,
  programs?: Sf2PresetInfo[],
): TonePresetSpec {
  const next = clonePreset(draft);
  if (kind === "sf2") {
    next.source.kind = "external";
    next.source.assetId = meta.id;
    next.source.assetSha256 = meta.sha256;
    if (programs && programs.length > 0) {
      const chosen =
        programs.find((p) => p.recommendedCategory === next.category && !p.silent) ??
        programs.find((p) => !p.silent) ??
        programs[0];
      next.source.bank = chosen.bank;
      next.source.program = chosen.program;
    }
    return next;
  }
  if (kind === "ir") {
    next.dsp.legacyClassic = false;
    next.dsp.cabinetIr.assetId = meta.id;
    next.dsp.cabinetIr.mix = Math.max(next.dsp.cabinetIr.mix, 0.75);
    return next;
  }
  next.dsp.legacyClassic = false;
  next.dsp.amp.mode = "nam";
  next.dsp.amp.namAssetId = meta.id;
  return next;
}

/**
 * Prepares a draft preset for saving (P1-4): built-in presets, explicit "save as new",
 * and Settings quick-slot presets (`usr-slot-*`) always clear `id` so the backend creates
 * an independent user preset that subsequent quick-slot replace/reset can never touch.
 */
export function preparePresetForSave(
  currentDraft: TonePresetSpec,
  asNew: boolean,
  baselineName?: string,
): TonePresetSpec {
  const toSave = clonePreset(currentDraft);
  const cleanedName = sanitizePresetTitle(currentDraft.name, "我的自定义音色");
  const isQuickSlot = toSave.id.startsWith("usr-slot-");
  const forking = asNew || toSave.builtin || isQuickSlot;
  if (forking) {
    toSave.id = "";
    toSave.builtin = false;
    if (isQuickSlot && toSave.author === "快捷音色槽") toSave.author = "用户自定义";
    const userRenamed =
      baselineName !== undefined &&
      cleanedName !== sanitizePresetTitle(baselineName, cleanedName);
    const needsCopySuffix =
      !userRenamed && (asNew || currentDraft.builtin) && !cleanedName.endsWith("副本");
    toSave.name = sanitizePresetTitle(
      needsCopySuffix ? `${cleanedName} 副本` : cleanedName,
      "我的自定义音色",
    );
  } else {
    toSave.name = cleanedName;
  }
  return toSave;
}

/**
 * After inspecting an external SF2's Bank/Program table, returns a valid fallback `(bank, program)`
 * if the draft's current `(bank, program)` is missing from the SoundFont, or `null` if valid (D1).
 */
export function resolveProgramAfterSf2Inspect(
  draft: TonePresetSpec,
  programs: Sf2PresetInfo[],
): { bank: number; program: number } | null {
  if (programs.length === 0) return null;
  if (programs.some((p) => p.bank === draft.source.bank && p.program === draft.source.program)) {
    return null;
  }
  const chosen =
    programs.find((p) => p.recommendedCategory === draft.category && !p.silent) ??
    programs.find((p) => !p.silent) ??
    programs[0];
  return { bank: chosen.bank, program: chosen.program };
}

/** Clears references to a deleted asset from an active draft without discarding unrelated edits. */
export function rebindDraftForDeletedAsset(draft: TonePresetSpec, assetId: string): TonePresetSpec {
  const next = clonePreset(draft);
  if (next.source.assetId === assetId) {
    next.source.kind = "builtin";
    next.source.assetId =
      next.category === "nylon"
        ? "builtin:nylon"
        : next.category === "electric" || next.category === "overdrive"
          ? "builtin:electric"
          : "builtin:steel";
    next.source.assetSha256 = null;
    next.source.bank = 0;
    next.source.program = next.category === "nylon" ? 24 : next.category === "steel" ? 25 : 0;
  }
  if (next.dsp.cabinetIr.assetId === assetId) {
    next.dsp.cabinetIr.assetId = null;
  }
  if (next.dsp.amp.namAssetId === assetId) {
    next.dsp.amp.namAssetId = null;
    if (next.dsp.amp.mode === "nam") next.dsp.amp.mode = "edge";
  }
  return next;
}

export interface TonePackSavePorts {
  desktopDialog: boolean;
  androidPractice: boolean;
  chooseSaveDestination: (options: {
    defaultPath: string;
    filters: { name: string; extensions: string[] }[];
  }) => Promise<string | null>;
  exportPackToPath: (presetId: string, includeAssets: boolean, path: string, draft: TonePresetSpec) => Promise<number>;
  exportPackBytes: (presetId: string, includeAssets: boolean, draft: TonePresetSpec) => Promise<ArrayBuffer>;
  writeFile: (path: string, bytes: Uint8Array) => Promise<void>;
  browserDownload?: (filename: string, bytes: ArrayBuffer) => void;
  message: (text: string, isError?: boolean) => void;
}

/**
 * Unified cross-platform `.xianpu-tone.zip` save helper (P2-3):
 * - Desktop: native save dialog + Rust direct path write.
 * - Android: native ACTION_CREATE_DOCUMENT picker + plugin-fs content stream write; never reports
 *   success on cancel or before `writeFile` resolves.
 */
export async function saveTonePackWithPorts(
  draft: TonePresetSpec,
  includeAssets: boolean,
  ports: TonePackSavePorts,
): Promise<boolean> {
  const defaultFile = `${sanitizePresetTitle(draft.name, "tone")}.xianpu-tone.zip`;
  if (ports.desktopDialog || ports.androidPractice) {
    const target = await ports.chooseSaveDestination({
      defaultPath: defaultFile,
      filters: [{ name: "弦笺完整音色包", extensions: ["zip"] }],
    });
    if (typeof target !== "string") return false;
    if (ports.androidPractice) {
      const buf = await ports.exportPackBytes(draft.id, includeAssets, draft);
      const bytes = new Uint8Array(buf);
      await ports.writeFile(target, bytes);
      ports.message(`已保存音色包（${(bytes.byteLength / 1024).toFixed(1)} KiB）。`);
      return true;
    }
    const size = await ports.exportPackToPath(draft.id, includeAssets, target, draft);
    ports.message(`已导出音色包（${(size / 1024).toFixed(1)} KiB）。`);
    return true;
  }
  const buf = await ports.exportPackBytes(draft.id, includeAssets, draft);
  ports.browserDownload?.(defaultFile, buf);
  ports.message("已触发浏览器下载 .xianpu-tone.zip 音色包，请在下载记录中确认保存结果。");
  return true;
}
