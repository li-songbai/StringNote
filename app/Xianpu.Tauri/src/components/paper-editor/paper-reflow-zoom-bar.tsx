import { Button } from "@/components/ui/button";
import { extractZoomLineChars, type PaperSlot } from "@/features/compose";
import type { Score } from "@/score";

export function PaperReflowZoomBar({
  score,
  activeLine,
  zoomedLine,
  setZoomedLine,
  stamp,
  quickChord,
  busy,
  onStartLyric,
  onStampChord,
  onOpenChord,
}: {
  score: Score;
  activeLine: number;
  zoomedLine?: number;
  setZoomedLine: (line: number | undefined) => void;
  stamp: boolean;
  quickChord: string;
  busy: boolean;
  onStartLyric: (line: number, at: number) => void;
  onStampChord: (line: number, position: number, name: string) => void;
  onOpenChord: (slot: PaperSlot, anchor: HTMLElement, index?: number) => void;
}) {
  const line = score.Lines[activeLine];
  if (!line || line.IsReferenceLine) return null;
  const expanded = zoomedLine === activeLine;
  const chars = extractZoomLineChars(line.Text);

  return (
    <div className="pointer-events-none absolute inset-0 z-20">
      <div data-paper-control className="pointer-events-auto sticky top-2 mx-2 my-1.5" role="region" aria-label={`第 ${activeLine + 1} 句放大选字`}>
      {!expanded ? (
        <div className="inline-flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-card/95 px-2.5 py-1 text-xs shadow-sm backdrop-blur-xs">
          <span className="font-medium text-muted-foreground">第 {activeLine + 1} 句</span>
          <Button type="button" size="xs" variant="secondary" disabled={busy} onClick={() => setZoomedLine(activeLine)}>
            放大选字
          </Button>
          <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => onStartLyric(activeLine, 0)}>
            改词
          </Button>
        </div>
      ) : (
        <div className="grid gap-2 rounded-xl border border-[var(--tint-border)] bg-card/98 p-2.5 shadow-lg backdrop-blur-xs">
          <div className="flex items-center justify-between gap-2 text-xs">
            <strong className="font-semibold text-foreground">
              第 {activeLine + 1} 句 · {stamp && quickChord ? `点字放置 ${quickChord}` : "点字填和弦"}
            </strong>
            <div className="flex items-center gap-1">
              <Button type="button" size="xs" variant="outline" disabled={busy}
                onClick={() => { setZoomedLine(undefined); onStartLyric(activeLine, 0); }}>改词</Button>
              <Button type="button" size="xs" variant="ghost" onClick={() => setZoomedLine(undefined)}>收起</Button>
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="本句逐字选位">
            {chars.map(({ position, text }) => {
              const slotChords = line.Chords
                .map((chord, idx) => ({ chord, idx }))
                .filter(({ chord }) => chord.Position === position);
              const primary = slotChords.find(({ chord }) => !chord.BeforeChar) ?? slotChords[0];
              const labelText = text.trim() || (position >= line.Text.length ? "行末" : "空");
              return (
                <button
                  key={position}
                  type="button"
                  disabled={busy}
                  aria-label={`第 ${activeLine + 1} 句 ${labelText}${primary ? `，已有 ${primary.chord.Name}` : ""}`}
                  onClick={(event) => {
                    if (stamp && quickChord) onStampChord(activeLine, position, quickChord);
                    else onOpenChord({ line: activeLine, position }, event.currentTarget, primary?.idx);
                  }}
                  className={`flex min-h-[46px] min-w-[38px] cursor-pointer flex-col items-center justify-between rounded-md border px-1.5 py-1 text-center transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    primary
                      ? "border-[var(--tint-border)] bg-accent/70 text-foreground"
                      : "border-border bg-secondary/45 text-foreground hover:border-primary/50 hover:bg-accent/40"
                  }`}
                >
                  <span className="min-h-[14px] text-[11px] font-bold leading-tight text-[var(--brand-ink)]">
                    {slotChords.map(({ chord }) => (chord.BeforeChar ? `前:${chord.Name}` : chord.Name)).join(" ")}
                  </span>
                  <span className={`leading-none ${text.trim() ? "text-base font-medium" : "text-[11px] text-muted-foreground"}`}>
                    {labelText}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
      </div>
    </div>
  );
}
