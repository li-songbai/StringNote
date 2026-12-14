import { usePlatform } from "@/platform";
import { ContextMenu, DropdownMenu } from "radix-ui";
import { Ellipsis } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ReactNode } from "react";

export type LibraryAction = "rename" | "category" | "favorite" | "shareCode" | "shareCard"
  | "duplicate" | "lyrics" | "compact" | "json" | "pack" | "delete";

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
  const backingSize = backingBytes && (backingBytes >= 1024 ** 2
    ? `${(backingBytes / 1024 ** 2).toFixed(1)} MB`
    : `${Math.max(1, Math.round(backingBytes / 1024))} KB`);
  const item = (action: LibraryAction, label: string) => <ContextMenu.Item
    className={`library-menu-item ${action === "delete" ? "text-red-600" : ""}`}
    disabled={busy} onSelect={() => onAction(action)}>{label}</ContextMenu.Item>;
  if (androidPractice && readOnly) return children;
  if (androidPractice) {
    const group = (action: LibraryAction, label: string) => <DropdownMenu.Item
      className={`library-menu-item ${action === "delete" ? "text-red-600" : ""}`}
      onSelect={() => onAction(action)}>{label}</DropdownMenu.Item>;
    return <div className="flex items-center gap-1">
      <div className="min-w-0 flex-1">{children}</div>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild><Button type="button" variant="ghost" size="icon"
          className="size-11 shrink-0" disabled={busy} aria-label={`更多操作：${title || "未命名歌曲"}`}>
          <Ellipsis aria-hidden="true" />
        </Button></DropdownMenu.Trigger>
        <DropdownMenu.Portal><DropdownMenu.Content className="library-menu max-h-[60dvh] overflow-auto" align="end" collisionPadding={8}>
          {group("rename", "重命名…")}
          {group("category", "移动到分类…")}
          {group("favorite", favorite ? "取消收藏" : "收藏")}
          {group("shareCode", "复制隐形口令分享")}
          {group("shareCard", "生成曲谱名片卡…")}
          {group("duplicate", "复制副本")}
          {group("lyrics", "批量编辑歌词…")}
          {group("compact", "一键紧凑排版")}
          {group("json", "导出可编辑谱子…")}
          {hasBacking && group("pack", `分享伴奏练琴包${backingSize ? `（约 ${backingSize}）` : ""}…`)}
          <DropdownMenu.Separator className="library-menu-separator" />
          {group("delete", "删除曲谱")}
        </DropdownMenu.Content></DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>;
  }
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
        {hasBacking && item("pack", `${androidPractice ? "分享" : "导出"}伴奏练琴包（.xianpu.zip${backingSize ? ` · 约 ${backingSize}` : ""}）…`)}
        <ContextMenu.Separator className="library-menu-separator" />
        {item("delete", "删除曲谱")}
      </ContextMenu.Content>
    </ContextMenu.Portal>
  </ContextMenu.Root>;
}
