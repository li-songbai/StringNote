import type { DragEvent, RefObject } from "react";
import { memo, useRef, useState } from "react";
import { DropdownMenu } from "radix-ui";
import { usePlatform } from "@/platform";
import { ArrowUpDown, ChevronDown, FolderKanban, Headphones, History, Library, Music2, Pencil, Plus, Search, Star, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ConfirmDialog, StudioDialog } from "@/components/studio-dialog";

const protectedCategories = new Set(["弹唱", "指弹", "电吉他solo", "未分类", "全部", "收藏"]);
function isCustomCategory(category: string): boolean {
  const normalized = category.trim().toLowerCase();
  return Boolean(normalized) && !protectedCategories.has(normalized);
}
import { LibraryRowMenu, type LibraryAction } from "@/components/library-row-menu";
import type { OpenScore } from "@/session";
import {
  libraryDate,
  librarySongDrag,
  revealLibraryRow,
  type LibraryCategoryCount,
  type LibrarySort,
  type LibrarySummary,
  type StudioMode,
} from "@/api/studio-types";

const SORT_LABELS: Record<LibrarySort, string> = {
  recent: "最近添加",
  titleAsc: "曲名 A–Z",
  backingFirst: "有伴奏优先",
};

export interface LibrarySidebarProps {
  mode: StudioMode;
  busy: boolean;
  current: OpenScore | null;
  width: number;
  onResize: (width: number) => void;
  query: string;
  onQueryChange: (query: string) => void;
  favoritesOnly: boolean;
  onToggleFavorites: () => void;
  backingOnly: boolean;
  onToggleBackingOnly: () => void;
  sort: LibrarySort;
  onSortChange: (sort: LibrarySort) => void;
  onResetFilters: () => void;
  category: string;
  onSelectCategory: (category: string) => void;
  categoryCounts: LibraryCategoryCount[];
  libraryCount: number;
  favoriteCount: number;
  backingCount: number;
  catalogReady?: boolean;
  catalogError?: string | null;
  onRetryCatalog?: () => void;
  rows: LibrarySummary[];
  recentSongs: { id: string; title: string }[];
  libraryResultsRef: RefObject<HTMLUListElement | null>;
  onScrollTopChange: (top: number) => void;
  onOpenScore: (id: string) => void;
  onCreateBlank: () => void;
  onLibraryAction: (id: string, action: LibraryAction) => void;
  onToggleCurrentFavorite: () => void;
  onChangeCategory: (category: string, next: string | null) => Promise<boolean>;
  onOpenNewCategory: () => void;
  onAllowDrop: (event: DragEvent) => void;
  onDropSong: (event: DragEvent, destination: { category: string } | { favorite: true }) => void;
}

export const LibrarySidebar = memo(function LibrarySidebar({
  mode,
  busy,
  current,
  width,
  onResize,
  query,
  onQueryChange,
  favoritesOnly,
  onToggleFavorites,
  backingOnly,
  onToggleBackingOnly,
  sort,
  onSortChange,
  onResetFilters,
  category,
  onSelectCategory,
  categoryCounts,
  libraryCount,
  favoriteCount,
  backingCount,
  catalogReady = true,
  catalogError = null,
  onRetryCatalog,
  rows,
  recentSongs,
  libraryResultsRef,
  onScrollTopChange,
  onOpenScore,
  onCreateBlank,
  onLibraryAction,
  onToggleCurrentFavorite,
  onChangeCategory,
  onOpenNewCategory,
  onAllowDrop,
  onDropSong,
}: LibrarySidebarProps) {
  const { androidPractice } = usePlatform();
  const dragStart = useRef<{ pointerId: number; x: number; width: number } | null>(null);
  const [catMenuOpen, setCatMenuOpen] = useState(false);
  const [catDialog, setCatDialog] = useState<{ kind: "rename" | "delete"; target: string; draft: string; error: string }>();
  const displayedRows = rows;
  const hasFilters = Boolean(query.trim() || favoritesOnly || backingOnly || category);
  const activeCategoryCount = category ? categoryCounts.find((c) => c.label === category)?.songs : undefined;
  void onToggleCurrentFavorite;

  return (
    <>
      <aside id="studio-library" className="studio-library flex shrink-0 flex-col border-r border-border bg-card"
        style={{ width, maxWidth: "55%" }}>
        <div className="studio-library-head">
          <span className="studio-library-caption"><Library className="size-4 text-primary" aria-hidden="true" />本地曲库
            <span className="studio-library-count">
              {category || favoritesOnly || backingOnly || query.trim()
                ? `${displayedRows.length >= 200 ? "200+" : displayedRows.length}/${libraryCount}`
                : libraryCount}
            </span>
          </span>
          <Button type="button" size="sm" variant="outline" className="h-7 shrink-0 rounded-lg px-2.5 text-xs font-medium" disabled={busy}
            onClick={onCreateBlank}>
            <Plus className="size-3.5 text-primary" aria-hidden="true" />新建
          </Button>
        </div>

        <div className="grid gap-2 border-b border-border bg-secondary/50 p-2.5">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input id="library-query" type="search" value={query} placeholder="搜索曲名、原唱、和弦…"
              className="h-8 rounded-lg border-border bg-card pl-8 text-[12.5px] shadow-2xs" onChange={(event) => onQueryChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "ArrowDown" || event.nativeEvent.isComposing) return;
                const list = libraryResultsRef.current;
                const row = list?.querySelector<HTMLButtonElement>(".studio-library-row:not(:disabled)");
                if (!list || !row) return;
                event.preventDefault();
                row.focus({ preventScroll: true });
                revealLibraryRow(list, row);
              }} />
          </div>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(0,1fr))] gap-0.5 rounded-lg border border-border/70 bg-secondary/80 p-0.5" role="group" aria-label="曲库快速筛选">
            <Button type="button" size="sm" aria-pressed={!favoritesOnly && !category && !backingOnly}
              className={`h-7 rounded-md border px-2 text-xs ${!favoritesOnly && !category && !backingOnly ? "border-border/90 bg-card font-semibold text-foreground shadow-2xs hover:bg-card" : "border-transparent text-muted-foreground hover:text-foreground"}`}
              variant="ghost"
              onClick={onResetFilters}>全部 <span className="opacity-75 tabular-nums">{libraryCount}</span></Button>
            <Button type="button" size="sm" aria-pressed={favoritesOnly}
              className={`h-7 rounded-md border px-2 text-xs ${favoritesOnly ? "border-[var(--tint-border)] bg-accent font-semibold text-accent-foreground shadow-2xs hover:bg-accent" : "border-transparent text-muted-foreground hover:text-foreground"}`}
              variant="ghost"
              onDragOver={onAllowDrop} onDrop={(event) => onDropSong(event, { favorite: true })}
              onClick={onToggleFavorites}><Star className="size-3" aria-hidden="true" />收藏 <span className="opacity-75 tabular-nums">{favoriteCount}</span></Button>
            {backingCount > 0 && (
              <Button type="button" size="sm" aria-pressed={backingOnly}
                className={`h-7 rounded-md border px-2 text-xs ${backingOnly ? "border-[var(--tint-border)] bg-accent font-semibold text-accent-foreground shadow-2xs hover:bg-accent" : "border-transparent text-muted-foreground hover:text-foreground"}`}
                variant="ghost"
                title="只看已绑定伴奏音频的曲谱（全库筛选）"
                onClick={onToggleBackingOnly}>
                <Headphones className="size-3" aria-hidden="true" />伴奏 <span className="opacity-75 tabular-nums">{backingCount}</span>
              </Button>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <DropdownMenu.Root open={catMenuOpen} onOpenChange={setCatMenuOpen}>
              <DropdownMenu.Trigger asChild>
                <Button type="button" size="sm" variant={category ? "secondary" : "outline"}
                  className="h-7 min-w-0 flex-1 justify-between rounded-lg px-2.5 text-xs"
                  disabled={busy} aria-label="按分类筛选或管理分类">
                  <span className="flex min-w-0 items-center gap-1.5 truncate">
                    <FolderKanban className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
                    <span className="truncate">{category ? `${category} (${activeCategoryCount ?? 0})` : "全部分类"}</span>
                  </span>
                  <ChevronDown className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
                </Button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content className="library-menu min-w-[228px]" align="start" sideOffset={4} collisionPadding={8}>
                  <DropdownMenu.Item className="library-menu-item flex items-center justify-between gap-2"
                    onSelect={() => { if (category) onSelectCategory(category); }}>
                    <span>全部分类</span>
                    <span className="text-xs text-muted-foreground">{libraryCount}</span>
                  </DropdownMenu.Item>
                  <DropdownMenu.Separator className="library-menu-separator" />
                  {categoryCounts.map(({ label: item, songs }) => {
                    const custom = mode === "compose" && isCustomCategory(item);
                    return (
                      <div key={item} className="flex items-center gap-1"
                        onDragOver={onAllowDrop} onDrop={(event) => onDropSong(event, { category: item })}>
                        <DropdownMenu.Item
                          className={`library-menu-item flex min-w-0 flex-1 items-center justify-between gap-2 ${category === item ? "bg-accent font-semibold text-accent-foreground" : ""}`}
                          onSelect={() => onSelectCategory(item)}>
                          <span className="truncate">{item}</span>
                          <span className="text-xs opacity-70">{songs}</span>
                        </DropdownMenu.Item>
                        {custom && (
                          <div className="flex shrink-0 items-center gap-1 pr-0.5">
                            <Button type="button" size="icon" variant="ghost"
                              className={`${androidPractice ? "size-9" : "size-7"} rounded-md text-muted-foreground hover:text-foreground`}
                              aria-label={`重命名分类：${item}`} title={`重命名分类：${item}`}
                              onClick={(event) => {
                                event.stopPropagation();
                                setCatMenuOpen(false);
                                setCatDialog({ kind: "rename", target: item, draft: item, error: "" });
                              }}>
                              <Pencil className="size-3.5" aria-hidden="true" />
                            </Button>
                            <Button type="button" size="icon" variant="ghost"
                              className={`${androidPractice ? "size-9" : "size-7"} rounded-md text-destructive/80 hover:bg-destructive/10 hover:text-destructive`}
                              aria-label={`删除分类：${item}`} title={`删除分类：${item}`}
                              onClick={(event) => {
                                event.stopPropagation();
                                setCatMenuOpen(false);
                                setCatDialog({ kind: "delete", target: item, draft: item, error: "" });
                              }}>
                              <Trash2 className="size-3.5" aria-hidden="true" />
                            </Button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {mode === "compose" && (
                    <>
                      <DropdownMenu.Separator className="library-menu-separator" />
                      <DropdownMenu.Item className="library-menu-item flex items-center gap-1.5 font-medium text-primary"
                        onSelect={onOpenNewCategory}>
                        <Plus className="size-3.5" aria-hidden="true" />新建分类…
                      </DropdownMenu.Item>
                    </>
                  )}
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>

            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <Button type="button" size="icon-xs" variant={sort !== "recent" ? "secondary" : "ghost"}
                  className="h-7 w-7 shrink-0 rounded-lg text-muted-foreground hover:text-foreground"
                  disabled={busy} aria-label={`排序方式：${SORT_LABELS[sort]}`}
                  title={`排序：${SORT_LABELS[sort]}`}>
                  <ArrowUpDown className="size-3.5" aria-hidden="true" />
                </Button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content className="library-menu min-w-32" align="end" sideOffset={4} collisionPadding={8}>
                  {(Object.keys(SORT_LABELS) as LibrarySort[]).map((option) => (
                    <DropdownMenu.Item key={option}
                      className={`library-menu-item flex items-center justify-between gap-2 ${sort === option ? "bg-accent font-semibold text-accent-foreground" : ""}`}
                      onSelect={() => onSortChange(option)}>
                      <span>{SORT_LABELS[option]}</span>
                      {sort === option && <span className="text-xs">✓</span>}
                    </DropdownMenu.Item>
                  ))}
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>

            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <Button type="button" size="sm" variant="ghost" className="h-7 shrink-0 gap-1 rounded-lg px-2 text-xs text-muted-foreground hover:text-foreground"
                  disabled={busy} aria-label="最近打开的曲谱">
                  <History className="size-3.5" aria-hidden="true" />
                  <span>最近</span>
                  <ChevronDown className="size-3 opacity-70" aria-hidden="true" />
                </Button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content className="library-menu" align="end" sideOffset={4} collisionPadding={8}>
                  {!recentSongs.length && <DropdownMenu.Item className="library-menu-item" disabled>暂无最近打开记录</DropdownMenu.Item>}
                  {recentSongs.map((item) => (
                    <DropdownMenu.Item key={item.id} className="library-menu-item"
                      onSelect={() => onOpenScore(item.id)}>
                      {rows.find((row) => row.id === item.id)?.title || item.title}
                    </DropdownMenu.Item>
                  ))}
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </div>
        </div>

        <ul ref={libraryResultsRef} id="library-results" aria-label="曲库搜索结果" className="studio-library-results"
          onScroll={(event) => onScrollTopChange(event.currentTarget.scrollTop)}
          onKeyDown={(event) => {
            if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
            const origin = event.target instanceof Element ? event.target.closest(".studio-library-row") : null;
            if (!origin || !["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
            const list = event.currentTarget;
            const buttons = Array.from(list.querySelectorAll<HTMLButtonElement>(".studio-library-row:not(:disabled)"));
            const index = buttons.findIndex((button) => button === origin);
            if (index < 0) return;
            const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
              : Math.max(0, Math.min(buttons.length - 1, index + (event.key === "ArrowUp" ? -1 : 1)));
            event.preventDefault();
            buttons[next].focus({ preventScroll: true });
            revealLibraryRow(list, buttons[next]);
          }}>
          {displayedRows.length ? displayedRows.map((row) => {
            const active = row.id === current?.id;
            const capo = Number(row.capo.match(/\d+/)?.[0] ?? 0);
            const updated = libraryDate(row.legacy_updated_at);
            return (
              <li key={row.id}>
                <LibraryRowMenu title={row.title} favorite={row.favorite} hasBacking={row.has_backing} backingBytes={row.backing_bytes}
                  busy={busy || mode !== "compose"} readOnly={mode !== "compose"} onAction={(action) => onLibraryAction(row.id, action)}>
                  <button type="button" disabled={busy} aria-current={active}
                    draggable={!androidPractice && mode === "compose" && !busy} onDragStart={(event) => {
                      event.dataTransfer.effectAllowed = "move";
                      event.dataTransfer.setData(librarySongDrag, row.id);
                    }}
                    onClick={() => onOpenScore(row.id)}
                    className="studio-library-row"
                    title={[row.title, row.key, capo > 0 && `变调夹 ${capo} 品`, row.artist, row.category, updated].filter(Boolean).join(" · ")}>
                    <span className="library-key">
                      {row.key || <Music2 className="size-4" aria-hidden="true" />}
                    </span>
                    <div className="flex min-w-0 items-center justify-between gap-2">
                      <span className="min-w-0 truncate text-[13.5px] font-semibold tracking-[-0.01em]">{row.title || "未命名歌曲"}</span>
                      <div className="ml-auto flex shrink-0 items-center gap-1.5">
                        {row.has_backing && (
                          <span
                            className="inline-flex items-center text-primary/80"
                            title={row.backing_bytes && row.backing_bytes > 0 ? `已绑伴奏 (${(row.backing_bytes / (1024 * 1024)).toFixed(1)} MB)` : "已绑伴奏"}
                          >
                            <Headphones className="size-3.5" aria-label="已绑伴奏" />
                          </span>
                        )}
                        {row.favorite && <Star className="size-3.5 shrink-0 fill-amber-400 text-amber-400" />}
                      </div>
                    </div>
                    <div className="studio-library-meta">
                      <span className="truncate">{[row.artist || "未知歌手", capo > 0 && `变调夹 ${capo} 品`, row.category || "未分类"].filter(Boolean).join(" · ")}</span>
                      {updated && <time dateTime={row.legacy_updated_at ?? undefined} title="旧曲谱记录时间">{updated}</time>}
                    </div>
                  </button>
                </LibraryRowMenu>
              </li>
            );
          }) : (
            <li className="grid justify-items-center gap-2.5 px-3 py-8 text-center text-xs text-muted-foreground">
              <Music2 className="size-6 opacity-60" aria-hidden="true" />
              {!catalogReady ? (
                <span>正在读取本地曲库…</span>
              ) : catalogError && libraryCount === 0 ? (
                <>
                  <span>曲库读取失败，请重试。</span>
                  {onRetryCatalog && (
                    <Button type="button" size="xs" variant="outline" disabled={busy} onClick={onRetryCatalog}>
                      重试读取
                    </Button>
                  )}
                </>
              ) : hasFilters ? (
                <>
                  <span>没有匹配的曲谱。</span>
                  <Button type="button" size="xs" variant="outline" onClick={() => {
                    onQueryChange("");
                    onResetFilters();
                  }}>清空筛选条件</Button>
                </>
              ) : (
                <>
                  <span className="font-medium text-foreground">本地曲库暂无曲谱</span>
                  <span className="leading-relaxed">这里用于本地离线保存、分类和检索你的全部吉他谱。新建或导入后即可点选打开。</span>
                </>
              )}
            </li>
          )}
        </ul>
      </aside>
      {catDialog && catDialog.kind === "delete" && (
        <ConfirmDialog
          label="删除分类"
          confirmLabel="删除分类"
          busy={busy}
          close={() => setCatDialog(undefined)}
          onConfirm={async () => {
            try {
              const ok = await onChangeCategory(catDialog.target, null);
              if (ok) setCatDialog(undefined);
            } catch (reason) {
              setCatDialog((prev) => prev ? { ...prev, error: reason instanceof Error ? reason.message : String(reason) } : prev);
            }
          }}
        >
          <div className="grid gap-2">
            <span>删除分类「<strong>{catDialog.target}</strong>」后，分类中的曲谱将移入「弹唱」。</span>
            {catDialog.error && <p role="alert" className="m-0 text-xs text-destructive">{catDialog.error}</p>}
          </div>
        </ConfirmDialog>
      )}
      {catDialog && catDialog.kind === "rename" && (
        <StudioDialog
          close={() => { if (!busy) setCatDialog(undefined); }}
          label="重命名分类"
          size="confirm"
          editor={{ busy }}
        >
          <form className="grid gap-3.5 p-4" onSubmit={async (event) => {
            event.preventDefault();
            if (busy) return;
            try {
              const ok = await onChangeCategory(catDialog.target, catDialog.draft.trim());
              if (ok) setCatDialog(undefined);
            } catch (reason) {
              setCatDialog((prev) => prev ? { ...prev, error: reason instanceof Error ? reason.message : String(reason) } : prev);
            }
          }}>
            <label className="grid gap-1 text-sm">
              新分类名称
              <Input autoFocus required value={catDialog.draft} disabled={busy}
                onChange={(event) => setCatDialog((prev) => prev ? { ...prev, draft: event.target.value } : prev)} />
            </label>
            {catDialog.error && <p role="alert" className="m-0 text-xs text-destructive">{catDialog.error}</p>}
            <div className="flex justify-end gap-2 pt-1">
              <Button type="button" size="sm" variant="outline" disabled={busy}
                onClick={() => setCatDialog(undefined)}>取消</Button>
              <Button type="submit" size="sm"
                disabled={busy || !catDialog.draft.trim() || catDialog.draft.trim() === catDialog.target}>
                保存名称
              </Button>
            </div>
          </form>
        </StudioDialog>
      )}

      <div role="separator" aria-label="调整曲库宽度" aria-orientation="vertical" aria-controls="studio-library"
        aria-valuemin={170} aria-valuemax={420} aria-valuenow={width} tabIndex={0}
        className="studio-resizer w-1 shrink-0 cursor-col-resize touch-none bg-transparent hover:bg-primary/40 focus-visible:bg-primary/50"
        onPointerDown={(event) => {
          if (event.button !== 0 || !event.isPrimary) return;
          event.preventDefault();
          dragStart.current = { pointerId: event.pointerId, x: event.clientX, width };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const start = dragStart.current;
          if (start?.pointerId === event.pointerId) onResize(start.width + event.clientX - start.x);
        }}
        onLostPointerCapture={() => { dragStart.current = null; }}
        onKeyDown={(event) => {
          const nextWidth = event.key === "ArrowLeft" ? width - 10
            : event.key === "ArrowRight" ? width + 10
            : event.key === "Home" ? 170 : event.key === "End" ? 420 : null;
          if (nextWidth !== null) {
            event.preventDefault();
            event.stopPropagation();
            onResize(nextWidth);
          }
        }} />
    </>
  );
});
