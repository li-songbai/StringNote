import { invoke } from "@tauri-apps/api/core";
import { Suspense, lazy, useEffect, useRef, useState } from "react";
import type { ChangeEvent, Dispatch, ReactNode, SetStateAction } from "react";
import { ArrowDownToLine, Ellipsis, Square, AudioLines, LogOut, Maximize2, Minimize2, Music, Pause, Play, RotateCcw, Upload, Volume2, VolumeX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FilePickerButton } from "@/components/ui/file-picker-button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Slider } from "@/components/ui/slider";
import { StudioSelect } from "@/components/studio-select";
import { tabTitle } from "@/tab";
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
import type { LibrarySummary } from "@/api/studio-types";

const Backing = lazy(() => import("@/components/backing").then((m) => ({ default: m.Backing })));

export interface PracticeDockProps {
  compactAndroid?: boolean;
  extraControls?: ReactNode;
  rehearsalControls?: ReactNode;
  tabSection: number;
  selectSection: (index: number) => void;
  previewing: boolean;
  toggleTab: () => void;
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
  canPracticeFullscreen: boolean;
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
  compactAndroid = false, extraControls, rehearsalControls,
  tabSection, selectSection, previewing, toggleTab,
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
  canPracticeFullscreen,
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
  const [moreOpen, setMoreOpen] = useState(false);
  const [backingOptions, setBackingOptions] = useState(false);
  const dockRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!compactAndroid || (!moreOpen && !backingOptions)) return;
    function close() { setMoreOpen(false); setBackingOptions(false); setPracticeMixerOpen(false); }
    function pointer(event: PointerEvent) {
      if (event.target instanceof Element && !dockRef.current?.contains(event.target)
        && !event.target.closest("[data-radix-popper-content-wrapper], [role=listbox]")) close();
    }
    function key(event: KeyboardEvent) { if (event.key === "Escape" && !event.defaultPrevented) close(); }
    document.addEventListener("pointerdown", pointer);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", pointer); document.removeEventListener("keydown", key); };
  }, [compactAndroid, moreOpen, backingOptions, setPracticeMixerOpen]);
  const [practiceVolumePortal, setPracticeVolumePortal] = useState<HTMLDivElement | null>(null);
  const [practiceMeterButtonPortal, setPracticeMeterButtonPortal] = useState<HTMLDivElement | null>(null);
  const auditionVolume = usePracticeVolumes((value) => value.audition);
  const prevAudition = useRef<number>(practiceVolumeDefaults.audition);
  const score = current?.score;
  const practiceTab = !current?.backing && score && !score.Lines.length && score.ShowTabSections !== false
    ? score.TabSections[tabSection] : undefined;

  return (
    <section ref={dockRef} className="practice-dock" data-android-dock={compactAndroid || undefined} aria-label="练琴专注模式">
      <div className="practice-dock-primary">
        {practiceTab && score ? <>
          {score.TabSections.length > 1 && <StudioSelect label="练琴谱段" className="tab-section-select"
            value={tabSection} disabled={previewing || busy}
            options={score.TabSections.map((item, index) => [index, (index + 1) + " · " + tabTitle(item)])}
            onChange={(value) => selectSection(Number(value))} />}
          <Button type="button" className="practice-dock-button practice-dock-play" disabled={busy}
            aria-keyshortcuts="Space" title={tabTitle(practiceTab) + "（空格）"} onClick={toggleTab}>
            {previewing ? <><Square />停止</> : <><Play />播放六线谱</>}
          </Button>
        </> : !current?.backing && <span className="practice-dock-caption"><Music aria-hidden="true" />练琴专注模式</span>}
        <Button type="button" className={practiceTab || current?.backing ? "practice-dock-button" : "practice-dock-button practice-dock-scroll"} variant="outline"
          disabled={!current} aria-pressed={practiceScroll}
          title={practiceTab ? "自动滚屏；空格键控制六线谱" : current?.backing ? "自动滚屏；空格键控制伴奏" : "自动滚屏；空格键可开始或暂停"}
          onClick={() => setPracticeScroll((active) => !active)}>
          {practiceScroll ? <Pause /> : practiceTab || current?.backing ? <ArrowDownToLine /> : <Play />}
          {practiceScroll ? "暂停滚屏" : "自动滚屏"}
        </Button>
        {current?.backing ? (
          <div ref={setPracticeMeterButtonPortal} />
        ) : (
          <Metronome key={openedVersion} scoreBpm={score?.Bpm} message={message}
            meterPortal={practiceMeterPortal} volumePortal={practiceVolumePortal} />
        )}
        {rehearsalControls}
        {compactAndroid && <Button type="button" className="practice-dock-button android-practice-more" variant="outline"
          aria-expanded={moreOpen} aria-label="练琴更多操作" onClick={() => {
            if (moreOpen) setPracticeMixerOpen(false);
            setBackingOptions(false);
            setMoreOpen(!moreOpen);
          }}><Ellipsis aria-hidden="true" />更多</Button>}
        <div className="practice-dock-secondary" hidden={compactAndroid && !moreOpen}>
        <Popover open={practiceMixerOpen} onOpenChange={setPracticeMixerOpen}>
          <PopoverTrigger asChild>
            <Button type="button" className="practice-dock-button" variant="outline"
              aria-expanded={practiceMixerOpen}><Volume2 aria-hidden="true" />音量</Button>
          </PopoverTrigger>
          <PopoverContent side="top" align="center" sideOffset={8} collisionPadding={12}
            className="w-[min(248px,calc(100vw-24px))] rounded-xl border-border bg-card p-3 text-card-foreground shadow-lg"
            aria-label="练琴音量">
            <div className="grid gap-2.5">
              <div className="flex items-center gap-2 text-xs">
                <Button type="button" size="xs" variant="ghost" className="h-6 w-6 shrink-0 p-0"
                  aria-label={auditionVolume === 0 ? "取消吉他静音" : "静音吉他"}
                  onClick={() => {
                    if (auditionVolume > 0) {
                      prevAudition.current = auditionVolume;
                      savePracticeVolume("audition", 0);
                    } else {
                      savePracticeVolume("audition", prevAudition.current || practiceVolumeDefaults.audition);
                    }
                  }}>
                  {auditionVolume === 0 ? <VolumeX className="size-3.5 text-muted-foreground" aria-hidden="true" /> : <Volume2 className="size-3.5" aria-hidden="true" />}
                </Button>
                <span className="w-10 shrink-0">吉他</span>
                <Slider className="flex-1" aria-label="吉他音量" min={0} max={100} value={[auditionVolume]}
                  onValueChange={([next]) => {
                    if (typeof next === "number") {
                      if (next > 0) prevAudition.current = next;
                      savePracticeVolume("audition", next);
                    }
                  }} />
                <span className="w-8 text-right font-mono text-[11px] tabular-nums text-muted-foreground">{auditionVolume}%</span>
              </div>
              <div className="practice-volume-controls grid gap-2.5 empty:hidden" ref={setPracticeVolumePortal} />
              <div className="flex justify-end border-t border-border pt-1.5">
                <Button type="button" size="xs" variant="ghost" className="text-[11px] text-muted-foreground"
                  onClick={() => {
                    savePracticeVolume("audition", practiceVolumeDefaults.audition);
                    savePracticeVolume("backing", practiceVolumeDefaults.backing);
                    savePracticeVolume("metronome", practiceVolumeDefaults.metronome);
                    message("已恢复默认音量配比。");
                  }}>
                  <RotateCcw className="size-3" aria-hidden="true" />重置默认音量
                </Button>
              </div>
            </div>
          </PopoverContent>
        </Popover>
        {(compactAndroid || practiceFullscreen) && (
          <Button type="button" className="practice-dock-button" variant="outline" onClick={onOpenTuner}>
            <AudioLines aria-hidden="true" />调音
          </Button>
        )}
        {current && (
          <FilePickerButton
            variant="outline"
            size="sm"
            className="practice-dock-button practice-audio-picker"
            accept=".wav,.mp3,.flac,.ogg,.m4a,.mp4"
            disabled={busy}
            aria-label={current.backing ? "更换伴奏" : "绑定伴奏"}
            onChange={onAttachBacking}
          >
            <Upload aria-hidden="true" />
            {current.backing ? "更换伴奏" : "绑定伴奏"}
          </FilePickerButton>
        )}
        {canPracticeFullscreen && (
          <Button type="button" className="practice-dock-button" variant="outline"
            aria-pressed={practiceFullscreen} title={practiceFullscreen ? "退出全屏（F11 / Esc）" : "全屏看谱（F11）"}
            onClick={() => onChangeFullscreen(!practiceFullscreen)}>
            {practiceFullscreen ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
            {practiceFullscreen ? "退出全屏" : "全屏"}
          </Button>
        )}
        <Button type="button" className="practice-dock-button" variant="outline" title="回到写谱编曲（F5）"
          onClick={onExitPractice}><LogOut aria-hidden="true" />退出练琴</Button>
          {extraControls}
        </div>
      </div>

      {current?.backing && (
        <Suspense fallback={null}>
          <Backing key={openedVersion} compactAndroid={compactAndroid} compactOptionsOpen={backingOptions} onCompactOptionsChange={(open) => {
            setBackingOptions(open); setMoreOpen(false); setPracticeMixerOpen(false);
          }} info={current.backing} message={message}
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
