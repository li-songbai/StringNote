import { QrCode } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StudioDialog, type DialogFeedback } from "@/components/studio-dialog";
import type { ClipboardShareCandidate } from "@/hooks/use-clipboard-share";

export function ClipboardShareDialog({
  candidate,
  busy,
  feedback,
  onClose,
  onImport,
}: {
  candidate: ClipboardShareCandidate;
  busy: boolean;
  feedback: DialogFeedback;
  onClose: () => void;
  onImport: () => void;
}) {
  const { score } = candidate;
  return (
    <StudioDialog
      label="检测到剪贴板中的弦笺分享曲谱"
      appearance="notice"
      icon={QrCode}
      description="来自微信/QQ 或其他设备的分享口令，可直接导入本地曲库并打开编辑。"
      close={() => { if (!busy) onClose(); }}
      editor={{ busy, feedback }}
    >
      <div className="grid gap-4 p-5">
        <div className="rounded-xl border border-[var(--tint-border)] bg-accent/65 px-4 py-3.5">
          <div className="break-words text-base font-bold text-foreground">
            《{score.Title?.trim() || "未命名曲谱"}》
          </div>
          <div className="mt-1 flex flex-wrap gap-2 text-xs text-muted-foreground">
            {score.Artist?.trim() && <span className="break-words">原唱：{score.Artist.trim()}</span>}
            {(score.SelectedKey || score.OriginalKey) && (
              <span>调号：{score.SelectedKey || score.OriginalKey}</span>
            )}
            {score.Capo && <span>变调夹：{score.Capo}</span>}
            <span>
              {score.Lines.length} 行歌词 · {score.TabSections.length} 段六线谱
            </span>
          </div>
        </div>
        <div className="studio-dialog-actions">
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>忽略</Button>
          <Button type="button" disabled={busy} onClick={onImport}>
            {busy ? "正在导入…" : "立即导入曲库"}
          </Button>
        </div>
      </div>
    </StudioDialog>
  );
}
