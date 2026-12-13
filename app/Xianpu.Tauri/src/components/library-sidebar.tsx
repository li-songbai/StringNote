import type { DragEvent, RefObject } from "react";
import { useRef, useState } from "react";
import { DropdownMenu } from "radix-ui";
import { Headphones, Plus, Search, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LibraryCategoryMenu } from "@/components/library-category-menu";
import { LibraryRowMenu, type LibraryAction } from "@/components/library-row-menu";
import type { OpenScore } from "@/session";
import {
  libraryDate,
  librarySongDrag,
  revealLibraryRow,
  type LibraryCategoryCount,
  type LibrarySummary,
  type StudioMode,
} from "@/api/studio-types";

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
  onResetFilters: () => void;
  category: string;
  onSelectCategory: (category: string) => void;
  categoryCounts: LibraryCategoryCount[];
  libraryCount: number;
  favoriteCount: number;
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
  onExportBackup: () => void;
  onTriggerRestoreBackup: () => void;
  onOpenSnapshots: () => void;
}

export function LibrarySidebar({
  mode,
  busy,
  current,
  width,
  onResize,
  query,
  onQueryChange,
  favoritesOnly,
  onToggleFavorites,
  onResetFilters,
  category,
  onSelectCategory,
  categoryCounts,
  libraryCount,
  favoriteCount,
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
  onExportBackup,
  onTriggerRestoreBackup,
  onOpenSnapshots,
}: LibrarySidebarProps) {
  const dragStart = useRef<{ pointerId: number; x: number; width: number } | null>(null);
  const [backingOnly, setBackingOnly] = useState(false);
  const score = current?.score;
  const backingCount = rows.filter((row) => row.has_backing).length;
  const displayedRows = backingOnly ? rows.filter((row) => row.has_backing) : rows;

  return (
    <>
      <aside id="studio-library" className="studio-library flex shrink-0 flex-col border-r border-border bg-card"
        style={{ width, maxWidth: "55%" }}>
        <div className="studio-library-head">
          <span className="studio-library-caption">本地曲库
            <span className="studio-library-count">
              {category || favoritesOnly || backingOnly || query.trim()
                ? `${displayedRows.length >= 200 ? "200+" : displayedRows.length}/${libraryCount}`
                : libraryCount}
            </span>
          </span>
          <Button type="button" size="sm" variant="outline" className="h-7 rounded-lg px-2.5 text-xs font-medium" disabled={busy}
            onClick={onCreateBlank}>
            <Plus className="size-3.5 text-primary" />新建
          </Button>
          <Button type="button" size="sm" variant="ghost" className="h-7 rounded-lg px-2 text-xs text-muted-foreground hover:text-foreground" disabled={busy || !current}
            onClick={() => current && onLibraryAction(current.id, "duplicate")}>副本</Button>
        </div>

        <div className="grid gap-2.5 border-b border-border bg-secondary/50 p-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input id="library-query" type="search" value={query} placeholder="搜索歌名、原唱、歌词或和弦…"
              className="h-8.5 rounded-lg border-border bg-card pl-8 text-[12.5px] shadow-2xs" onChange={(event) => onQueryChange(event.target.value)}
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
          <div className="flex flex-wrap gap-1.5">
            <Button type="button" size="sm" className="h-6.5 rounded-full px-2.5 text-xs"
              variant={!favoritesOnly && !category && !backingOnly ? "default" : "outline"}
              onClick={() => { setBackingOnly(false); onResetFilters(); }}>全部 <span className="opacity-75">{libraryCount}</span></Button>
            <Button type="button" size="sm" className="h-6.5 rounded-full px-2.5 text-xs"
              variant={favoritesOnly ? "default" : "outline"}
              onDragOver={onAllowDrop} onDrop={(event) => onDropSong(event, { favorite: true })}
              onClick={onToggleFavorites}>★ 收藏 <span className="opacity-75">{favoriteCount}</span></Button>
            {backingCount > 0 && (
              <Button type="button" size="sm" className="h-6.5 rounded-full px-2.5 text-xs"
                variant={backingOnly ? "default" : "outline"}
                title="只看已绑定伴奏音频的曲谱"
                onClick={() => setBackingOnly((v) => !v)}>
                <Headphones className="size-3" />伴奏 <span className="opacity-75">{backingCount}</span>
              </Button>
            )}
            {categoryCounts.map(({ label: item, songs }) => (
              <LibraryCategoryMenu key={item} category={item} enabled={mode === "compose"} busy={busy} change={onChangeCategory}>
                <Button type="button" size="sm" className="h-6.5 rounded-full px-2.5 text-xs"
                  variant={category === item ? "default" : "outline"}
                  onDragOver={onAllowDrop} onDrop={(event) => onDropSong(event, { category: item })}
                  onClick={() => onSelectCategory(item)}>
                  {item} <span className="opacity-75">{songs}</span>
                </Button>
              </LibraryCategoryMenu>
            ))}
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <Button type="button" size="sm" variant="ghost" className="h-6.5 rounded-full px-2.5 text-xs text-muted-foreground hover:text-foreground"
                  disabled={busy}>最近打开 ▾</Button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content className="library-menu" align="start" sideOffset={4} collisionPadding={8}>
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
            {mode === "compose" && (
              <Button type="button" size="sm" variant="ghost"
                className="h-6.5 rounded-full border border-dashed border-border px-2.5 text-xs text-muted-foreground hover:border-primary/40 hover:text-foreground" disabled={busy}
                onClick={onOpenNewCategory}>＋ 分类</Button>
            )}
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
            const updated = libraryDate(row.legacy_updated_at);
            return (
              <li key={row.id}>
                <LibraryRowMenu favorite={row.favorite} hasBacking={row.has_backing} backingBytes={row.backing_bytes}
                  busy={busy || mode !== "compose"} onAction={(action) => onLibraryAction(row.id, action)}>
                  <button type="button" disabled={busy} aria-current={active}
                    draggable={mode === "compose" && !busy} onDragStart={(event) => {
                      event.dataTransfer.effectAllowed = "move";
                      event.dataTransfer.setData(librarySongDrag, row.id);
                    }}
                    onClick={() => onOpenScore(row.id)}
                    className="studio-library-row">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[13.5px] font-semibold tracking-[-0.01em]">{row.title || "未命名歌曲"}</span>
                      <div className="ml-auto flex shrink-0 items-center gap-1.5">
                        {row.has_backing && (
                          <span
                            className="inline-flex items-center text-primary/80"
                            title={row.backing_bytes && row.backing_bytes > 0 ? `已绑伴奏 (${(row.backing_bytes / (1024 * 1024)).toFixed(1)} MB)` : "已绑伴奏"}
                          >
                            <Headphones className="size-3.5" aria-label="已绑伴奏" />
                          </span>
                        )}
                        {row.key && (
                          <span className="rounded-md border border-[var(--tint-border)] bg-accent px-1.5 py-0.5 text-[11.5px] font-semibold leading-none text-accent-foreground">
                            {row.key}{Number.parseInt(row.capo.match(/\d+/)?.[0] ?? "0", 10) > 0 ? ` · ${row.capo.match(/\d+/)?.[0]}品` : ""}
                          </span>
                        )}
                        {row.favorite && <Star className="size-3.5 shrink-0 fill-amber-400 text-amber-400" />}
                      </div>
                    </div>
                    <div className="studio-library-meta">
                      <span className="truncate">{[row.artist || "未知歌手", row.category || "未分类"].join(" · ")}</span>
                      {updated && <time dateTime={row.legacy_updated_at ?? undefined} title="旧曲谱记录时间">{updated}</time>}
                    </div>
                  </button>
                </LibraryRowMenu>
              </li>
            );
          }) : (
            <li className="px-2 py-6 text-center text-xs text-muted-foreground">
              {query.trim() || favoritesOnly || backingOnly || category ? "没有匹配曲谱。" : "曲库暂无曲谱，点击左上角导入或新建。"}
            </li>
          )}
        </ul>

        {mode === "compose" && current && (
          <div className="studio-library-actions">
            <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={busy}
              onClick={onToggleCurrentFavorite}>
              <Star className={`size-3 ${score?.Favorite ? "fill-amber-400 text-amber-400" : ""}`} />
              {score?.Favorite ? "已藏" : "收藏"}
            </Button>
            <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={busy}
              onClick={() => onLibraryAction(current.id, "rename")}>重命名</Button>
            <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={busy}
              onClick={() => onLibraryAction(current.id, "lyrics")}>改词</Button>
            <Button type="button" size="sm" variant="outline" className="studio-library-delete" disabled={busy}
              onClick={() => onLibraryAction(current.id, "delete")}>删除</Button>
          </div>
        )}

        {mode === "compose" && (
          <div className="studio-library-backups" aria-label="曲库备份">
            <Button id="export-library-backup" type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs"
              disabled={busy} onClick={onExportBackup}>导出备份</Button>
            <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs"
              disabled={busy} onClick={onTriggerRestoreBackup}>恢复备份</Button>
            <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" disabled={busy}
              onClick={onOpenSnapshots}>历史快照</Button>
          </div>
        )}
      </aside>

      <div role="separator" aria-label="调整曲库宽度" aria-orientation="vertical" aria-controls="studio-library"
        aria-valuemin={170} aria-valuemax={420} aria-valuenow={width} tabIndex={0}
        className="w-1 shrink-0 cursor-col-resize touch-none bg-border/60 hover:bg-primary/40 focus-visible:bg-primary/50"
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
}
