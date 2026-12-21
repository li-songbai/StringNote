import { invoke } from "@tauri-apps/api/core";
import { Sparkles } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  checkMacBetaUpdate, MacUpdateManifestError, type MacUpdateArch, type MacUpdateResult,
} from "@/platform/macos-beta-update";

export function MacUpdateControls({ installedVersion, arch }: {
  installedVersion: string;
  arch: MacUpdateArch | null;
}) {
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<MacUpdateResult | null>(null);
  const [error, setError] = useState("");
  const [openError, setOpenError] = useState("");

  async function check() {
    setError("");
    setOpenError("");
    setResult(null);
    if (!arch) {
      setError("无法识别当前弦笺的芯片架构，请从官网下载对应的 Mac Beta 安装包。");
      return;
    }
    setChecking(true);
    try {
      setResult(await checkMacBetaUpdate(installedVersion, arch));
    } catch (problem) {
      setError(problem instanceof MacUpdateManifestError
        ? "暂时无法确认 Mac Beta 版本，请稍后重试。"
        : "无法连接官方更新渠道，请检查网络后重试。");
    } finally {
      setChecking(false);
    }
  }

  async function open(url: string) {
    setOpenError("");
    try {
      await invoke("open_external_url", { url });
    } catch {
      setOpenError("未能打开浏览器，请从官网下载或稍后重试。");
    }
  }

  return <div className="space-y-2">
    <Button type="button" size="sm" variant="outline" disabled={checking} onClick={() => void check()}>
      <Sparkles className="size-3.5 text-primary" aria-hidden="true" />
      {checking ? "正在检查…" : "检查新版本"}
    </Button>
    <div role="status" aria-live="polite" className={error || result ? undefined : "sr-only"}>
      {error && <p className="text-xs text-destructive">{error}</p>}
      {result?.kind === "current" && <p className="text-xs">已是最新 Mac Beta（v{result.version}）。</p>}
      {result?.kind === "older" && <p className="text-xs">当前安装版本比公开的 Beta 更新，不会降级。</p>}
      {result?.kind === "newer" && <>
        <p>发现 Mac Beta v{result.version}（{arch === "arm64" ? "Apple 芯片" : "Intel 芯片"}）。</p>
        <p className="text-xs">此 Beta 未经 Apple 公证。在浏览器下载 DMG 后，按系统提示手动安装。</p>
      </>}
    </div>
    {result?.kind === "newer" && <div className="flex flex-wrap gap-2">
      <Button type="button" size="sm" onClick={() => void open(result.url)}>下载 Beta DMG</Button>
      <Button type="button" size="sm" variant="outline" onClick={() => void open(result.notesUrl)}>发布说明</Button>
    </div>}
    {openError && <p role="alert" className="text-xs text-destructive">{openError}</p>}
  </div>;
}
