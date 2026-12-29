import {
  AudioLines, BookOpen, Bookmark, ChevronDown, Clock3, Grid2X2, Guitar, Headphones,
  ListMusic, Play, RefreshCw, SlidersHorizontal, Sparkles, Volume2, VolumeX, Zap,
} from "lucide-react";
import type { ReactNode } from "react";
import { StudioSelect } from "@/components/studio-select";
import { StudioPills } from "@/components/theory-workbench";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Toggle } from "@/components/ui/toggle";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cagedShapeMeta, drillPresets, type DrillBoardConstraint, type DrillBoardSpotlight, type DrillStep } from "@/features/theory";
import type { LessonSync } from "@/components/theory-lessons";
import { guitarTones, type GuitarTone } from "@/session";
import { pitchNames, scales, type ScaleId } from "@/theory";
import type { JamTargetPitchClasses } from "@/theory-coaches";
import type { FretboardWood } from "@/theme";
import { guitarTunings, noteName } from "@/tunings";
import {
  CAGED_COLORS,
  CAGED_LETTERS,
  INTERVAL_LABELS,
  NPS_COLORS,
  type CagedLetter,
  type CoordinatePosition,
  type FretLabelMode,
  type TheoryLayer,
  type TheoryPanel,
  type TuningId,
} from "./fretboard-geometry";
import { pitchClass } from "@/theory";

export function TheoryBoardCommands(props: {
  mode: "drill" | "theory";
  workbenchId: string;
  compactAndroid: boolean;
  landscapeLearning: boolean;
  boardToolsOpen: boolean;
  boardIsCollapsed: boolean;
  isShortViewport: boolean;
  boardControlsOpen: boolean;
  boardView: "full" | "compact" | "hidden";
  wood: FretboardWood;
  onChangeWood: (wood: FretboardWood) => void;
  tone: GuitarTone;
  onChangeTone: (tone: GuitarTone) => void;
  tuningId: TuningId;
  capo: number;
  layer: TheoryLayer;
  capsules: boolean;
  onToggleCapsules: () => void;
  showTrajectory: boolean;
  onToggleTrajectory: () => void;
  muted: boolean;
  onToggleMuted: (next: boolean) => void;
  hasLesson: boolean;
  canSyncScore: boolean;
  onSyncScore: () => void;
  onChangeTuning: (next: TuningId) => void;
  onChangeCapo: (next: number) => void;
  onPlayShape: () => void;
  onPlayTriad: () => void;
  onToggleBoardControls: () => void;
  onSelectBoardView: (next: "full" | "compact" | "hidden") => void;
}) {
  const {
    mode, workbenchId, compactAndroid, landscapeLearning, boardToolsOpen, boardIsCollapsed,
    isShortViewport, boardControlsOpen, boardView, wood, onChangeWood, tone, onChangeTone,
    tuningId, capo, layer, capsules, onToggleCapsules, showTrajectory, onToggleTrajectory,
    muted, onToggleMuted, hasLesson, canSyncScore, onSyncScore, onChangeTuning, onChangeCapo,
    onPlayShape, onPlayTriad, onToggleBoardControls, onSelectBoardView,
  } = props;

  const boardAdvancedSettings = (
    <div className="grid gap-3 text-xs">
      <div className="grid gap-1.5">
        <span className="font-medium text-muted-foreground">木色与试听音色</span>
        <div className="flex flex-wrap items-center gap-2">
          <StudioPills<FretboardWood> value={wood} onChange={onChangeWood} label="指板木色" options={[["ebony", "乌木"], ["rosewood", "玫瑰木"], ["maple", "枫木"]]} />
          <StudioSelect label="指板试听音色" value={tone} options={guitarTones.map(({ value, label }) => [value, label])} onChange={(v) => onChangeTone(v as GuitarTone)} />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <label className="grid gap-1 text-muted-foreground">调弦
          <StudioSelect label="指板调弦" value={tuningId} disabled={hasLesson} onChange={(v) => onChangeTuning(v as TuningId)}
            options={Object.entries(guitarTunings).map(([id, value]) => [id, value.label])} />
        </label>
        <label className="grid gap-1 text-muted-foreground">变调夹 (Capo)
          <StudioSelect label="指板变调夹" value={capo} disabled={hasLesson} onChange={(v) => onChangeCapo(Number(v))}
            options={Array.from({ length: 13 }, (_, index) => [index, index === 0 ? "不夹" : index + " 品"] as const)} />
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2">
        {layer === "caged" && <Button type="button" size="xs" variant={capsules ? "secondary" : "outline"} aria-pressed={capsules} onClick={onToggleCapsules}>双音胶囊</Button>}
        {mode === "drill" && <Button type="button" size="xs" variant={showTrajectory ? "secondary" : "outline"} aria-pressed={showTrajectory} onClick={onToggleTrajectory} title="播放或悬停六线谱时，在指板上显示音符移动/滑音轨迹线">轨迹线</Button>}
        <Button type="button" size="xs" variant="outline" disabled={!canSyncScore || hasLesson} onClick={onSyncScore}><RefreshCw className="size-3.5" aria-hidden="true" />同步曲谱调号</Button>
        <Button type="button" size="xs" variant={muted ? "secondary" : "outline"} aria-pressed={muted} onClick={() => onToggleMuted(!muted)} aria-label="指板静音" title={muted ? "取消静音" : "静音"}>
          {muted ? <VolumeX className="size-3.5" aria-hidden="true" /> : <Volume2 className="size-3.5" aria-hidden="true" />}{muted ? "取消静音" : "静音"}
        </Button>
      </div>
    </div>
  );

  return (
    <div className="fretboard-commands" hidden={compactAndroid && !landscapeLearning && !boardToolsOpen} aria-label="指板工具">
      <div className="fretboard-command-group" role="group" aria-label="试听">
        <Button type="button" size="sm" variant="secondary" className="fretboard-audition" hidden={compactAndroid} onClick={onPlayShape}><Play aria-hidden="true" />播指型</Button>
        <Button type="button" size="sm" variant="ghost" onClick={onPlayTriad}><AudioLines aria-hidden="true" />听和弦</Button>
      </div>
      <div className="fretboard-command-group" role="group" aria-label="指板视图与设置">
        {!compactAndroid && !boardIsCollapsed && (isShortViewport || mode === "drill") && (
          <Button type="button" size="sm" variant={boardControlsOpen ? "secondary" : "outline"} aria-expanded={boardControlsOpen}
            aria-controls={`${workbenchId}-board-controls`} title={boardControlsOpen ? "收起调号、音阶与把位参数条" : "展开调号、音阶与把位参数条"}
            onClick={onToggleBoardControls}>
            <span>调号/把位</span>
            <ChevronDown className={`size-3.5 transition-transform ${boardControlsOpen ? "rotate-180" : ""}`} aria-hidden="true" />
          </Button>
        )}
        {!compactAndroid ? (
          <Popover>
            <PopoverTrigger asChild><Button type="button" size="sm" variant="outline" aria-label="指板设置"><SlidersHorizontal className="size-3.5" aria-hidden="true" />设置</Button></PopoverTrigger>
            <PopoverContent align="end" sideOffset={6} collisionPadding={10} className="w-[min(310px,calc(100vw-20px))] rounded-xl border-border bg-card p-3.5 text-card-foreground shadow-lg">
              {boardAdvancedSettings}
            </PopoverContent>
          </Popover>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5">
            <StudioPills<FretboardWood> value={wood} onChange={onChangeWood} label="指板木色" options={[["ebony", "乌木"], ["rosewood", "玫瑰木"], ["maple", "枫木"]]} />
            {landscapeLearning ? (
              <StudioSelect label="指板试听音色" value={tone} options={guitarTones.map(({ value, label }) => [value, label])} onChange={(v) => onChangeTone(v as GuitarTone)} />
            ) : (
              <Select value={tone} onValueChange={(v) => onChangeTone(v as GuitarTone)}>
                <SelectTrigger size="sm" className="fretboard-tone-trigger" aria-label="指板试听音色"><Guitar aria-hidden="true" /><SelectValue /></SelectTrigger>
                <SelectContent position="popper" sideOffset={6} collisionPadding={10} className="studio-control-menu">
                  {guitarTones.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
                </SelectContent>
              </Select>
            )}
            <Button type="button" size="sm" variant="ghost" disabled={!canSyncScore || hasLesson} onClick={onSyncScore}><RefreshCw aria-hidden="true" />同步曲谱</Button>
          </div>
        )}
        {!landscapeLearning && (
          <ToggleGroup type="single" size="sm" className="studio-segmented" aria-label="指板高度视图" value={boardView}
            onValueChange={(value) => { if (value === "full" || value === "compact" || value === "hidden") onSelectBoardView(value); }}>
            <ToggleGroupItem value="full" title="显示完整高度指板">完整</ToggleGroupItem>
            <ToggleGroupItem value="compact" title="紧凑指板高度，留出更多下方内容空间">紧凑</ToggleGroupItem>
            <ToggleGroupItem value="hidden" title="隐藏指板，专注下方课程或练功区">隐藏</ToggleGroupItem>
          </ToggleGroup>
        )}
        {(muted || compactAndroid) && (
          <Toggle type="button" size="sm" pressed={muted} onPressedChange={onToggleMuted} aria-label={muted ? "取消静音" : "指板静音"} title={muted ? "取消静音" : "静音"}>
            {muted ? <VolumeX aria-hidden="true" /> : <Volume2 aria-hidden="true" />}{muted ? "静音中" : "静音"}
          </Toggle>
        )}
      </div>
    </div>
  );
}

export function TheoryBoardParameters(props: {
  hasBoardKey: boolean;
  root: number;
  scale: ScaleId;
  labels: FretLabelMode;
  boardLayer: TheoryLayer;
  cagedControl: string;
  drillLock: DrillBoardConstraint;
  hasLesson: boolean;
  compactAndroid: boolean;
  active?: CoordinatePosition;
  positions: CoordinatePosition[];
  tuningId: TuningId;
  capo: number;
  capsules: boolean;
  onChangeRoot: (root: number) => void;
  onChangeScale: (scale: ScaleId) => void;
  onChangeLabels: (labels: FretLabelMode) => void;
  onSelectCagedLayer: () => void;
  onSelect3npsLayer: () => void;
  onSelectCagedControl: (next: string) => void;
  onSelect3npsPosition: (next: string) => void;
  onChangeTuning: (next: TuningId) => void;
  onToggleCapsules: () => void;
  onChangeCapo: (next: number) => void;
}) {
  const {
    hasBoardKey, root, scale, labels, boardLayer, cagedControl, drillLock, hasLesson,
    compactAndroid, active, positions, tuningId, capo, capsules, onChangeRoot, onChangeScale,
    onChangeLabels, onSelectCagedLayer, onSelect3npsLayer, onSelectCagedControl,
    onSelect3npsPosition, onChangeTuning, onToggleCapsules, onChangeCapo,
  } = props;

  return (
    <div className="theory-controls border-t border-border/80 pt-1.5">
      {hasBoardKey ? <span className="text-xs text-muted-foreground">指板跟随真歌选调</span> : (
        <>
          <label>调号 <StudioSelect label="指板调号" value={root} disabled={hasLesson} options={pitchNames.map((name, index) => [index, name])} onChange={(v) => onChangeRoot(Number(v))} /></label>
          <StudioSelect label="音阶" value={scale} disabled={hasLesson} options={Object.entries(scales).map(([id, value]) => [id, value.label])} onChange={(v) => onChangeScale(v as ScaleId)} />
        </>
      )}
      <StudioPills<FretLabelMode> label="指板标注" value={labels} onChange={onChangeLabels} options={[["degree", "音级"], ["name", "音名"], ["interval", "音程"], ["finger", "指法"]]} />
      <ToggleGroup type="single" size="sm" variant="outline" aria-label="指板坐标" value={boardLayer === "3nps" ? "3nps" : "caged"} disabled={hasLesson || drillLock !== "none"}>
        <ToggleGroupItem value="caged" className="h-7 text-[11px]" title={drillLock === "off" ? "当前练习不按把位手型生成" : drillLock === "caged-all" ? "全颈串联依次经过全部五个手型" : "显示 CAGED 五把位"} onClick={onSelectCagedLayer}>CAGED</ToggleGroupItem>
        <ToggleGroupItem value="3nps" className="h-7 text-[11px]" title={drillLock !== "none" ? "当前练习不支持切换 3NPS 把位" : "显示每弦三音把位"} onClick={onSelect3npsLayer}>3NPS</ToggleGroupItem>
      </ToggleGroup>
      {boardLayer !== "3nps" && (!hasLesson || boardLayer === "caged") && (
        <ToggleGroup type="single" size="sm" className="studio-segmented fretboard-caged-controls" aria-label="CAGED 把位" disabled={drillLock !== "none"} value={cagedControl} onValueChange={onSelectCagedControl}>
          <ToggleGroupItem value="off" title={drillLock === "off" ? "当前练习不按单一把位手型生成，已自动关闭" : "隐藏 CAGED 把位框"} disabled={hasLesson || drillLock !== "none"}>关</ToggleGroupItem>
          <ToggleGroupItem value="all" title={drillLock === "caged-all" ? "全颈串联显示全部五个手型" : "显示全指板的 CAGED 把位"} disabled={drillLock !== "none"}>全</ToggleGroupItem>
          {CAGED_LETTERS.map((letter) => {
            const solfege = cagedShapeMeta.find((item) => item.letter === letter)?.solfege;
            return (
              <ToggleGroupItem key={letter} value={letter} disabled={drillLock !== "none"}
                title={drillLock !== "none" ? (drillLock === "caged-all" ? "全颈串联依次经过全部五个手型" : "当前练习不按把位手型生成") : solfege ? `聚焦 ${letter} 形（${solfege} 型）` : `聚焦 ${letter} 形`}
                style={{ color: cagedControl === letter ? "#fff" : CAGED_COLORS[letter], backgroundColor: cagedControl === letter ? CAGED_COLORS[letter] : undefined }}>
                {compactAndroid || !solfege ? letter : `${letter}·${solfege}`}
              </ToggleGroupItem>
            );
          })}
        </ToggleGroup>
      )}
      {boardLayer === "3nps" && (
        <ToggleGroup type="single" size="sm" className="studio-segmented fretboard-nps-controls" aria-label="3NPS 把位" value={active?.id ?? "all"} onValueChange={onSelect3npsPosition}>
          <ToggleGroupItem value="all" title="显示全指板的 3NPS 把位">全</ToggleGroupItem>
          {NPS_COLORS.map((color, index) => {
            const id = String(index), option = positions.find((position) => position.id === id);
            return (
              <ToggleGroupItem key={id} value={id} disabled={!option} title={option ? `第 ${index + 1} 把 · ${option.label}` : "当前调弦下该把位超出可见品位"}
                style={active?.id === id ? { color: "white", backgroundColor: color } : undefined}>{index + 1} 把</ToggleGroupItem>
            );
          })}
        </ToggleGroup>
      )}
      {compactAndroid && (
        <>
          <label>调弦 <StudioSelect label="指板调弦" value={tuningId} disabled={hasLesson} onChange={(v) => onChangeTuning(v as TuningId)} options={Object.entries(guitarTunings).map(([id, value]) => [id, value.label])} /></label>
          {boardLayer === "caged" && <Button type="button" size="sm" variant={capsules ? "secondary" : "outline"} aria-pressed={capsules} onClick={onToggleCapsules}>双音胶囊</Button>}
          <label>Capo <StudioSelect label="指板变调夹" value={capo} disabled={hasLesson} onChange={(v) => onChangeCapo(Number(v))} options={Array.from({ length: 13 }, (_, index) => [index, index === 0 ? "不夹" : index + " 品"] as const)} /></label>
        </>
      )}
    </div>
  );
}

export function TheoryBoardHeaderBar(props: {
  mode: "drill" | "theory";
  effectiveBoardRoot: number;
  boardRoot: number;
  boardScale: ScaleId;
  liveDrillKey?: number;
  displayDrillStep: DrillStep | null;
  currentLesson: LessonSync | null;
  lessonShape?: (number | null)[];
  lessonChordPitches?: Set<number>;
  capo: number;
  boardLayer: TheoryLayer;
  cagedFocus?: CagedLetter;
  active?: CoordinatePosition;
  positionsCount: number;
  activeDrillSpotlight: DrillBoardSpotlight | null;
  labels: FretLabelMode;
  fingerAnchorFret?: number;
  activeJam: JamTargetPitchClasses | null;
  wood: FretboardWood;
  hoveredCell: { string: number; fret: number; midi: number } | null;
  compactAndroid: boolean;
  landscapeLearning: boolean;
  boardToolsOpen: boolean;
  boardIsCollapsed: boolean;
  boardCommands: ReactNode;
  onPlayShape: () => void;
  onExpandBoard: () => void;
  onOpenBoardSettings: () => void;
  onToggleBoardTools: () => void;
  onJumpToStage: () => void;
}) {
  const {
    mode, effectiveBoardRoot, boardRoot, boardScale, liveDrillKey, displayDrillStep,
    currentLesson, lessonShape, lessonChordPitches, capo, boardLayer, cagedFocus, active,
    positionsCount, activeDrillSpotlight, labels, fingerAnchorFret, activeJam, wood,
    hoveredCell, compactAndroid, landscapeLearning, boardToolsOpen, boardIsCollapsed,
    boardCommands, onPlayShape, onExpandBoard, onOpenBoardSettings, onToggleBoardTools, onJumpToStage,
  } = props;

  return (
    <div className="flex flex-wrap items-center justify-between gap-2.5">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="m-0 text-[17px] font-bold tracking-[-0.015em] text-foreground">
          {pitchNames[effectiveBoardRoot]} · {scales[boardScale].label}
        </h2>
        {liveDrillKey !== undefined && displayDrillStep?.nextKey !== undefined && (
          <span className="rounded-full border border-[var(--tint-border)] bg-accent px-2 py-0.5 text-[11px] font-semibold text-accent-foreground">
            原地转调 · 下一调 {pitchNames[displayDrillStep.nextKey]}
          </span>
        )}
        {currentLesson && lessonShape && boardLayer !== "chord" && (
          <span className="text-xs font-medium text-muted-foreground">{currentLesson.chord} · {lessonChordPitches ? "内音" : "指型"}有外圈</span>
        )}
        {currentLesson && capo > 0 && <span className="text-xs font-medium text-muted-foreground">变调夹 {capo} 品 · 显示相对品位</span>}
        {boardLayer === "caged" && (
          <span className="fretboard-caged-focus" style={{ color: cagedFocus ? CAGED_COLORS[cagedFocus] : undefined }}>
            {cagedFocus ? `聚焦 ${active?.label ?? cagedFocus + " 形"}` : "CAGED 全指板"}
          </span>
        )}
        {boardLayer === "3nps" && (
          <span className="fretboard-caged-focus" style={{ color: active ? NPS_COLORS[Number(active.id)] : undefined }}>
            {active ? `3NPS · 第 ${Number(active.id) + 1} 把 · ${active.label}` : `3NPS · 每弦三音 · 全 ${positionsCount} 把`}
          </span>
        )}
        {activeDrillSpotlight && <span className="fretboard-caged-focus" style={{ color: "var(--brand-ink)" }}>练习把位 · {activeDrillSpotlight.label}</span>}
        {labels === "finger" && fingerAnchorFret === undefined && (
          <span className="fretboard-caged-focus text-amber-700 dark:text-amber-300">指法模式 · 请选择单一把位或固定品窗查看 1–4 指</span>
        )}
        <div className="fretboard-legend relative flex flex-wrap items-center gap-3 text-xs text-muted-foreground" hidden={compactAndroid && (!boardToolsOpen || landscapeLearning)}>
          {activeJam ? (
            <>
              <span className="inline-flex items-center gap-1.5 font-medium text-foreground"><i className="inline-block size-2.5 rounded-full bg-orange-500" />和弦根音</span>
              <span className="inline-flex items-center gap-1.5 font-medium text-foreground"><i className="inline-block size-2.5 rounded-full bg-[var(--brand-ink)]" />和弦内音</span>
              <span className="inline-flex items-center gap-1.5 font-medium text-foreground"><i className="inline-block size-2.5 rounded-full bg-amber-500" />特征色彩音</span>
              <span className="inline-flex items-center gap-1.5"><i className={`inline-block size-2.5 rounded-full border ${wood === "maple" ? "border-zinc-500 bg-white" : "border-[#758496] bg-[#4A5563]"}`} />经过音</span>
            </>
          ) : (
            <>
              <span className="inline-flex items-center gap-1.5"><i className="inline-block size-2.5 rounded-full bg-orange-500" />根音 1</span>
              <span className="inline-flex items-center gap-1.5"><i className="inline-block size-2.5 rounded-full bg-violet-500" />三音 3/♭3</span>
              <span className="inline-flex items-center gap-1.5"><i className="inline-block size-2.5 rounded-full bg-[var(--brand-ink)]" />五音 5</span>
              <span className="inline-flex items-center gap-1.5"><i className={`inline-block size-2.5 rounded-full border ${wood === "maple" ? "border-zinc-500 bg-white" : "border-[#758496] bg-[#4A5563]"}`} />音阶音</span>
            </>
          )}
          {hoveredCell && (
            <span className="pointer-events-none absolute inset-0 flex items-center bg-card font-mono text-xs font-semibold text-accent-foreground">
              {6 - hoveredCell.string}弦{hoveredCell.fret}品 · {noteName(hoveredCell.midi)} ({INTERVAL_LABELS[pitchClass(hoveredCell.midi - boardRoot)]})
            </span>
          )}
        </div>
      </div>
      {compactAndroid && (
        <div className="android-board-quick">
          <Button type="button" size="sm" variant="outline" onClick={onPlayShape}><Play aria-hidden="true" />播指型</Button>
          {boardIsCollapsed && <Button type="button" size="sm" variant="secondary" onClick={onExpandBoard}><ChevronDown aria-hidden="true" />显示指板</Button>}
          {landscapeLearning
            ? <Button type="button" size="sm" variant="outline" aria-haspopup="dialog" onClick={onOpenBoardSettings}>指板设置</Button>
            : <Button type="button" size="sm" variant="ghost" aria-expanded={boardToolsOpen} onClick={onToggleBoardTools}>工具</Button>}
          {!landscapeLearning && <Button type="button" size="sm" variant="ghost" onClick={onJumpToStage}>{mode === "drill" ? "到练习区" : "到内容区"}</Button>}
        </div>
      )}
      {!landscapeLearning && boardCommands}
    </div>
  );
}

export function TheoryWorkbenchNav(props: {
  mode: "drill" | "theory";
  workbenchId: string;
  panel: TheoryPanel;
  compactAndroid: boolean;
  landscapeLearning: boolean;
  boardToolsOpen: boolean;
  showAndroidBoard: boolean;
  drillReady: boolean;
  dailySummary: { todaySeconds: number; streak: number };
  onSelectPanel: (panel: TheoryPanel) => void;
  onToggleAndroidDrillBoard: () => void;
  onStartEarWarmup: () => void;
  canSoloFromFretboard: boolean;
  onSoloFromFretboard: () => void;
  onCaptureNote: () => void;
}) {
  const {
    mode, workbenchId, panel, compactAndroid, landscapeLearning, boardToolsOpen,
    showAndroidBoard, drillReady, dailySummary, onSelectPanel, onToggleAndroidDrillBoard,
    onStartEarWarmup, canSoloFromFretboard, onSoloFromFretboard, onCaptureNote,
  } = props;

  const tabs = mode === "drill"
    ? [{ id: "drill" as const, label: `指板练功房 (${drillPresets.length})`, icon: Zap }, { id: "ear" as const, label: "六阶练耳训练", icon: AudioLines }]
    : [
      { id: "lessons" as const, label: "28 节乐理课", icon: BookOpen },
      { id: "groove" as const, label: "进行与律动", icon: ListMusic },
      { id: "anatomy" as const, label: "和弦解剖", icon: Grid2X2 },
      { id: "deck" as const, label: "真歌扒谱定调", icon: Headphones },
      { id: "notebook" as const, label: "收集本", icon: Bookmark },
    ];
  const shortLabels: Record<string, string> = { drill: "练功房", ear: "练耳", lessons: "乐理课", groove: "律动", anatomy: "和弦", deck: "扒谱", notebook: "收藏" };

  return (
    <div className="theory-workbench-nav">
      <div className="theory-workbench-tabs" role="tablist" aria-label={mode === "drill" ? "每日练功分区" : "扒谱与指板分区"}
        onKeyDown={(event) => {
          if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=tab]"));
          const index = buttons.findIndex((button) => button === event.target);
          if (index < 0) return;
          const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
            : event.key === "ArrowLeft" ? (index - 1 + buttons.length) % buttons.length
            : event.key === "ArrowRight" ? (index + 1) % buttons.length : -1;
          if (next < 0) return;
          event.preventDefault();
          buttons[next]?.focus();
        }}>
        {tabs.map(({ id, label, icon: Icon }) => (
          <button key={id} id={`${workbenchId}-${id}`} type="button" role="tab"
            aria-selected={panel === id} aria-controls={`${workbenchId}-panel`} tabIndex={panel === id ? 0 : -1}
            onClick={() => onSelectPanel(id)}>
            <Icon aria-hidden="true" />{compactAndroid ? shortLabels[id] : label}
          </button>
        ))}
      </div>
      {mode === "drill" ? (
        <div className="theory-workbench-actions">
          {compactAndroid && (
            <Button type="button" variant="outline" size="sm" aria-controls={workbenchId + "-board"} aria-expanded={showAndroidBoard} onClick={onToggleAndroidDrillBoard}>
              {showAndroidBoard ? "收起指板" : "显示指板"}
            </Button>
          )}
          {drillReady && (
            <span className="theory-daily-summary">
              今日 {Math.round(dailySummary.todaySeconds / 60)} 分钟{dailySummary.streak > 0 ? ` · 连续 ${dailySummary.streak} 天` : ""}
            </span>
          )}
          {panel !== "ear" && (
            <Button type="button" variant="ghost" size="sm" onClick={onStartEarWarmup}><Clock3 aria-hidden="true" />5 分钟练耳热身</Button>
          )}
        </div>
      ) : (
        <div className="theory-workbench-actions" hidden={compactAndroid && (!boardToolsOpen || landscapeLearning)}>
          {canSoloFromFretboard && <Button type="button" variant="ghost" size="sm" onClick={onSoloFromFretboard}><Sparkles aria-hidden="true" />按当前把位编 Solo</Button>}
          <Button type="button" variant="ghost" size="sm" onClick={onCaptureNote}><Bookmark aria-hidden="true" />收藏当前指板</Button>
        </div>
      )}
    </div>
  );
}
