import { invoke } from "@tauri-apps/api/core";
import { useRef } from "react";
import { Guitar, Play, RotateCcw, SlidersHorizontal, Volume2, VolumeX } from "lucide-react";
import type { ToneSource } from "@/api/studio-types";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { clearGuitarSampleCache } from "@/guitar-sample-bank";
import { saveAutoTabClickPreference } from "@/services/preferences";
import {
  guitarTones,
  practiceVolumeDefaults,
  readPracticeVolume,
  resetPracticeVolumes,
  savePracticeVolume,
  usePracticeVolumes,
  type GuitarTone,
  type Message,
} from "@/session";

export function SettingsAudioSection({
  busy,
  autoTabClick,
  setAutoTabClick,
  studioTone,
  setStudioTone,
  toneSources,
  perform,
  message,
  changeSoundFont,
  onOpenToneStudio,
}: {
  busy: boolean;
  autoTabClick: boolean;
  setAutoTabClick: (enabled: boolean) => void;
  studioTone?: boolean;
  setStudioTone: (enabled: boolean) => void;
  toneSources: ToneSource[];
  perform: <T>(task: () => Promise<T>) => Promise<T | undefined>;
  message: Message;
  changeSoundFont: (tone: GuitarTone, reset?: boolean) => void;
  onOpenToneStudio?: () => void;
}) {
  const prevVolumes = useRef<Record<"audition" | "backing" | "metronome", number>>({ ...practiceVolumeDefaults });
  const auditionVolume = usePracticeVolumes((value) => value.audition);
  const backingVolume = usePracticeVolumes((value) => value.backing);
  const metronomeVolume = usePracticeVolumes((value) => value.metronome);

  return (
    <>
      <section className="settings-card">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3>独立混音台</h3>
            <p className="mt-0.5">全应用统一调节吉他（含试听、练功示范音与练耳）、伴奏与节拍器音量，即时生效。</p>
          </div>
          <Button type="button" size="xs" variant="ghost" className="text-xs text-muted-foreground hover:text-foreground"
            onClick={() => { resetPracticeVolumes(); message("已恢复默认音量配比。"); }}>
            <RotateCcw className="size-3.5" aria-hidden="true" />重置默认
          </Button>
        </div>
        <div className="grid gap-3 pt-1" aria-label="独立音量">
          {([["audition", "吉他", auditionVolume], ["backing", "伴奏音频", backingVolume], ["metronome", "节拍器", metronomeVolume]] as const).map(([channel, label, volume]) => (
            <div key={channel} className="settings-volume-row grid grid-cols-[28px_68px_minmax(0,1fr)_44px] items-center gap-2.5 text-[13px]">
              <Button type="button" size="xs" variant="ghost" className="h-7 w-7 rounded-lg p-0"
                aria-label={volume === 0 ? `取消${label}静音` : `静音${label}`}
                onClick={() => {
                  if (volume > 0) { prevVolumes.current[channel] = volume; savePracticeVolume(channel, 0); }
                  else savePracticeVolume(channel, prevVolumes.current[channel] || practiceVolumeDefaults[channel]);
                }}>
                {volume === 0 ? <VolumeX className="size-4 text-muted-foreground" aria-hidden="true" /> : <Volume2 className="size-4 text-primary" aria-hidden="true" />}
              </Button>
              <span className="font-medium text-foreground">{label}</span>
              <Slider aria-label={label} min={0} max={100} value={[volume]} aria-valuetext={`${volume}%`}
                onValueChange={([next]) => {
                  if (typeof next === "number") { if (next > 0) prevVolumes.current[channel] = next; savePracticeVolume(channel, next); }
                }} />
              <span className="text-right font-mono text-xs font-semibold tabular-nums text-muted-foreground" aria-hidden="true">{volume}%</span>
            </div>
          ))}
        </div>
      </section>

      <section className="settings-card">
        <div>
          <h3>播放与音效偏好</h3>
          <p className="mt-0.5">控制试听自动跟拍和吉他音箱箱体声学润色。</p>
        </div>
        <div className="divide-y divide-border/70 rounded-xl border border-border/80 bg-secondary/45 px-3.5">
          <label className="flex cursor-pointer items-center justify-between gap-4 py-3">
            <div>
              <div className="text-[13px] font-medium text-foreground">试听六线谱或播放伴奏时自动跟拍</div>
              <div className="mt-0.5 text-xs text-muted-foreground">同步混入节拍器木鱼提示，方便对准节奏练习。</div>
            </div>
            <Switch checked={autoTabClick} onCheckedChange={(checked) => { setAutoTabClick(checked); saveAutoTabClickPreference(checked); }} />
          </label>
          <label className="flex cursor-pointer items-center justify-between gap-4 py-3">
            <div>
              <div className="text-[13px] font-medium text-foreground">音箱与箱体润色</div>
              <div className="mt-0.5 text-xs text-muted-foreground">作用于原版经典音色与旧自定义槽（音色中心新预设由各自效果链独立控制）。</div>
            </div>
            <Switch checked={studioTone ?? false} disabled={busy || studioTone === undefined}
              onCheckedChange={(enabled) => {
                void perform(async () => {
                  setStudioTone(await invoke<boolean>("set_studio_tone", { enabled }));
                  clearGuitarSampleCache();
                  message("音箱与箱体润色设置已保存，下次试听生效。");
                });
              }} />
          </label>
        </div>
      </section>

      {onOpenToneStudio && (
        <section className="settings-card">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3>音色中心与实时调音台</h3>
              <p className="mt-0.5">
                内置 10 套精品吉他预设、实时 EQ / 箱体 IR / 过载 / 演奏手感调节、等响 A/B 对比，以及 .sf2 / .wav IR / .nam / .xianpu-tone.zip 外挂音色管理。
              </p>
            </div>
            <Button type="button" size="sm" variant="default" disabled={busy} onClick={onOpenToneStudio}>
              <SlidersHorizontal className="size-3.5" aria-hidden="true" />打开音色中心
            </Button>
          </div>
        </section>
      )}

      <section className="settings-card">
        <div>
          <h3>四路快捷 SoundFont 兼容槽位</h3>
          <p className="mt-0.5">全应用写谱、指板、练功房、律动与练耳统一共用以下四套音色，可自由替换自定义 .sf2 文件。</p>
        </div>
        <div className="grid gap-2.5 sm:grid-cols-2">
          {guitarTones.map(({ value, label }, index) => {
            const state = toneSources[index];
            return (
              <div key={value} className="flex flex-col justify-between gap-2.5 rounded-xl border border-border/80 bg-secondary/45 p-3">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-foreground">
                      <Guitar className="size-3.5 text-primary" aria-hidden="true" />
                      {label}
                    </span>
                    <span className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                      state?.source ? "bg-accent text-accent-foreground" : "bg-card text-muted-foreground"
                    }`}>{state?.source ? "自定义" : "内置"}</span>
                  </div>
                  <div className="mt-1 truncate text-xs text-muted-foreground" title={state?.source ?? "内置音色"}>
                    {state?.source ?? "内置原声采样"}
                  </div>
                  {state?.problem && <div className="mt-1 text-[11.5px] text-destructive">上次载入失败，已回退内置：{state.problem}</div>}
                </div>
                <div className="flex items-center gap-1.5 pt-0.5">
                  <Button type="button" size="xs" variant="outline" className="h-7 rounded-lg bg-card px-2.5 text-xs"
                    onClick={() => {
                      if (readPracticeVolume("audition") === 0) { message("吉他当前已静音，请先调高上方「吉他」音量后再试听。"); return; }
                      void invoke("audition_score_chord", { frets: [null, 3, 2, 0, 1, 0], capo: "", tone: value })
                        .catch((error) => message(String(error), true));
                    }}>
                    <Play className="size-3" aria-hidden="true" />试听
                  </Button>
                  <Button type="button" size="xs" variant="outline" className="h-7 rounded-lg bg-card px-2.5 text-xs" disabled={busy}
                    onClick={() => changeSoundFont(value)}>替换 .sf2</Button>
                  {(state?.source || state?.problem) && (
                    <Button type="button" size="xs" variant="ghost" className="ml-auto h-7 px-2 text-xs text-muted-foreground" disabled={busy}
                      onClick={() => changeSoundFont(value, true)}>恢复</Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </>
  );
}
