import type { LyricMidiPitches, TabMidiStep } from "../midi-export";
import type { Score, ScoreLayout } from "../score";
import type { Message, OpenScore } from "../api/score-types";
import { scoreExportExtension } from "../platform/macos";
import { classifyIoError, createErrorDeduper, type IoErrorInfo } from "./io-errors";

export type ExportFormat = "xianpu.json" | "xianpu.zip" | "png" | "pdf" | "mid";

export type ExportTarget =
  | {
      kind: "full";
      id: string;
      revision: number;
      title: string;
      score: Score;
      hasBacking: boolean;
      printLayout?: ScoreLayout;
      diagramsPending?: boolean;
    }
  | {
      kind: "meta";
      id: string;
      revision: number;
      title: string;
      hasBacking?: boolean;
    };

export type ExportOutcome =
  | {
      status: "exported";
      format: ExportFormat;
      targetId: string;
      targetRevision: number;
      filename: string;
      path?: string;
      switchedDuringDialog: boolean;
      warning?: string;
    }
  | { status: "cancelled" }
  | { status: "aborted_target_changed"; targetId: string; targetRevision: number }
  | { status: "failed"; error: IoErrorInfo };

export interface ExportSaveRequest {
  defaultPath: string;
  filter: { name: string; extensions: string[] };
}

export interface ScoreExportPorts {
  getCurrentScoreId: () => string | null;
  isPublishedReady?: (targetId: string) => boolean;
  chooseSavePath: (request: ExportSaveRequest) => Promise<string | null>;
  writeFile: (path: string, bytes: Uint8Array) => Promise<void>;
  exportScoreJson: (id: string, revision: number) => Promise<string>;
  exportPracticePack: (id: string, revision: number) => Promise<ArrayBuffer | Uint8Array>;
  androidSharePack?: (id: string, revision: number) => Promise<void>;
  loadTabMidiSteps: (id: string, revision: number, section: number) => Promise<TabMidiStep[]>;
  loadLyricMidiPitches: (id: string, revision: number) => Promise<LyricMidiPitches>;
  encodeMidi: (score: Score, playback: TabMidiStep[][], pitches: LyricMidiPitches) =>
    | { bytes: Uint8Array; missingChords: string[] }
    | Promise<{ bytes: Uint8Array; missingChords: string[] }>;
  renderPng: (layout: ScoreLayout, score: Score) => Promise<Uint8Array>;
  renderPdf: (layout: ScoreLayout, onProgress: (page: number, total: number) => void) => Promise<Uint8Array>;
  message: Message;
}

const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export function sanitizeExportFilename(rawTitle: string, fallback = "弦笺曲谱"): string {
  const cleaned = rawTitle
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/^\.+/, "")
    .replace(/[. ]+$/, "")
    .slice(0, 80)
    .replace(/[. ]+$/, "");
  if (!cleaned) return fallback;
  if (WINDOWS_RESERVED_NAME.test(cleaned)) return `${cleaned}_`;
  return cleaned;
}

export function buildExportTarget(
  selected: OpenScore | { id: string; revision: number; title: string; hasBacking?: boolean } | null,
  options: { printLayout?: ScoreLayout; diagramsPending?: boolean } = {},
): ExportTarget | null {
  if (!selected) return null;
  if ("score" in selected) {
    return {
      kind: "full",
      id: selected.id,
      revision: selected.revision,
      title: selected.score.Title,
      score: selected.score,
      hasBacking: Boolean(selected.backing),
      printLayout: options.printLayout,
      diagramsPending: options.diagramsPending,
    };
  }
  return {
    kind: "meta",
    id: selected.id,
    revision: selected.revision,
    title: selected.title,
    hasBacking: selected.hasBacking,
  };
}

function exportDestination(format: ExportFormat, title: string, macosShell: boolean) {
  const scoreExtension = scoreExportExtension("xianpu.json", macosShell);
  const packExtension = scoreExportExtension("xianpu.zip", macosShell);
  const filters: Record<ExportFormat, { name: string; extensions: string[] }> = {
    "xianpu.json": { name: "弦笺曲谱", extensions: [scoreExtension.filter] },
    "xianpu.zip": { name: "弦笺练琴包", extensions: [packExtension.filter] },
    png: { name: "PNG", extensions: ["png"] },
    pdf: { name: "PDF", extensions: ["pdf"] },
    mid: { name: "标准 MIDI", extensions: ["mid"] },
  };
  const suffix = format === "xianpu.json"
    ? scoreExtension.suffix
    : format === "xianpu.zip"
      ? packExtension.suffix
      : format;
  const baseName = sanitizeExportFilename(title);
  const filename = `${baseName}.${suffix}`;
  return { filename, filter: filters[format] };
}

export function createScoreExport(ports: ScoreExportPorts) {
  const deduper = createErrorDeduper();

  function reportError(error: IoErrorInfo) {
    if (deduper.shouldEmit(error)) {
      ports.message(error.message, true);
    }
  }

  function preflightExport(format: ExportFormat, frozen: ExportTarget, startedActiveId: string | null): ExportOutcome | undefined {
    if (
      startedActiveId !== null
      && frozen.id === startedActiveId
      && ports.isPublishedReady
      && !ports.isPublishedReady(frozen.id)
    ) {
      return { status: "cancelled" };
    }

    if (frozen.kind !== "full" && format !== "xianpu.json" && format !== "xianpu.zip") {
      const error = classifyIoError(new Error("后台曲目仅支持导出曲谱文件或练琴包，请先打开曲谱再导出图像或 MIDI。"), {
        stage: "parse",
      });
      reportError(error);
      return { status: "failed", error };
    }

    if (frozen.kind === "full" && (format === "png" || format === "pdf")) {
      if (frozen.diagramsPending) {
        const error = classifyIoError(new Error("和弦指法图仍在加载，请稍候再导出。"), { stage: "read" });
        reportError(error);
        return { status: "failed", error };
      }
      if (!frozen.printLayout) {
        const error = classifyIoError(new Error("谱面尚未完成排版，请稍后再试。"), { stage: "read" });
        reportError(error);
        return { status: "failed", error };
      }
      if (
        frozen.printLayout.isReflow
        || !frozen.printLayout.blocks.length
        || frozen.printLayout.blocks[0] !== frozen.printLayout.pages[0]?.[0]
      ) {
        const error = classifyIoError(new Error("当前排版为编辑态或随屏重排视图，请等待静态打印排版就绪后再导出。"), {
          stage: "parse",
        });
        reportError(error);
        return { status: "failed", error };
      }
      if (format === "png" && !frozen.printLayout.fitsPng) {
        const error = classifyIoError(new Error("当前谱面超过单张 PNG 尺寸上限，请改用 A4 PDF 导出。"), {
          stage: "parse",
        });
        reportError(error);
        return { status: "failed", error };
      }
    }
  }

  async function writeExport(format: ExportFormat, frozen: ExportTarget, path: string, filename: string, switchedDuringDialog: boolean): Promise<ExportOutcome> {
    let bytes: Uint8Array;
    let warning = "";
    try {
      if (format === "pdf" && frozen.kind === "full" && frozen.printLayout) {
        const layout = frozen.printLayout;
        bytes = await ports.renderPdf(layout, (page, total) => {
          ports.message(`正在生成第 ${page} / ${total} 页…`);
        });
      } else if (format === "png" && frozen.kind === "full" && frozen.printLayout) {
        bytes = await ports.renderPng(frozen.printLayout, frozen.score);
      } else if (format === "mid" && frozen.kind === "full") {
        const playback: TabMidiStep[][] = [];
        for (const [section, tab] of frozen.score.TabSections.entries()) {
          playback[section] = tab.Bars?.length
            ? await ports.loadTabMidiSteps(frozen.id, frozen.revision, section)
            : [];
        }
        const pitches = await ports.loadLyricMidiPitches(frozen.id, frozen.revision);
        const encoded = await ports.encodeMidi(frozen.score, playback, pitches);
        bytes = encoded.bytes;
        if (encoded.missingChords.length) {
          warning = "未识别的歌词和弦已留空：" + encoded.missingChords.slice(0, 5).join("、")
            + (encoded.missingChords.length > 5 ? "等 " + encoded.missingChords.length + " 种。" : "。");
        }
      } else if (format === "xianpu.zip") {
        const archive = await ports.exportPracticePack(frozen.id, frozen.revision);
        bytes = archive instanceof Uint8Array ? archive : new Uint8Array(archive);
      } else {
        const json = await ports.exportScoreJson(frozen.id, frozen.revision);
        bytes = new TextEncoder().encode(json);
      }
    } catch (rawError) {
      const error = classifyIoError(rawError, { stage: "read" });
      reportError(error);
      return { status: "failed", error };
    }

    try {
      await ports.writeFile(path, bytes);
    } catch (rawError) {
      const error = classifyIoError(rawError, { stage: "write_disk" });
      reportError(error);
      return { status: "failed", error };
    }

    const labelSuffix = switchedDuringDialog ? `（已按原确认曲谱《${frozen.title.trim() || "未命名曲谱"}》导出）` : "";
    const successMap: Record<ExportFormat, string> = {
      "xianpu.json": `已导出曲谱${labelSuffix}。`,
      "xianpu.zip": `已导出练琴包${labelSuffix}。`,
      png: `已导出高清 PNG（含隐形曲谱数据）${labelSuffix}。`,
      pdf: `已导出 A4 PDF${labelSuffix}。`,
      mid: `已导出标准 MIDI 文件${labelSuffix}。${warning}`,
    };
    ports.message(successMap[format]);

    return {
      status: "exported",
      format,
      targetId: frozen.id,
      targetRevision: frozen.revision,
      filename,
      path,
      switchedDuringDialog,
      warning: warning || undefined,
    };
  }

  async function exportScore(
    format: ExportFormat,
    target: ExportTarget | null,
    options: {
      macosShell?: boolean;
      androidSharePack?: boolean;
      onTargetSwitchedPolicy?: "continue_frozen" | "abort";
    } = {},
  ): Promise<ExportOutcome> {
    if (!target) {
      const error = classifyIoError(new Error("当前没有可导出的曲谱。"), { stage: "read" });
      reportError(error);
      return { status: "failed", error };
    }

    // Freeze target identity, revision, score snapshot, and static print layout up front.
    const frozen = { ...target };
    const startedActiveId = ports.getCurrentScoreId();

    const rejected = preflightExport(format, frozen, startedActiveId);
    if (rejected) return rejected;

    const { filename, filter } = exportDestination(format, frozen.title, Boolean(options.macosShell));

    if (format === "xianpu.zip" && options.androidSharePack && ports.androidSharePack) {
      try {
        await ports.androidSharePack(frozen.id, frozen.revision);
        ports.message("已打开练琴包的系统分享。");
        return {
          status: "exported",
          format,
          targetId: frozen.id,
          targetRevision: frozen.revision,
          filename,
          switchedDuringDialog: false,
        };
      } catch (rawError) {
        const error = classifyIoError(rawError, { stage: "persist" });
        reportError(error);
        return { status: "failed", error };
      }
    }

    let path: string | null;
    try {
      path = await ports.chooseSavePath({ defaultPath: filename, filter });
    } catch (rawError) {
      const error = classifyIoError(rawError, { stage: "write_disk" });
      reportError(error);
      return { status: "failed", error };
    }
    if (!path) {
      return { status: "cancelled" };
    }

    const activeAfterDialog = ports.getCurrentScoreId();
    const switchedDuringDialog = startedActiveId !== null && activeAfterDialog !== startedActiveId;
    if (switchedDuringDialog && options.onTargetSwitchedPolicy === "abort") {
      ports.message(`保存对话框期间已切换曲谱，已中止导出《${frozen.title.trim() || "未命名曲谱"}》。`, true);
      return {
        status: "aborted_target_changed",
        targetId: frozen.id,
        targetRevision: frozen.revision,
      };
    }

    return writeExport(format, frozen, path, filename, switchedDuringDialog);
  }

  return { exportScore };
}

export type ScoreExportService = ReturnType<typeof createScoreExport>;
