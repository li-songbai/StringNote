import {
  restoreLibraryBackupCommand,
  restoreLibraryBackupFromPathCommand,
  restoreLibrarySnapshotCommand,
} from "@/api/score-commands";
import type {
  LibraryRestoreBackupResult,
  LibraryRestoreSnapshotResult,
} from "@/api/ipc-types";
import type { BackingBindingService } from "@/services/backing-binding";
import type {
  LibraryRestoreOutcome,
  NativeRestoreCommitPayload,
  RestoreAuxiliaryTask,
  RestoreRefreshFailure,
  ScoreActivation,
} from "@/services/score-activation";
import { invokeBinary } from "@/platform/binary-ipc";
import { invoke } from "@tauri-apps/api/core";
import { confirm, open as selectPath } from "@tauri-apps/plugin-dialog";
import { chooseSaveDestination as save } from "@/platform/file-dialog";
import { isAndroidUi } from "@/platform/android";
import { writeFile } from "@tauri-apps/plugin-fs";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { ChangeEvent, RefObject } from "react";
import { desktopSaveInProgress } from "@/desktop-save";
import { clearGuitarSampleCache } from "@/guitar-sample-bank";
import {
  invalidateDrillProgressForRestore,
  maintainDrillProgress,
  prepareDrillProgressForRestore,
  reloadDrillProgressAfterRestore,
} from "@/drill-progress-store";
import {
  invalidateNotebookForRestore,
  maintainNotebook,
  prepareNotebookForRestore,
  reloadNotebookAfterRestore,
  unlockNotebookAfterRestore,
} from "@/notebook-store";
import {
  invalidateRealSongDeckForRestore,
  maintainRealSongDeck,
  prepareRealSongDeckForRestore,
  reloadRealSongDeckAfterRestore,
} from "@/real-song-deck";
import { guitarTones, toneCategoryForKey, useSession, type GuitarTone, type Message, type ToneCategory } from "@/session";
import { refreshSharedToneCatalog } from "@/tone-catalog";
import {
  namedUpload,
  takeFile,
  upload,
  type LibraryLocation,
  type LibrarySnapshot,
  type OverlayDrawer,
  type ToneSource,
} from "@/api/studio-types";

export interface RestorePartialFailureItem {
  key: string;
  label: string;
  error: string;
}

export interface UseLibraryMaintenanceOptions {
  busy: boolean;
  busyRef: RefObject<boolean>;
  drawer: OverlayDrawer;
  libraryVersion: number;
  perform: <T>(action: () => Promise<T>, intent?: "reconcile-restore") => Promise<T | undefined>;
  runExclusive: <T>(action: () => Promise<T>) => Promise<{ ran: false } | { ran: true; value: T }>;
  scoreActivation: ScoreActivation;
  backingBinding: BackingBindingService;
  prepareLibraryRestore?: () => Promise<boolean>;
  recheckRestoreDrafts?: () => Promise<boolean>;
  discardArrangementDraft?: () => void;
  refreshLibrary: () => void;
  composeTone?: GuitarTone;
  onChangeGuitarTone?: (tone: GuitarTone) => void;
  message: Message;
}

/**
 * Library maintenance domain:
 * - library storage path & scheduled directory migration
 * - automatic & manual snapshots
 * - full-library ZIP export / restore (via shared staged `scoreActivation.runLibraryRestore`)
 * - unused managed media cleanup, legacy backing import, SoundFont tone management
 */
export function useLibraryMaintenance({
  busy,
  busyRef,
  drawer,
  libraryVersion,
  perform,
  runExclusive,
  scoreActivation,
  backingBinding,
  prepareLibraryRestore,
  recheckRestoreDrafts,
  discardArrangementDraft,
  refreshLibrary,
  composeTone,
  onChangeGuitarTone,
  message,
}: UseLibraryMaintenanceOptions) {
  const [libraryLocation, setLibraryLocation] = useState<LibraryLocation>();
  const [studioTone, setStudioTone] = useState<boolean>();
  const [toneSources, setToneSources] = useState<ToneSource[]>([]);
  const [snapshotVersion, setSnapshotVersion] = useState(0);
  const [snapshots, setSnapshots] = useState<LibrarySnapshot[]>([]);
  const [selectedSnapshot, setSelectedSnapshot] = useState("");
  const [restoreRefreshFailures, setRestoreRefreshFailures] = useState<RestorePartialFailureItem[]>([]);
  const [uncertainRestoreError, setUncertainRestoreError] = useState<string | null>(null);
  const retryFailedRefreshesRef = useRef<(() => Promise<RestoreRefreshFailure[]>) | null>(null);
  const reconcileUncertainRef = useRef<(() => Promise<LibraryRestoreOutcome<NativeRestoreCommitPayload>>) | null>(null);
  const restoreInFlightRef = useRef(false);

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
  const pendingSoundFont = useRef<ToneCategory | null>(null);

  const syncActiveToneAfterQuickSlot = (category: ToneCategory, reset: boolean) => {
    if (!onChangeGuitarTone || !composeTone) return;
    if (toneCategoryForKey(composeTone) !== category) return;
    onChangeGuitarTone(reset ? category : `usr-slot-${category}`);
  };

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
      await refreshSharedToneCatalog();
      syncActiveToneAfterQuickSlot(tone, false);
      message("已保存手机导入的自定义音色。");
    });
  }

  function changeSoundFont(tone: GuitarTone, reset = false) {
    const category = toneCategoryForKey(tone);
    if (!reset && isAndroidUi()) {
      if (busy) return;
      pendingSoundFont.current = category;
      soundFontPicker.current?.click();
      return;
    }
    void perform(async () => {
      const index = guitarTones.findIndex((entry) => entry.value === category);
      if (index < 0) return;
      const path = reset ? null : await selectPath({
        title: `选择「${guitarTones[index].label}」的 SoundFont`,
        filters: [{ name: "SoundFont 2", extensions: ["sf2"] }], multiple: false,
      });
      if (!reset && typeof path !== "string") return;
      await invoke(reset ? "reset_soundfont" : "import_soundfont", reset ? { tone: category } : { tone: category, path });
      clearGuitarSampleCache();
      setToneSources(await invoke<ToneSource[]>("soundfont_sources"));
      await refreshSharedToneCatalog();
      syncActiveToneAfterQuickSlot(category, reset);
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

  function buildRestoreAuxiliaryTasks(): RestoreAuxiliaryTask[] {
    return [
      {
        key: "realSongDeck",
        label: "真歌库",
        prepare: prepareRealSongDeckForRestore,
        invalidateCache: invalidateRealSongDeckForRestore,
        refresh: async () => { await reloadRealSongDeckAfterRestore(); },
      },
      {
        key: "drillProgress",
        label: "练功记录",
        prepare: prepareDrillProgressForRestore,
        invalidateCache: invalidateDrillProgressForRestore,
        refresh: reloadDrillProgressAfterRestore,
      },
      {
        key: "notebook",
        label: "收集本",
        prepare: prepareNotebookForRestore,
        invalidateCache: invalidateNotebookForRestore,
        refresh: reloadNotebookAfterRestore,
        cleanup: unlockNotebookAfterRestore,
      },
    ];
  }

  function toPartialFailureItems(failures: RestoreRefreshFailure[]): RestorePartialFailureItem[] {
    return failures.map((item) => ({
      key: item.key,
      label: item.label,
      error: item.error.message,
    }));
  }

  function applyRestoreOutcome<T extends NativeRestoreCommitPayload>(
    outcome: LibraryRestoreOutcome<T>,
    formatCommitSuccess: (result: T) => string,
  ) {
    if (outcome.status === "cancelled") {
      return;
    }

    if (outcome.status === "pre_commit_failed") {
      message(outcome.error.message, true);
      return;
    }

    if (outcome.status === "uncertain_pending") {
      retryFailedRefreshesRef.current = null;
      setRestoreRefreshFailures([]);
      reconcileUncertainRef.current = outcome.reconcile;
      const notice = `恢复请求回包中断，暂时无法核对原生状态，已暂停基于旧会话的写入（${outcome.error.message}）。请点击「核对曲库状态」，切勿盲目重复恢复。`;
      setUncertainRestoreError(notice);
      message(notice, true);
      return;
    }

    reconcileUncertainRef.current = null;
    setUncertainRestoreError(null);

    if (outcome.status === "uncertain_reconciled") {
      const items = toPartialFailureItems(outcome.failedRefreshes);
      setRestoreRefreshFailures(items);
      retryFailedRefreshesRef.current = items.length ? outcome.retryFailedRefreshes : null;
      const failedLabels = items.map((item) => item.label).join("、");
      const baseNotice = outcome.nativeChanged
        ? "恢复请求回包中断，核对发现曲库或播放状态已变更，已清空旧会话并刷新曲库，请核对内容与安全快照后再操作。"
        : "恢复请求回包中断，已重新核对当前曲库与播放对象；请确认曲库内容后再决定是否重新恢复。";
      message(
        items.length
          ? `${baseNotice} 另有部分数据加载失败（${failedLabels}），可点击「重试加载失败项」。`
          : baseNotice,
        true,
      );
      return;
    }

    // Committed restore outcome:
    const items = toPartialFailureItems(outcome.failedRefreshes);
    setRestoreRefreshFailures(items);
    retryFailedRefreshesRef.current = items.length ? outcome.retryFailedRefreshes : null;
    const warnings: string[] = [];
    if (outcome.playbackCleanupWarning) {
      warnings.push(outcome.playbackCleanupWarning);
    }
    if (items.length) {
      const failedLabels = items.map((item) => item.label).join("、");
      warnings.push(`部分数据加载失败（${failedLabels}），可点击「重试加载失败项」，无需重复恢复曲库。`);
    }
    if (warnings.length) {
      message(`曲库已恢复，${warnings.join("；")}`, true);
      return;
    }
    message(formatCommitSuccess(outcome.result));
  }

  function retryFailedRestoreRefreshes() {
    const retry = retryFailedRefreshesRef.current;
    if (!retry) return;
    void perform(async () => {
      const remaining = await retry();
      const items = toPartialFailureItems(remaining);
      setRestoreRefreshFailures(items);
      if (items.length) {
        retryFailedRefreshesRef.current = retry;
        const labels = items.map((item) => item.label).join("、");
        message(`曲库已恢复，仍有部分数据加载失败（${labels}），请稍后重试加载失败项。`, true);
      } else {
        retryFailedRefreshesRef.current = null;
        message("已重新加载恢复后的附属数据。");
      }
    });
  }

  function reconcileUncertainRestore() {
    const reconcile = reconcileUncertainRef.current;
    if (!reconcile) return;
    void perform(async () => {
      const outcome = await reconcile();
      applyRestoreOutcome(outcome, () => "已核对曲库状态。");
    }, "reconcile-restore");
  }

  /**
   * Shared pre-lock draft protection, single-flight confirmation, and exclusive execution
   * across ALL three restore entrypoints (local snapshot, desktop ZIP path, Android ZIP upload):
   * 1. Single-flight ref prevents duplicate confirmations / duplicate native restores.
   * 2. Source selection (when needed) runs before touching drafts.
   * 3. Pending lyric draft flush & edit-modal check run OUTSIDE `runExclusive` so saving
   *    the draft never deadlocks against the workspace exclusive barrier (R8).
   * 4. Final confirmation displays replace scope, safety snapshot, and rollback path;
   *    unapplied arrangement edits are NOT discarded unless final confirmation succeeds
   *    and the exclusive restore lock is acquired.
   */
  async function runProtectedRestore<TSource, TResult extends NativeRestoreCommitPayload>(options: {
    pickSource?: () => Promise<TSource | null>;
    confirmTitle: string;
    confirmBody: string;
    prepareBeforeCommit?: (source: TSource) => Promise<void>;
    commitRestore: (source: TSource, activationSeq: number) => Promise<TResult>;
    formatCommitSuccess: (result: TResult) => string;
  }) {
    if (restoreInFlightRef.current || scoreActivation.isRestoring()) {
      return;
    }
    if (busyRef.current) {
      message("其他任务正在进行，请稍后重试。", true);
      return;
    }
    restoreInFlightRef.current = true;
    try {
      const source = options.pickSource
        ? await options.pickSource()
        : (undefined as TSource);
      if (source === null) return;

      if (prepareLibraryRestore && !(await prepareLibraryRestore())) {
        return;
      }

      const confirmed = await confirm(options.confirmBody, {
        title: options.confirmTitle,
        kind: "warning",
      });
      if (!confirmed) return;

      if (recheckRestoreDrafts && !(await recheckRestoreDrafts())) {
        return;
      }

      const exclusive = await runExclusive(async () => {
        discardArrangementDraft?.();
        return scoreActivation.runLibraryRestore<TResult>({
          skipDraftCheck: Boolean(prepareLibraryRestore),
          prepareBeforeCommit: options.prepareBeforeCommit
            ? () => options.prepareBeforeCommit!(source)
            : undefined,
          auxiliaryTasks: buildRestoreAuxiliaryTasks(),
          commitRestore: (seq) => options.commitRestore(source, seq),
          allowStartupRestore: true,
          onRefreshLibrary: refreshLibrary,
          onRefreshSnapshots: () => setSnapshotVersion((version) => version + 1),
        });
      });
      if (!exclusive.ran) {
        message("其他任务正在进行，请稍后重试。", true);
        return;
      }
      applyRestoreOutcome(exclusive.value, options.formatCommitSuccess);
    } catch (error) {
      message(String(error), true);
    } finally {
      restoreInFlightRef.current = false;
    }
  }

  function restoreSelectedSnapshot() {
    if (!selectedSnapshot) return;
    const id = selectedSnapshot;
    void runProtectedRestore<string, LibraryRestoreSnapshotResult>({
      pickSource: async () => id,
      confirmTitle: "恢复历史快照",
      confirmBody:
        "建议先在曲库外导出一份整库 ZIP 备份留底。\n\n恢复范围：替换当前曲谱、编辑历史、分类与伴奏关联；收集本、自定义和弦、练功记录与真歌库会合并保留。\n回退路径：继续前会自动生成一份「恢复前」安全快照，若结果不符可在「本机历史快照」中选该快照回退。\n\n是否继续恢复所选快照？",
      commitRestore: (snapshotId, seq) => restoreLibrarySnapshotCommand(snapshotId, seq),
      formatCommitSuccess: () => "已恢复历史快照，恢复前的曲库已另存为安全快照。",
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

  const BACKUP_RESTORE_CONFIRM_BODY =
    "建议先将当前曲库导出为外部 ZIP 备份留底。\n\n恢复范围：替换当前曲谱、编辑历史、分类与伴奏关联；收集本、自定义和弦、练功记录与真歌库会合并（同一卡片、和弦或真歌保留本机设置）。\n回退路径：继续前会自动在「本机历史快照」保存一份「恢复前」安全快照，如需撤回可直接选它回退。\n\n是否继续恢复整库备份？";

  const formatBackupRestoreSuccess = (result: LibraryRestoreBackupResult) =>
    `已恢复整库备份，原曲库已另存为安全快照：${result.songs} 首曲谱、${result.assets} 份音频资源；收集本 ${result.notebook_cards} 张，练功记录 ${result.drill_records} 项，真歌 ${result.real_songs} 首（合并后）。`;

  function pickDesktopLibraryBackup() {
    void runProtectedRestore<string, LibraryRestoreBackupResult>({
      pickSource: async () => {
        const path = await selectPath({
          title: "选择弦笺整库备份",
          multiple: false,
          filters: [{ name: "弦笺整库备份", extensions: ["zip"] }],
        });
        return typeof path === "string" ? path : null;
      },
      confirmTitle: "恢复整库备份",
      confirmBody: BACKUP_RESTORE_CONFIRM_BODY,
      commitRestore: (path, seq) => restoreLibraryBackupFromPathCommand(path, seq),
      formatCommitSuccess: formatBackupRestoreSuccess,
    });
  }

  function restoreLibraryBackup(event: ChangeEvent<HTMLInputElement>) {
    const file = takeFile(event);
    if (!file) return;
    let bytes: ArrayBuffer | null = null;
    void runProtectedRestore<File, LibraryRestoreBackupResult>({
      pickSource: async () => file,
      confirmTitle: "恢复整库备份",
      confirmBody: BACKUP_RESTORE_CONFIRM_BODY,
      prepareBeforeCommit: async (selectedFile) => {
        bytes = await upload(selectedFile, 512);
      },
      commitRestore: (_selectedFile, seq) => restoreLibraryBackupCommand(bytes!, seq),
      formatCommitSuccess: formatBackupRestoreSuccess,
    });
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
    restoreRefreshFailures,
    retryFailedRestoreRefreshes,
    uncertainRestoreError,
    reconcileUncertainRestore,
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
