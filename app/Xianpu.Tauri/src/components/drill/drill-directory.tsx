import { Check, ChevronDown, Flame, ListMusic, Play, Search, Sparkles, Upload, X } from "lucide-react";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FilePickerButton } from "@/components/ui/file-picker-button";
import { Input } from "@/components/ui/input";
import { StudioSelect } from "@/components/studio-select";
import {
  DRILL_GROUPS,
  DRILL_WORKOUT_PLANS,
  TOTAL_DRILL_LICKS,
  drillPresets,
  filterDrillCatalog,
  formatPracticeDuration,
  isLickPreset,
  type DrillPartProgressSummary,
  type DrillPreset,
  type WorkoutState,
} from "@/features/theory";
import { AndroidDisclosure } from "@/platform/android-disclosure";

function DrillDirectoryDisclosure({ compact, group, label, hint, forceOpen, children }: {
  compact: boolean; group?: boolean; label: string; hint: string; forceOpen?: boolean; children: ReactNode;
}) {
  if (!compact) return group ? <div>{children}</div> : <>{children}</>;
  return <AndroidDisclosure compact label={label} hint={hint} forceOpen={forceOpen}>{children}</AndroidDisclosure>;
}

export interface DrillDirectoryProps {
  libraryId: string;
  mobileLearning: boolean;
  narrowDesktop: boolean;
  activePresetId: string;
  running: boolean;
  workout: WorkoutState | null;
  stats: {
    streak: number;
    todaySessions: number;
    todayStamps: number;
    todaySeconds: number;
    bestBpm: number;
    legacyTodayMinutes: number;
    legacyTodayDrills: number;
  };
  partMetaByGroup: Map<string, DrillPartProgressSummary>;
  practicedIds: Set<string>;
  planOpen: boolean;
  onTogglePlanOpen: () => void;
  planIndex: number;
  onSelectPlanIndex: (index: number) => void;
  onLaunchPlan: () => void;
  onJumpToStationPreset: (entry: DrillPreset) => void;
  drillSearch: string;
  onSearchChange: (value: string) => void;
  drillGroupFilter: string;
  onGroupFilterChange: (value: string) => void;
  onlyLicks: boolean;
  onToggleOnlyLicks: () => void;
  onResetFilters: () => void;
  legacyImporting: boolean;
  onImportOldLog: (file: File) => void;
  onCloseNarrowDirectory: () => void;
  onSelectPreset: (entry: DrillPreset) => void;
}

export function DrillDirectory({
  libraryId, mobileLearning, narrowDesktop, activePresetId, running, workout, stats,
  partMetaByGroup, practicedIds, planOpen, onTogglePlanOpen, planIndex, onSelectPlanIndex,
  onLaunchPlan, onJumpToStationPreset, drillSearch, onSearchChange, drillGroupFilter,
  onGroupFilterChange, onlyLicks, onToggleOnlyLicks, onResetFilters, legacyImporting,
  onImportOldLog, onCloseNarrowDirectory, onSelectPreset,
}: DrillDirectoryProps) {
  const directoryRef = useRef<HTMLDivElement>(null);
  const activePresetRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const directory = directoryRef.current;
    const activePreset = activePresetRef.current;
    if (mobileLearning || !directory || !activePreset) return;
    const viewport = directory.getBoundingClientRect();
    const row = activePreset.getBoundingClientRect();
    if (row.top < viewport.top) directory.scrollTop += row.top - viewport.top;
    else if (row.bottom > viewport.bottom) directory.scrollTop += row.bottom - viewport.bottom;
  }, [activePresetId, mobileLearning]);

  const plan = DRILL_WORKOUT_PLANS[planIndex];
  const { entries: filteredEntries, visibleGroups } = filterDrillCatalog(
    drillPresets, drillSearch, drillGroupFilter, onlyLicks,
  );

  return (
    <Card className="daily-gym-library flex flex-col overflow-hidden p-0" id={libraryId}>
      <DrillDirectoryDisclosure compact={mobileLearning} label="浏览练习目录" hint={drillPresets.length + " 项"} forceOpen={mobileLearning && !!workout}>
        <div className="daily-gym-directory-heading">
          <strong>练习目录 <span>{drillPresets.length}</span></strong>
          <div className="flex items-center gap-1">
            <FilePickerButton
              variant="outline" size="xs" className="h-7 rounded-md px-2 text-xs"
              accept=".db,.sqlite,.sqlite3,.json" disabled={legacyImporting}
              title="导入旧版练功历史" aria-label="导入旧版练功历史"
              onChange={(event) => {
                const file = event.currentTarget.files?.item(0);
                event.currentTarget.value = "";
                if (file) onImportOldLog(file);
              }}
            >
              <Upload className="size-3.5" aria-hidden="true" />
              <span>{legacyImporting ? "读取中…" : "导入历史"}</span>
            </FilePickerButton>
            {narrowDesktop && (
              <Button type="button" size="icon-xs" variant="ghost" className="h-7 w-7" aria-label="收起练习目录" onClick={onCloseNarrowDirectory}>
                <X className="size-3.5" aria-hidden="true" />
              </Button>
            )}
          </div>
        </div>
        <div className="border-b border-border bg-accent/65 px-3.5 py-3 text-xs">
          <div className="flex items-center gap-1.5 font-semibold text-accent-foreground">
            <Flame className="size-3.5 text-[var(--brand-ink)]" aria-hidden="true" />
            <span>连续 {stats.streak} 天 · 今日 {stats.todaySessions} 次 · 打卡 {stats.todayStamps} 次</span>
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            今日累计 <strong className="font-semibold text-foreground">{formatPracticeDuration(stats.todaySeconds)}</strong>
            {stats.bestBpm > 0 ? <> · 本课最高 <strong className="font-semibold text-[var(--brand-ink)]">{stats.bestBpm} BPM</strong></> : ""}
          </div>
          {(stats.legacyTodayMinutes > 0 || stats.legacyTodayDrills > 0) && (
            <div className="mt-1 text-[11.5px] text-muted-foreground">
              今日旧版记录：{stats.legacyTodayMinutes} 分钟 · {stats.legacyTodayDrills} 项
            </div>
          )}
        </div>
        <div className="daily-plan">
          <button type="button" className="daily-plan-toggle" aria-expanded={planOpen} onClick={onTogglePlanOpen}>
            <ListMusic size={15} />每日练琴日课
            <span className="ml-auto truncate font-normal text-muted-foreground">{plan.title}</span>
            <ChevronDown size={14} />
          </button>
          {planOpen && (
            <div className="pb-3">
              <div className="daily-gym-plan-select flex items-center gap-1.5">
                <StudioSelect label="每日练琴日课" value={planIndex} disabled={!!workout} className="daily-gym-plan-trigger"
                  onChange={(value) => onSelectPlanIndex(Number(value))} options={DRILL_WORKOUT_PLANS.map((item, index) => [index, item.title])} />
                <Button type="button" size="sm" variant="outline" className="h-[31px] rounded-lg px-2.5 text-xs font-semibold" disabled={!!workout} onClick={onLaunchPlan}>
                  <Play size={13} />开练
                </Button>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {plan.stations.map(([presetId, duration], index) => {
                  const entry = drillPresets.find((item) => item.id === presetId);
                  return (
                    <Button key={presetId} type="button" size="xs" variant="outline"
                      className="h-6.5 rounded-md px-2 text-[11.5px]" title={entry?.title} disabled={!entry}
                      onClick={() => { if (entry) onJumpToStationPreset(entry); }}>
                      {index + 1} · {duration % 60 === 0 ? `${duration / 60}m` : `${Math.floor(duration / 60)}m${duration % 60}s`}
                    </Button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
        <div className="grid gap-1.5 border-b border-border bg-secondary/35 px-3 py-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2 size-3.5 text-muted-foreground" aria-hidden="true" />
            <Input type="search" aria-label="搜索练习目录" placeholder={`搜索 ${drillPresets.length} 项练习…`}
              className="h-7.5 pl-7.5 pr-7 text-xs" value={drillSearch} onChange={(event) => onSearchChange(event.target.value)} />
            {drillSearch && (
              <button type="button" aria-label="清空练习搜索" onClick={() => onSearchChange("")}
                className="absolute right-1.5 top-1.5 inline-flex size-4.5 items-center justify-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground">
                <X className="size-3" aria-hidden="true" />
              </button>
            )}
          </div>
          <div className="flex min-w-0 items-center gap-1">
            <StudioSelect label="按练习分组筛选" className="min-w-0 flex-1 overflow-hidden px-2 text-[11.5px]" value={drillGroupFilter}
              options={[["", `全部分组 (${drillPresets.length})`], ...DRILL_GROUPS.map((g) => [g, `${g} (${drillPresets.filter((entry) => entry.group === g).length})`] as const)]}
              onChange={onGroupFilterChange} />
            <Button type="button" size="xs" variant={onlyLicks ? "secondary" : "outline"} aria-pressed={onlyLicks}
              className="h-7 shrink-0 gap-1 px-1.5 text-[11px]" title={`只看全部 ${TOTAL_DRILL_LICKS} 首单元结业实战小乐句`} onClick={onToggleOnlyLicks}>
              <Sparkles className="size-3" aria-hidden="true" />乐句 {TOTAL_DRILL_LICKS}
            </Button>
            {(drillSearch.trim() || drillGroupFilter || onlyLicks) && (
              <Button type="button" size="xs" variant="ghost" className="h-7 shrink-0 px-1.5 text-[11px]" onClick={onResetFilters}>重置</Button>
            )}
          </div>
        </div>
        <div ref={directoryRef} className="min-h-0 min-w-0 flex-1 space-y-3.5 overflow-x-hidden overflow-y-auto p-3" aria-label="练习目录">
          {!visibleGroups.length ? (
            <div className="grid justify-items-center gap-2 rounded-xl border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
              <span>没有匹配的练习条目</span>
              <Button type="button" size="xs" variant="outline" onClick={onResetFilters}>清除筛选</Button>
            </div>
          ) : visibleGroups.map((group) => {
            const items = filteredEntries.filter((entry) => entry.group === group);
            const meta = partMetaByGroup.get(group);
            const progressHint = meta ? (meta.completed ? "★ 通关" : `${meta.doneDrills}/${meta.drills.length}`) : String(items.length);
            return (
              <DrillDirectoryDisclosure key={group} compact={mobileLearning} group label={group} hint={progressHint}>
                <div hidden={mobileLearning} className="flex items-center justify-between gap-2 px-2 pb-1.5 text-[11.5px] font-semibold tracking-wide text-muted-foreground">
                  <span className="truncate">{group}</span>
                  {meta && (
                    <span
                      className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10.5px] font-semibold tabular-nums ${
                        meta.completed ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                          : meta.doneDrills > 0 || meta.lickDone ? "bg-accent text-accent-foreground" : "bg-secondary text-muted-foreground"
                      }`}
                      title={meta.completed ? "本单元基本功与实战乐句均已练习" : `基本功已练 ${meta.doneDrills}/${meta.drills.length}${meta.lickDone ? " · 乐句已挑战" : ""}`}
                    >
                      {meta.completed ? "★ 通关" : `${meta.doneDrills}/${meta.drills.length}`}
                    </span>
                  )}
                </div>
                <div className="grid gap-1">
                  {items.map((entry, itemIndex) => {
                    const active = entry.id === activePresetId;
                    const entryIsLick = isLickPreset(entry);
                    const practiced = practicedIds.has(entry.id.toLowerCase());
                    const idx = drillPresets.indexOf(entry) + 1;
                    const prevIsDrill = itemIndex > 0 && !isLickPreset(items[itemIndex - 1]);
                    return (
                      <button key={entry.id} type="button" disabled={running || !!workout}
                        ref={active ? activePresetRef : undefined} aria-current={active ? "true" : undefined} title={entry.title}
                        onClick={() => onSelectPreset(entry)}
                        className={`flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-xl px-2.5 py-2 text-left text-[13px] outline-none transition focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 ${
                          entryIsLick && prevIsDrill ? "mt-1 border-t border-dashed border-border/90 pt-2.5" : ""
                        } ${
                          active
                            ? entryIsLick ? "bg-amber-500/14 font-semibold text-foreground shadow-2xs ring-1 ring-amber-500/45"
                              : "bg-accent font-semibold text-accent-foreground shadow-2xs ring-1 ring-[var(--tint-border)]"
                            : entryIsLick ? "bg-amber-500/[0.06] text-foreground hover:bg-amber-500/12" : "text-foreground/85 hover:bg-secondary"
                        }`}>
                        {entryIsLick ? (
                          <span className={`inline-flex h-5.5 shrink-0 items-center gap-0.5 rounded-md px-1.5 text-[10.5px] font-bold ${
                            active ? "bg-amber-600 text-white" : "bg-amber-500/18 text-amber-800 dark:text-amber-300"
                          }`}>
                            <Sparkles className="size-2.5" aria-hidden="true" />乐句
                          </span>
                        ) : (
                          <span className={`inline-flex h-5.5 w-6 shrink-0 items-center justify-center rounded-md text-[11px] font-semibold tabular-nums ${
                            active ? "bg-primary text-primary-foreground" : "bg-secondary text-muted-foreground"
                          }`}>
                            {String(idx).padStart(2, "0")}
                          </span>
                        )}
                        <span className="min-w-0 flex-1 truncate">{entryIsLick ? entry.title.replace(/^实战乐句\s*·\s*/, "") : entry.title}</span>
                        {practiced && (
                          <Check className={`size-3.5 shrink-0 ${entryIsLick ? "text-amber-600 dark:text-amber-400" : "text-[var(--brand-ink)]"}`} aria-label="已练习" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </DrillDirectoryDisclosure>
            );
          })}
        </div>
      </DrillDirectoryDisclosure>
    </Card>
  );
}
