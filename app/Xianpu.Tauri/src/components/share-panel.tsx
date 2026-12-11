import { useEffect, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import { Button } from "@/components/ui/button";
import { decodeShareInput, encodeShareToken, encodeStealthMessage } from "@/share-code";
import { decodeScoreFromImageBytes, renderShareCardPng } from "@/share-card";
import type { Score } from "@/score";
import type { Message } from "@/session";

export function SharePanel({ score, busy, onImport, close, message }: {
  score?: Score;
  busy: boolean;
  onImport: (incoming: Score) => void;
  close: () => void;
  message: Message;
}) {
  const [input, setInput] = useState("");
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
      onImport(parsed);
      close();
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

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const items = event.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith("image/")) {
          const blob = item.getAsFile();
          if (blob) {
            event.preventDefault();
            void importImageBlob(blob);
            return;
          }
        }
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  });

  async function submitImport() {
    if (!input.trim() || working || busy) return;
    setWorking(true);
    try {
      const parsed = await decodeShareInput(input);
      onImport(parsed);
      setInput("");
      close();
    } catch (error) {
      message(String(error), true);
    } finally {
      setWorking(false);
    }
  }

  return <section className="harmony-panel" aria-label="口令与名片卡分享">
    <div className="theory-controls">
      <strong>弦笺口令 & 二维码名片卡</strong>
      {score && <>
        <Button type="button" disabled={working} onClick={() => void exportCard()}>导出二维码名片卡</Button>
        <Button type="button" variant="outline" disabled={working} onClick={() => void copy("stealth")}>复制 2 行隐形口令</Button>
        <Button type="button" variant="outline" disabled={working} onClick={() => void copy("token")}>复制 XIANPU:// 口令</Button>
      </>}
      <Button type="button" variant="outline" disabled={working || busy} onClick={() => imgInputRef.current?.click()}>
        选图识别名片卡
      </Button>
      <input ref={imgInputRef} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(event) => void onImageFile(event)} />
      <Button type="button" variant="ghost" onClick={close}>关闭</Button>
    </div>
    <p>打开本面板时可直接按 Ctrl+V 粘贴微信/QQ 名片卡截图，自动识别二维码或 PNG 隐形曲谱导入。</p>
    <textarea className="ai-import-text" rows={3} value={input}
      placeholder="粘贴好友发来的 2 行隐形分享消息或 XIANPU://gz/... 口令"
      onChange={(event) => setInput(event.target.value)} />
    <div className="theory-controls">
      <Button type="button" disabled={working || busy || !input.trim()} onClick={() => void submitImport()}>解析并导入曲库</Button>
    </div>
  </section>;
}
