import { confirm, open } from "@tauri-apps/plugin-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import { useRef, type RefObject } from "react";
import {
  deleteToneAsset,
  exportTonePackBytes,
  exportTonePackToPath,
  exportToneRecipe,
  importIrPath,
  importIrUpload,
  importNamPath,
  importNamUpload,
  importSf2Path,
  importSf2Upload,
  importTonePackPath,
  importTonePackUpload,
} from "@/api/tone-commands";
import type { Sf2PresetInfo, ToneCatalog, TonePresetSpec } from "@/api/tone-types";
import { clearGuitarSampleCache } from "@/guitar-sample-bank";
import { usePlatform } from "@/platform";
import { chooseSaveDestination } from "@/platform/file-dialog";
import {
  applyImportedAssetToDraft,
  rebindDraftForDeletedAsset,
  saveTonePackWithPorts,
} from "@/services/tone-service";
import type { Message } from "@/session";

export type ToneImportKind = "sf2" | "ir" | "nam" | "pack";

interface ToneIoContext {
  draftRef: RefObject<TonePresetSpec | null>;
  setBusy: (value: boolean) => void;
  setSf2Programs: (programs: Sf2PresetInfo[], assetId: string | null) => void;
  handleDraftChange: (next: TonePresetSpec) => void;
  rebindBaselineForDeletedAsset: (assetId: string) => void;
  refreshCatalogOnly: () => Promise<ToneCatalog | null>;
  loadCatalogAndSelect: (preferId?: string, syncPreview?: boolean, fallbackCategory?: string) => Promise<void>;
  message: Message;
}

const MAX_UPLOAD_BYTES: Record<ToneImportKind, { limit: number; label: string }> = {
  sf2: { limit: 64 * 1024 * 1024, label: "64 MiB" },
  ir: { limit: 16 * 1024 * 1024, label: "16 MiB" },
  nam: { limit: 4 * 1024 * 1024, label: "4 MiB" },
  pack: { limit: 68 * 1024 * 1024, label: "68 MiB" },
};

const DIALOG_FILTERS: Record<ToneImportKind, { name: string; extensions: string[] }[]> = {
  sf2: [{ name: "SoundFont 2", extensions: ["sf2"] }],
  ir: [{ name: "Impulse Response WAV", extensions: ["wav"] }],
  nam: [{ name: "Neural Amp Modeler", extensions: ["nam"] }],
  pack: [{ name: "弦笺音色配方/音色包", extensions: ["zip", "json"] }],
};

async function bindImportedAsset(
  kind: "sf2" | "ir" | "nam",
  meta: { id: string; name: string; sha256: string; bytes: number; createdAt: number; summary: string; kind: "sf2" | "ir" | "nam" },
  programs: Sf2PresetInfo[] | undefined,
  ctx: ToneIoContext,
) {
  if (programs) ctx.setSf2Programs(programs, meta.id);
  const currentDraft = ctx.draftRef.current;
  if (currentDraft) {
    ctx.handleDraftChange(applyImportedAssetToDraft(currentDraft, kind, meta, programs));
  }
  await ctx.refreshCatalogOnly();
}

async function importFromDesktopPath(kind: ToneImportKind, picked: string, ctx: ToneIoContext) {
  if (kind === "sf2") {
    const [meta, programs] = await importSf2Path(picked);
    await bindImportedAsset("sf2", meta, programs, ctx);
    ctx.message(`已导入 SF2 音源「${meta.name}」（共 ${programs.length} 个预设）。`);
    return;
  }
  if (kind === "ir") {
    const meta = await importIrPath(picked);
    await bindImportedAsset("ir", meta, undefined, ctx);
    ctx.message(`已导入箱体/琴体 IR「${meta.name}」（${meta.summary}）。`);
    return;
  }
  if (kind === "nam") {
    const meta = await importNamPath(picked);
    await bindImportedAsset("nam", meta, undefined, ctx);
    ctx.message(`已导入 NAM 音箱模型「${meta.name}」（${meta.summary}）。`);
    return;
  }
  const outcome = await importTonePackPath(picked);
  clearGuitarSampleCache();
  await ctx.loadCatalogAndSelect(outcome.preset.id, true);
  ctx.message(
    outcome.warnings.length
      ? `已导入音色「${outcome.preset.name}」：${outcome.warnings.join(" ")}`
      : `已导入音色「${outcome.preset.name}」。`,
  );
}

async function importFromUploadedFile(
  kind: ToneImportKind,
  file: File,
  androidPractice: boolean,
  ctx: ToneIoContext,
) {
  const { limit, label } = MAX_UPLOAD_BYTES[kind];
  if (file.size === 0 || file.size > limit) {
    throw new Error(`文件为空或超过 ${label} 上限，已取消导入。`);
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (kind === "sf2") {
    const [meta, programs] = await importSf2Upload(file.name, bytes, androidPractice);
    await bindImportedAsset("sf2", meta, programs, ctx);
    ctx.message(`已导入 SF2 音源「${meta.name}」（共 ${programs.length} 个预设）。`);
  } else if (kind === "ir") {
    const meta = await importIrUpload(file.name, bytes, androidPractice);
    await bindImportedAsset("ir", meta, undefined, ctx);
    ctx.message(`已导入 IR「${meta.name}」。`);
  } else if (kind === "nam") {
    const meta = await importNamUpload(file.name, bytes, androidPractice);
    await bindImportedAsset("nam", meta, undefined, ctx);
    ctx.message(`已导入 NAM 模型「${meta.name}」。`);
  } else {
    const outcome = await importTonePackUpload(file.name, bytes, androidPractice);
    clearGuitarSampleCache();
    await ctx.loadCatalogAndSelect(outcome.preset.id, true);
    ctx.message(
      outcome.warnings.length
        ? `已导入音色「${outcome.preset.name}」：${outcome.warnings.join(" ")}`
        : `已导入音色「${outcome.preset.name}」。`,
    );
  }
}

async function exportPackFile(
  draft: TonePresetSpec,
  includeAssets: boolean,
  desktopDialog: boolean,
  androidPractice: boolean,
  message: Message,
) {
  await saveTonePackWithPorts(draft, includeAssets, {
    desktopDialog,
    androidPractice,
    chooseSaveDestination,
    exportPackToPath: exportTonePackToPath,
    exportPackBytes: exportTonePackBytes,
    writeFile,
    browserDownload: (filename, buf) => {
      const blob = new Blob([buf], { type: "application/zip" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
    },
    message,
  });
}

async function deleteAssetFlow(assetId: string, ctx: ToneIoContext) {
  const first = await deleteToneAsset(assetId, false);
  if (!first.deleted && first.affectedPresets.length > 0) {
    const ok = await confirm(
      `以下预设正在引用该资产：\n${first.affectedPresets.join("、")}\n\n确定将其回退到内置音源并删除此文件吗？`,
      { title: "删除音色资产", kind: "warning" },
    );
    if (!ok) return;
    await deleteToneAsset(assetId, true);
  }
  clearGuitarSampleCache();
  ctx.rebindBaselineForDeletedAsset(assetId);
  const current = ctx.draftRef.current;
  if (current && current.id.startsWith("usr-slot-") && current.source.assetId === assetId) {
    await ctx.loadCatalogAndSelect(undefined, true, current.category);
  } else {
    if (
      current &&
      (current.source.assetId === assetId ||
        current.dsp.cabinetIr.assetId === assetId ||
        current.dsp.amp.namAssetId === assetId)
    ) {
      ctx.handleDraftChange(rebindDraftForDeletedAsset(current, assetId));
    }
    await ctx.refreshCatalogOnly();
  }
  ctx.message("已删除音色资产。");
}

export function useToneIo(ctx: ToneIoContext): {
  fileInputRef: RefObject<HTMLInputElement | null>;
  runImport: (kind: ToneImportKind) => Promise<void>;
  handleFileUpload: (file: File | undefined) => Promise<void>;
  handleExportRecipe: () => Promise<void>;
  handleExportPack: (includeAssets: boolean) => Promise<void>;
  handleDeleteAsset: (assetId: string) => Promise<void>;
} {
  const platform = usePlatform();
  const desktopDialog = (platform.windowsShell || platform.macosShell) && !platform.androidPractice;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const pendingUploadKind = useRef<ToneImportKind>("sf2");

  const withBusy = async (task: () => Promise<void>) => {
    ctx.setBusy(true);
    try { await task(); } catch (err) { ctx.message(String(err), true); } finally { ctx.setBusy(false); }
  };

  const runImport = async (kind: ToneImportKind) => {
    if (!desktopDialog) {
      pendingUploadKind.current = kind;
      if (fileInputRef.current) {
        fileInputRef.current.accept = platform.androidPractice
          ? kind === "sf2" || kind === "nam"
            ? "*/*"
            : kind === "ir"
              ? ".wav,audio/wav,audio/x-wav,*/*"
              : ".zip,.json,application/zip,application/json,*/*"
          : kind === "sf2"
            ? ".sf2"
            : kind === "ir"
              ? ".wav"
              : kind === "nam"
                ? ".nam"
                : ".zip,.json";
        fileInputRef.current.value = "";
        fileInputRef.current.click();
      }
      return;
    }
    const picked = await open({ multiple: false, filters: DIALOG_FILTERS[kind] }).catch(() => null);
    if (typeof picked === "string") await withBusy(() => importFromDesktopPath(kind, picked, ctx));
  };

  const handleFileUpload = async (file: File | undefined) => {
    if (file) await withBusy(() => importFromUploadedFile(pendingUploadKind.current, file, platform.androidPractice, ctx));
  };

  const handleExportRecipe = async () => {
    const current = ctx.draftRef.current;
    if (!current) return;
    await withBusy(async () => {
      await navigator.clipboard.writeText(await exportToneRecipe(current.id, current));
      ctx.message("已复制轻量音色配方 (.xianpu-tone.json) 到剪贴板（含当前调音参数）。");
    });
  };

  const handleExportPack = async (includeAssets: boolean) => {
    const current = ctx.draftRef.current;
    if (current) {
      await withBusy(() =>
        exportPackFile(current, includeAssets, desktopDialog, platform.androidPractice, ctx.message),
      );
    }
  };

  const handleDeleteAsset = async (assetId: string) => withBusy(() => deleteAssetFlow(assetId, ctx));

  return { fileInputRef, runImport, handleFileUpload, handleExportRecipe, handleExportPack, handleDeleteAsset };
}
