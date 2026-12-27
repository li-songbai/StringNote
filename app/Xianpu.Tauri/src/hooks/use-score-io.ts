import { invokeBinary } from "@/platform/binary-ipc";
import { invoke } from "@tauri-apps/api/core";
import { confirm } from "@tauri-apps/plugin-dialog";
import { chooseSaveDestination as save } from "@/platform/file-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import { useState } from "react";
import type { ChangeEvent, Dispatch, SetStateAction } from "react";
import type { GuitarProImport } from "@/guitar-pro";
import type { DeckBridgeInput } from "@/real-song-deck";
import type { LyricMidiPitches, TabMidiStep } from "@/midi-export";
import { canvasPng, renderPdf } from "@/print";
import { drawScore, type ScoreLayout } from "@/score";
import { useSession, type Message, type OpenScore } from "@/session";
import { decodeShareInput, embedScoreInPng, looksLikeShareInput } from "@/share-code";
import { namedUpload, takeFile, upload } from "@/api/studio-types";
import { isAndroidUi } from "@/platform/android";
import { usePlatform } from "@/platform";
import { scoreExportExtension } from "@/platform/macos";

export interface UseScoreIoOptions {
  current: OpenScore | null;
  beforeImport: () => Promise<boolean>;
  checkPublishedScore: () => boolean;
  printLayout?: ScoreLayout;
  diagramsPending: boolean;
  perform: <T>(action: () => Promise<T>) => Promise<T | undefined>;
  open: (opened: OpenScore) => void;
  openGpPractice: (opened: OpenScore) => void;
  openPracticePack?: (opened: OpenScore) => void;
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
  beforeImport,
  current,
  printLayout,
  diagramsPending,
  perform,
  open,
  openGpPractice,
  openPracticePack,
  refreshLibrary,
  setMenu,
  setQuery,
  setFavoritesOnly,
  setCategory,
  setOpenedVersion,
  message,
}: UseScoreIoOptions) {
  const [guitarPro, setGuitarPro] = useState<GuitarProImport>();
  const { macosShell } = usePlatform();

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
    if (result.first_added_id) open(await invoke<OpenScore>("open_library_score", { id: result.first_added_id }));
    const tracks = result.backing_tracks ? `。发现 ${result.backing_tracks} 条旧音频记录，可到设置中补绑旧版伴奏` : "";
    const walTip = result.wal_mode
      ? "（提示：检测到直接读取了 WAL 运行库，建议先关闭旧版或使用旧版「导出备份」以免遗漏未落盘改动）"
      : "";
    message(`已导入 ${result.added} 首，跳过 ${result.skipped} 首已导入曲谱${tracks}。${walTip}`);
  }

  async function importGuitarProTrack(imported: GuitarProImport, index: number) {
    const { convertGuitarPro } = await import("@/guitar-pro");
    const { bytes, warnings } = convertGuitarPro(imported, imported.tracks[index]);
    const opened = await invokeBinary<OpenScore>("import_score", bytes);
    openGpPractice(opened);
    setGuitarPro(undefined);
    refreshLibrary();
    message([`已导入 ${opened.score.Title || imported.name}。点击小节，再按住 Shift 点击另一小节即可选取循环。`, ...warnings].join(" "));
  }

  async function importFile(file: File) {
    if (!(await beforeImport())) return;
    void perform(async () => {
      setGuitarPro(undefined);
      if (/\.(gp[345]|gpx|gp)$/i.test(file.name)) {
        const bytes = await upload(file, 16);
        const { loadGuitarPro } = await import("@/guitar-pro");
        const imported = loadGuitarPro(bytes, file.name);
        if (imported.tracks.length === 1) await importGuitarProTrack(imported, 0);
        else {
          setGuitarPro(imported);
          message("请选择要导入的 Guitar Pro 轨道。");
        }
        return;
      }
      if (/\.(png|jpe?g|webp)$/i.test(file.name)) {
        const bytes = new Uint8Array(await upload(file, 32));
        const { decodeScoreFromImageBytes } = await import("@/share-card");
        const extracted = await decodeScoreFromImageBytes(bytes, file.type || "image/png");
        open(await invokeBinary<OpenScore>("import_score", new TextEncoder().encode(JSON.stringify(extracted))));
        message(`已从图片还原曲谱《${extracted.Title || file.name}》，并存入曲库。`);
        refreshLibrary();
        return;
      }
      const lyric = /\.(lrc|txt)$/i.test(file.name);
      if (/\.db$/i.test(file.name)) {
        await importLegacyBytes(await upload(file, 128));
        return;
      }
      const bytes = await upload(file, lyric ? 2 : 64);
      if (lyric) {
        const text = new TextDecoder().decode(bytes);
        if (/\.txt$/i.test(file.name) && (looksLikeShareInput(text) || text.includes("【弦笺曲谱】"))) {
          const score = await decodeShareInput(text);
          open(await invokeBinary<OpenScore>("import_score", new TextEncoder().encode(JSON.stringify(score))));
        } else {
          open(await invokeBinary<OpenScore>("import_lyrics", namedUpload(file.name.slice(0, -4), bytes)));
        }
      } else {
        if (/\.json$/i.test(file.name)) {
          let document: unknown;
          try {
            document = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes)));
          } catch {
            // Let the shared importer report the same format error as a native file open.
          }
          if (document && typeof document === "object" && (Object.hasOwn(document, "Songs") || Object.hasOwn(document, "songs"))) {
            await importLegacyBytes(bytes);
            return;
          }
        }
        const opened = await invokeBinary<OpenScore>("import_score", bytes);
        if (openPracticePack && opened.backing && /\.(zip|xianpupack)$/i.test(file.name)) openPracticePack(opened);
        else open(opened);
      }
      message(`已打开 ${file.name}，并存入曲库。`);
      refreshLibrary();
    });
  }

  function importScore(event: ChangeEvent<HTMLInputElement>) {
    const file = takeFile(event);
    if (file) importFile(file);
  }

  async function importBackup(event: ChangeEvent<HTMLInputElement>) {
    const file = takeFile(event);
    if (!file || !(await beforeImport())) return;
    void perform(async () => importLegacyBytes(await upload(file, 128)));
  }

  function detachBacking() {
    void perform(async () => {
      const selected = useSession.getState().current;
      if (!selected?.backing) return;
      const name = selected.backing.trackName || "当前伴奏";
      if (!await confirm(
        `解除「${selected.score.Title}」与「${name}」的绑定？本曲的伴奏循环和对齐设置也会清除；不会删除曲谱、原始音频或独立真歌库中的歌曲。`,
        { title: "解除伴奏绑定", kind: "warning" },
      )) return;
      const updated = await invoke<OpenScore>("detach_backing", { id: selected.id, revision: selected.revision });
      if (useSession.getState().current?.id !== selected.id) return;
      useSession.getState().open(updated);
      setOpenedVersion((version) => version + 1);
      refreshLibrary();
      message("已解除本曲的伴奏绑定。");
    });
  }

  function attachBacking(event: ChangeEvent<HTMLInputElement>) {
    const file = takeFile(event);
    if (!file) return;
    void perform(async () => {
      const selected = useSession.getState().current;
      if (!selected) return;
      const bytes = await upload(file, 64);
      const updated = await invokeBinary<OpenScore>("attach_backing", namedUpload(file.name, bytes), {
        headers: { "x-score-id": selected.id, "x-score-revision": String(selected.revision) },
      });
      useSession.getState().open(updated);
      setOpenedVersion((version) => version + 1);
      refreshLibrary();
      message("伴奏已保存到曲库。");
    });
  }

  function transferDeckToScore(input: DeckBridgeInput, createNew: boolean) {
    void perform(async () => {
      const active = useSession.getState().current;
      if (createNew && input.tonic === undefined) throw new Error("请先在真歌扒谱里确认调号。");
      if (!createNew && !active) throw new Error("请先选中一张曲谱，或新建曲谱。");
      if (!createNew && active?.backing && !await confirm(
        `替换《${active.score.Title || "未命名曲谱"}》当前绑定的伴奏及其练曲设置？曲谱内容不会被替换。`,
        { title: "替换曲谱伴奏", kind: "warning" },
      )) return;
      const bytes = await upload(input.file, 64);
      const target = !createNew && active ? { id: active.id, revision: active.revision } : null;
      const header = JSON.stringify({
        filename: input.file.name,
        target,
        loopRange: input.loopRange,
        speed: input.speed,
        tonic: input.tonic ?? null,
        minor: input.minor,
      });
      const updated = await invokeBinary<OpenScore>("bind_deck_track", namedUpload(header, bytes));
      if (createNew) {
        setQuery("");
        setFavoritesOnly(false);
        setCategory("");
        open(updated);
      } else {
        useSession.getState().open(updated);
        setOpenedVersion((version) => version + 1);
      }
      refreshLibrary();
      const loopText = input.loopRange ? "，已带入 A–B 循环" : "";
      message(createNew
        ? `已新建《${updated.score.Title}》并绑定原曲${loopText}。`
        : `原曲已绑定到《${updated.score.Title || "未命名曲谱"}》${loopText}，可切到「上琴练曲」。`);
    });
  }

  function exportFile(
    extension: "xianpu.json" | "xianpu.zip" | "png" | "pdf" | "mid",
    selected: OpenScore | { id: string; revision: number; title: string } | null = current,
  ) {
    setMenu("none");
    if (selected && selected.id === current?.id && !checkPublishedScore()) return;
    void perform(async () => {
      if (!selected || (extension === "png" && !printLayout?.fitsPng) || (extension === "pdf" && !printLayout)
        || (diagramsPending && (extension === "png" || extension === "pdf"))) return;
      const isFullScore = "score" in selected;
      if (!isFullScore && extension !== "xianpu.json" && extension !== "xianpu.zip") return;
      const rawTitle = isFullScore ? selected.score.Title : selected.title;
      const title = rawTitle.trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/, "");
      if (extension === "xianpu.zip" && isAndroidUi()) {
        await invoke("android_share_pack", { id: selected.id, revision: selected.revision });
        message("已打开练琴包的系统分享。");
        return;
      }
      const scoreExtension = scoreExportExtension("xianpu.json", macosShell);
      const packExtension = scoreExportExtension("xianpu.zip", macosShell);
      const filters = {
        "xianpu.json": { name: "弦笺曲谱", extensions: [scoreExtension.filter] },
        "xianpu.zip": { name: "弦笺练琴包", extensions: [packExtension.filter] },
        png: { name: "PNG", extensions: ["png"] },
        pdf: { name: "PDF", extensions: ["pdf"] },
        mid: { name: "标准 MIDI", extensions: ["mid"] },
      };
      const suffix = extension === "xianpu.json" ? scoreExtension.suffix
        : extension === "xianpu.zip" ? packExtension.suffix : extension;
      const path = await save({ defaultPath: `${title || "弦笺曲谱"}.${suffix}`, filters: [filters[extension]] });
      if (!path) return;
      let bytes: Uint8Array;
      let midiWarning = "";
      if (extension === "pdf" && printLayout && isFullScore) {
        bytes = await renderPdf(printLayout, (index) => message(`正在生成第 ${index} / ${printLayout.pages.length} 页…`));
      } else if (extension === "png" && printLayout && isFullScore) {
        const output = document.createElement("canvas");
        drawScore(output, printLayout);
        const rawPng = new Uint8Array(await (await canvasPng(output)).arrayBuffer());
        bytes = await embedScoreInPng(rawPng, selected.score);
      } else if (extension === "mid" && isFullScore) {
        const playback: TabMidiStep[][] = [];
        for (const [section, tab] of selected.score.TabSections.entries()) {
          playback[section] = tab.Bars?.length
            ? await invoke<TabMidiStep[]>("tab_midi_steps", { id: selected.id, revision: selected.revision, section })
            : [];
        }
        const { exportScoreMidi, unrecognizedLyricChords } = await import("@/midi-export");
        const pitches = await invoke<LyricMidiPitches>("lyric_midi_pitches", { id: selected.id, revision: selected.revision });
        const missing = unrecognizedLyricChords(selected.score, pitches);
        if (missing.length) midiWarning = "未识别的歌词和弦已留空：" + missing.slice(0, 5).join("、")
          + (missing.length > 5 ? "等 " + missing.length + " 种。" : "。");
        bytes = exportScoreMidi(selected.score, playback, pitches);
      } else if (extension === "xianpu.zip") {
        const archive = await invoke<ArrayBuffer>("export_practice_pack", { id: selected.id, revision: selected.revision });
        bytes = new Uint8Array(archive);
      } else {
        const json = await invoke<string>("export_score", { id: selected.id, revision: selected.revision });
        bytes = new TextEncoder().encode(json);
      }
      await writeFile(path, bytes);
      message({
        "xianpu.json": "已导出曲谱。",
        "xianpu.zip": "已导出练琴包。",
        png: "已导出高清 PNG（含隐形曲谱数据）。",
        pdf: "已导出 A4 PDF。",
        mid: "已导出标准 MIDI 文件。" + midiWarning,
      }[extension]);
    });
  }

  async function acceptAndroidPack(token: string, name: string): Promise<boolean> {
    return (await perform(async () => {
      try {
        const accepted = await confirm(`导入练琴包「${name}」？`, { title: "打开弦笺练琴包" });
        const opened = await invoke<OpenScore | null>("android_import_incoming", { token, accept: accepted });
        if (opened) {
          setGuitarPro(undefined);
          if (opened.backing && openPracticePack) openPracticePack(opened);
          else open(opened);
          refreshLibrary();
          message("已导入练琴包。");
        }
      } catch (error) {
        // Most import errors already consume the native head. If confirmation
        // failed before sending a decision, discard only this token without import.
        await invoke("android_import_incoming", { token, accept: false }).catch(() => {});
        message(String(error), true);
      }
      return true;
    })) ?? false;
  }

  return {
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
