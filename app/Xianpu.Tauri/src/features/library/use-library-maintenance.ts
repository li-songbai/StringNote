import { activationHeaders } from "@/api/score-commands";
import type { BackingBindingService } from "@/services/backing-binding";
import type { ScoreActivation } from "@/services/score-activation";
import { invokeBinary } from "@/platform/binary-ipc";
import { invoke } from "@tauri-apps/api/core";
import { confirm, open as selectPath } from "@tauri-apps/plugin-dialog";
import { chooseSaveDestination as save } from "@/platform/file-dialog";
import { isAndroidUi } from "@/platform/android";
import { writeFile } from "@tauri-apps/plugin-fs";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import { desktopSaveInProgress } from "@/desktop-save";
import { clearGuitarSampleCache } from "@/guitar-sample-bank";
import { maintainDrillProgress } from "@/drill-progress-store";
import { maintainNotebook } from "@/notebook-store";
import { maintainRealSongDeck } from "@/real-song-deck";
import { guitarTones, useSession, type GuitarTone, type Message } from "@/session";
import {
  namedUpload,
  takeFile,
  upload,
  type LibraryLocation,
  type LibrarySnapshot,
  type OverlayDrawer,
  type ToneSource,
} from "@/api/studio-types";

export interface UseLibraryMaintenanceOptions {
  busy: boolean;
  drawer: OverlayDrawer;
  libraryVersion: number;
  perform: <T>(action: () => Promise<T>) => Promise<T | undefined>;
  runExclusive: <T>(action: () => Promise<T>) => Promise<{ ran: false } | { ran: true; value: T }>;
  scoreActivation: ScoreActivation;
  backingBinding: BackingBindingService;
  refreshLibrary: () => void;
  message: Message;
}

type BackupSummary = {
  songs: number;
  assets: number;
  notebook_cards: number;
  drill_records: number;
  real_songs: number;
};

/**
 * Library maintenance domain:
 * - library storage path & scheduled directory migration
 * - automatic & manual snapshots
 * - full-library ZIP export / restore (via shared `scoreActivation.clearForRestore`)
 * - unused managed media cleanup, legacy backing import, SoundFont tone management
 */
export function useLibraryMaintenance({
  busy,
  drawer,
  libraryVersion,
  perform,
  runExclusive,
  scoreActivation,
  backingBinding,
  refreshLibrary,
  message,
}: UseLibraryMaintenanceOptions) {
  const [libraryLocation, setLibraryLocation] = useState<LibraryLocation>();
  const [studioTone, setStudioTone] = useState<boolean>();
  const [toneSources, setToneSources] = useState<ToneSource[]>([]);
  const [snapshotVersion, setSnapshotVersion] = useState(0);
  const [snapshots, setSnapshots] = useState<LibrarySnapshot[]>([]);
  const [selectedSnapshot, setSelectedSnapshot] = useState("");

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

  return {
    libraryLocation,
    studioTone,
    setStudioTone,
    toneSources,
    setSnapshotVersion,
    snapshots,
    selectedSnapshot,
    setSelectedSnapshot,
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
  };
}
