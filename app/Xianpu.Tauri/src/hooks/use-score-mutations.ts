import { useCallback, useMemo, type RefObject } from "react";
import { toast } from "sonner";
import { sendPracticeSettings, sendEdit } from "@/api/score-commands";
import { scoreBaseBpmMismatch } from "@/backing-tempo";
import type { PracticeSettings, ScoreHeaderEdit } from "@/api/score-types";
import type { ScopedRunResult } from "@/services/concurrency";
import { useSession, type Message, type OpenScore } from "@/session";
import { createScoreEdits, saveBackingSettings } from "@/services/score-edits";
import { scoreSession } from "@/services/score-session";

export interface UseScoreMutationsParams {
  busyRef: RefObject<boolean>;
  isSwitching?: () => boolean;
  perform: <T>(action: () => Promise<T>) => Promise<T | undefined>;
  runScoped?: <T>(resourceKey: string, action: () => Promise<T>) => Promise<ScopedRunResult<T>>;
  message: Message;
  refreshLibrary: () => void;
}

function headerEditFeedback(edit: ScoreHeaderEdit, state: { score: OpenScore["score"]; backing?: OpenScore["backing"] }): string {
  if (edit.kind !== "bpm") {
    return { originalKey: "已保存原调。", selectedKey: "已保存选调。", capo: "已保存变调夹。" }[edit.kind];
  }
  const nextBpm = state.score.Bpm;
  return state.backing && nextBpm && state.backing.bpm === nextBpm
    ? `已保存 BPM，伴奏原速已同步为 ${nextBpm} BPM。`
    : "已保存 BPM。";
}

export function useScoreMutations({ busyRef, isSwitching, perform, runScoped, message, refreshLibrary }: UseScoreMutationsParams) {
  const historyLabels = useSession(state => state.historyLabels);
  const performQueued = useCallback(async <T,>(action: () => Promise<T>): Promise<T | undefined> => {
    if (!runScoped) return perform(action);
    const result = await runScoped("score-edit", async () => {
      try { return await action(); }
      catch (error) { message(String(error), true); return undefined; }
    });
    return result.ran ? result.value : undefined;
  }, [message, perform, runScoped]);
  const { mutate, mutateState, history } = useMemo(() => createScoreEdits({
    session: scoreSession,
    send: sendEdit,
    isBusy: () => busyRef.current || Boolean(isSwitching?.()),
    perform,
    performQueued,
    message,
    refreshLibrary,
  }), [busyRef, isSwitching, perform, performQueued, message, refreshLibrary]);

  const savePracticeSettings = useCallback(async (base: OpenScore, settings: PracticeSettings) => {
    const saved = await perform(async () => {
      await saveBackingSettings(scoreSession, base, settings, sendPracticeSettings);
      return true;
    });
    if (!saved) throw new Error("练琴设置未保存，请重试。");
    message("已保存练琴设置。");
  }, [message, perform]);

  const syncBackingBaseBpm = useCallback((target: OpenScore, targetBpm: number) => {
    if (busyRef.current || isSwitching?.()) {
      message("任务进行中，未同步伴奏原速，请稍后重试。", true);
      return;
    }
    void perform(async () => {
      const selected = useSession.getState().current;
      if (!selected?.backing || target !== selected || selected.score.Bpm !== targetBpm) {
        message("曲谱或伴奏设置已变更，未同步旧的 BPM。", true);
        return;
      }
      const b = selected.backing;
      const loopRange = b.loopA !== null && b.loopB !== null ? [b.loopA, b.loopB] as [number, number] : null;
      await saveBackingSettings(scoreSession, selected, {
        bpm: targetBpm, syncOffset: b.syncOffset, loopRange, speedRatio: b.speedRatio,
      }, sendPracticeSettings);
      message(`伴奏原速已同步为 ${targetBpm} BPM。`);
    });
  }, [busyRef, isSwitching, message, perform]);

  const saveScoreHeader = useCallback(async (edit: ScoreHeaderEdit) => {
    const original = useSession.getState().current;
    if (!original) return;
    const edited = await mutateState("edit_score_header", { edit }, (state) => headerEditFeedback(edit, state), original);
    if (edit.kind === "bpm" && edited) {
      const active = useSession.getState().current;
      const mismatch = active?.backing ? scoreBaseBpmMismatch(active.backing.bpm, edited.score.Bpm) : null;
      if (active?.backing && active.id === original.id && active.revision === edited.revision && mismatch !== null) {
        toast(`曲谱 BPM 已改为 ${mismatch}，伴奏原速仍为 ${active.backing.bpm} BPM`, {
          duration: 6500,
          action: {
            label: "同步伴奏原速",
            onClick: () => syncBackingBaseBpm(active, mismatch),
          },
        });
      }
    }
    return edited?.score;
  }, [mutateState, syncBackingBaseBpm]);

  return { mutate, mutateState, history, historyLabels, saveScoreHeader, savePracticeSettings };
}
