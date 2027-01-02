import { useCallback, useEffect, useLayoutEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { ComposeTab, OverlayDrawer, StudioMode } from "@/api/studio-types";
import type { CustomPaletteChord } from "@/chord-diagram";
import type { FretboardSoloContext } from "@/components/theory-studio";
import {
  applyInspectorCountSidebar,
  applyManualSidebarToggle,
  applyScoreActivatedSidebar,
  applyScoreClearedSidebar,
  applyViewportResizeSidebar,
  createInitialDesktopSidebarState,
  isComposeSidebarSqueezed,
  isEffectiveSidebarOpen,
  librarySlotForLayout,
  type DesktopSidebarState,
} from "@/platform/library-layout";

export interface UseWorkspaceNavigationOptions {
  singlePane: boolean;
  hasCurrentScore: boolean;
  libraryWidth: number;
  scoreScrollRef?: RefObject<HTMLElement | null>;
  captureScrollAnchorRef: RefObject<() => void>;
  flushLyricDraftRef: RefObject<() => Promise<boolean>>;
  checkPublishedScoreRef: RefObject<() => boolean>;
  closeCompanionInspectorsRef: RefObject<() => void>;
  setSongGroove: Dispatch<SetStateAction<undefined | never>> | ((value: undefined) => void);
  setPracticeScroll: Dispatch<SetStateAction<boolean>>;
  setPracticeMixerOpen: Dispatch<SetStateAction<boolean>>;
  clearNonErrorNotice: () => void;
}

export function useWorkspaceNavigation({
  singlePane,
  hasCurrentScore,
  libraryWidth,
  scoreScrollRef,
  captureScrollAnchorRef,
  flushLyricDraftRef,
  checkPublishedScoreRef,
  closeCompanionInspectorsRef,
  setSongGroove,
  setPracticeScroll,
  setPracticeMixerOpen,
  clearNonErrorNotice,
}: UseWorkspaceNavigationOptions) {
  const [mode, setMode] = useState<StudioMode>("compose");
  const [drawer, setDrawer] = useState<OverlayDrawer>("none");
  const [drawerBusy, setDrawerBusy] = useState(false);
  const [paperTabDelete, setPaperTabDelete] = useState<{ section: number; title: string } | null>(null);
  const [shareInitialTab, setShareInitialTab] = useState<"export" | "import" | "lan">("export");
  const [menu, setMenu] = useState<"none" | "import" | "export">("none");
  const [composeTab, setComposeTab] = useState<ComposeTab>("none");
  const [commandOpen, setCommandOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [transposeOpen, setTransposeOpen] = useState(false);
  const [addingChord, setAddingChord] = useState(false);
  const [editingPaletteChord, setEditingPaletteChord] = useState<CustomPaletteChord>();
  const [arrangeCurrentSong, setArrangeCurrentSong] = useState(false);
  const [fretboardSolo, setFretboardSolo] = useState<FretboardSoloContext>();

  const [inspectorHost, setInspectorHost] = useState<HTMLDivElement | null>(null);
  const [inspectorCount, setInspectorCount] = useState(0);
  const prevInspectorCountRef = useRef(0);
  const [sidebarState, setSidebarState] = useState<DesktopSidebarState>(createInitialDesktopSidebarState);
  const squeezedRef = useRef(
    typeof window !== "undefined"
      ? isComposeSidebarSqueezed({ viewportWidth: window.innerWidth, libraryWidth, currentlySqueezed: false })
      : false,
  );
  const libraryWidthRef = useRef(libraryWidth);
  libraryWidthRef.current = libraryWidth;
  const hasCurrentScoreRef = useRef(hasCurrentScore);
  hasCurrentScoreRef.current = hasCurrentScore;
  const modeRef = useRef(mode);
  modeRef.current = mode;

  const librarySlot = librarySlotForLayout(singlePane, mode);
  const sidebarOpen = isEffectiveSidebarOpen(sidebarState, singlePane, mode);

  const setSidebarOpen = useCallback((value: boolean | ((previous: boolean) => boolean)) => {
    setSidebarState((previous) => {
      const currentValue = previous[librarySlot];
      const next = typeof value === "function" ? value(currentValue) : value;
      return { ...previous, [librarySlot]: next };
    });
  }, [librarySlot]);

  const setSidebarOpenManual = useCallback((value: boolean | ((previous: boolean) => boolean)) => {
    setSidebarState((previous) => {
      const currentOpen = isEffectiveSidebarOpen(previous, singlePane, mode);
      const nextOpen = typeof value === "function" ? value(currentOpen) : value;
      const squeezed = typeof window !== "undefined"
        ? isComposeSidebarSqueezed({
          viewportWidth: window.innerWidth,
          libraryWidth: libraryWidthRef.current,
          currentlySqueezed: squeezedRef.current,
        })
        : squeezedRef.current;
      squeezedRef.current = squeezed;
      return applyManualSidebarToggle(previous, { singlePane, mode, nextOpen, squeezed });
    });
  }, [mode, singlePane]);

  const notifyScoreActivated = useCallback((targetMode?: StudioMode) => {
    const activeMode = targetMode ?? modeRef.current;
    const squeezed = typeof window !== "undefined"
      ? isComposeSidebarSqueezed({
        viewportWidth: window.innerWidth,
        libraryWidth: libraryWidthRef.current,
        currentlySqueezed: squeezedRef.current,
      })
      : squeezedRef.current;
    squeezedRef.current = squeezed;
    const focusInsideLibrary = typeof document !== "undefined"
      && document.activeElement instanceof Element
      && Boolean(document.activeElement.closest("#studio-library"));
    setSidebarState((previous) => {
      const next = applyScoreActivatedSidebar(previous, { singlePane, mode: activeMode, squeezed });
      if (next !== previous && focusInsideLibrary) {
        requestAnimationFrame(() => scoreScrollRef?.current?.focus({ preventScroll: true }));
      }
      return next;
    });
  }, [scoreScrollRef, singlePane]);

  const notifyScoreCleared = useCallback(() => {
    setSidebarState((previous) => applyScoreClearedSidebar(previous, { singlePane, mode: modeRef.current }));
  }, [singlePane]);

  const notifySidebarResizedByUser = useCallback(() => {
    if (singlePane || modeRef.current !== "compose") return;
    const squeezed = typeof window !== "undefined"
      ? isComposeSidebarSqueezed({
        viewportWidth: window.innerWidth,
        libraryWidth: libraryWidthRef.current,
        currentlySqueezed: squeezedRef.current,
      })
      : squeezedRef.current;
    squeezedRef.current = squeezed;
    if (squeezed) {
      setSidebarState((previous) => previous.manualOverrideInNarrowCompose
        ? previous
        : { ...previous, manualOverrideInNarrowCompose: true });
    }
  }, [singlePane]);

  useEffect(() => {
    const prevCount = prevInspectorCountRef.current;
    prevInspectorCountRef.current = inspectorCount;
    if (singlePane || prevCount === inspectorCount) return;
    setSidebarState((previous) => applyInspectorCountSidebar(previous, {
      singlePane,
      mode: modeRef.current,
      prevCount,
      nextCount: inspectorCount,
      viewportWidth: typeof window !== "undefined" ? window.innerWidth : 1440,
    }));
  }, [inspectorCount, singlePane]);

  useEffect(() => {
    if (singlePane || typeof window === "undefined") return;
    const onResize = () => {
      const wasSqueezed = squeezedRef.current;
      const nowSqueezed = isComposeSidebarSqueezed({
        viewportWidth: window.innerWidth,
        libraryWidth: libraryWidthRef.current,
        currentlySqueezed: wasSqueezed,
      });
      squeezedRef.current = nowSqueezed;
      if (wasSqueezed === nowSqueezed) return;
      setSidebarState((previous) => applyViewportResizeSidebar(previous, {
        singlePane,
        mode: modeRef.current,
        hasCurrentScore: hasCurrentScoreRef.current,
        wasSqueezed,
        nowSqueezed,
      }));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [singlePane]);

  useLayoutEffect(() => {
    if (!singlePane) {
      setSidebarState((previous) => previous.compact ? { ...previous, compact: false } : previous);
    }
  }, [singlePane]);

  useEffect(() => { if (drawer !== "ai") setFretboardSolo(undefined); }, [drawer]);
  useEffect(() => { if (drawer !== "share") setShareInitialTab("export"); }, [drawer]);

  const applySwitchMode = useCallback((next: StudioMode) => {
    setDrawer((prev) => prev === "settings" ? "none" : prev);
    if (next !== "theory") setSongGroove(undefined);
    if (next === mode) return;
    if ((mode === "compose" || mode === "practice") && (next === "compose" || next === "practice")) {
      captureScrollAnchorRef.current();
    }
    setMode(next);
    if (next === "drill" || next === "theory") setDrawer((prev) => prev === "harmony" ? "none" : prev);
    clearNonErrorNotice();
    setMenu("none");
    setComposeTab("none");
    setPracticeScroll(false);
    setPracticeMixerOpen(false);
    // Resizing in another workspace updates the breakpoint without changing the compose sidebar.
    const squeezed = squeezedRef.current;
    const hasScore = hasCurrentScoreRef.current;
    setSidebarState((previous) => {
      const state = { ...previous, compact: false, wideOther: false };
      if (next !== "compose" || singlePane) return state;
      return hasScore
        ? applyScoreActivatedSidebar(state, { singlePane, mode: next, squeezed })
        : applyScoreClearedSidebar(state, { singlePane, mode: next });
    });
  }, [captureScrollAnchorRef, clearNonErrorNotice, mode, setPracticeMixerOpen, setPracticeScroll, setSongGroove, singlePane]);

  const switchMode = useCallback((next: StudioMode) => {
    if (next === mode) {
      setDrawer((prev) => prev === "settings" ? "none" : prev);
      return;
    }
    if (mode === "compose") {
      void flushLyricDraftRef.current().then((ok) => { if (ok) applySwitchMode(next); });
      return;
    }
    applySwitchMode(next);
  }, [applySwitchMode, flushLyricDraftRef, mode]);

  const closeSideDrawers = useCallback(() => {
    setDrawer((prev) => (prev === "settings" ? prev : "none"));
  }, []);

  const toggleDrawer = useCallback((target: Exclude<OverlayDrawer, "none">, shareTab: "export" | "import" | "lan" = "export") => {
    if (target === "harmony" && mode !== "compose" && mode !== "practice") return;
    if (target === "share") {
      if (drawer !== "share" && !checkPublishedScoreRef.current()) return;
      setShareInitialTab(shareTab);
    }
    setMenu("none");
    setPracticeMixerOpen(false);
    if (target !== "settings") closeCompanionInspectorsRef.current();
    setDrawer((prev) => prev === target ? "none" : target);
  }, [checkPublishedScoreRef, closeCompanionInspectorsRef, drawer, mode, setPracticeMixerOpen]);

  return {
    mode,
    setMode,
    switchMode,
    drawer,
    setDrawer,
    drawerBusy,
    setDrawerBusy,
    toggleDrawer,
    closeSideDrawers,
    paperTabDelete,
    setPaperTabDelete,
    shareInitialTab,
    setShareInitialTab,
    menu,
    setMenu,
    composeTab,
    setComposeTab,
    commandOpen,
    setCommandOpen,
    shortcutsOpen,
    setShortcutsOpen,
    transposeOpen,
    setTransposeOpen,
    addingChord,
    setAddingChord,
    editingPaletteChord,
    setEditingPaletteChord,
    arrangeCurrentSong,
    setArrangeCurrentSong,
    fretboardSolo,
    setFretboardSolo,
    inspectorHost,
    setInspectorHost,
    setInspectorCount,
    sidebarOpen,
    setSidebarOpen,
    setSidebarOpenManual,
    notifyScoreActivated,
    notifyScoreCleared,
    notifySidebarResizedByUser,
  };
}
