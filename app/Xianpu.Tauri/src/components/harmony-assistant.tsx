import { useMemo } from "react";
import { Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { analyzeSongHarmony, transposeChordName, type CapoRecommendation } from "@/harmony";
import type { Score } from "@/score";

export function HarmonyAssistant({ score, busy, onApplyCapo, onAudition, close }: {
  score: Score;
  busy: boolean;
  onApplyCapo: (rec: CapoRecommendation) => void;
  onAudition?: (chords: string[], capo: string) => void;
  close: () => void;
}) {
  const analysis = useMemo(() => analyzeSongHarmony(score), [score]);
  const firstLine = score.Lines.find((line) => !line.IsReferenceLine && line.Chords.some((chord) => chord.Name.trim()));
  const firstChords = firstLine?.Chords.filter((chord) => chord.Name.trim()).slice(0, 64).map((chord) => chord.Name) ?? [];
  const currentCapo = Math.min(12, Number(score.Capo?.match(/\d+/)?.[0] ?? 0));

  return (
    <section className="flex max-h-[82vh] flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-2xl" aria-label="选调与和声透视">
      {/* Header (03-harmony-assistant.png) */}
      <div className="flex items-start justify-between gap-3 border-b border-zinc-100 px-5 py-4">
        <div className="flex items-center gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-[#C5E0CF] bg-[#EEF6F1] text-[#236B46]">
            <Sparkles className="size-4" />
          </div>
          <div>
            <h2 className="m-0 text-sm font-bold text-zinc-900">智能选调与全曲和声透视 · {score.Title || "当前曲谱"}</h2>
            <p className="mt-0.5 text-xs text-zinc-500">自动测算「零/少大横按」最佳变调夹方案，并透视全曲顺阶、副属离调与借用色彩和弦</p>
          </div>
        </div>
        <Button type="button" size="sm" variant="ghost" className="h-8 w-8 p-0 text-zinc-400" onClick={close}>
          <X className="size-4" />
        </Button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 space-y-4 overflow-y-auto bg-zinc-50/60 p-5">
        {/* Top Summary Strip */}
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-zinc-200/80 bg-white px-4 py-2.5 text-xs">
          <span className="rounded-full border border-[#C5E0CF] bg-[#EEF6F1] px-3 py-0.5 font-semibold text-[#236B46]">
            当前谱面选调：{analysis.sourceKey}
          </span>
          <span className="rounded-full border border-zinc-200 bg-zinc-50 px-3 py-0.5 font-medium text-zinc-700">
            变调夹：{score.Capo ? `${score.Capo} 品` : "不夹"}
          </span>
          <span className="rounded-full border border-zinc-200 bg-zinc-50 px-3 py-0.5 font-medium text-zinc-700">
            不重复和弦：{analysis.uniqueChords} 个
          </span>
        </div>

        {!analysis.uniqueChords ? (
          <div className="rounded-xl border border-zinc-200 bg-white p-6 text-center text-xs text-zinc-500">
            当前曲谱尚未标记和弦，请先在谱面或六线谱中添加和弦标记。
          </div>
        ) : (
          <>
            {/* Capo Recommendation Cards */}
            <div className="space-y-2">
              <div className="text-xs font-bold text-zinc-800">★ 变调夹省力选调推荐</div>
              {analysis.recommendations.map((rec, idx) => {
                const best = idx === 0;
                return (
                  <div key={`${rec.capo}-${rec.playKey}`}
                    className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-white px-4 py-3 transition ${
                      best ? "border-[#236B46] ring-1 ring-[#236B46]/15" : "border-zinc-200"
                    }`}>
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <strong className="text-sm text-zinc-900">
                          选 {rec.playKey} 调 · 变调夹：{rec.capo === 0 ? "不夹" : `${rec.capo} 品`}
                        </strong>
                        <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                          best ? "bg-[#236B46] text-white" : "bg-zinc-100 text-zinc-600"
                        }`}>
                          {best ? "★ 最佳省力选调" : `备选方案 ${idx + 1}`}
                        </span>
                        <span className="text-xs font-medium text-[#236B46]">
                          谱面和弦：{rec.sampleChords.join(" → ")}
                        </span>
                      </div>
                      <div className="text-xs text-zinc-500">
                        {rec.badge} · 开放和弦占比 <strong>{rec.openRatio}%</strong>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                    {onAudition && <Button type="button" size="sm" variant="outline" disabled={busy || !rec.sampleChords.length}
                      onClick={() => onAudition(firstChords.length ? firstChords.map((name) =>
                        transposeChordName(name, currentCapo - rec.capo, rec.playKey.includes("b"))) : rec.sampleChords,
                      String(rec.capo))}>{firstChords.length ? "试听首句" : "试听和弦"}</Button>}
                    <Button type="button" size="sm"
                      variant={best ? "default" : "outline"}
                      className={best ? "rounded-full px-4" : "rounded-full border-[#C5E0CF] bg-[#EEF6F1] px-4 text-[#236B46] hover:bg-[#E1EFE7]"}
                      disabled={busy} onClick={() => onApplyCapo(rec)}>
                      应用此方案
                    </Button>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Harmonic Function Breakdown */}
            <div className="space-y-2">
              <div className="text-xs font-bold text-zinc-800">全曲和声功能透视（按当前 {analysis.sourceKey} 调解析）</div>
              <div className="grid gap-2 sm:grid-cols-2">
                {analysis.items.map((item) => {
                  const badgeStyle = item.role === "顺阶"
                    ? "bg-[#EEF6F1] text-[#236B46]"
                    : item.role === "副属离调"
                      ? "bg-amber-50 text-amber-700 border border-amber-200"
                      : item.role === "借用色彩"
                        ? "bg-violet-50 text-violet-700 border border-violet-200"
                        : "bg-zinc-100 text-zinc-600";
                  return (
                    <div key={item.chord} className="flex items-center justify-between rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5">
                      <div className="flex items-center gap-2">
                        <strong className="min-w-[44px] text-sm text-zinc-900">{item.chord}</strong>
                        <span className="font-mono text-xs font-semibold text-[#236B46]">{item.roman}</span>
                        <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${badgeStyle}`}>{item.role}</span>
                      </div>
                      <span className="text-[11px] text-zinc-400">
                        出现 {item.count} 次{item.barre ? " · 横按" : ""}
                      </span>
                      {onAudition && <Button type="button" size="xs" variant="outline" disabled={busy}
                        onClick={() => onAudition([item.chord], String(score.Capo ?? ""))}>试听</Button>}
                    </div>
                  );
                })}
              </div>
            </div>
          </>
        )}
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between border-t border-zinc-100 bg-white px-5 py-3">
        <span className="text-[11px] text-zinc-400">提示：琥珀标签为「副属离调 (V/x)」，紫色标签为「借用色彩和弦 (iv / ♭VII)」</span>
        <Button type="button" size="sm" variant="outline" className="rounded-lg px-4" onClick={close}>关闭</Button>
      </div>
    </section>
  );
}
