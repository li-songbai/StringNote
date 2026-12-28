import { createStore } from "zustand/vanilla";
import type { BackingInfo, OpenScore, ScoreState } from "../api/score-types";

type Labels = { undo: string[]; redo: string[] };
type SessionState = { current: OpenScore | null; generation: number; historyLabels: Labels };
type HistoryChange = { action: "undo" | "redo" } | { label: string };
const emptyLabels = (): Labels => ({ undo: [], redo: [] });

function nextLabels(labels: Labels, change: HistoryChange): Labels {
  if ("label" in change) return { undo: [...labels.undo.slice(-49), change.label], redo: [] };
  const from = change.action;
  const to = from === "undo" ? "redo" : "undo";
  const moved = labels[from].at(-1);
  if (!moved) return emptyLabels();
  return { ...labels, [from]: labels[from].slice(0, -1), [to]: [...labels[to], moved] };
}

export function createScoreSession() {
  const store = createStore<SessionState>(() => ({ current: null, generation: 0, historyLabels: emptyLabels() }));
  const { getState, subscribe, getInitialState } = store;

  function switchTo(current: OpenScore | null) {
    // Every open gets a new identity, even when reopening the same revision.
    store.setState({ current: current && { ...current }, generation: getState().generation + 1, historyLabels: emptyLabels() });
  }

  function applyEdit(base: OpenScore, result: ScoreState, change?: HistoryChange) {
    const { current, historyLabels } = getState();
    if (current !== base || result.revision < base.revision) return false;
    const historyChanged = result.history.step !== current.history.step;
    store.setState({
      current: { ...current, ...result, id: current.id,
        backing: result.backing === undefined ? current.backing : result.backing },
      historyLabels: !historyChanged ? historyLabels : change ? nextLabels(historyLabels, change) : emptyLabels(),
    });
    return true;
  }

  function applyBacking(base: OpenScore, revision: number, backing: BackingInfo) {
    if (getState().current !== base || revision < base.revision) return false;
    store.setState({ current: { ...base, revision, backing } });
    return true;
  }

  function replaceCurrent(base: OpenScore, updated: OpenScore) {
    if (updated.id !== base.id || !applyEdit(base, updated)) {
      throw new Error("曲谱或版本已切换，未覆盖当前界面。请重新打开原曲核对。");
    }
  }

  return { getState, subscribe, getInitialState, open: (score: OpenScore) => switchTo(score),
    clear: () => switchTo(null), applyEdit, applyBacking, replaceCurrent };
}

export type ScoreSession = ReturnType<typeof createScoreSession>;
export const scoreSession = createScoreSession();
