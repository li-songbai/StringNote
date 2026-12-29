import { invoke } from "@tauri-apps/api/core";
import { FolderOpen, HardDrive, Music2, RefreshCw, Trash2, Volume2 } from "lucide-react";
import type { LibraryLocation } from "@/api/studio-types";
import { Button } from "@/components/ui/button";
import { formatStorageBytes, type StorageStats } from "@/hooks/use-settings-updates";
import type { Message } from "@/session";

export function SettingsStorageSection({
  inlineAndroid,
  busy,
  destructiveDisabled,
  storageStats,
  libraryLocation,
  onRefreshStorageStats,
  scheduleLibraryDirectory,
  cleanupUnusedAudio,
  message,
}: {
  inlineAndroid: boolean;
  busy: boolean;
  destructiveDisabled: boolean;
  storageStats: StorageStats | null;
  libraryLocation?: LibraryLocation;
  onRefreshStorageStats: () => void;
  scheduleLibraryDirectory: (action: "choose" | "default" | "cancel") => void;
  cleanupUnusedAudio: () => void;
  message: Message;
}) {
  return (
    <>
      <section className="settings-card">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3>存储概览</h3>
            <p className="mt-0.5">本地 SQLite 曲库与托管伴奏音频体积统计。</p>
          </div>
          <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={onRefreshStorageStats}>
            <RefreshCw className="size-3.5" aria-hidden="true" />刷新统计
          </Button>
        </div>
        {storageStats ? (
          <div className="settings-storage-stats grid grid-cols-3 gap-2.5" aria-label="存储统计">
            <div className="rounded-xl border border-border/80 bg-secondary/55 px-3.5 py-3">
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground"><Music2 className="size-3.5 text-primary" aria-hidden="true" />曲库歌曲</div>
              <div className="mt-1.5 text-lg font-bold tabular-nums text-foreground">{storageStats.songCount} 首</div>
            </div>
            <div className="rounded-xl border border-border/80 bg-secondary/55 px-3.5 py-3">
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground"><HardDrive className="size-3.5 text-primary" aria-hidden="true" />数据库体积</div>
              <div className="mt-1.5 text-lg font-bold tabular-nums text-foreground">{formatStorageBytes(storageStats.dbBytes)}</div>
            </div>
            <div className="rounded-xl border border-border/80 bg-secondary/55 px-3.5 py-3">
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground"><Volume2 className="size-3.5 text-primary" aria-hidden="true" />托管音频 ({storageStats.assetFiles})</div>
              <div className="mt-1.5 text-lg font-bold tabular-nums text-foreground">{formatStorageBytes(storageStats.assetBytes)}</div>
            </div>
          </div>
        ) : <p>正在统计本地曲库存储…</p>}
      </section>

      <section className="settings-card">
        <div>
          <h3>曲库存放位置</h3>
          <p className="mt-0.5">{inlineAndroid
            ? "曲库保存在此设备的弦笺应用空间。换机或卸载前，先在「备份」里导出 ZIP。"
            : libraryLocation?.revealInFinder
              ? "曲库保存在 macOS 的应用支持目录。换机前可在「备份」里导出 ZIP。"
              : "更改目录后会安全复制并在下次启动时完成校验切换，不会破坏原目录数据。"}</p>
        </div>
        {libraryLocation?.revealInFinder && (
          <div className="space-y-2.5">
            <div className="break-all rounded-xl border border-border/80 bg-secondary/55 px-3 py-2.5 font-mono text-xs">{libraryLocation.current}</div>
            {libraryLocation.warning && <p className="text-xs text-destructive">{libraryLocation.warning}</p>}
            <Button type="button" size="sm" variant="outline"
              onClick={() => void invoke("open_library_directory").catch((error) => message(String(error), true))}>
              <FolderOpen className="size-3.5" aria-hidden="true" />在访达中打开
            </Button>
          </div>
        )}
        {libraryLocation?.nativeDirectoryControls && (
          <div className="space-y-2.5">
            <div className="rounded-xl border border-border/80 bg-secondary/55 px-3 py-2.5 font-mono text-xs break-all text-foreground">
              {libraryLocation.readOnly ? "只读旧副本：" : ""}{libraryLocation.current}
            </div>
            {libraryLocation.warning && <p className="text-xs text-destructive">{libraryLocation.warning}</p>}
            {libraryLocation.pendingParent && (
              <p className="break-all text-xs text-primary">
                {libraryLocation.pendingRecovery ? "若原曲库仍不可用，下次启动时从旧副本恢复至："
                  : libraryLocation.readOnly ? "原曲库重新可用后才会迁移至：" : "下次启动时迁移至："}
                {libraryLocation.pendingParent} 下的新文件夹
              </p>
            )}
            {libraryLocation.lockedByEnv && <p className="text-xs">当前使用隔离曲库目录（环境变量指定），不能从这里切换。</p>}
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline"
                onClick={() => void invoke("open_library_directory").catch((error) => message(String(error), true))}>
                <FolderOpen className="size-3.5" aria-hidden="true" />打开目录
              </Button>
              <Button type="button" size="sm" variant="outline" disabled={destructiveDisabled || libraryLocation.lockedByEnv}
                onClick={() => scheduleLibraryDirectory("choose")}>{libraryLocation.readOnly ? "从旧副本恢复到新目录…" : "更改目录…"}</Button>
              {!libraryLocation.readOnly && (
                <Button type="button" size="sm" variant="outline"
                  disabled={destructiveDisabled || libraryLocation.lockedByEnv || libraryLocation.current === libraryLocation.defaultPath}
                  onClick={() => scheduleLibraryDirectory("default")}>迁回默认位置</Button>
              )}
              {libraryLocation.pendingParent && (
                <Button type="button" size="sm" variant="ghost" disabled={destructiveDisabled}
                  onClick={() => scheduleLibraryDirectory("cancel")}>取消待执行安排</Button>
              )}
            </div>
          </div>
        )}
      </section>

      <section className="settings-card">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3>冗余音频清理</h3>
            <p className="mt-0.5">仅扫描曲库托管目录中未被任何曲谱、真歌库或快照引用的孤立音频，不影响外部文件。</p>
          </div>
          <Button type="button" size="sm" variant="outline" disabled={destructiveDisabled} onClick={cleanupUnusedAudio}>
            <Trash2 className="size-3.5" aria-hidden="true" />检查冗余音频…
          </Button>
        </div>
      </section>
    </>
  );
}
