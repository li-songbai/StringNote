import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { DrillRecord } from "@/theory-drill-log";

function recordLabel(item: DrillRecord) {
  return item.kind === "legacy" ? "旧版打卡" : item.kind === "stamp" ? "手动打卡" : "自动记录";
}

function durationLabel(seconds: number) {
  return `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}

export function DrillGrowth({ history, bestBpm, masteredBpm }: {
  history: DrillRecord[]; bestBpm: number; masteredBpm: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const recent = history.slice(-7);
  const min = recent.length ? Math.min(...recent.map((item) => item.bpm)) - 4 : 0;
  const max = recent.length ? Math.max(...recent.map((item) => item.bpm)) + 4 : 8;
  const points = recent.map((item, index) => ({
    x: recent.length === 1 ? 46 : 4 + 84 * index / (recent.length - 1),
    y: 27 - (item.bpm - min) / (max - min) * 23,
    item,
  }));
  return <section className="grid gap-2 rounded-xl border border-[var(--tint-border)] bg-accent/50 px-3 py-2" aria-label="本课速度成长档案">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {points.length > 0 && <svg viewBox="0 0 92 31" className="h-8 w-[92px] text-primary" role="img"
          aria-label={`最近速度：${recent.map((item) => item.bpm).join("、")} BPM`}>
          {points.length > 1 && <polyline fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round"
            points={points.map(({ x, y }) => `${x},${y}`).join(" ")} />}
          {points.map(({ x, y, item }, index) => <circle key={index} cx={x} cy={y} r={item.kind !== undefined && item.kind !== "session" ? 3.2 : 2.5}
            fill={item.kind !== undefined && item.kind !== "session" ? "currentColor" : "var(--paper)"} stroke="currentColor" strokeWidth="1.3">
            <title>{item.date} · {item.bpm} BPM · {recordLabel(item)}</title>
          </circle>)}
        </svg>}
        <div>
          <strong className="text-accent-foreground">速度成长档案</strong>
          <div className="text-muted-foreground">
            {bestBpm > 0 ? `本课最高 ${bestBpm} BPM${masteredBpm ? ` · 已打卡最高 ${masteredBpm} BPM` : ""}` : "完成练习或打卡后显示本课记录"}
          </div>
        </div>
      </div>
      <div className="flex gap-1">
        <Button type="button" size="sm" variant={expanded ? "secondary" : "outline"} aria-expanded={expanded} disabled={!history.length} onClick={() => setExpanded(!expanded)}>
          练习记录
          <ChevronDown className={`size-3.5 transition-transform ${expanded ? "rotate-180" : ""}`} aria-hidden="true" />
        </Button>
      </div>
    </div>
    {expanded && history.length > 0 && <div className="max-h-44 overflow-auto">
      <table className="w-full border-collapse text-left text-xs" aria-label="本课最近 30 条练习记录">
        <thead className="sticky top-0 bg-card"><tr>{["日期", "速度", "记录类型", "练习时长"].map((item) =>
          <th key={item} scope="col" className="border-b border-border p-1.5 text-muted-foreground">{item}</th>)}</tr></thead>
        <tbody>{history.slice(-30).reverse().map((item, index) =>
          <tr key={`${item.date}:${index}`} className="border-b border-border/60"><td className="p-1.5">{item.date}</td>
            <td className="p-1.5 tabular-nums">{item.bpm} BPM</td>
            <td className="p-1.5">{recordLabel(item)}</td>
            <td className="p-1.5">{item.kind === "stamp" || item.kind === "legacy" ? "—" : durationLabel(item.seconds)}</td>
          </tr>)}</tbody>
      </table>
    </div>}
  </section>;
}
