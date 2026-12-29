import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  drawScoreIncremental,
  hitTestScore,
  scorePageForLine,
  scorePageForTabPosition,
  scorePaperWidth,
  tabPreviewBoxes,
  type ScoreLayout,
} from "@/score";
import { scorePaletteForTheme } from "@/score-palette";
import { useDarkTheme } from "@/theme";
import type { Message } from "@/session";
import type { StudioMode } from "@/api/studio-types";

export interface UseScoreViewportOptions {
  mode: StudioMode;
  scoreId?: string;
  compactAndroid?: boolean;
  hasScore: boolean;
  layout?: ScoreLayout;
  a4?: boolean;
  setA4?: (value: boolean | ((previous: boolean) => boolean)) => void;
  onViewportWidthChange?: (width: number) => void;
  tabTarget: number | null;
  revealLine?: number;
  clearRevealLine: () => void;
  revealTab?: number;
  clearRevealTab: () => void;
  practiceScroll: boolean;
  setPracticeScroll: (active: boolean) => void;
  practiceScrollSpeed: number;
  message: Message;
}

export function useScoreViewport({
  mode,
  compactAndroid = false,
  scoreId,
  hasScore,
  layout,
  a4: controlledA4,
  setA4: controlledSetA4,
  onViewportWidthChange,
  tabTarget,
  revealLine,
  clearRevealLine,
  revealTab,
  clearRevealTab,
  practiceScroll,
  setPracticeScroll,
  practiceScrollSpeed,
  message,
}: UseScoreViewportOptions) {
  const [internalA4, setInternalA4] = useState(false);
  const a4 = controlledA4 ?? internalA4;
  const setA4 = controlledSetA4 ?? setInternalA4;
  const [page, setPage] = useState(0);
  const [practiceZoom, setPracticeZoom] = useState<number>();
  const [composeZoom, setComposeZoom] = useState<number>();
  const [fitZoom, setFitZoom] = useState(100);
  const layoutPaperWidth = layout?.paperWidth ?? scorePaperWidth;

  const canvas = useRef<HTMLCanvasElement>(null);
  const paperViewport = useRef<HTMLDivElement>(null);
  const scoreScroll = useRef<HTMLElement>(null);

  const wheelAnchor = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const modeAnchor = useRef<{ scoreId: string; fraction: number } | null>(null);
  const lastScoreId = useRef<string | undefined>(undefined);
  const lastDrawRef = useRef<{ canvas: HTMLCanvasElement; layout: ScoreLayout; page: number | undefined; isDark: boolean } | null>(null);
  const minComposeZoom = compactAndroid ? 25 : 50;
  const maxZoom = 240;
  const maxFitZoom = compactAndroid ? 140 : 128;
  const activeZoom = mode === "compose" ? composeZoom ?? fitZoom : practiceZoom ?? fitZoom;
  const paged = !!layout && !layout.isReflow && (a4 || !layout.fitsPng);
  const pageIndex = layout ? Math.min(page, layout.pages.length - 1) : 0;

  const captureScrollAnchor = useCallback(() => {
    const scroller = scoreScroll.current;
    const sheet = canvas.current;
    if (!scoreId || !scroller || !sheet) return;
    if (scroller.scrollTop <= 8) {
      modeAnchor.current = { scoreId, fraction: 0 };
      return;
    }
    const sheetRect = sheet.getBoundingClientRect();
    const scrollerRect = scroller.getBoundingClientRect();
    if (sheetRect.height <= 0) return;
    const fraction = Math.max(0, Math.min(1, (scrollerRect.top - sheetRect.top) / sheetRect.height));
    modeAnchor.current = { scoreId, fraction };
  }, [scoreId]);

  const adjustZoom = useCallback((step: number) => {
    if (mode === "compose") {
      setComposeZoom((manual) => Math.max(minComposeZoom, Math.min(maxZoom, Math.round(((manual ?? fitZoom) + step) / 5) * 5)));
    } else {
      setPracticeZoom((manual) => Math.max(minComposeZoom, Math.min(maxZoom, Math.round(((manual ?? fitZoom) + step) / 5) * 5)));
    }
  }, [mode, fitZoom, minComposeZoom]);

  const resetZoom = useCallback(() => {
    if (mode === "compose") setComposeZoom(undefined);
    else setPracticeZoom(undefined);
  }, [mode]);

  const turnScorePage = useCallback((nextPage: number) => {
    setPage(nextPage);
    if (scoreScroll.current) scoreScroll.current.scrollTop = 0;
  }, []);

  useLayoutEffect(() => {
    const viewport = paperViewport.current;
    if (!hasScore || (mode !== "compose" && mode !== "practice") || !viewport) return;
    const measure = () => {
      if (compactAndroid && !viewport.clientWidth) return;
      if (viewport.clientWidth > 0) onViewportWidthChange?.(viewport.clientWidth);
      const available = compactAndroid || layout?.isReflow ? Math.max(300, viewport.clientWidth - 2) : Math.max(360, viewport.clientWidth - 24);
      const fraction = available * 100 / layoutPaperWidth;
      const maxFit = layout?.isReflow ? 100 : maxFitZoom;
      setFitZoom(Math.max(minComposeZoom, Math.min(maxFit, Math.floor(fraction))));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [compactAndroid, hasScore, layout?.isReflow, layoutPaperWidth, minComposeZoom, mode, onViewportWidthChange]);

  useEffect(() => {
    const viewport = paperViewport.current;
    if (!hasScore || (mode !== "compose" && mode !== "practice") || !viewport) return;
    const onWheel = (event: WheelEvent) => {
      if ((!event.ctrlKey && !event.metaKey) || event.defaultPrevented || !event.deltaY || event.altKey || event.shiftKey ||
        Math.abs(event.deltaX) > Math.abs(event.deltaY) ||
        (event.target instanceof Element && event.target.closest("input,textarea,select,[contenteditable],[role=slider]"))) return;
      event.preventDefault();
      const limit = event.deltaY < 0 ? maxZoom : minComposeZoom;
      if (activeZoom === limit) return;
      const rect = canvas.current?.getBoundingClientRect();
      if (rect?.width && rect.height) {
        wheelAnchor.current = {
          x: (event.clientX - rect.left) / rect.width,
          y: (event.clientY - rect.top) / rect.height,
          left: event.clientX, top: event.clientY,
        };
      }
      adjustZoom(event.deltaY < 0 ? 10 : -10);
    };
    viewport.addEventListener("wheel", onWheel, { passive: false });
    return () => viewport.removeEventListener("wheel", onWheel);
  }, [activeZoom, adjustZoom, hasScore, minComposeZoom, mode]);

  // Keep the passage under the pointer stationary, even on long sheets.
  useLayoutEffect(() => {
    const anchor = wheelAnchor.current;
    wheelAnchor.current = null;
    const rect = canvas.current?.getBoundingClientRect();
    if (!anchor || !rect || !paperViewport.current || !scoreScroll.current) return;
    paperViewport.current.scrollLeft += rect.left + rect.width * anchor.x - anchor.left;
    scoreScroll.current.scrollTop += rect.top + rect.height * anchor.y - anchor.top;
  }, [activeZoom, mode, scoreId]);

  useLayoutEffect(() => {
    if (!scoreId) {
      lastScoreId.current = undefined;
      modeAnchor.current = null;
      return;
    }
    const scoreChanged = lastScoreId.current !== scoreId;
    lastScoreId.current = scoreId;
    if (scoreChanged) {
      modeAnchor.current = null;
      if (scoreScroll.current) scoreScroll.current.scrollTop = 0;
      if (paperViewport.current) paperViewport.current.scrollLeft = 0;
      return;
    }
    if (mode !== "compose" && mode !== "practice") return;
    const anchor = modeAnchor.current;
    modeAnchor.current = null;
    if (!anchor || anchor.scoreId !== scoreId || !scoreScroll.current || !canvas.current) return;
    if (anchor.fraction <= 0) {
      scoreScroll.current.scrollTop = 0;
      return;
    }
    const sheetRect = canvas.current.getBoundingClientRect();
    const scrollerRect = scoreScroll.current.getBoundingClientRect();
    if (sheetRect.height > 0) {
      scoreScroll.current.scrollTop += sheetRect.top + sheetRect.height * anchor.fraction - scrollerRect.top;
    }
  }, [scoreId, mode]);

  useEffect(() => {
    const viewport = paperViewport.current;
    const scroll = scoreScroll.current;
    if (!hasScore || (mode !== "compose" && mode !== "practice") || !viewport || !scroll) return;
    let pan: { pointer: number; buttons: number; x: number; y: number; left: number; top: number } | undefined;
    const start = (event: PointerEvent) => {
      if (event.pointerType !== "mouse" || (event.button !== 0 && event.button !== 1) || pan || !(event.target instanceof Element) ||
        !event.target.closest(".score-preview") || event.target.closest("input, textarea, select, [contenteditable]")) return;
      if (event.button === 0) {
        if (event.target !== canvas.current || !layout) return;
        const bounds = canvas.current.getBoundingClientRect();
        if (!bounds.width || !bounds.height || hitTestScore(layout,
          (event.clientY - bounds.top) / bounds.height, paged ? pageIndex : undefined,
          (event.clientX - bounds.left) / bounds.width)) return;
      } else {
        event.preventDefault();
        viewport.setPointerCapture(event.pointerId);
        viewport.dataset.panning = "true";
      }
      pan = {
        pointer: event.pointerId,
        buttons: event.button === 1 ? 4 : 1,
        x: event.clientX,
        y: event.clientY,
        left: viewport.scrollLeft,
        top: scroll.scrollTop,
      };
    };
    const end = (event?: PointerEvent) => {
      if (!pan || (event && pan.pointer !== event.pointerId)) return;
      const { pointer } = pan;
      pan = undefined;
      delete viewport.dataset.panning;
      if (viewport.hasPointerCapture(pointer)) viewport.releasePointerCapture(pointer);
    };
    const move = (event: PointerEvent) => {
      if (!pan || pan.pointer !== event.pointerId) return;
      if (!(event.buttons & pan.buttons)) { end(event); return; }
      const dx = event.clientX - pan.x;
      const dy = event.clientY - pan.y;
      if (!viewport.hasPointerCapture(event.pointerId)) {
        if (Math.hypot(dx, dy) < 4) return;
        viewport.setPointerCapture(event.pointerId);
        viewport.dataset.panning = "true";
      }
      viewport.scrollLeft = pan.left - dx;
      scroll.scrollTop = pan.top - dy;
    };
    function clearUncapturedPan(event: PointerEvent) {
      if (!viewport?.hasPointerCapture(event.pointerId)) end(event);
    }
    viewport.addEventListener("pointerdown", start);
    viewport.addEventListener("pointermove", move);
    viewport.addEventListener("pointerup", end);
    viewport.addEventListener("pointercancel", end);
    viewport.addEventListener("pointerleave", clearUncapturedPan);
    viewport.addEventListener("lostpointercapture", end);
    return () => {
      end();
      viewport.removeEventListener("pointerdown", start);
      viewport.removeEventListener("pointermove", move);
      viewport.removeEventListener("pointerup", end);
      viewport.removeEventListener("pointercancel", end);
      viewport.removeEventListener("pointerleave", clearUncapturedPan);
      viewport.removeEventListener("lostpointercapture", end);
    };
  }, [hasScore, layout, mode, pageIndex, paged]);

  useLayoutEffect(() => {
    if (revealLine === undefined || !layout) return;
    const nextPage = scorePageForLine(layout, revealLine);
    if (paged && nextPage >= 0) setPage(nextPage);
    clearRevealLine();
  }, [clearRevealLine, layout, paged, revealLine]);

  const isDark = useDarkTheme();

  useLayoutEffect(() => {
    if (!layout || !canvas.current || (mode !== "compose" && mode !== "practice")) return;
    const targetPage = paged ? pageIndex : undefined;
    const prev = lastDrawRef.current;
    if (prev && prev.canvas === canvas.current && prev.layout === layout && prev.page === targetPage && prev.isDark === isDark) {
      return;
    }
    drawScoreIncremental(canvas.current, layout, prev && prev.canvas === canvas.current ? prev : null, targetPage, undefined, scorePaletteForTheme(isDark), isDark);
    lastDrawRef.current = { canvas: canvas.current, layout, page: targetPage, isDark };
  }, [layout, paged, pageIndex, mode, isDark]);

  useLayoutEffect(() => {
    if (revealTab === undefined || tabTarget !== null || !layout || !canvas.current || !scoreScroll.current || mode !== "compose") return;
    if (paged) {
      const targetPage = scorePageForTabPosition(layout, revealTab, 0, 0);
      if (targetPage >= 0 && targetPage !== pageIndex) {
        setPage(targetPage);
        return;
      }
    }
    const box = tabPreviewBoxes(layout, revealTab, paged ? pageIndex : undefined)[0];
    if (box) {
      const paper = canvas.current.getBoundingClientRect();
      const scroller = scoreScroll.current;
      scroller.scrollTop += paper.top + paper.height * box.yPercent / 100 - scroller.getBoundingClientRect().top - 16;
    }
    clearRevealTab();
  }, [clearRevealTab, layout, mode, pageIndex, paged, revealTab, tabTarget]);

  useEffect(() => {
    const paper = scoreScroll.current;
    if (mode !== "practice" || !practiceScroll || !scoreId || !paper) return;
    let frame = 0;
    let last = 0;
    let position = paper.scrollTop;
    const tick = (now: number) => {
      if (last && now - last < 500) {
        if (Math.abs(position - paper.scrollTop) > 2) position = paper.scrollTop;
        position += practiceScrollSpeed * (now - last) / 1000;
        const max = Math.max(0, paper.scrollHeight - paper.clientHeight);
        if (position >= max) {
          paper.scrollTop = max;
          setPracticeScroll(false);
          message("已滚动至当前谱面末尾，自动滚屏已停止。");
          return;
        }
        paper.scrollTop = position;
      }
      last = now;
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [mode, practiceScroll, practiceScrollSpeed, scoreId, message, setPracticeScroll]);

  return {
    a4,
    setA4,
    page,
    setPage,
    composeZoom,
    practiceZoom,
    minComposeZoom,
    maxZoom,
    activeZoom,
    paged,
    pageIndex,
    canvas,
    paperViewport,
    scoreScroll,
    adjustZoom,
    resetZoom,
    turnScorePage,
    captureScrollAnchor,
  };
}
