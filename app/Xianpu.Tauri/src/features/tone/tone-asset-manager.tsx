import { useState } from "react";
import { Download, FileAudio, FolderOpen, Package, Trash2, Upload } from "lucide-react";
import type { ToneAssetMeta, TonePresetSpec } from "@/api/tone-types";
import { Button } from "@/components/ui/button";
import { formatAssetSize } from "@/services/tone-service";

export interface ToneAssetManagerProps {
  assets: ToneAssetMeta[];
  activePreset: TonePresetSpec;
  isDirty?: boolean;
  readOnly: boolean;
  busy: boolean;
  onImportSf2: () => void;
  onImportIr: () => void;
  onImportNam: () => void;
  onImportPack: () => void;
  onExportRecipe: () => void;
  onExportPack: (includeExternalAssets: boolean) => void;
  onDeleteAsset: (assetId: string) => void;
}

export function ToneAssetManager({
  assets,
  activePreset,
  isDirty = false,
  readOnly,
  busy,
  onImportSf2,
  onImportIr,
  onImportNam,
  onImportPack,
  onExportRecipe,
  onExportPack,
  onDeleteAsset,
}: ToneAssetManagerProps) {
  const [includeAssets, setIncludeAssets] = useState(false);
  const totalBytes = assets.reduce((sum, a) => sum + a.bytes, 0);
  const hasExternalAsset =
    activePreset.source.kind === "external" ||
    Boolean(activePreset.dsp.cabinetIr.assetId && !activePreset.dsp.cabinetIr.assetId.startsWith("builtin:")) ||
    Boolean(activePreset.dsp.amp.namAssetId);

  return (
    <div className="grid gap-3">
      <div className="grid gap-2.5 rounded-xl border border-border/80 bg-card p-3">
        <div>
          <strong className="text-xs font-semibold text-foreground">导入外挂音色与分享包</strong>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            支持 .sf2 采样库（≤64 MiB）、.wav 箱体/琴体 IR（≤200 ms）、.nam 神经网络音箱（≤8 MiB）及 .xianpu-tone.json / .zip 音色包。
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Button type="button" size="xs" variant="outline" disabled={busy || readOnly} onClick={onImportSf2}>
            <FolderOpen className="size-3" aria-hidden="true" />导入 .sf2
          </Button>
          <Button type="button" size="xs" variant="outline" disabled={busy || readOnly} onClick={onImportIr}>
            <FileAudio className="size-3" aria-hidden="true" />导入 .wav IR
          </Button>
          <Button type="button" size="xs" variant="outline" disabled={busy || readOnly} onClick={onImportNam}>
            <FileAudio className="size-3" aria-hidden="true" />导入 .nam
          </Button>
          <Button type="button" size="xs" variant="secondary" disabled={busy || readOnly} onClick={onImportPack}>
            <Upload className="size-3" aria-hidden="true" />导入配方 / 音色包
          </Button>
        </div>
      </div>

      <div className="grid gap-2.5 rounded-xl border border-border/80 bg-card p-3">
        <div>
          <strong className="text-xs font-semibold text-foreground">导出当前预设「{activePreset.name}」</strong>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            轻量配方（.json）仅几 KB 便于聊天分享；完整音色包（.zip）可连同自有采样发往手机或另一台电脑导入。
            {isDirty ? "（将包含当前未保存的调音参数）" : ""}
          </p>
        </div>
        {hasExternalAsset && (
          <label className="flex cursor-pointer items-start gap-2 rounded-lg bg-secondary/45 p-2 text-[11px] text-muted-foreground">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={includeAssets}
              onChange={(e) => setIncludeAssets(e.target.checked)}
            />
            <span>打包时附带该预设引用的外挂 .sf2 / .wav IR / .nam 文件（请确认你拥有对应素材的分享权利）</span>
          </label>
        )}
        <div className="flex flex-wrap gap-1.5">
          <Button type="button" size="xs" variant="outline" disabled={busy} onClick={onExportRecipe}>
            <Download className="size-3" aria-hidden="true" />复制轻量配方 (.json)
          </Button>
          <Button type="button" size="xs" variant="default" disabled={busy} onClick={() => onExportPack(includeAssets)}>
            <Package className="size-3" aria-hidden="true" />导出 .xianpu-tone.zip
          </Button>
        </div>
      </div>

      <div className="grid gap-2 rounded-xl border border-border/80 bg-card p-3">
        <div className="flex items-center justify-between text-xs">
          <strong className="font-semibold text-foreground">已导入外挂资产（{assets.length}）</strong>
          <span className="font-mono text-[11px] text-muted-foreground">共 {formatAssetSize(totalBytes)} · SHA-256 去重</span>
        </div>
        {assets.length === 0 ? (
          <p className="py-3 text-center text-xs text-muted-foreground">
            暂未导入外部 .sf2 / .wav IR / .nam 资产，可点击上方按钮添加。
          </p>
        ) : (
          <div className="grid max-h-56 gap-1.5 overflow-y-auto">
            {assets.map((asset) => (
              <div key={asset.id} className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-secondary/35 px-2.5 py-2 text-xs">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="rounded bg-accent px-1.5 py-0.5 font-mono text-[10px] uppercase text-accent-foreground">
                      {asset.kind}
                    </span>
                    <span className="truncate font-medium text-foreground">{asset.name}</span>
                  </div>
                  <div className="mt-0.5 text-[11px] text-muted-foreground">
                    {formatAssetSize(asset.bytes)}{asset.summary ? ` · ${asset.summary}` : ""}
                  </div>
                </div>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  className="h-7 w-7 shrink-0 p-0 text-muted-foreground hover:text-destructive"
                  disabled={busy || readOnly}
                  aria-label={`删除资产 ${asset.name}`}
                  onClick={() => onDeleteAsset(asset.id)}
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
