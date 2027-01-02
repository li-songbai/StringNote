import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { usePlatform } from "@/platform";
import { consumePostDialogSpaceGuard } from "@/components/studio-dialog";
import { usePerfCommit } from "@/components/perf-profiler";
import { BackingAndroidSheet } from "@/components/backing/backing-android-sheet";
import { BackingDesktopBar } from "@/components/backing/backing-desktop-bar";
import {
  BackingAlignPanel,
  BackingExactLoopEditor,
  BackingSegmentsPanel,
  BackingSoundPanel,
  BackingSpeedPanel,
  BackingSyncPanel,
} from "@/components/backing/backing-panels";
import {
  BackingLoopButtons,
  BackingMeterButton,
  BackingTransportHeader,
} from "@/components/backing/backing-transport-controls";
import {
  backingBpmBounds,
  buildBackingSettingsActions,
  canFollowTabSection,
  effectiveBackingBpm,
  formatPracticeVolumeSummary,
  hasMutedPracticeChannel,
  initialMeter,
  isBackingAlignDirty,
  isValidBackingBpm,
  isValidBackingOffset,
  practiceSegmentBounds,
  practiceSegmentKey,
  practiceSegmentScoreKey,
  readPracticeSegments,
  scoreBaseBpmMismatch,
  useBackingHotkeys,
  useBackingPlaybackClock,
  useBackingTransport,
  type AndroidBackingTab,
  type BackingFollow,
  type BackingPanelKey,
} from "@/features/practice";
import { usePlaybackClock, usePracticeVolumes, type BackingInfo, type GuitarTone, type Message } from "@/session";
import { tabTitle, type TabSection } from "@/tab";

export interface BackingProps {
  compactAndroid?: boolean;
  info: BackingInfo;
  scoreBpm?: number;
  message: Message;
  exportPack: () => void;
  exportDisabled: boolean;
  saveSettings: (bpm: number, syncOffset: number, loopRange: [number, number] | null, speedRatio?: number) => Promise<void>;
  scoreId: string;
  revision: number;
  sections: TabSection[];
  onDetach: () => void;
  onReplaceBacking?: () => void;
  autoClick?: boolean;
  mixerOpen?: boolean;
  onMixerOpenChange?: (open: boolean) => void;
  sceneControls?: ReactNode;
  practiceScroll?: boolean;
  onTogglePracticeScroll?: () => void;
  androidSceneTools?: ReactNode;
  songTitle?: string;
  defaultTone?: GuitarTone;
  onToneChange?: (tone: GuitarTone) => void;
  onOpenToneStudio?: () => void;
}

export function Backing(props: BackingProps) {
  const {
    compactAndroid = false, info, scoreBpm, message, saveSettings, exportPack,
    exportDisabled, scoreId, revision, sections, onDetach, onReplaceBacking,
    autoClick, mixerOpen = false, onMixerOpenChange, sceneControls,
    practiceScroll = false, onTogglePracticeScroll, androidSceneTools,
    songTitle, defaultTone = "steel", onToneChange, onOpenToneStudio,
  } = props;
  const { androidPractice } = usePlatform();
  usePerfCommit("Backing");
  const rootRef = useRef<HTMLElement>(null);
  const segmentsPanelId = useId();
  const [backgroundPlayback, setBackgroundPlayback] = useState(false);
  const [options, setOptions] = useState<BackingPanelKey | null>(null);
  const [androidTab, setAndroidTab] = useState<AndroidBackingTab | null>(null);
  const [practiceSegments, setPracticeSegments] = useState(() => readPracticeSegments(scoreId));
  const [segmentTarget, setSegmentTarget] = useState("");
  const [speed, setSpeed] = useState(() => info.speedRatio ?? 1);
  const [speedDraft, setSpeedDraft] = useState(() => String(info.speedRatio ?? 1));
  const [loop, setLoop] = useState(info.loopA !== null && info.loopB !== null && info.loopB > info.loopA);
  const [start, setStart] = useState(info.loopA === null ? "" : String(info.loopA));
  const [end, setEnd] = useState(info.loopB === null ? "" : String(info.loopB));
  const [bpmDraft, setBpmDraft] = useState(String(info.bpm));
  const [offset, setOffset] = useState(String(info.syncOffset));
  const [tempoDraft, setTempoDraft] = useState("");
  const [follow, setFollow] = useState<BackingFollow>({
    enabled: true, click: Boolean(autoClick), meter: initialMeter(sections), section: "all", tone: defaultTone,
  });

  useEffect(() => setPracticeSegments(readPracticeSegments(scoreId)), [scoreId]);
  useEffect(() => { setBpmDraft(String(info.bpm)); }, [info.bpm]);
  useEffect(() => { setOffset(String(info.syncOffset)); }, [info.syncOffset]);
  useEffect(() => {
    const next = info.speedRatio ?? 1;
    setSpeed(next);
    setSpeedDraft(String(next));
  }, [info.speedRatio]);

  const volumes = usePracticeVolumes();
  const segmentVisits = usePlaybackClock((state) => state.guide?.visits);
  const segmentScoreKey = useMemo(() => practiceSegmentScoreKey(sections), [sections]);
  const guideSections = sections.flatMap((section, index) => (section.Bars.length ? [{ section, index }] : []));
  const guideEnabled = canFollowTabSection(follow.section, guideSections);
  const following = follow.enabled && guideEnabled;
  const baseBpm = info.bpm;
  const committedOffset = info.syncOffset;
  const baseIsValid = isValidBackingBpm(baseBpm);
  const effectiveBpm = effectiveBackingBpm(baseBpm, speed);
  const bpmBounds = backingBpmBounds(baseBpm);
  const mismatchedScoreBpm = scoreBaseBpmMismatch(baseBpm, scoreBpm);
  const backgroundTitle = androidPractice && backgroundPlayback ? songTitle?.trim() || "弦笺练琴伴奏" : undefined;

  const openPanel = (next: BackingPanelKey | null) => { setOptions(next); if (next !== null) onMixerOpenChange?.(false); };
  const setMixer = (open: boolean) => { if (open) setOptions(null); onMixerOpenChange?.(open); };

  const transport = useBackingTransport({
    scoreId, revision, baseBpm, committedOffset, speed, volume: volumes.backing,
    clickVolume: volumes.metronome, follow, guideSections, backgroundTitle,
    loop, start, end, setLoop, setStart, setEnd, saveSettings, message,
  });
  const { status, busy, hasCued, duration, backingError, activeLoop, guideFirstNote } = transport.snapshot;
  const storedLoop = transport.storedLoop;
  const playing = status === "playing";
  const controlsDisabled = busy || exportDisabled;
  const settingsDisabled = controlsDisabled || status !== "stopped";
  const shownLoop = status === "stopped" ? storedLoop : activeLoop;
  const alignPanelVisible = options === "align" || (compactAndroid && androidTab === "align");
  const draftOffsetNum = Number(offset);
  const previewOffset = alignPanelVisible && offset.trim() !== "" && Number.isFinite(draftOffsetNum)
    ? draftOffsetNum : committedOffset;
  const idlePreview = status === "stopped" && following && guideEnabled && baseIsValid && isValidBackingOffset(previewOffset);

  useBackingPlaybackClock({
    controller: transport.controller, scoreId, revision, status, busy, exportDisabled, speed, baseBpm,
    committedOffset, previewOffset, follow, idlePreview, storedLoop, activeLoop, duration,
    androidPractice, message, startPlaybackWithLoop: transport.startPlaybackWithLoop, saveSettings,
    onApplyLoopSelection: (range) => { setStart(String(range[0])); setEnd(String(range[1])); setLoop(true); },
  }, transport.transportOwner);

  const segmentScope = JSON.stringify([info.trackName ?? "", duration === undefined ? null : Math.round(duration * 1000),
    segmentScoreKey, follow.section, baseBpm, committedOffset]);
  const segment = shownLoop && segmentVisits
    ? practiceSegmentBounds(segmentVisits, shownLoop, (index) => (sections[index] ? tabTitle(sections[index]) : "六线谱"))
    : null;
  const segmentKey = segment ? practiceSegmentKey(segmentScope, segment.range) : null;
  const savedSegment = practiceSegments.find((row) => row.key === segmentKey);
  const segmentButtonLabel = segment && baseIsValid && effectiveBpm !== null && !savedSegment ? "保存练习段" : "分段练习";
  const goalMin = bpmBounds?.min ?? Math.ceil(baseBpm * 0.5);
  const goalMax = bpmBounds?.max ?? Math.floor(baseBpm * 1.5);

  const actions = buildBackingSettingsActions({
    controller: transport.controller, scoreId, info, status, busy, exportDisabled, compactAndroid,
    baseBpm, baseIsValid, effectiveBpm, committedOffset, speed, offset, bpmDraft, loop, start, end,
    duration, guideFirstNote, follow, following, guideSections, autoClick, clickVolume: volumes.metronome,
    segment, segmentKey, segmentScope, segmentTarget, savedSegment, practiceSegments, goalMin, goalMax,
    settingsRange: transport.settingsRange, resumeAt: transport.resumeAt, saveSettings,
    setFollow, setSpeed, setSpeedDraft, setTempoDraft, setBpmDraft, setOffset, setLoop, setStart, setEnd,
    setSegmentTarget, setPracticeSegments, openPanel, setAndroidTab, onToneChange, message,
  });

  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const followToneRef = useRef(follow.tone);
  followToneRef.current = follow.tone;
  const statusRef = useRef(status);
  statusRef.current = status;
  useEffect(() => {
    if (followToneRef.current === defaultTone) return;
    if (statusRef.current !== "stopped") {
      actionsRef.current.updateFollow({ tone: defaultTone }, { notifyTone: false });
    } else {
      setFollow((prev) => (prev.tone === defaultTone ? prev : { ...prev, tone: defaultTone }));
    }
  }, [defaultTone]);

  useBackingHotkeys({
    rootRef, compactAndroid, androidTab, setAndroidTab, consumePostDialogSpaceGuard,
    onToggle: () => { if (!controlsDisabled) transport.togglePlayback(); },
    onRestart: () => { if (!controlsDisabled) transport.restartLoop(); },
    onLoopAction: (action) => {
      if (controlsDisabled) return;
      if (action === "clear") { if (start !== "" || end !== "" || loop || shownLoop) transport.clearLoop(); return; }
      if (!duration || (action === "B" && status === "stopped" && !start.trim())) return;
      transport.markLoopPoint(action);
    },
  });

  const activeSyncTitle = !following ? "关"
    : follow.section === "all" ? "整谱"
      : (sections[Number(follow.section)] ? tabTitle(sections[Number(follow.section)]) : "六线谱");
  const alignDirty = isBackingAlignDirty(offset, bpmDraft, committedOffset, baseBpm);
  const soundChannels = { audition: guideSections.length > 0, backing: true, metronome: true };
  const soundHasMuted = hasMutedPracticeChannel(volumes, soundChannels);
  const soundSummary = formatPracticeVolumeSummary(volumes, soundChannels);
  const playLabel = playing ? "暂停" : status === "paused" || hasCued ? "继续播放" : "播放";
  const speedButtonLabel = effectiveBpm !== null ? `${speed.toFixed(2)}x · ${effectiveBpm} BPM` : `${speed.toFixed(2)}x`;

  const exactLoopEditor = (
    <BackingExactLoopEditor loop={loop} setLoop={setLoop} start={start} setStart={setStart}
      end={end} setEnd={setEnd} duration={duration} settingsDisabled={settingsDisabled}
      persistSettings={actions.persistLoopSettings} />
  );
  const speedPanelBody = (
    <BackingSpeedPanel baseBpm={baseBpm} baseIsValid={baseIsValid} effectiveBpm={effectiveBpm}
      speed={speed} speedDraft={speedDraft} setSpeedDraft={setSpeedDraft} tempoDraft={tempoDraft}
      setTempoDraft={setTempoDraft} bpmBounds={bpmBounds} mismatchedScoreBpm={mismatchedScoreBpm}
      disabled={controlsDisabled} applySpeed={actions.applySpeed}
      applyTargetBpm={actions.applyTargetBpm} applyBaseBpm={actions.applyBaseBpm} />
  );
  const segmentsPanelBody = (
    <BackingSegmentsPanel androidPractice={androidPractice} segment={segment} baseBpm={baseBpm}
      baseIsValid={baseIsValid} effectiveBpm={effectiveBpm} goalMin={goalMin} goalMax={goalMax}
      segmentTarget={segmentTarget} setSegmentTarget={setSegmentTarget} savedSegment={savedSegment}
      practiceSegments={practiceSegments} following={following} segmentScope={segmentScope}
      duration={duration} status={status} disabled={controlsDisabled}
      savePracticeSegment={actions.savePracticeSegment} resumePracticeSegment={actions.resumePracticeSegment}
      onEnableFollow={() => actions.updateFollow({ enabled: true })}
      removePracticeSegment={actions.removePracticeSegment} exactLoopEditor={exactLoopEditor} />
  );
  const syncPanelBody = (
    <BackingSyncPanel guideSections={guideSections} following={following} follow={follow}
      guideEnabled={guideEnabled} guideFirstNote={guideFirstNote} previewOffset={previewOffset}
      disabled={controlsDisabled} updateFollow={actions.updateFollow} />
  );
  const soundPanelBody = (
    <BackingSoundPanel hasGuideSections={guideSections.length > 0} follow={follow}
      disabled={controlsDisabled} message={message} updateFollow={actions.updateFollow}
      onOpenToneStudio={onOpenToneStudio ? () => { setMixer(false); setAndroidTab(null); onOpenToneStudio(); } : undefined} />
  );
  const alignPanelBody = (
    <BackingAlignPanel status={status} playing={playing} disabled={controlsDisabled}
      settingsDisabled={settingsDisabled} guideFirstNote={guideFirstNote} committedOffset={committedOffset}
      offset={offset} setOffset={setOffset} bpmDraft={bpmDraft} setBpmDraft={setBpmDraft}
      mismatchedScoreBpm={mismatchedScoreBpm} alignDirty={alignDirty}
      hasGuideSections={guideSections.length > 0} restartLoopHotkey={transport.restartLoop}
      togglePlayback={transport.togglePlayback} alignToPosition={actions.alignToPosition}
      updateOffset={actions.updateOffset} applyBaseBpm={actions.applyBaseBpm}
      persistAlignSettings={actions.persistAlignSettings} cancelAlignDraft={actions.cancelAlignDraft}
      exactLoopEditor={exactLoopEditor} />
  );
  const loopButtons = (
    <BackingLoopButtons start={start} end={end} loop={loop} shownLoop={shownLoop} status={status}
      duration={duration} disabled={controlsDisabled} onMark={transport.markLoopPoint} onClear={transport.clearLoop} />
  );
  const meterButton = (
    <BackingMeterButton follow={follow} status={status} baseBpm={baseBpm}
      committedOffset={committedOffset} disabled={controlsDisabled}
      onToggleClick={() => actions.setClick(!follow.click)} />
  );

  return (
    <section ref={rootRef} id="backing" className="practice-backing" data-android-backing={compactAndroid || undefined} aria-label="伴奏">
      {backingError && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/45 bg-amber-500/15 px-2.5 py-1.5 text-xs text-amber-100">
          <span className="min-w-0 flex-1 break-words">{backingError}</span>
          <div className="flex shrink-0 items-center gap-1.5">
            {onReplaceBacking && (
              <button type="button" className="rounded border border-amber-300/40 bg-amber-500/20 px-2 py-0.5 text-[11px] font-medium hover:bg-amber-500/35"
                disabled={controlsDisabled} onClick={onReplaceBacking}>更换伴奏</button>
            )}
            <button type="button" className="rounded border border-white/20 bg-white/10 px-2 py-0.5 text-[11px] font-medium hover:bg-white/20"
              disabled={controlsDisabled} onClick={onDetach}>解除绑定</button>
          </div>
        </div>
      )}
      <BackingTransportHeader status={status} playing={playing} busy={busy} exportDisabled={exportDisabled}
        hasCued={hasCued} playLabel={playLabel} shownLoop={shownLoop}
        onRestart={transport.restartLoop} onToggle={transport.togglePlayback}
        onStop={transport.stopPlayback} onSeek={transport.seekTo} />
      {compactAndroid ? (
        <BackingAndroidSheet scoreId={scoreId} androidPractice={androidPractice} androidTab={androidTab}
          setAndroidTab={setAndroidTab} speed={speed} effectiveBpm={effectiveBpm}
          mismatchedScoreBpm={mismatchedScoreBpm} soundHasMuted={soundHasMuted} status={status}
          playing={playing} busy={busy} exportDisabled={exportDisabled} hasCued={hasCued}
          hasGuideSections={guideSections.length > 0} segmentButtonLabel={segmentButtonLabel}
          practiceScroll={practiceScroll} backgroundPlayback={backgroundPlayback}
          onToggleBackgroundPlayback={() => setBackgroundPlayback((enabled) => !enabled)}
          onTogglePracticeScroll={onTogglePracticeScroll} onResetSegmentTarget={() => setSegmentTarget("")}
          onRestart={transport.restartLoop} onStop={transport.stopPlayback}
          onReplaceBacking={onReplaceBacking} exportPack={exportPack} onDetach={onDetach}
          meterButton={meterButton} loopButtons={loopButtons} speedPanelBody={speedPanelBody}
          segmentsPanelBody={segmentsPanelBody} exactLoopEditor={exactLoopEditor}
          soundPanelBody={soundPanelBody} syncPanelBody={syncPanelBody}
          alignPanelBody={alignPanelBody} androidSceneTools={androidSceneTools} />
      ) : (
        <BackingDesktopBar options={options} openPanel={openPanel} mixerOpen={mixerOpen} setMixer={setMixer}
          segmentsPanelId={segmentsPanelId} disabled={controlsDisabled} baseBpm={baseBpm} offset={offset}
          mismatchedScoreBpm={mismatchedScoreBpm} speedButtonLabel={speedButtonLabel}
          hasGuideSections={guideSections.length > 0} following={following} activeSyncTitle={activeSyncTitle}
          segmentButtonLabel={segmentButtonLabel} soundHasMuted={soundHasMuted} soundSummary={soundSummary}
          onResetSegmentTarget={() => setSegmentTarget("")} loopButtons={loopButtons}
          meterButton={meterButton} speedPanelBody={speedPanelBody} segmentsPanelBody={segmentsPanelBody}
          syncPanelBody={syncPanelBody} soundPanelBody={soundPanelBody} alignPanelBody={alignPanelBody}
          sceneControls={sceneControls} />
      )}
    </section>
  );
}
