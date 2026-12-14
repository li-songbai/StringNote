import { useMemo, useState } from "react";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import { BookOpenCheck, FileDown, ImageDown, Printer, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StudioDialog } from "@/components/studio-dialog";
import { drillPresets, type DrillOptions } from "@/theory-drill";
import { buildWorkbookScore } from "@/theory-drill-log";
import { drawScore, layoutScore } from "@/score";
import { canvasPng, printScore, renderPdf } from "@/print";
import { pitchNames } from "@/theory";
import type { Message } from "@/session";

const DEFAULT_CORE_IDS = [
  "u1_spider_1234",
  "u2_28_disp_beat",
  "u3_45_skip_4th_2",
  "u4_56_7th_alt_up",
  "u5_58_cof_pent",
];

const groups = [...new Set(drillPresets.map((preset) => preset.group))];

export function DrillWorkbookDialog({
  open,
  onOpenChange,
  root,
  tuning,
  position,
  drillOptions,
  bestBpms,
  selectedIds,
  onChangeSelectedIds,
  message,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  root: number;
  tuning: number[];
  position: string;
  drillOptions?: DrillOptions;
  bestBpms: Record<string, number>;
  selectedIds: string[];
  onChangeSelectedIds: (ids: string[]) => void;
  message: Message;
}) {
  const [busy, setBusy] = useState<"print" | "pdf" | "png" | null>(null);
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const keyLabel = pitchNames[root] ?? "C";

  if (!open) return null;

  function togglePreset(id: string) {
    if (selectedSet.has(id)) {
      onChangeSelectedIds(selectedIds.filter((item) => item !== id));
    } else {
      onChangeSelectedIds([...selectedIds, id]);
    }
  }

  function buildScore() {
    const orderedIds = drillPresets.filter((item) => selectedSet.has(item.id)).map((item) => item.id);
    if (!orderedIds.length) {
      message("请至少勾选 1 条指板练习后再导出。", true);
      return null;
    }
    const overrides: Record<string, number> = {};
    for (const id of orderedIds) {
      if (bestBpms[id] && bestBpms[id] >= 30) overrides[id] = bestBpms[id];
    }
    return {
      count: orderedIds.length,
      score: buildWorkbookScore(orderedIds, root, tuning, position, overrides, drillOptions),
    };
  }

  function handleVectorPrint() {
    const built = buildScore();
    if (!built) return;
    setBusy("print");
    try {
      const layout = layoutScore(document.createElement("canvas"), built.score);
      printScore(layout);
      message(`已打开矢量打印预览：${built.count} 课练习册（共 ${layout.pages.length} 页 A4）。`);
      onOpenChange(false);
    } catch (error) {
      message(`练习册打印失败：${String(error)}`, true);
    } finally {
      setBusy(null);
    }
  }

  async function handleExportPdf() {
    const built = buildScore();
    if (!built) return;
    setBusy("pdf");
    try {
      const path = await saveDialog({
        title: "导出指板练功练习册 (A4 PDF)",
        defaultPath: `弦笺指板练习册_${keyLabel}调_${built.count}课合集.pdf`,
        filters: [{ name: "PDF 文档", extensions: ["pdf"] }],
      });
      if (!path) return;
      const layout = layoutScore(document.createElement("canvas"), built.score);
      const pdf = await renderPdf(layout, (page) => message(`正在渲染练习册第 ${page}/${layout.pages.length} 页...`));
      await writeFile(path, pdf);
      message(`已导出 ${built.count} 课指板练习册 PDF（共 ${layout.pages.length} 页）。`);
      onOpenChange(false);
    } catch (error) {
      message(`练习册 PDF 导出失败：${String(error)}`, true);
    } finally {
      setBusy(null);
    }
  }

  async function handleExportLongPng() {
    const built = buildScore();
    if (!built) return;
    setBusy("png");
    try {
      const path = await saveDialog({
        title: "导出指板练习册高清拼接长图 (PNG)",
        defaultPath: `弦笺指板练习册_${keyLabel}调_${built.count}课合集.png`,
        filters: [{ name: "PNG 图片", extensions: ["png"] }],
      });
      if (!path) return;
      const canvas = document.createElement("canvas");
      const layout = layoutScore(canvas, built.score);
      const totalHeight = layout.continuousHeight;
      const scale = totalHeight * 2 <= 14000 ? 2 : totalHeight * 1.5 <= 14000 ? 1.5 : 1;
      if (totalHeight * scale > 18000) {
        message(`所选 ${built.count} 课合集总高度超出单张 PNG 安全上限，建议改用「导出 A4 PDF」分页输出。`, true);
        return;
      }
      drawScore(canvas, layout, undefined, scale);
      const blob = await canvasPng(canvas);
      await writeFile(path, new Uint8Array(await blob.arrayBuffer()));
      message(`已导出 ${built.count} 课合集高清拼接长图 PNG。`);
      onOpenChange(false);
    } catch (error) {
      message(`练习册长图导出失败：${String(error)}`, true);
    } finally {
      setBusy(null);
    }
  }

  return (
    <StudioDialog label="打印 / 导出指板练习册" close={() => { if (busy === null) onOpenChange(false); }}>
      <section className="flex max-h-[82vh] flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-[var(--tint-border)] bg-accent text-accent-foreground">
              <BookOpenCheck className="size-4" aria-hidden="true" />
            </div>
            <div>
              <h2 className="m-0 text-sm font-bold text-foreground">打印 / 导出指板练习册（A4 合集）</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">
                当前基准：{keyLabel} 调 · 勾选多条练习一键生成防断行 A4 矢量打印、分页 PDF 或高清拼接长图
              </p>
            </div>
          </div>
          <Button type="button" size="sm" variant="ghost" className="h-8 w-8 p-0 text-muted-foreground"
            disabled={busy !== null} onClick={() => onOpenChange(false)}>
            <X className="size-4" />
          </Button>
        </div>

        <div className="flex flex-1 flex-col gap-3 overflow-hidden p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              <Button
                type="button"
                size="xs"
                variant="secondary"
                disabled={busy !== null}
                onClick={() => onChangeSelectedIds(DEFAULT_CORE_IDS.filter((id) => drillPresets.some((p) => p.id === id)))}
              >
                推荐核心 5 项
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busy !== null}
                onClick={() => onChangeSelectedIds(drillPresets.map((p) => p.id))}
              >
                全选 ({drillPresets.length})
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busy !== null}
                onClick={() => onChangeSelectedIds([])}
              >
                清空
              </Button>
            </div>
            <span className="text-xs font-medium text-muted-foreground">
              已勾选 <strong className="text-primary">{selectedIds.length}</strong> / {drillPresets.length} 课
            </span>
          </div>

          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto rounded-xl border border-border bg-secondary/40 p-3">
            {groups.map((group) => (
              <div key={group} className="space-y-1">
                <div className="text-[11px] font-semibold text-primary">{group}</div>
                <div className="grid gap-1 sm:grid-cols-2">
                  {drillPresets
                    .filter((preset) => preset.group === group)
                    .map((preset) => {
                      const idx = drillPresets.indexOf(preset) + 1;
                      const checked = selectedSet.has(preset.id);
                      const best = bestBpms[preset.id];
                      return (
                        <label
                          key={preset.id}
                          className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition ${
                            checked
                              ? "border-primary/40 bg-accent/80 text-foreground"
                              : "border-transparent bg-card hover:border-border"
                          }`}
                        >
                          <input
                            type="checkbox"
                            className="size-3.5 accent-[var(--brand)]"
                            checked={checked}
                            onChange={() => togglePreset(preset.id)}
                            aria-label={preset.title}
                          />
                          <span className="rounded bg-secondary px-1 py-0.5 text-[10px] font-semibold text-muted-foreground">
                            {String(idx).padStart(2, "0")}
                          </span>
                          <span className="min-w-0 flex-1 truncate font-medium">{preset.title}</span>
                          <span
                            className={`shrink-0 text-[10px] font-medium ${
                              best ? "text-primary" : "text-muted-foreground"
                            }`}
                          >
                            {best ? `★${best}` : `${preset.bpm}`}
                          </span>
                        </label>
                      );
                    })}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border bg-card px-5 py-3">
          <Button type="button" variant="outline" size="sm" disabled={busy !== null} onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy !== null || !selectedIds.length}
            onClick={() => void handleExportLongPng()}
          >
            <ImageDown className="size-3.5" aria-hidden="true" />
            {busy === "png" ? "生成长图中…" : "导出合集长图 (PNG)"}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy !== null || !selectedIds.length}
            onClick={handleVectorPrint}
          >
            <Printer className="size-3.5" aria-hidden="true" />
            矢量打印
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={busy !== null || !selectedIds.length}
            onClick={() => void handleExportPdf()}
          >
            <FileDown className="size-3.5" aria-hidden="true" />
            {busy === "pdf" ? "渲染 PDF 中…" : "导出 A4 PDF"}
          </Button>
        </div>
      </section>
    </StudioDialog>
  );
}
