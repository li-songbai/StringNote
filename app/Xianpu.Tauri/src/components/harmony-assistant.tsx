import { useMemo } from "react";
import { Button } from "@/components/ui/button";
import { analyzeSongHarmony, type CapoRecommendation } from "@/harmony";
import type { Score } from "@/score";

export function HarmonyAssistant({ score, busy, onApplyCapo, close }: {
  score: Score;
  busy: boolean;
  onApplyCapo: (rec: CapoRecommendation) => void;
  close: () => void;
}) {
  const analysis = useMemo(() => analyzeSongHarmony(score), [score]);

  return <section className="harmony-panel" aria-label="选调与和声透视">
    <div className="theory-controls">
      <strong>选调与和声透视 · 当前 {analysis.sourceKey} 调（{analysis.uniqueChords} 个不重复和弦）</strong>
      <Button type="button" variant="ghost" onClick={close}>关闭</Button>
    </div>
    {!analysis.uniqueChords ? (
      <p>当前曲谱尚未标记和弦，请先在谱面或六线谱中添加和弦标记。</p>
    ) : (
      <>
        <div className="harmony-grid">
          {analysis.recommendations.map((rec) => (
            <div key={`${rec.capo}-${rec.playKey}`} className="harmony-card">
              <div>
                <strong>{rec.capo === 0 ? "不夹变调夹" : `变调夹 ${rec.capo} 品`} · {rec.playKey} 调指法</strong>
                <span className="harmony-badge" data-easy={rec.barreCount === 0 || undefined}>{rec.badge} · 开放占比 {rec.openRatio}%</span>
              </div>
              <small>和弦示例：{rec.sampleChords.join(" · ")}</small>
              <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => onApplyCapo(rec)}>
                应用此选调
              </Button>
            </div>
          ))}
        </div>
        <div className="harmony-chords">
          {analysis.items.map((item) => (
            <span key={item.chord} className="harmony-pill" data-role={item.role} data-barre={item.barre || undefined}>
              <strong>{item.chord}</strong> {item.roman} · {item.role} ({item.count})
            </span>
          ))}
        </div>
      </>
    )}
  </section>;
}
