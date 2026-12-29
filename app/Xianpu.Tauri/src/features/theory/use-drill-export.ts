import { useCallback, useRef, useState } from "react";
import { writeFile } from "@tauri-apps/plugin-fs";
import { checkedLegacyDrillLog } from "@/legacy-drill-log";
import { mergeOldDrillProgress } from "@/drill-progress-store";
import { invokeBinary } from "@/platform/binary-ipc";
import { chooseSaveDestination as saveDialog } from "@/platform/file-dialog";
import { canvasPng, renderPdf } from "@/print";
import { drawScore, layoutScore } from "@/score";
import type { Message } from "@/session";
import type { DrillOptions, DrillPositionBounds, DrillRecipe, DrillStep } from "@/theory-drill";
import type { ScaleId } from "@/theory";
import { freezeDrillExportSnapshot, type DrillPreset } from "./drill-model";

export interface UseDrillExportOptions {
  preset: DrillPreset;
  root: number;
  tuning: number[];
  position: string;
  bpm: number;
  validBpm: boolean;
  drill: DrillStep[];
  workbookIds: string[];
  workbookContext: {
    boardScale: ScaleId;
    positionBounds?: DrillPositionBounds;
    recipes: Record<string, DrillRecipe>;
    optionsByPreset: Record<string, Required<DrillOptions>>;
  };
  message: Message;
}

export function useDrillExport(options: UseDrillExportOptions) {
  const { preset, root, tuning, position, bpm, validBpm, drill, workbookIds, workbookContext, message } = options;
  const [exporting, setExporting] = useState(false);
  const [legacyImporting, setLegacyImporting] = useState(false);
  const legacyLock = useRef(false);

  const exportDrillPng = useCallback(async () => {
    if (!drill.length || !validBpm || exporting) return;
    setExporting(true);
    try {
      const snapshot = freezeDrillExportSnapshot({ preset, root, tuning, position, bpm, validBpm, drill, workbookIds, workbookContext });
      const path = await saveDialog({
        title: "导出练习谱 PNG",
        defaultPath: `${snapshot.presetTitle.replace(/[\\/:*?"<>|]/g, "_")}.png`,
        filters: [{ name: "PNG 图片", extensions: ["png"] }],
      });
      if (!path) return;
      const canvas = document.createElement("canvas");
      const layout = layoutScore(canvas, snapshot.singleScore);
      drawScore(canvas, layout);
      const blob = await canvasPng(canvas);
      await writeFile(path, new Uint8Array(await blob.arrayBuffer()));
      message("已导出当前练习的高清六线谱 PNG。");
    } catch (error) {
      message("练习谱导出失败：" + String(error), true);
    } finally {
      setExporting(false);
    }
  }, [bpm, drill, exporting, message, position, preset, root, tuning, validBpm, workbookContext, workbookIds]);

  const exportWorkbookPdf = useCallback(async () => {
    if (!workbookIds.length || exporting) return;
    setExporting(true);
    try {
      const snapshot = freezeDrillExportSnapshot({ preset, root, tuning, position, bpm, validBpm, drill, workbookIds, workbookContext });
      const score = snapshot.workbookScore;
      if (!score.TabSections.length) { message("这些课在当前配方下没有可打印的练习音。", true); return; }
      const path = await saveDialog({
        title: "导出指板练功练习册 (A4 PDF)",
        defaultPath: `${score.Title}.pdf`,
        filters: [{ name: "PDF 文档", extensions: ["pdf"] }],
      });
      if (!path) return;
      const layout = layoutScore(document.createElement("canvas"), score);
      const pdf = await renderPdf(layout, (page) => message(`正在渲染练习册第 ${page}/${layout.pages.length} 页...`));
      await writeFile(path, pdf);
      message(`已导出 ${score.TabSections.length} 课练习册（共 ${layout.pages.length} 页）。`);
    } catch (error) {
      message(`练习册导出失败：${String(error)}`, true);
    } finally {
      setExporting(false);
    }
  }, [bpm, drill, exporting, message, position, preset, root, tuning, validBpm, workbookContext, workbookIds]);

  const importOldLog = useCallback(async (file: File) => {
    if (legacyLock.current) return;
    if (file.size > 128 * 1024 * 1024) { message("旧版备份超过 128 MiB。", true); return; }
    legacyLock.current = true;
    setLegacyImporting(true);
    try {
      const raw = await invokeBinary<unknown>("read_legacy_drill_log", new Uint8Array(await file.arrayBuffer()));
      const incoming = checkedLegacyDrillLog(raw);
      if (!incoming.speeds.length && !incoming.days.length && !incoming.bests.length) { message("这份备份里没有练功历史。"); return; }
      const changes = await mergeOldDrillProgress(incoming);
      if (!changes) { message("这份备份里的练功记录已存在。"); return; }
      message(`旧版练功历史已合并，新增或更新 ${changes} 项；新版练习记录未改。`);
    } catch (error) {
      message("无法导入旧版练功历史：" + String(error), true);
    } finally {
      legacyLock.current = false;
      setLegacyImporting(false);
    }
  }, [message]);

  return { exporting, legacyImporting, exportDrillPng, exportWorkbookPdf, importOldLog };
}
