import {
  drillBackingBars,
  drillPresets,
  drillScore,
  drillStepBeatBounds,
  isLickPreset,
  type DrillFeel,
  type DrillOptions,
  type DrillPositionBounds,
  type DrillRecipe,
  type DrillStep,
} from "@/theory-drill";
import { appendDrillSession, buildWorkbookScore } from "@/theory-drill-log";
import type { Score } from "@/score";
import type { ScaleId } from "@/theory";

export type DrillPreset = (typeof drillPresets)[number];
export type DrillBackingBar = ReturnType<typeof drillBackingBars>[number];
export type DrillSessionEvent = ReturnType<typeof appendDrillSession>[number];

export type BarRange = readonly [number, number];
export type TouchRangeState = "off" | "start" | number;
export type WorkoutState =
  | { index: number; phase: "preparing" | "playing" }
  | { index: number; phase: "rest"; deadline: number };

export interface WorkoutPlan {
  title: string;
  stations: [string, number][];
}

export const DRILL_GROUPS = [...new Set(drillPresets.map((preset) => preset.group))];
export const TOTAL_DRILL_LICKS = drillPresets.filter((entry) => isLickPreset(entry)).length;
export const DEFAULT_DRILL_OPTIONS: Required<DrillOptions> = {
  fixedWindowStartFret: 5,
  cofKeyCount: 5,
  cofBarsPerKey: 2,
};
export const DEFAULT_DRILL_RECIPE: DrillRecipe = {};
export const DRILL_WORKOUT_PLANS: WorkoutPlan[] = [
  { title: "均衡全能 + 实战收尾 15m", stations: [["u1_spider_1234", 180], ["u2_28_disp_beat", 210], ["u3_45_skip_4th_2", 210], ["p02_lick_blues_rock", 300]] },
  { title: "电吉他连奏与扫拨速弹 15m", stations: [["u7_66_legato_124", 180], ["u7_68_legato_3nps_maj", 210], ["u8_74_sweep_3str_maj", 210], ["p09_lick_neoclassical_sweep", 300]] },
  { title: "现代调式与爵士语汇 15m", stations: [["u9_78_mode_dorian", 180], ["u9_82_triad_123", 180], ["u9_84_enclosure_triad", 210], ["p11_lick_dorian_enclosure", 330]] },
  { title: "五大指型系统过遍 12m", stations: [["u2_shape_mi", 150], ["u2_shape_sol", 150], ["u2_shape_la", 150], ["u2_shape_ti", 150], ["p03_lick_caged_singing", 120]] },
  { title: "模进与跨拍律动 12m", stations: [["u1_slide_mpent", 150], ["u2_29_mdisp_cross", 180], ["u2_33_pent_seq4", 180], ["p04_lick_crossbeat_fusion", 210]] },
  { title: "顺阶琶音与五度圈 15m", stations: [["u1_3nps_major", 180], ["u4_52_triad_alt", 210], ["u5_59_cof_major", 240], ["p12_lick_modulate_251", 270]] },
  { title: "双音和声与 Neo-Soul 加花 12m", stations: [["u6_61_ds_3rd_12", 150], ["u6_63_ds_6th_13", 150], ["u6_65_ds_10th", 180], ["p08_lick_neosoul_stops", 240]] },
];

export type StationLaunchDecision =
  | { kind: "launch"; index: number; entry: DrillPreset; durationSeconds: number; workout: WorkoutState }
  | { kind: "completed"; message: string; error: false }
  | { kind: "missing"; message: string; error: true };

export function resolveStationLaunch(
  plan: WorkoutPlan,
  index: number,
  presets: readonly DrillPreset[] = drillPresets,
): StationLaunchDecision {
  const station = plan.stations[index];
  if (!station) {
    return { kind: "completed", message: `已完成「${plan.title}」全部 ${plan.stations.length} 站。`, error: false };
  }
  const entry = presets.find((item) => item.id === station[0]);
  if (!entry) {
    return { kind: "missing", message: "日课科目未找到。", error: true };
  }
  return {
    kind: "launch",
    index,
    entry,
    durationSeconds: station[1],
    workout: { index, phase: "preparing" },
  };
}

export function resolveNextStationStep(
  plan: WorkoutPlan,
  workout: WorkoutState | null,
  nowMs: number,
  restSeconds = 8,
):
  | { kind: "none" }
  | { kind: "rest"; nextIndex: number; restSeconds: number; workout: WorkoutState }
  | { kind: "complete"; nextIndex: number } {
  if (!workout) return { kind: "none" };
  const nextIndex = workout.index + 1;
  if (nextIndex >= plan.stations.length) {
    return { kind: "complete", nextIndex };
  }
  return {
    kind: "rest",
    nextIndex,
    restSeconds,
    workout: { index: nextIndex, phase: "rest", deadline: nowMs + restSeconds * 1000 },
  };
}

export interface BarSelectionState {
  barRange: BarRange | null;
  anchor: number | undefined;
  touchRange: TouchRangeState;
}

export interface BarPickOutcome extends BarSelectionState {
  rangeChanged: boolean;
}

export function applyBarSelection(
  state: BarSelectionState,
  bar: number,
  options: { extend: boolean; androidPractice: boolean; locked: boolean },
): BarPickOutcome {
  if (options.locked) return { ...state, rangeChanged: false };
  if (options.androidPractice && state.touchRange !== "off") {
    if (state.touchRange === "start") {
      return { ...state, touchRange: bar, rangeChanged: false };
    }
    const anchor = state.touchRange;
    return {
      barRange: [Math.min(anchor, bar), Math.max(anchor, bar)],
      anchor,
      touchRange: "off",
      rangeChanged: true,
    };
  }
  if (options.extend && state.anchor !== undefined) {
    return {
      barRange: [Math.min(state.anchor, bar), Math.max(state.anchor, bar)],
      anchor: state.anchor,
      touchRange: state.touchRange,
      rangeChanged: true,
    };
  }
  if (state.barRange?.[0] === bar && state.barRange?.[1] === bar) {
    return { barRange: null, anchor: undefined, touchRange: state.touchRange, rangeChanged: true };
  }
  return { barRange: [bar, bar], anchor: bar, touchRange: state.touchRange, rangeChanged: true };
}

export function filterDrillCatalog(
  presets: readonly DrillPreset[],
  search: string,
  groupFilter: string,
  onlyLicks: boolean,
): { entries: DrillPreset[]; visibleGroups: string[] } {
  const needle = search.trim().toLowerCase();
  const entries = presets.filter((entry, idx) => {
    if (onlyLicks && !isLickPreset(entry)) return false;
    if (groupFilter && entry.group !== groupFilter) return false;
    if (!needle) return true;
    const num = String(idx + 1).padStart(2, "0");
    return `${num} ${entry.title} ${entry.group} ${entry.tip}`.toLowerCase().includes(needle);
  });
  const groupSet = new Set(entries.map((entry) => entry.group));
  const visibleGroups = DRILL_GROUPS.filter((group) => groupSet.has(group));
  return { entries, visibleGroups };
}

export interface DrillPlaybackScheduleParams {
  firstNote: number;
  origin: number;
  activeBpm: number;
  subdivision: number;
  feel?: DrillFeel;
  sequenceLength: number;
  repeating: boolean;
  ladder: boolean;
}

export interface DrillPlaybackCursorEvent {
  index: number;
  count: boolean;
  start: number;
  end: number;
  tempo: number;
  done: boolean;
}

export function resolveDrillPlaybackCursor(
  params: DrillPlaybackScheduleParams,
  time: number,
): DrillPlaybackCursorEvent {
  const beatSec = (tempo: number) => 60 / tempo;
  const initialStep = beatSec(params.activeBpm) / params.subdivision;
  const cycleBeats = params.sequenceLength / params.subdivision;
  const isShuffle = params.feel === "shuffle" && params.subdivision === 2;
  let start = params.firstNote;
  let tempo = params.activeBpm;
  if (time < start - 1e-8) {
    const index = Math.max(0, Math.floor((time - params.origin + 1e-8) / initialStep));
    return {
      index,
      count: true,
      start: params.origin + index * initialStep,
      end: params.origin + (index + 1) * initialStep,
      tempo,
      done: false,
    };
  }
  let bSec = beatSec(tempo);
  let cycle = bSec * cycleBeats;
  while (params.ladder && tempo < 160 && time + 1e-8 >= start + cycle) {
    start += cycle;
    tempo = Math.min(160, tempo + 4);
    bSec = beatSec(tempo);
    cycle = bSec * cycleBeats;
  }
  if (params.repeating) {
    start += Math.max(0, Math.floor((time - start + 1e-8) / cycle)) * cycle;
  }
  const elapsedBeats = Math.max(0, (time - start + 1e-8) / bSec);
  const index = isShuffle
    ? Math.floor(elapsedBeats) * 2 + (elapsedBeats - Math.floor(elapsedBeats) >= 2 / 3 - 1e-7 ? 1 : 0)
    : Math.max(0, Math.floor(elapsedBeats * params.subdivision));
  const [startBeat, endBeat] = drillStepBeatBounds(index, params.subdivision, params.feel);
  return {
    index,
    count: false,
    start: start + startBeat * bSec,
    end: start + endBeat * bSec,
    tempo,
    done: index >= params.sequenceLength,
  };
}

export interface FrozenDrillExportSnapshot {
  readonly presetId: string;
  readonly presetTitle: string;
  readonly bpm: number;
  readonly singleScore: Score;
  readonly workbookScore: Score;
}

export function freezeDrillExportSnapshot(input: {
  preset: DrillPreset;
  root: number;
  tuning: readonly number[];
  position: string;
  bpm: number;
  validBpm: boolean;
  drill: readonly DrillStep[];
  workbookIds: readonly string[];
  workbookContext: {
    boardScale: ScaleId;
    positionBounds?: DrillPositionBounds;
    recipes: Record<string, DrillRecipe>;
    optionsByPreset: Record<string, Required<DrillOptions>>;
  };
}): FrozenDrillExportSnapshot {
  const frozenTuning = [...input.tuning];
  const frozenDrill = input.drill.map((step) => ({
    ...step,
    notes: step.notes.map((note) => ({ ...note })),
  }));
  const frozenWorkbookIds = [...input.workbookIds];
  const frozenRecipes = Object.fromEntries(
    Object.entries(input.workbookContext.recipes).map(([key, value]) => [key, { ...value }]),
  );
  const frozenOptionsByPreset = Object.fromEntries(
    Object.entries(input.workbookContext.optionsByPreset).map(([key, value]) => [key, { ...value }]),
  );
  const singleScore = drillScore(input.preset, input.root, frozenTuning, input.bpm, frozenDrill);
  const workbookScore = buildWorkbookScore(
    frozenWorkbookIds,
    input.root,
    frozenTuning,
    input.position,
    input.validBpm ? { [input.preset.id]: input.bpm } : {},
    DEFAULT_DRILL_OPTIONS,
    {
      boardScale: input.workbookContext.boardScale,
      positionBounds: input.workbookContext.positionBounds,
      recipes: frozenRecipes,
      optionsByPreset: frozenOptionsByPreset,
    },
  );
  return Object.freeze({
    presetId: input.preset.id,
    presetTitle: input.preset.title,
    bpm: input.bpm,
    singleScore,
    workbookScore,
  });
}

export function computeDrillBackingBars(preset: DrillPreset, root: number, enabled: boolean) {
  return enabled ? drillBackingBars(preset, root) : [];
}
