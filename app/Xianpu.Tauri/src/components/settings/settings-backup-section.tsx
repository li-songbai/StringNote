import { Archive, HardDriveDownload, History, RefreshCw, Upload } from "lucide-react";
import type { LibrarySnapshot } from "@/api/studio-types";
import { StudioSelect } from "@/components/studio-select";
import { Button } from "@/components/ui/button";
import type { OpenScore } from "@/session";

export function SettingsBackupSection({
  inlineAndroid,
  legacyWpf,
  busy,
  destructiveDisabled,
  canReconcileRestore,
  current,
  snapshots,
  selectedSnapshot,
  setSelectedSnapshot,
  uncertainRestoreError,
  onReconcileUncertainRestore,
  restoreRefreshFailures,
  onRetryFailedRestoreRefreshes,
  exportLibraryBackup,
  triggerRestoreZip,
  createManualSnapshot,
  restoreSelectedSnapshot,
  importLegacyBacking,
  onMigrateLegacyDirectory,
}: {
  inlineAndroid: boolean;
  legacyWpf: boolean;
  busy: boolean;
  destructiveDisabled: boolean;
  canReconcileRestore: boolean;
  current: OpenScore | null;
  snapshots: LibrarySnapshot[];
  selectedSnapshot: string;
  setSelectedSnapshot: (id: string) => void;
  uncertainRestoreError: string | null;
  onReconcileUncertainRestore?: () => void;
  restoreRefreshFailures: { key: string; label: string; error: string }[];
  onRetryFailedRestoreRefreshes?: () => void;
  exportLibraryBackup: () => void;
  triggerRestoreZip: () => void;
  createManualSnapshot: () => void;
  restoreSelectedSnapshot: () => void;
  importLegacyBacking: (songId?: string) => void;
  onMigrateLegacyDirectory?: () => void;
}) {
  return (
    <>
      {uncertainRestoreError && (
        <section className="settings-card border-destructive/40 bg-destructive/10" role="alert">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h3 className="text-destructive">恢复结果尚未核对</h3>
              <p className="mt-1 text-xs leading-relaxed text-foreground/90">{uncertainRestoreError}</p>
            </div>
            {onReconcileUncertainRestore && (
              <Button type="button" size="sm" variant="outline" disabled={!canReconcileRestore} onClick={onReconcileUncertainRestore}>
                <RefreshCw className="size-3.5" aria-hidden="true" />核对曲库状态
              </Button>
            )}
          </div>
        </section>
      )}

      {restoreRefreshFailures.length > 0 && (
        <section className="settings-card border-amber-500/40 bg-amber-500/10" role="alert">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h3 className="text-amber-900 dark:text-amber-200">曲库已恢复，部分附属数据加载失败</h3>
              <p className="mt-1 text-xs leading-relaxed text-amber-900/90 dark:text-amber-200/90">
                未重新加载的旧缓存已停止自动保存，不会写入新库。点击重试仅重新加载失败项，不会重复恢复曲库或生成多余安全快照。
              </p>
              <ul className="mt-2 space-y-1 text-xs text-foreground/85">
                {restoreRefreshFailures.map((item) => (
                  <li key={item.key}><span className="font-medium">{item.label}</span>：{item.error}</li>
                ))}
              </ul>
            </div>
            {onRetryFailedRestoreRefreshes && (
              <Button type="button" size="sm" variant="outline" disabled={destructiveDisabled} onClick={onRetryFailedRestoreRefreshes}>
                <RefreshCw className="size-3.5" aria-hidden="true" />重试加载失败项
              </Button>
            )}
          </div>
        </section>
      )}

      <section className="settings-card">
        <div>
          <h3>整库备份与恢复（ZIP）</h3>
          <p className="mt-0.5">适合换机或长期留存，完整打包曲谱、伴奏、编辑历史、收集本、练功记录与真歌库。</p>
        </div>
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs leading-relaxed text-amber-800 dark:text-amber-300">
          建议恢复前先点「导出整库备份」在曲库外留存一份 ZIP。恢复会替换当前曲谱、编辑历史、分类与伴奏关联，并合并保留收集本、自定义和弦、练功记录与真歌库；正式写入前会自动在下方「本机历史快照」留存一份「恢复前」快照，如需撤回可直接选该快照回退。
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" id="export-library-backup" disabled={destructiveDisabled} onClick={exportLibraryBackup}>
            <Archive className="size-3.5" aria-hidden="true" />导出整库备份
          </Button>
          <Button type="button" size="sm" variant="outline" disabled={destructiveDisabled} onClick={triggerRestoreZip}>
            <Upload className="size-3.5" aria-hidden="true" />从 ZIP 恢复…
          </Button>
        </div>
      </section>

      <section className="settings-card">
        <div>
          <h3>本机历史快照</h3>
          <p className="mt-0.5">用于回到{inlineAndroid ? "此设备" : "这台电脑"}之前的曲库状态。不复制音频文件；有变更时，自动快照至少隔 24 小时，最多保留 5 份。平时编辑照常保存；手动和恢复前快照不占自动名额。恢复前建议先导出外部 ZIP 备份；恢复会替换曲谱与伴奏关联并合并收集本、自定义和弦、练功与真歌库，同时自动再存一份「恢复前」快照便于回退。</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StudioSelect label="历史快照" className="min-w-[min(100%,230px)] flex-1"
            value={snapshots.length ? selectedSnapshot : "none"} disabled={!snapshots.length || busy}
            options={snapshots.length
              ? snapshots.map((item) => [item.id, `${new Date(item.createdAt).toLocaleString()} · ${item.kind === "auto" ? "自动" : item.kind === "manual" ? "手动" : "恢复前"}`])
              : [["none", "暂无快照"]]}
            onChange={setSelectedSnapshot} />
          <Button type="button" size="sm" variant="outline" disabled={destructiveDisabled} onClick={createManualSnapshot}>
            <History className="size-3.5" aria-hidden="true" />立即创建
          </Button>
          <Button type="button" size="sm" variant="outline" disabled={destructiveDisabled || !selectedSnapshot}
            onClick={restoreSelectedSnapshot}>恢复选中快照</Button>
        </div>
      </section>

      {legacyWpf && (
        <section className="settings-card">
          <div>
            <h3>旧版 .NET 弦笺数据迁移</h3>
            <p className="mt-0.5">支持一键全量迁移旧版曲库目录（含自定义目录、曲谱、自定义和弦、伴奏、真歌、练功与收集本），只读复制不改动原文件。</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {onMigrateLegacyDirectory && (
              <Button type="button" size="sm" disabled={destructiveDisabled} onClick={onMigrateLegacyDirectory}>
                <HardDriveDownload className="size-3.5" aria-hidden="true" />选择旧版目录一键迁移…
              </Button>
            )}
            <Button type="button" size="sm" variant="outline" disabled={destructiveDisabled}
              onClick={() => importLegacyBacking()}>单独补迁旧版伴奏和真歌…</Button>
            <Button type="button" size="sm" variant="outline" disabled={destructiveDisabled || !current || !!current.backing}
              onClick={() => { if (current) importLegacyBacking(current.id); }}>只补当前曲谱伴奏…</Button>
          </div>
        </section>
      )}
    </>
  );
}
