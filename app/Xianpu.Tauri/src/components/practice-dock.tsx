import type { PracticeSettings } from "@/api/score-types";
import type { LibrarySummary, PracticePrimaryMode } from "@/api/studio-types";
import { useEffect, useRef, useState, type ChangeEvent, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { ChevronUp, Minimize2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LazyModuleBoundary, lazyWithRetry } from "@/components/lazy-module-boundary";
import { usePerfCommit } from "@/components/perf-profiler";
import { Metronome } from "@/components/metronome";
import {
  PracticeAndroidBackingTools,
  PracticeAndroidScrollSettings,
  PracticeAndroidStandaloneControls,
} from "@/components/practice-dock/practice-dock-android";
import {
  PracticeDesktopSceneControls,
  PracticeOverflowMenu,
  PracticeScrollSplitControl,
  SCROLL_SPEED_OPTIONS,
} from "@/components/practice-dock/practice-dock-controls";
import {
  PracticeDesktopSecondaryControls,
  PracticePrimaryLeadControls,
} from "@/components/practice-dock/practice-dock-primary";
import {
  formatPracticeVolumeSummary,
  hasMutedPracticeChannel,
  resolvePracticeTransportKind,
} from "@/backing-tempo";
import type { ReadingMode } from "@/reading-mode";
import { usePracticeVolumes, type GuitarTone, type Message, type OpenScore } from "@/session";

const Backing = lazyWithRetry(() => import("@/components/backing").then((m) => ({ default: m.Backing })));

export interface PracticeDockProps {
  compactAndroid?: boolean;
  rehearsalControls?: ReactNode;
  zoomControls?: ReactNode;
  pageControls?: ReactNode;
  tabSection: number;
  selectSection: (index: number) => void;
  previewing: boolean;
  previewPaused?: boolean;
  tabPreparing?: boolean;
  toggleTab: () => void;
  stopTab?: () => void;
  current: OpenScore | null;
  rows: LibrarySummary[];
  busy: boolean;
  openedVersion: number;
  composeTone: GuitarTone;
  onToneChange?: (tone: GuitarTone) => void;
  autoTabClick: boolean;
  practicePrimaryMode?: PracticePrimaryMode;
  setPracticePrimaryMode?: (mode: PracticePrimaryMode) => void;
  onTogglePrimaryScroll?: () => void;
  practiceScroll: boolean;
  setPracticeScroll: Dispatch<SetStateAction<boolean>>;
  practiceScrollSpeed: number;
  setPracticeScrollSpeed: Dispatch<SetStateAction<number>>;
  practiceMixerOpen: boolean;
  setPracticeMixerOpen: Dispatch<SetStateAction<boolean>>;
  canPracticeFullscreen: boolean;
  practiceFullscreen: boolean;
  onChangeFullscreen: (enabled: boolean) => void;
  readingMode?: ReadingMode;
  onChangeReadingMode?: (mode: ReadingMode) => void;
  onOpenTuner: () => void;
  onOpenToneStudio?: () => void;
  onSyncScoreBpm?: (bpm: number) => void;
  onOpenShortcuts?: () => void;
  onEditFromPractice?: () => void;
  onPrepareAttachBacking?: (target: OpenScore) => void;
  onAttachBacking: (event: ChangeEvent<HTMLInputElement>) => void;
  onDetachBacking: () => void;
  onExportPack: () => void;
  onExitPractice: () => void;
  savePracticeSettings: (base: OpenScore, settings: PracticeSettings) => Promise<void>;
  message: Message;
}

export function PracticeDock(props: PracticeDockProps) {
  const {
    compactAndroid = false, rehearsalControls, zoomControls, pageControls, tabSection, selectSection,
    previewing, previewPaused = false, tabPreparing = false, toggleTab, stopTab, current, rows, busy,
    openedVersion, composeTone, onToneChange, autoTabClick, practicePrimaryMode = "scroll",
    setPracticePrimaryMode, onTogglePrimaryScroll, practiceScroll, setPracticeScroll,
    practiceScrollSpeed, setPracticeScrollSpeed, practiceMixerOpen, setPracticeMixerOpen,
    canPracticeFullscreen, practiceFullscreen, onChangeFullscreen, readingMode = "original",
    onChangeReadingMode, onOpenTuner, onOpenToneStudio, onSyncScoreBpm, onOpenShortcuts, onEditFromPractice,
    onPrepareAttachBacking, onAttachBacking, onDetachBacking, onExportPack, onExitPractice,
    savePracticeSettings, message,
  } = props;
  const [androidSheetOpen, setAndroidSheetOpen] = useState(false);
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [dockWidth, setDockWidth] = useState(0);
  const backingPickerRef = useRef<HTMLInputElement>(null);
  const dockRef = useRef<HTMLElement>(null);
  usePerfCommit("PracticeDock");

  useEffect(() => {
    if (compactAndroid) setDockCollapsed(false);
  }, [compactAndroid]);

  useEffect(() => {
    const el = dockRef.current;
    if (!el || compactAndroid || dockCollapsed) return;
    const measure = () => { if (el.clientWidth > 0) setDockWidth(el.clientWidth); };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [compactAndroid, dockCollapsed]);

  const compactDock = !compactAndroid && dockWidth > 0 && dockWidth < 920;
  const volumes = usePracticeVolumes();
  const score = current?.score;
  const hasBacking = Boolean(current?.backing);
  const hasLyricContent = Boolean(
    score && score.Lines.some((line) => line.Text.trim().length > 0 || line.Chords.length > 0 || Boolean(line.PartTitle?.trim())),
  );
  const hasVisibleTabs = Boolean(score && score.ShowTabSections !== false && score.TabSections.length > 0);
  const transport = resolvePracticeTransportKind({ hasBacking, hasLyricContent, hasVisibleTabs, preferredMixedMode: practicePrimaryMode });
  const practiceTab = transport.kind === "tab" && score ? score.TabSections[tabSection] : undefined;
  const hasTabAutoFollow = Boolean(practiceTab || (hasBacking && hasVisibleTabs));
  const showPrimaryScroll = transport.kind === "scroll" || practiceScroll;
  const togglePrimaryScroll = () => { if (onTogglePrimaryScroll) onTogglePrimaryScroll(); else setPracticeScroll((active) => !active); };

  useEffect(() => {
    if (!compactAndroid || !androidSheetOpen || hasBacking) return;
    const close = () => { setAndroidSheetOpen(false); setPracticeMixerOpen(false); };
    const pointer = (event: PointerEvent) => {
      if (event.target instanceof Element && !dockRef.current?.contains(event.target)
        && !event.target.closest("[data-radix-popper-content-wrapper], [role=listbox]")) close();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest("[role=listbox]")) return;
      event.preventDefault();
      close();
    };
    document.addEventListener("pointerdown", pointer);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", pointer); document.removeEventListener("keydown", key); };
  }, [compactAndroid, androidSheetOpen, hasBacking, setPracticeMixerOpen]);

  const triggerAttachBacking = () => {
    if (busy || !current) return;
    onPrepareAttachBacking?.(current);
    backingPickerRef.current?.click();
  };
  const scrollSpeedLabel = SCROLL_SPEED_OPTIONS.find(([speed]) => speed === practiceScrollSpeed)?.[1] ?? "中速";
  const scrollSplitControl = (
    <PracticeScrollSplitControl current={current} hasBacking={hasBacking} hasPracticeTab={Boolean(practiceTab)}
      isPrimaryScrollTransport={transport.kind === "scroll"} compactDock={compactDock} practiceScroll={practiceScroll}
      practiceScrollSpeed={practiceScrollSpeed} setPracticeScrollSpeed={setPracticeScrollSpeed}
      onTogglePrimaryScroll={togglePrimaryScroll} />
  );
  const collapseDock = !compactAndroid ? () => { setPracticeMixerOpen(false); setDockCollapsed(true); } : undefined;
  const overflowMenu = (
    <PracticeOverflowMenu current={current} hasBacking={hasBacking} hasTabAutoFollow={hasTabAutoFollow} busy={busy}
      practiceScroll={practiceScroll} scrollSpeedLabel={scrollSpeedLabel} readingMode={readingMode}
      onTriggerAttachBacking={triggerAttachBacking} onExportPack={onExportPack} onDetachBacking={onDetachBacking}
      onToggleScroll={() => setPracticeScroll((active) => !active)} onOpenTuner={onOpenTuner}
      onEditFromPractice={onEditFromPractice} onChangeReadingMode={onChangeReadingMode}
      onCollapseDock={collapseDock} onOpenShortcuts={onOpenShortcuts} />
  );
  const desktopSceneControls = (
    <PracticeDesktopSceneControls current={current} hasBacking={hasBacking}
      showScrollInScene={Boolean((hasBacking && showPrimaryScroll) || (!hasBacking && transport.kind === "tab" && practiceScroll))}
      scrollSplitControl={scrollSplitControl} rehearsalControls={rehearsalControls} practiceFullscreen={practiceFullscreen}
      canPracticeFullscreen={canPracticeFullscreen} compactDock={compactDock} busy={busy} overflowMenu={overflowMenu}
      onOpenTuner={onOpenTuner} onChangeFullscreen={onChangeFullscreen} onCollapseDock={collapseDock}
      onEditFromPractice={onEditFromPractice} onOpenShortcuts={onOpenShortcuts} onExitPractice={onExitPractice} />
  );
  const androidScrollSettings = (
    <PracticeAndroidScrollSettings current={current} hasTabAutoFollow={hasTabAutoFollow} readingMode={readingMode}
      onChangeReadingMode={onChangeReadingMode} practiceScroll={practiceScroll} setPracticeScroll={setPracticeScroll}
      practiceScrollSpeed={practiceScrollSpeed} setPracticeScrollSpeed={setPracticeScrollSpeed} />
  );

  // Single controller mount per branch: wide <-> compactDock toggles only presentation, never remounting Backing or Metronome.
  const singleMetronome = (
    <Metronome key={current ? openedVersion : "standalone"} scoreBpm={score?.Bpm} compact={compactAndroid}
      onSyncScoreBpm={current ? onSyncScoreBpm : undefined} message={message} />
  );
  const standaloneMuted = hasMutedPracticeChannel(volumes, { audition: Boolean(current), metronome: true });
  const standaloneSoundTooltip = formatPracticeVolumeSummary(volumes, { audition: Boolean(current), metronome: true });

  const isCollapsed = !compactAndroid && dockCollapsed;

  return (
    <section ref={dockRef} className="practice-dock" data-android-dock={compactAndroid || undefined}
      data-compact-dock={compactDock || undefined} data-dock-collapsed={isCollapsed || undefined}
      data-has-backing={hasBacking || undefined}
      data-practice-transport={current ? transport.kind : "standalone"} aria-label="练琴专注模式">
      <input ref={backingPickerRef} type="file" hidden accept=".wav,.mp3,.flac,.ogg,.m4a,.mp4"
        disabled={busy || !current} onChange={onAttachBacking} />
      {isCollapsed && (
        <div className="practice-dock-collapsed-bar">
          <Button type="button" size="xs" variant="outline" className="practice-dock-button"
            aria-expanded="false" aria-label="展开练琴底栏" onClick={() => setDockCollapsed(false)}>
            <ChevronUp aria-hidden="true" />展开练琴底栏
          </Button>
          {practiceFullscreen && canPracticeFullscreen && (
            <Button type="button" size="xs" variant="outline" className="practice-dock-button"
              onClick={() => onChangeFullscreen(false)}>
              <Minimize2 aria-hidden="true" />退出全屏
            </Button>
          )}
        </div>
      )}
      <div hidden={isCollapsed} className={isCollapsed ? "hidden" : "contents"}>
      {current?.backing ? (
        <LazyModuleBoundary label="伴奏控制" fallback={null}>
          <Backing key={openedVersion} compactAndroid={compactAndroid} info={current.backing} scoreBpm={current.score.Bpm}
            message={message} scoreId={current.id} revision={current.revision}
            sections={current.score.ShowTabSections === false ? [] : current.score.TabSections}
            songTitle={current.score.Title.trim() || rows.find((row) => row.id === current.id)?.title}
            defaultTone={composeTone} onToneChange={onToneChange} onOpenToneStudio={onOpenToneStudio} mixerOpen={practiceMixerOpen}
            onMixerOpenChange={setPracticeMixerOpen} sceneControls={desktopSceneControls} practiceScroll={practiceScroll}
            onTogglePracticeScroll={showPrimaryScroll ? () => setPracticeScroll((active) => !active) : undefined}
            androidSceneTools={compactAndroid ? (
              <PracticeAndroidBackingTools scrollSettings={androidScrollSettings} pageControls={pageControls}
                zoomControls={zoomControls} rehearsalControls={rehearsalControls} current={current} busy={busy}
                onEditFromPractice={onEditFromPractice} onCloseSheet={() => setAndroidSheetOpen(false)}
                onOpenTuner={onOpenTuner} onExitPractice={onExitPractice} />
            ) : undefined}
            onReplaceBacking={triggerAttachBacking} onDetach={onDetachBacking} autoClick={autoTabClick}
            saveSettings={(bpm, syncOffset, loopRange, speedRatio) => savePracticeSettings(current, { bpm, syncOffset, loopRange, speedRatio })}
            exportPack={onExportPack} exportDisabled={busy} />
        </LazyModuleBoundary>
      ) : (
        <div className="practice-dock-primary" data-standalone={!current || undefined}>
          <PracticePrimaryLeadControls current={current} compactAndroid={compactAndroid} compactDock={compactDock}
            canChooseMixedMode={transport.canChooseMixedMode} transportKind={transport.kind}
            practicePrimaryMode={practicePrimaryMode} setPracticePrimaryMode={setPracticePrimaryMode}
            practiceScroll={practiceScroll} setPracticeScroll={setPracticeScroll} practiceTab={practiceTab}
            tabSection={tabSection} selectSection={selectSection} previewing={previewing} previewPaused={previewPaused}
            tabPreparing={tabPreparing} busy={busy} toggleTab={toggleTab} stopTab={stopTab}
            scrollSplitControl={scrollSplitControl} metronomeNode={singleMetronome} />
          {!compactAndroid ? (
            <PracticeDesktopSecondaryControls current={current} compactDock={compactDock} busy={busy}
              composeTone={composeTone} onToneChange={onToneChange} onOpenToneStudio={onOpenToneStudio}
              practiceMixerOpen={practiceMixerOpen} setPracticeMixerOpen={setPracticeMixerOpen}
              standaloneMuted={standaloneMuted} standaloneSoundTooltip={standaloneSoundTooltip}
              onTriggerAttachBacking={triggerAttachBacking} desktopSceneControls={desktopSceneControls} message={message} />
          ) : (
            <PracticeAndroidStandaloneControls current={current} showPrimaryScroll={showPrimaryScroll}
              isPrimaryScrollTransport={transport.kind === "scroll"} practiceScroll={practiceScroll}
              androidSheetOpen={androidSheetOpen} setAndroidSheetOpen={setAndroidSheetOpen} busy={busy}
              composeTone={composeTone} onToneChange={onToneChange} onOpenToneStudio={onOpenToneStudio}
              scrollSettings={androidScrollSettings} pageControls={pageControls} zoomControls={zoomControls}
              rehearsalControls={rehearsalControls} onTogglePrimaryScroll={togglePrimaryScroll}
              onEditFromPractice={onEditFromPractice} onTriggerAttachBacking={triggerAttachBacking}
              onOpenTuner={onOpenTuner} onExitPractice={onExitPractice} message={message} />
          )}
        </div>
      )}
      </div>
    </section>
  );
}
