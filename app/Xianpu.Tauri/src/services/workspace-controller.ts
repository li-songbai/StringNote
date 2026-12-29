/**
 * Pure, React-free workspace controller helpers for:
 * - Escape key priority & focus fallback rules
 * - Global shortcut scope routing
 * - Unsaved draft protection on song switch
 * - Practice-to-editor return bar clamping
 */

import type { ComposeTab, OverlayDrawer, StudioMode } from "../api/studio-types";
import type { Score } from "../score";

export const NUMBERED_WORKSPACE_MODES: Record<string, StudioMode> = {
  "1": "compose",
  "2": "practice",
  "3": "drill",
  "4": "theory",
};

export const FUNCTION_KEY_WORKSPACE_MODES: Record<string, StudioMode> = {
  F5: "practice",
  F6: "theory",
  F7: "drill",
};

export interface EscapeContext {
  mode: StudioMode;
  inDialogOrMenu: boolean;
  inTextInput: boolean;
  inBackingPair: boolean;
  practiceFullscreen: boolean;
  hasActiveBacking: boolean;
  hasActivePaperTabPreview: boolean;
  drawer: OverlayDrawer;
  menu: "none" | "import" | "export";
  composeTab: ComposeTab;
  practiceMixerOpen: boolean;
  lyricTool: boolean;
  stamp: boolean;
}

export type EscapeDecision =
  | { kind: "passthrough" }
  | { kind: "exitFullscreen"; restoreFocus: boolean }
  | { kind: "stopTabPreview"; restoreFocus: boolean }
  | { kind: "closeOverlays"; restoreFocus: boolean }
  | { kind: "noop" };

export function resolveEscapeAction(ctx: EscapeContext): EscapeDecision {
  if (ctx.inDialogOrMenu) return { kind: "passthrough" };
  const restoreFocus = ctx.mode === "practice" || ctx.mode === "drill";
  if (
    ctx.mode === "practice"
    && ctx.practiceFullscreen
    && ctx.drawer === "none"
    && ctx.menu === "none"
    && !ctx.practiceMixerOpen
    && !ctx.inTextInput
    && !ctx.inBackingPair
  ) {
    return { kind: "exitFullscreen", restoreFocus: true };
  }
  if (
    ctx.mode === "practice"
    && !ctx.hasActiveBacking
    && ctx.hasActivePaperTabPreview
    && ctx.drawer === "none"
    && ctx.menu === "none"
    && !ctx.practiceMixerOpen
    && !ctx.inTextInput
  ) {
    return { kind: "stopTabPreview", restoreFocus: true };
  }
  const hasOverlay =
    ctx.drawer !== "none"
    || ctx.menu !== "none"
    || ctx.composeTab !== "none"
    || ctx.practiceMixerOpen
    || ctx.lyricTool
    || ctx.stamp;
  if (hasOverlay) {
    return { kind: "closeOverlays", restoreFocus };
  }
  return { kind: "noop" };
}

export interface ShortcutKeyInput {
  key: string;
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat: boolean;
  isComposing: boolean;
  defaultPrevented: boolean;
}

export interface ShortcutScopeContext {
  mode: StudioMode;
  busy: boolean;
  macosShell: boolean;
  hasCurrentScore: boolean;
  hasActiveBacking: boolean;
  canPracticeFullscreen: boolean;
  practiceFullscreen: boolean;
  hasPracticePagination: boolean;
  hasActivePaperTabPreview: boolean;
  drawer: OverlayDrawer;
  menu: "none" | "import" | "export";
  composeTab: ComposeTab;
  practiceMixerOpen: boolean;
  lyricTool: boolean;
  stamp: boolean;
  modalOrMenuOpen: boolean;
  targetInModalOrMenu: boolean;
  targetInTextInput: boolean;
  targetInInteractiveControl: boolean;
  targetInBackingPair: boolean;
  targetInScoreHeaderInput: boolean;
  targetInLyricForm: boolean;
  practiceHotkeyBlocked: boolean;
}

export type WorkspaceShortcutAction =
  | { kind: "none" }
  | { kind: "consume" }
  | { kind: "togglePracticeFullscreen"; next: boolean }
  | { kind: "escape"; decision: EscapeDecision }
  | { kind: "stepSong"; delta: -1 | 1 }
  | { kind: "openShortcuts" }
  | { kind: "turnPracticePage"; delta: -1 | 1 }
  | { kind: "editFromPractice" }
  | { kind: "switchMode"; next: StudioMode }
  | { kind: "macOpenFile" }
  | { kind: "blurScoreHeader" }
  | { kind: "submitLyricForm" }
  | { kind: "saveScore" }
  | { kind: "toggleCommandPalette" }
  | { kind: "focusLibrarySearch" }
  | { kind: "adjustZoom"; delta: -10 | 10 }
  | { kind: "resetZoom" }
  | { kind: "history"; action: "undo" | "redo" }
  | { kind: "practiceSpace" };

export function resolveWorkspaceShortcut(
  input: ShortcutKeyInput,
  ctx: ShortcutScopeContext,
): WorkspaceShortcutAction {
  if (input.isComposing || input.defaultPrevented) return { kind: "none" };
  if (ctx.modalOrMenuOpen || ctx.targetInModalOrMenu) return { kind: "none" };

  if (input.key === "F11" && ctx.mode === "practice" && ctx.canPracticeFullscreen) {
    return input.repeat
      ? { kind: "consume" }
      : { kind: "togglePracticeFullscreen", next: !ctx.practiceFullscreen };
  }

  if (input.key === "Escape") {
    const decision = resolveEscapeAction({
      mode: ctx.mode,
      inDialogOrMenu: ctx.targetInModalOrMenu,
      inTextInput: ctx.targetInTextInput,
      inBackingPair: ctx.targetInBackingPair,
      practiceFullscreen: ctx.practiceFullscreen,
      hasActiveBacking: ctx.hasActiveBacking,
      hasActivePaperTabPreview: ctx.hasActivePaperTabPreview,
      drawer: ctx.drawer,
      menu: ctx.menu,
      composeTab: ctx.composeTab,
      practiceMixerOpen: ctx.practiceMixerOpen,
      lyricTool: ctx.lyricTool,
      stamp: ctx.stamp,
    });
    return decision.kind === "passthrough" || decision.kind === "noop"
      ? { kind: "none" }
      : { kind: "escape", decision };
  }

  const hasCtrlOrMeta = input.ctrlKey || input.metaKey;

  if (
    !hasCtrlOrMeta
    && input.altKey
    && !input.shiftKey
    && ctx.mode === "practice"
    && (input.key === "ArrowLeft" || input.key === "ArrowRight")
    && !ctx.targetInTextInput
  ) {
    return input.repeat || ctx.busy
      ? { kind: "consume" }
      : { kind: "stepSong", delta: input.key === "ArrowLeft" ? -1 : 1 };
  }

  if (!hasCtrlOrMeta && !input.altKey && input.key === "?" && !ctx.targetInTextInput) {
    return { kind: "openShortcuts" };
  }

  if (
    ctx.mode === "practice"
    && !hasCtrlOrMeta
    && !input.altKey
    && !input.shiftKey
    && !ctx.practiceHotkeyBlocked
  ) {
    if ((input.key === "PageDown" || input.key === "PageUp") && ctx.hasPracticePagination) {
      return { kind: "turnPracticePage", delta: input.key === "PageDown" ? 1 : -1 };
    }
    if ((input.key === "e" || input.key === "E") && !input.repeat && !ctx.busy) {
      return { kind: "editFromPractice" };
    }
    if (
      input.code === "Space"
      && !input.repeat
      && ctx.hasCurrentScore
      && !ctx.hasActiveBacking
      && !ctx.targetInInteractiveControl
    ) {
      return ctx.busy ? { kind: "consume" } : { kind: "practiceSpace" };
    }
  }

  if (!input.altKey && !input.shiftKey && !ctx.targetInTextInput) {
    const mapped = hasCtrlOrMeta
      ? NUMBERED_WORKSPACE_MODES[input.key]
      : FUNCTION_KEY_WORKSPACE_MODES[input.key];
    if (mapped) {
      if (input.repeat || ctx.busy) return { kind: "consume" };
      return { kind: "switchMode", next: !hasCtrlOrMeta && mapped === ctx.mode ? "compose" : mapped };
    }
  }

  if (!hasCtrlOrMeta || input.altKey) return { kind: "none" };

  const key = input.key.toLowerCase();
  if (ctx.macosShell && input.metaKey && !input.ctrlKey && !input.shiftKey && key === "o") {
    return input.repeat || ctx.busy ? { kind: "consume" } : { kind: "macOpenFile" };
  }

  if (key === "s" && ctx.mode === "compose") {
    if (ctx.targetInScoreHeaderInput) return { kind: "blurScoreHeader" };
    if (ctx.targetInLyricForm) return { kind: "submitLyricForm" };
    return { kind: "saveScore" };
  }

  if (key === "k") {
    return input.repeat ? { kind: "consume" } : { kind: "toggleCommandPalette" };
  }

  if (key === "f") {
    return { kind: "focusLibrarySearch" };
  }

  if (ctx.mode === "compose" || ctx.mode === "practice") {
    if (key === "=" || key === "+") return { kind: "adjustZoom", delta: 10 };
    if (key === "-") return { kind: "adjustZoom", delta: -10 };
    if (key === "0") return { kind: "resetZoom" };
  }

  if (ctx.targetInTextInput) return { kind: "none" };
  if (ctx.mode !== "compose" || (key !== "z" && key !== "y")) return { kind: "none" };
  if (input.repeat || ctx.busy) return { kind: "consume" };
  return { kind: "history", action: key === "y" || input.shiftKey ? "redo" : "undo" };
}

export interface PracticeReturnTarget {
  id: string;
  section: number;
  bar: number;
}

export interface PracticeReturnResolution {
  matched: boolean;
  section?: number;
  safeBar?: number;
  feedback: string;
}

export function resolvePracticeReturnState(
  returnTarget: PracticeReturnTarget | null,
  latest: { id: string; revision: number; score: Score } | null,
): PracticeReturnResolution {
  if (
    latest
    && returnTarget
    && returnTarget.id === latest.id
    && latest.score.TabSections[returnTarget.section]
  ) {
    const barCount = latest.score.TabSections[returnTarget.section]?.Bars.length ?? 1;
    const maxBar = Math.max(0, barCount - 1);
    const safeBar = Math.max(0, Math.min(returnTarget.bar, maxBar));
    return {
      matched: true,
      section: returnTarget.section,
      safeBar,
      feedback: `已返回练琴位置（第 ${safeBar + 1} 小节）。`,
    };
  }
  return {
    matched: false,
    feedback: "已返回练琴。",
  };
}

export interface SongSwitchDraftPorts {
  reason?: "switch" | "restore";
  hasLibraryEditModal: () => boolean;
  flushLyricDraft: () => Promise<boolean>;
  getArrangementDraft: () => { dirty: boolean; discard: () => void } | null;
  confirmDiscardArrangement: () => Promise<boolean>;
  notifyBlocked: (text: string) => void;
}

export interface CheckSongSwitchDraftOptions {
  /**
   * When true (used by whole-library restore before final confirmation), the caller
   * confirms intent to drop an unapplied arrangement without discarding it prematurely.
   * The caller discards the draft only after the final restore confirmation succeeds.
   */
  deferArrangementDiscard?: boolean;
}

export async function checkSongSwitchDrafts(
  ports: SongSwitchDraftPorts,
  options: CheckSongSwitchDraftOptions = {},
): Promise<boolean> {
  if (ports.hasLibraryEditModal()) {
    ports.notifyBlocked(
      ports.reason === "restore"
        ? "请先保存或关闭当前的曲谱信息或歌词编辑弹窗，再恢复曲库。"
        : "请先保存或关闭当前的曲谱信息或歌词编辑弹窗。",
    );
    return false;
  }
  if (!(await ports.flushLyricDraft())) {
    return false;
  }
  const arrangement = ports.getArrangementDraft();
  if (arrangement?.dirty) {
    const discard = await ports.confirmDiscardArrangement();
    if (!discard) return false;
    if (!options.deferArrangementDiscard) {
      arrangement.discard();
    }
  }
  return true;
}
