import { FolderOpen } from "lucide-react";
import type { Sf2PresetInfo, ToneAssetMeta, TonePresetSpec } from "@/api/tone-types";
import { Button } from "@/components/ui/button";

export function ToneSourceTab({
  draft,
  sf2Assets,
  sf2Programs,
  inspectingSf2,
  readOnly,
  onSelectAsset,
  onSelectProgram,
  onInspectSourceSf2,
  onImportSf2,
}: {
  draft: TonePresetSpec;
  sf2Assets: ToneAssetMeta[];
  sf2Programs: Sf2PresetInfo[];
  inspectingSf2: boolean;
  readOnly: boolean;
  onSelectAsset: (assetId: string, sha256: string | null) => void;
  onSelectProgram: (bank: number, program: number) => void;
  onInspectSourceSf2: (assetId: string, autoAlign?: boolean) => void;
  onImportSf2: () => void;
}) {
  return (
    <div className="grid gap-2.5 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="选择底层采样音源"
          className="h-8 flex-1 rounded-lg border border-border bg-secondary/40 px-2 text-xs text-foreground"
          value={draft.source.assetId}
          onChange={(e) => {
            const nextId = e.target.value;
            const asset = sf2Assets.find((a) => a.id === nextId);
            onSelectAsset(nextId, asset?.sha256 ?? null);
            onInspectSourceSf2(nextId, !nextId.startsWith("builtin:"));
          }}
        >
          <optgroup label="内置吉他音源">
            <option value="builtin:steel">内置 Martin 钢弦木吉他（91 采样）</option>
            <option value="builtin:nylon">内置古典尼龙吉他</option>
            <option value="builtin:electric">内置电吉他清音</option>
          </optgroup>
          {sf2Assets.length > 0 && (
            <optgroup label="已导入外挂 .sf2 音源">
              {sf2Assets.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.summary})</option>)}
            </optgroup>
          )}
        </select>
        <Button type="button" size="xs" variant="outline" disabled={readOnly} onClick={onImportSf2}>
          <FolderOpen className="size-3" aria-hidden="true" />导入 .sf2
        </Button>
      </div>

      <div className="max-h-44 overflow-y-auto rounded-lg border border-border/70 bg-secondary/25">
        {inspectingSf2 ? (
          <div className="p-3 text-center text-muted-foreground">正在体检 SoundFont 预设列表…</div>
        ) : sf2Programs.length === 0 ? (
          <div className="p-3 text-center text-muted-foreground">
            <Button type="button" size="xs" variant="ghost" onClick={() => onInspectSourceSf2(draft.source.assetId)}>
              扫描该音源内的 Bank / Program 列表
            </Button>
          </div>
        ) : (
          sf2Programs.map((p) => {
            const active = p.bank === draft.source.bank && p.program === draft.source.program;
            return (
              <button
                key={`${p.bank}:${p.program}`}
                type="button"
                onClick={() => onSelectProgram(p.bank, p.program)}
                className={`flex w-full items-center justify-between gap-2 border-b border-border/40 px-2.5 py-1.5 text-left last:border-b-0 ${
                  active ? "bg-primary/12 text-foreground" : "hover:bg-secondary/60 text-muted-foreground"
                }`}
              >
                <div className="min-w-0">
                  <div className="truncate font-medium text-foreground">
                    [{p.bank}:{p.program}] {p.name}
                  </div>
                  <div className="text-[10.5px] text-muted-foreground">
                    音域 MIDI {p.minKey}–{p.maxKey} · {p.velocityLayers} 力度层
                    {p.silent && <span className="ml-1.5 text-destructive">· 警告：无声</span>}
                    {!p.silent && p.missingGuitarNotes > 0 && (
                      <span className="ml-1.5 text-amber-600 dark:text-amber-400">· 缺 {p.missingGuitarNotes} 个常用吉他音</span>
                    )}
                  </div>
                </div>
                {p.recommendedCategory && (
                  <span className="shrink-0 rounded-full bg-accent px-2 py-0.5 text-[10px] text-accent-foreground">推荐</span>
                )}
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
