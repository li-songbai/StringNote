import { usePlatform } from "@/platform";
import { readAndroidClipboard } from "@/platform/android";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import { chooseSaveDestination as saveDialog } from "@/platform/file-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import { QrCode, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { decodeShareInput, encodeShareToken, encodeStealthMessage } from "@/share-code";
import { decodeScoreFromImageBytes, renderShareCardPng } from "@/share-card";
import type { Score } from "@/score";
import type { Message } from "@/session";

export function SharePanel({ score, busy, onImport, close, message }: {
  score?: Score;
  busy: boolean;
  onImport: (incoming: Score) => Promise<boolean>;
  close: () => void;
  message: Message;
}) {
  const { androidPractice } = usePlatform();
  const [input, setInput] = useState("");
  const [importError, setImportError] = useState("");
  const [working, setWorking] = useState(false);
  const imgInputRef = useRef<HTMLInputElement>(null);

  async function copy(kind: "stealth" | "token") {
    if (!score || working) return;
    setWorking(true);
    try {
      const text = kind === "stealth" ? await encodeStealthMessage(score) : await encodeShareToken(score);
      await navigator.clipboard.writeText(text);
      message(kind === "stealth" ? "已复制 2 行隐形分享口令（可直接发微信/QQ）。" : "已复制 XIANPU:// 紧凑分享口令。");
    } catch (error) {
      message(`复制分享口令失败：${String(error)}`, true);
    } finally {
      setWorking(false);
    }
  }

  async function exportCard() {
    if (!score || working) return;
    setWorking(true);
    try {
      const safeTitle = (score.Title || "弦笺名片卡").trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_");
      const path = await saveDialog({
        title: "导出弦笺演出票根二维码名片卡",
        defaultPath: `${safeTitle}-名片卡.png`,
        filters: [{ name: "PNG 名片卡", extensions: ["png"] }],
      });
      if (!path) return;
      const bytes = await renderShareCardPng(score);
      await writeFile(path, bytes);
      message("已导出 1080×540 二维码曲谱名片卡（支持微信免原图发送）。");
    } catch (error) {
      message(`导出名片卡失败：${String(error)}`, true);
    } finally {
      setWorking(false);
    }
  }

  async function importImageBlob(blob: Blob) {
    if (working || busy) return;
    setWorking(true);
    try {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const parsed = await decodeScoreFromImageBytes(bytes, blob.type || "image/png");
      if (await onImport(parsed)) close();
      else setImportError("识别到了曲谱，但没能写入曲库。可返回查看错误后重试。");
    } catch (error) {
      message(String(error), true);
    } finally {
      setWorking(false);
    }
  }

  async function onImageFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.item(0);
    event.currentTarget.value = "";
    if (!file) return;
    await importImageBlob(file);
  }

  const [tab, setTab] = useState<"export" | "import">(score ? "export" : "import");
  const handlePasteImage = useEffectEvent((event: ClipboardEvent) => {
    const items = event.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type.startsWith("image/")) {
        const blob = item.getAsFile();
        if (blob) {
          event.preventDefault();
          setTab("import");
          void importImageBlob(blob);
          return;
        }
      }
    }
  });
  useEffect(() => {
    window.addEventListener("paste", handlePasteImage);
    return () => window.removeEventListener("paste", handlePasteImage);
  }, []);

  async function submitImport(fromClipboard = false) {
    if ((!fromClipboard && !input.trim()) || working || busy) return;
    setImportError("");
    setWorking(true);
    try {
      const text = fromClipboard ? (await readAndroidClipboard()).text?.trim() : input.trim();
      if (!text) throw new Error("没有读到口令。请复制整条分享消息，或长按下方输入框粘贴。");
      if (fromClipboard) setInput(text);
      const parsed = await decodeShareInput(text);
      if (await onImport(parsed)) {
        setInput("");
        close();
      } else setImportError("口令已解析，但没能写入曲库。原口令已保留，可以重试。");
    } catch (error) {
      setImportError(error instanceof Error ? error.message : String(error));
    } finally {
      setWorking(false);
    }
  }

  return (
    <section className="flex max-h-[85vh] flex-col overflow-hidden bg-card" aria-label="口令与名片卡分享">
      <div className="tool-dialog-head">
        <div className="flex items-center gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-[var(--tint-border)] bg-accent text-accent-foreground">
            <QrCode className="size-4" />
          </div>
          <div>
            <h2 className="m-0 text-sm font-bold text-foreground">分享与导入曲谱</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">{androidPractice ? "粘贴弦笺口令，或选择相册里的曲谱名片。" : "生成名片卡或复制分享口令。收到曲谱图片后，按 Ctrl + V 导入。"}</p>
          </div>
        </div>
        <Button type="button" size="sm" variant="ghost" aria-label="关闭弹窗" className="h-8 w-8 shrink-0 p-0 text-muted-foreground" onClick={close}>
          <X className="size-4" />
        </Button>
      </div>

      <div className="space-y-3 overflow-y-auto bg-secondary/50 p-4">
        {score && (
          <div role="tablist" aria-label="分享或导入" className="grid grid-cols-2 gap-1 rounded-xl border border-border bg-card p-1">
            <button type="button" role="tab" aria-selected={tab === "export"}
              className={`cursor-pointer rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${tab === "export" ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:text-foreground"}`}
              onClick={() => setTab("export")}>分享当前曲谱</button>
            <button type="button" role="tab" aria-selected={tab === "import"}
              className={`cursor-pointer rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${tab === "import" ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:text-foreground"}`}
              onClick={() => setTab("import")}>导入好友分享</button>
          </div>
        )}

        {score && tab === "export" && (
          <div className="grid gap-2.5 rounded-xl border border-border bg-card p-4">
            <div className="text-xs font-bold text-foreground">分享当前曲谱：《{score.Title || "未命名曲谱"}》</div>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" className="rounded-lg"
                disabled={working} onClick={() => void exportCard()}>导出 1080×540 二维码名片卡</Button>
              <Button type="button" size="sm" variant="outline" disabled={working} onClick={() => void copy("stealth")}>复制 2 行隐形口令</Button>
              <Button type="button" size="sm" variant="outline" disabled={working} onClick={() => void copy("token")}>复制 XIANPU:// 口令</Button>
            </div>
          </div>
        )}

        {(!score || tab === "import") && (
          <div className="grid gap-2.5 rounded-xl border border-border bg-card p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-foreground">从口令或图片导入</span>
              <Button type="button" size="sm" variant="outline" disabled={working || busy} onClick={() => imgInputRef.current?.click()}>
                选图识别名片卡
              </Button>
              <input ref={imgInputRef} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(event) => void onImageFile(event)} />
            </div>
            <p className="m-0 text-xs text-muted-foreground">{androidPractice ? "复制整条分享消息，隐形字符也要一起复制。" : "可按 Ctrl+V 直接粘贴名片卡截图，识别二维码或 PNG 隐形曲谱。"}</p>
            <Textarea className="ai-import-text min-h-20 text-xs" rows={3} value={input}
              placeholder="或在此粘贴好友发来的 2 行隐形分享消息 / XIANPU://gz/... 口令"
              onChange={(event) => setInput(event.target.value)} />
            {importError && <p role="alert" className="m-0 text-sm text-destructive">{importError}</p>}
            <div className="flex flex-wrap gap-2">
              {androidPractice && <Button type="button" size="sm" variant="outline" disabled={working || busy}
                onClick={() => void submitImport(true)}>从剪贴板导入</Button>}
              <Button type="button" size="sm" disabled={working || busy || !input.trim()} onClick={() => void submitImport()}>解析并导入曲库</Button>
            </div>
          </div>
        )}
      </div>

      <div className="flex items-center justify-end border-t border-border bg-card px-5 py-3">
        <Button type="button" size="sm" variant="outline" className="rounded-lg px-4" onClick={close}>关闭</Button>
      </div>
    </section>
  );
}
