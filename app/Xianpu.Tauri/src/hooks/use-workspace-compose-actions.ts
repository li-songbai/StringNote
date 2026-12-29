import { invoke } from "@tauri-apps/api/core";
import { useCallback, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { CustomPaletteChord } from "@/chord-diagram";
import type { useComposePreview } from "@/hooks/use-compose-preview";
import type { ActiveLyricDraft } from "@/lyric-draft";
import type { Score } from "@/score";
import type { MutateScore } from "@/services/score-edits";
import { useSession, type Message, type OpenScore, type TabPlacement } from "@/session";

type ActivePaperTabPreview = ReturnType<typeof useComposePreview>["previewedTab"];

async function removeCustomChordAction(
  key: string,
  name: string,
  current: OpenScore | null,
  mutate: MutateScore,
  setLibraryCustomChords: Dispatch<SetStateAction<CustomPaletteChord[]>>,
  message: Message,
) {
  let ok = false;
  try {
    const updated = await invoke<CustomPaletteChord[]>("remove_library_custom_chord", { key, name });
    setLibraryCustomChords(updated);
    ok = true;
  } catch { /* ignore if not in library */ }
  if (current?.score.CustomChordPalette?.some((e) => e.key.toLowerCase() === key.toLowerCase() && e.name.toLowerCase() === name.toLowerCase())) {
    const mutated = await mutate("remove_score_palette_chord", { key, name }, `已从 ${key} 调移除自定义和弦「${name}」。`);
    ok = ok || Boolean(mutated);
  } else if (ok) {
    message(`已从整库 ${key} 调移除自定义和弦「${name}」。`);
  }
  return ok;
}

async function saveFingeringSuggestionAction(
  entry: CustomPaletteChord,
  setLibraryCustomChords: Dispatch<SetStateAction<CustomPaletteChord[]>>,
  message: Message,
) {
  try {
    const result = await invoke<CustomPaletteChord[]>("save_library_fingering_suggestion", { entry });
    setLibraryCustomChords(result);
    message("已应用这一处，并加入常用候选。");
  } catch (err) {
    message("已应用这一处，常用候选未更新：" + String(err), true);
  }
}

async function savePaletteChordAction(
  entry: CustomPaletteChord,
  mutate: MutateScore,
  setLibraryCustomChords: Dispatch<SetStateAction<CustomPaletteChord[]>>,
  setPickedChord: Dispatch<SetStateAction<string>>,
  setLyricTool: Dispatch<SetStateAction<boolean>>,
  message: Message,
) {
  try {
    const savedLibrary = await invoke<CustomPaletteChord[]>("save_library_custom_chord", { entry });
    setLibraryCustomChords(savedLibrary);
  } catch (err) {
    message(`保存整库自定义和弦失败：${String(err)}`, true);
    return false;
  }
  const scoreEntry = { key: entry.key, name: entry.name, frets: entry.frets };
  if (!await mutate("add_score_palette_chord", { entry: scoreEntry }, `已保存 ${entry.name} 至整库与当前曲谱（${entry.key} 调）。`)) return false;
  setPickedChord(entry.name);
  setLyricTool(false);
  return true;
}

export interface UseWorkspaceComposeActionsOptions {
  current: OpenScore | null;
  mutate: MutateScore;
  perform: <T>(action: () => Promise<T>, intent?: "reconcile-restore" | "stop-preview") => Promise<T | undefined>;
  lyricDraftRef: RefObject<ActiveLyricDraft | null>;
  previewedTab?: ActivePaperTabPreview;
  clearPaperTabPreview: () => void;
  paperTabDelete: { section: number; title: string } | null;
  setPaperTabDelete: Dispatch<SetStateAction<{ section: number; title: string } | null>>;
  setTabInitialBar: Dispatch<SetStateAction<number>>;
  setTabTarget: Dispatch<SetStateAction<number | null>>;
  setRevealTab: Dispatch<SetStateAction<number | undefined>>;
  setLibraryCustomChords: Dispatch<SetStateAction<CustomPaletteChord[]>>;
  setPickedChord: Dispatch<SetStateAction<string>>;
  setLyricTool: Dispatch<SetStateAction<boolean>>;
  message: Message;
}

export function useWorkspaceComposeActions({
  current, mutate, perform, lyricDraftRef, previewedTab, clearPaperTabPreview,
  paperTabDelete, setPaperTabDelete, setTabInitialBar, setTabTarget, setRevealTab,
  setLibraryCustomChords, setPickedChord, setLyricTool, message,
}: UseWorkspaceComposeActionsOptions) {
  const insertTabSection = useCallback(async (placement: TabPlacement) => {
    const edited = await mutate("edit_tab", { edit: { kind: "addSection", placement } }, "已插入六线谱段落。");
    if (edited) {
      const index = edited.TabSections.length - 1;
      setTabInitialBar(0);
      setTabTarget(index);
      setRevealTab(index);
    }
  }, [mutate, setRevealTab, setTabInitialBar, setTabTarget]);

  const removePaperTab = useCallback(async (section: number, title: string) => {
    setPaperTabDelete({ section, title });
  }, [setPaperTabDelete]);

  const confirmRemovePaperTab = useCallback(async () => {
    if (!paperTabDelete) return;
    if (previewedTab && previewedTab.id === current?.id) {
      await invoke("stop_tab_preview", { generation: previewedTab.generation });
      clearPaperTabPreview();
    }
    const edited = await mutate("edit_tab", { edit: { kind: "removeSection", section: paperTabDelete.section } }, "已删除六线谱段落。");
    if (edited) setPaperTabDelete(null);
  }, [clearPaperTabPreview, current?.id, mutate, paperTabDelete, previewedTab, setPaperTabDelete]);

  const optimizeComposeVoicings = useCallback((target: Score) => {
    void mutate("optimize_score_voicings", {}, ({ score: updated }) => {
      const changed = updated.Lines.reduce((count, line, index) => count + line.Chords.filter((chord, chordIndex) =>
        chord.ShapeId !== target.Lines[index].Chords[chordIndex].ShapeId).length, 0);
      return changed ? `已优化 ${changed} 处和弦把位。` : "当前可优化的和弦把位无需调整。";
    });
  }, [mutate]);

  const saveCurrentScore = useCallback(() => {
    void (async () => {
      const draft = lyricDraftRef.current;
      if (draft) {
        const hadPendingChanges = draft.dirty || draft.error;
        if (!await draft.flush() || hadPendingChanges) return;
      }
      await perform(async () => {
        const active = useSession.getState().current;
        if (!active) return;
        await invoke("export_score", { id: active.id, revision: active.revision });
        message("当前曲谱已同步至本地曲库。");
      });
    })();
  }, [lyricDraftRef, message, perform]);

  const removeCustomChord = useCallback(
    (key: string, name: string) => removeCustomChordAction(key, name, current, mutate, setLibraryCustomChords, message),
    [current, message, mutate, setLibraryCustomChords],
  );
  const saveFingeringSuggestion = useCallback(
    (entry: CustomPaletteChord) => saveFingeringSuggestionAction(entry, setLibraryCustomChords, message),
    [message, setLibraryCustomChords],
  );
  const savePaletteChord = useCallback(
    (entry: CustomPaletteChord) => savePaletteChordAction(entry, mutate, setLibraryCustomChords, setPickedChord, setLyricTool, message),
    [message, mutate, setLibraryCustomChords, setLyricTool, setPickedChord],
  );

  return { insertTabSection, removePaperTab, confirmRemovePaperTab, optimizeComposeVoicings, saveCurrentScore, removeCustomChord, saveFingeringSuggestion, savePaletteChord };
}
