import {
  createScoreCommand,
  duplicateLibraryScoreCommand,
  sendEdit,
} from "@/api/score-commands";
import { normalizeIpcError } from "@/api/ipc-types";
import { isConfirmedScoreNotFoundError } from "@/services/activation/types";
import { scoreSession } from "@/services/score-session";
import type { ScopedRunResult } from "@/services/concurrency";
import type { ActivationReason, ScoreActivation } from "@/services/score-activation";
import type { MutateScore } from "@/services/score-edits";
import { invoke } from "@tauri-apps/api/core";
import { useCallback, useRef, useState } from "react";
import type { Dispatch, DragEvent, RefObject, SetStateAction } from "react";
import { planWrittenLyricsCompaction } from "@/ai-lyrics";
import type { LibraryAction } from "@/components/library-row-menu";
import type { Score } from "@/score";
import { useSession, type Message, type OpenScore, type ScoreState } from "@/session";
import { encodeStealthMessage, writeShareClipboard } from "@/share-code";
import { usePlatform } from "@/platform";
import {
  librarySongDrag,
  type LibraryEditModal,
  type LibraryScoreMeta,
  type LibrarySummary,
  type OverlayDrawer,
  type StudioMode,
} from "@/api/studio-types";

export interface UseLibraryActionsOptions {
  mode: StudioMode;
  busy: boolean;
  busyRef: RefObject<boolean>;
  category: string;
  categories: string[];
  rows: LibrarySummary[];
  setQuery: Dispatch<SetStateAction<string>>;
  setFavoritesOnly: Dispatch<SetStateAction<boolean>>;
  setBackingOnly: Dispatch<SetStateAction<boolean>>;
  setCategory: Dispatch<SetStateAction<string>>;
  setDrawer: Dispatch<SetStateAction<OverlayDrawer>>;
  setRecentSongs: Dispatch<SetStateAction<{ id: string; title: string }[]>>;
  perform: <T>(action: () => Promise<T>) => Promise<T | undefined>;
  runExclusive: <T>(action: () => Promise<T>) => Promise<{ ran: false } | { ran: true; value: T }>;
  runScoped: <T>(resourceKey: string, action: () => Promise<T>) => Promise<ScopedRunResult<T>>;
  mutate: MutateScore;
  scoreActivation: ScoreActivation;
  onCreatedBlankScore?: () => void;
  checkPublishedScore: () => boolean;
  flushLyricDraft?: () => Promise<boolean>;
  refreshLibrary: () => void;
  exportFile: (
    extension: "xianpu.json" | "xianpu.zip" | "png" | "pdf" | "mid",
    selected?: OpenScore | { id: string; revision: number; title: string } | null,
  ) => void;
  message: Message;
}

/**
 * Library item actions, category management, drag-and-drop & modal draft state.
 *
 * Invariants:
 * - Background song actions (favorite, rename, category, lyrics, export JSON/ZIP,
 *   shareCode, drag-drop) operate via scoped resource locks or read-only metadata
 *   and NEVER switch the active score.
 * - Create, duplicate, open, and delete always route through `scoreActivation`.
 */
const toMeta = (opened: OpenScore): LibraryScoreMeta => ({
  id: opened.id,
  revision: opened.revision,
  title: opened.score.Title,
  artist: opened.score.Artist ?? "",
  category: opened.score.Category ?? "",
  favorite: Boolean(opened.score.Favorite),
  hasBacking: Boolean(opened.backing),
});

function pruneIfConfirmedMissing(
  outcome: { status: string; error?: unknown },
  id: string,
  setRecentSongs: Dispatch<SetStateAction<{ id: string; title: string }[]>>,
  refreshLibrary: () => void,
) {
  if (
    (outcome.status === "failed" || outcome.status === "reconciled")
    && outcome.error !== undefined
    && isConfirmedScoreNotFoundError(normalizeIpcError(outcome.error))
  ) {
    setRecentSongs((items) => items.filter((item) => item.id !== id));
    refreshLibrary();
  }
}

export function useLibraryActions({
  mode,
  busy,
  busyRef,
  category,
  categories,
  rows,
  setQuery,
  setFavoritesOnly,
  setBackingOnly,
  setCategory,
  setDrawer,
  setRecentSongs,
  perform,
  runExclusive,
  runScoped,
  mutate,
  scoreActivation,
  onCreatedBlankScore,
  checkPublishedScore,
  flushLyricDraft,
  refreshLibrary,
  exportFile,
  message,
}: UseLibraryActionsOptions) {
  const { macosShell } = usePlatform();
  const [newCategory, setNewCategory] = useState<string>();
  const [libraryEdit, setLibraryEditState] = useState<LibraryEditModal>();
  const libraryEditRef = useRef<LibraryEditModal | undefined>(undefined);
  const setLibraryEdit = useCallback((draft: LibraryEditModal | undefined) => {
    libraryEditRef.current = draft;
    setLibraryEditState(draft);
  }, []);
  const hasLibraryEdit = useCallback(() => Boolean(libraryEditRef.current), []);
  const [libraryDelete, setLibraryDelete] = useState<LibraryScoreMeta>();

  const runReadOnly = useCallback(async <T,>(action: () => Promise<T>): Promise<T | undefined> => {
    try { return await action(); }
    catch (error) { message(String(error), true); return undefined; }
  }, [message]);

  function createBlankScore() {
    if (busyRef.current || scoreActivation.isRestoring()) {
      message("其他任务正在进行，请稍后重试。", true);
      return;
    }
    const targetCategory = categories.includes(category) && category !== "未分类" ? category : "弹唱";
    void scoreActivation.activateImported(
      async (seq) => {
        const res = await runExclusive(() => createScoreCommand(targetCategory, seq));
        if (!res.ran) {
          message("其他任务正在进行，请稍后重试。", true);
          return null;
        }
        return res.value;
      },
      {
        reason: "create",
        successMessage: `已在「${targetCategory}」新建曲谱。`,
        onCommitted: () => {
          setQuery("");
          setFavoritesOnly(false);
          setBackingOnly(false);
          setCategory(targetCategory);
          onCreatedBlankScore?.();
        },
      },
    );
  }

  async function openLibraryScore(id: string, reason: ActivationReason = "library") {
    if (busyRef.current || scoreActivation.isRestoring()) {
      message("其他任务正在进行，请稍后切换曲谱。", true);
      return false;
    }
    const outcome = await scoreActivation.openScore(id, { reason, successMessage: "已打开曲库曲谱。" });
    pruneIfConfirmedMissing(outcome, id, setRecentSongs, refreshLibrary);
    return outcome.status === "activated";
  }

  function compactSongLyrics(target: OpenScore) {
    const edit = planWrittenLyricsCompaction(target.score, document.createElement("canvas"));
    void mutate("edit_lyric_structure", { edit }, edit.joins.length
      ? `已清理歌词空格并合并 ${edit.joins.length} 处短句。` : "已清理歌词冗余空格。");
  }

  function allowLibraryDrop(event: DragEvent) {
    if (busy || mode !== "compose" || !event.dataTransfer.types.includes(librarySongDrag)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  }

  async function changeLibraryCategory(source: string, next: string | null) {
    const outcome = await perform(async () => {
      const base = scoreSession.getState().current;
      const currentId = base?.id ?? null;
      try {
        const result = await invoke<{ affected: number; current: ScoreState | null }>("change_library_category", {
          source, renameTo: next, currentId,
        });
        if (base && result.current) scoreSession.applyEdit(base, result.current, { label: "修改分类" });
        setCategory((selected) => selected.toLowerCase() === source.toLowerCase() ? next ?? "弹唱" : selected);
        refreshLibrary();
        message(next ? `分类已重命名为「${next}」，更新 ${result.affected} 首曲谱。`
          : `已删除分类「${source}」，${result.affected} 首曲谱已移入「弹唱」。`);
        return { saved: true };
      } catch (reason) { return { saved: false, error: String(reason) }; }
    });
    if (outcome?.error) throw new Error(outcome.error);
    return outcome?.saved ?? false;
  }

  function placeLibrarySong(event: DragEvent, destination: { category: string } | { favorite: true }) {
    const id = event.dataTransfer.getData(librarySongDrag);
    if (!id || busy || mode !== "compose") return;
    event.preventDefault();
    const active = useSession.getState().current;
    const feedback = (title: string) => "favorite" in destination
      ? `已收藏《${title || "未命名歌曲"}》。`
      : `已将《${title || "未命名歌曲"}》移动到「${destination.category}」。`;
    if (active?.id === id) {
      if ("favorite" in destination) {
        void mutate("set_score_favorite", { favorite: true }, feedback(active.score.Title), active);
      } else {
        void mutate("edit_score_details", { details: {
          title: active.score.Title,
          artist: active.score.Artist ?? "",
          category: destination.category === "未分类" ? "" : destination.category,
        } }, feedback(active.score.Title), active);
      }
      return;
    }
    void (async () => {
      try {
        const scoped = await runScoped(`song-meta:${id}`, async () => {
          const meta = await invoke<LibraryScoreMeta>("peek_library_score_meta", { id });
          const args = { id, revision: meta.revision };
          const base = scoreSession.getState().current;
          const edited = "favorite" in destination
            ? await sendEdit("set_score_favorite", { ...args, favorite: true })
            : await sendEdit("edit_score_details", { ...args, details: {
              title: meta.title,
              artist: meta.artist ?? "",
              category: destination.category === "未分类" ? "" : destination.category,
            } });
          if (base?.id === id && base.revision === meta.revision) {
            scoreSession.applyEdit(base, edited, { label: "favorite" in destination ? "收藏曲谱" : "修改分类" });
          }
          refreshLibrary();
          message(feedback(meta.title));
        });
        if (!scoped.ran) {
          message(scoped.reason === "exclusive" ? "正在执行曲库维护，请稍后重试。" : "该曲谱信息正在保存，请稍等。", true);
        }
      } catch (error) {
        message(String(error), true);
      }
    })();
  }

  async function deleteFromLibrary(id: string, active: OpenScore | null, deleteConfirmed: boolean) {
    const target = deleteConfirmed && libraryDelete?.id === id
      ? libraryDelete
      : active?.id === id
        ? toMeta(active)
        : await runReadOnly(() => invoke<LibraryScoreMeta>("peek_library_score_meta", { id }));
    if (!target) return;
    if (!deleteConfirmed) {
      setLibraryDelete(target);
      return;
    }
    const res = await runExclusive(() => scoreActivation.deleteScore(
      { id: target.id, revision: target.revision, title: target.title },
      {
        fallbackIds: () => rows.map((row) => row.id),
        onDeleted: (deletedId) => {
          setRecentSongs((items) => items.filter((item) => item.id !== deletedId));
          setLibraryDelete(undefined);
        },
      },
    ));
    if (!res.ran) message("其他任务正在进行，请稍后重试。", true);
  }

  async function backgroundAction(id: string, action: LibraryAction) {
    if ((action === "rename" || action === "category")) {
      const meta = await runReadOnly(() => invoke<LibraryScoreMeta>("peek_library_score_meta", { id }));
      if (!meta) return;
      const initialText = action === "rename" ? meta.title : (meta.category ?? "");
      setLibraryEdit({
        id: meta.id,
        revision: meta.revision,
        title: meta.title,
        artist: meta.artist ?? "",
        category: meta.category ?? "",
        kind: action,
        text: initialText,
        initialText,
      });
      return;
    }
    if ((action === "json" || action === "pack")) {
      const meta = await runReadOnly(() => invoke<LibraryScoreMeta>("peek_library_score_meta", { id }));
      if (!meta) return;
      exportFile(action === "json" ? "xianpu.json" : "xianpu.zip", {
        id: meta.id,
        revision: meta.revision,
        title: meta.title,
      });
      return;
    }
    if (action === "lyrics") {
      const loaded = await runReadOnly(async () => {
        const meta = await invoke<LibraryScoreMeta>("peek_library_score_meta", { id });
        const json = await invoke<string>("export_score", { id: meta.id, revision: meta.revision });
        const parsed = JSON.parse(json) as Score;
        return { meta, parsed };
      });
      if (!loaded) return;
      const nonEmptyExisting = loaded.parsed.Lines.filter((line) => line.Text.trim() || line.Chords.length).length;
      const initialText = loaded.parsed.Lines.map((line) =>
        line.PartTitle?.trim() ? `--- ${line.PartTitle.trim()} ---\n${line.Text}` : line.Text).join("\n");
      setLibraryEdit({
        id: loaded.meta.id,
        revision: loaded.meta.revision,
        title: loaded.meta.title,
        existingLineCount: nonEmptyExisting,
        kind: "lyrics",
        text: initialText,
        initialText,
      });
      return;
    }
  }

  async function openAndApply(id: string, action: LibraryAction, active: OpenScore | null) {
    // Same-song actions flush the inline lyric draft first; cross-song actions go through scoreActivation.
    const sameSongNeedsDraft = active?.id === id && (action === "lyrics"
      || action === "compact" || action === "shareCard" || action === "json" || action === "pack");
    if (sameSongNeedsDraft && flushLyricDraft && !(await flushLyricDraft())) return;
    const current = useSession.getState().current;
    if (current?.id !== active?.id) return;
    let target: OpenScore | undefined = current?.id === id ? current : undefined;
    if (!target) {
      if (busyRef.current || scoreActivation.isRestoring()) {
        message("其他任务正在进行，请稍后重试。", true);
        return;
      }
      const opened = await scoreActivation.openScore(id, { reason: "library" });
      if (opened.status !== "activated") return;
      target = opened.score;
    }
    if (action === "rename" || action === "category" || action === "lyrics") {
      const nonEmptyExisting = target.score.Lines.filter((line) => line.Text.trim() || line.Chords.length).length;
      const initialText = action === "rename" ? target.score.Title
        : action === "category" ? target.score.Category ?? "" : target.score.Lines.map((line) =>
          line.PartTitle?.trim() ? `--- ${line.PartTitle.trim()} ---\n${line.Text}` : line.Text).join("\n");
      setLibraryEdit({
        id: target.id,
        revision: target.revision,
        title: target.score.Title,
        artist: target.score.Artist ?? "",
        category: target.score.Category ?? "",
        existingLineCount: nonEmptyExisting,
        kind: action,
        text: initialText,
        initialText,
      });
    } else if (action === "favorite") {
      await mutate("set_score_favorite", { favorite: !target.score.Favorite }, target.score.Favorite ? "已取消收藏。" : "已收藏曲谱。");
    } else if (action === "compact") {
      compactSongLyrics(target);
    } else if (action === "json" || action === "pack") {
      exportFile(action === "json" ? "xianpu.json" : "xianpu.zip", target);
    } else if (action === "shareCard") {
      setDrawer("share");
    }
  }

  async function libraryAction(id: string, action: LibraryAction, deleteConfirmed = false) {
    const active = useSession.getState().current;
    if (action === "delete") return deleteFromLibrary(id, active, deleteConfirmed);
    if (action === "favorite" && active?.id !== id) {
      try {
        const scoped = await runScoped(`song-meta:${id}`, async () => {
          const target = await invoke<LibraryScoreMeta>("peek_library_score_meta", { id });
          const nextFav = !target.favorite;
          await sendEdit("set_score_favorite", { id: target.id, revision: target.revision, favorite: nextFav });
          refreshLibrary();
          message(nextFav ? `已收藏《${target.title || "未命名歌曲"}》。` : `已取消收藏《${target.title || "未命名歌曲"}》。`);
        });
        if (!scoped.ran) {
          message(scoped.reason === "exclusive" ? "正在执行曲库维护，请稍后重试。" : "该曲谱信息正在保存，请稍等。", true);
        }
      } catch (error) {
        message(String(error), true);
      }
      return;
    }
    if (action === "shareCode") {
      if (active?.id === id && !checkPublishedScore()) return;
      await runReadOnly(async () => {
        await writeShareClipboard(async () => {
          if (active?.id === id) return encodeStealthMessage(active.score);
          const target = await invoke<LibraryScoreMeta>("peek_library_score_meta", { id });
          const json = await invoke<string>("export_score", { id: target.id, revision: target.revision });
          return encodeStealthMessage(JSON.parse(json) as Score);
        }, macosShell);
        message("已复制两行隐形口令。");
      });
      return;
    }
    if (active?.id !== id && ["rename", "category", "json", "pack", "lyrics"].includes(action)) {
      return backgroundAction(id, action);
    }
    if (action === "duplicate") {
      await scoreActivation.activateImported(
        async (seq) => {
          const res = await runExclusive(async () => {
            const latest = useSession.getState().current;
            const source = latest?.id === id
              ? latest
              : await invoke<LibraryScoreMeta>("peek_library_score_meta", { id });
            return duplicateLibraryScoreCommand(id, source.revision, seq);
          });
          if (!res.ran) {
            message("其他任务正在进行，请稍后重试。", true);
            return null;
          }
          return res.value;
        },
        {
          reason: "duplicate",
          successMessage: "已创建曲谱副本。",
        },
      );
      return;
    }
    return openAndApply(id, action, active);
  }

  return {
    newCategory,
    setNewCategory,
    libraryEdit,
    setLibraryEdit,
    hasLibraryEdit,
    libraryDelete,
    setLibraryDelete,
    createBlankScore,
    openLibraryScore,
    compactSongLyrics,
    allowLibraryDrop,
    changeLibraryCategory,
    placeLibrarySong,
    libraryAction,
  };
}
