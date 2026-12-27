import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useState } from "react";
import { RotateCcw, Volume2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StudioInspector, useStudioDialogDismiss, type DialogFeedback } from "@/components/studio-dialog";
import { chordNotes, detectBarres, parsePaletteFrets, type CustomPaletteChord } from "@/chord-diagram";
import type { GuitarTone } from "@/session";
import { usePlatform } from "@/platform";
import { useAndroidLayout } from "@/platform/android-layout";

const stringNames = ["6E", "5A", "4D", "3G", "2B", "1e"];
const stringGauges = [2.2, 1.95, 1.7, 1.45, 1.2, 1];
const visibleRows = 5;

function fretsToText(frets: (number | null)[]): string {
  return frets.map((fret) => fret === null ? "x" : String(fret)).join(" ");
}

function initialBaseFret(frets: (number | null)[]): number {
  const fretted = frets.filter((fret): fret is number => fret !== null && fret > 0);
  if (!fretted.length) return 1;
  const max = Math.max(...fretted);
  return max <= visibleRows ? 1 : Math.max(1, Math.min(20, Math.min(...fretted)));
}

function ChordPreviewSvg({ name, frets, fingers, baseFret }: {
  name: string;
  frets: (number | null)[];
  fingers: number[];
  baseFret: number;
}) {
  const anyFret = frets.some((f) => f !== null);
  const barres = detectBarres({ frets, fingers });
  const coveredByBarre = (stringIdx: number, fret: number) =>
    barres.some((b) => b.fret === fret && stringIdx >= b.from && stringIdx <= b.to);
  return (
    <div className="flex flex-col items-center justify-center rounded-lg border border-border bg-secondary/45 px-2.5 py-2.5">
      <div className="mb-0.5 text-xs font-bold text-foreground">{name.trim() || "谱面预览"}</div>
      <svg width="118" height="128" viewBox="0 0 136 148" role="img" aria-label={`${name || "自定义和弦"} 指法图预览`}>
        {baseFret > 1 && (
          <text x="14" y="42" textAnchor="middle" fontSize="11" fontWeight="600" fill="currentColor" opacity="0.75">
            {baseFret}品
          </text>
        )}
        {Array.from({ length: visibleRows + 1 }, (_, row) => (
          <line
            key={row}
            x1="32"
            x2="117"
            y1={28 + row * 22}
            y2={28 + row * 22}
            stroke="currentColor"
            strokeOpacity={row === 0 && baseFret === 1 ? 0.9 : 0.35}
            strokeWidth={row === 0 && baseFret === 1 ? 3.5 : 1}
          />
        ))}
        {frets.map((fret, idx) => {
          const x = 32 + idx * 17;
          return (
            <g key={`str-${idx}`}>
              <line x1={x} x2={x} y1="28" y2={28 + visibleRows * 22} stroke="currentColor" strokeOpacity="0.4" strokeWidth="1" />
              {(fret === null || fret === 0) && (
                <text x={x} y="18" textAnchor="middle" fontSize="12" fontWeight="600" fill={fret === 0 ? "var(--brand-ink)" : "currentColor"} opacity={fret === 0 ? 1 : 0.65}>
                  {fret === null ? "×" : "○"}
                </text>
              )}
            </g>
          );
        })}
        {barres.map((barre) => {
          const rel = barre.fret - baseFret;
          if (rel < 0 || rel >= visibleRows) return null;
          const x1 = 32 + barre.from * 17;
          const x2 = 32 + barre.to * 17;
          const cy = 28 + (rel + 0.5) * 22;
          return (
            <g key={`barre-${barre.fret}-${barre.from}-${barre.to}`}>
              <rect x={x1 - 7.5} y={cy - 7.5} width={x2 - x1 + 15} height="15" rx="7.5" fill="var(--brand)" />
              {barre.finger && barre.finger > 0 && (
                <text x={(x1 + x2) / 2} y={cy + 3.5} textAnchor="middle" fontSize="9.5" fontWeight="700" fill="var(--primary-fg)">
                  {barre.finger}
                </text>
              )}
            </g>
          );
        })}
        {frets.map((fret, idx) => {
          if (fret === null || fret <= 0 || coveredByBarre(idx, fret)) return null;
          const x = 32 + idx * 17;
          const rel = fret - baseFret;
          if (rel < 0 || rel >= visibleRows) return null;
          return (
            <g key={`dot-${idx}`}>
              <circle cx={x} cy={28 + (rel + 0.5) * 22} r="7.5" fill="var(--brand)" />
              {fingers[idx] > 0 && (
                <text x={x} y={28 + (rel + 0.5) * 22 + 3.5} textAnchor="middle" fontSize="9.5" fontWeight="700" fill="var(--primary-fg)">
                  {fingers[idx]}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      <span className="mt-0.5 font-mono text-[11px] text-muted-foreground">
        {anyFret ? fretsToText(frets) : "未设指法"}
      </span>
    </div>
  );
}

function AddChordFooter({ busy, disabledSave, label, fallbackClose }: {
  busy: boolean;
  disabledSave: boolean;
  label: string;
  fallbackClose: () => void;
}) {
  const dismiss = useStudioDialogDismiss(fallbackClose);
  return (
    <div className="custom-chord-actions studio-dialog-footer">
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={dismiss}>取消</Button>
      <Button type="submit" size="sm" disabled={disabledSave}>{label}</Button>
    </div>
  );
}

export function AddPaletteChord({ keyName, initial, tone = "steel", busy, close, save, feedback, placementOnly, nonstandardTuning = false, capo = "" }: {
  keyName: string;
  initial?: CustomPaletteChord;
  placementOnly?: boolean;
  nonstandardTuning?: boolean;
  capo?: string;
  tone?: GuitarTone;
  busy: boolean;
  feedback: DialogFeedback;
  close: () => void;
  save: (entry: CustomPaletteChord, reuse?: boolean) => Promise<boolean>;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [frets, setFrets] = useState<(number | null)[]>(() =>
    initial?.frets?.length === 6 ? [...initial.frets] : [null, null, null, null, null, null],
  );
  const [fingers, setFingers] = useState<number[]>(() =>
    initial?.fingers?.length === 6 ? [...initial.fingers] : [0, 0, 0, 0, 0, 0],
  );
  const [baseFret, setBaseFret] = useState(() => initialBaseFret(initial?.frets ?? []));
  const [textDraft, setTextDraft] = useState(() => initial?.frets ? fretsToText(initial.frets) : "");
  const [error, setError] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const { androidPractice } = usePlatform();
  const compact = useAndroidLayout() === "short";
  const [reuse, setReuse] = useState(false);
  const [suggested, setSuggested] = useState<{ key: string; names: string[]; failed?: boolean }>();
  const noteKey = nonstandardTuning ? "" : chordNotes(frets).join(",");
  useEffect(() => {
    if (!noteKey.includes(",")) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void invoke<string[]>("theory_identify_chord", { notes: noteKey.split(",").map(Number) })
        .then(names => { if (active) setSuggested({ key: noteKey, names }); })
        .catch(() => { if (active) setSuggested({ key: noteKey, names: [], failed: true }); });
    }, 120);
    return () => { active = false; window.clearTimeout(timer); };
  }, [noteKey]);
  const analysis = suggested?.key === noteKey ? suggested : undefined;
  const chordNames = analysis?.names ?? [];

  const hasSoundingString = useMemo(() => frets.some((fret) => fret !== null), [frets]);
  const barres = useMemo(() => detectBarres({ frets, fingers }), [frets, fingers]);
  const initialFretsSnapshot = useMemo(
    () => (initial?.frets?.length === 6 ? fretsToText(initial.frets) : ""),
    [initial?.frets],
  );
  const initialFingersSnapshot = useMemo(
    () => (initial?.fingers?.length === 6 ? initial.fingers.join(",") : "0,0,0,0,0,0"),
    [initial?.fingers],
  );
  const isDirty = name.trim() !== (initial?.name ?? "").trim()
    || (hasSoundingString ? fretsToText(frets) : "") !== initialFretsSnapshot
    || fingers.join(",") !== initialFingersSnapshot;

  function applyFrets(next: (number | null)[]) {
    setError("");
    setFrets(next);
    setFingers((prev) => prev.map((finger, idx) => (next[idx] && next[idx]! > 0) ? finger : 0));
    setTextDraft(next.some((f) => f !== null) ? fretsToText(next) : "");
  }

  function toggleOpenMute(stringIdx: number) {
    const next = [...frets];
    next[stringIdx] = next[stringIdx] === 0 ? null : 0;
    applyFrets(next);
  }

  function toggleCell(stringIdx: number, fretNum: number) {
    const next = [...frets];
    next[stringIdx] = next[stringIdx] === fretNum ? null : fretNum;
    applyFrets(next);
  }

  function cycleFinger(stringIdx: number) {
    if (!frets[stringIdx] || frets[stringIdx]! <= 0) return;
    setFingers((prev) => prev.map((val, idx) => idx === stringIdx ? (val + 1) % 5 : val));
  }

  function auditionCurrent() {
    if (!hasSoundingString || nonstandardTuning) return;
    void invoke("audition_score_chord", { frets, capo, tone }).catch(() => undefined);
  }

  return (
    <StudioInspector
      label={placementOnly ? initial?.name + " · 手画指法图" : initial ? `自定义「${initial.name}」左手按法` : `添加 ${keyName} 调自定义和弦`}
      subtitle={placementOnly ? "只修改选中的一处指法，不改谱上和弦名" : `同步保存到整库「${keyName}」调常用和弦`}
      wide
      busy={busy}
      dirty={isDirty}
      dirtyPrompt="自定义指法尚未保存，确定放弃当前按法吗？"
      feedback={feedback}
      className="custom-chord-inspector"
      mobileClassName="custom-chord-dialog"
      close={close}
    >
      <form
        className="custom-chord-form flex min-h-0 flex-auto flex-col overflow-hidden"
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy || !name.trim()) return;
          try {
            const parsedFrets = textDraft.trim() ? parsePaletteFrets(textDraft) : null;
            const cleanedFingers = parsedFrets && fingers.some((f) => f > 0)
              ? fingers.map((f, idx) => (parsedFrets[idx] && parsedFrets[idx]! > 0 ? f : 0))
              : null;
            const entry: CustomPaletteChord = {
              key: keyName,
              name: name.trim().replaceAll("♯", "#").replaceAll("♭", "b"),
              frets: parsedFrets,
              fingers: cleanedFingers,
            };
            if (placementOnly && (!parsedFrets || parsedFrets.some(f => (f ?? 0) > 24))) {
              setError("至少留一根发声弦，品位须在 0–24。");
              return;
            }
            if (await save(entry, reuse)) close();
          } catch (err) {
            setError(String(err instanceof Error ? err.message : err));
          }
        }}
      >
        <div className="studio-dialog-body grid gap-3.5 p-4">
        <div className="custom-chord-fields grid items-end gap-2.5 sm:grid-cols-[minmax(0,1fr)_auto]">
          <label className="grid gap-1 text-xs">
            <span className="font-semibold text-foreground">和弦名称</span>
            <Input
              autoFocus={!initial && !androidPractice}
              readOnly={!!initial}
              required
              maxLength={32}
              placeholder="例如 Cadd9、G/B、Fmaj7#11"
              disabled={busy}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <div className="flex flex-col justify-end gap-1">
            <span className="text-xs font-semibold text-foreground">起始品位</span>
            <div className="inline-flex h-9 items-center gap-1 rounded-md border border-border bg-secondary/60 px-1.5">
              <Button type="button" size="xs" variant="ghost" aria-label="降低起始品位" className="h-7 w-7 p-0 sm:h-6 sm:w-6" disabled={busy || baseFret <= 1}
                onClick={() => setBaseFret((v) => Math.max(1, v - 1))}>−</Button>
              <span className="min-w-10 text-center font-mono text-xs font-semibold tabular-nums">{baseFret} 品</span>
              <Button type="button" size="xs" variant="ghost" aria-label="提高起始品位" className="h-7 w-7 p-0 sm:h-6 sm:w-6" disabled={busy || baseFret >= 15}
                onClick={() => setBaseFret((v) => Math.min(15, v + 1))}>＋</Button>
            </div>
          </div>
        </div>

        {/* Realistic Interactive 6-String Guitar Neck + Compact Print Preview */}
        <div className="custom-chord-visual grid gap-3">
          <div className="custom-chord-frets rounded-lg border border-border bg-card p-3">
            <div className="mb-2 flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>点弦位按品 · 弦头切空弦/静音</span>
              <Button type="button" size="xs" variant="ghost" className="h-6 px-2 text-[11px]"
                disabled={busy || !hasSoundingString}
                onClick={() => applyFrets([null, null, null, null, null, null])}>
                <RotateCcw className="size-3" aria-hidden="true" />清空
              </Button>
            </div>

            {/* Off-window fretted notes warning */}
            {(() => {
              const hiddenFrets = frets
                .map((f, i) => (f !== null && f > 0 && (f < baseFret || f >= baseFret + visibleRows) ? { s: 6 - i, f } : null))
                .filter((x): x is { s: number; f: number } => Boolean(x));
              if (!hiddenFrets.length) return null;
              const minHidden = Math.min(...hiddenFrets.map((x) => x.f));
              return (
                <div role="status" className="mb-2 flex flex-wrap items-center justify-between gap-1.5 rounded-md border border-amber-500/35 bg-amber-500/10 px-2.5 py-1 text-[11px] text-amber-800 dark:text-amber-300">
                  <span>视窗外已按：{hiddenFrets.map((x) => `${x.s}弦${x.f}品`).join("、")}</span>
                  <Button type="button" size="xs" variant="ghost" className="h-6 px-1.5 text-[11px]"
                    onClick={() => setBaseFret(Math.max(1, Math.min(12, minHidden)))}>跳到该把位</Button>
                </div>
              );
            })()}

            {/* Top Open/Mute String Header */}
            <div className="grid grid-cols-[26px_repeat(6,minmax(0,1fr))] items-center pb-1">
              <span className="text-center text-[10px] font-medium text-muted-foreground">弦</span>
              {stringNames.map((label, sIdx) => {
                const state = frets[sIdx];
                return (
                  <button
                    key={label}
                    type="button"
                    disabled={busy}
                    title={`点击切换 ${label} 弦为空弦(○)或静音(×)`}
                    onClick={() => toggleOpenMute(sIdx)}
                    className={`mx-auto flex h-8 w-full max-w-[38px] cursor-pointer flex-col items-center justify-center rounded-md border text-[11px] font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                      state === 0
                        ? "border-[var(--tint-border)] bg-accent text-accent-foreground"
                        : state === null
                          ? "border-transparent bg-transparent text-muted-foreground hover:border-border hover:bg-secondary/70"
                          : "border-transparent bg-transparent text-foreground/75 hover:border-border hover:bg-secondary/70"
                    }`}
                  >
                    <span className="leading-none">{state === 0 ? "○" : state === null ? "×" : "•"}</span>
                    <span className="mt-0.5 text-[10px] font-normal opacity-75">{label}</span>
                  </button>
                );
              })}
            </div>

            {/* Interactive Guitar Neck Grid (Nut + 6 Tapered Strings + 5 Fret Wires + Barre Capsules) */}
            <div className="custom-chord-neck" data-nut={baseFret === 1 ? "true" : undefined}>
              {Array.from({ length: visibleRows }, (_, rIdx) => {
                const fretNum = baseFret + rIdx;
                const rowBarres = barres.filter((b) => b.fret === fretNum);
                return (
                  <div key={fretNum} className="custom-chord-neck-row">
                    <span className="custom-chord-fret-label font-mono text-[11px] tabular-nums text-muted-foreground">
                      {fretNum}
                    </span>
                    <div className="custom-chord-neck-strings">
                      {rowBarres.map((barre) => {
                        const leftPct = ((barre.from + 0.5) / 6) * 100;
                        const widthPct = ((barre.to - barre.from) / 6) * 100;
                        return (
                          <span
                            key={`barre-${barre.fret}-${barre.from}-${barre.to}`}
                            aria-hidden="true"
                            className="custom-chord-barre"
                            style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                          />
                        );
                      })}
                      {stringNames.map((_, sIdx) => {
                        const active = frets[sIdx] === fretNum;
                        const inBarre = rowBarres.some((b) => sIdx >= b.from && sIdx <= b.to);
                        return (
                          <button
                            key={sIdx}
                            type="button"
                            disabled={busy}
                            aria-pressed={active}
                            aria-label={`${stringNames[sIdx]} ${fretNum} 品`}
                            onClick={() => toggleCell(sIdx, fretNum)}
                            className="custom-chord-node"
                            style={{ "--string-gauge": `${stringGauges[sIdx]}px` } as React.CSSProperties}
                          >
                            <span className="custom-chord-dot" data-active={active || undefined} data-barre={inBarre || undefined}>
                              {active && (fingers[sIdx] > 0 ? fingers[sIdx] : "")}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Finger Number Picker Row */}
            <div className="mt-2 grid grid-cols-[26px_repeat(6,minmax(0,1fr))] items-center gap-0.5">
              <span className="text-center text-[10px] text-muted-foreground">指</span>
              {stringNames.map((label, sIdx) => {
                const fretted = frets[sIdx] !== null && frets[sIdx]! > 0;
                return (
                  <button
                    key={label}
                    type="button"
                    disabled={busy || !fretted}
                    title={fretted ? "点击循环设置左手指法编号（1食/2中/3无名/4小）" : "先在该弦点按品位"}
                    onClick={() => cycleFinger(sIdx)}
                    className={`mx-auto h-6 w-full max-w-[38px] rounded-sm border font-mono text-[11px] font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                      fretted
                        ? "cursor-pointer border-border bg-card text-foreground hover:border-primary/40 hover:bg-accent"
                        : "border-transparent bg-transparent text-muted-foreground/35"
                    }`}
                  >
                    {fretted ? (fingers[sIdx] > 0 ? `${fingers[sIdx]}指` : "—") : "·"}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="custom-chord-preview flex flex-col gap-2">
            <ChordPreviewSvg name={name} frets={frets} fingers={fingers} baseFret={baseFret} />
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="w-full"
              disabled={busy || !hasSoundingString || nonstandardTuning}
              onClick={auditionCurrent}
            >
              <Volume2 className="size-3.5 text-[var(--brand-ink)]" aria-hidden="true" />试听按法
            </Button>
          </div>
        </div>

        {/* Power-user quick text entry synced with visual grid */}
        <div className="custom-chord-identify grid gap-1.5 text-xs" aria-label="按发声音辨认和弦">
          <p className="m-0 text-muted-foreground" role="status">
            {nonstandardTuning ? "本曲含非标准调弦。这里不按标准调弦猜名称或试听。"
              : !noteKey.includes(",") ? "先点要发声的弦和品位，即可按标准调弦识别名称。"
              : !analysis ? "正在辨认和弦…"
              : analysis.failed ? "暂时无法识别，仍可以手动填写名称。"
              : !chordNames.length ? "没有精确匹配，仍可以使用自己的和弦名称。"
              : initial ? "以下是按法可能的名称，谱上的名称不变。"
              : "选择一个名称，或保留自己输入的名字："}
          </p>
          {!!chordNames.length && <div className="flex flex-wrap gap-1.5">
            {chordNames.map(candidate => initial ? <span key={candidate} className="rounded border border-border px-2 py-1">{candidate}</span> :
              <Button key={candidate} type="button" size="xs" variant={name === candidate ? "default" : "outline"}
                aria-pressed={name === candidate} disabled={busy} onClick={() => setName(candidate)}>{candidate}</Button>)}
          </div>}
          {placementOnly && !nonstandardTuning && <label className="flex min-h-8 cursor-pointer items-center gap-2 text-xs">
            <input type="checkbox" className="size-4 shrink-0" checked={reuse} disabled={busy} onChange={e => setReuse(e.target.checked)} />
            同时加入常用候选（不会替换已有指法）
          </label>}
        </div>

        <div className="custom-chord-advanced">
          {compact && <button type="button" className="custom-chord-advanced-toggle text-sm" aria-expanded={advancedOpen}
            onClick={() => setAdvancedOpen((previous) => !previous)}>快捷品位文本</button>}
          <label className="custom-chord-text grid gap-1 text-xs" data-compact-closed={compact && !advancedOpen || undefined}>
          <span className="text-muted-foreground">{placementOnly ? "六弦到一弦，静音用 x；最多 24 品。" : "快捷品位文本（六弦到一弦，静音用 x，留空则只保存和弦名）"}</span>
          <Input
            placeholder="例如 x 3 2 0 3 3"
            disabled={busy}
            className="font-mono text-xs"
            value={textDraft}
            onChange={(event) => {
              const raw = event.target.value;
              setError("");
              setTextDraft(raw);
              if (!raw.trim()) {
                setFrets([null, null, null, null, null, null]);
                setFingers([0, 0, 0, 0, 0, 0]);
                return;
              }
              try {
                const parsed = parsePaletteFrets(raw);
                if (parsed) {
                  setFrets(parsed);
                  setBaseFret(initialBaseFret(parsed));
                }
              } catch {
                // Allow intermediate typing while editing text
              }
            }}
          />
          </label>
        </div>

        {error && <p role="alert" className="custom-chord-error m-0 text-xs text-destructive">{error}</p>}
        </div>

        <AddChordFooter
          busy={busy}
          disabledSave={busy || !name.trim() || Boolean(placementOnly && !hasSoundingString)}
          label={placementOnly ? "应用到这一处" : "保存到整库与当前谱"}
          fallbackClose={close}
        />
      </form>
    </StudioInspector>
  );
}
