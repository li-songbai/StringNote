import { Copy, Download, ExternalLink, Guitar, RefreshCw, Sparkles } from "lucide-react";
import { AboutDeveloper } from "@/components/about-developer";
import { AndroidUpdateCard } from "@/components/android-update-card";
import { MacUpdateControls } from "@/components/macos-update-controls";
import { Button } from "@/components/ui/button";
import type { Message } from "@/session";
import type { NativeUpdateHandle, ReleaseUpdateInfo } from "@/update-check";

export function SettingsAboutSection({
  androidPractice,
  macosShell,
  macosUpdateArch,
  desktopUpdates,
  appVersion,
  checkingUpdate,
  installingUpdate,
  installProgress,
  installReady,
  updateError,
  updateInfo,
  nativeUpdate,
  onRunUpdateCheck,
  onDownloadNativeUpdate,
  onInstallNativeUpdate,
  onOpenReleasePage,
  message,
}: {
  androidPractice: boolean;
  macosShell: boolean;
  macosUpdateArch: "arm64" | "x86_64" | null;
  desktopUpdates: boolean;
  appVersion: string;
  checkingUpdate: boolean;
  installingUpdate: boolean;
  installProgress: number | null;
  installReady: boolean;
  updateError: string;
  updateInfo: ReleaseUpdateInfo | null;
  nativeUpdate: NativeUpdateHandle | null;
  onRunUpdateCheck: () => void;
  onDownloadNativeUpdate: () => void;
  onInstallNativeUpdate: () => void;
  onOpenReleasePage: (url: string) => void;
  message: Message;
}) {
  return (
    <>
      {androidPractice && <AndroidUpdateCard />}
      {macosShell && (
        <section className="settings-card">
          <MacUpdateControls installedVersion={appVersion} arch={macosUpdateArch} />
        </section>
      )}
      <section className="settings-card">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3.5">
            <div className="grid size-11 shrink-0 place-items-center rounded-2xl border border-[var(--tint-border)] bg-accent text-primary">
              <Guitar className="size-6" aria-hidden="true" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base">弦笺 · StringNote</h3>
                <span className="rounded-full border border-[var(--tint-border)] bg-accent px-2 py-0.5 font-mono text-xs font-semibold text-accent-foreground">
                  v{appVersion}
                </span>
              </div>
              <p className="mt-0.5">吉他制谱与练琴工具</p>
            </div>
          </div>
          {desktopUpdates && (
            <Button type="button" size="sm" variant="outline" disabled={checkingUpdate || installingUpdate || installReady}
              onClick={onRunUpdateCheck}>
              <Sparkles className="size-3.5 text-primary" aria-hidden="true" />
              {checkingUpdate ? "正在检查…" : "检查新版本"}
            </Button>
          )}
        </div>
      </section>

      <section className="settings-card">
        <h3>关于弦笺</h3>
        <p>弦笺是一款给吉他手用的写谱和练琴工具。你可以记下和弦与六线谱，跟着伴奏练歌，也可以把卡住的几小节圈起来反复练。平时想练指板、音阶或把位，也能直接在这里开始。</p>
      </section>

      {updateError && (
        <div className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-xs text-destructive">
          {updateError}
        </div>
      )}

      {updateInfo && (
        <section className={`settings-card ${updateInfo.hasUpdate ? "border-[var(--tint-border)] bg-accent/45" : ""}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3>
                {updateInfo.hasUpdate
                  ? `发现新版本：${updateInfo.releaseName} (v${updateInfo.latestVersion})`
                  : `当前已是最新版本 (v${updateInfo.currentVersion})`}
              </h3>
              {updateInfo.publishedAt && <p className="mt-0.5">发布日期：{new Date(updateInfo.publishedAt).toLocaleDateString()}</p>}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {nativeUpdate && !installReady && (
                <Button type="button" size="sm" disabled={installingUpdate} onClick={onDownloadNativeUpdate}>
                  <Download className="size-3.5" aria-hidden="true" />
                  {installingUpdate
                    ? (installProgress !== null ? `下载更新中 ${installProgress}%…` : "下载更新中…")
                    : `下载更新 (v${nativeUpdate.version})`}
                </Button>
              )}
              {nativeUpdate && installReady && (
                <Button type="button" size="sm" disabled={installingUpdate} onClick={onInstallNativeUpdate}>
                  <RefreshCw className="size-3.5" aria-hidden="true" />{installingUpdate ? "正在保存并启动安装…" : "保存并安装"}
                </Button>
              )}
              <Button type="button" size="sm" variant={nativeUpdate ? "outline" : "default"} onClick={() => onOpenReleasePage(updateInfo.htmlUrl)}>
                <ExternalLink className="size-3.5" aria-hidden="true" />
                {updateInfo.hasUpdate ? "前往 GitHub 下载" : "查看发布历史"}
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => {
                void navigator.clipboard.writeText(updateInfo.htmlUrl).then(() => message("已复制发布页链接。"));
              }}>
                <Copy className="size-3.5" aria-hidden="true" />复制链接
              </Button>
            </div>
          </div>
          {installingUpdate && !installReady && (
            <div className="h-2 w-full overflow-hidden rounded-full bg-border">
              <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${installProgress ?? 30}%` }} />
            </div>
          )}
          {updateInfo.releaseNotes && (
            <div className="max-h-56 overflow-y-auto whitespace-pre-line rounded-xl border border-border/80 bg-card px-4 py-3 text-xs leading-relaxed text-foreground/85">
              {updateInfo.releaseNotes}
            </div>
          )}
        </section>
      )}
      <AboutDeveloper />
    </>
  );
}
