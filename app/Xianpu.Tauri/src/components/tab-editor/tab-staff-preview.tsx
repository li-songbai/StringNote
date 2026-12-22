import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type RefObject } from "react";
import { scorePaletteForTheme } from "@/score-palette";
import { hitTabStaff, layoutTabRows, tabColumnOffset, tabColumns, type TabSection } from "@/tab";
import { useDarkTheme } from "@/theme";

export function TabStaffPreview({
  staffPreview,
  track,
  selectedSection,
  selectedBar,
  selectedColumn,
  stringIndex,
  showStems,
  previewing,
  playheadBar,
  highlightedColumn,
  shownBlock,
  loopBars,
  busy,
  onHitCell,
}: {
  staffPreview: RefObject<HTMLDivElement | null>;
  track: TabSection;
  selectedSection: number;
  selectedBar: number;
  selectedColumn: number;
  stringIndex: number;
  showStems: boolean;
  previewing: boolean;
  playheadBar?: number;
  highlightedColumn: number;
  shownBlock?: [number, number] | false;
  loopBars?: [number, number];
  busy: boolean;
  onHitCell: (hit: { bar: number; column: number; string: number }, event: MouseEvent<HTMLCanvasElement>) => void;
}) {
  const staffCanvases = useRef(new Map<number, HTMLCanvasElement>());
  const [staffSize, setStaffSize] = useState({ width: 0, scale: 1 });

  useLayoutEffect(() => {
    const viewport = staffPreview.current;
    if (!viewport) return;
    const measure = () => {
      const width = Math.floor(viewport.clientWidth);
      const scale = Math.min(3, window.devicePixelRatio || 1);
      setStaffSize((previous) => previous.width === width && previous.scale === scale ? previous : { width, scale });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    window.addEventListener("resize", measure);
    return () => { observer.disconnect(); window.removeEventListener("resize", measure); };
  }, [staffPreview]);

  const staffWidth = staffSize.width;
  const staffRows = useMemo(() => staffWidth >= 100
    ? layoutTabRows({ ...track, ShowRhythmStems: showStems }, 10, staffWidth - 20, true, staffWidth >= 1000 ? 3 : staffWidth >= 525 ? 2 : 1)
    : [], [track, showStems, staffWidth]);

  const activeStaffBar = previewing ? playheadBar : selectedBar;
  const activeStaffColumn = previewing ? highlightedColumn : selectedColumn;
  const activeStaffRow = staffRows.findIndex((row) => row.boxes.some((box) =>
    box.bar === activeStaffBar && activeStaffColumn >= box.first && activeStaffColumn < box.end));
  const isDark = useDarkTheme();

  useLayoutEffect(() => {
    const palette = scorePaletteForTheme(isDark);
    staffRows.forEach((row, index) => {
      const canvas = staffCanvases.current.get(index);
      const context = canvas?.getContext("2d");
      if (!canvas || !context) return;
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.setTransform(canvas.width / staffWidth, 0, 0, canvas.height / row.height, 0, 0);
      row.draw(context, 0, palette);
    });
  }, [staffRows, staffWidth, staffSize.scale, isDark]);

  useEffect(() => {
    const viewport = staffPreview.current;
    const row = staffCanvases.current.get(activeStaffRow);
    if (!viewport || !row) return;
    const bounds = viewport.getBoundingClientRect();
    const staffBounds = row.getBoundingClientRect();
    if (staffBounds.top < bounds.top) viewport.scrollTop += staffBounds.top - bounds.top;
    else if (staffBounds.bottom > bounds.bottom) viewport.scrollTop += staffBounds.bottom - bounds.bottom;
  }, [activeStaffRow, selectedSection, staffWidth, staffPreview]);

  function selectStaffCell(event: MouseEvent<HTMLCanvasElement>, rowIndex: number) {
    if (busy) return false;
    const row = staffRows[rowIndex];
    if (!row) return false;
    const hit = hitTabStaff(row.boxes, staffWidth, row.height, event.currentTarget.getBoundingClientRect(), event.clientX, event.clientY);
    if (!hit) return false;
    onHitCell(hit, event);
    return true;
  }

  return (
    <div ref={staffPreview} tabIndex={0} role="group"
      className="tab-staff-preview max-h-[55vh] min-w-0 overflow-x-hidden overflow-y-auto rounded-md border border-border bg-[var(--score-paper)] focus-visible:outline-2 focus-visible:outline-primary"
      aria-label={`整段六线谱，可点格输入品位；当前第 ${selectedBar + 1} 小节，第 ${selectedColumn + 1} 格，${stringIndex + 1} 弦`}>
      {staffRows.map((row, index) => {
        const box = index === activeStaffRow ? row.boxes.find((item) =>
          item.bar === activeStaffBar && activeStaffColumn >= item.first && activeStaffColumn < item.end) : undefined;
        const selectionWidth = box
          ? Math.min(16, tabColumnOffset(box, activeStaffColumn + 1) - tabColumnOffset(box, activeStaffColumn)) : 0;
        return <div key={index} className="relative min-w-0">
          <canvas width={Math.ceil(staffWidth * staffSize.scale)} height={Math.ceil(row.height * staffSize.scale)} data-tab-staff
            style={{ height: row.height }}
            ref={(element) => {
              if (element) staffCanvases.current.set(index, element);
              else staffCanvases.current.delete(index);
            }}
            className="block w-full cursor-crosshair"
            aria-label={`六线谱第 ${index + 1} 行`}
            onClick={(event) => {
              if (selectStaffCell(event, index)) staffPreview.current?.focus({ preventScroll: true });
            }}
            onContextMenu={(event) => {
              if (selectStaffCell(event, index)) staffPreview.current?.focus({ preventScroll: true });
              else event.preventDefault();
            }} />
          {shownBlock && row.boxes.filter((part) => part.bar >= shownBlock[0] && part.bar <= shownBlock[1]).map((part) => (
            <span key={`block-${part.bar}-${part.first}`} aria-hidden="true"
              className="pointer-events-none absolute rounded-sm border border-amber-600/60 bg-amber-300/20"
              style={{ left: `${part.left / staffWidth * 100}%`, width: `${part.width / staffWidth * 100}%`,
                top: part.top - 2, height: part.height + 4 }} />
          ))}
          {loopBars && row.boxes.filter((part) => part.bar >= loopBars[0] && part.bar <= loopBars[1]).map((part) => (
            <span key={`${part.bar}-${part.first}`} aria-hidden="true"
              className="pointer-events-none absolute border-y border-primary/35 bg-primary/10"
              style={{
                left: `${part.left / staffWidth * 100}%`, width: `${part.width / staffWidth * 100}%`,
                top: `${(part.top - 4) / row.height * 100}%`,
                height: `${(part.height + 8) / row.height * 100}%`,
              }}>
              {part.bar === loopBars[0] && part.first === 0 &&
                <span className="absolute -bottom-4 left-1 text-[10px] font-semibold text-primary">A</span>}
              {loopBars[0] !== loopBars[1] && part.bar === loopBars[1] &&
                part.end === tabColumns(track, track.Bars[part.bar]) &&
                <span className="absolute -bottom-4 right-1 text-[10px] font-semibold text-primary">B</span>}
            </span>
          ))}
          {box && <span aria-hidden="true" className={previewing
            ? "pointer-events-none absolute w-0.5 -translate-x-1/2 bg-primary"
            : "pointer-events-none absolute h-2.5 -translate-x-1/2 -translate-y-1/2 rounded-[2px] border border-primary"}
            style={{
              left: `${(box.left + tabColumnOffset(box, activeStaffColumn + .5)) / staffWidth * 100}%`,
              width: previewing ? undefined : selectionWidth,
              top: `${(previewing ? box.top - 5 : box.top + stringIndex * box.height / 5) / row.height * 100}%`,
              height: previewing ? `${(box.height + 10) / row.height * 100}%` : undefined,
            }} />}
        </div>;
      })}
    </div>
  );
}
