import { ContextMenu, DropdownMenu } from "radix-ui";
import { Ellipsis } from "lucide-react";
import { useState, type ReactElement } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StudioDialog } from "@/components/studio-dialog";

const protectedCategories = new Set(["弹唱", "指弹", "电吉他solo", "未分类", "全部", "收藏"]);

export function isCustomCategory(category: string): boolean {
  const normalized = category.trim().toLowerCase();
  return Boolean(normalized) && !protectedCategories.has(normalized);
}

export function LibraryCategoryMenu({ category, enabled, busy, children, change, showInlineTrigger = false }: {
  category: string;
  enabled: boolean;
  busy: boolean;
  children: ReactElement;
  change: (category: string, next: string | null) => Promise<boolean>;
  showInlineTrigger?: boolean;
}) {
  const [dialog, setDialog] = useState<"rename" | "delete">();
  const [draft, setDraft] = useState(category);
  const [error, setError] = useState("");
  if (!enabled || !isCustomCategory(category)) return children;

  function open(action: "rename" | "delete") {
    setDraft(category);
    setError("");
    setDialog(action);
  }
  function close() { if (!busy) setDialog(undefined); }

  const triggerNode = showInlineTrigger ? (
    <span className="inline-flex items-center gap-0.5">
      {children}
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7 shrink-0 rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"
            disabled={busy}
            aria-label={`管理分类：${category}`}
            title={`管理分类：${category}`}
          >
            <Ellipsis className="size-3.5" aria-hidden="true" />
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="library-menu" align="end" sideOffset={4} collisionPadding={8}>
            <DropdownMenu.Item className="library-menu-item" onSelect={() => open("rename")}>重命名分类…</DropdownMenu.Item>
            <DropdownMenu.Item className="library-menu-item text-destructive focus:text-destructive" onSelect={() => open("delete")}>删除分类…</DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </span>
  ) : children;

  return <>
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild disabled={busy}>{triggerNode}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className="library-menu" collisionPadding={8}>
          <ContextMenu.Item className="library-menu-item" onSelect={() => open("rename")}>重命名分类…</ContextMenu.Item>
          <ContextMenu.Item className="library-menu-item text-destructive focus:text-destructive" onSelect={() => open("delete")}>删除分类…</ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
    {dialog && <StudioDialog close={close} label={dialog === "rename" ? "重命名分类" : "删除分类"} editor={{ busy }}>
      <form className="grid gap-3 p-4" onSubmit={async (event) => {
        event.preventDefault();
        if (busy) return;
        try {
          if (await change(category, dialog === "rename" ? draft.trim() : null)) setDialog(undefined);
        } catch (reason) { setError(String(reason)); }
      }}>
        {dialog === "rename" ? <label className="grid gap-1">
          新分类名称
          <Input autoFocus required value={draft} disabled={busy} onChange={(event) => setDraft(event.target.value)} />
        </label> : <p>删除「{category}」后，分类中的曲谱将移入「弹唱」。</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" autoFocus={dialog === "delete"} disabled={busy} onClick={close}>取消</Button>
          <Button type="submit" variant={dialog === "delete" ? "destructive" : "default"}
            disabled={busy || (dialog === "rename" && (!draft.trim() || draft.trim() === category))}>
            {dialog === "rename" ? "保存名称" : "删除分类"}
          </Button>
        </div>
      </form>
    </StudioDialog>}
  </>;
}
