import {
  activationHeaders,
  createScoreCommand,
  duplicateLibraryScoreCommand,
  sendEdit,
} from "@/api/score-commands";
import { scoreSession } from "@/services/score-session";
import { createLatestQuery, type ScopedRunResult } from "@/services/concurrency";
import type { ActivationReason, ScoreActivation } from "@/services/score-activation";
import type { BackingBindingService } from "@/services/backing-binding";
import type { MutateScore } from "../services/score-edits";
import { invokeBinary } from "@/platform/binary-ipc";
import { invoke } from "@tauri-apps/api/core";
import { confirm, open as selectPath } from "@tauri-apps/plugin-dialog";
import { chooseSaveDestination as save } from "@/platform/file-dialog";
import { isAndroidUi } from "@/platform/android";
import { writeFile } from "@tauri-apps/plugin-fs";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { desktopSaveInProgress } from "@/desktop-save";
import type { ChangeEvent, Dispatch, DragEvent, RefObject, SetStateAction } from "react";
import { planWrittenLyricsCompaction } from "@/ai-lyrics";
import type { LibraryAction } from "@/components/library-row-menu";
import { clearGuitarSampleCache } from "@/guitar-sample-bank";
import { maintainDrillProgress } from "@/drill-progress-store";
import { maintainNotebook } from "@/notebook-store";
import { maintainRealSongDeck } from "@/real-song-deck";
import type { Score } from "@/score";
import { guitarTones, useSession, type GuitarTone, type Message, type OpenScore, type ScoreState } from "@/session";
import { encodeStealthMessage, writeShareClipboard } from "@/share-code";
import { usePlatform } from "@/platform";
import {
  librarySongDrag,
  namedUpload,
  takeFile,
  upload,
  type LibraryCategoryCount,
  type LibraryEditModal,
  type LibraryLocation,
  type LibraryScoreMeta,
  type LibrarySnapshot,
  type LibrarySort,
  type LibrarySummary,
  type OverlayDrawer,
  type SongNavigation,
  type StudioMode,
  type ToneSource,
} from "@/api/studio-types";

export interface UseLibraryAdminOptions {
  mode: StudioMode;
  currentId?: string;
  busy: boolean;
  busyRef: RefObject<boolean>;
  drawer: OverlayDrawer;
  libraryVersion: number;
  query: string;
  favoritesOnly: boolean;
  backingOnly: boolean;
  category: string;
  sort: LibrarySort;
  setQuery: Dispatch<SetStateAction<string>>;
  setFavoritesOnly: Dispatch<SetStateAction<boolean>>;
  setBackingOnly: Dispatch<SetStateAction<boolean>>;
  setCategory: Dispatch<SetStateAction<string>>;
  setDrawer: Dispatch<SetStateAction<OverlayDrawer>>;
  setOpenedVersion: Dispatch<SetStateAction<number>>;
  setRecentSongs: Dispatch<SetStateAction<{ id: string; title: string }[]>>;
  perform: <T>(action: () => Promise<T>) => Promise<T | undefined>;
  runExclusive: <T>(action: () => Promise<T>) => Promise<{ ran: false } | { ran: true; value: T }>;
  runScoped: <T>(resourceKey: string, action: () => Promise<T>) => Promise<ScopedRunResult<T>>;
  mutate: MutateScore;
  scoreActivation: ScoreActivation;
  backingBinding: BackingBindingService;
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

export function useLibraryAdmin({
  mode,
  currentId,
  busy,
  busyRef,
  drawer,
  libraryVersion,
  query,
  favoritesOnly,
  backingOnly,
  category,
  sort,
  setQuery,
  setFavoritesOnly,
  setBackingOnly,
  setCategory,
  setDrawer,
  setOpenedVersion,
  setRecentSongs,
  perform,
  runExclusive,
  runScoped,
  mutate,
  scoreActivation,
  backingBinding,
  onCreatedBlankScore,
  checkPublishedScore,
  flushLyricDraft,
  refreshLibrary,
  exportFile,
  message,
}: UseLibraryAdminOptions) {
  const { macosShell } = usePlatform();
  const [libraryLocation, setLibraryLocation] = useState<LibraryLocation>();
  const [studioTone, setStudioTone] = useState<boolean>();
  const [toneSources, setToneSources] = useState<ToneSource[]>([]);
  const [snapshotVersion, setSnapshotVersion] = useState(0);
  const [snapshots, setSnapshots] = useState<LibrarySnapshot[]>([]);
  const [selectedSnapshot, setSelectedSnapshot] = useState("");
  const [categoryCounts, setCategoryCounts] = useState<LibraryCategoryCount[]>([]);
  const [rows, setRows] = useState<LibrarySummary[]>([]);
  const [searching, setSearching] = useState(false);
  const searchQuery = useMemo(
    () => createLatestQuery<[LibrarySummary[], SongNavigation]>(setSearching),
    [],
  );
  const runReadOnly = useCallback(async <T,>(action: () => Promise<T>): Promise<T | undefined> => {
    try { return await action(); }
    catch (error) { message(String(error), true); return undefined; }
  }, [message]);
  // Never reuse previous/next IDs from a different song or a pending filter.
  const navigationKey = JSON.stringify([currentId, query, favoritesOnly, backingOnly, category, sort, libraryVersion]);
  const [navigation, setNavigation] = useState<{ key: string; value: SongNavigation }>();
  const songNavigation: SongNavigation = navigation?.key === navigationKey ? navigation.value : {
    total: 0, position: null, prevId: null, prevTitle: null, nextId: null, nextTitle: null,
  };
  const [newCategory, setNewCategory] = useState<string>();
  const [libraryEdit, setLibraryEditState] = useState<LibraryEditModal>();
  const libraryEditRef = useRef<LibraryEditModal | undefined>(undefined);
  const setLibraryEdit = useCallback((draft: LibraryEditModal | undefined) => {
    libraryEditRef.current = draft;
    setLibraryEditState(draft);
  }, []);
  const hasLibraryEdit = useCallback(() => Boolean(libraryEditRef.current), []);
  const [libraryDelete, setLibraryDelete] = useState<LibraryScoreMeta>();

  const categories = categoryCounts.map((item) => item.label);
  const libraryCount = categoryCounts.reduce((sum, item) => sum + item.songs, 0);
  const favoriteCount = categoryCounts.reduce((sum, item) => sum + item.favorites, 0);
  const backingCount = categoryCounts.reduce((sum, item) => sum + (item.backing ?? 0), 0);

  useEffect(() => {
    let cancelled = false;
    void invoke<LibraryLocation>("library_location").then((location) => {
      if (!cancelled) {
        setLibraryLocation(location);
        if (location.warning) message(location.warning, true);
      }
    }).catch((error) => { if (!cancelled) message(String(error), true); });
    return () => { cancelled = true; };
  }, [message]);

  useEffect(() => {
    if (drawer !== "settings") return;
    let cancelled = false;
    void invoke<boolean>("studio_tone_status").then((value) => { if (!cancelled) setStudioTone(value); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [drawer]);

  useEffect(() => {
    if (drawer !== "settings") return;
    let cancelled = false;
    void invoke<ToneSource[]>("soundfont_sources").then((sources) => {
      if (!cancelled) setToneSources(sources);
    }).catch((error) => { if (!cancelled) message(String(error), true); });
    return () => { cancelled = true; };
  }, [drawer, message]);

  const automaticSnapshotInFlight = useRef(false);
  const automaticSnapshotError = useRef<string | undefined>(undefined);
  const automaticSnapshotCheck = useEffectEvent(async () => {
    if (busy || scoreActivation.isSwitching() || desktopSaveInProgress() || document.visibilityState === "hidden" || automaticSnapshotInFlight.current) return;
    automaticSnapshotInFlight.current = true;
    try {
      const snapshot = await invoke<LibrarySnapshot | null>("create_library_snapshot", { manual: false });
      automaticSnapshotError.current = undefined;
      if (snapshot) setSnapshotVersion((version) => version + 1);
    } catch (error) {
      const detail = String(error);
      if (automaticSnapshotError.current !== detail) {
        automaticSnapshotError.current = detail;
        message("曲库保存不受影响，但自动历史快照未能创建：" + detail, true);
      }
    } finally {
      automaticSnapshotInFlight.current = false;
    }
  });
  // Give editing bursts time to settle. The backend decides whether any data
  // changed and persists the interval across app restarts and window sessions.
  useEffect(() => {
    const timer = window.setTimeout(() => void automaticSnapshotCheck(), 60_000);
    return () => window.clearTimeout(timer);
  }, [libraryVersion]);
  useEffect(() => {
    const timer = window.setInterval(() => void automaticSnapshotCheck(), 30 * 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (drawer !== "settings") return;
    let cancelled = false;
    void invoke<LibrarySnapshot[]>("list_library_snapshots").then((items) => {
      if (!cancelled) {
        setSnapshots(items);
        setSelectedSnapshot((id) => items.some((item) => item.id === id) ? id : items[0]?.id ?? "");
      }
    }).catch((error) => { if (!cancelled) message(String(error), true); });
    return () => { cancelled = true; };
  }, [drawer, snapshotVersion, message]);

  useEffect(() => {
    let cancelled = false;
    void invoke<LibraryCategoryCount[]>("list_library_categories").then((items) => {
      if (cancelled) return;
      setCategoryCounts(items);
      setCategory((selected) => items.some((item) => item.label === selected) ? selected : "");
    }).catch((error) => {
      if (!cancelled) message(String(error), true);
    });
    return () => { cancelled = true; };
  }, [libraryVersion, message, setCategory]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void searchQuery.run(() => Promise.all([
        invoke<LibrarySummary[]>("search_library", {
          query,
          favoritesOnly,
          backingOnly,
          category: category || null,
          sort,
        }),
        invoke<SongNavigation>("library_song_navigation", {
          currentId: currentId ?? null,
          query,
          favoritesOnly,
          backingOnly,
          category: category || null,
          sort,
        }),
      ])).then((result) => {
        if (result.stale) return;
        if (result.ok) {
          const [results, nav] = result.value;
          setRows(results);
          setNavigation({ key: navigationKey, value: nav });
        } else {
          message(String(result.error), true);
        }
      });
    }, query ? 150 : 0);
    return () => {
      clearTimeout(timer);
      searchQuery.cancel();
    };
  }, [currentId, query, favoritesOnly, backingOnly, category, sort, navigationKey, message, searchQuery]);

  function createBlankScore() {
    if (busyRef.current) {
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

  function scheduleLibraryDirectory(action: "choose" | "default" | "cancel") {
    void perform(async () => {
      let parent: string | null = null;
      if (action === "choose") {
        const picked = await selectPath({ title: "选择新曲库的上级目录（会创建独立子文件夹）", directory: true, multiple: false });
        if (typeof picked !== "string") return;
        parent = picked;
      }
      if (action !== "cancel") {
        const destination = parent ?? libraryLocation?.defaultPath ?? "默认应用目录";
        const recovering = libraryLocation?.readOnly;
        if (!await confirm(
          recovering
            ? `旧副本可能缺少迁移后的编辑。下次启动时，仅在原曲库仍不可用的情况下，才把旧副本复制到「${destination}」下的新文件夹。校验通过才切换，不覆盖原曲库。继续？`
            : `下次启动时，把当前曲库复制到「${destination}」下新建的独立文件夹。校验通过才切换，原目录和目标已有文件都不动。继续？`,
          { title: recovering ? "从旧副本恢复曲库" : "安排曲库目录迁移", kind: "warning" },
        )) return;
      }
      const result = await invoke<LibraryLocation>("schedule_library_directory", {
        parent, toDefault: action === "default",
      });
      setLibraryLocation(result);
      message(action === "cancel" ? "已取消待执行的安排。"
        : result.readOnly ? "已安排从旧副本恢复。重启时先尝试使用原曲库。"
        : "已安排迁移。重启弦笺时才会复制和切换。");
    });
  }

  const soundFontPicker = useRef<HTMLInputElement>(null);
  const pendingSoundFont = useRef<GuitarTone | null>(null);

  function acceptSoundFontUpload(event: ChangeEvent<HTMLInputElement>) {
    const file = takeFile(event);
    const tone = pendingSoundFont.current;
    pendingSoundFont.current = null;
    if (!tone || !file || busy) return;
    void perform(async () => {
      if (!/\.sf2$/i.test(file.name)) throw new Error("请选择 .sf2 音色文件，原音色未改动。");
      const bytes = await upload(file, 64);
      await invokeBinary("import_soundfont_upload", namedUpload(file.name, bytes), { headers: { "x-stringnote-tone": tone } });
      clearGuitarSampleCache();
      setToneSources(await invoke<ToneSource[]>("soundfont_sources"));
      message("已保存手机导入的自定义音色。");
    });
  }

  function changeSoundFont(tone: GuitarTone, reset = false) {
    if (!reset && isAndroidUi()) {
      if (busy) return;
      pendingSoundFont.current = tone;
      soundFontPicker.current?.click();
      return;
    }
    void perform(async () => {
      const index = guitarTones.findIndex((entry) => entry.value === tone);
      if (index < 0) return;
      const path = reset ? null : await selectPath({
        title: `选择「${guitarTones[index].label}」的 SoundFont`,
        filters: [{ name: "SoundFont 2", extensions: ["sf2"] }], multiple: false,
      });
      if (!reset && typeof path !== "string") return;
      await invoke(reset ? "reset_soundfont" : "import_soundfont", reset ? { tone } : { tone, path });
      clearGuitarSampleCache();
      setToneSources(await invoke<ToneSource[]>("soundfont_sources"));
      message(reset ? "已恢复该音色的默认值。" : "自定义音色已保存，下次试听生效。");
    });
  }

  function cleanupUnusedAudio() {
    void perform(async () => {
      const plan = await invoke<{ files: number; bytes: number; token: string }>("preview_media_cleanup");
      if (!plan.files) { message("没有可清理的冗余音频。"); return; }
      const size = (plan.bytes / 1024 / 1024).toFixed(2);
      if (!await confirm(
        `永久清理 ${plan.files} 份未被曲谱、真歌库或历史快照引用的托管音频（约 ${size} MiB）？不会删除外部原文件。`,
        { title: "清理冗余音频", kind: "warning" },
      )) return;
      const result = await invoke<{ files: number; bytes: number; failed: number }>("cleanup_unused_media", { token: plan.token });
      message(`已清理 ${result.files} 份音频，释放 ${(result.bytes / 1024 / 1024).toFixed(2)} MiB${result.failed ? `；另有 ${result.failed} 份未清理` : ""}。`, result.failed > 0);
    });
  }

  function createManualSnapshot() {
    void perform(async () => {
      await maintainRealSongDeck(() => maintainDrillProgress(() => maintainNotebook(
        () => invoke("create_library_snapshot", { manual: true }),
      )));
      setSnapshotVersion((version) => version + 1);
      message("已创建手动历史快照。");
    });
  }

  function restoreSelectedSnapshot() {
    if (!selectedSnapshot) return;
    const id = selectedSnapshot;
    void perform(async () => {
      if (!await confirm(
        "建议先在曲库外导出一份整库 ZIP 备份留底。\n\n恢复范围：替换当前曲谱、编辑历史、分类与伴奏关联；收集本、自定义和弦、练功记录与真歌库会合并保留。\n回退路径：继续前会自动生成一份「恢复前」安全快照，若结果不符可在「本机历史快照」中选该快照回退。\n\n是否继续恢复所选快照？",
        { title: "恢复历史快照", kind: "warning" },
      )) return;
      await scoreActivation.clearForRestore(
        (seq) => maintainRealSongDeck(() => maintainDrillProgress(() => maintainNotebook(
          () => invoke("restore_library_snapshot", { id, activationSeq: seq }), true,
        ), true), true),
        { allowStartupRestore: true },
      );
      setSnapshotVersion((version) => version + 1);
      refreshLibrary();
      message("已恢复历史快照，恢复前的曲库已另存为安全快照。");
    });
  }

  function importLegacyBacking(songId: string | null = null) {
    const active = useSession.getState().current;
    const scopedTarget = songId !== null
      ? (active?.id === songId ? active : null)
      : null;
    if (songId !== null && !scopedTarget) {
      message("目标曲谱已切换，请先打开对应曲谱后再补绑旧伴奏。", true);
      return;
    }
    void (async () => {
      const res = await runExclusive(() => backingBinding.bindLegacyBacking(
        scopedTarget,
        async () => {
          const picked = await selectPath({
            title: "选择旧版弦笺导出的数据库备份",
            multiple: false,
            filters: [{ name: "旧版 SQLite 曲库备份", extensions: ["db", "sqlite", "sqlite3"] }],
          });
          return typeof picked === "string" ? picked : null;
        },
        async () => {
          const picked = await selectPath({
            title: "选择旧版曲库根目录（含 assets/audio）",
            directory: true,
            multiple: false,
          });
          return typeof picked === "string" ? picked : null;
        },
      ));
      if (!res.ran) message("其他任务正在进行，请稍后重试。", true);
    })();
  }

  function exportLibraryBackup() {
    void perform(async () => {
      const path = await save({
        defaultPath: "stringnote-backup.zip",
        filters: [{ name: "弦笺整库备份", extensions: ["zip"] }],
      });
      if (!path) return;
      await maintainRealSongDeck(() => maintainDrillProgress(() => maintainNotebook(async () => {
        if (isAndroidUi()) {
          // Android's picker returns a content URI, not a desktop filesystem path.
          const archive = await invoke<ArrayBuffer>("export_library_backup");
          await writeFile(path, new Uint8Array(archive));
        } else {
          await invoke("export_library_backup_to_path", { path });
        }
      })));
      message("已导出整库备份，包含收集本、练功历史和真歌库。");
    });
  }

  type BackupSummary = { songs: number; assets: number; notebook_cards: number; drill_records: number; real_songs: number };

  async function confirmAndRestoreBackup(load: (activationSeq: number) => Promise<BackupSummary>) {
    if (!await confirm(
      "建议先将当前曲库导出为外部 ZIP 备份留底。\n\n恢复范围：替换当前曲谱、编辑历史、分类与伴奏关联；收集本、自定义和弦、练功记录与真歌库会合并（同一卡片、和弦或真歌保留本机设置）。\n回退路径：继续前会自动在「本机历史快照」保存一份「恢复前」安全快照，如需撤回可直接选它回退。\n\n是否继续恢复整库备份？",
      { title: "恢复整库备份", kind: "warning" },
    )) return;
    const result = await scoreActivation.clearForRestore(
      (seq) => maintainRealSongDeck(() => maintainDrillProgress(() => maintainNotebook(() => load(seq), true), true), true),
      { allowStartupRestore: true },
    );
    setSnapshotVersion((version) => version + 1);
    message(`已恢复整库备份，原曲库已另存为安全快照：${result.songs} 首曲谱、${result.assets} 份音频资源；收集本 ${result.notebook_cards} 张，练功记录 ${result.drill_records} 项，真歌 ${result.real_songs} 首（合并后）。`);
    refreshLibrary();
  }

  function pickDesktopLibraryBackup() {
    void perform(async () => {
      const path = await selectPath({
        title: "选择弦笺整库备份",
        multiple: false,
        filters: [{ name: "弦笺整库备份", extensions: ["zip"] }],
      });
      if (typeof path !== "string") return;
      await confirmAndRestoreBackup((seq) => invoke<BackupSummary>("restore_library_backup_from_path", { path, activationSeq: seq }));
    });
  }

  function restoreLibraryBackup(event: ChangeEvent<HTMLInputElement>) {
    const file = takeFile(event);
    if (!file) return;
    void perform(() => confirmAndRestoreBackup(async (seq) => {
      const headers = activationHeaders(seq);
      return invokeBinary<BackupSummary>(
        "restore_library_backup",
        await upload(file, 512),
        headers ? { headers } : undefined,
      );
    }));
  }

  async function openLibraryScore(id: string, reason: ActivationReason = "library") {
    if (busyRef.current) {
      message("其他任务正在进行，请稍后切换曲谱。", true);
      return false;
    }
    const outcome = await scoreActivation.openScore(id, {
      reason,
      successMessage: "已打开曲库曲谱。",
    });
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

  async function libraryAction(id: string, action: LibraryAction, deleteConfirmed = false) {
    const active = useSession.getState().current;
    const toMeta = (opened: OpenScore): LibraryScoreMeta => ({
      id: opened.id,
      revision: opened.revision,
      title: opened.score.Title,
      artist: opened.score.Artist ?? "",
      category: opened.score.Category ?? "",
      favorite: Boolean(opened.score.Favorite),
      hasBacking: Boolean(opened.backing),
    });
    if (action === "delete" && !deleteConfirmed) {
      const target = active?.id === id
        ? toMeta(active)
        : await runReadOnly(() => invoke<LibraryScoreMeta>("peek_library_score_meta", { id }));
      if (target) setLibraryDelete(target);
      return;
    }
    if (action === "delete" && deleteConfirmed) {
      const target = libraryDelete?.id === id
        ? libraryDelete
        : active?.id === id
          ? toMeta(active)
          : await runReadOnly(() => invoke<LibraryScoreMeta>("peek_library_score_meta", { id }));
      if (!target) return;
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
      return;
    }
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
    if ((action === "rename" || action === "category") && active?.id !== id) {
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
    if ((action === "json" || action === "pack") && active?.id !== id) {
      const meta = await runReadOnly(() => invoke<LibraryScoreMeta>("peek_library_score_meta", { id }));
      if (!meta) return;
      exportFile(action === "json" ? "xianpu.json" : "xianpu.zip", {
        id: meta.id,
        revision: meta.revision,
        title: meta.title,
      });
      return;
    }
    if (action === "lyrics" && active?.id !== id) {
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
    // Same-song actions flush the inline lyric draft first; cross-song actions go through scoreActivation.
    const sameSongNeedsDraft = active?.id === id && (action === "lyrics"
      || action === "compact" || action === "shareCard" || action === "json" || action === "pack");
    if (sameSongNeedsDraft && flushLyricDraft && !(await flushLyricDraft())) return;
    const current = useSession.getState().current;
    if (current?.id !== active?.id) return;
    let target: OpenScore | undefined = current?.id === id ? current : undefined;
    if (!target) {
      if (busyRef.current) {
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

  return {
    libraryLocation,
    studioTone,
    setStudioTone,
    toneSources,
    setSnapshotVersion,
    snapshots,
    selectedSnapshot,
    setSelectedSnapshot,
    categoryCounts,
    categories,
    libraryCount,
    favoriteCount,
    backingCount,
    rows,
    searching,
    songNavigation,
    newCategory,
    setNewCategory,
    libraryEdit,
    setLibraryEdit,
    hasLibraryEdit,
    libraryDelete,
    setLibraryDelete,
    createBlankScore,
    scheduleLibraryDirectory,
    changeSoundFont,
    soundFontPicker,
    acceptSoundFontUpload,
    cleanupUnusedAudio,
    createManualSnapshot,
    restoreSelectedSnapshot,
    importLegacyBacking,
    exportLibraryBackup,
    pickDesktopLibraryBackup,
    restoreLibraryBackup,
    openLibraryScore,
    compactSongLyrics,
    allowLibraryDrop,
    changeLibraryCategory,
    placeLibrarySong,
    libraryAction,
  };
}
