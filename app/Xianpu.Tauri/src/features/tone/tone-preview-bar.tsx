import { Pause, Play, RotateCw, Square } from "lucide-react";
import type { AbMode, ToneStudioStartRequest } from "@/api/tone-types";
import { Button } from "@/components/ui/button";

export type PreviewTemplate = ToneStudioStartRequest["template"];

const TEMPLATES: { id: PreviewTemplate; label: string }[] = [
  { id: "arpeggio", label: "分解指弹" },
  { id: "strum", label: "扫弦节奏" },
  { id: "alternate", label: "单音连拨" },
  { id: "mute_bend", label: "闷音推弦" },
];

const AB_OPTIONS: { id: AbMode; label: string }[] = [
  { id: "baseline_a", label: "A 原始音色" },
  { id: "draft_b", label: "B 当前调节" },
  { id: "dry_bypass", label: "纯干声" },
];

export interface TonePreviewBarProps {
  hasScoreTab: boolean;
  tabSections?: { index: number; label: string }[];
  sectionIndex?: number;
  onSectionChange?: (index: number) => void;
  scoreBarCount: number;
  loopStartBar: number;
  loopEndBar: number;
  onLoopRangeChange: (start: number, end: number) => void;
  template: PreviewTemplate;
  onTemplateChange: (next: PreviewTemplate) => void;
  abMode: AbMode;
  onAbModeChange: (next: AbMode) => void;
  playing: boolean;
  paused: boolean;
  loading: boolean;
  isDirty?: boolean;
  error?: string | null;
  onPlayToggle: () => void;
  onStop: () => void;
  onRetry?: () => void;
}

export function TonePreviewBar({
  hasScoreTab,
  tabSections,
  sectionIndex = 0,
  onSectionChange,
  scoreBarCount,
  loopStartBar,
  loopEndBar,
  onLoopRangeChange,
  template,
  onTemplateChange,
  abMode,
  onAbModeChange,
  playing,
  paused,
  loading,
  isDirty = false,
  error,
  onPlayToggle,
  onStop,
  onRetry,
}: TonePreviewBarProps) {
  return (
    <div className="grid gap-2.5 rounded-xl border border-border/80 bg-secondary/45 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="default" disabled={loading} onClick={onPlayToggle}>
          {playing && !paused ? <Pause className="size-3.5" aria-hidden="true" /> : <Play className="size-3.5" aria-hidden="true" />}
          {playing ? (paused ? "继续循环" : "暂停") : "循环试听"}
        </Button>
        {playing && (
          <Button type="button" size="sm" variant="outline" onClick={onStop} aria-label="停止试听">
            <Square className="size-3" aria-hidden="true" />停止
          </Button>
        )}
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="试听乐句">
          {hasScoreTab && (
            <Button
              type="button"
              size="xs"
              variant={template === "score" ? "secondary" : "ghost"}
              className="h-7 rounded-lg px-2 text-xs"
              onClick={() => onTemplateChange("score")}
            >
              当前谱段
            </Button>
          )}
          {TEMPLATES.map((item) => (
            <Button
              key={item.id}
              type="button"
              size="xs"
              variant={template === item.id ? "secondary" : "ghost"}
              className="h-7 rounded-lg px-2 text-xs"
              onClick={() => onTemplateChange(item.id)}
            >
              {item.label}
            </Button>
          ))}
        </div>
      </div>

      {hasScoreTab && template === "score" && scoreBarCount > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {tabSections && tabSections.length > 1 && onSectionChange && (
            <select
              aria-label="试听六线谱段落"
              value={sectionIndex}
              onChange={(e) => onSectionChange(Number(e.target.value))}
              className="h-7 max-w-[140px] rounded-md border border-border bg-card px-2 text-xs text-foreground"
            >
              {tabSections.map((sec) => (
                <option key={sec.index} value={sec.index}>{sec.label}</option>
              ))}
            </select>
          )}
          <span>循环小节范围（1–4 小节）</span>
          <label className="inline-flex items-center gap-1">
            第
            <input
              type="number"
              min={1}
              max={scoreBarCount}
              value={loopStartBar + 1}
              onChange={(e) => {
                const raw = Number(e.target.value);
                if (!Number.isFinite(raw)) return;
                const start = Math.max(0, Math.min(scoreBarCount - 1, Math.trunc(raw) - 1));
                const end = Math.max(start, Math.min(scoreBarCount - 1, Math.min(loopEndBar, start + 3)));
                onLoopRangeChange(start, end);
              }}
              className="h-7 w-14 rounded-md border border-border bg-card px-2 text-center font-mono text-foreground"
            />
          </label>
          <span>至</span>
          <label className="inline-flex items-center gap-1">
            第
            <input
              type="number"
              min={loopStartBar + 1}
              max={Math.min(scoreBarCount, loopStartBar + 4)}
              value={loopEndBar + 1}
              onChange={(e) => {
                const raw = Number(e.target.value);
                if (!Number.isFinite(raw)) return;
                const end = Math.max(
                  loopStartBar,
                  Math.min(scoreBarCount - 1, Math.min(loopStartBar + 3, Math.trunc(raw) - 1)),
                );
                onLoopRangeChange(loopStartBar, end);
              }}
              className="h-7 w-14 rounded-md border border-border bg-card px-2 text-center font-mono text-foreground"
            />
            小节
          </label>
        </div>
      )}

      {error && !loading && !playing && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
          <span className="truncate">试听加载失败：{error}</span>
          {onRetry && (
            <Button type="button" size="xs" variant="outline" onClick={onRetry} className="h-6 shrink-0 px-2 text-xs">
              <RotateCw className="size-3" aria-hidden="true" />重试
            </Button>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2">
        <div className="inline-flex rounded-lg border border-border bg-card p-0.5" role="radiogroup" aria-label="等响 A/B 对比">
          {AB_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={abMode === opt.id}
              onClick={() => onAbModeChange(opt.id)}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                abMode === opt.id
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <span className="text-[11px] text-muted-foreground">
          {!playing && !loading
            ? "点 A/B/纯干声或「循环试听」开始独立对比"
            : !isDirty
              ? "当前与原预设一致，拖旋钮后再切 A/B 对比"
              : "已自动 K 加权等响匹配 · 拖旋钮实时生效"}
        </span>
      </div>
    </div>
  );
}
