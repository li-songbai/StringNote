import { useEffect, useState } from "react";
import { ChevronDown, FolderOpen, Sparkles } from "lucide-react";
import type {
  AmpMode,
  BuiltinIrInfo,
  DelaySubdivision,
  Sf2PresetInfo,
  ToneAssetMeta,
  ToneMacro,
  TonePresetSpec,
} from "@/api/tone-types";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { applyMacroToPreset, clonePreset } from "@/services/tone-service";
import { ToneSourceTab } from "./tone-source-tab";

type AdvancedTab = "eq" | "amp" | "perf" | "source";

function ParamSlider({
  label,
  value,
  min,
  max,
  step,
  display,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display: string;
  onChange: (next: number) => void;
}) {
  return (
    <div className="grid grid-cols-[76px_minmax(0,1fr)_52px] items-center gap-2.5 text-xs">
      <span className="truncate font-medium text-foreground">{label}</span>
      <Slider
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={[value]}
        onValueChange={([v]) => { if (typeof v === "number") onChange(v); }}
      />
      <span className="text-right font-mono text-[11px] tabular-nums text-muted-foreground">{display}</span>
    </div>
  );
}

export interface ToneControlsProps {
  draft: TonePresetSpec;
  assets: ToneAssetMeta[];
  builtinIrs: BuiltinIrInfo[];
  sf2Programs: Sf2PresetInfo[];
  sf2ProgramsAssetId: string | null;
  inspectingSf2: boolean;
  readOnly: boolean;
  onChange: (next: TonePresetSpec) => void;
  onInspectSourceSf2: (assetId: string, autoAlign?: boolean) => void;
  onImportIr: () => void;
  onImportNam: () => void;
  onImportSf2: () => void;
}

export function ToneControls({
  draft,
  assets,
  builtinIrs,
  sf2Programs,
  sf2ProgramsAssetId,
  inspectingSf2,
  readOnly,
  onChange,
  onInspectSourceSf2,
  onImportIr,
  onImportNam,
  onImportSf2,
}: ToneControlsProps) {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [tab, setTab] = useState<AdvancedTab>("eq");
  const isElectric = draft.category === "electric" || draft.category === "overdrive";
  const sf2Assets = assets.filter((a) => a.kind === "sf2");
  const irAssets = assets.filter((a) => a.kind === "ir");
  const namAssets = assets.filter((a) => a.kind === "nam");

  useEffect(() => {
    if (advancedOpen && tab === "source" && !inspectingSf2 && sf2ProgramsAssetId !== draft.source.assetId) {
      onInspectSourceSf2(draft.source.assetId);
    }
  }, [advancedOpen, tab, inspectingSf2, sf2ProgramsAssetId, draft.source.assetId, onInspectSourceSf2]);

  const updateMacro = (patch: Partial<ToneMacro>) => onChange(applyMacroToPreset(draft, patch));
  const patchDraft = (mutate: (next: TonePresetSpec) => void) => {
    const next = clonePreset(draft);
    mutate(next);
    onChange(next);
  };

  return (
    <div className="grid gap-3">
      <div className="grid gap-2.5 rounded-xl border border-border/80 bg-card p-3">
        <div className="flex items-center justify-between gap-2">
          <strong className="text-xs font-semibold text-foreground">基础调节</strong>
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-muted-foreground">
            <span>效果旁通</span>
            <Switch
              checked={draft.dsp.bypass}
              onCheckedChange={(checked) => patchDraft((n) => { n.dsp.bypass = checked; })}
            />
          </label>
        </div>
        {draft.dsp.bypass && (
          <div className="rounded-md border border-amber-500/35 bg-amber-500/10 px-2.5 py-1 text-[11px] text-amber-800 dark:text-amber-200">
            效果旁通已开启：当前试听跳过 EQ / 音箱 / IR / 混响，关闭旁通后下方调节立即生效。
          </div>
        )}
        <div className={draft.dsp.bypass ? "grid gap-2.5 opacity-60 transition-opacity" : "grid gap-2.5"}>
        <ParamSlider label="明亮度" value={draft.dsp.macro.brightness} min={0} max={1} step={0.01}
          display={`${Math.round(draft.dsp.macro.brightness * 100)}`} onChange={(v) => updateMacro({ brightness: v })} />
        <ParamSlider label="箱体厚度" value={draft.dsp.macro.body} min={0} max={1} step={0.01}
          display={`${Math.round(draft.dsp.macro.body * 100)}`} onChange={(v) => updateMacro({ body: v })} />
        <ParamSlider label="拨弦力度" value={draft.dsp.macro.dynamics} min={0} max={1} step={0.01}
          display={`${Math.round(draft.dsp.macro.dynamics * 100)}`} onChange={(v) => updateMacro({ dynamics: v })} />
        <ParamSlider label="空间感" value={draft.dsp.macro.space} min={0} max={1} step={0.01}
          display={`${Math.round(draft.dsp.macro.space * 100)}`} onChange={(v) => updateMacro({ space: v })} />
        {isElectric && (
          <ParamSlider label="驱动失真" value={draft.dsp.macro.drive} min={0} max={1} step={0.01}
            display={`${Math.round(draft.dsp.macro.drive * 100)}`} onChange={(v) => updateMacro({ drive: v })} />
        )}
        </div>
      </div>

      <div className="rounded-xl border border-border/80 bg-card">
        <button
          type="button"
          className="flex w-full items-center justify-between px-3 py-2.5 text-xs font-semibold text-foreground"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen((v) => !v)}
        >
          <span className="inline-flex items-center gap-1.5">
            <Sparkles className="size-3.5 text-primary" aria-hidden="true" />高级调节（EQ / 箱体 IR / NAM / 演奏 / SF2）
          </span>
          <ChevronDown className={`size-4 transition-transform ${advancedOpen ? "rotate-180" : ""}`} aria-hidden="true" />
        </button>

        {advancedOpen && (
          <div className="grid gap-3 border-t border-border/70 p-3">
            <div className="flex flex-wrap gap-1" role="tablist">
              {([["eq", "均衡与空间"], ["amp", "音箱 · IR · NAM"], ["perf", "演奏手感"], ["source", "音源与采样"]] as const).map(([id, label]) => (
                <Button key={id} type="button" size="xs" role="tab" aria-selected={tab === id}
                  variant={tab === id ? "secondary" : "ghost"} className="h-7 rounded-lg px-2.5 text-xs"
                  onClick={() => setTab(id)}>
                  {label}
                </Button>
              ))}
            </div>

            {tab === "eq" && (
              <div className="grid gap-2">
                <ParamSlider label="低切 HPF" value={draft.dsp.eq.hpfHz} min={30} max={180} step={2}
                  display={`${Math.round(draft.dsp.eq.hpfHz)} Hz`} onChange={(v) => patchDraft((n) => { n.dsp.legacyClassic = false; n.dsp.eq.hpfHz = v; })} />
                <ParamSlider label="低频" value={draft.dsp.eq.lowDb} min={-10} max={10} step={0.5}
                  display={`${draft.dsp.eq.lowDb > 0 ? "+" : ""}${draft.dsp.eq.lowDb.toFixed(1)} dB`} onChange={(v) => patchDraft((n) => { n.dsp.legacyClassic = false; n.dsp.eq.lowDb = v; })} />
                <ParamSlider label="中频频点" value={draft.dsp.eq.midHz} min={180} max={2200} step={20}
                  display={`${Math.round(draft.dsp.eq.midHz)} Hz`} onChange={(v) => patchDraft((n) => { n.dsp.legacyClassic = false; n.dsp.eq.midHz = v; })} />
                <ParamSlider label="中频增益" value={draft.dsp.eq.midDb} min={-10} max={10} step={0.5}
                  display={`${draft.dsp.eq.midDb > 0 ? "+" : ""}${draft.dsp.eq.midDb.toFixed(1)} dB`} onChange={(v) => patchDraft((n) => { n.dsp.legacyClassic = false; n.dsp.eq.midDb = v; })} />
                <ParamSlider label="高频" value={draft.dsp.eq.highDb} min={-10} max={10} step={0.5}
                  display={`${draft.dsp.eq.highDb > 0 ? "+" : ""}${draft.dsp.eq.highDb.toFixed(1)} dB`} onChange={(v) => patchDraft((n) => { n.dsp.legacyClassic = false; n.dsp.eq.highDb = v; })} />
                <ParamSlider label="存在感" value={draft.dsp.eq.presenceDb} min={-10} max={10} step={0.5}
                  display={`${draft.dsp.eq.presenceDb > 0 ? "+" : ""}${draft.dsp.eq.presenceDb.toFixed(1)} dB`} onChange={(v) => patchDraft((n) => { n.dsp.legacyClassic = false; n.dsp.eq.presenceDb = v; })} />
                <ParamSlider label="光学压缩" value={draft.dsp.compressor.amount} min={0} max={1} step={0.02}
                  display={`${Math.round(draft.dsp.compressor.amount * 100)}%`} onChange={(v) => patchDraft((n) => { n.dsp.legacyClassic = false; n.dsp.compressor.amount = v; })} />
                <ParamSlider label="立体声宽" value={draft.dsp.stereoWidth} min={0} max={1} step={0.02}
                  display={`${Math.round(draft.dsp.stereoWidth * 100)}%`} onChange={(v) => patchDraft((n) => { n.dsp.legacyClassic = false; n.dsp.stereoWidth = v; })} />
                <ParamSlider label="混响量" value={draft.dsp.reverb.mix} min={0} max={0.8} step={0.02}
                  display={`${Math.round(draft.dsp.reverb.mix * 100)}%`} onChange={(v) => patchDraft((n) => { n.dsp.legacyClassic = false; n.dsp.reverb.mix = v; })} />
                <ParamSlider label="房间大小" value={draft.dsp.reverb.roomSize} min={0.15} max={0.92} step={0.02}
                  display={`${Math.round(draft.dsp.reverb.roomSize * 100)}%`} onChange={(v) => patchDraft((n) => { n.dsp.legacyClassic = false; n.dsp.reverb.roomSize = v; })} />
              </div>
            )}

            {tab === "amp" && (
              <div className="grid gap-2.5">
                <div className="grid gap-1.5 text-xs sm:grid-cols-2">
                  <label className="grid gap-1">
                    <span className="text-muted-foreground">音箱前级模式</span>
                    <select
                      className="h-8 rounded-lg border border-border bg-secondary/40 px-2 text-xs text-foreground"
                      value={draft.dsp.amp.mode}
                      onChange={(e) => patchDraft((n) => { n.dsp.legacyClassic = false; n.dsp.amp.mode = e.target.value as AmpMode; })}
                    >
                      <option value="off">关闭（纯原声）</option>
                      <option value="clean">纯净清音（Clean）</option>
                      <option value="edge">布鲁斯微过载（Edge）</option>
                      <option value="crunch">英式摇滚（Crunch）</option>
                      <option value="lead">紧实高增益（Lead）</option>
                      <option value="nam">外挂神经网络音箱（.nam）</option>
                    </select>
                  </label>
                  <label className="grid gap-1">
                    <span className="text-muted-foreground">箱体 / 琴体 IR</span>
                    <select
                      className="h-8 rounded-lg border border-border bg-secondary/40 px-2 text-xs text-foreground"
                      value={draft.dsp.cabinetIr.assetId ?? ""}
                      onChange={(e) => patchDraft((n) => { n.dsp.legacyClassic = false; n.dsp.cabinetIr.assetId = e.target.value || null; })}
                    >
                      <option value="">关闭 IR 卷积</option>
                      <optgroup label="内置精选 IR">
                        {builtinIrs.map((ir) => <option key={ir.id} value={ir.id}>{ir.name}</option>)}
                      </optgroup>
                      {irAssets.length > 0 && (
                        <optgroup label="已导入外挂 .wav IR">
                          {irAssets.map((ir) => <option key={ir.id} value={ir.id}>{ir.name} ({ir.summary})</option>)}
                        </optgroup>
                      )}
                    </select>
                  </label>
                </div>

                {draft.dsp.amp.mode === "nam" && (
                  <label className="grid gap-1 text-xs">
                    <span className="text-muted-foreground">已导入 .nam 模型</span>
                    <select
                      className="h-8 rounded-lg border border-border bg-secondary/40 px-2 text-xs text-foreground"
                      value={draft.dsp.amp.namAssetId ?? ""}
                      onChange={(e) => patchDraft((n) => { n.dsp.amp.namAssetId = e.target.value || null; })}
                    >
                      <option value="">请选择 .nam 音箱模型（未选时回退内置过载）</option>
                      {namAssets.map((nam) => <option key={nam.id} value={nam.id}>{nam.name} ({nam.summary})</option>)}
                    </select>
                  </label>
                )}

                <div className="flex flex-wrap gap-1.5">
                  <Button type="button" size="xs" variant="outline" disabled={readOnly} onClick={onImportIr}>
                    <FolderOpen className="size-3" aria-hidden="true" />导入 .wav 箱体/琴体 IR
                  </Button>
                  <Button type="button" size="xs" variant="outline" disabled={readOnly} onClick={onImportNam}>
                    <FolderOpen className="size-3" aria-hidden="true" />导入 .nam 音箱模型
                  </Button>
                </div>

                <ParamSlider label="IR 混合度" value={draft.dsp.cabinetIr.mix} min={0} max={1} step={0.02}
                  display={`${Math.round(draft.dsp.cabinetIr.mix * 100)}%`} onChange={(v) => patchDraft((n) => { n.dsp.legacyClassic = false; n.dsp.cabinetIr.mix = v; })} />
                <ParamSlider label="前级增益" value={draft.dsp.amp.gain} min={0} max={1} step={0.02}
                  display={`${Math.round(draft.dsp.amp.gain * 100)}%`} onChange={(v) => patchDraft((n) => { n.dsp.legacyClassic = false; n.dsp.amp.gain = v; })} />
                <ParamSlider label="音箱音色" value={draft.dsp.amp.tone} min={0} max={1} step={0.02}
                  display={`${Math.round(draft.dsp.amp.tone * 100)}%`} onChange={(v) => patchDraft((n) => { n.dsp.legacyClassic = false; n.dsp.amp.tone = v; })} />
                <ParamSlider label="合唱量" value={draft.dsp.modulation.chorusMix} min={0} max={0.8} step={0.02}
                  display={`${Math.round(draft.dsp.modulation.chorusMix * 100)}%`} onChange={(v) => patchDraft((n) => { n.dsp.legacyClassic = false; n.dsp.modulation.chorusMix = v; })} />
                <ParamSlider label="延迟量" value={draft.dsp.modulation.delayMix} min={0} max={0.7} step={0.02}
                  display={`${Math.round(draft.dsp.modulation.delayMix * 100)}%`} onChange={(v) => patchDraft((n) => { n.dsp.legacyClassic = false; n.dsp.modulation.delayMix = v; })} />
                {draft.dsp.modulation.delayMix > 0.01 && (
                  <label className="flex items-center justify-between text-xs">
                    <span className="text-muted-foreground">延迟拍速时值</span>
                    <select
                      className="h-7 rounded-md border border-border bg-secondary/40 px-2 text-xs text-foreground"
                      value={draft.dsp.modulation.delaySubdivision}
                      onChange={(e) => patchDraft((n) => { n.dsp.modulation.delaySubdivision = e.target.value as DelaySubdivision; })}
                    >
                      <option value="quarter">四分音符</option>
                      <option value="dotted8">附点八分</option>
                      <option value="eighth">八分音符</option>
                      <option value="triplet">三连音</option>
                    </select>
                  </label>
                )}
              </div>
            )}

            {tab === "perf" && (
              <div className="grid gap-2.5">
                <label className="flex cursor-pointer items-center justify-between gap-2 text-xs">
                  <div>
                    <div className="font-medium text-foreground">异弦自然延音（推荐）</div>
                    <div className="text-[11px] text-muted-foreground">弹分解和弦时保留其他弦自然余震，仅同弦复拨/休止/制音才截断。</div>
                  </div>
                  <Switch
                    checked={draft.performance.sustainMode === "natural_ring"}
                    onCheckedChange={(checked) => patchDraft((n) => { n.performance.sustainMode = checked ? "natural_ring" : "strict_written"; })}
                  />
                </label>
                <label className="flex cursor-pointer items-center justify-between gap-2 text-xs">
                  <div>
                    <div className="font-medium text-foreground">同音防机械轮替（Neighbor-Zone RR）</div>
                    <div className="text-[11px] text-muted-foreground">连续拨同一音高时微调采样借位与力度起伏，消除机关枪感。</div>
                  </div>
                  <Switch
                    checked={draft.performance.roundRobin}
                    onCheckedChange={(checked) => patchDraft((n) => { n.performance.roundRobin = checked; })}
                  />
                </label>
                <ParamSlider label="拨弦基准力" value={draft.performance.pickIntensity} min={0.1} max={0.95} step={0.02}
                  display={`${Math.round(draft.performance.pickIntensity * 100)}%`} onChange={(v) => patchDraft((n) => { n.performance.pickIntensity = v; })} />
                <ParamSlider label="力度层次感" value={draft.performance.velocitySpread} min={0} max={1} step={0.02}
                  display={`${Math.round(draft.performance.velocitySpread * 100)}%`} onChange={(v) => patchDraft((n) => { n.performance.velocitySpread = v; })} />
                <ParamSlider label="扫弦紧凑度" value={draft.performance.strumTightness} min={0} max={1} step={0.02}
                  display={`${Math.round(draft.performance.strumTightness * 100)}%`} onChange={(v) => patchDraft((n) => { n.performance.strumTightness = v; })} />
                <ParamSlider label="闷音阻尼深" value={draft.performance.palmMuteDepth} min={0.1} max={1} step={0.02}
                  display={`${Math.round(draft.performance.palmMuteDepth * 100)}%`} onChange={(v) => patchDraft((n) => { n.performance.palmMuteDepth = v; })} />
              </div>
            )}

            {tab === "source" && (
              <ToneSourceTab
                draft={draft}
                sf2Assets={sf2Assets}
                sf2Programs={sf2Programs}
                inspectingSf2={inspectingSf2}
                readOnly={readOnly}
                onSelectAsset={(assetId, sha256) =>
                  patchDraft((n) => {
                    n.source.assetId = assetId;
                    n.source.kind = assetId.startsWith("builtin:") ? "builtin" : "external";
                    n.source.assetSha256 = sha256;
                    n.source.bank = 0;
                    n.source.program = assetId === "builtin:steel" ? 25 : assetId === "builtin:nylon" ? 24 : 0;
                  })
                }
                onSelectProgram={(bank, program) => patchDraft((n) => { n.source.bank = bank; n.source.program = program; })}
                onInspectSourceSf2={onInspectSourceSf2}
                onImportSf2={onImportSf2}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}
