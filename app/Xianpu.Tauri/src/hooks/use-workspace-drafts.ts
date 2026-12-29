import { confirm } from "@tauri-apps/plugin-dialog";
import { toast } from "sonner";
import { useCallback, useRef, useState, type RefObject } from "react";
import { resolvePracticeEditTarget, type PracticeTabCursor } from "@/backing-tempo";
import type { ActiveLyricDraft } from "@/lyric-draft";
import { usePlaybackClock, useSession, type Message } from "@/session";
import {
  checkSongSwitchDrafts,
  resolvePracticeReturnState,
  type PracticeReturnTarget,
} from "@/services/workspace-controller";
import type { ActivationReason } from "@/services/score-activation";
import type { PracticePrimaryMode, StudioMode } from "@/api/studio-types";

export interface UseWorkspaceDraftsOptions {
  busyRef: RefObject<boolean>;
  hasLibraryEditRef: RefObject<() => boolean>;
  tabSection: number;
  practicePrimaryMode: PracticePrimaryMode;
  switchMode: (next: StudioMode) => void;
  setChosenSection: (section: number) => void;
  setRevealTab: (section: number | undefined) => void;
  setTabTarget: (section: number | null) => void;
  setTabInitialBar: (bar: number) => void;
  message: Message;
}

export function useWorkspaceDrafts({
  busyRef,
  hasLibraryEditRef,
  tabSection,
  practicePrimaryMode,
  switchMode,
  setChosenSection,
  setRevealTab,
  setTabTarget,
  setTabInitialBar,
  message,
}: UseWorkspaceDraftsOptions) {
  const lyricDraftRef = useRef<ActiveLyricDraft | null>(null);
  const arrangementDraftRef = useRef<{ dirty: boolean; discard: () => void } | null>(null);
  const [lyricDraftStatus, setLyricDraftStatus] = useState<{ dirty: boolean; error: boolean } | null>(null);
  const returnToPracticeRef = useRef(false);
  const practiceReturnTargetRef = useRef<PracticeReturnTarget | null>(null);
  const practiceTabCursorRef = useRef<PracticeTabCursor | null>(null);
  const [practiceTabCursor, setPracticeTabCursor] = useState<PracticeTabCursor | null>(null);
  const tabSyncHintShownRef = useRef(false);

  const handleLyricDraftChange = useCallback((draft: ActiveLyricDraft | null) => {
    lyricDraftRef.current = draft;
    setLyricDraftStatus((prev) => {
      if (!draft) return prev === null ? null : null;
      if (prev && prev.dirty === draft.dirty && prev.error === draft.error) return prev;
      return { dirty: draft.dirty, error: draft.error };
    });
  }, []);

  const flushLyricDraft = useCallback(async (): Promise<boolean> => {
    const draft = lyricDraftRef.current;
    if (!draft) return true;
    return draft.flush();
  }, []);

  const handleArrangementDraftChange = useCallback((draft: { dirty: boolean; discard: () => void } | null) => {
    arrangementDraftRef.current = draft;
  }, []);

  const updatePracticeTabCursor = useCallback((next: PracticeTabCursor | null) => {
    practiceTabCursorRef.current = next;
    setPracticeTabCursor((prev) => {
      if (!next) return prev === null ? null : null;
      if (prev && prev.id === next.id && prev.revision === next.revision && prev.section === next.section && prev.bar === next.bar) {
        return prev;
      }
      return next;
    });
  }, []);

  const checkPublishedScore = useCallback(() => {
    const draft = lyricDraftRef.current;
    if (!draft?.dirty && !draft?.error) return true;
    message("歌词尚未保存，请先保存或取消修改，再分享或导出。", true);
    return false;
  }, [message]);

  const prepareSongSwitch = useCallback(async (reason?: ActivationReason): Promise<boolean> => {
    const isRestore = reason === "restore";
    return checkSongSwitchDrafts({
      reason: isRestore ? "restore" : "switch",
      hasLibraryEditModal: () => hasLibraryEditRef.current(),
      flushLyricDraft,
      getArrangementDraft: () => arrangementDraftRef.current,
      confirmDiscardArrangement: () => confirm(
        isRestore
          ? "当前曲谱有未应用的段落编排改动。恢复曲库将替换当前曲谱，确定放弃本次编排并继续恢复吗？"
          : "段落编排改动尚未应用，确定放弃本次编排并切换曲谱吗？",
        {
          title: isRestore ? "恢复前放弃未应用的段落编排" : "未应用的段落编排",
          kind: "warning",
        },
      ),
      notifyBlocked: (text) => message(text, true),
    });
  }, [flushLyricDraft, hasLibraryEditRef, message]);

  /**
   * Pre-confirmation draft protection for whole-library restore (R8):
   * - Runs OUTSIDE the exclusive workspace lock so pending lyric drafts flush cleanly.
   * - Blocks if a library edit modal is open or lyric save fails.
   * - Prompts with restore-specific wording when arrangement edits are unapplied,
   *   WITHOUT discarding them before the user accepts the final restore confirmation.
   */
  const prepareLibraryRestore = useCallback(async (): Promise<boolean> => {
    return checkSongSwitchDrafts(
      {
        reason: "restore",
        hasLibraryEditModal: () => hasLibraryEditRef.current(),
        flushLyricDraft,
        getArrangementDraft: () => arrangementDraftRef.current,
        confirmDiscardArrangement: () => confirm(
          "当前曲谱有未应用的段落编排改动。恢复曲库将替换当前曲谱，是否放弃本次编排并进入恢复确认？",
          {
            title: "恢复前确认段落编排",
            kind: "warning",
          },
        ),
        notifyBlocked: (text) => message(text, true),
      },
      { deferArrangementDiscard: true },
    );
  }, [flushLyricDraft, hasLibraryEditRef, message]);

  /**
   * Re-check modal & lyric draft right after final confirmation and right before
   * entering the exclusive restore lock, still leaving unapplied arrangement intact
   * until the exclusive lock is actually acquired.
   */
  const recheckRestoreDrafts = useCallback(async (): Promise<boolean> => {
    if (hasLibraryEditRef.current()) {
      message("请先保存或关闭当前的曲谱信息或歌词编辑弹窗，再恢复曲库。", true);
      return false;
    }
    return flushLyricDraft();
  }, [flushLyricDraft, hasLibraryEditRef, message]);

  const discardArrangementDraft = useCallback(() => {
    const arrangement = arrangementDraftRef.current;
    if (arrangement?.dirty) {
      arrangement.discard();
    }
  }, []);

  const openTabEditorAt = useCallback((section: number, bar = 0) => {
    setTabInitialBar(bar);
    setTabTarget(section);
  }, [setTabInitialBar, setTabTarget]);

  const editFromPractice = useCallback(() => {
    const active = useSession.getState().current;
    if (!active || busyRef.current) return;
    const clock = usePlaybackClock.getState();
    const hasLyricContent = active.score.Lines.some(
      (line) => line.Text.trim().length > 0 || line.Chords.length > 0 || Boolean(line.PartTitle?.trim()),
    );
    const target = resolvePracticeEditTarget({
      scoreId: active.id,
      revision: active.revision,
      hasBacking: Boolean(active.backing),
      tabSectionCount: active.score.TabSections.length,
      showTabs: active.score.ShowTabSections !== false,
      hasLyricContent,
      defaultTabSection: tabSection,
      guideVisits: clock.guide?.visits,
      clockSeconds: clock.seconds,
      tabCursor: practiceTabCursorRef.current,
      primaryMode: practicePrimaryMode,
    });
    if (target.kind === "tab" && active.score.TabSections[target.section]) {
      returnToPracticeRef.current = true;
      practiceReturnTargetRef.current = { id: active.id, section: target.section, bar: target.bar };
      switchMode("compose");
      setChosenSection(target.section);
      setRevealTab(target.section);
      openTabEditorAt(target.section, target.bar);
      return;
    }
    switchMode("compose");
    toast("已切到写谱并保留当前位置", {
      duration: 5000,
      action: { label: "返回练琴", onClick: () => switchMode("practice") },
    });
  }, [busyRef, openTabEditorAt, practicePrimaryMode, setChosenSection, setRevealTab, switchMode, tabSection]);

  const closeTabWorkbench = useCallback(() => {
    setTabTarget(null);
    tabSyncHintShownRef.current = false;
    if (!returnToPracticeRef.current) return;
    returnToPracticeRef.current = false;
    const returnTarget = practiceReturnTargetRef.current;
    practiceReturnTargetRef.current = null;
    const latest = useSession.getState().current;
    const resolved = resolvePracticeReturnState(returnTarget, latest);
    if (resolved.matched && latest && resolved.section !== undefined && resolved.safeBar !== undefined) {
      updatePracticeTabCursor({
        id: latest.id,
        revision: latest.revision,
        section: resolved.section,
        bar: resolved.safeBar,
        column: 0,
      });
      setChosenSection(resolved.section);
      setRevealTab(resolved.section);
    }
    switchMode("practice");
    message(resolved.feedback);
  }, [message, setChosenSection, setRevealTab, setTabTarget, switchMode, updatePracticeTabCursor]);

  const resetPracticeReturnState = useCallback(() => {
    returnToPracticeRef.current = false;
    practiceReturnTargetRef.current = null;
    updatePracticeTabCursor(null);
    tabSyncHintShownRef.current = false;
  }, [updatePracticeTabCursor]);

  return {
    lyricDraftRef,
    lyricDraftStatus,
    handleLyricDraftChange,
    flushLyricDraft,
    handleArrangementDraftChange,
    checkPublishedScore,
    prepareSongSwitch,
    prepareLibraryRestore,
    recheckRestoreDrafts,
    discardArrangementDraft,
    practiceTabCursor,
    practiceTabCursorRef,
    updatePracticeTabCursor,
    returnToPracticeRef,
    tabSyncHintShownRef,
    openTabEditorAt,
    editFromPractice,
    closeTabWorkbench,
    resetPracticeReturnState,
  };
}
