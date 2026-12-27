import { invokeBinary } from "@/platform/binary-ipc";
import { invoke } from "@tauri-apps/api/core";
import { confirm, open as selectPath } from "@tauri-apps/plugin-dialog";
import { chooseSaveDestination as save } from "@/platform/file-dialog";
import { isAndroidUi } from "@/platform/android";
import { writeFile } from "@tauri-apps/plugin-fs";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { desktopSaveInProgress } from "@/desktop-save";
import type { ChangeEvent, Dispatch, DragEvent, MutableRefObject, SetStateAction } from "react";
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
  drawer: OverlayDrawer;
  libraryVersion: number;
  query: string;
  favoritesOnly: boolean;
  backingOnly: boolean;
  category: string;
  sort: LibrarySort;
  autoOpenedRef: MutableRefObject<boolean>;
  setQuery: Dispatch<SetStateAction<string>>;
  setFavoritesOnly: Dispatch<SetStateAction<boolean>>;
  setBackingOnly: Dispatch<SetStateAction<boolean>>;
  setCategory: Dispatch<SetStateAction<string>>;
  setDrawer: Dispatch<SetStateAction<OverlayDrawer>>;
  setOpenedVersion: Dispatch<SetStateAction<number>>;
  setPage: Dispatch<SetStateAction<number>>;
  setRecentSongs: Dispatch<SetStateAction<{ id: string; title: string }[]>>;
  perform: <T>(action: () => Promise<T>) => Promise<T | undefined>;
  mutate: (
    command: string,
    args: Record<string, unknown>,
    feedback: string | ((edited: ScoreState) => string),
  ) => Promise<Score | undefined>;
  open: (opened: OpenScore) => void;
  onCreatedBlankScore?: () => void;
  checkPublishedScore: () => boolean;
  beforeSwitchSong?: () => Promise<boolean>;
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
  drawer,
  libraryVersion,
  query,
  favoritesOnly,
  backingOnly,
  category,
  sort,
  autoOpenedRef,
  setQuery,
  setFavoritesOnly,
  setBackingOnly,
  setCategory,
  setDrawer,
  setOpenedVersion,
  setPage,
  setRecentSongs,
  perform,
  mutate,
  open,
  onCreatedBlankScore,
  checkPublishedScore,
  beforeSwitchSong,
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
    if (busy || desktopSaveInProgress() || document.visibilityState === "hidden" || automaticSnapshotInFlight.current) return;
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
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const [results, nav] = await Promise.all([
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
        ]);
        if (!cancelled) {
          setRows(results);
          setNavigation({ key: navigationKey, value: nav });
        }
      } catch (error) {
        if (!cancelled) message(String(error), true);
      }
    }, query ? 150 : 0);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [currentId, query, favoritesOnly, backingOnly, category, sort, navigationKey, message]);

  function createBlankScore() {
    void (async () => {
      if (beforeSwitchSong && !(await beforeSwitchSong())) return;
      await perform(async () => {
        const targetCategory = categories.includes(category) && category !== "未分类" ? category : "弹唱";
        const created = await invoke<OpenScore>("create_score", { category: targetCategory });
        open(created);
        setQuery("");
        setFavoritesOnly(false);
        setBackingOnly(false);
        setCategory(targetCategory);
        refreshLibrary();
        onCreatedBlankScore?.();
        message(`已在「${targetCategory}」新建曲谱。`);
      });
    })();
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
        "恢复会把曲谱和伴奏关联还原到选中时间。当前曲库会先留一份安全快照；真歌库、收集本和练功记录会合并。是否继续？",
        { title: "恢复历史快照", kind: "warning" },
      )) return;
      await maintainRealSongDeck(() => maintainDrillProgress(() => maintainNotebook(
        () => invoke("restore_library_snapshot", { id }), true,
      ), true), true);
      autoOpenedRef.current = false;
      useSession.getState().clear();
      setOpenedVersion((version) => version + 1);
      setPage(0);
      setSnapshotVersion((version) => version + 1);
      refreshLibrary();
      message("已恢复历史快照，恢复前的曲库已另存为安全快照。");
    });
  }

  function importLegacyBacking(songId: string | null = null) {
    void perform(async () => {
      const dbPath = await selectPath({
        title: "选择旧版弦笺导出的数据库备份", multiple: false,
        filters: [{ name: "旧版 SQLite 曲库备份", extensions: ["db", "sqlite", "sqlite3"] }],
      });
      if (typeof dbPath !== "string") return;
      const sourceDirectory = await selectPath({
        title: "选择旧版曲库根目录（含 assets/audio）", directory: true, multiple: false,
      });
      if (typeof sourceDirectory !== "string") return;
      const migrate = () => invoke<{
        boundIds: string[]; alreadyBound: number; unmatched: number; unavailable: number;
        independentAdded: number; independentExisting: number;
      }>("import_legacy_backing", { dbPath, sourceDirectory, songId });
      const result = songId === null ? await maintainRealSongDeck(migrate, true) : await migrate();
      refreshLibrary();
      const selected = useSession.getState().current;
      if (selected && result.boundIds.includes(selected.id)) {
        const updated = await invoke<OpenScore>("open_library_score", { id: selected.id });
        useSession.getState().open(updated);
        setOpenedVersion((value) => value + 1);
      }
      if (songId !== null) {
        message(result.boundIds.length ? "已补绑当前曲谱的旧伴奏。"
          : result.alreadyBound ? "当前曲谱已有伴奏，未覆盖。"
          : result.unavailable ? "找到了对应的旧记录，但原音频缺失或校验失败。"
          : "这份旧库没有当前曲谱的伴奏记录。");
        return;
      }
      const skipped = [
        result.alreadyBound ? `已有绑定 ${result.alreadyBound} 条` : "",
        result.unmatched ? `未匹配旧曲谱 ID ${result.unmatched} 条` : "",
        result.unavailable ? `音频缺失、校验失败或无法播放 ${result.unavailable} 条` : "",
        result.independentExisting ? `已有独立真歌 ${result.independentExisting} 首` : "",
      ].filter(Boolean);
      message(`已补绑 ${result.boundIds.length} 首曲谱的伴奏、补迁 ${result.independentAdded} 首独立真歌${skipped.length ? `；跳过：${skipped.join("，")}` : ""}。`);
    });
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

  async function confirmAndRestoreBackup(load: () => Promise<BackupSummary>) {
    if (!await confirm(
      "恢复前会先保存本机安全快照，再替换当前曲谱和伴奏。收集本、练功历史和真歌库会合并，同一张卡片或同一首真歌保留本机设置。是否继续？",
      { title: "恢复整库备份", kind: "warning" },
    )) return;
    const result = await maintainRealSongDeck(() => maintainDrillProgress(() => maintainNotebook(load, true), true), true);
    useSession.getState().clear();
    setOpenedVersion((version) => version + 1);
    setPage(0);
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
      await confirmAndRestoreBackup(() => invoke<BackupSummary>("restore_library_backup_from_path", { path }));
    });
  }

  function restoreLibraryBackup(event: ChangeEvent<HTMLInputElement>) {
    const file = takeFile(event);
    if (!file) return;
    void perform(() => confirmAndRestoreBackup(async () =>
      invokeBinary<BackupSummary>("restore_library_backup", await upload(file, 512))));
  }

  async function openLibraryScore(id: string) {
    if (useSession.getState().current?.id !== id && beforeSwitchSong && !(await beforeSwitchSong())) {
      return false;
    }
    return perform(async () => {
      open(await invoke<OpenScore>("open_library_score", { id }));
      message("已打开曲库曲谱。");
      return true;
    });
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
      const currentId = useSession.getState().current?.id ?? null;
      try {
        const result = await invoke<{ affected: number; current: ScoreState | null }>("change_library_category", {
          source, renameTo: next, currentId,
        });
        if (currentId && result.current) useSession.getState().acceptEdit(currentId, result.current);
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
    void perform(async () => {
      const active = useSession.getState().current;
      const meta: LibraryScoreMeta = active?.id === id
        ? {
            id: active.id,
            revision: active.revision,
            title: active.score.Title,
            artist: active.score.Artist ?? "",
            category: active.score.Category ?? "",
            favorite: Boolean(active.score.Favorite),
          }
        : await invoke<LibraryScoreMeta>("peek_library_score_meta", { id });
      const args = { id, revision: meta.revision };
      const edited = "favorite" in destination
        ? await invoke<ScoreState>("set_score_favorite", { ...args, favorite: true })
        : await invoke<ScoreState>("edit_score_details", { ...args, details: {
          title: meta.title,
          artist: meta.artist ?? "",
          category: destination.category === "未分类" ? "" : destination.category,
        } });
      if (useSession.getState().current?.id === id) {
        useSession.getState().acceptEdit(id, edited);
      }
      refreshLibrary();
      message("favorite" in destination ? `已收藏《${meta.title || "未命名歌曲"}》。` : `已将《${meta.title || "未命名歌曲"}》移动到「${destination.category}」。`);
    });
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
        : await perform(async () => invoke<LibraryScoreMeta>("peek_library_score_meta", { id }));
      if (target) setLibraryDelete(target);
      return;
    }
    if (action === "delete" && deleteConfirmed) {
      const target = libraryDelete?.id === id
        ? libraryDelete
        : active?.id === id
          ? toMeta(active)
          : await perform(async () => invoke<LibraryScoreMeta>("peek_library_score_meta", { id }));
      if (!target) return;
      await perform(async () => {
        const args = { id: target.id, revision: target.revision };
        await invoke("delete_library_score", args);
        setRecentSongs((items) => items.filter((item) => item.id !== target.id));
        setLibraryDelete(undefined);
        refreshLibrary();
        if (useSession.getState().current?.id === target.id) {
          useSession.getState().clear();
          const next = rows.find((row) => row.id !== target.id);
          if (next) open(await invoke<OpenScore>("open_library_score", { id: next.id }));
        }
        message(`已删除曲谱《${target.title || "未命名歌曲"}》。`);
      });
      return;
    }
    if (action === "favorite" && active?.id !== id) {
      await perform(async () => {
        const target = await invoke<LibraryScoreMeta>("peek_library_score_meta", { id });
        const nextFav = !target.favorite;
        await invoke<ScoreState>("set_score_favorite", { id: target.id, revision: target.revision, favorite: nextFav });
        refreshLibrary();
        message(nextFav ? `已收藏《${target.title || "未命名歌曲"}》。` : `已取消收藏《${target.title || "未命名歌曲"}》。`);
      });
      return;
    }
    if (action === "shareCode") {
      if (active?.id === id && !checkPublishedScore()) return;
      await perform(async () => {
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
      const meta = await perform(async () => invoke<LibraryScoreMeta>("peek_library_score_meta", { id }));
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
      const meta = await perform(async () => invoke<LibraryScoreMeta>("peek_library_score_meta", { id }));
      if (!meta) return;
      exportFile(action === "json" ? "xianpu.json" : "xianpu.zip", {
        id: meta.id,
        revision: meta.revision,
        title: meta.title,
      });
      return;
    }
    if (action === "lyrics" && active?.id !== id) {
      const loaded = await perform(async () => {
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
    // Flushing inside perform would block editLyric on the same busy guard.
    // Re-read the revision after the draft has been committed.
    const needsDraft = active?.id !== id || action === "duplicate" || action === "lyrics"
      || action === "compact" || action === "shareCard" || action === "json" || action === "pack";
    if (needsDraft && beforeSwitchSong && !(await beforeSwitchSong())) return;
    const current = useSession.getState().current;
    if (current?.id !== active?.id) return;
    if (action === "duplicate") {
      await perform(async () => {
        const source = current?.id === id ? current : await invoke<LibraryScoreMeta>("peek_library_score_meta", { id });
        open(await invoke<OpenScore>("duplicate_library_score", { id, revision: source.revision }));
        refreshLibrary();
        message("已创建曲谱副本。");
      });
      return;
    }
    const target = current?.id === id ? current : await perform(async () => {
      const selected = await invoke<OpenScore>("open_library_score", { id });
      open(selected);
      return selected;
    });
    if (!target) return;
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
