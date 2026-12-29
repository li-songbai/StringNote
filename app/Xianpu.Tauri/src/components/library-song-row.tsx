import { memo, useLayoutEffect, useMemo, useRef } from "react";
import { DropdownMenu } from "radix-ui";
import { Ellipsis, Headphones, Music2, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LibraryRowMenuItems, type LibraryAction } from "@/components/library-row-menu";
import { libraryDate, librarySongDrag, type LibrarySummary } from "@/api/studio-types";

// Keep row callbacks stable while always dispatching through the committed workspace.
export function useRowActions(onOpenScore: LibrarySongRowProps["onOpenScore"], onLibraryAction: LibrarySongRowProps["onLibraryAction"]) {
  const latest = useRef({ onOpenScore, onLibraryAction });
  useLayoutEffect(() => { latest.current = { onOpenScore, onLibraryAction }; }, [onOpenScore, onLibraryAction]);
  return useMemo(() => ({
    onOpenScore: (id: string) => latest.current.onOpenScore(id),
    onLibraryAction: (id: string, action: LibraryAction) => latest.current.onLibraryAction(id, action),
  }), []);
}

export interface LibrarySongRowProps {
  row: LibrarySummary;
  active: boolean;
  busy: boolean;
  readOnly: boolean;
  androidPractice: boolean;
  menuOpen: boolean;
  onOpenScore: (id: string) => void;
  onToggleMenu: (id: string | null) => void;
  onLibraryAction: (id: string, action: LibraryAction) => void;
}

/**
 * Memoized library song row (B1/B6):
 * - Avoids mounting 200 idle Radix DropdownMenu & ContextMenu providers.
 * - Right-click context menu is delegated to a single shared provider on the list.
 * - DropdownMenu mounts on demand only for the single row whose menu button is active.
 */
export const LibrarySongRow = memo(function LibrarySongRow({
  row,
  active,
  busy,
  readOnly,
  androidPractice,
  menuOpen,
  onOpenScore,
  onToggleMenu,
  onLibraryAction,
}: LibrarySongRowProps) {
  const capo = Number(row.capo.match(/\d+/)?.[0] ?? 0);
  const updated = libraryDate(row.legacy_updated_at);
  const songLabel = row.title || "未命名歌曲";
  const rowButton = (
    <button
      type="button"
      disabled={busy}
      aria-current={active}
      draggable={!androidPractice && !readOnly && !busy}
      onDragStart={(event) => {
        if (event.currentTarget.matches(":disabled")) { event.preventDefault(); return; }
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData(librarySongDrag, row.id);
      }}
      onClick={() => onOpenScore(row.id)}
      className="studio-library-row"
      title={[row.title, row.key, capo > 0 && `变调夹 ${capo} 品`, row.artist, row.category, updated].filter(Boolean).join(" · ")}
    >
      <span className="library-key">
        {row.key || <Music2 className="size-4" aria-hidden="true" />}
      </span>
      <div className="flex min-w-0 items-center justify-between gap-2">
        <span className="min-w-0 truncate text-[13.5px] font-semibold tracking-[-0.01em]">{songLabel}</span>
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
  );

  const triggerClass = androidPractice
    ? "size-11 shrink-0 text-muted-foreground"
    : "size-7 shrink-0 rounded-md text-muted-foreground opacity-45 transition-opacity group-hover/row:opacity-100 group-focus-within/row:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 hover:bg-secondary hover:text-foreground";

  return (
    <li data-library-song-id={row.id}>
      {readOnly ? rowButton : (
        <div className="group/row flex items-center gap-0.5">
          <div className="min-w-0 flex-1">{rowButton}</div>
          {menuOpen ? (
            <DropdownMenu.Root open onOpenChange={(open) => { if (!open) onToggleMenu(null); }}>
              <DropdownMenu.Trigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className={triggerClass}
                  disabled={busy}
                  aria-label={`更多操作：${songLabel}`}
                  title={`更多操作：${songLabel}`}
                >
                  <Ellipsis className="size-4" aria-hidden="true" />
                </Button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content className="library-menu max-h-[60dvh] overflow-auto" align="end" sideOffset={4} collisionPadding={8}>
                  <LibraryRowMenuItems
                    kind="dropdown"
                    favorite={row.favorite}
                    hasBacking={row.has_backing}
                    backingBytes={row.backing_bytes}
                    busy={busy}
                    androidPractice={androidPractice}
                    onAction={(action) => {
                      onToggleMenu(null);
                      onLibraryAction(row.id, action);
                    }}
                  />
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className={triggerClass}
              disabled={busy}
              aria-haspopup="menu"
              aria-expanded={false}
              aria-label={`更多操作：${songLabel}`}
              title={`更多操作：${songLabel}`}
              onClick={() => onToggleMenu(row.id)}
            >
              <Ellipsis className="size-4" aria-hidden="true" />
            </Button>
          )}
        </div>
      )}
    </li>
  );
});
