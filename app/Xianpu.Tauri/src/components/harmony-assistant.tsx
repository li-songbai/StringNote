import { useMemo } from "react";
import { Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { analyzeSongHarmony, transposeChordName, type CapoRecommendation } from "@/harmony";
import type { Score } from "@/score";

export function HarmonyAssistant({ score, busy, onApplyCapo, onAudition, onInspectChord, close }: {
  score: Score;
  busy: boolean;
  onApplyCapo: (rec: CapoRecommendation) => void;
  onAudition?: (chords: string[], capo: string) => void;
  onInspectChord?: (chord: string) => void;
  close: () => void;
}) {
  const analysis = useMemo(() => analyzeSongHarmony(score), [score]);
  const firstLine = score.Lines.find((line) => !line.IsReferenceLine && line.Chords.some((chord) => chord.Name.trim()));
  const firstChords = firstLine?.Chords.filter((chord) => chord.Name.trim()).slice(0, 64).map((chord) => chord.Name) ?? [];
  const currentCapo = Math.min(12, Number(score.Capo?.match(/\d+/)?.[0] ?? 0));

  return (
    <section className="flex max-h-[82vh] flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl" aria-label="选调与和声透视">
      {/* Header (03-harmony-assistant.png) */}
      <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
        <div className="flex items-center gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-[var(--tint-border)] bg-accent text-accent-foreground">
            <Sparkles className="size-4" />
          </div>
          <div>
            <h2 className="m-0 text-sm font-bold text-foreground">智能选调与全曲和声透视 · {score.Title || "当前曲谱"}</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">自动测算「零/少大横按」最佳变调夹方案，并透视全曲顺阶、副属离调与借用色彩和弦</p>
          </div>
        </div>
        <Button type="button" size="sm" variant="ghost" className="h-8 w-8 p-0 text-muted-foreground" onClick={close}>
          <X className="size-4" />
        </Button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 space-y-4 overflow-y-auto bg-secondary/60 p-5">
        {/* Top Summary Strip */}
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card px-4 py-2.5 text-xs">
          <span className="rounded-full border border-[var(--tint-border)] bg-accent px-3 py-0.5 font-semibold text-accent-foreground">
            当前谱面选调：{analysis.sourceKey}
          </span>
          <span className="rounded-full border border-border bg-secondary px-3 py-0.5 font-medium text-foreground">
            实际音高调：{analysis.concertKey}
          </span>
          <span className="rounded-full border border-border bg-secondary px-3 py-0.5 font-medium text-foreground">
            变调夹：{score.Capo ? `${score.Capo} 品` : "不夹"}
          </span>
          <span className="rounded-full border border-border bg-secondary px-3 py-0.5 font-medium text-foreground">
            不重复和弦：{analysis.uniqueChords} 个
          </span>
          <span className={`rounded-full px-3 py-0.5 font-medium ${
            analysis.currentBarreCount === 0
              ? "bg-accent text-accent-foreground"
              : "border border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300"
          }`}>
            当前大横按：{analysis.currentBarreCount} 处
          </span>
        </div>

        {analysis.detectedPatterns.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-[var(--tint-border)] bg-accent/60 px-3.5 py-2 text-xs">
            <span className="font-semibold text-accent-foreground">识别到经典和声套路：</span>
            {analysis.detectedPatterns.map((pattern) => (
              <span key={pattern} className="rounded-full bg-card px-2.5 py-0.5 text-[11px] font-medium text-foreground shadow-2xs">
                {pattern}
              </span>
            ))}
          </div>
        )}

        {!analysis.uniqueChords ? (
          <div className="rounded-xl border border-border bg-card p-6 text-center text-xs text-muted-foreground">
            当前曲谱尚未标记和弦，请先在谱面或六线谱中添加和弦标记。
          </div>
        ) : (
          <>
            {/* Capo Recommendation Cards */}
            <div className="space-y-2">
              <div className="text-xs font-bold text-foreground">★ 变调夹省力选调推荐</div>
              {analysis.recommendations.map((rec, idx) => {
                const best = idx === 0;
                const isCurrent = rec.capo === analysis.currentCapo && rec.playKey.toLowerCase() === analysis.sourceKey.toLowerCase();
                return (
                  <div key={`${rec.capo}-${rec.playKey}`}
                    className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3 transition ${
                      best ? "border-primary ring-1 ring-primary/20" : "border-border"
                    }`}>
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <strong className="text-sm text-foreground">
                          选 {rec.playKey} 调 · 变调夹：{rec.capo === 0 ? "不夹" : `${rec.capo} 品`}
                        </strong>
                        <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                          best ? "bg-primary text-primary-foreground" : "bg-secondary text-muted-foreground"
                        }`}>
                          {best ? "★ 最佳省力选调" : `备选方案 ${idx + 1}`}
                        </span>
                        <span className="text-xs font-medium text-primary">
                          谱面和弦：{rec.sampleChords.join(" → ")}
                        </span>
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {rec.badge} · 开放和弦占比 <strong>{rec.openRatio}%</strong>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                    {onAudition && <Button type="button" size="sm" variant="outline" disabled={busy || !rec.sampleChords.length}
                      onClick={() => onAudition(firstChords.length ? firstChords.map((name) =>
                        transposeChordName(name, currentCapo - rec.capo, rec.playKey.includes("b"))) : rec.sampleChords,
                      String(rec.capo))}>{firstChords.length ? "试听首句" : "试听和弦"}</Button>}
                    <Button type="button" size="sm"
                      variant={best && !isCurrent ? "default" : "outline"}
                      className={best && !isCurrent ? "rounded-full px-4" : "rounded-full border-[var(--tint-border)] bg-accent px-4 text-accent-foreground hover:brightness-95"}
                      disabled={busy || isCurrent} onClick={() => onApplyCapo(rec)}>
                      {isCurrent ? "当前已应用" : "应用此方案"}
                    </Button>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Harmonic Function Breakdown */}
            <div className="space-y-2">
              <div className="text-xs font-bold text-foreground">全曲和声功能透视（按当前 {analysis.sourceKey} 调解析）</div>
              <div className="grid gap-2 sm:grid-cols-2">
                {analysis.items.map((item) => {
                  const badgeStyle = item.role === "顺阶"
                    ? "bg-accent text-accent-foreground"
                    : item.role === "副属离调"
                      ? "bg-amber-500/12 text-amber-600 dark:text-amber-300 border border-amber-500/30"
                      : item.role === "借用色彩"
                        ? "bg-violet-500/12 text-violet-600 dark:text-violet-300 border border-violet-500/30"
                        : "bg-secondary text-muted-foreground";
                  return (
                    <div key={item.chord} className="space-y-1.5 rounded-xl border border-border bg-card px-3.5 py-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <strong className="min-w-[44px] text-sm text-foreground">{item.chord}</strong>
                          <span className="font-mono text-xs font-semibold text-primary">{item.roman}</span>
                          <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${badgeStyle}`}>{item.role}</span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <span className="text-[11px] text-muted-foreground">
                            {item.count} 次{item.barre ? " · 横按" : ""}
                          </span>
                          {onAudition && <Button type="button" size="xs" variant="outline" disabled={busy}
                            onClick={() => onAudition([item.chord], String(score.Capo ?? ""))}>试听</Button>}
                          {onInspectChord && <Button type="button" size="xs" variant="ghost"
                            className="text-primary" onClick={() => onInspectChord(item.chord)}>解剖指板 →</Button>}
                        </div>
                      </div>
                      <p className="m-0 text-[11px] leading-relaxed text-muted-foreground">{item.explanation}</p>
                    </div>
                  );
                })}
              </div>
            </div>
          </>
        )}
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between border-t border-border bg-card px-5 py-3">
        <span className="text-[11px] text-muted-foreground">提示：琥珀标签为「副属离调 (V/x)」，紫色标签为「借用色彩和弦 (iv / ♭VII)」</span>
        <Button type="button" size="sm" variant="outline" className="rounded-lg px-4" onClick={close}>关闭</Button>
      </div>
    </section>
  );
}
