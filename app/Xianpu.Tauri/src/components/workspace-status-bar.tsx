import { memo, useMemo } from "react";
import { findActiveGuideBar, type PracticeTabCursor } from "@/backing-tempo";
import { resolveWorkspaceStatusText } from "@/lyric-draft";
import { usePlaybackClock, type OpenScore } from "@/session";
import { tabTitle } from "@/tab";
import type { StudioMode } from "@/api/studio-types";

export function quantizeBackingStatusSeconds(
  mode: StudioMode,
  hasBacking: boolean,
  seconds: number | null,
): number | null {
  if (mode !== "practice" || !hasBacking || seconds === null || !Number.isFinite(seconds)) {
    return null;
  }
  return Math.max(0, Math.floor(seconds));
}

export interface WorkspaceStatusTextProps {
  mode: StudioMode;
  current: OpenScore | null;
  focusLineIndex?: number;
  previewedTab: { id: string; section: number; paused?: boolean } | null;
  practiceTabCursor: PracticeTabCursor | null;
  practiceScroll: boolean;
  lyricDraftError: boolean;
  status: { text: string; error: boolean };
  transientNotice: { text: string; error: boolean } | null;
  mobileTask: boolean;
}

/**
 * Local leaf subscriber for the footer status line.
 *
 * Quantizes backing clock updates to whole seconds and active guide bar so
 * 60 FPS playback ticks NEVER trigger re-renders of App, LibrarySidebar, or
 * ScorePaperStage.
 */
export const WorkspaceStatusText = memo(function WorkspaceStatusText({
  mode,
  current,
  focusLineIndex,
  previewedTab,
  practiceTabCursor,
  practiceScroll,
  lyricDraftError,
  status,
  transientNotice,
  mobileTask,
}: WorkspaceStatusTextProps) {
  const hasBacking = Boolean(current?.backing);
  const backingWholeSeconds = usePlaybackClock((state) =>
    quantizeBackingStatusSeconds(mode, hasBacking, state.seconds),
  );
  const backingClockBar = usePlaybackClock((state) => {
    if (mode !== "practice" || !hasBacking || state.seconds === null) return null;
    return findActiveGuideBar(state.guide?.visits, state.seconds)?.bar ?? null;
  });

  const contextualStatusText = useMemo(() => {
    const lines = current?.score.Lines ?? [];
    const nonEmptyLineCount = lines.filter((l) => l.Text.trim() || l.Chords.length).length;
    let selectedPartTitle: string | undefined;
    if (focusLineIndex !== undefined && lines[focusLineIndex]) {
      for (let idx = focusLineIndex; idx >= 0; idx -= 1) {
        const part = lines[idx]?.PartTitle?.trim();
        if (part) {
          selectedPartTitle = part;
          break;
        }
      }
    }
    const activePreview = previewedTab && current && previewedTab.id === current.id ? previewedTab : null;
    const activeTabCursor =
      practiceTabCursor && current && practiceTabCursor.id === current.id && practiceTabCursor.revision === current.revision
        ? practiceTabCursor
        : null;
    const activePreviewSection = activePreview ? activePreview.section : activeTabCursor?.section;
    const activeTabSectionObj =
      activePreviewSection !== undefined && current?.score.TabSections[activePreviewSection]
        ? current.score.TabSections[activePreviewSection]
        : undefined;
    return resolveWorkspaceStatusText({
      mode,
      scoreTitle: current ? current.score.Title || "未命名曲谱" : undefined,
      nonEmptyLineCount: current ? nonEmptyLineCount : undefined,
      totalLineCount: current ? lines.length : undefined,
      tabSectionCount: current && current.score.ShowTabSections !== false ? current.score.TabSections.length : 0,
      selectedLineIndex: focusLineIndex,
      selectedPartTitle,
      practiceTabLabel: activeTabSectionObj && (activePreview || activeTabCursor)
        ? tabTitle(activeTabSectionObj)
        : undefined,
      practiceTabBar: activeTabCursor?.bar,
      practiceTabPaused: activePreview ? Boolean(activePreview.paused) : true,
      practiceBackingSeconds: backingWholeSeconds,
      practiceBackingBar: backingClockBar,
      practiceScroll,
    });
  }, [
    backingClockBar,
    backingWholeSeconds,
    current,
    focusLineIndex,
    mode,
    practiceScroll,
    practiceTabCursor,
    previewedTab,
  ]);

  const footerStatus = useMemo(() => {
    if (lyricDraftError) {
      return {
        text: status.error ? status.text : "歌词保存失败 · 草稿仍保留在原位输入框，请点击顶部状态或按 Ctrl+S 重试。",
        error: true,
      };
    }
    if (transientNotice) return transientNotice;
    return { text: contextualStatusText, error: false };
  }, [contextualStatusText, lyricDraftError, status.error, status.text, transientNotice]);

  return (
    <p
      id="status"
      role="status"
      data-error={footerStatus.error}
      title={footerStatus.text}
      className={`m-0 truncate ${mobileTask ? "sr-only" : ""} ${footerStatus.error ? "text-destructive" : "text-muted-foreground"}`}
    >
      {footerStatus.text}
    </p>
  );
});
