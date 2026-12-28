export type LibraryLayoutPreferences = {
  compact: boolean;
  wideCompose: boolean;
  wideOther: boolean;
};

export type DesktopSidebarState = LibraryLayoutPreferences & {
  /** Temporary auto-collapse while a desktop Right Inspector is open on < 1440px. */
  collapsedByInspector: boolean;
  /** Temporary auto-collapse after a score is activated in a squeezed narrow Compose window. */
  collapsedByNarrowCompose: boolean;
  /** User explicitly reopened the sidebar while Compose was squeezed; honor until returning wide. */
  manualOverrideInNarrowCompose: boolean;
};

/**
 * Breakpoint rationale (UI-08):
 * Standard score paper is 840 CSS px wide. With the nav rail (56/68px),
 * sidebar (default 244px), and stage margins (~60px), keeping >= 600px for the
 * paper canvas keeps fit-zoom >= ~71% (whereas 800x600 with sidebar open drops
 * to ~437px / 52% vs ~680px / 81% collapsed). A 64px hysteresis band prevents
 * open/close flutter around the boundary.
 */
export const COMPOSE_SIDEBAR_SQUEEZE_ENTER_PX = 600;
export const COMPOSE_SIDEBAR_SQUEEZE_EXIT_PX = 664;
export const COMPOSE_STAGE_CHROME_PX = 60;

export function createInitialDesktopSidebarState(): DesktopSidebarState {
  return {
    compact: false,
    wideCompose: true,
    wideOther: false,
    collapsedByInspector: false,
    collapsedByNarrowCompose: false,
    manualOverrideInNarrowCompose: false,
  };
}

// A wide sidebar preference is never a request to show the full-pane Android library.
export function librarySlotForLayout(singlePane: boolean, mode: string): keyof LibraryLayoutPreferences {
  return singlePane ? "compact" : mode === "compose" ? "wideCompose" : "wideOther";
}

export function isLibraryOpenInLayout(preferences: LibraryLayoutPreferences, singlePane: boolean, mode: string): boolean {
  return preferences[librarySlotForLayout(singlePane, mode)];
}

export function composeAvailableCanvasWidth(viewportWidth: number, libraryWidth: number): number {
  const navRail = viewportWidth <= 1200 ? 56 : 68;
  return viewportWidth - navRail - libraryWidth - COMPOSE_STAGE_CHROME_PX;
}

export function isComposeSidebarSqueezed({
  viewportWidth,
  libraryWidth,
  currentlySqueezed,
}: {
  viewportWidth: number;
  libraryWidth: number;
  currentlySqueezed: boolean;
}): boolean {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return false;
  const available = composeAvailableCanvasWidth(viewportWidth, libraryWidth);
  return currentlySqueezed
    ? available < COMPOSE_SIDEBAR_SQUEEZE_EXIT_PX
    : available < COMPOSE_SIDEBAR_SQUEEZE_ENTER_PX;
}

export function isEffectiveSidebarOpen(
  state: DesktopSidebarState,
  singlePane: boolean,
  mode: string,
): boolean {
  if (singlePane) return state.compact;
  if (mode === "compose") {
    return state.wideCompose && !state.collapsedByInspector && !state.collapsedByNarrowCompose;
  }
  return state.wideOther && !state.collapsedByInspector;
}

export function applyManualSidebarToggle(
  state: DesktopSidebarState,
  {
    singlePane,
    mode,
    nextOpen,
    squeezed,
  }: {
    singlePane: boolean;
    mode: string;
    nextOpen: boolean;
    squeezed: boolean;
  },
): DesktopSidebarState {
  if (singlePane) {
    return state.compact === nextOpen ? state : { ...state, compact: nextOpen };
  }
  if (mode !== "compose") {
    return {
      ...state,
      wideOther: nextOpen,
      collapsedByInspector: false,
    };
  }
  if (nextOpen) {
    return {
      ...state,
      wideCompose: true,
      collapsedByInspector: false,
      collapsedByNarrowCompose: false,
      manualOverrideInNarrowCompose: squeezed ? true : state.manualOverrideInNarrowCompose,
    };
  }
  return {
    ...state,
    wideCompose: false,
    collapsedByInspector: false,
    collapsedByNarrowCompose: false,
    manualOverrideInNarrowCompose: false,
  };
}

export function applyScoreActivatedSidebar(
  state: DesktopSidebarState,
  {
    singlePane,
    mode,
    squeezed,
  }: {
    singlePane: boolean;
    mode: string;
    squeezed: boolean;
  },
): DesktopSidebarState {
  if (singlePane || mode !== "compose" || !squeezed) return state;
  if (!state.wideCompose || state.manualOverrideInNarrowCompose || state.collapsedByNarrowCompose) {
    return state;
  }
  return {
    ...state,
    collapsedByNarrowCompose: true,
  };
}

export function applyScoreClearedSidebar(
  state: DesktopSidebarState,
  {
    singlePane,
    mode,
  }: {
    singlePane: boolean;
    mode: string;
  },
): DesktopSidebarState {
  if (singlePane || mode !== "compose" || !state.collapsedByNarrowCompose) return state;
  return {
    ...state,
    collapsedByNarrowCompose: false,
  };
}

export function applyInspectorCountSidebar(
  state: DesktopSidebarState,
  {
    singlePane,
    mode,
    prevCount,
    nextCount,
    viewportWidth,
  }: {
    singlePane: boolean;
    mode: string;
    prevCount: number;
    nextCount: number;
    viewportWidth: number;
  },
): DesktopSidebarState {
  if (singlePane) return state;
  if (prevCount === 0 && nextCount > 0) {
    if (viewportWidth < 1440 && isEffectiveSidebarOpen(state, false, mode)) {
      return { ...state, collapsedByInspector: true };
    }
    return state;
  }
  if (prevCount > 0 && nextCount === 0 && state.collapsedByInspector) {
    return { ...state, collapsedByInspector: false };
  }
  return state;
}

export function applyViewportResizeSidebar(
  state: DesktopSidebarState,
  {
    singlePane,
    mode,
    hasCurrentScore,
    wasSqueezed,
    nowSqueezed,
  }: {
    singlePane: boolean;
    mode: string;
    hasCurrentScore: boolean;
    wasSqueezed: boolean;
    nowSqueezed: boolean;
  },
): DesktopSidebarState {
  if (singlePane) return state;
  if (!nowSqueezed) {
    if (!state.collapsedByNarrowCompose && !state.manualOverrideInNarrowCompose) return state;
    return {
      ...state,
      collapsedByNarrowCompose: false,
      manualOverrideInNarrowCompose: false,
    };
  }
  if (
    nowSqueezed
    && !wasSqueezed
    && mode === "compose"
    && hasCurrentScore
    && state.wideCompose
    && !state.manualOverrideInNarrowCompose
    && !state.collapsedByNarrowCompose
  ) {
    return {
      ...state,
      collapsedByNarrowCompose: true,
    };
  }
  return state;
}
