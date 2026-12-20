import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  drawScore,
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
  const [a4, setA4] = useState(false);
  const [page, setPage] = useState(0);
  const [zoom, setZoom] = useState(100);
  const [composeZoom, setComposeZoom] = useState<number>();
  const [fitZoom, setFitZoom] = useState(100);

  const canvas = useRef<HTMLCanvasElement>(null);
  const paperViewport = useRef<HTMLDivElement>(null);
  const scoreScroll = useRef<HTMLElement>(null);

  const wheelAnchor = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const minComposeZoom = compactAndroid ? 25 : 50;
  const activeZoom = mode === "compose" ? composeZoom ?? fitZoom : zoom;
  const paged = !!layout && (a4 || !layout.fitsPng);
  const pageIndex = layout ? Math.min(page, layout.pages.length - 1) : 0;

  const adjustZoom = useCallback((step: number) => {
    if (mode === "compose") {
      setComposeZoom((manual) => Math.max(minComposeZoom, Math.min(200, Math.round(((manual ?? fitZoom) + step) / 5) * 5)));
    } else {
      setZoom((value) => Math.max(70, Math.min(150, value + step)));
    }
  }, [mode, fitZoom, minComposeZoom]);

  const resetZoom = useCallback(() => {
    if (mode === "compose") setComposeZoom(undefined);
    else setZoom(100);
  }, [mode]);

  const turnScorePage = useCallback((nextPage: number) => {
    setPage(nextPage);
    if (scoreScroll.current) scoreScroll.current.scrollTop = 0;
  }, []);

  useLayoutEffect(() => {
    const viewport = paperViewport.current;
    if (!hasScore || mode !== "compose" || !viewport) return;
    const measure = () => {
      if (compactAndroid && !viewport.clientWidth) return;
      const available = compactAndroid ? viewport.clientWidth - 2 : Math.max(360, viewport.clientWidth - 24);
      const fraction = available * 100 / scorePaperWidth;
      setFitZoom(Math.max(minComposeZoom, Math.min(140, compactAndroid ? Math.floor(fraction) : Math.round(fraction))));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [compactAndroid, hasScore, minComposeZoom, mode]);

  useEffect(() => {
    const viewport = paperViewport.current;
    if (!hasScore || (mode !== "compose" && mode !== "practice") || !viewport) return;
    const onWheel = (event: WheelEvent) => {
      if ((!event.ctrlKey && !event.metaKey) || event.defaultPrevented || !event.deltaY || event.altKey || event.shiftKey ||
        Math.abs(event.deltaX) > Math.abs(event.deltaY) ||
        (event.target instanceof Element && event.target.closest("input,textarea,select,[contenteditable],[role=slider]"))) return;
      event.preventDefault();
      const limit = event.deltaY < 0 ? (mode === "compose" ? 200 : 150) : (mode === "compose" ? minComposeZoom : 70);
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
    if (!scoreId || mode !== "compose") return;
    if (scoreScroll.current) scoreScroll.current.scrollTop = 0;
    if (paperViewport.current) paperViewport.current.scrollLeft = 0;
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
    drawScore(canvas.current, layout, paged ? pageIndex : undefined, undefined, scorePaletteForTheme(isDark));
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
    minComposeZoom,
    activeZoom,
    paged,
    pageIndex,
    canvas,
    paperViewport,
    scoreScroll,
    adjustZoom,
    resetZoom,
    turnScorePage,
  };
}
