import { useEffect, useEffectEvent, type Dispatch, type MutableRefObject, type RefObject, type SetStateAction } from "react";
import { isPracticeHotkeyBlocked } from "@/backing-tempo";
import { consumePostDialogSpaceGuard } from "@/components/studio-dialog";
import type { ComposeTab, OverlayDrawer, StudioMode } from "@/api/studio-types";
import type { OpenScore } from "@/session";
import { resolveWorkspaceShortcut } from "@/services/workspace-controller";

export interface UseWorkspaceShortcutsOptions {
  mode: StudioMode;
  busyRef: MutableRefObject<boolean>;
  macosShell: boolean;
  current: OpenScore | null;
  drawer: OverlayDrawer;
  menu: "none" | "import" | "export";
  composeTab: ComposeTab;
  practiceMixerOpen: boolean;
  lyricTool: boolean;
  stamp: boolean;
  canPracticeFullscreen: boolean;
  practiceFullscreen: boolean;
  changePracticeFullscreen: (next: boolean) => void;
  previewedTab: { id: string; section: number; paused?: boolean } | null;
  tabSection: number;
  scoreScroll: RefObject<HTMLElement | null>;
  setDrawer: Dispatch<SetStateAction<OverlayDrawer>>;
  setMenu: Dispatch<SetStateAction<"none" | "import" | "export">>;
  setComposeTab: Dispatch<SetStateAction<ComposeTab>>;
  setPracticeMixerOpen: Dispatch<SetStateAction<boolean>>;
  setLyricTool: Dispatch<SetStateAction<boolean>>;
  setStamp: Dispatch<SetStateAction<boolean>>;
  setCommandOpen: Dispatch<SetStateAction<boolean>>;
  setSidebarOpen: Dispatch<SetStateAction<boolean>>;
  setPracticeScroll: Dispatch<SetStateAction<boolean>>;
  switchMode: (mode: StudioMode) => void;
  adjustZoom: (delta: number) => void;
  resetZoom: () => void;
  saveCurrentScore: () => void;
  history: (action: "undo" | "redo") => Promise<unknown>;
  togglePaperTabPreview: (section: number) => Promise<void>;
  stopPaperTabPreview?: () => Promise<void>;
  onPracticePrimaryAction?: () => void;
  onMacOpenFile?: () => void;
  onStepSong?: (delta: -1 | 1) => void;
  onEditFromPractice?: () => void;
  onTurnPracticePage?: (delta: -1 | 1) => void;
  onOpenShortcuts?: () => void;
}

const MODAL_OR_MENU_SELECTOR =
  "dialog[open], [role=dialog][aria-modal=true], [role=alertdialog][aria-modal=true], [role=menu][data-state=open], [role=listbox][data-state=open]";
const TARGET_MODAL_OR_MENU_SELECTOR =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], dialog[open]';
const TEXT_INPUT_SELECTOR = "input, textarea, select, [contenteditable]";
const INTERACTIVE_CONTROL_SELECTOR = "input, textarea, select, button, [contenteditable], [role=slider]";

function handlePracticeSpace(options: UseWorkspaceShortcutsOptions) {
  if (options.onPracticePrimaryAction) {
    options.onPracticePrimaryAction();
    return;
  }
  if (options.current && options.previewedTab?.id === options.current.id) {
    void options.togglePaperTabPreview(options.previewedTab.section);
    return;
  }
  const current = options.current;
  const selectedTab = current?.score.TabSections[options.tabSection];
  if (selectedTab && current.score.ShowTabSections !== false && !current.score.Lines.length) {
    void options.togglePaperTabPreview(options.tabSection);
  } else {
    options.setPracticeScroll((active) => !active);
  }
}

function dispatchShortcut(options: UseWorkspaceShortcutsOptions, action: ReturnType<typeof resolveWorkspaceShortcut>, event: KeyboardEvent) {
  if (action.kind === "none") return;
  event.preventDefault();

  switch (action.kind) {
    case "consume":
      break;
    case "togglePracticeFullscreen":
      options.changePracticeFullscreen(action.next);
      break;
    case "escape": {
      if (action.decision.kind === "exitFullscreen") {
        options.changePracticeFullscreen(false);
      } else if (action.decision.kind === "stopTabPreview") {
        if (!options.busyRef.current) void options.stopPaperTabPreview?.();
      } else if (action.decision.kind === "closeOverlays") {
        if (!options.busyRef.current) options.setDrawer("none");
        options.setMenu("none");
        options.setComposeTab("none");
        options.setPracticeMixerOpen(false);
        options.setLyricTool(false);
        options.setStamp(false);
      }
      if ("restoreFocus" in action.decision && action.decision.restoreFocus) {
        options.scoreScroll.current?.focus({ preventScroll: true });
      }
      break;
    }
    case "stepSong":
      options.onStepSong?.(action.delta);
      break;
    case "openShortcuts":
      options.onOpenShortcuts?.();
      break;
    case "turnPracticePage":
      options.onTurnPracticePage?.(action.delta);
      break;
    case "editFromPractice":
      options.onEditFromPractice?.();
      break;
    case "switchMode":
      options.switchMode(action.next);
      break;
    case "macOpenFile":
      options.onMacOpenFile?.();
      break;
    case "blurScoreHeader":
      if (event.target instanceof HTMLInputElement) event.target.blur();
      break;
    case "submitLyricForm": {
      const form = event.target instanceof HTMLElement
        ? event.target.closest<HTMLFormElement>("form.paper-lyric-form")
        : null;
      form?.requestSubmit();
      break;
    }
    case "saveScore":
      options.saveCurrentScore();
      break;
    case "toggleCommandPalette":
      options.setCommandOpen((openState) => !openState);
      break;
    case "focusLibrarySearch":
      options.setSidebarOpen(true);
      requestAnimationFrame(() => document.getElementById("library-query")?.focus());
      break;
    case "adjustZoom":
      options.adjustZoom(action.delta);
      break;
    case "resetZoom":
      options.resetZoom();
      break;
    case "history":
      void options.history(action.action);
      break;
    case "practiceSpace":
      handlePracticeSpace(options);
      break;
  }
}

export function useWorkspaceShortcuts(options: UseWorkspaceShortcutsOptions) {
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    const modalOrMenuOpen = Boolean(document.querySelector(MODAL_OR_MENU_SELECTOR));
    const targetInModalOrMenu = Boolean(target?.closest(TARGET_MODAL_OR_MENU_SELECTOR));
    if (
      event.code === "Space"
      && !event.ctrlKey
      && !event.metaKey
      && !event.altKey
      && !event.shiftKey
      && !event.isComposing
      && !event.defaultPrevented
      && !modalOrMenuOpen
      && !targetInModalOrMenu
      && !options.current?.backing
      && consumePostDialogSpaceGuard(event.target)
    ) {
      event.preventDefault();
      options.scoreScroll.current?.focus({ preventScroll: true });
      if (
        options.mode === "practice"
        && options.current
        && !event.repeat
        && !options.busyRef.current
        && !isPracticeHotkeyBlocked(document, false)
      ) {
        if (options.onPracticePrimaryAction) {
          options.onPracticePrimaryAction();
        } else {
          options.setPracticeScroll((active) => !active);
        }
      }
      return;
    }
    const targetInInteractiveControl = Boolean(target?.closest(INTERACTIVE_CONTROL_SELECTOR));
    const targetInTextInput = Boolean(target?.closest(TEXT_INPUT_SELECTOR));
    const action = resolveWorkspaceShortcut(
      {
        key: event.key,
        code: event.code,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        repeat: event.repeat,
        isComposing: event.isComposing,
        defaultPrevented: event.defaultPrevented,
      },
      {
        mode: options.mode,
        busy: options.busyRef.current,
        macosShell: options.macosShell,
        hasCurrentScore: Boolean(options.current),
        hasActiveBacking: Boolean(options.current?.backing),
        canPracticeFullscreen: options.canPracticeFullscreen,
        practiceFullscreen: options.practiceFullscreen,
        hasPracticePagination: Boolean(options.onTurnPracticePage),
        hasActivePaperTabPreview: Boolean(
          options.current && options.previewedTab?.id === options.current.id && options.stopPaperTabPreview,
        ),
        drawer: options.drawer,
        menu: options.menu,
        composeTab: options.composeTab,
        practiceMixerOpen: options.practiceMixerOpen,
        lyricTool: options.lyricTool,
        stamp: options.stamp,
        modalOrMenuOpen,
        targetInModalOrMenu,
        targetInTextInput,
        targetInInteractiveControl,
        targetInBackingPair: Boolean(target?.closest(".practice-backing-pair")),
        targetInScoreHeaderInput: Boolean(event.target instanceof HTMLInputElement && event.target.closest(".score-header")),
        targetInLyricForm: Boolean(event.target instanceof HTMLElement && event.target.closest("form.paper-lyric-form")),
        practiceHotkeyBlocked: isPracticeHotkeyBlocked(document, targetInTextInput || Boolean(target?.closest("[role=slider]"))),
      },
    );
    dispatchShortcut(options, action, event);
  });

  useEffect(() => {
    const handler = (event: KeyboardEvent) => onKeyDown(event);
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, []);
}
