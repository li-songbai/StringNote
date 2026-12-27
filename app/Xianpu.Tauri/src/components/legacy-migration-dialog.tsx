import { invoke } from "@tauri-apps/api/core";
import { open as selectPath } from "@tauri-apps/plugin-dialog";
import { FolderOpen, HardDriveDownload, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StudioDialog, type DialogFeedback } from "@/components/studio-dialog";
import { savePracticeVolume } from "@/session";

export type LegacyPreferences = {
  auditionVolume?: number | null;
  backingVolume?: number | null;
  metronomeVolume?: number | null;
  enableGuitarToneShaping?: boolean | null;
  autoMetronomeOnTabPreview?: boolean | null;
  minimizeToTrayOnClose?: boolean | null;
};

export type LegacyLibraryDetection = {
  directory: string;
  isCustomDirectory: boolean;
  hasSqlite: boolean;
  songCount: number;
  backingCount: number;
  hasDrillLog: boolean;
  hasNotebook: boolean;
  preferences?: LegacyPreferences | null;
};

export type LegacyMigrationReport = {
  directory: string;
  songsAdded: number;
  songsSkipped: number;
  backingsBound: number;
  deckTracksAdded: number;
  drillEntriesMerged: number;
  notebookCardsMerged: number;
  warnings: string[];
  preferences?: LegacyPreferences | null;
};

export async function applyLegacyPreferences(prefs?: LegacyPreferences | null) {
  if (!prefs) return;
  if (typeof prefs.auditionVolume === "number") {
    savePracticeVolume("audition", Math.round(prefs.auditionVolume * 100));
  }
  if (typeof prefs.backingVolume === "number") {
    savePracticeVolume("backing", Math.round(prefs.backingVolume * 100));
  }
  if (typeof prefs.metronomeVolume === "number") {
    savePracticeVolume("metronome", Math.round(prefs.metronomeVolume * 100));
  }
  if (typeof prefs.autoMetronomeOnTabPreview === "boolean") {
    localStorage.setItem("stringnote.autoTabClick", prefs.autoMetronomeOnTabPreview ? "on" : "off");
  }
  if (typeof prefs.enableGuitarToneShaping === "boolean") {
    await invoke("set_studio_tone", { enabled: prefs.enableGuitarToneShaping }).catch(() => undefined);
  }
}

export async function pickLegacyWpfDirectory(): Promise<string | null> {
  const picked = await selectPath({
    title: "选择旧版弦笺（.NET）曲库目录（含 stringnote.db 或 library.json）",
    directory: true,
    multiple: false,
  });
  return typeof picked === "string" ? picked : null;
}

export function LegacyMigrationDialog({
  detection,
  busy,
  feedback,
  onMigrate,
  onPickOther,
  onDismiss,
}: {
  detection: LegacyLibraryDetection;
  busy: boolean;
  feedback: DialogFeedback;
  onMigrate: (directory: string) => void;
  onPickOther: () => void;
  onDismiss: () => void;
}) {
  return (
    <StudioDialog
      label="欢迎升级到弦笺 v2.0（Rust 原生版）"
      appearance="notice"
      icon={HardDriveDownload}
      description="检测到本机存在旧版 .NET 弦笺曲库，可一键无损迁移所有数据。"
      close={onDismiss}
      editor={{ busy, feedback }}
    >
      <div className="grid gap-4 p-5">
        <div className="rounded-xl border border-[var(--tint-border)] bg-accent/65 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-bold text-foreground">发现旧版曲库目录</span>
            <span className="rounded-full border border-[var(--tint-border)] bg-card px-2.5 py-0.5 text-[11px] font-semibold text-accent-foreground">
              {detection.isCustomDirectory ? "自定义目录（来自 settings.json）" : "默认目录"}
            </span>
          </div>
          <div className="mt-2 rounded-lg border border-border/80 bg-card px-3 py-2 font-mono text-xs break-all text-foreground">
            {detection.directory}
          </div>
          <div className="mt-3 flex flex-wrap gap-2 text-xs">
            <span className="rounded-full bg-card px-2.5 py-1 font-semibold text-foreground">
              曲谱 {detection.songCount} 首
            </span>
            {detection.backingCount > 0 && (
              <span className="rounded-full bg-card px-2.5 py-1 font-medium text-foreground">
                伴奏 / 真歌音频 {detection.backingCount} 份
              </span>
            )}
            {detection.hasDrillLog && (
              <span className="rounded-full bg-card px-2.5 py-1 font-medium text-foreground">
                含练功历史
              </span>
            )}
            {detection.hasNotebook && (
              <span className="rounded-full bg-card px-2.5 py-1 font-medium text-foreground">
                含乐理收集本
              </span>
            )}
          </div>
        </div>

        <div className="flex items-start gap-2.5 rounded-xl border border-border bg-secondary/50 px-3.5 py-2.5 text-xs text-muted-foreground">
          <ShieldCheck className="mt-0.5 size-4 shrink-0 text-[var(--brand-ink)]" aria-hidden="true" />
          <span>
            迁移全程采用<strong className="font-semibold text-foreground">只读复制</strong>，绝不修改或删除旧版原目录，可随时回退旧版；后续也可在「设置 → 备份与迁移」随时再次触发。
          </span>
        </div>

        <div className="studio-dialog-actions">
          <Button type="button" variant="ghost" disabled={busy} onClick={onDismiss}>暂不迁移</Button>
          <Button type="button" variant="outline" disabled={busy} onClick={onPickOther}>
            <FolderOpen className="size-3.5" aria-hidden="true" />换一个目录…
          </Button>
          <Button type="button" disabled={busy} onClick={() => onMigrate(detection.directory)}>
            <HardDriveDownload className="size-3.5" aria-hidden="true" />{busy ? "正在迁移…" : "一键无损迁移"}
          </Button>
        </div>
      </div>
    </StudioDialog>
  );
}
