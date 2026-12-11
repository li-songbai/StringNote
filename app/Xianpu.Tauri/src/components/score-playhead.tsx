import { useMemo, useRef } from "react";
import { tabPreviewBoxes, type ScoreLayout } from "@/score";
import { usePlaybackClock, type GuideVisit } from "@/session";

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

export function ScorePlayhead({ layout, page }: { layout: ScoreLayout; page?: number }) {
  const guide = usePlaybackClock((state) => state.guide);
  const seconds = usePlaybackClock((state) => state.seconds);
  const anchor = useRef<{ visits: GuideVisit[]; index: number } | null>(null);
  const boxes = useMemo(() => guide ? tabPreviewBoxes(layout, guide.section, page) : [], [guide, layout, page]);
  if (!guide || seconds === null) return null;

  const index = visitAt(guide.visits, seconds);
  const active = guide.visits[index];
  const span = active?.columns.find(([start, end]) => seconds >= start && seconds < end);
  const column = span ? span[2] + (span[3] - span[2]) * (seconds - span[0]) / (span[1] - span[0]) : -1;
  const loop = guide.loop;
  const loopBars = new Set(loop ? guide.visits
    .filter((visit) => visit.start < loop[1] && visit.end > loop[0]).map((visit) => visit.bar) : []);

  function choose(bar: number, extend: boolean) {
    if (!guide) return;
    const candidates = guide.visits.flatMap((visit, index) => visit.bar === bar ? [index] : []);
    if (!candidates.length) return;
    const savedAnchor = anchor.current?.visits === guide.visits ? anchor.current.index : index;
    const first = extend ? savedAnchor : -1;
    const reference = first >= 0 ? first : Math.max(0, index);
    const nearest = candidates.reduce((best, candidate) =>
      Math.abs(candidate - reference) < Math.abs(best - reference) ? candidate : best);
    if (extend && first >= 0) {
      const range: [number, number] = [guide.visits[Math.min(first, nearest)].start, guide.visits[Math.max(first, nearest)].end];
      usePlaybackClock.setState({ guideAction: { kind: "loop", range } });
    } else {
      anchor.current = { visits: guide.visits, index: nearest };
      usePlaybackClock.setState({ guideAction: { kind: "seek", seconds: guide.visits[nearest].start } });
    }
  }

  return <div className="score-playhead">
    {boxes.map((box) => {
      const visible = active?.bar === box.bar && box.first <= column && column < box.end;
      const cursor = (13 + (column - box.first) * (box.width - 26) / (box.end - box.first)) * 100 / box.width;
      return <button key={`${box.bar}:${box.first}`} type="button" className="score-bar-hit"
        data-loop={loopBars.has(box.bar) || undefined} aria-label={`定位到第 ${box.bar + 1} 小节`} title="点击定位，Shift + 点击设置循环"
        onClick={(event) => choose(box.bar, event.shiftKey)}
        style={{ left: `${box.xPercent}%`, top: `${box.yPercent}%`, width: `${box.widthPercent}%`, height: `${box.heightPercent}%` }}>
        {visible && <span className="score-cursor" aria-hidden="true" style={{ left: `${cursor}%` }} />}
      </button>;
    })}
  </div>;
}
