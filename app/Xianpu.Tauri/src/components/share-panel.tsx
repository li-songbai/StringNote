import { invoke } from "@tauri-apps/api/core";
import { usePlatform } from "@/platform";
import { readAndroidClipboard } from "@/platform/android";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import { chooseSaveDestination as saveDialog } from "@/platform/file-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import { Copy, FileUp, Image, QrCode, ScanLine } from "lucide-react";
import { Tabs } from "radix-ui";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { decodeShareInput, prepareShare, writeShareClipboard } from "@/share-code";
import { decodeScoreFromImageBytes, MAX_QR_TOKEN_LENGTH, renderChatQrPng, renderShareCardPng } from "@/share-card";
import type { Score } from "@/score";
import type { Message } from "@/session";
import { classifyIoError } from "@/services/io-errors";
import { sanitizeExportFilename } from "@/services/score-export";
import type { ImportPipelineOutcome } from "@/services/score-import";
import { LanSharePanel } from "@/components/lan-share-panel";
import { NearbyTransferSurface, type NearbySource } from "@/components/nearby-foreground";

export function SharePanel({ score, initialTab = "export", busy, onBusyChange, onImport, onImportFile, onExportScore, onLanImported, close, message, nearbyScore }: {
  score?: Score;
  nearbyScore?: NearbySource;
  initialTab?: "export" | "import" | "lan";
  busy: boolean;
  onBusyChange?: (busy: boolean) => void;
  onImport: (incoming: Score) => Promise<ImportPipelineOutcome>;
  onImportFile: (file: File) => void;
  onExportScore: () => void;
  onLanImported?: () => void;
  close: () => void;
  message: Message;
}) {
  const { androidPractice, macosShell } = usePlatform();
  const [input, setInput] = useState("");
  const [importError, setImportError] = useState("");
  const [working, setWorking] = useState(false);
  const imgInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<"export" | "import" | "lan">(score || initialTab === "lan" ? initialTab : "import");
  const view = !score && tab === "export" ? "import" : tab;
  const [scanning, setScanning] = useState(false);
  const [cameraScore, setCameraScore] = useState<Score>();
  const [fallbackOpen, setFallbackOpen] = useState(false);
  const cameraEpoch = useRef(0);
  const disabled = working || busy || scanning;
  useEffect(() => {
    onBusyChange?.(working || scanning);
    return () => onBusyChange?.(false);
  }, [onBusyChange, working, scanning]);
  useLayoutEffect(() => {
    setScanning(false);
    setCameraScore(undefined);
    if (view !== "lan") setFallbackOpen(false);
    return () => { ++cameraEpoch.current; };
  }, [view]);

  const [preview, setPreview] = useState<{
    score: Score; data?: Awaited<ReturnType<typeof prepareShare>>; error?: string;
  }>();
  useEffect(() => {
    if (!score || view !== "export") return;
    let stale = false;
    void prepareShare(score, MAX_QR_TOKEN_LENGTH).then(
      (data) => { if (!stale) setPreview({ score, data }); },
      (error: unknown) => { if (!stale) setPreview({ score, error: String(error) }); },
    );
    return () => { stale = true; };
  }, [score, view]);
  const share = preview?.score === score ? preview : undefined;
  const data = share?.data;
  const tooLarge = !!data && data.tokenLength > MAX_QR_TOKEN_LENGTH;
  const useFile = tooLarge || !!share?.error;
  const tabTrigger = "min-h-9 rounded-lg px-2 py-1.5 text-xs font-semibold text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=active]:bg-accent data-[state=active]:text-accent-foreground";

  async function copy(kind: "stealth" | "token") {
    if (!data || disabled) return;
    setWorking(true);
    try {
      await writeShareClipboard(async () => data[kind](), macosShell);
      message(kind === "stealth" ? "已复制隐形口令，请发送完整消息。" : "已复制 XIANPU:// 纯文本口令。");
    } catch (error) {
      message(`复制分享口令失败：${String(error)}`, true);
    } finally {
      setWorking(false);
    }
  }

  async function exportCard(kind: "chat" | "ticket") {
    if (!score || !data || tooLarge || disabled) return;
    const label = kind === "chat" ? "高清二维码" : "名片卡";
    setWorking(true);
    try {
      const safeTitle = sanitizeExportFilename(score.Title || "弦笺曲谱");
      const path = await saveDialog({
        title: `导出弦笺${label}`,
        defaultPath: `${safeTitle}-${label}.png`,
        filters: [{ name: `PNG ${label}`, extensions: ["png"] }],
      });
      if (!path) return;
      const bytes = kind === "chat" ? await renderChatQrPng(data.token(), score) : await renderShareCardPng(score, data.token());
      await writeFile(path, bytes);
      message(`已导出${label}。对方保存图片后，可在弦笺「导入好友分享」里选图识别。`);
    } catch (error) {
      const classified = classifyIoError(error, { stage: "write_disk" });
      if (classified.kind !== "cancelled") {
        message(`导出${label}失败：${classified.message}`, true);
      }
    } finally {
      setWorking(false);
    }
  }

  function handleImportOutcome(outcome: ImportPipelineOutcome, draftNote: string): boolean {
    if (outcome.status === "activated" || outcome.status === "saved_not_activated") {
      return true;
    }
    if (outcome.status === "cancelled") {
      return false;
    }
    const suffix = outcome.error.retryable ? `${draftNote}可以重试。` : draftNote;
    setImportError(`${outcome.error.message}${suffix ? ` ${suffix}` : ""}`);
    return false;
  }

  async function importImageBlob(blob: Blob) {
    if (disabled) return;
    setImportError("");
    setWorking(true);
    try {
      if (blob.size > 32 * 1024 * 1024) throw new Error("图片超过 32 MiB，请改用曲谱文件或较小的二维码图片。");
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const parsed = await decodeScoreFromImageBytes(bytes, blob.type || "image/png");
      const outcome = await onImport(parsed);
      if (handleImportOutcome(outcome, "")) close();
    } catch (error) {
      setImportError(classifyIoError(error, { stage: "parse" }).message);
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

  function selectScoreFile(event: ChangeEvent<HTMLInputElement>) {
    const field = event.currentTarget;
    const file = field.files?.item(0);
    field.value = "";
    if (!file || disabled) return;
    close();
    onImportFile(file);
  }

  const handlePasteImage = useEffectEvent((event: ClipboardEvent) => {
    if (view === "lan" || disabled || event.defaultPrevented) return;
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

  async function scanScore() {
    if (!androidPractice || disabled || view !== "import") return;
    const generation = ++cameraEpoch.current;
    setScanning(true);
    setImportError("");
    try {
      const code = await invoke<string | null>("android_scan_share_code");
      if (code === null || cameraEpoch.current !== generation) return;
      if (typeof code !== "string" || code.length > MAX_QR_TOKEN_LENGTH || !/^XIANPU:\/\/(?:gz|v[12])\/[A-Za-z0-9_-]+$/.test(code)) {
        setImportError("这不是弦笺曲谱二维码。局域网连接二维码请到「局域网互传」里扫。");
        return;
      }
      const parsed = await decodeShareInput(code);
      if (cameraEpoch.current === generation) setCameraScore(parsed);
    } catch {
      if (cameraEpoch.current === generation) setImportError("没能识别曲谱。检查相机权限，或改用选图和口令。");
    } finally {
      if (cameraEpoch.current === generation) setScanning(false);
    }
  }

  async function acceptScannedScore() {
    if (!cameraScore || disabled) return;
    const generation = cameraEpoch.current;
    setWorking(true);
    setImportError("");
    try {
      const outcome = await onImport(cameraScore);
      if (cameraEpoch.current !== generation) return;
      if (handleImportOutcome(outcome, "")) close();
    } catch (error) {
      if (cameraEpoch.current === generation) setImportError(classifyIoError(error, { stage: "persist" }).message);
    } finally {
      setWorking(false);
    }
  }

  async function submitImport(fromClipboard = false) {
    if ((!fromClipboard && !input.trim()) || working || busy) return;
    setImportError("");
    setWorking(true);
    try {
      const text = fromClipboard ? (await readAndroidClipboard()).text?.trim() : input.trim();
      if (!text) throw new Error("没有读到口令。请复制整条分享消息，或长按下方输入框粘贴。");
      if (fromClipboard) setInput(text);
      const parsed = await decodeShareInput(text);
      const outcome = await onImport(parsed);
      if (handleImportOutcome(outcome, "原口令已保留，")) {
        setInput("");
        close();
      }
    } catch (error) {
      setImportError(classifyIoError(error, { stage: "parse" }).message);
    } finally {
      setWorking(false);
    }
  }

  return (
    <section className="flex min-h-0 flex-auto flex-col overflow-hidden bg-card" aria-label="分享与导入曲谱">
      <Tabs.Root value={view} onValueChange={(value) => setTab(value === "lan" || value === "import" ? value : "export")}
        className="flex min-h-0 flex-auto flex-col gap-2.5 bg-secondary/50 p-3">
        <Tabs.List aria-label="分享方式" className="grid shrink-0 grid-cols-3 gap-1 rounded-xl border border-border bg-card p-1">
          <Tabs.Trigger value="export" disabled={!score} className={`${tabTrigger} disabled:opacity-40`}>分享曲谱</Tabs.Trigger>
          <Tabs.Trigger value="import" className={tabTrigger}>导入好友分享</Tabs.Trigger>
          <Tabs.Trigger value="lan" className={tabTrigger}>局域网互传</Tabs.Trigger>
        </Tabs.List>
        {score && (
          <Tabs.Content value="export" className="min-h-0 flex-auto overflow-y-auto rounded-xl border border-border bg-card p-3 focus-visible:outline-ring">
            <div className="grid min-w-0 gap-2.5 text-xs">
              <div className="truncate text-sm font-semibold text-foreground" title={score.Title}>{score.Title || "未命名曲谱"}</div>
              <div className="grid grid-cols-2 gap-2">
                {useFile ? (
                  <Button type="button" className="min-w-0 px-2 text-xs" disabled={disabled} onClick={onExportScore}>
                    导出曲谱文件
                  </Button>
                ) : (
                  <Button type="button" className="min-w-0 px-2 text-xs" disabled={!data || disabled} onClick={() => void exportCard("chat")}>
                    <QrCode className="size-3.5" aria-hidden="true" />导出高清二维码
                  </Button>
                )}
                <Button type="button" className="min-w-0 px-2 text-xs" variant="outline" disabled={!data || disabled} onClick={() => void copy("token")}>
                  <Copy className="size-3.5" aria-hidden="true" />复制纯文本口令
                </Button>
              </div>
              <p role="status" className="m-0 text-muted-foreground">
                {share?.error ? "无法生成分享口令，请导出曲谱文件。"
                  : !data ? "正在生成分享口令…"
                    : tooLarge ? "单个二维码装不下这首谱。建议直接发曲谱文件。"
                      : "聊天提示口令太长时，可以发送二维码图。"}
              </p>
              <details className="border-t border-border pt-1.5">
                <summary className="cursor-pointer rounded-md py-1 font-medium text-foreground focus-visible:outline-ring">更多方式</summary>
                <div className="grid gap-2 pt-2">
                  <div className="flex flex-wrap gap-1.5">
                    <Button type="button" size="sm" className="text-xs" variant="outline" disabled={!data || disabled}
                      onClick={() => void copy("stealth")}>复制隐形口令</Button>
                    <Button type="button" size="sm" className="text-xs" variant="outline" disabled={!data || tooLarge || disabled}
                      onClick={() => void exportCard("ticket")}>导出名片卡</Button>
                    {!useFile && <Button type="button" size="sm" className="text-xs" variant="outline" disabled={disabled}
                      onClick={onExportScore}>导出曲谱文件</Button>}
                  </div>
                  {data && <p className="m-0 text-muted-foreground">
                    隐形字符也占长度。隐形 {data.stealthLength}，纯文本 {data.tokenLength}（按 UTF-16 计）。
                  </p>}
                  <p className="m-0 text-muted-foreground">口令、二维码和曲谱文件不含伴奏。带伴奏请从「导出与分享」发练琴包。</p>
                </div>
              </details>
            </div>
          </Tabs.Content>
        )}

        <Tabs.Content value="lan" className="min-h-0 flex-auto space-y-2 overflow-y-auto rounded-xl border border-border bg-card p-2.5 focus-visible:outline-ring">
          {view === "lan" && <>
            <NearbyTransferSurface score={score} source={nearbyScore} message={message} />
            <details className="rounded-lg border border-border p-2 text-xs"
              onToggle={(event) => setFallbackOpen(event.currentTarget.open)}>
              <summary className="cursor-pointer font-medium text-foreground">发现不到设备？用连接二维码或连接口令</summary>
              {fallbackOpen && <div className="pt-2"><LanSharePanel score={score} message={message} onImported={onLanImported} /></div>}
            </details>
          </>}
        </Tabs.Content>

        <Tabs.Content value="import" className="min-h-0 flex-auto overflow-y-auto rounded-xl border border-border bg-card p-2.5 focus-visible:outline-ring">
          <div className="grid min-w-0 gap-2 text-xs">
            <Textarea className="min-h-14 resize-none text-xs" rows={2} value={input}
              aria-label="粘贴口令" placeholder="粘贴好友发来的完整口令" onChange={(event) => {
                setInput(event.target.value);
                setImportError("");
              }} />
            <div className={androidPractice ? "grid grid-cols-3 gap-1.5" : "grid grid-cols-2 gap-2"}>
              <Button type="button" className="min-w-0 px-1.5 text-xs" disabled={disabled || (!androidPractice && !input.trim())}
                onClick={() => void submitImport(androidPractice && !input.trim())}>
                {androidPractice && !input.trim() ? "粘贴口令" : "导入口令"}
              </Button>
              {androidPractice && <Button type="button" className="min-w-0 px-1.5 text-xs" variant="outline" disabled={disabled}
                onClick={() => void scanScore()}>
                <ScanLine className="size-3.5" aria-hidden="true" />{scanning ? "扫码中…" : "扫一扫"}
              </Button>}
              <Button type="button" className="min-w-0 px-1.5 text-xs" variant="outline" aria-label="选择二维码或曲谱图片" disabled={disabled}
                onClick={() => imgInputRef.current?.click()}>
                <Image className="size-3.5" aria-hidden="true" />{androidPractice ? "选图片" : "选二维码或图片"}
              </Button>
            </div>
            {cameraScore && (
              <div className="grid gap-2 rounded-lg border border-[var(--tint-border)] bg-accent p-2 text-accent-foreground">
                <p role="status" className="m-0 break-words">识别到曲谱：《{cameraScore.Title || "未命名曲谱"}》</p>
                <div className="flex flex-wrap justify-end gap-2">
                  <Button type="button" size="sm" variant="outline" className="text-xs" disabled={disabled} onClick={() => setCameraScore(undefined)}>取消</Button>
                  <Button type="button" size="sm" className="text-xs" disabled={disabled} onClick={() => void acceptScannedScore()}>确认导入</Button>
                </div>
              </div>
            )}
            {importError && <p role="alert" className="m-0 text-destructive">{importError}</p>}
            <input ref={imgInputRef} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(event) => void onImageFile(event)} />
            <input ref={fileInputRef} type="file" accept=".xianpu,.json,.xianpupack,.zip" hidden onChange={selectScoreFile} />
            <button type="button" disabled={disabled} className="inline-flex min-h-8 items-center gap-1.5 justify-self-start rounded-md px-1 font-medium text-[var(--brand-ink)] outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
              onClick={() => fileInputRef.current?.click()}>
              <FileUp className="size-3.5" aria-hidden="true" />导入曲谱文件 / 练琴包
            </button>
          </div>
        </Tabs.Content>
      </Tabs.Root>
    </section>
  );
}
