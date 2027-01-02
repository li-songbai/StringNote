import { Star } from "lucide-react";
import type { TonePresetSpec } from "@/api/tone-types";
import { Button } from "@/components/ui/button";
import { categoryLabel } from "@/services/tone-service";

export type ToneFilterCategory = "all" | "fav" | "steel" | "nylon" | "electric" | "overdrive";

const FILTER_TABS: readonly [ToneFilterCategory, string][] = [
  ["all", "全部"],
  ["fav", "收藏"],
  ["steel", "木吉他"],
  ["nylon", "尼龙"],
  ["electric", "电清"],
  ["overdrive", "过载"],
];

export function TonePresetSidebar({
  filter,
  onFilterChange,
  presets,
  selectedId,
  categoryDefaults,
  onSelect,
}: {
  filter: ToneFilterCategory;
  onFilterChange: (next: ToneFilterCategory) => void;
  presets: TonePresetSpec[];
  selectedId: string;
  categoryDefaults: Record<string, string>;
  onSelect: (preset: TonePresetSpec) => void;
}) {
  return (
    <aside className="grid content-start gap-2 border-b border-border/70 pb-3">
      <div className="flex flex-wrap gap-1" role="group" aria-label="音色分类筛选">
        {FILTER_TABS.map(([id, label]) => (
          <Button
            key={id}
            type="button"
            size="xs"
            variant={filter === id ? "secondary" : "ghost"}
            className="h-6.5 rounded-lg px-2 text-xs"
            onClick={() => onFilterChange(id)}
          >
            {label}
          </Button>
        ))}
      </div>
      <div className="grid max-h-40 grid-cols-2 gap-1.5 overflow-y-auto pr-0.5">
        {presets.map((preset) => {
          const active = preset.id === selectedId;
          const isDef = categoryDefaults[preset.category] === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              onClick={() => onSelect(preset)}
              className={`flex min-w-0 items-center justify-between gap-1.5 rounded-xl border px-2.5 py-1.5 text-left transition-colors ${
                active
                  ? "border-primary/60 bg-primary/10 text-foreground"
                  : "border-border/60 bg-card hover:bg-secondary/50 text-foreground"
              }`}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1 text-xs font-semibold">
                  {preset.favorite && <Star className="size-3 shrink-0 fill-amber-400 text-amber-400" aria-hidden="true" />}
                  <span className="truncate">{preset.name}</span>
                </div>
                <div className="mt-0.5 truncate text-[10.5px] text-muted-foreground">
                  {categoryLabel(preset.category)} · {preset.builtin ? "内置" : "自定义"}
                </div>
              </div>
              {isDef && (
                <span className="shrink-0 rounded-full bg-primary/15 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                  默认
                </span>
              )}
            </button>
          );
        })}
      </div>
    </aside>
  );
}
