import { Check, Copy, RotateCcw, RotateCw, Star, Trash2 } from "lucide-react";
import type { TonePresetSpec } from "@/api/tone-types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export type ToneRightView = "tune" | "assets";

export function ToneStudioEmptyState({
  error,
  onRetry,
}: {
  error: string | null;
  onRetry: () => void;
}) {
  if (!error) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-xs text-muted-foreground">
        正在加载音色中心…
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-xs text-muted-foreground">
      <p className="max-w-xs text-destructive">加载音色目录失败：{error}</p>
      <Button type="button" size="xs" variant="outline" onClick={onRetry}>
        <RotateCw className="size-3.5" aria-hidden="true" />重试加载
      </Button>
    </div>
  );
}

export function TonePresetHeader({
  draft,
  readOnly,
  busy,
  rightView,
  assetCount,
  onNameChange,
  onToggleFavorite,
  onRightViewChange,
}: {
  draft: TonePresetSpec;
  readOnly: boolean;
  busy: boolean;
  rightView: ToneRightView;
  assetCount: number;
  onNameChange: (name: string) => void;
  onToggleFavorite: () => void;
  onRightViewChange: (view: ToneRightView) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <Input
          aria-label="预设名称"
          value={draft.name}
          disabled={readOnly}
          onChange={(e) => onNameChange(e.target.value)}
          className="h-8 max-w-xs text-sm font-semibold"
        />
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={busy || readOnly}
          aria-label={draft.favorite ? "取消收藏" : "收藏预设"}
          onClick={onToggleFavorite}
        >
          <Star className={`size-4 ${draft.favorite ? "fill-amber-400 text-amber-400" : "text-muted-foreground"}`} />
        </Button>
      </div>
      <div className="inline-flex rounded-lg border border-border bg-secondary/40 p-0.5">
        <button
          type="button"
          onClick={() => onRightViewChange("tune")}
          className={`rounded-md px-2.5 py-1 text-xs font-medium ${rightView === "tune" ? "bg-card text-foreground shadow-xs" : "text-muted-foreground"}`}
        >
          实时调音
        </button>
        <button
          type="button"
          onClick={() => onRightViewChange("assets")}
          className={`rounded-md px-2.5 py-1 text-xs font-medium ${rightView === "assets" ? "bg-card text-foreground shadow-xs" : "text-muted-foreground"}`}
        >
          外挂资产与分享 ({assetCount})
        </button>
      </div>
    </div>
  );
}

export function ToneStudioFooter({
  draft,
  dirty,
  busy,
  readOnly,
  isCatDefault,
  isActiveTone,
  onReset,
  onDelete,
  onSaveAsNew,
  onSaveAndApply,
  onApplyDefault,
}: {
  draft: TonePresetSpec;
  dirty: boolean;
  busy: boolean;
  readOnly: boolean;
  isCatDefault: boolean;
  isActiveTone: boolean;
  onReset: () => void;
  onDelete: () => void;
  onSaveAsNew: () => void;
  onSaveAndApply: () => void;
  onApplyDefault: () => void;
}) {
  const isQuickSlot = draft.id.startsWith("usr-slot-");
  const saveCreatesCopy = draft.builtin || isQuickSlot;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2.5">
      <div className="flex items-center gap-1.5">
        <Button type="button" size="xs" variant="ghost" disabled={!dirty || busy} onClick={onReset}>
          <RotateCcw className="size-3.5" aria-hidden="true" />恢复原状
        </Button>
        {!draft.builtin && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="text-destructive"
            disabled={busy || readOnly}
            onClick={onDelete}
          >
            <Trash2 className="size-3.5" aria-hidden="true" />删除预设
          </Button>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button type="button" size="xs" variant="outline" disabled={busy || readOnly} onClick={onSaveAsNew}>
          <Copy className="size-3.5" aria-hidden="true" />另存为新音色
        </Button>
        {dirty ? (
          <Button type="button" size="xs" variant="default" disabled={busy || readOnly} onClick={onSaveAndApply}>
            <Check className="size-3.5" aria-hidden="true" />
            {saveCreatesCopy ? "保存副本并应用" : "保存并应用"}
          </Button>
        ) : (
          <Button
            type="button"
            size="xs"
            variant="default"
            disabled={busy || (readOnly ? isActiveTone : isCatDefault && isActiveTone)}
            onClick={onApplyDefault}
          >
            <Check className="size-3.5" aria-hidden="true" />
            {readOnly
              ? isActiveTone
                ? "当前使用中"
                : "仅本次会话应用"
              : isCatDefault
                ? isActiveTone
                  ? "当前使用中"
                  : "应用此音色"
                : "设为默认并应用"}
          </Button>
        )}
      </div>
    </div>
  );
}
