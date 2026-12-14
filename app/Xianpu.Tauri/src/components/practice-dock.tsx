import { invoke } from "@tauri-apps/api/core";
import { Suspense, lazy, useRef, useState } from "react";
import type { ChangeEvent, Dispatch, SetStateAction } from "react";
import { Maximize2, Minimize2, Music, RotateCcw, Volume2, VolumeX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { Metronome } from "@/components/metronome";
import {
  practiceVolumeDefaults,
  savePracticeVolume,
  usePracticeVolumes,
  useSession,
  type BackingInfo,
  type GuitarTone,
  type Message,
  type OpenScore,
} from "@/session";
import type { DesktopTrayState, LibrarySummary } from "@/api/studio-types";

const Backing = lazy(() => import("@/components/backing").then((m) => ({ default: m.Backing })));

export interface PracticeDockProps {
  current: OpenScore | null;
  rows: LibrarySummary[];
  busy: boolean;
  openedVersion: number;
  composeTone: GuitarTone;
  autoTabClick: boolean;
  practiceScroll: boolean;
  setPracticeScroll: Dispatch<SetStateAction<boolean>>;
  practiceMixerOpen: boolean;
  setPracticeMixerOpen: Dispatch<SetStateAction<boolean>>;
  practiceMeterPortal: HTMLDivElement | null;
  desktopTray?: DesktopTrayState;
  practiceFullscreen: boolean;
  onChangeFullscreen: (enabled: boolean) => void;
  onOpenTuner: () => void;
  onAttachBacking: (event: ChangeEvent<HTMLInputElement>) => void;
  onDetachBacking: () => void;
  onExportPack: () => void;
  onExitPractice: () => void;
  perform: <T>(action: () => Promise<T>) => Promise<T | undefined>;
  message: Message;
}

export function PracticeDock({
  current,
  rows,
  busy,
  openedVersion,
  composeTone,
  autoTabClick,
  practiceScroll,
  setPracticeScroll,
  practiceMixerOpen,
  setPracticeMixerOpen,
  practiceMeterPortal,
  desktopTray,
  practiceFullscreen,
  onChangeFullscreen,
  onOpenTuner,
  onAttachBacking,
  onDetachBacking,
  onExportPack,
  onExitPractice,
  perform,
  message,
}: PracticeDockProps) {
  const [practiceVolumePortal, setPracticeVolumePortal] = useState<HTMLDivElement | null>(null);
  const [practiceMeterButtonPortal, setPracticeMeterButtonPortal] = useState<HTMLDivElement | null>(null);
  const auditionVolume = usePracticeVolumes((value) => value.audition);
  const prevAudition = useRef<number>(practiceVolumeDefaults.audition);
  const score = current?.score;

  return (
    <section className="practice-dock" aria-label="练琴专注模式">
      <div className="practice-dock-primary">
        <span className="practice-dock-caption"><Music aria-hidden="true" />练琴专注模式</span>
        <Button type="button" className="practice-dock-button practice-dock-scroll" variant="outline"
          disabled={!current} aria-pressed={practiceScroll}
          title={current?.backing ? "自动滚屏；空格键控制伴奏" : "自动滚屏；空格键可开始或暂停"}
          onClick={() => setPracticeScroll((active) => !active)}>
          {practiceScroll ? "暂停滚屏" : "滚屏"}
        </Button>
        {current?.backing ? (
          <div ref={setPracticeMeterButtonPortal} />
        ) : (
          <Metronome key={openedVersion} scoreBpm={score?.Bpm} message={message}
            meterPortal={practiceMeterPortal} volumePortal={practiceVolumePortal} />
        )}
        <div className="practice-volume-slot">
          <Button type="button" className="practice-dock-button" variant="outline"
            aria-expanded={practiceMixerOpen} onClick={() => setPracticeMixerOpen((open) => !open)}>音量</Button>
          {practiceMixerOpen && (
            <div className="practice-volume-panel" aria-label="练琴音量">
              <div className="flex items-center gap-2 text-xs">
                <Button type="button" size="xs" variant="ghost" className="h-6 w-6 shrink-0 p-0"
                  aria-label={auditionVolume === 0 ? "取消吉他试听静音" : "静音吉他试听"}
                  onClick={() => {
                    if (auditionVolume > 0) {
                      prevAudition.current = auditionVolume;
                      savePracticeVolume("audition", 0);
                    } else {
                      savePracticeVolume("audition", prevAudition.current || practiceVolumeDefaults.audition);
                    }
                  }}>
                  {auditionVolume === 0 ? <VolumeX className="size-3.5 text-muted-foreground" /> : <Volume2 className="size-3.5" />}
                </Button>
                <span className="shrink-0">吉他试听</span>
                <Slider className="flex-1" aria-label="吉他试听音量" min={0} max={100} value={[auditionVolume]}
                  onValueChange={([next]) => {
                    if (typeof next === "number") {
                      if (next > 0) prevAudition.current = next;
                      savePracticeVolume("audition", next);
                    }
                  }} />
                <span className="w-8 text-right font-mono text-[11px] tabular-nums text-muted-foreground">{auditionVolume}%</span>
              </div>
              <div className="practice-volume-controls" ref={setPracticeVolumePortal} />
              <div className="flex justify-end border-t border-border pt-1.5">
                <Button type="button" size="xs" variant="ghost" className="text-[11px] text-muted-foreground"
                  onClick={() => {
                    savePracticeVolume("audition", practiceVolumeDefaults.audition);
                    savePracticeVolume("backing", practiceVolumeDefaults.backing);
                    savePracticeVolume("metronome", practiceVolumeDefaults.metronome);
                  }}>
                  <RotateCcw className="size-3" />重置默认音量
                </Button>
              </div>
            </div>
          )}
        </div>
        <Button type="button" className="practice-dock-button" variant="outline" onClick={onOpenTuner}>调音</Button>
        {current && (
          <label className="picker practice-dock-button practice-audio-picker">
            {current.backing ? "更换伴奏" : "绑定伴奏"}
            <input type="file" aria-label={current.backing ? "更换伴奏" : "绑定伴奏"} accept=".wav,.mp3,.flac,.ogg,.m4a,.mp4"
              disabled={busy} onChange={onAttachBacking} />
          </label>
        )}
        {desktopTray?.practiceFullscreen && (
          <Button type="button" className="practice-dock-button" variant="outline"
            aria-pressed={practiceFullscreen} title={practiceFullscreen ? "退出全屏（F11 / Esc）" : "全屏看谱（F11）"}
            onClick={() => onChangeFullscreen(!practiceFullscreen)}>
            {practiceFullscreen ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
            {practiceFullscreen ? "退出全屏" : "全屏"}
          </Button>
        )}
        <Button type="button" className="practice-dock-button" variant="outline" title="回到写谱编曲（F5）"
          onClick={onExitPractice}>退出练琴</Button>
      </div>

      {current?.backing && (
        <Suspense fallback={null}>
          <Backing key={openedVersion} info={current.backing} message={message}
            scoreId={current.id} revision={current.revision}
            sections={current.score.ShowTabSections === false ? [] : current.score.TabSections}
            songTitle={current.score.Title.trim() || rows.find((row) => row.id === current.id)?.title}
            defaultTone={composeTone}
            volumePortal={practiceVolumePortal} meterPortal={practiceMeterPortal} meterButtonPortal={practiceMeterButtonPortal}
            onDetach={onDetachBacking} autoClick={autoTabClick}
            saveSettings={async (bpm, syncOffset, loopRange, speedRatio) => {
              const saved = await perform(async () => {
                const selected = useSession.getState().current;
                if (!selected || selected.id !== current.id || !selected.backing) throw new Error("当前曲谱已切换。");
                const [revision, backing] = await invoke<[number, BackingInfo]>("save_practice_settings", {
                  request: { id: selected.id, revision: selected.revision, bpm, syncOffset, loopRange, speedRatio },
                });
                if (useSession.getState().current?.id === selected.id) {
                  useSession.getState().open({ ...selected, revision, backing });
                }
                return true;
              });
              if (!saved) throw new Error("练琴设置未保存，请重试。");
              message("已保存练琴设置。");
            }}
            exportPack={onExportPack} exportDisabled={busy} />
        </Suspense>
      )}
    </section>
  );
}
