import { useCallback, useEffect, useLayoutEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { ComposeTab, OverlayDrawer, StudioMode } from "@/api/studio-types";
import type { CustomPaletteChord } from "@/chord-diagram";
import type { FretboardSoloContext } from "@/components/theory-studio";
import { isLibraryOpenInLayout, librarySlotForLayout, type LibraryLayoutPreferences } from "@/platform/library-layout";

export interface UseWorkspaceNavigationOptions {
  singlePane: boolean;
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
  const autoCollapsedSidebarRef = useRef(false);
  const prevInspectorCountRef = useRef(0);
  const [libraryPreferences, setLibraryPreferences] = useState<LibraryLayoutPreferences>({
    compact: false,
    wideCompose: true,
    wideOther: false,
  });

  const librarySlot = librarySlotForLayout(singlePane, mode);
  const sidebarOpen = isLibraryOpenInLayout(libraryPreferences, singlePane, mode);

  const setSidebarOpen = useCallback((value: boolean | ((previous: boolean) => boolean)) => {
    setLibraryPreferences((previous) => ({
      ...previous,
      [librarySlot]: typeof value === "function" ? value(previous[librarySlot]) : value,
    }));
  }, [librarySlot]);

  const setSidebarOpenManual = useCallback((value: boolean | ((previous: boolean) => boolean)) => {
    autoCollapsedSidebarRef.current = false;
    setSidebarOpen(value);
  }, [setSidebarOpen]);

  useEffect(() => {
    const prev = prevInspectorCountRef.current;
    prevInspectorCountRef.current = inspectorCount;
    if (singlePane) return;
    if (prev === 0 && inspectorCount > 0) {
      if (sidebarOpen && window.innerWidth < 1440) {
        autoCollapsedSidebarRef.current = true;
        setSidebarOpen(false);
      }
    } else if (prev > 0 && inspectorCount === 0 && autoCollapsedSidebarRef.current) {
      autoCollapsedSidebarRef.current = false;
      setSidebarOpen(true);
    }
  }, [inspectorCount, setSidebarOpen, sidebarOpen, singlePane]);

  useLayoutEffect(() => {
    if (!singlePane) {
      setLibraryPreferences((previous) => previous.compact ? { ...previous, compact: false } : previous);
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
    setLibraryPreferences((previous) => ({ ...previous, compact: false, wideOther: false }));
  }, [captureScrollAnchorRef, clearNonErrorNotice, mode, setPracticeMixerOpen, setPracticeScroll, setSongGroove]);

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
    if (target !== "settings") closeCompanionInspectorsRef.current();
    setDrawer((prev) => prev === target ? "none" : target);
  }, [checkPublishedScoreRef, closeCompanionInspectorsRef, drawer, mode]);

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
  };
}
