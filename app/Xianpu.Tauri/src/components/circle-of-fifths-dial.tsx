import { pitchClass, pitchNames } from "@/theory";

const CLOCKWISE_PITCHES = [0, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10, 5] as const;
const CLOCKWISE_LABELS = ["C", "G", "D", "A", "E", "B", "Gb", "Db", "Ab", "Eb", "Bb", "F"] as const;

export function CircleOfFifthsDial({
  currentPitch,
  nextPitch,
  visitedPitches,
  totalKeys,
  direction,
  positionLabel,
}: {
  currentPitch: number;
  nextPitch: number;
  visitedPitches: readonly number[];
  totalKeys: number;
  direction: "5ths" | "4ths";
  positionLabel: string;
}) {
  const cur = pitchClass(currentPitch);
  const nxt = pitchClass(nextPitch);
  const visited = new Set(visitedPitches.map(pitchClass));
  const cx = 42;
  const cy = 42;
  const ringR = 30;

  return (
    <div
      className="flex items-center gap-3 rounded-xl border border-border bg-card/90 px-3 py-2 shadow-2xs"
      aria-label="五度圈实时转盘"
    >
      <svg
        width="84"
        height="84"
        viewBox="0 0 84 84"
        className="shrink-0"
        role="img"
        aria-label={`当前调 ${pitchNames[cur]}，下一调 ${pitchNames[nxt]}`}
      >
        <circle cx={cx} cy={cy} r="40" className="fill-background stroke-border" strokeWidth="1.2" />
        <circle cx={cx} cy={cy} r="18.5" className="fill-accent/60 stroke-border/70" strokeWidth="1" />
        {CLOCKWISE_PITCHES.map((pc, index) => {
          const angle = ((-90 + index * 30) * Math.PI) / 180;
          const x = cx + Math.cos(angle) * ringR;
          const y = cy + Math.sin(angle) * ringR;
          const isCur = pc === cur;
          const isNxt = pc === nxt && !isCur;
          const isDone = visited.has(pc) && !isCur;
          return (
            <g key={CLOCKWISE_LABELS[index]}>
              <circle
                cx={x}
                cy={y}
                r={isCur ? 8 : 6.6}
                className={
                  isCur
                    ? "fill-primary"
                    : isDone
                      ? "fill-primary/20 stroke-primary/40"
                      : isNxt
                        ? "fill-amber-500/15 stroke-amber-500"
                        : "fill-transparent"
                }
                strokeWidth={isNxt ? 1.6 : isDone ? 1 : 0}
              />
              <text
                x={x}
                y={y + 0.5}
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={isCur ? "8.2" : "7.2"}
                fontWeight={isCur || isNxt ? "700" : "600"}
                className={
                  isCur
                    ? "fill-primary-foreground"
                    : isNxt
                      ? "fill-amber-600 dark:fill-amber-400"
                      : "fill-foreground/80"
                }
              >
                {CLOCKWISE_LABELS[index]}
              </text>
            </g>
          );
        })}
        <text
          x={cx}
          y={cy - 3}
          textAnchor="middle"
          dominantBaseline="central"
          fontSize="10.5"
          fontWeight="700"
          className="fill-primary"
        >
          {pitchNames[cur]}
        </text>
        <text
          x={cx}
          y={cy + 6.5}
          textAnchor="middle"
          dominantBaseline="central"
          fontSize="6.4"
          fontWeight="600"
          className="fill-muted-foreground"
        >
          {positionLabel}
        </text>
      </svg>

      <div className="min-w-0 space-y-1 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="rounded bg-primary/15 px-1.5 py-0.5 text-[11px] font-semibold text-primary">
            {direction === "5ths" ? "顺时针五度圈" : "逆时针四度圈"}
          </span>
          <span className="text-[11px] text-muted-foreground">
            进度 {Math.min(visited.size || 1, totalKeys)}/{totalKeys} 调
          </span>
        </div>
        <div className="font-semibold text-foreground">
          当前 <span className="text-primary">{pitchNames[cur]} 调</span>
          <span className="mx-1.5 text-muted-foreground">→</span>
          预告 <span className="text-amber-600 dark:text-amber-400">{pitchNames[nxt]} 调</span>
        </div>
        <div className="hidden text-[11px] text-muted-foreground sm:block">
          原地窗框不移把位，靠顺次切换调性中心把 12 调指板彻底打通。
        </div>
      </div>
    </div>
  );
}
