import type { ScopedRunResult } from "@/services/concurrency";
import type { MutateScore } from "@/services/score-edits";
import type { LibraryEditModal, OverlayDrawer, ScoreRevision, StudioMode } from "@/api/studio-types";
import type { ScoreCommands, ScoreState } from "@/api/score-types";
import type { Score } from "@/score";
import type { LegacyMigrationReport } from "@/components/legacy-migration-dialog";

export interface WorkspaceVisibilityInput {
  mode: StudioMode;
  mobileTask: boolean;
  androidPractice: boolean;
  drawer: OverlayDrawer;
  tabTarget: number | null;
  hasCurrent: boolean;
  practiceFullscreen: boolean;
}

export interface WorkspaceVisibility {
  androidSettingsOpen: boolean;
  desktopSettingsOpen: boolean;
  inlineTabEditorOpen: boolean;
  fullCanvasInlineOpen: boolean;
  showLeftRail: boolean;
  showPracticeDock: boolean;
  showDrawerDialog: boolean;
}

export function resolveWorkspaceVisibility(input: WorkspaceVisibilityInput): WorkspaceVisibility {
  const androidSettingsOpen = input.androidPractice && input.drawer === "settings";
  const desktopSettingsOpen = !input.androidPractice && input.drawer === "settings";
  const inlineTabEditorOpen = !input.mobileTask && input.tabTarget !== null && input.hasCurrent;
  const fullCanvasInlineOpen = desktopSettingsOpen || inlineTabEditorOpen;
  const showLeftRail = !(input.mode === "practice" && input.practiceFullscreen);
  const showPracticeDock = input.mode === "practice" && !fullCanvasInlineOpen;
  const showDrawerDialog =
    input.drawer !== "none" &&
    !androidSettingsOpen &&
    (input.drawer !== "harmony" || input.mode === "compose" || input.mode === "practice");
  return {
    androidSettingsOpen,
    desktopSettingsOpen,
    inlineTabEditorOpen,
    fullCanvasInlineOpen,
    showLeftRail,
    showPracticeDock,
    showDrawerDialog,
  };
}

export function lyricStructureEditFeedback(
  edit: { kind: string; title?: string },
  currentScore: Score,
): string | ((updated: { score: Score }) => string) {
  if (edit.kind === "batch") return "已应用段落编排。";
  if (edit.kind === "insertPart") return "已插入段落。";
  if (edit.kind === "setPartRepeat") return "已保存段落反复次数。";
  if (edit.kind === "foldDuplicatePart") return "已将重复段折为反复引用。";
  if (edit.kind === "setPartTitle") {
    return edit.title?.trim() ? "已更新段落标题。" : "已并入上一段。";
  }
  if (edit.kind === "remove") return "已移除反复引用行。";
  if (edit.kind === "autoSegment") {
    return ({ score: nextScore }) => {
      const count = nextScore.Lines.filter(
        (line, index) => line.PartTitle !== currentScore.Lines[index]?.PartTitle,
      ).length;
      return count ? `已识别并标记 ${count} 处段落起点。` : "没有发现需要新增的段落起点。";
    };
  }
  if (edit.kind === "stackParts" || edit.kind === "stackSelectedParts") return "已合并为叠行歌词。";
  if (edit.kind === "copyPartChords") return "已复制和弦到勾选段。";
  if (edit.kind === "updateStackedRows") return "已保存叠行歌词。";
  if (edit.kind === "expandStacked") return "已按遍次展开叠行歌词。";
  return "已调整段落顺序。";
}

export function formatLegacyMigrationSummary(report: LegacyMigrationReport): string {
  return [
    `新增 ${report.songsAdded} 首曲谱`,
    report.songsSkipped > 0 ? `跳过重复 ${report.songsSkipped} 首` : "",
    report.backingsBound > 0 ? `伴奏 ${report.backingsBound} 首` : "",
    report.deckTracksAdded > 0 ? `真歌 ${report.deckTracksAdded} 首` : "",
    report.drillEntriesMerged > 0 ? `练功记录 ${report.drillEntriesMerged} 条` : "",
    report.notebookCardsMerged > 0 ? `收集本 ${report.notebookCardsMerged} 张` : "",
  ]
    .filter(Boolean)
    .join("，");
}

export interface LibraryDialogEditPorts {
  currentId?: string;
  mutate: MutateScore;
  runScoped: <T>(resourceKey: string, action: () => Promise<T>) => Promise<ScopedRunResult<T>>;
  sendEdit: <K extends keyof ScoreCommands>(command: K, args: ScoreCommands[K] & ScoreRevision) => Promise<ScoreState | unknown>;
  refreshLibrary: () => void;
  message: (text: string, error?: boolean) => void;
}

export async function submitLibraryDialogEdit(
  edit: LibraryEditModal,
  ports: LibraryDialogEditPorts,
): Promise<boolean> {
  if (ports.currentId === edit.id) {
    const updated =
      edit.kind === "lyrics"
        ? await ports.mutate(
            "edit_lyric_structure",
            { edit: { kind: "replaceAllLyrics", text: edit.text } },
            "已保存歌词。",
            edit,
          )
        : await ports.mutate(
            "edit_score_details",
            ({ score: activeScore }) => ({
              details: {
                title: edit.kind === "rename" ? edit.text : activeScore.Title,
                artist: activeScore.Artist ?? "",
                category: edit.kind === "category" ? edit.text : activeScore.Category ?? "",
              },
            }),
            edit.kind === "rename" ? "已重命名曲谱。" : "已更新曲谱分类。",
            edit,
          );
    return Boolean(updated);
  }
  try {
    const scoped = await ports.runScoped(`song-meta:${edit.id}`, async () => {
      if (edit.kind === "lyrics") {
        await ports.sendEdit("edit_lyric_structure", {
          id: edit.id,
          revision: edit.revision,
          edit: { kind: "replaceAllLyrics", text: edit.text },
        });
        ports.message(`已保存《${edit.title || "未命名曲谱"}》的歌词。`);
      } else {
        await ports.sendEdit("edit_score_details", {
          id: edit.id,
          revision: edit.revision,
          details: {
            title: edit.kind === "rename" ? edit.text : edit.title,
            artist: edit.artist ?? "",
            category: edit.kind === "category" ? edit.text : edit.category ?? "",
          },
        });
        ports.message(
          edit.kind === "rename" ? `已重命名为《${edit.text.trim()}》。` : "已更新曲谱分类。",
        );
      }
      ports.refreshLibrary();
      return true;
    });
    if (!scoped.ran) {
      ports.message(
        scoped.reason === "exclusive"
          ? "正在执行曲库维护，请稍后重试。"
          : "该曲谱信息正在保存，请稍等。",
        true,
      );
      return false;
    }
    return Boolean(scoped.value);
  } catch (error) {
    ports.message(String(error), true);
    return false;
  }
}

export async function quickMoveLibraryDialogCategory(
  edit: LibraryEditModal,
  item: string,
  value: string,
  ports: LibraryDialogEditPorts,
): Promise<boolean> {
  if (edit.kind !== "category") return false;
  if (ports.currentId === edit.id) {
    const updated = await ports.mutate(
      "edit_score_details",
      ({ score: activeScore }) => ({
        details: {
          title: activeScore.Title,
          artist: activeScore.Artist ?? "",
          category: value,
        },
      }),
      `已移动到「${item}」。`,
      edit,
    );
    return Boolean(updated);
  }
  try {
    const scoped = await ports.runScoped(`song-meta:${edit.id}`, async () => {
      await ports.sendEdit("edit_score_details", {
        id: edit.id,
        revision: edit.revision,
        details: {
          title: edit.title,
          artist: edit.artist ?? "",
          category: value,
        },
      });
      ports.refreshLibrary();
      ports.message(`已将《${edit.title || "未命名曲谱"}》移动到「${item}」。`);
      return true;
    });
    if (!scoped.ran) {
      ports.message(
        scoped.reason === "exclusive"
          ? "正在执行曲库维护，请稍后重试。"
          : "该曲谱信息正在保存，请稍等。",
        true,
      );
      return false;
    }
    return Boolean(scoped.value);
  } catch (error) {
    ports.message(String(error), true);
    return false;
  }
}
