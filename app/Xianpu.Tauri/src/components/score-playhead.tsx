import { tabPreviewStatusCommand } from "@/api/score-commands";
import type { TabPreviewStatus } from "@/api/ipc-types";
import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { scorePageForTabPosition, tabPreviewBoxes, type ScoreLayout } from "@/score";
import { usePlaybackClock, type GuideVisit } from "@/session";
import { tabColumnOffset } from "@/tab";
import { usePerfCommit } from "@/components/perf-profiler";
import { scrollPlayheadElementToAnchor, type PlayheadScrollBounds } from "@/playhead-scroll";

const MANUAL_SCROLL_YIELD_MS = 2600;

function useManualScrollYield(active: boolean, elementRef: { current: HTMLElement | null }) {
  const pauseUntil = useRef(0);
  useEffect(() => {
    if (!active) {
      pauseUntil.current = 0;
      return;
    }
    const scroller = elementRef.current?.closest("main");
    if (!scroller) return;
    const yieldBriefly = () => {
      pauseUntil.current = performance.now() + MANUAL_SCROLL_YIELD_MS;
    };
    const onPointerDown = (event: globalThis.PointerEvent) => {
      // Yield when the user grabs the scrollbar or pans the sheet manually.
      if (event.target === scroller) yieldBriefly();
    };
    scroller.addEventListener("wheel", yieldBriefly, { passive: true });
    scroller.addEventListener("touchstart", yieldBriefly, { passive: true });
    scroller.addEventListener("pointerdown", onPointerDown, { passive: true });
    return () => {
      scroller.removeEventListener("wheel", yieldBriefly);
      scroller.removeEventListener("touchstart", yieldBriefly);
      scroller.removeEventListener("pointerdown", onPointerDown);
    };
  }, [active, elementRef]);
  return pauseUntil;
}

export type { TabPreviewStatus };

export function PaperTabPlayhead({
  generation,
  layout,
  page,
  section,
  active,
  paused = false,
  seekable = false,
  follow = true,
  showPage,
  onSeekBar,
  onPositionChange,
  onStatusChange,
  finished,
}: {
  layout: ScoreLayout;
  page?: number;
  section: number;
  active: boolean;
  generation?: number;
  paused?: boolean;
  seekable?: boolean;
  follow?: boolean;
  showPage: (page: number) => void;
  onSeekBar?: (bar: number) => Promise<{ bar: number; column: number } | void> | void;
  onPositionChange?: (position: { bar: number; column: number }) => void;
  onStatusChange?: (paused: boolean) => void;
  finished: () => void;
}) {
  const [position, setPosition] = useState<{ bar: number; column: number }>();
  const highlight = useRef<HTMLDivElement>(null);
  const lastRowKey = useRef<string | null>(null);
  const lastReportedPos = useRef<{ bar: number; column: number } | null>(null);
  const manualPauseUntil = useManualScrollYield(active && !paused && follow && position !== undefined, highlight);
  const boxes = useMemo(() => tabPreviewBoxes(layout, section, page), [layout, page, section]);

  useEffect(() => {
    if (!active) {
      setPosition(undefined);
      lastRowKey.current = null;
      lastReportedPos.current = null;
      return;
    }
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function poll() {
      try {
        const status = await tabPreviewStatusCommand(generation);
        if (disposed) return;
        if (status.kind === "finished") { finished(); return; }
        if (status.kind === "playing" || status.kind === "paused") {
          const changed = lastReportedPos.current?.bar !== status.bar || lastReportedPos.current?.column !== status.column;
          if (changed) {
            const next = { bar: status.bar, column: status.column };
            lastReportedPos.current = next;
            setPosition(next);
            onPositionChange?.(next);
          }
          if (status.kind === "paused" && !paused) onStatusChange?.(true);
          if (status.kind === "playing" && paused) onStatusChange?.(false);
          if (status.kind === "paused") return;
        } else if (status.kind === "countIn" && status.paused) {
          return;
        }
        if (!paused) timer = setTimeout(poll, status.kind === "countIn" ? 120 : 60);
      } catch {
        if (!disposed) finished();
      }
    }
    void poll();
    return () => { disposed = true; if (timer !== undefined) clearTimeout(timer); };
  }, [active, generation, finished, onPositionChange, onStatusChange, paused]);

  const box = active && position
    ? boxes.find((item) => item.bar === position.bar && item.first <= position.column && position.column < item.end)
    : undefined;
  useEffect(() => {
    if (!active || !position || box || page === undefined) return;
    const next = scorePageForTabPosition(layout, section, position.bar, position.column);
    if (next >= 0 && next !== page) showPage(next);
  }, [active, box, layout, page, position, section, showPage]);
  const rowKey = box ? `${page ?? "c"}:${Math.round(box.yPercent * 100)}` : null;
  useEffect(() => {
    if (!active || paused || !follow || !rowKey || !highlight.current) {
      if (!rowKey) lastRowKey.current = null;
      return;
    }
    if (rowKey === lastRowKey.current) return;
    lastRowKey.current = rowKey;
    if (performance.now() < manualPauseUntil.current) return;
    scrollPlayheadElementToAnchor(highlight.current);
  }, [active, follow, manualPauseUntil, paused, rowKey]);

  if (!seekable && (!box || !position)) return null;
  const cursor = box && position ? tabColumnOffset(box, position.column) * 100 / box.width : 0;
  return <div className="score-playhead">
    {seekable && boxes.map((item) => (
      <button
        key={`${section}:${item.bar}:${item.first}`}
        type="button"
        className="score-bar-hit"
        aria-label={active ? `跳转到第 ${item.bar + 1} 小节` : `从第 ${item.bar + 1} 小节开始试听`}
        title={active ? `点击跳转到第 ${item.bar + 1} 小节` : `点击从第 ${item.bar + 1} 小节开始试听`}
        style={{ left: `${item.xPercent}%`, top: `${item.yPercent}%`, width: `${item.widthPercent}%`, height: `${item.heightPercent}%` }}
        onClick={() => {
          void Promise.resolve(onSeekBar?.(item.bar)).then((nextPos) => {
            if (nextPos) setPosition(nextPos);
          });
        }}
      />
    ))}
    {box && position && (
      <div
        ref={highlight}
        className="score-tab-playing"
        data-paused={paused ? "true" : undefined}
        aria-hidden="true"
        style={{ left: `${box.xPercent}%`, top: `${box.yPercent}%`, width: `${box.widthPercent}%`, height: `${box.heightPercent}%` }}
      >
        <span className="score-cursor" style={{ left: `${cursor}%` }} />
      </div>
    )}
  </div>;
}

function visitAt(visits: GuideVisit[], seconds: number) {
  let low = 0;
  let high = visits.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (visits[middle].end <= seconds) low = middle + 1;
    else high = middle;
  }
  return visits[low] && visits[low].start <= seconds ? low : -1;
}

function resolveVisitColumn(visit: GuideVisit | undefined, seconds: number | null): number {
  if (!visit || seconds === null) return -1;
  const span = visit.columns.find(([start, end]) => seconds >= start && seconds < end);
  return span ? span[2] + (span[3] - span[2]) * (seconds - span[0]) / (span[1] - span[0]) : -1;
}

/**
 * Isolated 60 FPS leaf subscriber for the moving playhead hairline (B1/B4).
 * Keeps the parent ScorePlayhead bar hit grid from reconciling on every animation frame.
 */
function ScorePlayheadCursor({
  box,
  visit,
}: {
  box: ReturnType<typeof tabPreviewBoxes>[number];
  visit: GuideVisit;
}) {
  const seconds = usePlaybackClock((state) => state.seconds);
  const column = resolveVisitColumn(visit, seconds);
  if (column < box.first || column >= box.end) return null;
  const cursor = tabColumnOffset(box, column) * 100 / box.width;
  return <span className="score-cursor" aria-hidden="true" style={{ left: `${cursor}%` }} />;
}

export function ScorePlayhead({ layout, page, showPage, follow, tapMode, setTapMode }: {
  layout: ScoreLayout; page?: number; showPage: (page: number) => void; follow: boolean;
  tapMode: "off" | "pickA" | "pickB"; setTapMode: (mode: "off" | "pickA" | "pickB") => void;
}) {
  const guide = usePlaybackClock((state) => state.guide);
  const hasSeconds = usePlaybackClock((state) => state.seconds !== null);
  const index = usePlaybackClock((state) => (state.guide && state.seconds !== null ? visitAt(state.guide.visits, state.seconds) : -1));
  const boxes = useMemo(() => guide ? Array.from(new Set(guide.visits.map((visit) => visit.section))).flatMap((section) =>
    tabPreviewBoxes(layout, section, page).map((box) => ({ ...box, section })),
  ) : [], [guide, layout, page]);
  const activeBoxIndex = usePlaybackClock((state) => {
    if (!state.guide || state.seconds === null) return -1;
    const visitIdx = visitAt(state.guide.visits, state.seconds);
    const visit = state.guide.visits[visitIdx];
    const col = resolveVisitColumn(visit, state.seconds);
    if (!visit || col < 0) return -1;
    return boxes.findIndex((box) => box.section === visit.section && box.bar === visit.bar && box.first <= col && col < box.end);
  });
  usePerfCommit("ScorePlayhead");
  const anchor = useRef<{ visits: GuideVisit[]; index: number } | null>(null);
  const currentBar = useRef<HTMLButtonElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const lastRowKey = useRef<string | null>(null);
  const lastLoopKey = useRef<string | null>(null);
  const manualPauseUntil = useManualScrollYield(follow && !guide?.idle, layer);
  const gesture = useRef<{ pointer: number; visits: GuideVisit[]; first: number; last: number; x: number; y: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const [selection, setSelection] = useState<{ visits: GuideVisit[]; first: number; last: number } | null>(null);
  const dragging = selection !== null && selection.visits === guide?.visits;
  const active = guide?.visits[index];
  const visibleBox = activeBoxIndex >= 0 ? boxes[activeBoxIndex] : undefined;
  const nextPage = follow && !guide?.idle && !dragging && !visibleBox && page !== undefined && active
    ? scorePageForTabPosition(layout, active.section, active.bar, active.columns[0]?.[2] ?? 0) : -1;
  useEffect(() => {
    if (nextPage >= 0 && nextPage !== page) showPage(nextPage);
  }, [nextPage, page, showPage]);
  const activeRowKey = visibleBox ? `${page ?? "c"}:${Math.round(visibleBox.yPercent * 100)}` : null;
  const loopKey = guide?.loop ? `${guide.loop[0]}:${guide.loop[1]}` : null;
  const loopVerticalPercents = useMemo(() => {
    if (!guide?.loop || !boxes.length) return null;
    const [loopStart, loopEnd] = guide.loop;
    const ids = new Set(
      guide.visits
        .filter((visit) => visit.start < loopEnd && visit.end > loopStart)
        .map((visit) => `${visit.section}:${visit.bar}`),
    );
    let minTop = Infinity;
    let maxBottom = -Infinity;
    for (const box of boxes) {
      if (!ids.has(`${box.section}:${box.bar}`)) continue;
      minTop = Math.min(minTop, box.yPercent);
      maxBottom = Math.max(maxBottom, box.yPercent + box.heightPercent);
    }
    return minTop < maxBottom ? { minTop, maxBottom } : null;
  }, [boxes, guide]);
  useEffect(() => {
    if (!follow || guide?.idle || dragging || !activeRowKey || !currentBar.current) {
      if (!follow || guide?.idle) {
        lastRowKey.current = null;
        lastLoopKey.current = null;
      }
      return;
    }
    const loopChanged = loopKey !== lastLoopKey.current;
    if (activeRowKey === lastRowKey.current && !loopChanged) return;
    lastRowKey.current = activeRowKey;
    lastLoopKey.current = loopKey;
    if (!loopChanged && performance.now() < manualPauseUntil.current) return;
    let loopBounds: PlayheadScrollBounds | null = null;
    if (loopVerticalPercents && layer.current) {
      const scroller = layer.current.closest("main");
      if (scroller) {
        const scrollerRect = scroller.getBoundingClientRect();
        const layerRect = layer.current.getBoundingClientRect();
        const layerOriginTop = layerRect.top - scrollerRect.top + scroller.scrollTop;
        loopBounds = {
          top: layerOriginTop + (layerRect.height * loopVerticalPercents.minTop) / 100,
          bottom: layerOriginTop + (layerRect.height * loopVerticalPercents.maxBottom) / 100,
        };
      }
    }
    scrollPlayheadElementToAnchor(currentBar.current, loopChanged ? null : loopBounds);
  }, [follow, guide?.idle, dragging, activeRowKey, loopKey, loopVerticalPercents, manualPauseUntil]);
  useEffect(() => {
    gesture.current = null;
    setSelection(null);
  }, [guide, page]);

  const loopBars = useMemo(() => {
    const loop = guide?.loop;
    return new Set(loop && guide ? guide.visits
      .filter((visit) => visit.start < loop[1] && visit.end > loop[0]).map((visit) => `${visit.section}:${visit.bar}`) : []);
  }, [guide]);

  const selectedBars = useMemo(() => new Set(dragging && selection && guide
    ? guide.visits.slice(Math.min(selection.first, selection.last), Math.max(selection.first, selection.last) + 1)
      .map((visit) => `${visit.section}:${visit.bar}`)
    : []), [dragging, guide, selection]);

  if (!guide || !hasSeconds) return null;

  function nearestVisit(section: number, bar: number, reference: number) {
    if (!guide) return -1;
    return guide.visits.reduce((best, visit, candidate) =>
      visit.section === section && visit.bar === bar &&
      (best < 0 || Math.abs(candidate - reference) < Math.abs(best - reference)) ? candidate : best, -1);
  }

  function selectRange(first: number, last: number) {
    if (!guide) return;
    const range: [number, number] = [guide.visits[Math.min(first, last)].start, guide.visits[Math.max(first, last)].end];
    usePlaybackClock.setState({ guideAction: { kind: "loop", range } });
  }

  function choose(section: number, bar: number, extend: boolean) {
    if (!guide) return;
    const savedAnchor = anchor.current?.visits === guide.visits ? anchor.current.index : index;
    const first = (extend || tapMode === "pickB") ? savedAnchor : -1;
    const nearest = nearestVisit(section, bar, first >= 0 ? first : Math.max(0, index));
    if (nearest < 0) return;
    if (tapMode === "pickA" || (tapMode === "pickB" && anchor.current?.visits !== guide.visits)) {
      anchor.current = { visits: guide.visits, index: nearest };
      setTapMode("pickB");
    } else if (tapMode === "pickB" && first >= 0) {
      selectRange(first, nearest);
      setTapMode("off");
    } else if (extend && first >= 0) selectRange(first, nearest);
    else {
      anchor.current = { visits: guide.visits, index: nearest };
      usePlaybackClock.setState({ guideAction: { kind: "seek", seconds: guide.visits[nearest].start } });
    }
  }

  function startDrag(event: PointerEvent<HTMLButtonElement>, section: number, bar: number) {
    suppressClick.current = false;
    if (!guide || tapMode !== "off" || event.button !== 0 || event.shiftKey || event.pointerType !== "mouse") return;
    const first = nearestVisit(section, bar, Math.max(0, index));
    if (first < 0) return;
    gesture.current = { pointer: event.pointerId, visits: guide.visits, first, last: first, x: event.clientX, y: event.clientY, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function trackDrag(event: PointerEvent<HTMLButtonElement>) {
    const drag = gesture.current;
    if (!drag || drag.pointer !== event.pointerId || drag.visits !== guide?.visits) return;
    if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return;
    drag.moved = true;
    const hit = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLButtonElement>(".score-bar-hit");
    if (hit && layer.current?.contains(hit)) {
      const last = nearestVisit(Number(hit.dataset.section), Number(hit.dataset.bar), drag.last);
      if (last >= 0) drag.last = last;
    }
    const { visits, first, last } = drag;
    setSelection((previous) => previous?.visits === visits && previous.first === first && previous.last === last
      ? previous : { visits, first, last });
  }

  function endDrag(event: PointerEvent<HTMLButtonElement>, commit: boolean) {
    const drag = gesture.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    if (commit) trackDrag(event);
    gesture.current = null;
    setSelection(null);
    if (!drag.moved) return;
    suppressClick.current = true;
    if (commit && drag.visits === guide?.visits) selectRange(drag.first, drag.last);
  }

  return <div ref={layer} className="score-playhead">
    {boxes.map((box) => {
      const visible = visibleBox === box;
      const id = `${box.section}:${box.bar}`;
      return <button key={`${id}:${box.first}`} ref={visible ? currentBar : null} type="button" className="score-bar-hit"
        data-section={box.section} data-bar={box.bar}
        data-loop={loopBars.has(id) || undefined} data-range-preview={selectedBars.has(id) || (tapMode === "pickB" && anchor.current?.visits === guide.visits
          && guide.visits[anchor.current.index]?.section === box.section && guide.visits[anchor.current.index]?.bar === box.bar) || undefined}
        aria-current={visible ? "step" : undefined}
        aria-label={`${tapMode === "pickA" ? "将 A 设在" : tapMode === "pickB" ? "将 B 设在" : "定位到"}谱段 ${box.section + 1} 的第 ${box.bar + 1} 小节`}
        title={tapMode === "off" ? "点击定位，拖选或 Shift + 点击设置循环" : undefined}
        onPointerDown={(event) => startDrag(event, box.section, box.bar)} onPointerMove={trackDrag}
        onPointerUp={(event) => endDrag(event, true)} onPointerCancel={(event) => endDrag(event, false)}
        onLostPointerCapture={(event) => endDrag(event, false)}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !gesture.current) return;
          event.stopPropagation();
          suppressClick.current = true;
          gesture.current = null;
          setSelection(null);
        }}
        onClick={(event) => {
          if (suppressClick.current && event.detail > 0) { suppressClick.current = false; return; }
          choose(box.section, box.bar, event.shiftKey);
        }}
        style={{ left: `${box.xPercent}%`, top: `${box.yPercent}%`, width: `${box.widthPercent}%`, height: `${box.heightPercent}%` }}>
        {visible && active && <ScorePlayheadCursor box={box} visit={active} />}
      </button>;
    })}
  </div>;
}
