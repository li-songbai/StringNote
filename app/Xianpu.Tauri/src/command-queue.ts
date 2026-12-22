/**
 * Bounded serial queue for rapid, order-sensitive compose edits (e.g., stamping chords,
 * rapid undo/redo, layout toggles) so fast consecutive clicks are never silently dropped
 * while an earlier SQLite transaction is completing.
 */
export interface SerialQueue {
  enqueue<T>(task: () => Promise<T>): Promise<T | undefined>;
  pendingCount(): number;
}

export function createSerialQueue(maxPending = 4): SerialQueue {
  let running = false;
  const queue: Array<() => void> = [];

  function drain() {
    if (running) return;
    const next = queue.shift();
    if (!next) return;
    running = true;
    next();
  }

  return {
    enqueue<T>(task: () => Promise<T>): Promise<T | undefined> {
      if (running && queue.length >= maxPending) {
        return Promise.resolve(undefined);
      }
      return new Promise<T | undefined>((resolve, reject) => {
        queue.push(() => {
          Promise.resolve()
            .then(task)
            .then(resolve, reject)
            .finally(() => {
              running = false;
              drain();
            });
        });
        drain();
      });
    },
    pendingCount() {
      return queue.length;
    },
  };
}

export const QUEUEABLE_COMPOSE_COMMANDS = new Set([
  "edit_chord",
  "move_chord",
  "edit_lyric",
  "move_score_history",
  "transpose_score",
  "set_score_column_mode",
  "set_score_chord_presentation",
]);

export const STRUCTURAL_TAB_EDIT_KINDS = new Set([
  "addBar",
  "removeBar",
  "insertBars",
  "setBarSettings",
  "configureSection",
  "addSection",
  "removeSection",
  "duplicateSection",
  "insertSection",
]);

export function describeComposeCommand(command: string, args: Record<string, unknown>): string {
  switch (command) {
    case "move_chord":
      return "移动和弦";
    case "edit_chord": {
      const edit = args.edit as { kind?: string } | undefined;
      return edit?.kind === "remove" ? "删除和弦" : "编辑和弦";
    }
    case "edit_lyric":
      return "修改歌词";
    case "edit_lyric_structure":
      return "编排歌词段落";
    case "edit_tab":
      return "编辑六线谱";
    case "transpose_score":
      return "全谱移调";
    case "edit_score_header": {
      const edit = args.edit as { kind?: string } | undefined;
      if (edit?.kind === "bpm") return "修改 BPM";
      if (edit?.kind === "capo") return "修改变调夹";
      return "修改调号";
    }
    case "edit_score_details":
      return "修改曲谱信息";
    case "set_score_column_mode":
      return "切换排版";
    case "set_score_chord_presentation":
      return "切换和弦显示";
    case "optimize_score_voicings":
      return "优化和弦把位";
    case "apply_capo_recommendation":
      return "切换变调夹推荐";
    case "append_ai_score":
      return "追加 AI 谱面";
    default:
      return "谱面编辑";
  }
}
