import { useState } from "react";
import { ExternalLink, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { checkAndroidUpdate, openAndroidUpdate, type AndroidUpdate } from "@/android-update";

export function AndroidUpdateCard() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<AndroidUpdate | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const check = async () => {
    setBusy(true);
    setResult(null);
    setStatus("");
    setError("");
    try {
      const update = await checkAndroidUpdate();
      setResult(update);
      setStatus(update ? `发现新版本 v${update.version}。下载后由 Android 系统确认覆盖安装。` : "当前已是最新版本。");
    } catch (reason) {
      setError(`检查更新失败：${String(reason)}`);
    } finally {
      setBusy(false);
    }
  };

  return <section className="settings-card">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3>Android 更新</h3>
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void check()}>
        <Sparkles className="size-3.5 text-primary" aria-hidden="true" />
        {busy ? "正在检查…" : "检查新版本"}
      </Button>
    </div>
    <div role="status" className={status ? "text-xs text-muted-foreground" : "sr-only"}>{status}</div>
    {error && <div role="alert" className="text-sm text-destructive">{error}</div>}
    {result && <Button type="button" size="sm" onClick={() => {
      setError("");
      void openAndroidUpdate(result).catch((reason) => setError(String(reason)));
    }}>
      <ExternalLink className="size-3.5" aria-hidden="true" /> 前往下载 APK
    </Button>}
  </section>;
}
