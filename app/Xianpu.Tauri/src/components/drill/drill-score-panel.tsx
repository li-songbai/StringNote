import { Layers2, ListMusic, RotateCcw, SlidersHorizontal } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CircleOfFifthsDial } from "@/components/circle-of-fifths-dial";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  DEFAULT_DRILL_OPTIONS,
  DEFAULT_DRILL_RECIPE,
  cagedShapeColors,
  cagedShapeMeta,
  defaultDrillPosition,
  drillPickDirection,
  drillScore,
  drillWindow,
  supportsDrill3nps,
  type BarRange,
  type CagedShapeLetter,
  type DrillBackingBar,
  type DrillFeel,
  type DrillOptions,
  type DrillPositionBounds,
  type DrillPreset,
  type DrillRecipe,
  type DrillStep,
  type TouchRangeState,
  type WorkoutState,
} from "@/features/theory";
import { scorePaletteForTheme } from "@/score-palette";
import { layoutTabRows, tabColumnOffset } from "@/tab";
import { useDarkTheme } from "@/theme";
import { pitchNames, scales, type ScaleId } from "@/theory";
import { noteNameForKey } from "@/tunings";

type LiveTabRow = ReturnType<typeof layoutTabRows>[number];

function DrillSelect({ label, value, options, disabled, onChange }: {
  label: string; value: string; options: readonly (readonly [string, string])[];
  disabled?: boolean; onChange: (value: string) => void;
}) {
  return (
    <div className="daily-gym-recipe-field">
      <span>{label}</span>
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger size="sm" className="daily-gym-recipe-trigger" aria-label={label}><SelectValue /></SelectTrigger>
        <SelectContent position="popper" sideOffset={6} collisionPadding={10} className="studio-control-menu">
          {options.map(([id, name]) => <SelectItem value={id} key={id}>{name}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
}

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

export interface DrillScorePanelProps {
  preset: DrillPreset;
  root: number;
  boardScale: ScaleId;
  tuning: number[];
  position: string;
  positionBounds?: DrillPositionBounds;
  drillOptions: Required<DrillOptions>;
  recipe: DrillRecipe;
  drill: DrillStep[];
  timeline: DrillStep[];
  backingBars: DrillBackingBar[];
  hasBacking: boolean;
  isLick: boolean;
  isCofPreset: boolean;
  visitedCofKeys: number[];
  showPositionModeSelect: boolean;
  scaleMismatch: boolean;
  activeShapeInfo?: { letter: CagedShapeLetter; bounds: readonly [number, number] } | null;
  drillFretSpan: string;
  focusMode: boolean;
  running: boolean;
  preparingAudio: boolean;
  workout: WorkoutState | null;
  current: number;
  countBeat: number;
  hoveredIndex: number | null;
  barRange: BarRange | null;
  touchRange: TouchRangeState;
  androidPractice: boolean;
  mobileLearning: boolean;
  shortDesktop: boolean;
  recipeOpen: boolean;
  onToggleRecipeOpen: () => void;
  onChangeRecipe: (next: DrillRecipe) => void;
  onChangeDrillOptions: (patch: DrillOptions) => void;
  onResetRecipeAndOptions: () => void;
  onSelectLayer?: (layer: "caged" | "3nps") => void;
  onSyncScale?: (scale: ScaleId) => void;
  onToggleTouchRange: () => void;
  onClearBarRange: () => void;
  onPickBar: (bar: number, extend: boolean) => void;
  onHoverStep: (idx: number | null) => void;
}

export function DrillScorePanel({
  preset, root, boardScale, tuning, position, positionBounds, drillOptions, recipe,
  drill, timeline, backingBars, hasBacking, isLick, isCofPreset, visitedCofKeys,
  showPositionModeSelect, scaleMismatch, activeShapeInfo, drillFretSpan, focusMode,
  running, preparingAudio, workout, current, countBeat, hoveredIndex, barRange,
  touchRange, androidPractice, mobileLearning, shortDesktop, recipeOpen,
  onToggleRecipeOpen, onChangeRecipe, onChangeDrillOptions, onResetRecipeAndOptions,
  onSelectLayer, onSyncScale, onToggleTouchRange, onClearBarRange, onPickBar, onHoverStep,
}: DrillScorePanelProps) {
  const tabCursor = useRef<HTMLDivElement>(null);
  const tabViewport = useRef<HTMLDivElement>(null);
  const tabSheet = useRef<HTMLDivElement>(null);
  const [tabWidth, setTabWidth] = useState(0);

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

  const rawStep = timeline[current];
  const step = rawStep?.heldFrom ? timeline[Math.max(0, current - rawStep.heldFrom)] : rawStep;
  const rawHovered = !running && hoveredIndex !== null ? timeline[hoveredIndex] : undefined;
  const hoveredStep = rawHovered?.heldFrom && hoveredIndex !== null
    ? timeline[Math.max(0, hoveredIndex - rawHovered.heldFrom)]
    : rawHovered;
  const statusIndex = running ? current : (hoveredIndex ?? -1);
  const statusIsHeld = Boolean(running ? rawStep?.heldFrom : rawHovered?.heldFrom);
  const statusStep = running ? step : hoveredStep;
  const statusPick = !statusIsHeld && statusStep && statusStep.notes.length > 0 ? drillPickDirection(preset, statusIndex, statusStep) : undefined;

  const columns = 4 * preset.subdivision;
  const section = useMemo(() => drillScore(preset, root, tuning, preset.bpm, drill).TabSections[0], [preset, root, tuning, drill]);
  const barsPerRow = columns >= 20 ? (tabWidth < 680 ? 1 : 2) : (tabWidth < 430 ? 1 : tabWidth < 780 ? 2 : 3);
  const liveRows = useMemo(() => section && tabWidth >= 120 ? layoutTabRows(section, 0, tabWidth, false, barsPerRow) : [], [section, tabWidth, barsPerRow]);
  const playingBar = current < 0 ? -1 : Math.floor(current / columns);
  const playingColumn = current < 0 ? -1 : current % columns;
  const hoveredBar = !running && hoveredIndex !== null ? Math.floor(hoveredIndex / columns) : -1;
  const hoveredColumn = !running && hoveredIndex !== null ? hoveredIndex % columns : -1;

  const { fixedWindowStartFret: fixedStartFret, cofKeyCount, cofBarsPerKey } = drillOptions;
  const activeShapeMeta = activeShapeInfo ? cagedShapeMeta.find((item) => item.letter === activeShapeInfo.letter) : undefined;
  const hasRecipeControls = !isLick || preset.position === "FixedWindow5To8";
  const showRecipeToolbar = !focusMode && ((!mobileLearning && !shortDesktop) || recipeOpen) && hasRecipeControls;

  function handleMeasureHover(box: LiveTabRow["boxes"][number], clientX: number, rectLeft: number) {
    if (running || androidPractice) return;
    const relX = clientX - rectLeft;
    let col = box.first;
    for (let c = box.first; c < box.end; c++) {
      if (relX < tabColumnOffset(box, c + 1) || c === box.end - 1) { col = c; break; }
    }
    onHoverStep(box.bar * columns + col);
  }

  return (
    <>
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
            {(mobileLearning || shortDesktop) && !focusMode && hasRecipeControls && (
              <Button type="button" size="xs" variant={recipeOpen ? "secondary" : "outline"} aria-expanded={recipeOpen} onClick={onToggleRecipeOpen}>
                <SlidersHorizontal aria-hidden="true" />谱面参数
              </Button>
            )}
          </div>
          <div className="daily-gym-score-range flex-wrap">
            <span role={androidPractice ? "status" : undefined}>
              {workout ? "日课按整段循环" : touchRange === "start" ? "点起始小节" : typeof touchRange === "number"
                ? `已选第 ${touchRange + 1} 小节，再点结束小节` : barRange ? `循环第 ${barRange[0] + 1}–${barRange[1] + 1} 小节`
                  : androidPractice ? "点小节循环" : "点小节循环 · Shift 扩选"}
            </span>
            {androidPractice && (
              <Button type="button" size="sm" variant="outline" aria-pressed={touchRange !== "off"} disabled={!!workout || !drill.length} onClick={onToggleTouchRange}>
                {touchRange === "off" ? "选 A–B 小节" : "取消 A–B 选择"}
              </Button>
            )}
            {barRange && touchRange === "off" && (
              <Button type="button" size="xs" variant="ghost" disabled={!!workout} onClick={onClearBarRange}>清除选段</Button>
            )}
          </div>
        </div>
        {showRecipeToolbar && (
          <div className="daily-gym-tab-toolbar" aria-label="谱面参数与把位">
            {showPositionModeSelect && (
              <DrillSelect label="把位" value={preset.position} disabled={running || !!workout}
                onChange={(nextPosition) => {
                  onChangeRecipe({ ...recipe, position: nextPosition });
                  if (nextPosition === "ThreeNotesPerString") onSelectLayer?.("3nps");
                }}
                options={[[defaultDrillPosition, "跟随指板"], ["FixedWindow5To8", "固定品窗"], ...(supportsDrill3nps(preset) ? [["ThreeNotesPerString", "每弦三音"]] as const : [])]} />
            )}
            {preset.position === "FixedWindow5To8" && (
              <DrillSelect label="品位" value={String(fixedStartFret)} disabled={running || !!workout}
                onChange={(value) => onChangeDrillOptions({ fixedWindowStartFret: Number(value) })}
                options={Array.from({ length: 12 }, (_, idx) => [String(idx + 1), `${idx + 1}–${idx + 4} 品`] as const)} />
            )}
            {!isLick && (
              <>
                <DrillSelect label="细分" value={String(preset.subdivision)} disabled={running || !!workout}
                  onChange={(value) => onChangeRecipe({ ...recipe, subdivision: Number(value) })}
                  options={[["2", "八分"], ["3", "三连音"], ["4", "十六分"], ["6", "六连音"]]} />
                {preset.subdivision === 2 && (
                  <DrillSelect label="律动" value={preset.feel === "shuffle" ? "shuffle" : "straight"} disabled={running || !!workout}
                    onChange={(value) => onChangeRecipe({ ...recipe, feel: value as DrillFeel })}
                    options={[["straight", "平直"], ["shuffle", "摇摆 2:1"]]} />
                )}
                <DrillSelect label="重音" value={preset.accent} disabled={running || !!workout}
                  onChange={(accent) => onChangeRecipe({ ...recipe, accent })}
                  options={[["BeatDownbeat", "正拍"], ["OffbeatUpbeat", "反拍"], ["OffbeatSecond16th", "每拍第 2 音"], ["GroupOf3CrossBeat", "每三音"], ["Compound332", "3+3+2"]]} />
              </>
            )}
            {isCofPreset && (
              <>
                <DrillSelect label="转调" value={String(cofKeyCount)} disabled={running || !!workout}
                  onChange={(value) => onChangeDrillOptions({ cofKeyCount: Number(value) === 12 ? 12 : 5 })}
                  options={[["5", "精简 5 调"], ["12", "完整 12 调"]]} />
                <DrillSelect label="每调" value={String(cofBarsPerKey)} disabled={running || !!workout}
                  onChange={(value) => onChangeDrillOptions({ cofBarsPerKey: value === "1" ? 1 : value === "4" ? 4 : 2 })}
                  options={[["1", "1 小节"], ["2", "2 小节"], ["4", "4 小节"]]} />
              </>
            )}
            {(Object.keys(recipe).length > 0 || fixedStartFret !== DEFAULT_DRILL_OPTIONS.fixedWindowStartFret || cofKeyCount !== DEFAULT_DRILL_OPTIONS.cofKeyCount || cofBarsPerKey !== DEFAULT_DRILL_OPTIONS.cofBarsPerKey || recipe !== DEFAULT_DRILL_RECIPE && Object.keys(recipe).length > 0) && (
              <Button type="button" size="xs" variant="ghost" className="daily-gym-recipe-reset" disabled={running || !!workout} onClick={onResetRecipeAndOptions}>
                <RotateCcw aria-hidden="true" />恢复默认
              </Button>
            )}
            {activeShapeMeta && activeShapeInfo && (
              <span className="daily-gym-shape-badge" style={{ color: cagedShapeColors[activeShapeMeta.letter] }}>
                {activeShapeMeta.letter}·{activeShapeMeta.solfege} 型
                <small>{drillFretSpan || `${activeShapeInfo.bounds[0]}–${activeShapeInfo.bounds[1]} 品`}</small>
              </span>
            )}
          </div>
        )}
        {!focusMode && scaleMismatch && (
          <div className="daily-gym-scale-notice" role="status">
            <span>本课固定按 <strong>{scales[preset.scale].label}</strong> 生成（上方指板当前为 {scales[boardScale].label}）</span>
            <Button type="button" size="xs" variant="outline" disabled={running || !!workout} onClick={() => onSyncScale?.(preset.scale)}>
              同步指板音阶
            </Button>
          </div>
        )}
        {!drill.length && <p role="status" className="text-xs text-muted-foreground">当前配方没有可演奏的完整练习，请换把位、品窗或调弦。</p>}
        <div className="daily-gym-play-status" data-playing={running || undefined} data-previewing={(!running && Boolean(hoveredStep)) || undefined}>
          {running || hoveredStep ? (
            <output className="daily-gym-live-readout">
              {running && !step ? (
                <span>{countBeat > 0 ? `预备第 ${countBeat} / 4 拍 · 指板已预亮起手音` : preparingAudio ? "准备音色…" : "准备跟练…"}</span>
              ) : statusStep ? (
                <>
                  {!running && <span className="daily-gym-status-pill" data-kind="preview">指板预览</span>}
                  <span>第 {Math.floor(statusIndex / columns) + 1} 小节</span>
                  {hasBacking && <span className="daily-gym-status-pill" data-kind="backing">伴奏 {backingBars[Math.floor(statusIndex / columns) % backingBars.length]?.chordName}</span>}
                  {statusStep.key !== undefined && <span className="daily-gym-status-pill" data-kind="key">{pitchNames[statusStep.key]} 调</span>}
                  {statusStep.shape && <span className="daily-gym-status-pill" data-kind="shape">{statusStep.shape} 形</span>}
                  <span className="daily-gym-status-notes">
                    {statusStep.notes.length ? statusStep.notes.map((note) => `${6 - note.string}弦${note.fret}品 ${noteNameForKey(note.midi, statusStep.key ?? root)}`).join(" + ") : "休止"}
                  </span>
                  {statusPick && (
                    <span className="daily-gym-status-pill" data-kind={statusPick}
                      title={statusPick === "down" ? "建议右手下拨" : statusPick === "up" ? "建议右手上拨" : statusPick === "hammer" ? "左手击弦（不拨）" : "左手勾弦（不拨）"}>
                      {statusPick === "down" ? "↓ 下拨" : statusPick === "up" ? "↑ 上拨" : statusPick === "hammer" ? "H 击弦" : "P 勾弦"}
                    </span>
                  )}
                  {statusIsHeld && <span className="daily-gym-status-pill" data-kind="shape">延音</span>}
                  {statusStep.bend && <span className="daily-gym-status-pill" data-kind="slide">{statusStep.bend === 2 ? (statusStep.release ? "全推回落" : "全音推弦") : (statusStep.release ? "半推回落" : "半音推弦")}</span>}
                  {statusStep.vibrato && <span className="daily-gym-status-pill" data-kind="accent">~ 揉弦</span>}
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
                {preset.subdivision === 6 ? "十六分六连音" : preset.subdivision === 3 ? "八分三连音" : preset.subdivision === 4 ? "十六分音符" : preset.feel === "shuffle" ? "摇摆 Shuffle (2:1)" : "八分音符"}
              </span>
              <span>建议 <strong>{preset.bpm} BPM</strong></span>
              {!androidPractice && <span className="text-muted-foreground/80">悬停六线谱可联动预览指板</span>}
            </div>
          )}
        </div>
        <div ref={tabViewport} tabIndex={-1} role="region" aria-label="跟练六线谱" aria-keyshortcuts="Space"
          className="daily-gym-tab-scroll overflow-auto px-3 py-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
          <div ref={tabSheet} className="daily-gym-tab-sheet" onPointerLeave={() => onHoverStep(null)}>
            {liveRows.map((row, rowIndex) => (
              <div key={rowIndex} className="daily-gym-score-row" style={{ height: row.height }}>
                <DrillTabCanvas row={row} width={tabWidth} />
                {row.boxes.map((box) => {
                  const picked = touchRange === "start" ? false : typeof touchRange === "number" ? box.bar === touchRange : !!barRange && box.bar >= barRange[0] && box.bar <= barRange[1];
                  const playing = box.bar === playingBar && playingColumn >= box.first && playingColumn < box.end;
                  const hovering = !running && box.bar === hoveredBar && hoveredColumn >= box.first && hoveredColumn < box.end;
                  const playX = tabColumnOffset(box, playingColumn);
                  const playWidth = tabColumnOffset(box, playingColumn + 1) - playX;
                  const hoverX = hovering ? tabColumnOffset(box, hoveredColumn) : 0;
                  const hoverWidth = hovering ? tabColumnOffset(box, hoveredColumn + 1) - hoverX : 0;
                  return (
                    <div key={box.bar + ":" + box.first} className="daily-gym-tab-measure">
                      <button type="button" className="daily-gym-select-measure" disabled={!!workout}
                        data-selectable={!workout || undefined} aria-pressed={picked}
                        style={{ left: box.left, width: box.width, top: Math.max(0, box.top - 19), height: box.height + 38 }}
                        title={`第 ${box.bar + 1} 小节${workout || androidPractice ? "" : " · 悬停预览指板，点击选段，Shift 扩选"}`}
                        onPointerMove={(event) => handleMeasureHover(box, event.clientX, event.currentTarget.getBoundingClientRect().left)}
                        onClick={(event) => {
                          onPickBar(box.bar, event.shiftKey);
                          if (event.detail > 0) tabViewport.current?.focus({ preventScroll: true });
                        }}>
                        <span className="sr-only">第 {box.bar + 1} 小节</span>
                      </button>
                      {hovering && <div className="daily-gym-hover-cursor" aria-hidden="true" style={{ left: box.left + hoverX, top: box.top - 3, width: Math.max(3, hoverWidth), height: box.height + 7 }} />}
                      {playing && <div ref={tabCursor} className="daily-gym-live-cursor" aria-current="step" style={{ left: box.left + playX, top: box.top - 3, width: Math.max(3, playWidth), height: box.height + 7 }} />}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      </section>
    </>
  );
}
