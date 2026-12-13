import { ContextMenu } from "radix-ui";
import type { ReactNode } from "react";

export type LibraryAction = "rename" | "category" | "favorite" | "shareCode" | "shareCard"
  | "duplicate" | "lyrics" | "compact" | "json" | "pack" | "delete";

export function LibraryRowMenu({ children, favorite, hasBacking, backingBytes, busy, onAction }: {
  children: ReactNode;
  favorite: boolean;
  hasBacking: boolean;
  backingBytes?: number | null;
  busy: boolean;
  onAction: (action: LibraryAction) => void;
}) {
  const backingSize = backingBytes && (backingBytes >= 1024 ** 2
    ? `${(backingBytes / 1024 ** 2).toFixed(1)} MB`
    : `${Math.max(1, Math.round(backingBytes / 1024))} KB`);
  const item = (action: LibraryAction, label: string) => <ContextMenu.Item
    className={`library-menu-item ${action === "delete" ? "text-red-600" : ""}`}
    disabled={busy} onSelect={() => onAction(action)}>{label}</ContextMenu.Item>;
  return <ContextMenu.Root>
    <ContextMenu.Trigger asChild disabled={busy}>{children}</ContextMenu.Trigger>
    <ContextMenu.Portal>
      <ContextMenu.Content className="library-menu" collisionPadding={8}>
        {item("rename", "重命名…")}
        {item("category", "移动到分类…")}
        {item("favorite", favorite ? "取消收藏" : "收藏")}
        {item("shareCode", "复制隐形口令分享（2 行）")}
        {item("shareCard", "生成曲谱名片卡（二维码）…")}
        {item("duplicate", "复制副本")}
        <ContextMenu.Separator className="library-menu-separator" />
        {item("lyrics", "批量编辑歌词…")}
        {item("compact", "一键紧凑排版（去空格＋合句）")}
        {item("json", "导出可编辑谱子（.xianpu.json）…")}
        {hasBacking && item("pack", `导出伴奏练琴包（.xianpu.zip${backingSize ? ` · 约 ${backingSize}` : ""}）…`)}
        <ContextMenu.Separator className="library-menu-separator" />
        {item("delete", "删除曲谱")}
      </ContextMenu.Content>
    </ContextMenu.Portal>
  </ContextMenu.Root>;
}
