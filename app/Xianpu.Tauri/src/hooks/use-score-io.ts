import {
  activationHeaders,
  androidImportIncomingCommand,
  importLyricsBytesCommand,
  importScoreBytesCommand,
  openLibraryScoreCommand,
} from "@/api/score-commands";
import { scoreSession } from "@/services/score-session";
import type { ScoreActivation } from "@/services/score-activation";
import {
  createBackingBinding,
  type BackingBindingService,
  type LegacyBackingImportResult,
} from "@/services/backing-binding";
import { classifyIoError } from "@/services/io-errors";
import {
  buildExportTarget,
  createScoreExport,
  type ExportFormat,
} from "@/services/score-export";
import {
  createScoreImport,
  type ImportPipelineOutcome,
  type ScoreImportService,
} from "@/services/score-import";
import { rememberedCueByScore } from "@/components/backing/backing-utils";
import { invokeBinary } from "@/platform/binary-ipc";
import { invoke } from "@tauri-apps/api/core";
import { confirm } from "@tauri-apps/plugin-dialog";
import { chooseSaveDestination as save } from "@/platform/file-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import { useCallback, useMemo, useRef, useState } from "react";
import type { ChangeEvent, Dispatch, RefObject, SetStateAction } from "react";
import type { GuitarProImport } from "@/guitar-pro";
import type { DeckBridgeInput } from "@/real-song-deck";
import type { LyricMidiPitches, TabMidiStep } from "@/midi-export";
import { canvasPng, renderPdf } from "@/print";
import { drawScore, type Score, type ScoreLayout } from "@/score";
import { useSession, type Message, type OpenScore } from "@/session";
import { decodeShareInput, embedScoreInPng, looksLikeShareInput } from "@/share-code";
import { namedUpload, takeFile, upload } from "@/api/studio-types";
import { isAndroidUi } from "@/platform/android";
import { usePlatform } from "@/platform";
import { maintainRealSongDeck } from "@/real-song-deck";

export interface UseScoreIoOptions {
  current: OpenScore | null;
  busyRef: RefObject<boolean>;
  beforeImport: () => Promise<boolean>;
  checkPublishedScore: () => boolean;
  printLayout?: ScoreLayout;
  diagramsPending: boolean;
  perform: <T>(action: () => Promise<T>) => Promise<T | undefined>;
  runExclusive: <T>(action: () => Promise<T>) => Promise<{ ran: false } | { ran: true; value: T }>;
  scoreActivation: ScoreActivation;
  onOpenGpPractice: (opened: OpenScore) => void;
  onOpenPracticePack?: (opened: OpenScore) => void;
  refreshLibrary: () => void;
  setMenu: Dispatch<SetStateAction<"none" | "import" | "export">>;
  setQuery: Dispatch<SetStateAction<string>>;
  setFavoritesOnly: Dispatch<SetStateAction<boolean>>;
  setCategory: Dispatch<SetStateAction<string>>;
  setOpenedVersion: Dispatch<SetStateAction<number>>;
  message: Message;
}

export function useScoreIo({
  checkPublishedScore,
  busyRef,
  beforeImport,
  current,
  printLayout,
  diagramsPending,
  perform,
  runExclusive,
  scoreActivation,
  onOpenGpPractice,
  onOpenPracticePack,
  refreshLibrary,
  setMenu,
  setQuery,
  setFavoritesOnly,
  setCategory,
  setOpenedVersion,
  message,
}: UseScoreIoOptions) {
  const [guitarPro, setGuitarPro] = useState<GuitarProImport>();
  const androidIncomingInFlight = useRef(false);
  const pendingBackingTargetRef = useRef<OpenScore | null>(null);
  const { macosShell } = usePlatform();

  const servicePortsRef = useRef({
    checkPublishedScore,
    refreshLibrary,
    setOpenedVersion,
    message,
    runExclusive,
  });
  servicePortsRef.current = {
    checkPublishedScore,
    refreshLibrary,
    setOpenedVersion,
    message,
    runExclusive,
  };

  const scoreImport: ScoreImportService = useMemo(() => createScoreImport({
    activation: scoreActivation,
    isBusy: () => busyRef.current,
    runExclusive: (action) => servicePortsRef.current.runExclusive(action),
    message: (text, error) => servicePortsRef.current.message(text, error),
  }), [busyRef, scoreActivation]);

  const scoreExport = useMemo(() => createScoreExport({
    getCurrentScoreId: () => useSession.getState().current?.id ?? null,
    isPublishedReady: (targetId) => (
      targetId === useSession.getState().current?.id
        ? servicePortsRef.current.checkPublishedScore()
        : true
    ),
    chooseSavePath: async ({ defaultPath, filter }) => {
      const picked = await save({ defaultPath, filters: [filter] });
      return picked || null;
    },
    writeFile: (path, bytes) => writeFile(path, bytes),
    exportScoreJson: (id, revision) => invoke<string>("export_score", { id, revision }),
    exportPracticePack: (id, revision) => invoke<ArrayBuffer>("export_practice_pack", { id, revision }),
    androidSharePack: (id, revision) => invoke<void>("android_share_pack", { id, revision }),
    loadTabMidiSteps: (id, revision, section) => invoke<TabMidiStep[]>("tab_midi_steps", { id, revision, section }),
    loadLyricMidiPitches: (id, revision) => invoke<LyricMidiPitches>("lyric_midi_pitches", { id, revision }),
    encodeMidi: async (score, playback, pitches) => {
      const { exportScoreMidi, unrecognizedLyricChords } = await import("@/midi-export");
      return {
        bytes: exportScoreMidi(score, playback, pitches),
        missingChords: unrecognizedLyricChords(score, pitches),
      };
    },
    renderPng: async (layout, score) => {
      const output = document.createElement("canvas");
      drawScore(output, layout);
      const rawPng = new Uint8Array(await (await canvasPng(output)).arrayBuffer());
      return embedScoreInPng(rawPng, score);
    },
    renderPdf: (layout, onProgress) => renderPdf(layout, (index) => onProgress(index, layout.pages.length)),
    message: (text, error) => servicePortsRef.current.message(text, error),
  }), []);

  const backingBinding: BackingBindingService = useMemo(() => createBackingBinding({
    session: scoreSession,
    confirm: (text, title) => confirm(text, { title, kind: "warning" }),
    attachBacking: (target, filename, bytes) => invokeBinary<OpenScore>(
      "attach_backing",
      namedUpload(filename, bytes),
      { headers: { "x-score-id": target.id, "x-score-revision": String(target.revision) } },
    ),
    detachBacking: (target) => invoke<OpenScore>("detach_backing", {
      id: target.id,
      revision: target.revision,
    }),
    bindDeckBacking: (target, payload) => {
      const header = JSON.stringify({
        filename: payload.filename,
        target: { id: target.id, revision: target.revision },
        loopRange: payload.loopRange,
        speed: payload.speed,
        tonic: payload.tonic ?? null,
        minor: payload.minor,
      });
      return invokeBinary<OpenScore>("bind_deck_track", namedUpload(header, payload.bytes));
    },
    importLegacyBacking: (dbPath, sourceDirectory, songId) => {
      const migrate = () => invoke<LegacyBackingImportResult>("import_legacy_backing", {
        dbPath,
        sourceDirectory,
        songId,
      });
      return songId === null ? maintainRealSongDeck(migrate, true) : migrate();
    },
    reloadActiveScore: async (base) => {
      const outcome = await scoreActivation.refreshActiveScore(
        base,
        (seq) => openLibraryScoreCommand(base.id, seq),
      );
      return outcome.status === "refreshed"
        ? { refreshed: true, score: outcome.score }
        : { refreshed: false };
    },
    onBackingApplied: (scoreId) => {
      rememberedCueByScore.delete(scoreId);
      servicePortsRef.current.setOpenedVersion((version) => version + 1);
    },
    onRefreshLibrary: () => servicePortsRef.current.refreshLibrary(),
    message: (text, error) => servicePortsRef.current.message(text, error),
  }), [scoreActivation]);

  const importScoreObject = useCallback(async (
    incoming: Score,
    options: {
      successMessage: string;
      onCommitted?: (opened: OpenScore) => void;
      onSavedNotActivated?: () => void;
      inlineErrors?: boolean;
    },
  ): Promise<ImportPipelineOutcome> => scoreImport.runImport({
    reason: "import",
    inlineErrors: options.inlineErrors,
    persist: (_prepared, seq) => {
      const bytes = new TextEncoder().encode(JSON.stringify(incoming));
      return importScoreBytesCommand(bytes, seq);
    },
    successMessage: options.successMessage,
    onCommitted: options.onCommitted,
    onSavedNotActivated: options.onSavedNotActivated,
  }), [scoreImport]);

  async function importLegacyBytes(bytes: Awaited<ReturnType<typeof upload>>) {
    const result = await invokeBinary<{
      added: number;
      skipped: number;
      backing_tracks: number;
      first_added_id: string | null;
      wal_mode?: boolean;
    }>("import_legacy_library", bytes);
    setQuery("");
    setFavoritesOnly(false);
    setCategory("");
    refreshLibrary();
    if (result.first_added_id) {
      await scoreActivation.openScore(result.first_added_id, {
        skipDraftCheck: true,
        reason: "legacyImport",
      });
    }
    const tracks = result.backing_tracks ? `。发现 ${result.backing_tracks} 条旧音频记录，可到设置中补绑旧版伴奏` : "";
    const walTip = result.wal_mode
      ? "（提示：检测到直接读取了 WAL 运行库，建议先关闭旧版或使用旧版「导出备份」以免遗漏未落盘改动）"
      : "";
    message(`已导入 ${result.added} 首，跳过 ${result.skipped} 首已导入曲谱${tracks}。${walTip}`);
  }

  async function importGuitarProTrack(imported: GuitarProImport, index: number) {
    await scoreImport.runImport({
      reason: "import",
      parseStage: "parse",
      preflight: async () => {
        const { convertGuitarPro } = await import("@/guitar-pro");
        return convertGuitarPro(imported, imported.tracks[index]);
      },
      persist: (converted, seq) => importScoreBytesCommand(converted.bytes, seq),
      onCommitted: (opened) => {
        setGuitarPro(undefined);
        onOpenGpPractice(opened);
      },
      onSavedNotActivated: () => setGuitarPro(undefined),
      successMessage: (opened, converted) => [
        `已导入 ${opened.score.Title || imported.name}。点击小节，再按住 Shift 点击另一小节即可选取循环。`,
        ...converted.warnings,
      ].join(" "),
    });
  }

  async function importFile(file: File) {
    if (busyRef.current || scoreImport.isImporting()) {
      message("其他任务正在进行，请稍后重试。", true);
      return;
    }
    if (/\.(gp[345]|gpx|gp)$/i.test(file.name)) {
      const loaded = await perform(async () => {
        setGuitarPro(undefined);
        const bytes = await upload(file, 16);
        const { loadGuitarPro } = await import("@/guitar-pro");
        return loadGuitarPro(bytes, file.name);
      });
      if (!loaded) return;
      if (loaded.tracks.length === 1) {
        await importGuitarProTrack(loaded, 0);
      } else {
        setGuitarPro(loaded);
        message("请选择要导入的 Guitar Pro 轨道。");
      }
      return;
    }
    if (/\.db$/i.test(file.name)) {
      if (!(await beforeImport())) return;
      void perform(async () => {
        setGuitarPro(undefined);
        await importLegacyBytes(await upload(file, 128));
      });
      return;
    }
    if (/\.json$/i.test(file.name)) {
      const precheck = await perform(async () => {
        const bytes = await upload(file, 64);
        let document: unknown;
        try {
          document = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes)));
        } catch {
          // Let the shared importer report the same format error as a native file open.
        }
        const isLegacy = Boolean(
          document && typeof document === "object" && (Object.hasOwn(document, "Songs") || Object.hasOwn(document, "songs")),
        );
        return { bytes, isLegacy };
      });
      if (!precheck) return;
      if (precheck.isLegacy) {
        if (!(await beforeImport())) return;
        void perform(async () => {
          setGuitarPro(undefined);
          await importLegacyBytes(precheck.bytes);
        });
        return;
      }
      await scoreImport.runImport({
        reason: "import",
        persist: (_prepared, seq) => {
          setGuitarPro(undefined);
          return importScoreBytesCommand(precheck.bytes, seq);
        },
        successMessage: `已打开 ${file.name}，并存入曲库。`,
      });
      return;
    }
    if (/\.(png|jpe?g|webp)$/i.test(file.name)) {
      await scoreImport.runImport({
        reason: "import",
        parseStage: "parse",
        preflight: async () => {
          setGuitarPro(undefined);
          const bytes = new Uint8Array(await upload(file, 32));
          const { decodeScoreFromImageBytes } = await import("@/share-card");
          return decodeScoreFromImageBytes(bytes, file.type || "image/png");
        },
        persist: (extracted, seq) => importScoreBytesCommand(
          new TextEncoder().encode(JSON.stringify(extracted)),
          seq,
        ),
        successMessage: (_opened, extracted) => `已从图片还原曲谱《${extracted.Title || file.name}》，并存入曲库。`,
      });
      return;
    }
    const lyric = /\.(lrc|txt)$/i.test(file.name);
    await scoreImport.runImport({
      reason: "import",
      parseStage: "read",
      preflight: async () => {
        setGuitarPro(undefined);
        const bytes = await upload(file, lyric ? 2 : 64);
        if (lyric) {
          const text = new TextDecoder().decode(bytes);
          if (/\.txt$/i.test(file.name) && (looksLikeShareInput(text) || text.includes("【弦笺曲谱】"))) {
            const score = await decodeShareInput(text);
            return { kind: "score" as const, bytes: new TextEncoder().encode(JSON.stringify(score)) };
          }
          return { kind: "lyrics" as const, bytes: namedUpload(file.name.slice(0, -4), bytes) };
        }
        return { kind: "score" as const, bytes };
      },
      persist: (prepared, seq) => (
        prepared.kind === "lyrics"
          ? importLyricsBytesCommand(prepared.bytes, seq)
          : importScoreBytesCommand(prepared.bytes, seq)
      ),
      onCommitted: (opened) => {
        if (onOpenPracticePack && opened.backing && /\.(zip|xianpupack)$/i.test(file.name)) {
          onOpenPracticePack(opened);
        }
      },
      successMessage: `已打开 ${file.name}，并存入曲库。`,
    });
  }

  function importScore(event: ChangeEvent<HTMLInputElement>) {
    const file = takeFile(event);
    if (file) void importFile(file);
  }

  async function importBackup(event: ChangeEvent<HTMLInputElement>) {
    const file = takeFile(event);
    if (!file || !(await beforeImport())) return;
    void perform(async () => importLegacyBytes(await upload(file, 128)));
  }

  const prepareAttachBacking = useCallback((target: OpenScore) => {
    pendingBackingTargetRef.current = target;
  }, []);

  function detachBacking() {
    void (async () => {
      const selected = useSession.getState().current;
      if (!selected?.backing) return;
      const res = await runExclusive(() => backingBinding.detach(selected));
      if (!res.ran) message("其他任务正在进行，请稍后重试。", true);
    })();
  }

  function attachBacking(event: ChangeEvent<HTMLInputElement>) {
    const file = takeFile(event);
    const expectedTarget = pendingBackingTargetRef.current ?? useSession.getState().current;
    pendingBackingTargetRef.current = null;
    if (!file || !expectedTarget) return;
    void (async () => {
      const res = await runExclusive(() => backingBinding.bindFile(expectedTarget, async () => {
        const bytes = await upload(file, 64);
        return { filename: file.name, bytes: new Uint8Array(bytes) };
      }));
      if (!res.ran) message("其他任务正在进行，请稍后重试。", true);
    })();
  }

  function transferDeckToScore(input: DeckBridgeInput, createNew: boolean) {
    void (async () => {
      const active = useSession.getState().current;
      if (createNew && input.tonic === undefined) {
        message("请先在真歌扒谱里确认调号。", true);
        return;
      }
      if (!createNew && !active) {
        message("请先选中一张曲谱，或新建曲谱。", true);
        return;
      }
      const loopText = input.loopRange ? "，已带入 A–B 循环" : "";
      if (createNew) {
        await scoreImport.runImport({
          reason: "import",
          parseStage: "read",
          preflight: async () => {
            const bytes = await upload(input.file, 64);
            const header = JSON.stringify({
              filename: input.file.name,
              target: null,
              loopRange: input.loopRange,
              speed: input.speed,
              tonic: input.tonic ?? null,
              minor: input.minor,
            });
            return namedUpload(header, bytes);
          },
          persist: (payload, seq) => {
            const headers = activationHeaders(seq);
            return invokeBinary<OpenScore>(
              "bind_deck_track",
              payload,
              headers ? { headers } : undefined,
            );
          },
          onCommitted: () => {
            setQuery("");
            setFavoritesOnly(false);
            setCategory("");
          },
          successMessage: (updated) => `已新建《${updated.score.Title}》并绑定原曲${loopText}。`,
        });
        return;
      }
      if (!active) return;
      const res = await runExclusive(() => backingBinding.bindDeckToExisting(active, {
        filename: input.file.name,
        readBytes: async () => new Uint8Array(await upload(input.file, 64)),
        loopRange: input.loopRange,
        speed: input.speed,
        tonic: input.tonic,
        minor: input.minor,
      }));
      if (!res.ran) message("其他任务正在进行，请稍后重试。", true);
    })();
  }

  function exportFile(
    extension: ExportFormat,
    selected: OpenScore | { id: string; revision: number; title: string; hasBacking?: boolean } | null = current,
  ) {
    setMenu("none");
    const frozenTarget = buildExportTarget(selected, { printLayout, diagramsPending });
    void (async () => {
      const res = await runExclusive(() => scoreExport.exportScore(extension, frozenTarget, {
        macosShell,
        androidSharePack: isAndroidUi(),
      }));
      if (!res.ran) {
        const busyError = classifyIoError(new Error("其他任务正在进行，请稍后重试。"));
        message(busyError.message, true);
      }
    })();
  }

  async function acceptAndroidPack(token: string, name: string): Promise<boolean> {
    if (busyRef.current || androidIncomingInFlight.current || scoreImport.isImporting()) return false;
    androidIncomingInFlight.current = true;
    try {
      let accepted: boolean;
      try {
        accepted = await confirm(`导入练琴包「${name}」？`, { title: "打开弦笺练琴包" });
      } catch (error) {
        await androidImportIncomingCommand(token, false).catch(() => {});
        message(classifyIoError(error).message, true);
        return true;
      }
      if (!accepted) {
        await androidImportIncomingCommand(token, false).catch(() => {});
        return true;
      }
      const outcome = await scoreImport.runImport({
        reason: "externalOpen",
        persist: async (_prepared, seq) => {
          try {
            return await androidImportIncomingCommand(token, true, seq);
          } catch (error) {
            await androidImportIncomingCommand(token, false).catch(() => {});
            throw error;
          }
        },
        onCommitted: (opened) => {
          setGuitarPro(undefined);
          if (opened.backing && onOpenPracticePack) onOpenPracticePack(opened);
        },
        successMessage: "已导入练琴包。",
      });
      return outcome.status !== "cancelled" && outcome.status !== "busy";
    } finally {
      androidIncomingInFlight.current = false;
    }
  }

  return {
    scoreImport,
    backingBinding,
    prepareAttachBacking,
    importScoreObject,
    acceptAndroidPack,
    guitarPro,
    setGuitarPro,
    importScore,
    importFile,
    importGuitarProTrack,
    importBackup,
    detachBacking,
    attachBacking,
    transferDeckToScore,
    exportFile,
  };
}
