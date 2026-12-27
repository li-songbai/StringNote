import { useMemo } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmDialog, StudioDialog, StudioInspector, useStudioDialogDismiss, type DialogFeedback } from "@/components/studio-dialog";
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

function LibraryEditFooter({ busy, kind, disabledSave, fallbackClose }: {
  busy: boolean;
  kind: LibraryEditModal["kind"];
  disabledSave: boolean;
  fallbackClose: () => void;
}) {
  const dismiss = useStudioDialogDismiss(fallbackClose);
  return (
    <div className={kind === "rename" ? "studio-dialog-actions" : "studio-dialog-footer"}>
      <Button type="button" variant="outline" disabled={busy} onClick={dismiss}>取消</Button>
      <Button type="submit" disabled={disabledSave}>保存</Button>
    </div>
  );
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
  const lyricsDirty = libraryEdit?.kind === "lyrics" && libraryEdit.initialText !== undefined
    && libraryEdit.text !== libraryEdit.initialText;
  const lyricsSummary = useMemo(
    () => (libraryEdit?.kind === "lyrics" ? summarizeBulkLyricsDraft(libraryEdit.text) : null),
    [libraryEdit],
  );

  return (
    <>
      {newCategory !== undefined && (
        <StudioDialog label="新建分类" size="confirm" close={() => setNewCategory(undefined)} editor={{ busy, feedback: status }}>
          <form className="grid gap-3 p-4" onSubmit={(event) => {
            event.preventDefault();
            const label = newCategory.trim();
            if (label) onCreateCategory(label);
          }}>
            <label htmlFor="new-library-category" className="text-xs font-medium text-foreground">分类名称</label>
            <Input autoFocus required id="new-library-category" value={newCategory} disabled={busy}
              onChange={(event) => setNewCategory(event.target.value)} />
            <div className="flex justify-end gap-2 pt-1">
              <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setNewCategory(undefined)}>取消</Button>
              <Button type="submit" size="sm" disabled={busy || !newCategory.trim()}>新建</Button>
            </div>
          </form>
        </StudioDialog>
      )}

      {libraryDelete && (
        <ConfirmDialog
          label="删除曲谱"
          confirmLabel="删除曲谱"
          busy={busy}
          feedback={status}
          close={() => setLibraryDelete(undefined)}
          onConfirm={() => onConfirmDelete(libraryDelete.id)}
        >
          确定从本地曲库删除《<strong>{libraryDelete.title || "未命名歌曲"}</strong>》？
        </ConfirmDialog>
      )}

      {libraryEdit?.kind === "lyrics" && (
        <StudioInspector
          label="批量编辑歌词"
          subtitle={`《${libraryEdit.title || "未命名曲谱"}》`}
          wide
          busy={busy}
          dirty={lyricsDirty}
          dirtyPrompt="歌词有未保存的修改，确定放弃修改吗？"
          feedback={status}
          close={() => { if (!busy) setLibraryEdit(undefined); }}
        >
          <form className="flex min-h-0 flex-auto flex-col overflow-hidden" onSubmit={async (event) => {
            event.preventDefault();
            if (await onSubmitEdit(libraryEdit)) setLibraryEdit(undefined);
          }}>
            <div className="studio-dialog-body flex flex-col gap-2.5 p-4">
              {lyricsSummary && (
                <output className="shrink-0 rounded-md border border-border bg-secondary/70 px-2.5 py-1 text-[11.5px] font-medium tabular-nums text-foreground">
                  预览：{lyricsSummary.lineCount} 句歌词
                  {lyricsSummary.sectionCount > 0
                    ? ` · ${lyricsSummary.sectionCount} 个段落（${lyricsSummary.sections.slice(0, 4).join("、")}${lyricsSummary.sections.length > 4 ? "…" : ""}）`
                    : ""}
                </output>
              )}
              <label htmlFor="library-edit" className="shrink-0 text-xs text-muted-foreground">
                每句一行，支持 [主歌] / --- 副歌 --- 分段或 LRC 歌词
              </label>
              <Textarea autoFocus id="library-edit" rows={16} disabled={busy}
                placeholder={"[主歌]\n第一句歌词\n第二句歌词\n\n[副歌]\n第三句歌词"}
                className="min-h-56 flex-1 resize-none leading-relaxed"
                value={libraryEdit.text} onChange={(event) => setLibraryEdit({ ...libraryEdit, text: event.target.value })} />
              {Boolean(libraryEdit.existingLineCount && libraryEdit.existingLineCount > 0) && (
                <p className="m-0 shrink-0 rounded-md border border-border/80 bg-secondary/45 px-2.5 py-1.5 text-[11px] text-muted-foreground">
                  原谱已有 {libraryEdit.existingLineCount} 句，保存后更新为 {lyricsSummary?.lineCount ?? 0} 句（已有和弦按句保留，可撤销）。
                </p>
              )}
            </div>
            <LibraryEditFooter
              busy={busy}
              kind="lyrics"
              disabledSave={busy}
              fallbackClose={() => setLibraryEdit(undefined)}
            />
          </form>
        </StudioInspector>
      )}

      {libraryEdit && libraryEdit.kind !== "lyrics" && (
        <StudioDialog
          close={() => { if (!busy) setLibraryEdit(undefined); }}
          size="confirm"
          layout={libraryEdit.kind === "rename" ? "scroll" : "fixed"}
          editor={{ busy, feedback: status }}
          label={libraryEdit.kind === "rename" ? "重命名曲谱" : "移动到分类"}
        >
          <form className={libraryEdit.kind === "rename" ? "grid gap-3 p-4" : "flex min-h-0 flex-auto flex-col overflow-hidden"} onSubmit={async (event) => {
            event.preventDefault();
            if (await onSubmitEdit(libraryEdit)) {
              setLibraryEdit(undefined);
            }
          }}>
            <div className={libraryEdit.kind === "rename" ? "grid gap-2.5" : "studio-dialog-body grid gap-3 p-4"}>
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
            </div>
            <LibraryEditFooter
              busy={busy}
              kind={libraryEdit.kind}
              disabledSave={busy || (libraryEdit.kind === "rename" && !libraryEdit.text.trim())}
              fallbackClose={() => setLibraryEdit(undefined)}
            />
          </form>
        </StudioDialog>
      )}
    </>
  );
}
