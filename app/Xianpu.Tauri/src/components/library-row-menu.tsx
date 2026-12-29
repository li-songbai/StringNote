import { usePlatform } from "@/platform";
import { ContextMenu, DropdownMenu } from "radix-ui";
import { Ellipsis } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ReactNode } from "react";

export type LibraryAction = "rename" | "category" | "favorite" | "shareCode" | "shareCard"
  | "duplicate" | "lyrics" | "compact" | "json" | "pack" | "delete";

export function LibraryRowMenuItems({
  kind,
  favorite,
  hasBacking,
  backingBytes,
  busy,
  androidPractice,
  onAction,
}: {
  kind: "dropdown" | "context";
  favorite: boolean;
  hasBacking: boolean;
  backingBytes?: number | null;
  busy: boolean;
  androidPractice: boolean;
  onAction: (action: LibraryAction) => void;
}) {
  const Item = kind === "dropdown" ? DropdownMenu.Item : ContextMenu.Item;
  const Separator = kind === "dropdown" ? DropdownMenu.Separator : ContextMenu.Separator;
  const backingSize = backingBytes && (backingBytes >= 1024 ** 2
    ? `${(backingBytes / 1024 ** 2).toFixed(1)} MB`
    : `${Math.max(1, Math.round(backingBytes / 1024))} KB`);
  return (
    <>
      <Item className="library-menu-item" disabled={busy} onSelect={() => onAction("rename")}>重命名…</Item>
      <Item className="library-menu-item" disabled={busy} onSelect={() => onAction("category")}>移动到分类…</Item>
      <Item className="library-menu-item" disabled={busy} onSelect={() => onAction("favorite")}>{favorite ? "取消收藏" : "收藏"}</Item>
      <Item className="library-menu-item" disabled={busy} onSelect={() => onAction("duplicate")}>复制副本</Item>
      <Separator className="library-menu-separator" />
      <Item className="library-menu-item" disabled={busy} onSelect={() => onAction("shareCode")}>复制隐形口令分享（2 行）</Item>
      <Item className="library-menu-item" disabled={busy} onSelect={() => onAction("shareCard")}>生成曲谱名片卡…</Item>
      <Item className="library-menu-item" disabled={busy} onSelect={() => onAction("lyrics")}>批量编辑歌词…</Item>
      <Item className="library-menu-item" disabled={busy} onSelect={() => onAction("compact")}>一键紧凑排版</Item>
      <Item className="library-menu-item" disabled={busy} onSelect={() => onAction("json")}>导出可编辑谱子…</Item>
      {hasBacking && (
        <Item className="library-menu-item" disabled={busy} onSelect={() => onAction("pack")}>
          {`${androidPractice ? "分享" : "导出"}伴奏练琴包${backingSize ? `（约 ${backingSize}）` : ""}…`}
        </Item>
      )}
      <Separator className="library-menu-separator" />
      <Item className="library-menu-item text-destructive focus:text-destructive" disabled={busy} onSelect={() => onAction("delete")}>
        删除曲谱
      </Item>
    </>
  );
}

export function LibraryRowMenu({ children, title, favorite, hasBacking, backingBytes, busy, readOnly = false, onAction }: {
  title?: string;
  readOnly?: boolean;
  children: ReactNode;
  favorite: boolean;
  hasBacking: boolean;
  backingBytes?: number | null;
  busy: boolean;
  onAction: (action: LibraryAction) => void;
}) {
  const { androidPractice } = usePlatform();
  const songLabel = title || "未命名歌曲";
  const renderMenuItems = (kind: "dropdown" | "context") => (
    <LibraryRowMenuItems
      kind={kind}
      favorite={favorite}
      hasBacking={hasBacking}
      backingBytes={backingBytes}
      busy={busy}
      androidPractice={androidPractice}
      onAction={onAction}
    />
  );

  if (readOnly) return children;

  const rowWithTrigger = (
    <div className="group/row flex items-center gap-0.5">
      <div className="min-w-0 flex-1">{children}</div>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className={androidPractice
              ? "size-11 shrink-0 text-muted-foreground"
              : "size-7 shrink-0 rounded-md text-muted-foreground opacity-45 transition-opacity group-hover/row:opacity-100 group-focus-within/row:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 hover:bg-secondary hover:text-foreground"}
            disabled={busy}
            aria-label={`更多操作：${songLabel}`}
            title={`更多操作：${songLabel}`}
          >
            <Ellipsis className="size-4" aria-hidden="true" />
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="library-menu max-h-[60dvh] overflow-auto" align="end" sideOffset={4} collisionPadding={8}>
            {renderMenuItems("dropdown")}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  );

  if (androidPractice) return rowWithTrigger;

  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild disabled={busy}>{rowWithTrigger}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className="library-menu" collisionPadding={8}>
          {renderMenuItems("context")}
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
