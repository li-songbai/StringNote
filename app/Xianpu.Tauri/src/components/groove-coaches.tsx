import { useMemo, useState } from "react";
import { Compass, Layers, Sparkles, Target, Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import {
  buildCustomChordReharm,
  computeVoiceLedProgression,
  getJamTargetPitchClasses,
  jamPitchName,
  preferFlatsForTonic,
  resolveDefaultTemporaryKey,
  suggestChordReharmonizations,
  suggestProgressionUpgrades,
  type ChordReharmSuggestion,
  type JamTargetPitchClasses,
} from "@/theory-coaches";
import { pitchNames, type ScaleId } from "@/theory";
import type { ProgressionStep, Shape } from "@/theory-groove";

export type GrooveCoachTab = "none" | "reharm" | "voicelead" | "upgrade";

export interface GrooveCoachesProps {
  tab: GrooveCoachTab;
  steps: ProgressionStep[];
  selectedBar: number;
  onSelectBar: (index: number) => void;
  root: number;
  minor: boolean;
  tuning: number[];
  capo?: number;
  onApplySteps: (next: ProgressionStep[], label: string) => void;
  onPreviewShape: (shape: Shape | null) => void;
  onPlayChords: (chords: string[]) => void;
  onClose: () => void;
}

export function GrooveCoaches({
  tab,
  steps,
  selectedBar,
  onSelectBar,
  root,
  minor,
  tuning,
  capo = 0,
  onApplySteps,
  onPreviewShape,
  onPlayChords,
  onClose,
}: GrooveCoachesProps) {
  const safeIdx = Math.max(0, Math.min(selectedBar, Math.max(0, steps.length - 1)));
  const defaultTemp = useMemo(
    () => resolveDefaultTemporaryKey(steps, safeIdx, root, minor),
    [steps, safeIdx, root, minor],
  );
  const [tempKeyOverride, setTempKeyOverride] = useState<{ bar: number; pc: number; isMinor: boolean } | null>(null);
  const tempPc = tempKeyOverride?.bar === safeIdx ? tempKeyOverride.pc : defaultTemp.tempTonicPitch;
  const tempIsMinor = tempKeyOverride?.bar === safeIdx ? tempKeyOverride.isMinor : defaultTemp.tempIsMinor;
  const [customInput, setCustomInput] = useState("");

  const [vlLens, setVlLens] = useState<"triads234" | "triads123" | "triads345" | "shells">("triads234");
  const [vlAnchor, setVlAnchor] = useState(5);

  const reharmOptions = useMemo(
    () => (tab === "reharm" ? suggestChordReharmonizations(steps, safeIdx, root, minor, tempPc, tempIsMinor) : []),
    [tab, steps, safeIdx, root, minor, tempPc, tempIsMinor],
  );
  const customOption = useMemo(
    () => (tab === "reharm" && customInput.trim()
      ? buildCustomChordReharm(steps, safeIdx, customInput, root, minor, tempPc, tempIsMinor)
      : null),
    [tab, steps, safeIdx, customInput, root, minor, tempPc, tempIsMinor],
  );
  const voiceLed = useMemo(
    () => (tab === "voicelead" ? computeVoiceLedProgression(steps.map((s) => s.chord), tuning, capo, vlAnchor, vlLens) : []),
    [tab, steps, tuning, capo, vlAnchor, vlLens],
  );
  const upgrades = useMemo(
    () => (tab === "upgrade" ? suggestProgressionUpgrades(steps, root) : []),
    [tab, steps, root],
  );

  if (tab === "none" || !steps.length) return null;

  const renderReharmCard = (opt: ChordReharmSuggestion, key: string) => {
    const nextChord = steps[(opt.targetIndex + 1) % steps.length]?.chord;
    const previewList = [...opt.replacementSteps.map((s) => s.chord), ...(nextChord ? [nextChord] : [])];
    return (
      <div key={key} className="grid gap-1.5 rounded-xl border border-border bg-card p-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <strong className="text-foreground">{opt.label}</strong>
            <span className="rounded-full border border-[var(--tint-border)] bg-accent px-2 py-0.5 font-mono text-[11px] font-semibold text-accent-foreground">
              {opt.formulaBadge}
            </span>
          </div>
          <div className="flex gap-1.5">
            <Button type="button" size="xs" variant="outline" onClick={() => onPlayChords(previewList)}>试听衔接</Button>
            <Button type="button" size="xs" onClick={() => onApplySteps(opt.fullSteps, `已应用：${opt.label}`)}>应用到走向</Button>
          </div>
        </div>
        <p className="m-0 text-muted-foreground">{opt.reason}</p>
      </div>
    );
  };

  return (
    <div className="grid gap-3 rounded-xl border border-[var(--tint-border)] bg-accent/40 p-3.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold text-accent-foreground">
          {tab === "reharm" && <><Sparkles className="size-3.5" />离调编配教练 · 单小节临时首调重配</>}
          {tab === "voicelead" && <><Layers className="size-3.5" />同把位声部连接教练（Voice Leading）</>}
          {tab === "upgrade" && <><Wand2 className="size-3.5" />更顺滑 / 更丰富 · 一键进行润色</>}
        </div>
        <Button type="button" size="xs" variant="ghost" onClick={onClose}>收起面板</Button>
      </div>

      {tab === "reharm" && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-muted-foreground">
              目标小节
              <NativeSelect size="sm" value={safeIdx} onChange={(e) => onSelectBar(Number(e.target.value))}>
                {steps.map((s, idx) => (
                  <option key={`${s.chord}-${idx}`} value={idx}>第 {idx + 1} 格 · {s.chord} ({s.roman})</option>
                ))}
              </NativeSelect>
            </label>
            <label className="flex items-center gap-1.5 text-muted-foreground">
              临时首调
              <NativeSelect size="sm" value={tempPc} onChange={(e) => setTempKeyOverride({ bar: safeIdx, pc: Number(e.target.value), isMinor: tempIsMinor })}>
                {pitchNames.map((name, pc) => <option key={pc} value={pc}>{name}</option>)}
              </NativeSelect>
            </label>
            <NativeSelect size="sm" aria-label="临时首调大小调" value={tempIsMinor ? "minor" : "major"}
              onChange={(e) => setTempKeyOverride({ bar: safeIdx, pc: tempPc, isMinor: e.target.value === "minor" })}>
              <option value="major">大调</option>
              <option value="minor">小调</option>
            </NativeSelect>
            <div className="ml-auto flex min-w-[200px] flex-1 items-center gap-1.5 sm:max-w-xs">
              <Input value={customInput} placeholder="自定义拆拍，如 Gm7, C7" className="h-7 text-xs"
                onChange={(e) => setCustomInput(e.target.value)} />
            </div>
          </div>
          {customOption && renderReharmCard(customOption, "custom")}
          <div className="grid gap-2 md:grid-cols-2">
            {reharmOptions.map((opt, idx) => renderReharmCard(opt, `${opt.formulaBadge}-${idx}`))}
          </div>
        </>
      )}

      {tab === "voicelead" && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-muted-foreground">
              声部组
              <NativeSelect size="sm" value={vlLens} onChange={(e) => setVlLens(e.target.value as typeof vlLens)}>
                <option value="triads234">2-3-4 弦紧排三和弦</option>
                <option value="triads123">1-2-3 弦高把位三和弦</option>
                <option value="triads345">3-4-5 弦中低音三和弦</option>
                <option value="shells">爵士 R–3–7 壳和弦</option>
              </NativeSelect>
            </label>
            <label className="flex items-center gap-1.5 text-muted-foreground">
              锚定把位
              <NativeSelect size="sm" value={vlAnchor} onChange={(e) => setVlAnchor(Number(e.target.value))}>
                {[1, 3, 5, 7, 9, 10, 12].map((f) => <option key={f} value={f}>{f} 品附近</option>)}
              </NativeSelect>
            </label>
            <Button type="button" size="xs" className="ml-auto" disabled={!voiceLed.length}
              onClick={() => {
                const updated = steps.map((step, idx) => {
                  const found = voiceLed[idx];
                  return found ? { ...step, voicing: { frets: found.voicing.frets, tuning: [...tuning] } } : step;
                });
                onApplySteps(updated, `已将全进行把位锁定至 ${vlAnchor} 品附近同把位连接。`);
              }}>一键应用全套把位</Button>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {voiceLed.map((item, idx) => (
              <button key={`${item.chord}-${idx}`} type="button"
                onClick={() => { onPreviewShape(item.voicing.frets); onPlayChords([item.chord]); }}
                className="grid cursor-pointer gap-1 rounded-xl border border-border bg-card p-2.5 text-left transition hover:border-primary">
                <div className="flex items-center justify-between">
                  <strong className="text-sm text-foreground">{item.chord}</strong>
                  <span className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                    {idx === 0 ? "起点" : `移 ${item.shift} 品`}
                  </span>
                </div>
                <span className="text-[11px] font-medium" style={{ color: item.voicing.color }}>{item.voicing.badge}</span>
                <span className="font-mono text-[11px] text-muted-foreground">
                  {item.voicing.positionHint} · {item.voicing.frets.map((f) => f ?? "×").join(" ")}
                </span>
              </button>
            ))}
          </div>
        </>
      )}

      {tab === "upgrade" && (
        <div className="grid gap-2 md:grid-cols-2">
          {upgrades.length ? upgrades.map((item) => (
            <div key={item.kind} className="grid gap-2 rounded-xl border border-border bg-card p-3">
              <div className="flex items-center justify-between gap-2">
                <strong className="text-foreground">{item.title}</strong>
                <Button type="button" size="xs" onClick={() => onApplySteps(item.steps, `已应用：${item.title}`)}>应用方案</Button>
              </div>
              <p className="m-0 text-muted-foreground">{item.summary}</p>
              <div className="flex flex-wrap gap-1 font-mono text-[11px] text-primary">
                {item.steps.map((s, i) => <span key={i} className="rounded bg-accent px-1.5 py-0.5">{s.chord}</span>)}
              </div>
            </div>
          )) : <p className="m-0 text-muted-foreground">当前进行已相当平滑丰富，可尝试切换到「离调编配」探索跨调色彩。</p>}
        </div>
      )}
    </div>
  );
}

export function JamTargetPanel({
  activeChord,
  root,
  scaleId,
  onPlayPitchClass,
}: {
  activeChord: string;
  root: number;
  scaleId: ScaleId;
  onPlayPitchClass: (pc: number) => void;
}) {
  const pf = preferFlatsForTonic(root);
  const targets: JamTargetPitchClasses = useMemo(
    () => getJamTargetPitchClasses(activeChord, root, scaleId),
    [activeChord, root, scaleId],
  );

  return (
    <div className="grid gap-2 rounded-xl border border-border bg-card p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold text-foreground">
          <Target className="size-3.5 text-primary" />
          四色靶向音即兴面板 · 当前和弦 <span className="text-primary">{activeChord}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
          <span className="inline-flex items-center gap-1"><i className="inline-block size-2.5 rounded-full bg-red-500" />根音</span>
          <span className="inline-flex items-center gap-1"><i className="inline-block size-2.5 rounded-full bg-amber-500" />和弦内音</span>
          <span className="inline-flex items-center gap-1"><i className="inline-block size-2.5 rounded-full bg-sky-500" />色彩延伸音</span>
          <span className="inline-flex items-center gap-1"><Compass className="size-3" />点击试听落点</span>
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {targets.roots.map((pc) => (
          <button key={`r-${pc}`} type="button" onClick={() => onPlayPitchClass(pc)}
            className="cursor-pointer rounded-full border border-red-500/40 bg-red-500/15 px-2.5 py-0.5 font-semibold text-red-600 dark:text-red-300">
            根音 {jamPitchName(pc, pf)}
          </button>
        ))}
        {targets.chordTones.map((pc) => (
          <button key={`c-${pc}`} type="button" onClick={() => onPlayPitchClass(pc)}
            className="cursor-pointer rounded-full border border-amber-500/40 bg-amber-500/15 px-2.5 py-0.5 font-semibold text-amber-700 dark:text-amber-300">
            内音 {jamPitchName(pc, pf)}
          </button>
        ))}
        {targets.colorTones.map((pc) => (
          <button key={`s-${pc}`} type="button" onClick={() => onPlayPitchClass(pc)}
            className="cursor-pointer rounded-full border border-sky-500/40 bg-sky-500/15 px-2.5 py-0.5 font-medium text-sky-700 dark:text-sky-300">
            色彩 {jamPitchName(pc, pf)}
          </button>
        ))}
      </div>
    </div>
  );
}
