import { backingPositionCommand, setBackingClickGainCommand } from "@/api/score-commands";
import { computeCoupledBackingSpeed, isValidBackingBpm, parseBackingAlignDraft, roundBackingSpeed } from "@/backing-tempo";
import { updatePracticeSegment, writePracticeSegments, type PracticeSegment } from "@/practice-segments";
import { usePlaybackClock, volumePercentToGain, type BackingInfo, type GuitarTone, type Message } from "@/session";
import type { BackingController } from "./backing-controller";
import {
  computeNextFollowConfig,
  isValidBackingOffset,
  type AndroidBackingTab,
  type BackingFollow,
  type BackingPanelKey,
  type BackingStatus,
} from "./backing-model";

export interface BackingSettingsContext {
  controller: BackingController;
  scoreId: string;
  info: BackingInfo;
  status: BackingStatus;
  busy: boolean;
  exportDisabled: boolean;
  compactAndroid: boolean;
  baseBpm: number;
  baseIsValid: boolean;
  effectiveBpm: number | null;
  committedOffset: number;
  speed: number;
  offset: string;
  bpmDraft: string;
  loop: boolean;
  start: string;
  end: string;
  duration?: number;
  guideFirstNote: number | null;
  follow: BackingFollow;
  following: boolean;
  guideSections: { index: number }[];
  autoClick?: boolean;
  clickVolume: number;
  segment: { label: string; range: [number, number] } | null;
  segmentKey: string | null;
  segmentScope: string;
  segmentTarget: string;
  savedSegment?: PracticeSegment;
  practiceSegments: PracticeSegment[];
  goalMin: number;
  goalMax: number;
  settingsRange: () => [number, number] | null;
  resumeAt: (op: number, pos: number, offset: number, speed: number, bpm?: number, config?: BackingFollow) => Promise<void>;
  saveSettings: (bpm: number, syncOffset: number, loopRange: [number, number] | null, speedRatio?: number) => Promise<void>;
  setFollow: (next: BackingFollow | ((prev: BackingFollow) => BackingFollow)) => void;
  setSpeed: (next: number) => void;
  setSpeedDraft: (next: string) => void;
  setTempoDraft: (next: string) => void;
  setBpmDraft: (next: string) => void;
  setOffset: (next: string) => void;
  setLoop: (next: boolean) => void;
  setStart: (next: string) => void;
  setEnd: (next: string) => void;
  setSegmentTarget: (next: string) => void;
  setPracticeSegments: (next: PracticeSegment[]) => void;
  openPanel: (panel: BackingPanelKey | null) => void;
  setAndroidTab: (tab: AndroidBackingTab | null) => void;
  onToneChange?: (tone: GuitarTone) => void;
  message: Message;
}

function createSpeedAndAlignHandlers(ctx: BackingSettingsContext) {
  const applySpeed = (value: number, feedback?: string) => {
    if (ctx.busy || ctx.exportDisabled) return;
    void ctx.controller.runSerialized(async (operation) => {
      if (!Number.isFinite(value) || value < 0.5 || value > 1.5) throw new Error("伴奏倍率须在 0.50x 至 1.50x 之间。");
      if (!ctx.baseIsValid) throw new Error("原速须在 24 至 240 BPM 之间。");
      const next = roundBackingSpeed(value);
      if (next === ctx.speed && next === (ctx.info.speedRatio ?? 1)) { if (feedback) ctx.message(feedback); return; }
      const range = ctx.settingsRange();
      if (ctx.status !== "stopped" && next !== ctx.speed) {
        const { position } = await backingPositionCommand(ctx.scoreId, ctx.controller.getPlaybackGeneration() ?? undefined);
        await ctx.resumeAt(operation, position, ctx.committedOffset, next, ctx.baseBpm);
      }
      if (!ctx.controller.isMounted()) return;
      ctx.setSpeed(next);
      ctx.setSpeedDraft(String(next));
      await ctx.saveSettings(ctx.baseBpm, ctx.committedOffset, range, next);
      if (ctx.controller.isMounted()) {
        ctx.setTempoDraft("");
        ctx.message(feedback ?? `伴奏速度已设为 ${next.toFixed(2)}x（约 ${Math.round(ctx.baseBpm * next)} BPM）。`);
      }
    });
  };
  const applyTargetBpm = (rawText: string, clearTempoDraft = false) => {
    if (ctx.busy || ctx.exportDisabled || !ctx.baseIsValid) return false;
    const text = rawText.trim();
    if (!text) return false;
    const target = Number(text);
    if (!Number.isFinite(target) || target <= 0) { ctx.message("请输入有效的目标练习 BPM。", true); return false; }
    const coupled = computeCoupledBackingSpeed(ctx.baseBpm, Math.round(target));
    if (!coupled) return false;
    const feedback = coupled.clamped
      ? `伴奏变速范围为 0.50x–1.50x（对应 ${coupled.minBpm}–${coupled.maxBpm} BPM），已调整为 ${coupled.effectiveBpm} BPM（${coupled.speed.toFixed(2)}x）。`
      : `伴奏速度已设为 ${coupled.speed.toFixed(2)}x（约 ${coupled.effectiveBpm} BPM）。`;
    if (clearTempoDraft) ctx.setTempoDraft("");
    applySpeed(coupled.speed, feedback);
    return true;
  };
  const applyBaseBpm = (nextBpm: number) => {
    if (ctx.busy || ctx.exportDisabled) return;
    void ctx.controller.runSerialized(async (operation) => {
      if (!isValidBackingBpm(nextBpm)) throw new Error("原速须在 24 至 240 BPM 之间。");
      if (nextBpm === ctx.baseBpm) { ctx.setBpmDraft(String(nextBpm)); return; }
      const range = ctx.settingsRange();
      if (ctx.status !== "stopped") {
        const { position } = await backingPositionCommand(ctx.scoreId, ctx.controller.getPlaybackGeneration() ?? undefined);
        await ctx.resumeAt(operation, position, ctx.committedOffset, ctx.speed, nextBpm);
      }
      if (!ctx.controller.isMounted()) return;
      ctx.setBpmDraft(String(nextBpm));
      await ctx.saveSettings(nextBpm, ctx.committedOffset, range, ctx.speed);
      if (ctx.controller.isMounted()) {
        ctx.setTempoDraft("");
        ctx.message(`已将伴奏原速恢复为 ${nextBpm} BPM（当前 ${ctx.speed.toFixed(2)}x · 约 ${Math.round(nextBpm * ctx.speed)} BPM）。`);
      }
    });
  };
  return { applySpeed, applyTargetBpm, applyBaseBpm };
}

function createOffsetAndDraftHandlers(ctx: BackingSettingsContext) {
  const updateOffset = (value: number, firstNote?: boolean) => {
    if (ctx.busy || ctx.exportDisabled) return;
    void ctx.controller.runSerialized(async (operation) => {
      const position = ctx.status === "stopped"
        ? null
        : (await backingPositionCommand(ctx.scoreId, ctx.controller.getPlaybackGeneration() ?? undefined)).position;
      if (firstNote !== undefined && position === null) return;
      const next = Math.round((firstNote === undefined ? value : (position ?? 0) - (firstNote ? ctx.guideFirstNote ?? 0 : 0)) * 1000) / 1000;
      if (!isValidBackingOffset(next)) throw new Error("对齐偏移超出支持范围。");
      const range = ctx.settingsRange();
      if (position !== null && (ctx.following || ctx.autoClick)) await ctx.resumeAt(operation, position, next, ctx.speed);
      if (!ctx.controller.isMounted()) return;
      ctx.setOffset(String(next));
      await ctx.saveSettings(ctx.baseBpm, next, range, ctx.speed);
      if (ctx.controller.isMounted()) ctx.message(`伴奏对齐偏移：${next.toFixed(2)} 秒。`);
    });
  };
  const alignToPosition = (firstNote: boolean) => {
    if (ctx.status === "stopped" || (firstNote && ctx.guideFirstNote === null)) return;
    updateOffset(0, firstNote);
  };
  const persistAlignSettings = () => {
    const parsed = parseBackingAlignDraft(ctx.offset, ctx.bpmDraft);
    if (!parsed.ok) { ctx.message(parsed.error, true); return; }
    if (ctx.loop && (!ctx.start.trim() || !ctx.end.trim())) { ctx.message("请填写启用的循环 A 点和 B 点。", true); return; }
    void ctx.controller.runSerialized(async () => {
      await ctx.saveSettings(parsed.bpm, parsed.syncOffset, ctx.loop ? [Number(ctx.start), Number(ctx.end)] : null, ctx.speed);
      if (ctx.controller.isMounted()) { ctx.setOffset(String(parsed.syncOffset)); ctx.setBpmDraft(String(parsed.bpm)); }
    });
  };
  const cancelAlignDraft = () => {
    ctx.setOffset(String(ctx.committedOffset));
    ctx.setBpmDraft(String(ctx.baseBpm));
    ctx.message("已还原未保存的对齐与原速修改。");
  };
  const persistLoopSettings = () => {
    if (!ctx.baseIsValid) { ctx.message("伴奏原速须在 24 至 240 BPM 之间。", true); return; }
    if (ctx.loop && (!ctx.start.trim() || !ctx.end.trim())) { ctx.message("请填写启用的循环 A 点和 B 点。", true); return; }
    void ctx.controller.runSerialized(() =>
      ctx.saveSettings(ctx.baseBpm, ctx.committedOffset, ctx.loop ? [Number(ctx.start), Number(ctx.end)] : null, ctx.speed),
    );
  };
  return { updateOffset, alignToPosition, persistAlignSettings, cancelAlignDraft, persistLoopSettings };
}

function createFollowHandlers(ctx: BackingSettingsContext) {
  const updateFollow = (patch: Partial<BackingFollow>, options?: { notifyTone?: boolean }) => {
    if (ctx.busy || ctx.exportDisabled) return;
    const { next, nextActive, blockedNoSections } = computeNextFollowConfig(ctx.follow, patch, ctx.guideSections);
    if (blockedNoSections) {
      ctx.openPanel("sync");
      ctx.message("当前没有可联动的六线谱。节拍器可单独开启同步跟拍。");
      return;
    }
    void ctx.controller.runSerialized(async (operation) => {
      if (ctx.status !== "stopped" && (ctx.following || nextActive || patch.meter !== undefined)) {
        const { position } = await backingPositionCommand(ctx.scoreId, ctx.controller.getPlaybackGeneration() ?? undefined);
        await ctx.resumeAt(operation, position, ctx.committedOffset, ctx.speed, ctx.baseBpm, next);
      }
      if (!ctx.controller.isMounted()) return;
      ctx.setFollow(next);
      if (patch.tone && options?.notifyTone !== false) ctx.onToneChange?.(patch.tone);
      if (patch.enabled !== undefined) ctx.message(nextActive ? "已开启伴奏与谱面联动。" : "已关闭谱面联动。");
    });
  };
  const setClick = (next: boolean) => {
    if (ctx.busy || ctx.exportDisabled) return;
    if (next && (!ctx.baseIsValid || !isValidBackingOffset(ctx.committedOffset))) {
      if (ctx.compactAndroid) ctx.setAndroidTab("align");
      else ctx.openPanel("align");
      ctx.message("请先设置有效的伴奏原速 BPM 和对齐偏移。", true);
      return;
    }
    void ctx.controller.runSerialized(async () => {
      if (ctx.status !== "stopped") await setBackingClickGainCommand(next ? volumePercentToGain(ctx.clickVolume) : 0);
      if (ctx.controller.isMounted()) ctx.setFollow((prev) => ({ ...prev, click: next }));
    });
  };
  return { updateFollow, setClick };
}

function createSegmentHandlers(ctx: BackingSettingsContext) {
  const savePracticeSegment = () => {
    if (!ctx.segment || !ctx.segmentKey || ctx.busy || ctx.exportDisabled || !ctx.baseIsValid || ctx.effectiveBpm === null) return;
    const targetBpm = Number(ctx.segmentTarget.trim() || ctx.savedSegment?.targetBpm || ctx.effectiveBpm);
    if (!Number.isInteger(targetBpm) || targetBpm < ctx.goalMin || targetBpm > ctx.goalMax) {
      ctx.message(`目标 BPM 须在 ${ctx.goalMin}–${ctx.goalMax} 之间。`, true);
      return;
    }
    const next = updatePracticeSegment(ctx.practiceSegments, {
      key: ctx.segmentKey, scope: ctx.segmentScope, ...ctx.segment, speed: ctx.speed, targetBpm,
    });
    try {
      writePracticeSegments(ctx.scoreId, next);
      ctx.setPracticeSegments(next);
      ctx.setSegmentTarget(String(targetBpm));
      ctx.message("已记录这个小节范围、当前速度与目标 BPM。");
    } catch (error) { ctx.message(String(error), true); }
  };
  const resumePracticeSegment = (entry: PracticeSegment, allowRawRangeFallback = false) => {
    if (ctx.busy || ctx.exportDisabled || ctx.controller.isChanging() || ctx.status !== "stopped" || !ctx.duration) return;
    const scopeMismatch = entry.scope !== ctx.segmentScope;
    if (!ctx.baseIsValid || entry.range[1] > ctx.duration || (!allowRawRangeFallback && (!ctx.following || scopeMismatch))) {
      ctx.message("伴奏、谱面或联动设置已改变，请重新圈选小节后保存。", true);
      return;
    }
    void ctx.controller.runSerialized(async () => {
      const range = entry.range;
      await ctx.saveSettings(ctx.baseBpm, ctx.committedOffset, range, entry.speed);
      if (!ctx.controller.isMounted()) return;
      ctx.setStart(String(range[0]));
      ctx.setEnd(String(range[1]));
      ctx.setLoop(true);
      ctx.setSpeed(entry.speed);
      ctx.setSpeedDraft(String(entry.speed));
      ctx.setSegmentTarget(String(entry.targetBpm));
      ctx.controller.setCuedPosition(range[0]);
      usePlaybackClock.setState(({ guide }) => ({ seconds: range[0], guide: guide ? { ...guide, loop: range } : null }));
      ctx.openPanel(null);
      ctx.message(allowRawRangeFallback && scopeMismatch
        ? `已按原秒数恢复 A–B 循环与速度（约 ${Math.round(ctx.baseBpm * entry.speed)} BPM）；因谱面或对齐已改版，可重新圈选小节更新。`
        : `已恢复练习段 · 当前约 ${Math.round(ctx.baseBpm * entry.speed)} / 目标 ${entry.targetBpm} BPM。按播放继续。`);
    });
  };
  const removePracticeSegment = (entry: PracticeSegment) => {
    try {
      const next = ctx.practiceSegments.filter((row) => row.key !== entry.key);
      writePracticeSegments(ctx.scoreId, next);
      ctx.setPracticeSegments(next);
    } catch (error) { ctx.message(String(error), true); }
  };
  return { savePracticeSegment, resumePracticeSegment, removePracticeSegment };
}

export function buildBackingSettingsActions(ctx: BackingSettingsContext) {
  return {
    ...createSpeedAndAlignHandlers(ctx),
    ...createOffsetAndDraftHandlers(ctx),
    ...createFollowHandlers(ctx),
    ...createSegmentHandlers(ctx),
  };
}
