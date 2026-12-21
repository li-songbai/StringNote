import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { StudioDialog, type DialogFeedback } from "@/components/studio-dialog";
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
          close={() => { if (!busy) setLibraryEdit(undefined); }}
          layout={libraryEdit.kind === "rename" ? "scroll" : "fixed"}
          editor={{ busy, feedback: status }}
          label={libraryEdit.kind === "rename" ? "重命名曲谱" : libraryEdit.kind === "category" ? "移动到分类" : "批量编辑歌词"}
        >
          <form className={libraryEdit.kind === "rename" ? "grid gap-4 p-5" : "flex min-h-0 flex-auto flex-col overflow-hidden"} onSubmit={async (event) => {
            event.preventDefault();
            if (await onSubmitEdit(libraryEdit)) setLibraryEdit(undefined);
          }}>
            <div className={libraryEdit.kind === "rename" ? "grid gap-3" : "studio-dialog-body grid gap-3 p-5"}>
            {libraryEdit.kind === "lyrics" ? (
              <>
                <p className="m-0 text-sm font-medium">《{libraryEdit.title || "未命名曲谱"}》</p>
                <label htmlFor="library-edit" className="text-xs text-muted-foreground">歌词（每句一行，可用 [主歌] 分段或粘贴 LRC）</label>
                <Textarea autoFocus id="library-edit" rows={14} disabled={busy}
                  className="min-h-40 resize-y leading-relaxed"
                  value={libraryEdit.text} onChange={(event) => setLibraryEdit({ ...libraryEdit, text: event.target.value })} />
              </>
            ) : (
              <>
                {libraryEdit.kind === "category" && (
                  <p className="m-0 text-sm">《{libraryEdit.title || "未命名曲谱"}》 · 当前分类 {current?.id === libraryEdit.id ? current.score.Category || "未分类" : "已切换曲谱"}</p>
                )}
                {libraryEdit.kind === "category" && (
                  <div className="grid gap-1" aria-label="已有分类">
                    {["未分类", ...categories.filter((item) => item !== "未分类")].map((item) => {
                      const value = item === "未分类" ? "" : item;
                      const currentCategory = current?.id === libraryEdit.id && (current.score.Category || "未分类") === item;
                      const count = categoryCounts.find((cat) => cat.label === item)?.songs ?? 0;
                      return (
                        <Button key={item} type="button" size="sm" disabled={busy} className="justify-between"
                          variant={currentCategory ? "default" : "outline"} aria-pressed={currentCategory}
                          onClick={async () => {
                            if (await onQuickMoveCategory(libraryEdit, item, value)) setLibraryEdit(undefined);
                          }}>
                          <span>{item}</span>
                          <span>{currentCategory ? "当前 · " : ""}{count} 首</span>
                        </Button>
                      );
                    })}
                  </div>
                )}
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
              <Button type="button" variant="outline" disabled={busy} onClick={() => setLibraryEdit(undefined)}>取消</Button>
              <Button type="submit" disabled={busy || (libraryEdit.kind === "rename" && !libraryEdit.text.trim())}>保存</Button>
            </div>
          </form>
        </StudioDialog>
      )}
    </>
  );
}
