import { useCallback, useMemo, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { PracticePrimaryMode, SongNavigation, StudioMode } from "@/api/studio-types";
import { resolvePracticeTransportKind, type PracticeTabCursor } from "@/backing-tempo";
import type { useComposePreview } from "@/hooks/use-compose-preview";
import { useRehearsalSetlist } from "@/hooks/use-rehearsal-setlist";
import { describeSongNavigationScope } from "@/lyric-draft";
import type { Score, ScoreLayout } from "@/score";
import { useSession, type Message, type OpenScore } from "@/session";

type ActivePaperTabPreview = ReturnType<typeof useComposePreview>["previewedTab"];

export function computePracticeTransport(
  score: Score | undefined,
  hasBacking: boolean,
  preferredMixedMode: PracticePrimaryMode,
) {
  const hasLyricContent = Boolean(
    score && score.Lines.some((line) => line.Text.trim().length > 0 || line.Chords.length > 0 || Boolean(line.PartTitle?.trim())),
  );
  const hasVisibleTabs = Boolean(score && score.ShowTabSections !== false && score.TabSections.length > 0);
  return resolvePracticeTransportKind({ hasBacking, hasLyricContent, hasVisibleTabs, preferredMixedMode });
}

export function resolveResumeTabBar(
  cursor: PracticeTabCursor | null,
  active: OpenScore | null,
  targetSection: number,
  previewedTab?: ActivePaperTabPreview,
): number | undefined {
  if (!active || previewedTab) return undefined;
  if (cursor?.id === active.id && cursor.revision === active.revision && cursor.section === targetSection) {
    return cursor.bar;
  }
  return undefined;
}

export interface UseWorkspacePracticeOptions {
  mode: StudioMode;
  current: OpenScore | null;
  score?: Score;
  libraryVersion: number;
  nav: SongNavigation;
  query: string;
  favoritesOnly: boolean;
  backingOnly: boolean;
  category: string;
  practicePrimaryMode: PracticePrimaryMode;
  setPracticeScroll: Dispatch<SetStateAction<boolean>>;
  scoreScrollRef: RefObject<HTMLElement | null>;
  paged: boolean;
  pageIndex: number;
  layout?: ScoreLayout;
  turnScorePage: (next: number) => void;
  tabSection: number;
  previewedTab?: ActivePaperTabPreview;
  practiceTabCursorRef: RefObject<PracticeTabCursor | null>;
  startPaperTabPreview: (section: number, resumeBar?: number) => Promise<unknown>;
  togglePaperTabPause: (section: number) => Promise<unknown>;
  openLibraryScore: (id: string, reason?: "rehearsal" | "navigation") => Promise<boolean>;
  message: Message;
}

export function useWorkspacePractice(options: UseWorkspacePracticeOptions) {
  const {
    mode, current, score, libraryVersion, nav, query, favoritesOnly, backingOnly, category,
    practicePrimaryMode, setPracticeScroll, scoreScrollRef, paged, pageIndex, layout,
    turnScorePage, tabSection, previewedTab, practiceTabCursorRef, startPaperTabPreview,
    togglePaperTabPause, openLibraryScore, message,
  } = options;

  const rehearsal = useRehearsalSetlist(current?.id, libraryVersion, mode === "practice", message);
  const { prev: rehearsalPrev, next: rehearsalNext } = rehearsal.neighbors;
  const rehearsalActive = rehearsal.active;
  const rehearsalIndex = current?.id ? rehearsal.ids.indexOf(current.id) : -1;
  const canStepSong = rehearsalActive
    ? { prev: !!rehearsalPrev, next: !!rehearsalNext }
    : { prev: Boolean(nav.prevId), next: Boolean(nav.nextId) };

  const songScope = useMemo(() => describeSongNavigationScope({
    rehearsalActive, rehearsalIndex, rehearsalCount: rehearsal.count,
    rehearsalPrevTitle: rehearsalPrev ? rehearsal.titles.get(rehearsalPrev) : undefined,
    rehearsalNextTitle: rehearsalNext ? rehearsal.titles.get(rehearsalNext) : undefined,
    query, favoritesOnly, backingOnly, category,
    total: nav.total, position: nav.position, prevTitle: nav.prevTitle, nextTitle: nav.nextTitle,
  }), [
    backingOnly, category, favoritesOnly, nav.nextTitle, nav.position, nav.prevTitle, nav.total,
    query, rehearsal.count, rehearsal.titles, rehearsalActive, rehearsalIndex, rehearsalNext, rehearsalPrev,
  ]);

  const stepSong = useCallback((delta: -1 | 1) => {
    const targetId = rehearsalActive ? (delta === -1 ? rehearsalPrev : rehearsalNext) : (delta === -1 ? nav.prevId : nav.nextId);
    if (targetId) void openLibraryScore(targetId, rehearsalActive ? "rehearsal" : "navigation");
  }, [nav.nextId, nav.prevId, openLibraryScore, rehearsalActive, rehearsalNext, rehearsalPrev]);

  const practiceTransport = useMemo(
    () => computePracticeTransport(score, Boolean(current?.backing), practicePrimaryMode),
    [current?.backing, practicePrimaryMode, score],
  );

  const togglePrimaryPracticeScroll = useCallback(() => {
    setPracticeScroll((active) => {
      if (!active) {
        const paper = scoreScrollRef.current;
        if (paper && paper.scrollHeight - paper.clientHeight <= 2) {
          message(
            practiceTransport.canChooseMixedMode
              ? "当前谱面已完整显示，无需滚屏；如需听六线谱可在底栏切换为「试听谱段」。"
              : "当前谱面已完整显示，无需自动滚屏。",
          );
          return false;
        }
      }
      return !active;
    });
  }, [message, practiceTransport.canChooseMixedMode, scoreScrollRef, setPracticeScroll]);

  const handlePracticePrimaryAction = useCallback(() => {
    const active = useSession.getState().current;
    if (!active || active.backing) return;
    if (practiceTransport.kind === "tab") {
      const targetSection = previewedTab?.id === active.id ? previewedTab.section : tabSection;
      const resumeBar = resolveResumeTabBar(practiceTabCursorRef.current, active, targetSection, previewedTab);
      if (previewedTab?.id === active.id) void togglePaperTabPause(targetSection);
      else void startPaperTabPreview(targetSection, resumeBar);
      return;
    }
    togglePrimaryPracticeScroll();
  }, [practiceTabCursorRef, practiceTransport.kind, previewedTab, startPaperTabPreview, tabSection, togglePaperTabPause, togglePrimaryPracticeScroll]);

  const turnPracticePage = useCallback((delta: -1 | 1) => {
    if (!paged || !layout || layout.pages.length <= 1) return;
    const next = Math.max(0, Math.min(layout.pages.length - 1, pageIndex + delta));
    if (next !== pageIndex) turnScorePage(next);
  }, [layout, pageIndex, paged, turnScorePage]);

  return { rehearsal, canStepSong, songScope, stepSong, practiceTransport, togglePrimaryPracticeScroll, handlePracticePrimaryAction, turnPracticePage };
}
