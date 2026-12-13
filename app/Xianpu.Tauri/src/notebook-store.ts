import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { MAX_FRET, scales } from "@/theory";
import { guitarTunings } from "@/tunings";
import type { NotebookSnapshot, TheoryNote } from "@/theory-notebook";
import type { Message } from "@/session";

type Card = TheoryNote<NotebookSnapshot>;
const OLD_KEY = "stringnote.theory-notebook.v1";
type State = { cards: Card[]; ready: boolean; locked: boolean; saveState: "idle" | "saving" | "failed" };
export const useNotebook = create<State>(() => ({ cards: [], ready: false, locked: false, saveState: "idle" }));
let loading: Promise<void> | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let editVersion = 0;
let storedVersion = 0;
let writes: Promise<void> = Promise.resolve();

function checkedCards(raw: unknown): Card[] {
  if (!Array.isArray(raw)) throw new Error("收集本格式不正确。");
  function bounded(value: unknown, limit: number, fallback = 0) {
    return typeof value === "number" && Number.isInteger(value) ? Math.min(limit, Math.max(0, value)) : fallback;
  }
  return raw.map((item) => {
    if (!item || typeof item.id !== "string" || !item.id.trim() || !item.snapshot || typeof item.snapshot !== "object") {
      throw new Error("发现不完整的乐理卡片。");
    }
    const s = item.snapshot;
    const tuningId = typeof s.tuningId === "string" && Object.hasOwn(guitarTunings, s.tuningId) ? s.tuningId : "standard";
    const scale = typeof s.scale === "string" && Object.hasOwn(scales, s.scale) ? s.scale : "major";
    return {
      id: item.id,
      title: typeof item.title === "string" ? item.title : "",
      body: typeof item.body === "string" ? item.body : "",
      tag: typeof item.tag === "string" ? item.tag : "音阶",
      summary: typeof item.summary === "string" ? item.summary : "",
      snapshot: {
        tuningId, scale, root: bounded(s.root, 11), capo: bounded(s.capo, 12),
        positionId: typeof s.positionId === "string" ? s.positionId : "",
        layer: ["scale", "caged", "3nps", "chord", "identify"].includes(s.layer) ? s.layer : "scale",
        labels: ["degree", "name", "interval"].includes(s.labels) ? s.labels : "degree",
        chord: typeof s.chord === "string" && s.chord ? s.chord : "C",
        picked: Array.from({ length: 6 }, (_, index) => {
          const value = Array.isArray(s.picked) ? s.picked[index] : null;
          return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_FRET ? value : null;
        }),
        shapeIndex: bounded(s.shapeIndex, 500),
        capsules: s.capsules === true,
      },
    };
  });
}

export function initializeNotebook() {
  if (useNotebook.getState().ready) return Promise.resolve();
  if (loading) return loading;
  loading = (async () => {
    const saved = localStorage.getItem(OLD_KEY);
    const cards = saved === null ? await invoke<unknown>("load_theory_notebook")
      : await invoke<unknown>("merge_theory_notebook", { cards: checkedCards(JSON.parse(saved)) });
    useNotebook.setState({ cards: checkedCards(cards), ready: true });
    if (saved !== null) {
      // Only remove the old preview copy after the native transaction succeeded.
      try { localStorage.removeItem(OLD_KEY); } catch { /* a retry merges by stable ID */ }
    }
  })().finally(() => { loading = undefined; });
  return loading;
}

export function flushNotebook() {
  clearTimeout(timer);
  timer = undefined;
  if (editVersion === storedVersion) return writes.catch(() => {});
  const cards = useNotebook.getState().cards;
  const version = editVersion;
  writes = writes.catch(() => {}).then(async () => {
    if (storedVersion >= version) return;
    try {
      await invoke("save_theory_notebook", { cards });
      storedVersion = version;
      if (editVersion === version) useNotebook.setState({ saveState: "idle" });
    } catch (error) {
      if (editVersion === version) useNotebook.setState({ saveState: "failed" });
      throw error;
    }
  });
  return writes;
}

export function changeNotebook(change: (cards: Card[]) => Card[], message: Message) {
  const state = useNotebook.getState();
  if (!state.ready || state.locked) { message("收集本暂不可编辑，请等读取或备份结束。", true); return false; }
  const cards = change(state.cards);
  editVersion++;
  useNotebook.setState({ cards, saveState: "saving" });
  clearTimeout(timer);
  timer = setTimeout(() => {
    void flushNotebook().catch((error) => message("收集本尚未保存，草稿仍在当前窗口：" + String(error), true));
  }, 180);
  return true;
}

export async function maintainNotebook<T>(action: () => Promise<T>, reload = false): Promise<T> {
  useNotebook.setState({ locked: true });
  try {
    await initializeNotebook();
    await flushNotebook();
    const result = await action();
    if (reload) {
      const cards = checkedCards(await invoke<unknown>("load_theory_notebook"));
      useNotebook.setState({ cards, saveState: "idle" });
    }
    return result;
  } finally { useNotebook.setState({ locked: false }); }
}
