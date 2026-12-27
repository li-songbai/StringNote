import { invokeBinary } from "@/platform/binary-ipc";
import { webAudioOutput } from "@/web-audio-output";
import { usePlatform } from "@/platform";
import { scrollWithinViewport, useAndroidLayout, useAndroidLearningSplit } from "@/platform/android-layout";
import { AndroidDisclosure } from "@/platform/android-disclosure";
import { acquireAndroidAudio, releaseAndroidAudio, subscribeAndroidBeforePause } from "@/platform/android";
import { audibleAudioTime, drillElapsedSeconds, drillStartTimes } from "@/audio-output-clock";
import { desktopBeforeSave, desktopSaveInProgress } from "@/desktop-save";
import { useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { chooseSaveDestination as saveDialog } from "@/platform/file-dialog";
import { invoke } from "@tauri-apps/api/core";
import { AudioLines, Check, ChevronDown, ChevronUp, Download, Flame, Layers2, ListMusic, Metronome, Minus, Music2, Play, Plus, Repeat2, RotateCcw, Search, SlidersHorizontal, Sparkles, Square, Star, TimerReset, TrendingUp, Trophy, Upload, Volume2, VolumeX, X } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ButtonGroup, ButtonGroupText } from "@/components/ui/button-group";
import { checkedLegacyDrillLog } from "@/legacy-drill-log";
import { flushDrillProgress, initializeDrillProgress, mergeOldDrillProgress, recordDrillEvent, useDrillProgress } from "@/drill-progress-store";
import { writeFile } from "@tauri-apps/plugin-fs";
import { FilePickerButton } from "@/components/ui/file-picker-button";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { StudioSelect } from "@/components/studio-select";
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Slider } from "@/components/ui/slider";
import { Toggle } from "@/components/ui/toggle";
import { cagedShapeColors, cagedShapeMeta, defaultDrillPosition, drillBackingBars, drillBoardConstraint, drillBoardSpotlight, drillPickDirection, drillPresets, drillPlaybackRange, drillScore, drillStepBeatBounds, drillTimeline, drillWindow, followsBoardScale, generateDrill, isLickPreset, normalizeDrillBpm, pinnedCagedLetter, resolveDrillPreset, resolveDrillShape, supportsDrill3nps, usesDrillPosition, type CagedShapeLetter, type DrillBoardConstraint, type DrillBoardSpotlight, type DrillFeel, type DrillOptions, type DrillPositionBounds, type DrillRecipe, type DrillStep } from "@/theory-drill";
import { createDrillAudioLease, type DrillAudioLease } from "@/drill-audio-focus";
import { appendDrillSession, buildWorkbookScore, drillStats, stampDrillSpeed } from "@/theory-drill-log";
import { drawScore, layoutScore, type Score } from "@/score";
import { canvasPng, renderPdf } from "@/print";
import { DrillGrowth } from "@/components/drill-growth";
import { CircleOfFifthsDial } from "@/components/circle-of-fifths-dial";
import { DrillWorkbookDialog } from "@/components/drill-workbook-dialog";
import { layoutTabRows, tabColumnOffset, type TabSection } from "@/tab";
import { scorePaletteForTheme } from "@/score-palette";
import { useDarkTheme } from "@/theme";
import { noteNameForKey } from "@/tunings";
import { pitchNames, scales, type ScaleId } from "@/theory";
import { loadGuitarSamples, playGuitarSample, playWoodblockClick, warmGuitarSamples, type GuitarVoiceHandle } from "@/guitar-sample-bank";
import { practiceVolumeDefaults, readPracticeGain, resetPracticeVolumes, savePracticeVolume, usePracticeVolumes, volumePercentToGain, type GuitarTone, type Message } from "@/session";

function DrillSelect({ label, value, options, disabled, onChange }: {
  label: string; value: string; options: readonly (readonly [string, string])[];
  disabled?: boolean; onChange: (value: string) => void;
}) {
  return <div className="daily-gym-recipe-field">
    <span>{label}</span>
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger size="sm" className="daily-gym-recipe-trigger" aria-label={label}><SelectValue /></SelectTrigger>
      <SelectContent position="popper" sideOffset={6} collisionPadding={10} className="studio-control-menu">
        {options.map(([id, name]) => <SelectItem value={id} key={id}>{name}</SelectItem>)}
      </SelectContent>
    </Select>
  </div>;
}

type Running = { audio: AudioContext; focus: DrillAudioLease; channels: Record<"demo" | "metro" | "backing", GainNode>; interval?: number; musicStart?: number; musicEnd?: number; audible: number; presetId: string; title: string; bpm: number };
const groups = [...new Set(drillPresets.map((preset) => preset.group))];
const totalLicks = drillPresets.filter((entry) => isLickPreset(entry)).length;
const defaultOptions: Required<DrillOptions> = { fixedWindowStartFret: 5, cofKeyCount: 5, cofBarsPerKey: 2 };
const defaultRecipe: DrillRecipe = {};
const plans: { title: string; stations: [string, number][] }[] = [
  { title: "均衡全能 + 实战收尾 15m", stations: [["u1_spider_1234", 180], ["u2_28_disp_beat", 210], ["u3_45_skip_4th_2", 210], ["p02_lick_blues_rock", 300]] },
  { title: "电吉他连奏与扫拨速弹 15m", stations: [["u7_66_legato_124", 180], ["u7_68_legato_3nps_maj", 210], ["u8_74_sweep_3str_maj", 210], ["p09_lick_neoclassical_sweep", 300]] },
  { title: "现代调式与爵士语汇 15m", stations: [["u9_78_mode_dorian", 180], ["u9_82_triad_123", 180], ["u9_84_enclosure_triad", 210], ["p11_lick_dorian_enclosure", 330]] },
  { title: "五大指型系统过遍 12m", stations: [["u2_shape_mi", 150], ["u2_shape_sol", 150], ["u2_shape_la", 150], ["u2_shape_ti", 150], ["p03_lick_caged_singing", 120]] },
  { title: "模进与跨拍律动 12m", stations: [["u1_slide_mpent", 150], ["u2_29_mdisp_cross", 180], ["u2_33_pent_seq4", 180], ["p04_lick_crossbeat_fusion", 210]] },
  { title: "顺阶琶音与五度圈 15m", stations: [["u1_3nps_major", 180], ["u4_52_triad_alt", 210], ["u5_59_cof_major", 240], ["p12_lick_modulate_251", 270]] },
  { title: "双音和声与 Neo-Soul 加花 12m", stations: [["u6_61_ds_3rd_12", 150], ["u6_63_ds_6th_13", 150], ["u6_65_ds_10th", 180], ["p08_lick_neosoul_stops", 240]] },
];
const shapeAccentColors = cagedShapeColors;
type Workout = { index: number; phase: "preparing" | "playing" } | { index: number; phase: "rest"; deadline: number };
type BarRange = readonly [number, number];
type LiveTabRow = ReturnType<typeof layoutTabRows>[number];

function DrillTabCanvas({ row, width }: { row: LiveTabRow; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const isDark = useDarkTheme();
  useLayoutEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const scale = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.ceil(width * scale);
    canvas.height = Math.ceil(row.height * scale);
    context.setTransform(scale, 0, 0, scale, 0, 0);
    row.draw(context, 0, scorePaletteForTheme(isDark));
  }, [row, width, isDark]);
  return <canvas ref={ref} aria-hidden="true" style={{ width, height: row.height }} />;
}

function DrillDirectoryDisclosure({ compact, group, label, hint, forceOpen, children }: {
  compact: boolean; group?: boolean; label: string; hint: string; forceOpen?: boolean; children: ReactNode;
}) {
  if (!compact) return group ? <div>{children}</div> : <>{children}</>;
  return <AndroidDisclosure compact label={label} hint={hint} forceOpen={forceOpen}>{children}</AndroidDisclosure>;
}

export function TheoryDrill({ root, boardScale = "major", boardLayer = "caged", tuning, tone = "steel", position, positionBounds, onBoardConstraint, onBoardSpotlight, onSelectLayer, onSyncScale, onSelectShape, onStep, onPreviewStep, onFocusChange, boardVisible = true, onToggleBoard, save, insert, message }: {
  root: number; boardScale?: ScaleId; boardLayer?: "caged" | "3nps"; tuning: number[]; tone?: GuitarTone; position: string; positionBounds?: DrillPositionBounds;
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
  save: (score: Score) => void; insert?: (section: TabSection) => Promise<void>; message: Message;
}) {
  const { androidPractice } = usePlatform();
  const [touchRange, setTouchRange] = useState<"off" | "start" | number>("off");
  const layout = useAndroidLayout();
  const landscapeLearning = useAndroidLearningSplit();
  const mobileLearning = layout === "phone" || layout === "short";
  const [resume] = useState(() => {
    if (!androidPractice) return null;
    try {
      const value = JSON.parse(localStorage.getItem("stringnote.android.last-drill") ?? "null");
      return value && drillPresets.some((entry) => entry.id === value.id) && Number.isFinite(value.bpm)
        ? { id: value.id as string, bpm: value.bpm as number } : null;
    } catch { return null; }
  });
  const [id, setId] = useState(resume?.id ?? drillPresets[0].id);
  const sessionRef = useRef<HTMLDivElement>(null);
  const libraryId = useId();
  const [planOpen, setPlanOpen] = useState(false);
  const [planIndex, setPlanIndex] = useState(0);
  const [drillSearch, setDrillSearch] = useState("");
  const [drillGroupFilter, setDrillGroupFilter] = useState("");
  const [onlyLicks, setOnlyLicks] = useState(false);
  const [workout, setWorkout] = useState<Workout | null>(null);
  const [timeLeft, setTimeLeft] = useState(0);
  const transition = useRef<() => void>(() => {});
  const plan = plans[planIndex];
  const catalogPreset = drillPresets.find((entry) => entry.id === id) ?? drillPresets[0];
  const [recipes, setRecipes] = useState<Record<string, DrillRecipe>>({});
  const [optionsByPreset, setOptionsByPreset] = useState<Record<string, Required<DrillOptions>>>({});
  const recipe = workout ? defaultRecipe : recipes[id] ?? defaultRecipe;
  const drillOptions = workout ? defaultOptions : optionsByPreset[id] ?? defaultOptions;
  const { fixedWindowStartFret: fixedStartFret, cofKeyCount, cofBarsPerKey } = drillOptions;
  const setRecipe = (next: DrillRecipe) => setRecipes((all) => ({ ...all, [id]: next }));
  const setDrillOptions = (patch: DrillOptions) => setOptionsByPreset((all) => ({
    ...all, [id]: { ...(all[id] ?? defaultOptions), ...patch },
  }));
  const [recipeOpen, setRecipeOpen] = useState(false);
  const [workbookOpen, setWorkbookOpen] = useState(false);
  const [visitedCofKeys, setVisitedCofKeys] = useState<number[]>([]);
  const adaptsToBoardScale = followsBoardScale(catalogPreset);
  const preset = useMemo(() => resolveDrillPreset(catalogPreset, recipe, boardScale), [catalogPreset, recipe, boardScale]);
  const workbookContext = useMemo(() => ({ boardScale, positionBounds, recipes, optionsByPreset }), [boardScale, positionBounds, recipes, optionsByPreset]);
  const scaleMismatch = !adaptsToBoardScale && preset.scale !== "chromatic" && preset.scale !== boardScale;
  const isCofPreset = preset.pattern.startsWith("Circle");
  const isLick = isLickPreset(catalogPreset);
  const backingBars = useMemo(() => drillBackingBars(preset, root), [preset, root]);
  const hasBacking = backingBars.length > 0;
  const [bpm, setBpm] = useState(resume ? normalizeDrillBpm(resume.bpm, catalogPreset.bpm) : catalogPreset.bpm);
  const [loop, setLoop] = useState(true);
  const [speedLadder, setSpeedLadder] = useState(false);
  const [barRange, setBarRange] = useState<BarRange | null>(null);
  const barAnchor = useRef<number | undefined>(undefined);
  const [demo, setDemo] = useState(true);
  const [metro, setMetro] = useState(true);
  const [backingOn, setBackingOn] = useState(true);
  const [preRoll, setPreRoll] = useState(() => {
    // The previous version wrote its default "off" even without a user choice.
    try { return localStorage.getItem("stringnote.drill.count-in.v2") !== "off"; }
    catch { return true; }
  });
  useEffect(() => {
    try { localStorage.setItem("stringnote.drill.count-in.v2", preRoll ? "on" : "off"); }
    catch { /* The toggle still works for the current session. */ }
  }, [preRoll]);
  const [volume, setVolume] = useState(false);
  const demoVolume = usePracticeVolumes((value) => value.audition);
  const metroVolume = usePracticeVolumes((value) => value.metronome);
  const backingVolume = usePracticeVolumes((value) => value.backing);
  const prevLevels = useRef<{ audition: number; metronome: number; backing: number }>({
    audition: practiceVolumeDefaults.audition,
    metronome: practiceVolumeDefaults.metronome,
    backing: practiceVolumeDefaults.backing,
  });
  useEffect(() => {
    const active = player.current;
    if (!active) return;
    active.channels.demo.gain.setTargetAtTime(volumePercentToGain(demoVolume), active.audio.currentTime, 0.008);
  }, [demoVolume]);
  useEffect(() => {
    const active = player.current;
    if (!active) return;
    active.channels.metro.gain.setTargetAtTime(volumePercentToGain(metroVolume), active.audio.currentTime, 0.008);
  }, [metroVolume]);
  useEffect(() => {
    const active = player.current;
    if (!active) return;
    active.channels.backing.gain.setTargetAtTime(volumePercentToGain(backingVolume) * 0.52, active.audio.currentTime, 0.01);
  }, [backingVolume]);
  const tabCursor = useRef<HTMLDivElement>(null);
  const tabViewport = useRef<HTMLDivElement>(null);
  const tabSheet = useRef<HTMLDivElement>(null);
  const [tabWidth, setTabWidth] = useState(0);
  const [running, setRunning] = useState(false);
  const [preparingAudio, setPreparingAudio] = useState(false);
  const [current, setCurrent] = useState(-1);
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const [countBeat, setCountBeat] = useState(0);
  const records = useDrillProgress((state) => state.sessions);
  const legacy = useDrillProgress((state) => state.legacy);
  const progressReady = useDrillProgress((state) => state.ready);
  const unsaved = useDrillProgress((state) => state.unsaved);
  const [legacyImporting, setLegacyImporting] = useState(false);
  const legacyLock = useRef(false);
  const report = useRef(message);
  useEffect(() => { report.current = message; }, [message]);
  const [workbookIds, setWorkbookIds] = useState<string[]>([
    "u1_spider_1234", "u2_28_disp_beat", "u3_45_skip_4th_2", "u4_56_7th_alt_up", "u5_58_cof_pent",
  ]);
  const [exporting, setExporting] = useState(false);
  const player = useRef<Running | null>(null);
  const drill = useMemo(
    () => generateDrill(preset, root, tuning, position, positionBounds, drillOptions),
    [preset, root, tuning, position, positionBounds, drillOptions],
  );
  const activeShapeInfo = useMemo(
    () => resolveDrillShape(preset, root, tuning, position, positionBounds),
    [preset, root, tuning, position, positionBounds],
  );
  const drillFretSpan = useMemo(() => {
    const frets = drill.flatMap((item) => item.notes.map((note) => note.fret));
    return frets.length ? `${Math.min(...frets)}–${Math.max(...frets)} 品` : "";
  }, [drill]);
  const boardConstraint = drillBoardConstraint(preset);
  useEffect(() => {
    onBoardConstraint?.(boardConstraint);
    return () => onBoardConstraint?.("none");
  }, [boardConstraint, onBoardConstraint]);
  const boardSpotlight = useMemo(
    () => drillBoardSpotlight(preset, root, tuning, position, positionBounds, drillOptions, drill),
    [preset, root, tuning, position, positionBounds, drillOptions, drill],
  );
  useEffect(() => {
    onBoardSpotlight?.(boardSpotlight);
    return () => onBoardSpotlight?.(null);
  }, [boardSpotlight, onBoardSpotlight]);
  function syncPresetBoard(entry: (typeof drillPresets)[number]) {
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
    else if (boardLayer === "3nps" && usesDrillPosition(entry) && !supportsDrill3nps(entry)) onSelectLayer?.("caged");
  }
  const prevPosition = useRef(position);
  useEffect(() => {
    const previous = prevPosition.current;
    prevPosition.current = position;
    if (position === previous || running || workout || recipe.position) return;
    const catalogLetter = pinnedCagedLetter(catalogPreset.position);
    if (!catalogLetter) return;
    const nextLetter = /^[CAGED](?::|$)/.test(position) ? position[0] as CagedShapeLetter : undefined;
    if (!nextLetter || nextLetter === catalogLetter) return;
    const meta = cagedShapeMeta.find((item) => item.letter === nextLetter);
    const target = meta && drillPresets.find((entry) => entry.id === meta.presetId);
    if (!target) return;
    setId(target.id);
    setBpm(target.bpm);
  }, [position, catalogPreset.position, recipe.position, running, workout]);
  const isFixedWindowCatalog = catalogPreset.position === "FixedWindow5To8";
  const isPinnedShapeCatalog = Boolean(pinnedCagedLetter(catalogPreset.position));
  const showPositionModeSelect = usesDrillPosition(catalogPreset) && !isFixedWindowCatalog && !isPinnedShapeCatalog;
  const activeShapeMeta = activeShapeInfo ? cagedShapeMeta.find((item) => item.letter === activeShapeInfo.letter) : undefined;
  useEffect(() => {
    if (!demo) return;
    // Skip transient selections when the user changes exercise, shape, or tone rapidly.
    const preload = window.setTimeout(() => {
      void warmGuitarSamples(drill.flatMap((step) => step.notes.map((note) => note.midi)), tone);
    }, 75);
    return () => window.clearTimeout(preload);
  }, [demo, drill, tone]);
  const timeline = useMemo(() => drillTimeline(preset, drill), [preset, drill]);
  const stats = useMemo(() => drillStats(records, preset.id, new Date(), legacy), [records, preset.id, legacy]);
  const bestBpms = useMemo(() => {
    const map: Record<string, number> = {};
    for (const item of legacy?.bests ?? []) map[item.presetId] = Math.max(map[item.presetId] ?? 0, item.bpm);
    for (const item of legacy?.speeds ?? []) map[item.presetId] = Math.max(map[item.presetId] ?? 0, item.bpm);
    for (const item of records) map[item.presetId] = Math.max(map[item.presetId] ?? 0, item.bpm);
    return map;
  }, [records, legacy]);
  const practicedIds = useMemo(() => {
    const set = new Set<string>();
    for (const item of legacy?.bests ?? []) set.add(item.presetId.toLowerCase());
    for (const item of legacy?.speeds ?? []) set.add(item.presetId.toLowerCase());
    for (const item of records) set.add(item.presetId.toLowerCase());
    return set;
  }, [records, legacy]);
  const partMetaByGroup = useMemo(() => {
    const map = new Map<string, {
      drills: (typeof drillPresets)[number][];
      licks: (typeof drillPresets)[number][];
      doneDrills: number;
      lickDone: boolean;
      completed: boolean;
      nextUnpracticed?: (typeof drillPresets)[number];
    }>();
    for (const group of groups) {
      const items = drillPresets.filter((entry) => entry.group === group);
      const drills = items.filter((entry) => !isLickPreset(entry));
      const licks = items.filter((entry) => isLickPreset(entry));
      const doneDrills = drills.filter((entry) => practicedIds.has(entry.id.toLowerCase())).length;
      const lickDone = licks.length > 0 && licks.every((entry) => practicedIds.has(entry.id.toLowerCase()));
      const nextUnpracticed = drills.find((entry) => !practicedIds.has(entry.id.toLowerCase()));
      map.set(group, {
        drills,
        licks,
        doneDrills,
        lickDone,
        completed: doneDrills === drills.length && lickDone,
        nextUnpracticed,
      });
    }
    return map;
  }, [practicedIds]);
  const currentPartMeta = partMetaByGroup.get(catalogPreset.group);
  const currentPartLick = currentPartMeta?.licks.find((entry) => !practicedIds.has(entry.id.toLowerCase()))
    ?? currentPartMeta?.licks[0];
  const validBpm = Number.isInteger(bpm) && bpm >= 30 && bpm <= 240;

  useEffect(() => {
    setBarRange(null); setTouchRange("off"); barAnchor.current = undefined; setVisitedCofKeys([root]);
    setHoveredIndex(null);
    onPreviewStep?.(null, null);
  }, [preset, root, tuning, position, positionBounds, drillOptions, onPreviewStep]);
  useEffect(() => () => onPreviewStep?.(null, null), [onPreviewStep]);

  useEffect(() => {
    void initializeDrillProgress().catch((error) => report.current("无法读取练功历史：" + String(error), true));
  }, []);

  function finishPlayer() {
    const active = player.current;
    player.current = null;
    if (!active) return;
    window.clearInterval(active.interval);
    const seconds = drillElapsedSeconds(active.audible, active.musicStart, active.musicEnd);
    active.focus.release();
    void active.audio.close().catch(() => {});
    const [event] = appendDrillSession([], active.presetId, active.title, active.bpm, seconds);
    if (event) void recordDrillEvent(event).catch((error) => report.current("练功记录尚未保存，可重试：" + String(error), true));
  }

  async function importOldLog(file: File) {
    if (legacyLock.current) return;
    if (file.size > 128 * 1024 * 1024) { message("旧版备份超过 128 MiB。", true); return; }
    legacyLock.current = true;
    setLegacyImporting(true);
    try {
      const raw = await invokeBinary<unknown>("read_legacy_drill_log", new Uint8Array(await file.arrayBuffer()));
      const incoming = checkedLegacyDrillLog(raw);
      if (!incoming.speeds.length && !incoming.days.length && !incoming.bests.length) {
        message("这份备份里没有练功历史。");
        return;
      }
      const changes = await mergeOldDrillProgress(incoming);
      if (!changes) { message("这份备份里的练功记录已存在。"); return; }
      message(`旧版练功历史已合并，新增或更新 ${changes} 项；新版练习记录未改。`);
    } catch (error) { message("无法导入旧版练功历史：" + String(error), true); }
    finally { legacyLock.current = false; setLegacyImporting(false); }
  }

  function stamp() {
    const [event] = stampDrillSpeed([], preset.id, preset.title, bpm);
    if (!event) return;
    void recordDrillEvent(event).then((added) => message(added
      ? `已记录「${event.title}」：${event.bpm} BPM。` : "本课今天已打卡这个速度。"))
      .catch((error) => message("练功打卡尚未保存，可重试：" + String(error), true));
  }

  function stop() {
    finishPlayer();
    setPreparingAudio(false);
    setRunning(false);
    setCurrent(-1);
    setCountBeat(0);
    onStep(null);
  }

  const stopForAndroidBackground = useEffectEvent(() => {
    stop();
    setWorkout(null);
  });
  useEffect(() => subscribeAndroidBeforePause(() => stopForAndroidBackground()), []);
  useEffect(() => {
    const beforeSave = () => stopForAndroidBackground();
    window.addEventListener(desktopBeforeSave, beforeSave);
    return () => window.removeEventListener(desktopBeforeSave, beforeSave);
  }, []);

  useEffect(() => {
    setPreparingAudio(false);
    setRunning(false);
    setWorkout(null);
    setCurrent(-1);
    setCountBeat(0);
    return () => {
      finishPlayer();
      onStep(null);
    };
  }, [root, tuning, position, positionBounds, onStep]);

  useLayoutEffect(() => {
    const sheet = tabSheet.current;
    if (!sheet) return;
    const measure = () => setTabWidth(Math.floor(sheet.clientWidth));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(sheet);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const cursor = tabCursor.current;
    const viewport = tabViewport.current?.closest<HTMLElement>("[data-android-landscape-stage]") ?? tabViewport.current;
    if (!cursor || !viewport || current < 0) return;
    const note = cursor.getBoundingClientRect();
    const area = viewport.getBoundingClientRect();
    if (note.bottom > area.bottom || note.top < area.top) viewport.scrollTop += note.top - area.top - 20;
    if (note.right > area.right) viewport.scrollLeft += note.right - area.right;
    else if (note.left < area.left) viewport.scrollLeft += note.left - area.left;
  }, [current, tabWidth]);

  async function start(activePreset = preset, activeBpm = bpm, shouldLoop = loop,
    segment: BarRange | null = barRange, includeCountIn = preRoll, ladder = speedLadder,
    station?: { index: number; seconds: number }) {
    const full = activePreset === preset ? timeline : generateDrill(activePreset, root, tuning, position, positionBounds, station ? defaultOptions : drillOptions);
    const { perBar, first, sequence } = drillPlaybackRange(activePreset, full, segment);
    const repeating = shouldLoop || !!segment || ladder;
    if (player.current || desktopSaveInProgress()) return;
    if (!Number.isInteger(activeBpm) || activeBpm < 30 || activeBpm > 240 || !sequence.length) {
      if (station) {
        setWorkout(null);
        setTimeLeft(0);
        message("这站没有可播放的练习音，日课已停止。", true);
      }
      return;
    }
    let active: Running | undefined;
    try {
      const audio = new AudioContext({ latencyHint: "interactive" });
      const output = webAudioOutput(audio);
      const backingFilter = audio.createBiquadFilter();
      backingFilter.type = "lowpass";
      backingFilter.frequency.value = 1750;
      backingFilter.Q.value = 0.7;
      const channels = { demo: audio.createGain(), metro: audio.createGain(), backing: audio.createGain() };
      channels.demo.gain.value = readPracticeGain("audition");
      channels.metro.gain.value = readPracticeGain("metronome");
      channels.backing.gain.value = readPracticeGain("backing") * 0.52;
      channels.demo.connect(output);
      channels.metro.connect(output);
      channels.backing.connect(backingFilter).connect(output);
      const focus = createDrillAudioLease(() => player.current?.audio === audio,
        () => acquireAndroidAudio("drill"), () => releaseAndroidAudio("drill"));
      active = { audio, channels, focus, audible: 0, presetId: activePreset.id, title: activePreset.title, bpm: activeBpm };
      player.current = active;
      setRunning(true);
      const activeBackingBars = backingOn ? drillBackingBars(activePreset, root) : [];
      setPreparingAudio(demo || activeBackingBars.length > 0);
      await audio.resume();
      if (!await focus.acquire() || player.current !== active) return;
      const [sampleMap, backingSampleMap] = await Promise.all([
        demo
          ? loadGuitarSamples(audio, sequence.flatMap((item) => item.notes.map((n) => n.midi)), tone)
          : Promise.resolve(new Map<number, AudioBuffer>()),
        activeBackingBars.length > 0
          ? loadGuitarSamples(
            audio,
            activeBackingBars.flatMap((bar) => [bar.rootMidi, ...bar.chordMidis]),
            "electric",
          )
          : Promise.resolve(new Map<number, AudioBuffer>()),
      ]);
      if (player.current !== active) return;
      const beatSec = (tempo: number) => 60 / tempo;
      const stepDuration = (tempo: number) => beatSec(tempo) / activePreset.subdivision;
      const initialStep = stepDuration(activeBpm);
      const cycleBeats = sequence.length / activePreset.subdivision;
      const isShuffle = activePreset.feel === "shuffle" && activePreset.subdivision === 2;
      const { origin, countBeats, firstNote } = drillStartTimes(audio.currentTime, activeBpm, includeCountIn);
      active.musicStart = firstNote;
      const musicEnd = station ? firstNote + station.seconds : Infinity;
      if (station) {
        active.musicEnd = musicEnd;
        // Cut any final ringing note before the rest, even if the UI timer wakes late.
        for (const channel of Object.values(channels)) channel.gain.setValueAtTime(0, musicEnd);
      }
      setPreparingAudio(false);
      let nextAt = firstNote;
      let lastVisible = -2;
      let lastAudible = 0;
      let lastCountBeat = 0;
      const activeStringVoices = new Map<number, GuitarVoiceHandle>();
      const activeBackingVoices: GuitarVoiceHandle[] = [];
      function playBackingChord(
        midis: readonly number[],
        startTime: number,
        lenSec: number,
        vol: number,
        staggerSec = 0.016,
        chokePrev = false,
      ) {
        if (chokePrev) {
          for (const voice of activeBackingVoices) voice.choke(startTime, 0.025);
          activeBackingVoices.length = 0;
        }
        const perNoteVol = vol / Math.max(1, Math.sqrt(midis.length));
        midis.forEach((midi, idx) => {
          const voice = playGuitarSample(
            audio,
            channels.backing,
            backingSampleMap.get(midi),
            midi,
            startTime + idx * staggerSec,
            perNoteVol,
            lenSec,
            undefined,
            { tail: 0.04, fade: Math.min(0.08, lenSec * 0.25) },
          );
          if (voice) activeBackingVoices.push(voice);
        });
      }
      function at(time: number) {
        let start = firstNote;
        let tempo = activeBpm;
        if (time < start - 1e-8) {
          const index = Math.max(0, Math.floor((time - origin + 1e-8) / initialStep));
          return { index, count: true, start: origin + index * initialStep, end: origin + (index + 1) * initialStep, tempo, done: false };
        }
        let bSec = beatSec(tempo);
        let cycle = bSec * cycleBeats;
        while (ladder && tempo < 160 && time + 1e-8 >= start + cycle) {
          start += cycle;
          tempo = Math.min(160, tempo + 4);
          bSec = beatSec(tempo);
          cycle = bSec * cycleBeats;
        }
        if (repeating) start += Math.max(0, Math.floor((time - start + 1e-8) / cycle)) * cycle;
        const elapsedBeats = Math.max(0, (time - start + 1e-8) / bSec);
        const index = isShuffle
          ? Math.floor(elapsedBeats) * 2 + (elapsedBeats - Math.floor(elapsedBeats) >= 2 / 3 - 1e-7 ? 1 : 0)
          : Math.max(0, Math.floor(elapsedBeats * activePreset.subdivision));
        const [startBeat, endBeat] = drillStepBeatBounds(index, activePreset.subdivision, activePreset.feel);
        return { index, count: false, start: start + startBeat * bSec, end: start + endBeat * bSec, tempo, done: index >= sequence.length };
      }
      // Queue all four pickup clicks once. The metronome toggle only controls the exercise itself.
      countBeats.forEach((time, index) => playWoodblockClick(audio, channels.metro, time, index === 0, 1.0));
      function queueUntil(now: number, horizon: number) {
        while (nextAt <= horizon && nextAt < musicEnd) {
          const event = at(nextAt);
          if (event.done) break;
          const time = Math.max(now, nextAt);
          const index = event.index;
          if (!event.count) {
            const step = sequence[index];
            const next = sequence[index + 1];
            if (metro && step.beat) {
              playWoodblockClick(audio, channels.metro, time, index % perBar === 0, 0.92);
            }
            if (activeBackingBars.length > 0 && step.beat) {
              const barIdx = Math.floor((first + index) / perBar) % activeBackingBars.length;
              const beatInBar = Math.floor((index % perBar) / activePreset.subdivision);
              const barChord = activeBackingBars[barIdx];
              const bSec = beatSec(event.tempo);
              const fullVoicing = [barChord.rootMidi, ...barChord.chordMidis];
              if (barChord.groove === "pad") {
                if (beatInBar === 0) playBackingChord(fullVoicing, time, bSec * 1.9, 0.44, 0.022, true);
                else if (beatInBar === 2) playBackingChord(barChord.chordMidis, time, bSec * 1.85, 0.30, 0.018, false);
              } else if (barChord.groove === "neoclassical") {
                if (beatInBar === 0) playBackingChord(fullVoicing, time, bSec * 3.8, 0.46, 0.02, true);
                else if (beatInBar === 2) playBackingChord([barChord.rootMidi], time, bSec * 1.8, 0.30, 0, false);
              } else if (barChord.groove === "power") {
                const power = [barChord.rootMidi, barChord.rootMidi + 7];
                if (beatInBar === 0) playBackingChord(fullVoicing, time, bSec * 0.72, 0.46, 0.008, true);
                else if (beatInBar === 2) playBackingChord(power, time, bSec * 0.65, 0.40, 0.008, true);
                else playBackingChord(power, time, bSec * 0.36, 0.28, 0.006, true);
              } else if (barChord.groove === "shuffle") {
                if (beatInBar === 0) playBackingChord(fullVoicing, time, bSec * 0.62, 0.44, 0.012, true);
                else if (beatInBar === 1) playBackingChord(barChord.chordMidis, time + bSec * (2 / 3), bSec * 0.28, 0.30, 0.008, false);
                else if (beatInBar === 2) playBackingChord(fullVoicing, time, bSec * 0.62, 0.38, 0.012, true);
                else if (beatInBar === 3) playBackingChord(barChord.chordMidis, time + bSec * (2 / 3), bSec * 0.28, 0.28, 0.008, false);
              } else if (barChord.groove === "funk") {
                if (beatInBar === 0) playBackingChord(fullVoicing, time, bSec * 0.38, 0.44, 0.01, true);
                else if (beatInBar === 1) playBackingChord(barChord.chordMidis, time + bSec * 0.5, bSec * 0.28, 0.34, 0.008, false);
                else if (beatInBar === 3) playBackingChord(barChord.chordMidis, time, bSec * 0.34, 0.36, 0.008, true);
              }
            }
            if (demo) {
              const stepSec = Math.max(0.03, event.end - event.start);
              if (!step.notes.length) {
                for (const voice of activeStringVoices.values()) voice.choke(time, 0.01);
                activeStringVoices.clear();
              } else {
                const isLegato = step.pick === "hammer" || step.pick === "pull";
                const noteLen = step.palmMute ? Math.max(0.035, stepSec * 0.44) : stepSec * 0.96;
                const noteFade = step.palmMute ? Math.min(0.016, noteLen * 0.35) : Math.min(0.022, stepSec * 0.14);
                const baseVol = (step.accent ? 0.88 : 0.66) * (isLegato ? 0.84 : 1) * (step.palmMute ? 0.86 : 1);
                const noteVol = baseVol / Math.max(1, Math.sqrt(step.notes.length));
                for (const note of step.notes) {
                  activeStringVoices.get(note.string)?.choke(time, isLegato ? 0.004 : 0.008);
                  const target = step.slide ? next?.notes.find((item) => item.string === note.string)?.midi : undefined;
                  const voice = playGuitarSample(
                    audio,
                    channels.demo,
                    sampleMap.get(note.midi),
                    note.midi,
                    time,
                    noteVol,
                    noteLen,
                    target,
                    { tail: step.palmMute ? 0.004 : target !== undefined ? 0.025 : 0.008, fade: noteFade },
                  );
                  if (voice) activeStringVoices.set(note.string, voice);
                }
              }
            }
          }
          nextAt = event.end;
        }
      }
      // Queue the opening notes with the pickup, before any UI timer can run late.
      queueUntil(audio.currentTime, firstNote + 0.35);
      const playback = active;
      const tick = () => {
        const now = audio.currentTime;
        // The scheduling clock leads the sound the player hears. Do not feed the
        // output clock back into oscillator scheduling or it will skip beats.
        const audible = audibleAudioTime(now, performance.now(), audio.getOutputTimestamp?.(), audio.baseLatency, audio.outputLatency);
        const previousAudible = lastAudible;
        lastAudible = Math.min(now, Math.max(lastAudible, audible));
        playback.audible = lastAudible;
        if (station && previousAudible < firstNote && lastAudible >= firstNote) {
          setWorkout((current) => current?.index === station.index && current.phase === "preparing"
            ? { index: station.index, phase: "playing" }
            : current);
        }
        if (lastAudible >= musicEnd) return;
        const display = at(lastAudible);
        if (display.done) { stop(); return; }
        const beat = display.count && lastAudible >= origin ? Math.floor(display.index / activePreset.subdivision) + 1 : 0;
        if (beat !== lastCountBeat) { lastCountBeat = beat; setCountBeat(beat); }
        const visible = lastAudible < origin || display.count ? -1 : first + display.index;
        if (visible !== lastVisible) {
          lastVisible = visible;
          setCurrent(visible);
          const next = visible < 0 ? sequence[0] : sequence[display.index + 1] ?? (repeating ? sequence[0] : null);
          onStep(
            visible < 0 ? null : sequence[display.index],
            next,
            { preRoll: display.count, highSpeed: display.tempo * activePreset.subdivision > 540 },
          );
        }
        if (display.tempo !== playback.bpm) {
          playback.bpm = display.tempo;
          setBpm(display.tempo);
        }
        if (nextAt < now - 0.004) nextAt = at(now).end;
        queueUntil(now, now + 0.35);
      };
      playback.interval = window.setInterval(tick, 25);
      tick();
    } catch (error) {
      if (active && player.current !== active) return;
      stop();
      if (station) {
        setWorkout(null);
        setTimeLeft(0);
      }
      message(`练功试听失败：${String(error)}`, true);
    }
  }

  function launchStation(index: number) {
    const station = plan.stations[index];
    const entry = station && drillPresets.find((item) => item.id === station[0]);
    if (!entry || !station) {
      stop();
      setWorkout(null);
      message(station ? "日课科目未找到。" : `已完成「${plan.title}」全部 ${plan.stations.length} 站。`, !!station);
      return;
    }
    stop();
    setId(entry.id);
    syncPresetBoard(entry);
    setBarRange(null);
    setTouchRange("off");
    setBpm(entry.bpm);
    setTimeLeft(station[1]);
    setWorkout({ index, phase: "preparing" });
    void start(resolveDrillPreset(entry), entry.bpm, true, null, preRoll, false, { index, seconds: station[1] });
  }

  function nextStation() {
    if (!workout) return;
    if (workout.index + 1 >= plan.stations.length) { launchStation(workout.index + 1); return; }
    stop();
    setTimeLeft(8);
    setWorkout({ index: workout.index + 1, phase: "rest", deadline: performance.now() + 8000 });
  }

  useEffect(() => {
    transition.current = () => {
      if (!workout || desktopSaveInProgress()) return;
      if (workout.phase === "rest") launchStation(workout.index);
      else nextStation();
    };
  });

  useEffect(() => {
    if (!workout || workout.phase === "preparing") return;
    const timer = window.setInterval(() => {
      const active = player.current;
      if (workout.phase === "playing" && (!active || active.musicEnd === undefined)) return;
      const seconds = workout.phase === "rest"
        ? (workout.deadline - performance.now()) / 1000
        : (active?.musicEnd ?? 0) - (active?.audible ?? 0);
      const remaining = Math.max(0, Math.ceil(seconds));
      setTimeLeft(remaining);
      if (remaining === 0) {
        window.clearInterval(timer);
        transition.current();
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, [workout]);

  async function exportDrillPng() {
    if (!drill.length || !validBpm || exporting) return;
    setExporting(true);
    try {
      const score = drillScore(preset, root, tuning, bpm, drill);
      const path = await saveDialog({ title: "导出练习谱 PNG", defaultPath: `${preset.title.replace(/[\\/:*?"<>|]/g, "_")}.png`,
        filters: [{ name: "PNG 图片", extensions: ["png"] }] });
      if (!path) return;
      const canvas = document.createElement("canvas");
      const layout = layoutScore(canvas, score);
      drawScore(canvas, layout);
      const blob = await canvasPng(canvas);
      await writeFile(path, new Uint8Array(await blob.arrayBuffer()));
      message("已导出当前练习的高清六线谱 PNG。");
    } catch (error) { message("练习谱导出失败：" + String(error), true); }
    finally { setExporting(false); }
  }

  async function exportWorkbookPdf() {
    if (!workbookIds.length || exporting) return;
    setExporting(true);
    try {
      const score = buildWorkbookScore(workbookIds, root, tuning, position, validBpm ? { [preset.id]: bpm } : {}, defaultOptions, workbookContext);
      if (!score.TabSections.length) { message("这些课在当前配方下没有可打印的练习音。", true); return; }
      const path = await saveDialog({
        title: "导出指板练功练习册 (A4 PDF)",
        defaultPath: `${score.Title}.pdf`,
        filters: [{ name: "PDF 文档", extensions: ["pdf"] }],
      });
      if (!path) return;
      const layout = layoutScore(document.createElement("canvas"), score);
      const pdf = await renderPdf(layout, (page) => message(`正在渲染练习册第 ${page}/${layout.pages.length} 页...`));
      await writeFile(path, pdf);
      message(`已导出 ${score.TabSections.length} 课练习册（共 ${layout.pages.length} 页）。`);
    } catch (error) {
      message(`练习册导出失败：${String(error)}`, true);
    } finally {
      setExporting(false);
    }
  }

  function setRange(range: BarRange | null) {
    if (workout) return;
    setBarRange(range);
    if (!range) barAnchor.current = undefined;
    if (!player.current) return;
    const nextBpm = player.current.bpm;
    stop();
    void start(preset, nextBpm, loop, range, false);
  }

  function pickBar(bar: number, extend: boolean) {
    if (workout) return;
    if (androidPractice && touchRange !== "off") {
      if (touchRange === "start") setTouchRange(bar);
      else {
        barAnchor.current = touchRange;
        setRange([Math.min(touchRange, bar), Math.max(touchRange, bar)]);
        setTouchRange("off");
      }
      return;
    }
    const anchor = barAnchor.current;
    if (extend && anchor !== undefined) {
      setRange([Math.min(anchor, bar), Math.max(anchor, bar)]);
      return;
    }
    if (barRange?.[0] === bar && barRange?.[1] === bar) { setRange(null); return; }
    barAnchor.current = bar;
    setRange([bar, bar]);
  }

  function togglePractice() {
    if (workout) return;
    setTouchRange("off");
    if (player.current) stop();
    else if (validBpm && drill.length) {
      if (androidPractice) {
        try { localStorage.setItem("stringnote.android.last-drill", JSON.stringify({ id: preset.id, bpm })); }
        catch { /* Practice still works when storage is unavailable. */ }
      }
      void start();
    }
  }

  const focusMode = running || !!workout;
  useEffect(() => {
    onFocusChange?.(focusMode);
  }, [focusMode, onFocusChange]);
  useEffect(() => () => onFocusChange?.(false), [onFocusChange]);

  const onPracticeKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.repeat || event.defaultPrevented || event.isComposing ||
      event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === "Escape") {
      if (!running && !workout) return;
      if (volume || document.querySelector("dialog[open],[role=dialog],[role=alertdialog],[role=menu][data-state=open],[role=listbox][data-state=open]")) return;
      event.preventDefault();
      event.stopPropagation();
      if (workout) setWorkout(null);
      stop();
      return;
    }
    if (event.code !== "Space" || workout) return;
    if (event.target instanceof Element && event.target.closest("input,textarea,select,button,a,[contenteditable=true],[role=menuitem],[role=tab],[role=option]")) return;
    if (document.querySelector("dialog[open],[role=dialog],[role=menu],[role=listbox]")) return;
    if (!player.current && (!validBpm || !drill.length)) return;
    event.preventDefault();
    togglePractice();
  });
  useEffect(() => {
    const handle = (event: KeyboardEvent) => onPracticeKey(event);
    window.addEventListener("keydown", handle, { capture: true });
    return () => window.removeEventListener("keydown", handle, { capture: true });
  }, []);

  const directoryRef = useRef<HTMLDivElement>(null);
  const activePresetRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const directory = directoryRef.current;
    const activePreset = activePresetRef.current;
    if (mobileLearning || !directory || !activePreset) return;
    const viewport = directory.getBoundingClientRect();
    const row = activePreset.getBoundingClientRect();
    if (row.top < viewport.top) directory.scrollTop += row.top - viewport.top;
    else if (row.bottom > viewport.bottom) directory.scrollTop += row.bottom - viewport.bottom;
  }, [preset.id, mobileLearning]);

  const step = timeline[current];
  const hoveredStep = !running && hoveredIndex !== null ? timeline[hoveredIndex] : undefined;
  const statusIndex = running ? current : (hoveredIndex ?? -1);
  const statusStep = running ? step : hoveredStep;
  const statusPick = statusStep && statusStep.notes.length > 0 ? drillPickDirection(preset, statusIndex, statusStep) : undefined;
  useEffect(() => {
    if (step?.key === undefined) return;
    setVisitedCofKeys((prev) => (prev.includes(step.key!) ? prev : [...prev, step.key!]));
  }, [step?.key]);
  const columns = 4 * preset.subdivision;
  const section = useMemo(() => drillScore(preset, root, tuning, preset.bpm, drill).TabSections[0],
    [preset, root, tuning, drill]);
  const barsPerRow = columns >= 20
    ? (tabWidth < 680 ? 1 : 2)
    : (tabWidth < 430 ? 1 : tabWidth < 780 ? 2 : 3);
  const liveRows = useMemo(() => section && tabWidth >= 120
    ? layoutTabRows(section, 0, tabWidth, false, barsPerRow) : [], [section, tabWidth, barsPerRow]);
  const playingBar = current < 0 ? -1 : Math.floor(current / columns);
  const playingColumn = current < 0 ? -1 : current % columns;
  const hoveredBar = !running && hoveredIndex !== null ? Math.floor(hoveredIndex / columns) : -1;
  const hoveredColumn = !running && hoveredIndex !== null ? hoveredIndex % columns : -1;
  function clearTabPreview() {
    if (hoveredIndex === null) return;
    setHoveredIndex(null);
    onPreviewStep?.(null, null);
  }
  function hoverTabMeasure(box: LiveTabRow["boxes"][number], clientX: number, rectLeft: number) {
    if (running || androidPractice) return;
    const relX = clientX - rectLeft;
    let col = box.first;
    for (let c = box.first; c < box.end; c++) {
      const nextX = tabColumnOffset(box, c + 1);
      if (relX < nextX || c === box.end - 1) {
        col = c;
        break;
      }
    }
    const idx = box.bar * columns + col;
    if (idx === hoveredIndex) return;
    const preview = timeline[idx] ?? null;
    if (!preview || !preview.notes.length) {
      clearTabPreview();
      return;
    }
    setHoveredIndex(idx);
    onPreviewStep?.(preview, timeline[idx + 1] ?? null);
  }

  const primaryTransport = (
<div className="daily-gym-transport-primary">
          <Button type="button" disabled={!!workout || (!running && (!validBpm || !drill.length))}
            className="daily-gym-start"
            aria-keyshortcuts={running ? "Space Escape" : "Space"}
            title={running ? "停止跟练（空格 / Esc）" : "空格：开始跟练"} onClick={togglePractice}>
            {running ? <><Square aria-hidden="true" /> 停止跟练</> : <><Play aria-hidden="true" /> 开始跟练</>}
          </Button>
          {focusMode && !mobileLearning ? (
            <div className="daily-gym-focus-summary">
              <strong className="daily-gym-focus-title">{preset.title}</strong>
              <span className="daily-gym-focus-bpm">{bpm} BPM</span>
              <span className="daily-gym-focus-hint">按 <kbd>Esc</kbd> 或 <kbd>Space</kbd> 停止</span>
            </div>
          ) : (
          <ButtonGroup className="daily-gym-bpm" aria-label="跟练速度">
            <Button type="button" size="sm" variant="ghost" className="h-6 w-6 p-0" disabled={running || bpm <= 30}
              aria-label="降低 5 BPM" onClick={() => setBpm((v) => normalizeDrillBpm(normalizeDrillBpm(v, preset.bpm) - 5, preset.bpm))}><Minus aria-hidden="true" /></Button>
            <Input aria-label="练习速度 BPM" type="number" min={30} max={240} step={1} value={Number.isNaN(bpm) ? "" : bpm} disabled={running}
              className="h-6 w-14 border-0 p-0 text-center text-xs font-semibold shadow-none"
              onChange={(event) => setBpm(event.target.valueAsNumber)}
              onBlur={(event) => setBpm(normalizeDrillBpm(event.currentTarget.valueAsNumber, preset.bpm))} />
            <ButtonGroupText className="px-1.5 text-[11px] text-muted-foreground">BPM</ButtonGroupText>
            <Button type="button" size="sm" variant="ghost" className="h-6 w-6 p-0" disabled={running || bpm >= 240}
              aria-label="增加 5 BPM" onClick={() => setBpm((v) => normalizeDrillBpm(normalizeDrillBpm(v, preset.bpm) + 5, preset.bpm))}><Plus aria-hidden="true" /></Button>
          </ButtonGroup>
          )}
          </div>
  );

  return (
    <div className="daily-gym-stage" data-drill-focus={focusMode ? "true" : undefined} data-android-practice-home={mobileLearning || undefined} aria-label="指板练功房">
      {!focusMode && <Card className="daily-gym-library flex flex-col overflow-hidden p-0" id={mobileLearning ? libraryId : undefined}>
        <DrillDirectoryDisclosure compact={mobileLearning} label="浏览练习目录" hint={drillPresets.length + " 项"} forceOpen={mobileLearning && !!workout}>
        <div className="daily-gym-directory-heading">
          <strong>练习目录 <span>{drillPresets.length}</span></strong>
          <FilePickerButton
            variant="outline"
            size="xs"
            className="h-7 rounded-md px-2 text-xs"
            accept=".db,.sqlite,.sqlite3,.json"
            disabled={legacyImporting}
            title="导入旧版练功历史"
            aria-label="导入旧版练功历史"
            onChange={(event) => {
              const file = event.currentTarget.files?.item(0);
              event.currentTarget.value = "";
              if (file) void importOldLog(file);
            }}
          >
            <Upload className="size-3.5" aria-hidden="true" />
            <span>{legacyImporting ? "读取中…" : "导入历史"}</span>
          </FilePickerButton>
        </div>
        <div className="border-b border-border bg-accent/65 px-3.5 py-3 text-xs">
          <div className="flex items-center gap-1.5 font-semibold text-accent-foreground">
            <Flame className="size-3.5 text-[var(--brand-ink)]" aria-hidden="true" />
            <span>连续 {stats.streak} 天 · 今日 {stats.todaySessions} 次 · 打卡 {stats.todayStamps} 次</span>
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            今日累计 <strong className="font-semibold text-foreground">{Math.max(0, Math.round(stats.todaySeconds / 60))} 分钟</strong>
            {stats.bestBpm > 0 ? <> · 本课最高 <strong className="font-semibold text-[var(--brand-ink)]">{stats.bestBpm} BPM</strong></> : ""}
          </div>
          {(stats.legacyTodayMinutes > 0 || stats.legacyTodayDrills > 0) && <div className="mt-1 text-[11.5px] text-muted-foreground">
            今日旧版记录：{stats.legacyTodayMinutes} 分钟 · {stats.legacyTodayDrills} 项
          </div>}

        </div>
        <div className="daily-plan">
          <button type="button" className="daily-plan-toggle" aria-expanded={planOpen}
            onClick={() => setPlanOpen(open => !open)}>
            <ListMusic size={15} />每日练琴日课
            <span className="ml-auto truncate font-normal text-muted-foreground">{plan.title}</span>
            <ChevronDown size={14} />
          </button>
          {planOpen && <div className="pb-3">
          <div className="daily-gym-plan-select flex items-center gap-1.5">
            <StudioSelect label="每日练琴日课" value={planIndex} disabled={!!workout} className="daily-gym-plan-trigger"
              onChange={(value) => setPlanIndex(Number(value))} options={plans.map((item, index) => [index, item.title])} />
            <Button type="button" size="sm" variant="outline" className="h-[31px] rounded-lg px-2.5 text-xs font-semibold" disabled={!!workout} onClick={() => launchStation(0)}><Play size={13} />开练</Button>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {plan.stations.map(([presetId, duration], index) => {
              const entry = drillPresets.find((item) => item.id === presetId);
              return <Button key={presetId} type="button" size="xs" variant="outline"
                className="h-6.5 rounded-md px-2 text-[11.5px]"
                title={entry?.title} disabled={!entry}
                onClick={() => { if (!entry) return; stop(); setId(entry.id); setBpm(entry.bpm); }}>
                {index + 1} · {duration % 60 === 0 ? `${duration / 60}m` : `${Math.floor(duration / 60)}m${duration % 60}s`}
              </Button>;
            })}
          </div>
          </div>}
        </div>
        <div className="grid gap-1.5 border-b border-border bg-secondary/35 px-3 py-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2 size-3.5 text-muted-foreground" aria-hidden="true" />
            <Input
              type="search"
              aria-label="搜索练习目录"
              placeholder={`搜索 ${drillPresets.length} 项练习…`}
              className="h-7.5 pl-7.5 pr-7 text-xs"
              value={drillSearch}
              onChange={(event) => setDrillSearch(event.target.value)}
            />
            {drillSearch && (
              <button
                type="button"
                aria-label="清空练习搜索"
                onClick={() => setDrillSearch("")}
                className="absolute right-1.5 top-1.5 inline-flex size-4.5 items-center justify-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground"
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <StudioSelect
              label="按练习分组筛选"
              className="min-w-0 flex-1"
              value={drillGroupFilter}
              options={[["", `全部 12 单元 (${drillPresets.length})`], ...groups.map((g) => [g, `${g} (${drillPresets.filter((entry) => entry.group === g).length})`] as const)]}
              onChange={setDrillGroupFilter}
            />
            <Button
              type="button"
              size="xs"
              variant={onlyLicks ? "secondary" : "outline"}
              aria-pressed={onlyLicks}
              className="h-6.5 shrink-0 gap-1 px-2 text-[11px]"
              title={`只看全部 ${totalLicks} 首单元结业实战小乐句`}
              onClick={() => setOnlyLicks((v) => !v)}
            >
              <Sparkles className="size-3" aria-hidden="true" />
              乐句 {totalLicks}
            </Button>
            {(drillSearch.trim() || drillGroupFilter || onlyLicks) && (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className="h-6.5 shrink-0 px-2 text-[11px]"
                onClick={() => { setDrillSearch(""); setDrillGroupFilter(""); setOnlyLicks(false); }}
              >
                重置
              </Button>
            )}
          </div>
        </div>
        <div ref={directoryRef} className="min-h-0 min-w-0 flex-1 space-y-3.5 overflow-x-hidden overflow-y-auto p-3" aria-label="练习目录">
          {(() => {
            const needle = drillSearch.trim().toLowerCase();
            const filteredEntries = drillPresets.filter((entry, idx) => {
              if (onlyLicks && !isLickPreset(entry)) return false;
              if (drillGroupFilter && entry.group !== drillGroupFilter) return false;
              if (!needle) return true;
              const num = String(idx + 1).padStart(2, "0");
              const hay = `${num} ${entry.title} ${entry.group} ${entry.tip}`.toLowerCase();
              return hay.includes(needle);
            });
            const visibleGroups = groups.filter((group) => filteredEntries.some((entry) => entry.group === group));
            if (!visibleGroups.length) {
              return (
                <div className="grid justify-items-center gap-2 rounded-xl border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                  <span>没有匹配的练习条目</span>
                  <Button type="button" size="xs" variant="outline" onClick={() => { setDrillSearch(""); setDrillGroupFilter(""); setOnlyLicks(false); }}>
                    清除筛选
                  </Button>
                </div>
              );
            }
            return visibleGroups.map((group) => {
              const items = filteredEntries.filter((entry) => entry.group === group);
              const meta = partMetaByGroup.get(group);
              const progressHint = meta
                ? meta.completed ? "★ 通关" : `${meta.doneDrills}/${meta.drills.length}`
                : String(items.length);
              return (
                <DrillDirectoryDisclosure key={group} compact={mobileLearning} group label={group} hint={progressHint}>
                  <div hidden={mobileLearning} className="flex items-center justify-between gap-2 px-2 pb-1.5 text-[11.5px] font-semibold tracking-wide text-muted-foreground">
                    <span className="truncate">{group}</span>
                    {meta && (
                      <span
                        className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10.5px] font-semibold tabular-nums ${
                          meta.completed
                            ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                            : meta.doneDrills > 0 || meta.lickDone
                              ? "bg-accent text-accent-foreground"
                              : "bg-secondary text-muted-foreground"
                        }`}
                        title={meta.completed ? "本单元基本功与实战乐句均已练习" : `基本功已练 ${meta.doneDrills}/${meta.drills.length}${meta.lickDone ? " · 乐句已挑战" : ""}`}
                      >
                        {meta.completed ? "★ 通关" : `${meta.doneDrills}/${meta.drills.length}`}
                      </span>
                    )}
                  </div>
                  <div className="grid gap-1">
                    {items.map((entry, itemIndex) => {
                      const active = entry.id === preset.id;
                      const entryIsLick = isLickPreset(entry);
                      const practiced = practicedIds.has(entry.id.toLowerCase());
                      const idx = drillPresets.indexOf(entry) + 1;
                      const prevIsDrill = itemIndex > 0 && !isLickPreset(items[itemIndex - 1]);
                      return (
                        <button key={entry.id} type="button" disabled={running || !!workout}
                          ref={active ? activePresetRef : undefined} aria-current={active ? "true" : undefined} title={entry.title}
                          onClick={() => {
                            setId(entry.id); setBpm(entry.bpm);
                            syncPresetBoard(entry);
                            if (mobileLearning) {
                              sessionRef.current?.focus({ preventScroll: true });
                              scrollWithinViewport(sessionRef.current);
                            }
                          }}
                          className={`flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-xl px-2.5 py-2 text-left text-[13px] transition ${
                            entryIsLick && prevIsDrill ? "mt-1 border-t border-dashed border-border/90 pt-2.5" : ""
                          } ${
                            active
                              ? entryIsLick
                                ? "bg-amber-500/14 font-semibold text-foreground shadow-2xs ring-1 ring-amber-500/45"
                                : "bg-accent font-semibold text-accent-foreground shadow-2xs ring-1 ring-[var(--tint-border)]"
                              : entryIsLick
                                ? "bg-amber-500/[0.06] text-foreground hover:bg-amber-500/12"
                                : "text-foreground/85 hover:bg-secondary"
                          }`}>
                          {entryIsLick ? (
                            <span className={`inline-flex h-5.5 shrink-0 items-center gap-0.5 rounded-md px-1.5 text-[10.5px] font-bold ${
                              active ? "bg-amber-600 text-white" : "bg-amber-500/18 text-amber-800 dark:text-amber-300"
                            }`}>
                              <Sparkles className="size-2.5" aria-hidden="true" />乐句
                            </span>
                          ) : (
                            <span className={`inline-flex h-5.5 w-6 shrink-0 items-center justify-center rounded-md text-[11px] font-semibold tabular-nums ${
                              active ? "bg-primary text-primary-foreground" : "bg-secondary text-muted-foreground"
                            }`}>
                              {String(idx).padStart(2, "0")}
                            </span>
                          )}
                          <span className="min-w-0 flex-1 truncate">{entryIsLick ? entry.title.replace(/^实战乐句\s*·\s*/, "") : entry.title}</span>
                          {practiced && (
                            <Check className={`size-3.5 shrink-0 ${entryIsLick ? "text-amber-600 dark:text-amber-400" : "text-[var(--brand-ink)]"}`} aria-label="已练习" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </DrillDirectoryDisclosure>
              );
            });
          })()}
        </div>
        </DrillDirectoryDisclosure>
      </Card>}

      <Card className="daily-gym-session min-w-0">
        {mobileLearning && !focusMode && <div className="android-drill-kicker" ref={sessionRef} tabIndex={-1}>
          <span>{resume?.id === id ? "继续上次练习" : "当前练习"}</span>
          <button type="button" className="android-drill-directory-link" aria-controls={libraryId} onClick={() => {
            const library = document.getElementById(libraryId);
            const trigger = library?.querySelector<HTMLButtonElement>(".android-disclosure-trigger");
            if (trigger?.getAttribute("aria-expanded") !== "true") trigger?.click();
            trigger?.focus({ preventScroll: true });
            scrollWithinViewport(library);
          }}>练习目录 <ChevronDown size={13} aria-hidden="true" /></button>
        </div>}
        {workout && <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--tint-border)] bg-accent p-2.5 text-xs">
          <span className="font-semibold text-accent-foreground">
            {plan.title} · 第 {workout.index + 1}/{plan.stations.length} 站 · {workout.phase === "rest" ? `放松手腕 ${timeLeft} 秒` : workout.phase === "preparing" ? (countBeat ? `预备拍 ${countBeat}/4` : "准备开练…") : `剩余 ${Math.floor(timeLeft / 60)}:${String(timeLeft % 60).padStart(2, "0")}`}
          </span>
          <div className="flex gap-1">
            <Button type="button" size="xs" variant="outline" onClick={() => workout.phase === "rest" ? launchStation(workout.index) : nextStation()}>
              {workout.phase === "rest" ? "继续开练" : "下一站 →"}
            </Button>
            <Button type="button" size="xs" variant="outline" onClick={() => { setWorkout(null); stop(); }}>结束日课</Button>
          </div>
        </div>}
        {landscapeLearning && <div className="daily-gym-transport android-landscape-primary-transport"
          aria-label="开始和速度" data-running={running || undefined}>{primaryTransport}</div>}
        {!focusMode && <div className="daily-gym-session-heading">
          <div className="daily-gym-heading-copy">
            <div className="flex flex-wrap items-center gap-2">
              {isLick && (
                <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/14 px-2 py-0.5 text-[11px] font-bold text-amber-800 dark:text-amber-300">
                  <Trophy className="size-3" aria-hidden="true" />结业实战乐句
                </span>
              )}
              <h3>{preset.title}</h3>
              {adaptsToBoardScale && (
                <span className="rounded-full border border-[var(--tint-border)] bg-accent px-2 py-0.5 text-[11px] font-semibold text-accent-foreground">
                  {pitchNames[root]} · {scales[preset.scale].label}
                </span>
              )}
              <span className="rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                建议 {preset.bpm} BPM
              </span>
              {stats.bestBpm > 0 && (
                <span className="rounded-full border border-[var(--tint-border)] bg-accent px-2 py-0.5 text-[11px] font-semibold text-accent-foreground">
                  ★ 最高 {stats.bestBpm} BPM
                </span>
              )}
            </div>
            <p className="mt-0.5">{preset.tip}</p>
            {isLick && (hasBacking || (currentPartMeta && (currentPartMeta.licks.length > 1 || currentPartMeta.doneDrills < currentPartMeta.drills.length))) && (
              <div className="daily-gym-lick-strip">
                {currentPartMeta && currentPartMeta.licks.length > 1 && (
                  <div className="inline-flex flex-wrap items-center gap-1" role="group" aria-label="切换本单元实战乐句">
                    <span className="mr-0.5 text-[11px] font-semibold text-muted-foreground">本单元乐句：</span>
                    {currentPartMeta.licks.map((entry, idx) => {
                      const selected = entry.id === preset.id;
                      const done = practicedIds.has(entry.id.toLowerCase());
                      return (
                        <button
                          key={entry.id}
                          type="button"
                          disabled={running || !!workout}
                          aria-pressed={selected}
                          title={entry.title}
                          onClick={() => {
                            setId(entry.id);
                            setBpm(entry.bpm);
                            syncPresetBoard(entry);
                          }}
                          className={`inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border px-2 text-[11px] font-semibold transition ${
                            selected
                              ? "border-amber-600 bg-amber-600 text-white"
                              : "border-amber-500/35 bg-background/80 text-amber-800 hover:bg-amber-500/12 dark:text-amber-300"
                          }`}
                        >
                          <span>乐句 {idx + 1}</span>
                          {done && <Check className="size-3" aria-hidden="true" />}
                        </button>
                      );
                    })}
                  </div>
                )}
                {hasBacking && (
                  <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                    <Music2 className="size-3.5 text-[var(--brand-ink)]" aria-hidden="true" />
                    伴奏进行：<strong>{backingBars.map((b) => b.chordName).join(" → ")}</strong>
                  </span>
                )}
                {currentPartMeta && currentPartMeta.doneDrills < currentPartMeta.drills.length && (
                  <span className="inline-flex flex-wrap items-center gap-1.5 text-muted-foreground">
                    <span>前置基本功已练 {currentPartMeta.doneDrills}/{currentPartMeta.drills.length}（可直接挑战）</span>
                    {currentPartMeta.nextUnpracticed && (
                      <button
                        type="button"
                        className="cursor-pointer font-semibold text-[var(--brand-ink)] underline-offset-2 hover:underline"
                        onClick={() => {
                          const target = currentPartMeta.nextUnpracticed!;
                          setId(target.id);
                          setBpm(target.bpm);
                          syncPresetBoard(target);
                        }}
                      >
                        先热身「{currentPartMeta.nextUnpracticed.title}」→
                      </button>
                    )}
                  </span>
                )}
              </div>
            )}
          </div>
          <div className="daily-gym-heading-actions">
            {!isLick && currentPartLick && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={running || !!workout}
                className="border-amber-500/40 bg-amber-500/[0.08] text-amber-800 hover:bg-amber-500/16 dark:text-amber-300"
                title={`练完基本功后，挑战「${currentPartLick.title}」`}
                onClick={() => {
                  setId(currentPartLick.id);
                  setBpm(currentPartLick.bpm);
                  syncPresetBoard(currentPartLick);
                }}
              >
                <Sparkles aria-hidden="true" /> 挑战本单元乐句 ({currentPartMeta?.licks.length ?? 1})
              </Button>
            )}
            <Button type="button" size="sm" variant="outline" disabled={!progressReady || !validBpm || !drill.length} onClick={stamp}>
              <Star aria-hidden="true" /> 打卡当前速度
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button type="button" size="sm" variant="outline">
                <Download aria-hidden="true" /> {exporting ? "生成中…" : "导出"} <ChevronDown aria-hidden="true" />
              </Button></DropdownMenuTrigger>
                <DropdownMenuContent className="min-w-44" align="end" sideOffset={6} collisionPadding={8}>

            <DropdownMenuItem disabled={running}
              onSelect={() => setWorkbookOpen(true)}>
              指板练习册（A4 打印 / PDF / 长图）…
            </DropdownMenuItem>
            <DropdownMenuItem disabled={running}
              onSelect={() => setWorkbookIds((prev) => prev.includes(preset.id) ? prev : [...prev, preset.id])}>
              {workbookIds.includes(preset.id) ? "✓ 已入练习册" : "+ 加入练习册"}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={exporting || !workbookIds.length}
              onSelect={() => void exportWorkbookPdf()}>
              {exporting ? "生成中…" : `快捷导出 PDF (${workbookIds.length} 课)`}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={exporting || running || !!workout || !drill.length || !validBpm}
              onSelect={() => void exportDrillPng()}>导出练习 PNG</DropdownMenuItem>
            {insert && <DropdownMenuItem disabled={running || !!workout || !drill.length || !validBpm}
              onSelect={() => {
                const section = drillScore(preset, root, tuning, bpm, drill).TabSections[0];
                if (section) void insert({ ...section, Title: "指板练习 · " + preset.title, CapoFretOverride: 0 });
              }}>插入当前曲谱</DropdownMenuItem>}
            <DropdownMenuItem disabled={running || !!workout || !drill.length || !validBpm}
              onSelect={() => save(drillScore(preset, root, tuning, bpm, drill))}>另存为曲谱</DropdownMenuItem>
          {workbookIds.length > 0 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" disabled={exporting}
                onSelect={() => setWorkbookIds([])}>清空练习册</DropdownMenuItem>
            </>
          )}

                </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>}

        <div className="daily-gym-transport" aria-label="练习控制" data-running={running || undefined}>
          {!landscapeLearning && primaryTransport}
          <div className="daily-gym-transport-tools">
            <div className="daily-gym-control-group" role="group" aria-label="声音">
              {!focusMode && <>
              <Toggle type="button" size="sm" className="daily-gym-control" pressed={demo} disabled={running} onPressedChange={setDemo}>
                <AudioLines aria-hidden="true" />示范音
              </Toggle>
              {hasBacking && (
                <Toggle type="button" size="sm" className="daily-gym-control" pressed={backingOn} disabled={running}
                  title="开启后，底层同步铺设柔和电吉他和弦伴奏"
                  onPressedChange={setBackingOn}>
                  <Music2 aria-hidden="true" />和弦伴奏
                </Toggle>
              )}
              <Toggle type="button" size="sm" className="daily-gym-control" pressed={metro} disabled={running} onPressedChange={setMetro}>
                <Metronome aria-hidden="true" />节拍器
              </Toggle>
              </>}
              <Popover open={volume} onOpenChange={setVolume}>
                <PopoverTrigger asChild>
                  <Button type="button" size="sm" variant="ghost" className="daily-gym-control"><Volume2 aria-hidden="true" />音量</Button>
                </PopoverTrigger>
                <PopoverContent align="start" sideOffset={8} collisionPadding={12} aria-label="跟练音量" className="daily-gym-volume-popover">
                  <PopoverHeader>
                    <PopoverTitle>跟练音量</PopoverTitle>
                    <PopoverDescription>与练琴和设置混音台实时联动</PopoverDescription>
                  </PopoverHeader>
                  {([
                    ["audition", "示范音", demoVolume],
                    ...(hasBacking ? [["backing", "和弦伴奏", backingVolume] as const] : []),
                    ["metronome", "节拍器", metroVolume],
                  ] as const).map(([channel, label, value]) => (
                    <div key={channel} className="daily-gym-volume-row">
                      <Button type="button" size="xs" variant="ghost" className="h-6 w-6 shrink-0 p-0"
                        aria-label={value === 0 ? `取消${label}静音` : `静音${label}`}
                        onClick={() => {
                          if (value > 0) {
                            prevLevels.current[channel] = value;
                            savePracticeVolume(channel, 0);
                          } else {
                            savePracticeVolume(channel, prevLevels.current[channel] || practiceVolumeDefaults[channel]);
                          }
                        }}>
                        {value === 0 ? <VolumeX className="size-3.5 text-muted-foreground" aria-hidden="true" /> : <Volume2 className="size-3.5" aria-hidden="true" />}
                      </Button>
                      <span>{label}</span>
                      <Slider aria-label={`${label}音量`} min={0} max={100} value={[value]}
                        onValueChange={([next]) => {
                          if (typeof next !== "number") return;
                          if (next > 0) prevLevels.current[channel] = next;
                          savePracticeVolume(channel, next);
                        }} />
                      <output>{value}%</output>
                    </div>
                  ))}
                  <div className="flex justify-end border-t border-border pt-1.5">
                    <Button type="button" size="xs" variant="ghost" className="text-[11px] text-muted-foreground"
                      onClick={() => resetPracticeVolumes(hasBacking ? ["audition", "backing", "metronome"] : ["audition", "metronome"])}>
                      <RotateCcw className="size-3" aria-hidden="true" />重置默认音量
                    </Button>
                  </div>
                </PopoverContent>
              </Popover>
              {focusMode && onToggleBoard && (
                <Button type="button" size="sm" variant="ghost" className="daily-gym-control"
                  aria-pressed={boardVisible}
                  title={boardVisible ? "收起指板，谱面全屏显示" : "展开紧凑指板"}
                  onClick={onToggleBoard}>
                  {boardVisible ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
                  {boardVisible ? "收起指板" : "显示指板"}
                </Button>
              )}
            </div>
            {!focusMode && <div className="flex flex-wrap items-center gap-1.5">
              <div className="daily-gym-control-group" role="group" aria-label="跟练方式">
                <Toggle type="button" size="sm" className="daily-gym-control" pressed={preRoll} disabled={running}
                  title="开启后先数四拍，再进入第一个示范音" onPressedChange={setPreRoll}>
                  <TimerReset aria-hidden="true" />{preRoll ? "预备 4 拍" : "预备拍已关"}
                </Toggle>
                <Toggle type="button" size="sm" className="daily-gym-control" pressed={speedLadder}
                  title="每完整一轮增加 4 BPM，最高提到 160 BPM"
                  disabled={running || !!workout} onPressedChange={setSpeedLadder}>
                  <TrendingUp aria-hidden="true" />阶梯提速
                </Toggle>
                <label className="daily-gym-switch-label" title="循环跟练">
                  <Repeat2 aria-hidden="true" />
                  <span>循环</span>
                  <Switch type="button" size="sm" checked={loop} disabled={running} onCheckedChange={setLoop} aria-label="循环跟练" />
                </label>
              </div>
            </div>}
          </div>
        </div>

        {isCofPreset && (
          <CircleOfFifthsDial
            currentPitch={step?.key ?? root}
            nextPitch={step?.nextKey ?? ((root + (preset.pattern.startsWith("CircleOf5ths") ? 7 : 5)) % 12)}
            visitedPitches={visitedCofKeys}
            totalKeys={cofKeyCount}
            direction={preset.pattern.startsWith("CircleOf5ths") ? "5ths" : "4ths"}
            positionLabel={drillWindow(preset, root, tuning, position, positionBounds, drillOptions).join("–") + " 品"}
          />
        )}

        <section className="daily-gym-tablature" aria-label="实时六线谱">
          <div className="daily-gym-score-heading">
            <div className="daily-gym-score-title">
              <ListMusic aria-hidden="true" /><strong>实时六线谱</strong><small>4/4</small>
              {mobileLearning && !focusMode && (
                <Button type="button" size="xs" variant={recipeOpen ? "secondary" : "outline"} aria-expanded={recipeOpen}
                  onClick={() => setRecipeOpen(!recipeOpen)}>
                  <SlidersHorizontal aria-hidden="true" />谱面参数
                </Button>
              )}
            </div>
            <div className="daily-gym-score-range flex-wrap">
              <span role={androidPractice ? "status" : undefined}>{touchRange === "start" ? "点起始小节" : typeof touchRange === "number"
                ? `已选第 ${touchRange + 1} 小节，再点结束小节` : barRange ? `循环第 ${barRange[0] + 1}–${barRange[1] + 1} 小节`
                  : androidPractice ? "点小节循环" : "点小节循环 · Shift 扩选"}</span>
              {androidPractice && <Button type="button" size="sm" variant="outline" aria-pressed={touchRange !== "off"}
                disabled={!!workout || !drill.length} onClick={() => setTouchRange(touchRange === "off" ? "start" : "off")}>
                {touchRange === "off" ? "选 A–B 小节" : "取消 A–B 选择"}</Button>}
              {barRange && touchRange === "off" && <Button type="button" size="xs" variant="ghost" disabled={!!workout} onClick={() => setRange(null)}>清除选段</Button>}
            </div>
          </div>
          {!focusMode && (!mobileLearning || recipeOpen) && (!isLick || preset.position === "FixedWindow5To8") && (
            <div className="daily-gym-tab-toolbar" aria-label="谱面参数与把位">
              {showPositionModeSelect && (
                <DrillSelect label="把位" value={preset.position} disabled={running || !!workout}
                  onChange={(nextPosition) => {
                    setRecipe({ ...recipe, position: nextPosition });
                    if (nextPosition === "ThreeNotesPerString") onSelectLayer?.("3nps");
                  }}
                  options={[
                    [defaultDrillPosition, "跟随指板"],
                    ["FixedWindow5To8", "固定品窗"],
                    ...(supportsDrill3nps(preset) ? [["ThreeNotesPerString", "每弦三音"]] as const : []),
                  ]} />
              )}
              {preset.position === "FixedWindow5To8" && (
                <DrillSelect label="品位" value={String(fixedStartFret)} disabled={running || !!workout}
                  onChange={(value) => setDrillOptions({ fixedWindowStartFret: Number(value) })}
                  options={Array.from({ length: 12 }, (_, idx) => [String(idx + 1), `${idx + 1}–${idx + 4} 品`] as const)} />
              )}
              {!isLick && (
                <>
                  <DrillSelect label="细分" value={String(preset.subdivision)} disabled={running || !!workout}
                    onChange={(value) => setRecipe({ ...recipe, subdivision: Number(value) })}
                    options={[["2", "八分"], ["3", "三连音"], ["4", "十六分"], ["6", "六连音"]]} />
                  {preset.subdivision === 2 && (
                    <DrillSelect label="律动" value={preset.feel === "shuffle" ? "shuffle" : "straight"} disabled={running || !!workout}
                      onChange={(value) => setRecipe({ ...recipe, feel: value as DrillFeel })}
                      options={[["straight", "平直"], ["shuffle", "摇摆 2:1"]]} />
                  )}
                  <DrillSelect label="重音" value={preset.accent} disabled={running || !!workout}
                    onChange={(accent) => setRecipe({ ...recipe, accent })}
                    options={[["BeatDownbeat", "正拍"], ["OffbeatUpbeat", "反拍"], ["OffbeatSecond16th", "每拍第 2 音"], ["GroupOf3CrossBeat", "每三音"], ["Compound332", "3+3+2"]]} />
                </>
              )}
              {isCofPreset && (
                <>
                  <DrillSelect label="转调" value={String(cofKeyCount)} disabled={running || !!workout}
                    onChange={(value) => setDrillOptions({ cofKeyCount: Number(value) === 12 ? 12 : 5 })}
                    options={[["5", "精简 5 调"], ["12", "完整 12 调"]]} />
                  <DrillSelect label="每调" value={String(cofBarsPerKey)} disabled={running || !!workout}
                    onChange={(value) => setDrillOptions({ cofBarsPerKey: value === "1" ? 1 : value === "4" ? 4 : 2 })}
                    options={[["1", "1 小节"], ["2", "2 小节"], ["4", "4 小节"]]} />
                </>
              )}
              {(Object.keys(recipe).length > 0 || fixedStartFret !== 5 || cofKeyCount !== 5 || cofBarsPerKey !== 2) && (
                <Button type="button" size="xs" variant="ghost" className="daily-gym-recipe-reset"
                  disabled={running || !!workout}
                  onClick={() => { setRecipe(defaultRecipe); setDrillOptions(defaultOptions); }}>
                  <RotateCcw aria-hidden="true" />恢复默认
                </Button>
              )}
              {activeShapeMeta && (
                <span className="daily-gym-shape-badge" style={{ color: shapeAccentColors[activeShapeMeta.letter] }}>
                  {activeShapeMeta.letter}·{activeShapeMeta.solfege} 型
                  <small>{drillFretSpan || `${activeShapeInfo!.bounds[0]}–${activeShapeInfo!.bounds[1]} 品`}</small>
                </span>
              )}
            </div>
          )}
          {!focusMode && scaleMismatch && (
            <div className="daily-gym-scale-notice" role="status">
              <span>
                本课固定按 <strong>{scales[preset.scale].label}</strong> 生成（上方指板当前为 {scales[boardScale].label}）
              </span>
              <Button type="button" size="xs" variant="outline" disabled={running || !!workout}
                onClick={() => onSyncScale?.(preset.scale)}>
                同步指板音阶
              </Button>
            </div>
          )}
          {!drill.length && <p role="status" className="text-xs text-muted-foreground">
            当前配方没有可演奏的完整练习，请换把位、品窗或调弦。
          </p>}
          <div className="daily-gym-play-status" data-playing={running || undefined} data-previewing={(!running && Boolean(hoveredStep)) || undefined}>
          {running || hoveredStep ? (
            <output className="daily-gym-live-readout">
              {running && !step ? (
                <span>{countBeat > 0 ? `预备第 ${countBeat} / 4 拍 · 指板已预亮起手音` : preparingAudio ? "准备音色…" : "准备跟练…"}</span>
              ) : statusStep ? (
                <>
                  {!running && <span className="daily-gym-status-pill" data-kind="preview">指板预览</span>}
                  <span>第 {Math.floor(statusIndex / columns) + 1} 小节</span>
                  {hasBacking && (
                    <span className="daily-gym-status-pill" data-kind="backing">
                      伴奏 {backingBars[Math.floor(statusIndex / columns) % backingBars.length]?.chordName}
                    </span>
                  )}
                  {statusStep.key !== undefined && <span className="daily-gym-status-pill" data-kind="key">{pitchNames[statusStep.key]} 调</span>}
                  {statusStep.shape && <span className="daily-gym-status-pill" data-kind="shape">{statusStep.shape} 形</span>}
                  <span className="daily-gym-status-notes">
                    {statusStep.notes.length
                      ? statusStep.notes.map((note) => `${6 - note.string}弦${note.fret}品 ${noteNameForKey(note.midi, statusStep.key ?? root)}`).join(" + ")
                      : "休止"}
                  </span>
                  {statusPick && (
                    <span
                      className="daily-gym-status-pill"
                      data-kind={statusPick}
                      title={
                        statusPick === "down" ? "建议右手下拨"
                          : statusPick === "up" ? "建议右手上拨"
                          : statusPick === "hammer" ? "左手击弦（不拨）"
                          : "左手勾弦（不拨）"
                      }
                    >
                      {statusPick === "down" ? "↓ 下拨" : statusPick === "up" ? "↑ 上拨" : statusPick === "hammer" ? "H 击弦" : "P 勾弦"}
                    </span>
                  )}
                  {statusStep.palmMute && <span className="daily-gym-status-pill" data-kind="pm">P.M. 闷音</span>}
                  {statusStep.accent && <span className="daily-gym-status-pill" data-kind="accent">&gt; 重音</span>}
                  {statusStep.slide && <span className="daily-gym-status-pill" data-kind="slide">S 滑音</span>}
                </>
              ) : null}
            </output>
          ) : (
            <div className="daily-gym-score-meta" aria-label="练习概要">
              <span><strong>{Math.ceil(drill.length / (4 * preset.subdivision))}</strong> 小节</span>
              <span>
                <Layers2 aria-hidden="true" />
                {preset.subdivision === 6 ? "十六分六连音"
                  : preset.subdivision === 3 ? "八分三连音"
                  : preset.subdivision === 4 ? "十六分音符"
                  : preset.feel === "shuffle" ? "摇摆 Shuffle (2:1)" : "八分音符"}
              </span>
              <span>建议 <strong>{preset.bpm} BPM</strong></span>
              {!androidPractice && <span className="text-muted-foreground/80">悬停六线谱可联动预览指板</span>}
            </div>
          )}
        </div>
          <div ref={tabViewport} tabIndex={-1} role="region" aria-label="跟练六线谱" aria-keyshortcuts="Space"
            className="daily-gym-tab-scroll overflow-auto px-3 py-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
            <div ref={tabSheet} className="daily-gym-tab-sheet" onPointerLeave={clearTabPreview}>
              {liveRows.map((row, rowIndex) => <div key={rowIndex} className="daily-gym-score-row" style={{ height: row.height }}>
                <DrillTabCanvas row={row} width={tabWidth} />
                {row.boxes.map((box) => {
                  const picked = touchRange === "start" ? false : typeof touchRange === "number" ? box.bar === touchRange
                    : !!barRange && box.bar >= barRange[0] && box.bar <= barRange[1];
                  const playing = box.bar === playingBar && playingColumn >= box.first && playingColumn < box.end;
                  const hovering = !running && box.bar === hoveredBar && hoveredColumn >= box.first && hoveredColumn < box.end;
                  const playX = tabColumnOffset(box, playingColumn);
                  const playWidth = tabColumnOffset(box, playingColumn + 1) - playX;
                  const hoverX = hovering ? tabColumnOffset(box, hoveredColumn) : 0;
                  const hoverWidth = hovering ? tabColumnOffset(box, hoveredColumn + 1) - hoverX : 0;
                  return <div key={box.bar + ":" + box.first} className="daily-gym-tab-measure">
                    <button type="button" className="daily-gym-select-measure" disabled={!!workout}
                      data-selectable={!workout || undefined} aria-pressed={picked}
                      style={{ left: box.left, width: box.width, top: Math.max(0, box.top - 19), height: box.height + 38 }}
                      title={`第 ${box.bar + 1} 小节${androidPractice ? "" : " · 悬停预览指板，点击选段，Shift 扩选"}`}
                      onPointerMove={(event) => hoverTabMeasure(box, event.clientX, event.currentTarget.getBoundingClientRect().left)}
                      onClick={(event) => {
                        pickBar(box.bar, event.shiftKey);
                        // After pointer selection, Space should run the selected passage.
                        // Keep keyboard focus on the button when activated with Space/Enter.
                        if (event.detail > 0) tabViewport.current?.focus({ preventScroll: true });
                      }}>
                      <span className="sr-only">第 {box.bar + 1} 小节</span>
                    </button>
                    {hovering && <div className="daily-gym-hover-cursor" aria-hidden="true"
                      style={{ left: box.left + hoverX, top: box.top - 3, width: Math.max(3, hoverWidth), height: box.height + 7 }} />}
                    {playing && <div ref={tabCursor} className="daily-gym-live-cursor" aria-current="step"
                      style={{ left: box.left + playX, top: box.top - 3, width: Math.max(3, playWidth), height: box.height + 7 }} />}
                  </div>;
                })}
              </div>)}
            </div>
          </div>
        </section>

        {!focusMode && <div className="daily-gym-below-score">
        <DrillGrowth history={stats.presetHistory} bestBpm={stats.bestBpm} masteredBpm={stats.masteredBpm} />
        {(!progressReady || unsaved) && <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span>{unsaved ? "有练功记录尚未保存" : "练功记录未加载"}</span>
          <Button type="button" size="xs" variant="outline" onClick={() => {
            void flushDrillProgress().catch((error) => message("无法保存练功历史：" + String(error), true));
          }}>重试</Button>
        </div>}
        </div>}
      </Card>
      <DrillWorkbookDialog
        open={workbookOpen}
        onOpenChange={setWorkbookOpen}
        root={root}
        tuning={tuning}
        position={position}
        drillOptions={defaultOptions}
        context={workbookContext}
        activeSpeed={validBpm ? { id: preset.id, bpm } : undefined}
        bestBpms={bestBpms}
        selectedIds={workbookIds}
        onChangeSelectedIds={setWorkbookIds}
        message={message}
      />
    </div>
  );
}
