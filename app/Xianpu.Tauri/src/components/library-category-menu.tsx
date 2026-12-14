import { ContextMenu } from "radix-ui";
import { useState, type ReactElement } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StudioDialog } from "@/components/studio-dialog";

const protectedCategories = new Set(["弹唱", "指弹", "电吉他solo", "未分类", "全部", "收藏"]);

export function LibraryCategoryMenu({ category, enabled, busy, children, change }: {
  category: string;
  enabled: boolean;
  busy: boolean;
  children: ReactElement;
  change: (category: string, next: string | null) => Promise<boolean>;
}) {
  const [dialog, setDialog] = useState<"rename" | "delete">();
  const [draft, setDraft] = useState(category);
  const [error, setError] = useState("");
  if (!enabled || protectedCategories.has(category.trim().toLowerCase())) return children;

  function open(action: "rename" | "delete") {
    setDraft(category);
    setError("");
    setDialog(action);
  }
  function close() { if (!busy) setDialog(undefined); }

  return <>
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild disabled={busy}>{children}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className="library-menu" collisionPadding={8}>
          <ContextMenu.Item className="library-menu-item" onSelect={() => open("rename")}>重命名分类…</ContextMenu.Item>
          <ContextMenu.Item className="library-menu-item text-red-600" onSelect={() => open("delete")}>删除分类…</ContextMenu.Item>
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
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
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
