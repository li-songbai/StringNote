import { createSerialQueue, matchesEditTarget, describeComposeCommand, QUEUEABLE_COMPOSE_COMMANDS } from "../command-queue";
import type { BackingInfo, Message, OpenScore, PracticeSettings, ScoreState, ScoreCommands as Commands } from "../api/score-types";
import type { ScoreRevision } from "../api/studio-types";
import type { ScoreSession } from "./score-session";

type Mutation<K extends keyof Commands> = [
  command: K,
  args: Commands[K] | ((selected: OpenScore) => Commands[K]),
  feedback: string | ((edited: ScoreState) => string),
  expected?: ScoreRevision,
  onApplied?: (edited: ScoreState) => void,
];

export type MutateScore = <K extends keyof Commands>(...args: Mutation<K>) => Promise<OpenScore["score"] | undefined>;

const libraryIndexCommands = new Set<keyof Commands>([
  "edit_score_details", "edit_score_header", "transpose_score", "apply_capo_recommendation",
  "set_score_favorite", "move_score_history",
]);

type EditPorts = {
  session: ScoreSession;
  send: <K extends keyof Commands>(command: K, payload: Commands[K] & ScoreRevision) => Promise<ScoreState>;
  isBusy: () => boolean;
  perform: <T>(task: () => Promise<T>) => Promise<T | undefined>;
  performQueued?: <T>(task: () => Promise<T>) => Promise<T | undefined>;
  message: Message;
  refreshLibrary: () => void;
};

export function createScoreEdits({ session, send, isBusy, perform, performQueued, message, refreshLibrary }: EditPorts) {
  const queue = createSerialQueue();
  const mutateState = <K extends keyof Commands,>(...[command, args, feedback, expected, onApplied]: Mutation<K>) => {
    const { current: requested, generation, writePaused } = session.getState();
    if (writePaused) {
      message("曲库恢复状态尚未核对，已暂停基于旧会话的写入。请先核对曲库状态。", true);
      return Promise.resolve(undefined);
    }
    if (!requested) return Promise.resolve(undefined);
    const target = expected ?? { id: requested.id };
    const run = async () => {
      const { current: selected, generation: activeGeneration, writePaused: activePaused } = session.getState();
      if (activePaused) {
        message("曲库恢复状态尚未核对，已暂停基于旧会话的写入。请先核对曲库状态。", true);
        return;
      }
      if (!selected || activeGeneration !== generation || !matchesEditTarget(target, selected)) {
        message("曲谱或版本已变更，未保存。可复制草稿，再重新打开原曲编辑。", true);
        return;
      }
      const payload = typeof args === "function" ? args(selected) : args;
      const edited = await send(command, { ...payload, id: selected.id, revision: selected.revision });
      const change = command === "move_score_history"
        ? { action: (payload as Commands["move_score_history"]).action }
        : { label: describeComposeCommand(command, payload) };
      if (!session.applyEdit(selected, edited, change)) {
        refreshLibrary();
        message("编辑已写入原曲，当前曲谱或版本已切换，请重新打开核对。", true);
        return;
      }
      message(typeof feedback === "string" ? feedback : feedback(edited));
      onApplied?.(edited);
      if (libraryIndexCommands.has(command)) {
        refreshLibrary();
      }
      return edited;
    };
    const execute = (useScopedRunner: boolean) => {
      if (isBusy()) {
        message("其他任务正在进行，本次修改未执行，请稍后重试。", true);
        return Promise.resolve(undefined);
      }
      return (useScopedRunner && performQueued ? performQueued : perform)(run);
    };
    if (QUEUEABLE_COMPOSE_COMMANDS.has(command) && !expected) {
      return queue.enqueue(() => execute(true)).catch((error) => {
        message(String(error), true);
        return undefined;
      });
    }
    return execute(false);
  };

  const mutate = async <K extends keyof Commands,>(...args: Mutation<K>) => (await mutateState(...args))?.score;

  const history = async (action: "undo" | "redo") => {
    const state = session.getState().current?.history;
    if (action === "undo" ? !state?.canUndo : !state?.canRedo) return;
    return mutateState("move_score_history", { action }, action === "undo" ? "已撤销谱面编辑。" : "已重做谱面编辑。");
  };

  return { mutate, mutateState, history };
}

export async function saveBackingSettings(
  session: ScoreSession,
  base: OpenScore,
  settings: PracticeSettings,
  send: (request: PracticeSettings & ScoreRevision) => Promise<[number, BackingInfo]>,
) {
  if (session.getState().writePaused) {
    throw new Error("曲库恢复状态尚未核对，已暂停基于旧会话的写入。请先核对曲库状态。");
  }
  if (!base.backing || session.getState().current !== base) throw new Error("曲谱或伴奏设置已变更，请重新确认。");
  const [revision, backing] = await send({ ...settings, id: base.id, revision: base.revision });
  if (!session.applyBacking(base, revision, backing)) {
    throw new Error("设置已写入原曲，当前曲谱或版本已切换，请重新打开核对。");
  }
}
