import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { StudioDialog, type DialogFeedback } from "@/components/studio-dialog";
import { summarizeBulkLyricsDraft } from "@/lyric-draft";
import type { OpenScore } from "@/session";
import type { LibraryCategoryCount, LibraryEditModal, LibraryScoreMeta } from "@/api/studio-types";

export interface LibraryDialogsProps {
  busy: boolean;
  status: DialogFeedback;
  current: OpenScore | null;
  categories: string[];
  categoryCounts: LibraryCategoryCount[];
  newCategory?: string;
  setNewCategory: (value: string | undefined) => void;
  onCreateCategory: (label: string) => void;
  libraryDelete?: LibraryScoreMeta;
  setLibraryDelete: (value: LibraryScoreMeta | undefined) => void;
  onConfirmDelete: (id: string) => void;
  libraryEdit?: LibraryEditModal;
  setLibraryEdit: (value: LibraryEditModal | undefined) => void;
  onSubmitEdit: (edit: LibraryEditModal) => Promise<boolean>;
  onQuickMoveCategory: (edit: LibraryEditModal, label: string, value: string) => Promise<boolean>;
}

export function LibraryDialogs({
  busy,
  status,
  current,
  categories,
  categoryCounts,
  newCategory,
  setNewCategory,
  onCreateCategory,
  libraryDelete,
  setLibraryDelete,
  onConfirmDelete,
  libraryEdit,
  setLibraryEdit,
  onSubmitEdit,
  onQuickMoveCategory,
}: LibraryDialogsProps) {
  const [confirmDiscardLyrics, setConfirmDiscardLyrics] = useState(false);
  const lyricsDirty = libraryEdit?.kind === "lyrics" && libraryEdit.initialText !== undefined
    && libraryEdit.text !== libraryEdit.initialText;
  const lyricsSummary = useMemo(
    () => (libraryEdit?.kind === "lyrics" ? summarizeBulkLyricsDraft(libraryEdit.text) : null),
    [libraryEdit],
  );
  useEffect(() => {
    setConfirmDiscardLyrics(false);
  }, [libraryEdit?.id, libraryEdit?.kind]);

  function requestCloseEdit() {
    if (busy) return;
    if (lyricsDirty) {
      setConfirmDiscardLyrics(true);
      return;
    }
    setConfirmDiscardLyrics(false);
    setLibraryEdit(undefined);
  }

  return (
    <>
      {newCategory !== undefined && (
        <StudioDialog label="新建分类" close={() => setNewCategory(undefined)} editor={{ busy, feedback: status }}>
          <form className="grid gap-3 p-4" onSubmit={(event) => {
            event.preventDefault();
            const label = newCategory.trim();
            if (label) onCreateCategory(label);
          }}>
            <label htmlFor="new-library-category">分类名称</label>
            <Input autoFocus required id="new-library-category" value={newCategory} disabled={busy}
              onChange={(event) => setNewCategory(event.target.value)} />
            <div className="studio-dialog-actions">
              <Button type="button" variant="outline" disabled={busy} onClick={() => setNewCategory(undefined)}>取消</Button>
              <Button type="submit" disabled={busy || !newCategory.trim()}>新建</Button>
            </div>
          </form>
        </StudioDialog>
      )}

      {libraryDelete && (
        <StudioDialog label="删除曲谱" appearance="danger" close={() => setLibraryDelete(undefined)} editor={{ busy, feedback: status }}>
          <div className="grid gap-4 p-4">
            <p className="studio-dialog-warning">
              确定从本地曲库删除《<strong>{libraryDelete.title || "未命名歌曲"}</strong>》？
            </p>
            <div className="studio-dialog-actions">
              <Button type="button" variant="outline" autoFocus disabled={busy} onClick={() => setLibraryDelete(undefined)}>取消</Button>
              <Button type="button" variant="destructive" disabled={busy}
                onClick={() => onConfirmDelete(libraryDelete.id)}>删除曲谱</Button>
            </div>
          </div>
        </StudioDialog>
      )}

      {libraryEdit && (
        <StudioDialog
          close={requestCloseEdit}
          layout={libraryEdit.kind === "rename" ? "scroll" : "fixed"}
          editor={{ busy, feedback: status }}
          label={libraryEdit.kind === "rename" ? "重命名曲谱" : libraryEdit.kind === "category" ? "移动到分类" : "批量编辑歌词"}
        >
          <form className={libraryEdit.kind === "rename" ? "grid gap-4 p-5" : "flex min-h-0 flex-auto flex-col overflow-hidden"} onSubmit={async (event) => {
            event.preventDefault();
            if (await onSubmitEdit(libraryEdit)) {
              setConfirmDiscardLyrics(false);
              setLibraryEdit(undefined);
            }
          }}>
            <div className={libraryEdit.kind === "rename" ? "grid gap-3" : "studio-dialog-body grid gap-3 p-5"}>
            {libraryEdit.kind === "lyrics" ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="m-0 text-sm font-medium">《{libraryEdit.title || "未命名曲谱"}》</p>
                  {lyricsSummary && (
                    <output className="rounded-md border border-border bg-secondary/70 px-2 py-0.5 text-[11px] font-medium tabular-nums text-foreground">
                      预览：{lyricsSummary.lineCount} 句歌词
                      {lyricsSummary.sectionCount > 0
                        ? ` · ${lyricsSummary.sectionCount} 个段落（${lyricsSummary.sections.slice(0, 4).join("、")}${lyricsSummary.sections.length > 4 ? "…" : ""}）`
                        : ""}
                    </output>
                  )}
                </div>
                <label htmlFor="library-edit" className="text-xs text-muted-foreground">
                  歌词（每句一行，支持粘贴多行纯文本、[主歌] / --- 副歌 --- 分段或 LRC 歌词）
                </label>
                <Textarea autoFocus id="library-edit" rows={14} disabled={busy}
                  placeholder={"[主歌]\n第一句歌词\n第二句歌词\n\n[副歌]\n第三句歌词"}
                  className="min-h-40 resize-y leading-relaxed"
                  value={libraryEdit.text} onChange={(event) => {
                    if (confirmDiscardLyrics) setConfirmDiscardLyrics(false);
                    setLibraryEdit({ ...libraryEdit, text: event.target.value });
                  }} />
                {Boolean(libraryEdit.existingLineCount && libraryEdit.existingLineCount > 0) && (
                  <p className="m-0 rounded-lg border border-border/80 bg-secondary/45 px-2.5 py-1.5 text-[11px] text-muted-foreground">
                    当前曲谱已有 {libraryEdit.existingLineCount} 句内容，保存后将按行更新为 {lyricsSummary?.lineCount ?? 0} 句（已有和弦按对应句保留，可随时撤销）。
                  </p>
                )}
                {confirmDiscardLyrics && (
                  <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs">
                    <span className="font-medium text-foreground">歌词有未保存的修改，确定放弃修改吗？</span>
                    <div className="flex items-center gap-1.5">
                      <Button type="button" size="xs" variant="outline" onClick={() => setConfirmDiscardLyrics(false)}>继续编辑</Button>
                      <Button type="button" size="xs" variant="destructive" onClick={() => { setConfirmDiscardLyrics(false); setLibraryEdit(undefined); }}>放弃修改</Button>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <>
                {libraryEdit.kind === "category" && (() => {
                  const targetCategoryLabel = current?.id === libraryEdit.id
                    ? (current.score.Category || "未分类")
                    : (libraryEdit.category?.trim() || "未分类");
                  return (
                    <>
                      <p className="m-0 text-sm">《{libraryEdit.title || "未命名曲谱"}》 · 当前分类 {targetCategoryLabel}</p>
                      <div className="grid gap-1" aria-label="已有分类">
                        {["未分类", ...categories.filter((item) => item !== "未分类")].map((item) => {
                          const value = item === "未分类" ? "" : item;
                          const isTargetCurrent = targetCategoryLabel === item;
                          const count = categoryCounts.find((cat) => cat.label === item)?.songs ?? 0;
                          return (
                            <Button key={item} type="button" size="sm" disabled={busy} className="justify-between"
                              variant={isTargetCurrent ? "default" : "outline"} aria-pressed={isTargetCurrent}
                              onClick={async () => {
                                if (await onQuickMoveCategory(libraryEdit, item, value)) setLibraryEdit(undefined);
                              }}>
                              <span>{item}</span>
                              <span>{isTargetCurrent ? "当前 · " : ""}{count} 首</span>
                            </Button>
                          );
                        })}
                      </div>
                    </>
                  );
                })()}
                <label htmlFor="library-edit" className="text-xs text-muted-foreground">
                  {libraryEdit.kind === "rename" ? "请输入新的歌曲名称" : "输入分类名称，留空为未分类"}
                </label>
                <Input autoFocus id="library-edit" value={libraryEdit.text} required={libraryEdit.kind === "rename"} disabled={busy}
                  onFocus={(event) => { if (libraryEdit.kind === "rename") event.currentTarget.select(); }}
                  list={libraryEdit.kind === "category" ? "library-edit-categories" : undefined}
                  onChange={(event) => setLibraryEdit({ ...libraryEdit, text: event.target.value })} />
                <datalist id="library-edit-categories">
                  {categories.filter((item) => item !== "未分类").map((item) => <option key={item} value={item} />)}
                </datalist>
              </>
            )}
            </div>
            <div className={libraryEdit.kind === "rename" ? "studio-dialog-actions" : "studio-dialog-footer"}>
              <Button type="button" variant="outline" disabled={busy} onClick={requestCloseEdit}>取消</Button>
              <Button type="submit" disabled={busy || (libraryEdit.kind === "rename" && !libraryEdit.text.trim())}>保存</Button>
            </div>
          </form>
        </StudioDialog>
      )}
    </>
  );
}
