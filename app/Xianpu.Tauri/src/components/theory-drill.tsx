import { ChevronDown, ListMusic } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { DrillDirectory } from "@/components/drill/drill-directory";
import { DrillScorePanel } from "@/components/drill/drill-score-panel";
import {
  DrillPrimaryTransport,
  DrillSessionHeader,
  DrillTransportBar,
  DrillWorkoutBanner,
} from "@/components/drill/drill-toolbar";
import { DrillGrowth } from "@/components/drill-growth";
import { DrillWorkbookDialog } from "@/components/drill-workbook-dialog";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  DEFAULT_DRILL_OPTIONS,
  DEFAULT_DRILL_RECIPE,
  applyBarSelection,
  cagedShapeMeta,
  drillBackingBars,
  drillBoardConstraint,
  drillBoardSpotlight,
  drillPresets,
  drillScore,
  drillStats,
  drillTimeline,
  flushDrillProgress,
  followsBoardScale,
  formatPracticeDuration,
  generateDrill,
  initializeDrillProgress,
  isLickPreset,
  normalizeDrillBpm,
  pinnedCagedLetter,
  recordDrillEvent,
  resolveDrillPreset,
  resolveDrillShape,
  stampDrillSpeed,
  summarizeDrillProgress,
  useDrillExport,
  useDrillPlayback,
  useDrillProgress,
  useDrillWorkout,
  usesDrillPosition,
  type BarRange,
  type CagedShapeLetter,
  type DrillBoardConstraint,
  type DrillBoardSpotlight,
  type DrillOptions,
  type DrillPositionBounds,
  type DrillPreset,
  type DrillRecipe,
  type DrillStep,
  type TouchRangeState,
  type WorkoutState,
} from "@/features/theory";
import { warmGuitarSamples } from "@/guitar-sample-bank";
import { usePlatform } from "@/platform";
import { scrollWithinViewport, useAndroidLayout, useAndroidLearningSplit } from "@/platform/android-layout";
import type { Score } from "@/score";
import { readDrillCountInPreference, saveDrillCountInPreference } from "@/services/preferences";
import { usePracticeVolumes, type GuitarTone, type Message } from "@/session";
import type { TabSection } from "@/tab";
import type { ScaleId } from "@/theory";

function readAndroidResumeDrill(androidPractice: boolean) {
  if (!androidPractice) return null;
  try {
    const value = JSON.parse(localStorage.getItem("stringnote.android.last-drill") ?? "null");
    return value && drillPresets.some((entry) => entry.id === value.id) && Number.isFinite(value.bpm)
      ? { id: value.id as string, bpm: value.bpm as number }
      : null;
  } catch {
    return null;
  }
}

export function TheoryDrill({
  root, boardScale = "major", boardLayer = "caged", tuning, tone = "steel", position, positionBounds,
  onBoardConstraint, onBoardSpotlight, onSelectLayer, onSyncScale, onSelectShape, onStep,
  onPreviewStep, onFocusChange, boardVisible = true, onToggleBoard, save, insert, message,
}: {
  root: number; boardScale?: ScaleId; boardLayer?: "caged" | "3nps"; tuning: number[]; tone?: GuitarTone;
  position: string; positionBounds?: DrillPositionBounds;
  onBoardConstraint?: (constraint: DrillBoardConstraint) => void;
  onBoardSpotlight?: (spotlight: DrillBoardSpotlight | null) => void;
  onSelectLayer?: (layer: "caged" | "3nps") => void;
  onSyncScale?: (scale: ScaleId) => void;
  onSelectShape?: (letter: CagedShapeLetter, scale?: ScaleId) => void;
  onStep: (step: DrillStep | null, next?: DrillStep | null, meta?: { preRoll?: boolean; highSpeed?: boolean }) => void;
  onPreviewStep?: (step: DrillStep | null, next?: DrillStep | null) => void;
  onFocusChange?: (focused: boolean) => void;
  boardVisible?: boolean;
  onToggleBoard?: () => void;
  save: (score: Score) => void;
  insert?: (section: TabSection) => Promise<void>;
  message: Message;
}) {
  const { androidPractice } = usePlatform();
  const layout = useAndroidLayout();
  const landscapeLearning = useAndroidLearningSplit();
  const mobileLearning = layout === "phone" || layout === "short";
  const [resume] = useState(() => readAndroidResumeDrill(androidPractice));
  const [id, setId] = useState(resume?.id ?? drillPresets[0].id);
  const stageRef = useRef<HTMLDivElement>(null);
  const sessionRef = useRef<HTMLDivElement>(null);
  const libraryId = useId();

  const [narrowDesktop, setNarrowDesktop] = useState(() => !mobileLearning && window.innerWidth <= 860);
  const [narrowDirectoryOpen, setNarrowDirectoryOpen] = useState(false);
  const [shortDesktop, setShortDesktop] = useState(() => !mobileLearning && window.innerHeight <= 680);
  const [planOpen, setPlanOpen] = useState(false);
  const [planIndex, setPlanIndex] = useState(0);
  const [drillSearch, setDrillSearch] = useState("");
  const [drillGroupFilter, setDrillGroupFilter] = useState("");
  const [onlyLicks, setOnlyLicks] = useState(false);
  const [recipes, setRecipes] = useState<Record<string, DrillRecipe>>({});
  const [optionsByPreset, setOptionsByPreset] = useState<Record<string, Required<DrillOptions>>>({});
  const [recipeOpen, setRecipeOpen] = useState(false);
  const [workbookOpen, setWorkbookOpen] = useState(false);
  const [visitedCofKeys, setVisitedCofKeys] = useState<number[]>([]);
  const [barRange, setBarRange] = useState<BarRange | null>(null);
  const [touchRange, setTouchRange] = useState<TouchRangeState>("off");
  const barAnchor = useRef<number | undefined>(undefined);
  const [loop, setLoop] = useState(true);
  const [speedLadder, setSpeedLadder] = useState(false);
  const [demo, setDemo] = useState(true);
  const [clickWithBand, setClickWithBand] = useState(false);
  const [clickSolo, setClickSolo] = useState(true);
  const [backingOn, setBackingOn] = useState(true);
  const [preRoll, setPreRoll] = useState(() => readDrillCountInPreference());
  const [volumeOpen, setVolumeOpen] = useState(false);
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const [workbookIds, setWorkbookIds] = useState<string[]>([
    "u1_spider_1234", "u2_28_disp_beat", "u3_45_skip_4th_2", "u4_56_7th_alt_up", "u5_58_cof_pent",
  ]);

  const catalogPreset = drillPresets.find((entry) => entry.id === id) ?? drillPresets[0];
  const [bpm, setBpm] = useState(resume ? normalizeDrillBpm(resume.bpm, catalogPreset.bpm) : catalogPreset.bpm);
  const demoVolume = usePracticeVolumes((v) => v.audition);
  const metroVolume = usePracticeVolumes((v) => v.metronome);
  const backingVolume = usePracticeVolumes((v) => v.backing);
  const records = useDrillProgress((state) => state.sessions);
  const legacy = useDrillProgress((state) => state.legacy);
  const progressReady = useDrillProgress((state) => state.ready);
  const unsaved = useDrillProgress((state) => state.unsaved);
  const report = useRef(message);
  report.current = message;

  const [workout, setWorkout] = useState<WorkoutState | null>(null);
  const resetTimeLeftRef = useRef<() => void>(() => {});
  const playback = useDrillPlayback({
    demoVolume, metroVolume, backingVolume, onStep,
    onBpmAutoChange: setBpm,
    onWorkoutChange: setWorkout,
    onTimeLeftReset: () => resetTimeLeftRef.current(),
    onMessage: (text, error) => report.current(text, error),
  });
  const { running, preparingAudio, current, countBeat, start: startController, stop, getActiveRun } = playback;

  const syncPresetBoard = useCallback((entry: DrillPreset) => {
    if (followsBoardScale(entry)) {
      const letter = pinnedCagedLetter(entry.position);
      if (letter) onSelectShape?.(letter, boardScale === "chromatic" ? entry.scale : undefined);
      else {
        if (boardScale === "chromatic") onSyncScale?.(entry.scale);
        if (boardLayer === "3nps") onSelectLayer?.("caged");
      }
      return;
    }
    if (entry.scale !== "chromatic") onSyncScale?.(entry.scale);
    if (entry.position === "ThreeNotesPerString") onSelectLayer?.("3nps");
    else if (boardLayer === "3nps" && usesDrillPosition(entry) && entry.position !== "ThreeNotesPerString") onSelectLayer?.("caged");
  }, [boardLayer, boardScale, onSelectLayer, onSelectShape, onSyncScale]);

  const recipe = workout ? DEFAULT_DRILL_RECIPE : recipes[id] ?? DEFAULT_DRILL_RECIPE;
  const drillOptions = workout ? DEFAULT_DRILL_OPTIONS : optionsByPreset[id] ?? DEFAULT_DRILL_OPTIONS;
  const preset = useMemo(() => resolveDrillPreset(catalogPreset, recipe, boardScale), [catalogPreset, recipe, boardScale]);
  const workbookContext = useMemo(() => ({ boardScale, positionBounds, recipes, optionsByPreset }), [boardScale, positionBounds, recipes, optionsByPreset]);
  const drill = useMemo(() => generateDrill(preset, root, tuning, position, positionBounds, drillOptions), [preset, root, tuning, position, positionBounds, drillOptions]);
  const timeline = useMemo(() => drillTimeline(preset, drill), [preset, drill]);
  const activeShapeInfo = useMemo(() => resolveDrillShape(preset, root, tuning, position, positionBounds), [preset, root, tuning, position, positionBounds]);
  const backingBars = useMemo(() => drillBackingBars(preset, root), [preset, root]);
  const hasBacking = backingBars.length > 0;
  const metro = backingOn && hasBacking ? clickWithBand : clickSolo;
  const setMetro = backingOn && hasBacking ? setClickWithBand : setClickSolo;
  const validBpm = Number.isInteger(bpm) && bpm >= 30 && bpm <= 240;

  const startPlayback = useCallback((overrides: {
    activePreset?: DrillPreset; activeBpm?: number; shouldLoop?: boolean;
    segment?: BarRange | null; includeCountIn?: boolean; ladder?: boolean;
    station?: { index: number; seconds: number };
  } = {}) => {
    const activePreset = overrides.activePreset ?? preset;
    void startController({
      preset: activePreset, bpm: overrides.activeBpm ?? bpm, shouldLoop: overrides.shouldLoop ?? loop,
      segment: overrides.segment !== undefined ? overrides.segment : barRange,
      includeCountIn: overrides.includeCountIn ?? preRoll, ladder: overrides.ladder ?? speedLadder,
      demo, metro, backingOn, tone, root, tuning, position, positionBounds, drillOptions,
      cachedTimeline: activePreset === preset ? timeline : undefined,
      station: overrides.station,
    });
  }, [backingOn, barRange, bpm, demo, drillOptions, loop, metro, position, positionBounds, preRoll, preset, root, speedLadder, startController, timeline, tone, tuning]);

  const applyStationPreset = useCallback((entry: DrillPreset) => {
    setId(entry.id); syncPresetBoard(entry); setBarRange(null); setTouchRange("off"); setBpm(entry.bpm);
  }, [syncPresetBoard]);

  const togglePracticeRef = useRef<() => void>(() => {});
  const workoutCtrl = useDrillWorkout({
    planIndex, preset, workout, setWorkout, running, validBpm, hasDrillSteps: drill.length > 0, volumeOpen,
    boardDeps: [position, positionBounds, root, tuning, onStep], getActiveRun,
    onStopPlayback: stop,
    onStartPreparedStation: (index, seconds) => startPlayback({
      activePreset: preset, activeBpm: preset.bpm, shouldLoop: true, segment: null,
      includeCountIn: preRoll, ladder: false, station: { index, seconds },
    }),
    onApplyStationPreset: applyStationPreset,
    onTogglePractice: () => togglePracticeRef.current(),
    message,
  });
  const { plan, timeLeft, setTimeLeft, launchStation, nextStation } = workoutCtrl;
  resetTimeLeftRef.current = () => setTimeLeft(0);

  const togglePractice = useCallback(() => {
    if (workout) { setWorkout(null); stop(); return; }
    setTouchRange("off");
    if (getActiveRun()) { stop(); return; }
    if (validBpm && drill.length) {
      if (androidPractice) {
        try { localStorage.setItem("stringnote.android.last-drill", JSON.stringify({ id: preset.id, bpm })); } catch { /* ignore */ }
      }
      startPlayback();
    }
  }, [androidPractice, bpm, drill.length, getActiveRun, preset.id, setWorkout, startPlayback, stop, validBpm, workout]);
  togglePracticeRef.current = togglePractice;

  const { exporting, legacyImporting, exportDrillPng, exportWorkbookPdf, importOldLog } = useDrillExport({
    preset, root, tuning, position, bpm, validBpm, drill, workbookIds, workbookContext, message,
  });

  // 1. Viewport layout observers + initial progress load + preRoll save
  useLayoutEffect(() => {
    const el = stageRef.current;
    if (mobileLearning || !el) { setNarrowDesktop(false); return; }
    const updateWidth = () => { if (el.clientWidth > 0) setNarrowDesktop(el.clientWidth <= 760); };
    updateWidth();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(updateWidth) : null;
    observer?.observe(el);
    return () => observer?.disconnect();
  }, [mobileLearning]);
  useEffect(() => {
    const onResize = () => setShortDesktop(!mobileLearning && window.innerHeight <= 680);
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [mobileLearning]);
  useEffect(() => { saveDrillCountInPreference(preRoll); }, [preRoll]);
  useEffect(() => {
    void initializeDrillProgress().catch((error) => report.current("无法读取练功历史：" + String(error), true));
  }, []);

  // 2. Board constraint/spotlight sync + sample warm-up + focus mode
  const boardConstraint = drillBoardConstraint(preset);
  const boardSpotlight = useMemo(() => drillBoardSpotlight(preset, root, tuning, position, positionBounds, drillOptions, drill), [preset, root, tuning, position, positionBounds, drillOptions, drill]);
  const focusMode = running || !!workout;
  useEffect(() => {
    onBoardConstraint?.(boardConstraint);
    onBoardSpotlight?.(boardSpotlight);
    onFocusChange?.(focusMode);
    return () => { onBoardConstraint?.("none"); onBoardSpotlight?.(null); onFocusChange?.(false); };
  }, [boardConstraint, boardSpotlight, focusMode, onBoardConstraint, onBoardSpotlight, onFocusChange]);

  // 3. Pinned CAGED shape follow + sample preload + reset transient selection/playback on board changes
  const prevPosition = useRef(position);
  useEffect(() => {
    const previous = prevPosition.current;
    prevPosition.current = position;
    if (position !== previous && !running && !workout && !recipe.position) {
      const catalogLetter = pinnedCagedLetter(catalogPreset.position);
      const nextLetter = /^[CAGED](?::|$)/.test(position) ? position[0] as CagedShapeLetter : undefined;
      if (catalogLetter && nextLetter && nextLetter !== catalogLetter) {
        const meta = cagedShapeMeta.find((item) => item.letter === nextLetter);
        const target = meta && drillPresets.find((entry) => entry.id === meta.presetId);
        if (target) { setId(target.id); setBpm(target.bpm); }
      }
    }
    if (!demo) return;
    const preload = window.setTimeout(() => void warmGuitarSamples(drill.flatMap((s) => s.notes.map((n) => n.midi)), tone), 75);
    return () => window.clearTimeout(preload);
  }, [catalogPreset.position, demo, drill, position, recipe.position, running, tone, workout]);

  useEffect(() => {
    setBarRange(null); setTouchRange("off"); barAnchor.current = undefined; setVisitedCofKeys([root]);
    setHoveredIndex(null); onPreviewStep?.(null, null);
    return () => onPreviewStep?.(null, null);
  }, [preset, root, tuning, position, positionBounds, drillOptions, onPreviewStep]);

  useEffect(() => {
    setWorkout((prev) => prev?.phase === "preparing" ? prev : null);
    return () => stop();
  }, [root, tuning, position, positionBounds, onStep, setWorkout, stop]);

  const rawStep = timeline[current];
  const activeStep = rawStep?.heldFrom ? timeline[Math.max(0, current - rawStep.heldFrom)] : rawStep;
  useEffect(() => {
    if (activeStep?.key !== undefined) setVisitedCofKeys((prev) => prev.includes(activeStep.key!) ? prev : [...prev, activeStep.key!]);
  }, [activeStep?.key]);

  const stats = useMemo(() => drillStats(records, preset.id, new Date(), legacy), [records, preset.id, legacy]);
  const { bestBpms, practicedIds, partMetaByGroup } = useMemo(() => summarizeDrillProgress(records, legacy, drillPresets), [records, legacy]);
  const currentPartMeta = partMetaByGroup.get(catalogPreset.group);
  const currentPartLick = currentPartMeta?.licks.find((e) => !practicedIds.has(e.id.toLowerCase())) ?? currentPartMeta?.licks[0];
  const drillFretSpan = useMemo(() => {
    const frets = drill.flatMap((item) => item.notes.map((note) => note.fret));
    return frets.length ? `${Math.min(...frets)}–${Math.max(...frets)} 品` : "";
  }, [drill]);

  const handleRangeChange = useCallback((nextRange: BarRange | null) => {
    if (workout) return;
    setBarRange(nextRange);
    if (!nextRange) barAnchor.current = undefined;
    const active = getActiveRun();
    if (!active) return;
    const nextBpm = active.bpm;
    stop();
    startPlayback({ activePreset: preset, activeBpm: nextBpm, shouldLoop: loop, segment: nextRange, includeCountIn: false });
  }, [getActiveRun, loop, preset, startPlayback, stop, workout]);

  const handlePickBar = useCallback((bar: number, extend: boolean) => {
    const outcome = applyBarSelection({ barRange, anchor: barAnchor.current, touchRange }, bar, { extend, androidPractice, locked: Boolean(workout) });
    barAnchor.current = outcome.anchor;
    setTouchRange(outcome.touchRange);
    if (outcome.rangeChanged) handleRangeChange(outcome.barRange);
  }, [androidPractice, barRange, handleRangeChange, touchRange, workout]);

  const handleHoverStep = useCallback((idx: number | null) => {
    if (idx === null) { if (hoveredIndex !== null) { setHoveredIndex(null); onPreviewStep?.(null, null); } return; }
    if (idx === hoveredIndex) return;
    const rawPreview = timeline[idx] ?? null;
    const previewIdx = rawPreview?.heldFrom ? Math.max(0, idx - rawPreview.heldFrom) : idx;
    const preview = timeline[previewIdx] ?? null;
    if (!preview || !preview.notes.length) { setHoveredIndex(null); onPreviewStep?.(null, null); return; }
    setHoveredIndex(idx);
    onPreviewStep?.(preview, timeline[previewIdx + (preview.span ?? 1)] ?? null);
  }, [hoveredIndex, onPreviewStep, timeline]);

  const handleSelectPreset = useCallback((entry: DrillPreset, closeDrawer = false) => {
    setId(entry.id); setBpm(entry.bpm); syncPresetBoard(entry);
    if (closeDrawer && narrowDesktop) { setNarrowDirectoryOpen(false); sessionRef.current?.focus({ preventScroll: true }); }
    if (closeDrawer && mobileLearning) { sessionRef.current?.focus({ preventScroll: true }); scrollWithinViewport(sessionRef.current); }
  }, [mobileLearning, narrowDesktop, syncPresetBoard]);

  const primaryTransport = (
    <DrillPrimaryTransport
      focusMode={focusMode} mobileLearning={mobileLearning} running={running} workout={workout}
      validBpm={validBpm} hasDrillSteps={drill.length > 0} presetTitle={preset.title}
      presetBpm={preset.bpm} bpm={bpm} onChangeBpm={setBpm} onTogglePractice={togglePractice}
    />
  );
  const activePresetIndex = Math.max(1, drillPresets.findIndex((entry) => entry.id === preset.id) + 1);
  const adaptsToBoardScale = followsBoardScale(catalogPreset);
  const isLick = isLickPreset(catalogPreset);

  return (
    <div ref={stageRef} className="daily-gym-stage" data-drill-focus={focusMode ? "true" : undefined} data-narrow-desktop={narrowDesktop || undefined} data-directory-open={(narrowDesktop && narrowDirectoryOpen) || undefined} data-android-practice-home={mobileLearning || undefined} aria-label="指板练功房">
      {!focusMode && narrowDesktop && (
        <div className="daily-gym-narrow-bar" role="region" aria-label="练习切换栏">
          <div className="min-w-0 flex items-center gap-2 truncate text-xs">
            <span className="inline-flex h-5 shrink-0 items-center rounded-md bg-accent px-1.5 font-mono text-[11px] font-semibold tabular-nums text-accent-foreground">
              {String(activePresetIndex).padStart(2, "0")}/{drillPresets.length}
            </span>
            <span className="truncate font-medium text-muted-foreground" title={catalogPreset.group}>{catalogPreset.group}</span>
            <span className="hidden sm:inline shrink-0 text-[11px] text-muted-foreground tabular-nums">· 今日 {formatPracticeDuration(stats.todaySeconds)}</span>
          </div>
          <Button type="button" size="xs" variant={narrowDirectoryOpen ? "secondary" : "outline"} aria-expanded={narrowDirectoryOpen} aria-controls={libraryId}
            className="h-7 shrink-0 gap-1 rounded-lg px-2.5 text-xs font-semibold" onClick={() => setNarrowDirectoryOpen((o) => !o)}>
            <ListMusic className="size-3.5" aria-hidden="true" />
            {narrowDirectoryOpen ? "收起目录" : `切换练习 (${drillPresets.length})`}
            <ChevronDown className={`size-3.5 transition-transform ${narrowDirectoryOpen ? "rotate-180" : ""}`} aria-hidden="true" />
          </Button>
        </div>
      )}
      {!focusMode && (!narrowDesktop || narrowDirectoryOpen) && (
        <DrillDirectory
          libraryId={libraryId} mobileLearning={mobileLearning} narrowDesktop={narrowDesktop}
          activePresetId={preset.id} running={running} workout={workout} stats={stats}
          partMetaByGroup={partMetaByGroup} practicedIds={practicedIds} planOpen={planOpen}
          onTogglePlanOpen={() => setPlanOpen((o) => !o)} planIndex={planIndex} onSelectPlanIndex={setPlanIndex}
          onLaunchPlan={() => launchStation(0)} onJumpToStationPreset={(entry) => { stop(); handleSelectPreset(entry); }}
          drillSearch={drillSearch} onSearchChange={setDrillSearch} drillGroupFilter={drillGroupFilter}
          onGroupFilterChange={setDrillGroupFilter} onlyLicks={onlyLicks} onToggleOnlyLicks={() => setOnlyLicks((v) => !v)}
          onResetFilters={() => { setDrillSearch(""); setDrillGroupFilter(""); setOnlyLicks(false); }}
          legacyImporting={legacyImporting} onImportOldLog={(file) => void importOldLog(file)}
          onCloseNarrowDirectory={() => setNarrowDirectoryOpen(false)}
          onSelectPreset={(entry) => handleSelectPreset(entry, true)}
        />
      )}
      <Card ref={sessionRef} tabIndex={-1} className="daily-gym-session min-w-0 outline-none">
        {mobileLearning && !focusMode && (
          <div className="android-drill-kicker">
            <span>{resume?.id === id ? "继续上次练习" : "当前练习"}</span>
            <button type="button" className="android-drill-directory-link" aria-controls={libraryId} onClick={() => {
              const library = document.getElementById(libraryId);
              const trigger = library?.querySelector<HTMLButtonElement>(".android-disclosure-trigger");
              if (trigger?.getAttribute("aria-expanded") !== "true") trigger?.click();
              trigger?.focus({ preventScroll: true }); scrollWithinViewport(library);
            }}>练习目录 <ChevronDown size={13} aria-hidden="true" /></button>
          </div>
        )}
        {workout && (
          <DrillWorkoutBanner plan={plan} workout={workout} timeLeft={timeLeft} countBeat={countBeat} mobileLearning={mobileLearning}
            onAdvance={() => workout.phase === "rest" ? launchStation(workout.index) : nextStation()} onStop={togglePractice} />
        )}
        {landscapeLearning && <div className="daily-gym-transport android-landscape-primary-transport" aria-label="开始和速度" data-running={running || undefined}>{primaryTransport}</div>}
        {!focusMode && (
          <DrillSessionHeader
            preset={preset} root={root} adaptsToBoardScale={adaptsToBoardScale} isLick={isLick}
            hasBacking={hasBacking} backingBars={backingBars} bestBpm={stats.bestBpm}
            currentPartMeta={currentPartMeta} currentPartLick={currentPartLick} practicedIds={practicedIds}
            running={running} workout={workout} progressReady={progressReady} validBpm={validBpm}
            hasDrillSteps={drill.length > 0} exporting={exporting} workbookIds={workbookIds}
            canInsertToScore={Boolean(insert)} onSelectPreset={(entry) => handleSelectPreset(entry)}
            onStamp={() => {
              const [event] = stampDrillSpeed([], preset.id, preset.title, bpm);
              if (!event) return;
              void recordDrillEvent(event).then((added) => message(added ? `已记录「${event.title}」：${event.bpm} BPM。` : "本课今天已打卡这个速度。"))
                .catch((error) => message("练功打卡尚未保存，可重试：" + String(error), true));
            }}
            onOpenWorkbook={() => setWorkbookOpen(true)}
            onAddToWorkbook={() => setWorkbookIds((prev) => prev.includes(preset.id) ? prev : [...prev, preset.id])}
            onExportWorkbookPdf={() => void exportWorkbookPdf()} onExportDrillPng={() => void exportDrillPng()}
            onInsertToScore={() => {
              const section = drillScore(preset, root, tuning, bpm, drill).TabSections[0];
              if (section && insert) void insert({ ...section, Title: "指板练习 · " + preset.title, CapoFretOverride: 0 });
            }}
            onSaveAsScore={() => save(drillScore(preset, root, tuning, bpm, drill))}
            onClearWorkbook={() => setWorkbookIds([])}
          />
        )}
        <DrillTransportBar
          landscapeLearning={landscapeLearning} primaryTransport={primaryTransport} focusMode={focusMode}
          running={running} workout={workout} demo={demo} onDemoChange={setDemo} hasBacking={hasBacking}
          backingOn={backingOn} onBackingChange={setBackingOn} metro={metro} onMetroChange={setMetro}
          volumeOpen={volumeOpen} onVolumeOpenChange={setVolumeOpen} demoVolume={demoVolume}
          backingVolume={backingVolume} metroVolume={metroVolume} boardVisible={boardVisible}
          onToggleBoard={onToggleBoard} preRoll={preRoll} onPreRollChange={setPreRoll}
          speedLadder={speedLadder} onSpeedLadderChange={setSpeedLadder} loop={loop} onLoopChange={setLoop}
        />
        <DrillScorePanel
          preset={preset} root={root} boardScale={boardScale} tuning={tuning} position={position}
          positionBounds={positionBounds} drillOptions={drillOptions} recipe={recipe} drill={drill}
          timeline={timeline} backingBars={backingBars} hasBacking={hasBacking} isLick={isLick}
          isCofPreset={preset.pattern.startsWith("Circle")} visitedCofKeys={visitedCofKeys}
          showPositionModeSelect={usesDrillPosition(catalogPreset) && catalogPreset.position !== "FixedWindow5To8" && !pinnedCagedLetter(catalogPreset.position)}
          scaleMismatch={!adaptsToBoardScale && preset.scale !== "chromatic" && preset.scale !== boardScale}
          activeShapeInfo={activeShapeInfo} drillFretSpan={drillFretSpan} focusMode={focusMode}
          running={running} preparingAudio={preparingAudio} workout={workout} current={current}
          countBeat={countBeat} hoveredIndex={hoveredIndex} barRange={barRange} touchRange={touchRange}
          androidPractice={androidPractice} mobileLearning={mobileLearning} shortDesktop={shortDesktop}
          recipeOpen={recipeOpen} onToggleRecipeOpen={() => setRecipeOpen((o) => !o)}
          onChangeRecipe={(next) => setRecipes((all) => ({ ...all, [id]: next }))}
          onChangeDrillOptions={(patch) => setOptionsByPreset((all) => ({ ...all, [id]: { ...(all[id] ?? DEFAULT_DRILL_OPTIONS), ...patch } }))}
          onResetRecipeAndOptions={() => { setRecipes((all) => ({ ...all, [id]: DEFAULT_DRILL_RECIPE })); setOptionsByPreset((all) => ({ ...all, [id]: DEFAULT_DRILL_OPTIONS })); }}
          onSelectLayer={onSelectLayer} onSyncScale={onSyncScale}
          onToggleTouchRange={() => setTouchRange(touchRange === "off" ? "start" : "off")}
          onClearBarRange={() => handleRangeChange(null)} onPickBar={handlePickBar} onHoverStep={handleHoverStep}
        />
        {!focusMode && (
          <div className="daily-gym-below-score">
            <DrillGrowth history={stats.presetHistory} bestBpm={stats.bestBpm} masteredBpm={stats.masteredBpm} />
            {(!progressReady || unsaved) && (
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <span>{unsaved ? "有练功记录尚未保存" : "练功记录未加载"}</span>
                <Button type="button" size="xs" variant="outline" onClick={() => void flushDrillProgress().catch((error) => message("无法保存练功历史：" + String(error), true))}>重试</Button>
              </div>
            )}
          </div>
        )}
      </Card>
      <DrillWorkbookDialog
        open={workbookOpen} onOpenChange={setWorkbookOpen} root={root} tuning={tuning} position={position}
        drillOptions={DEFAULT_DRILL_OPTIONS} context={workbookContext} activeSpeed={validBpm ? { id: preset.id, bpm } : undefined}
        bestBpms={bestBpms} selectedIds={workbookIds} onChangeSelectedIds={setWorkbookIds} message={message}
      />
    </div>
  );
}
