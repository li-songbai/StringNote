import { useEffect, useRef, useState } from "react";
import type { LessonSync } from "@/components/theory-lessons";
import { drillFingerLabel, type DrillBoardConstraint, type DrillBoardSpotlight, type DrillStep } from "@/features/theory";
import { parseKeyName } from "@/harmony";
import { degreeLabel, MAX_FRET, pitchClass, pitchNames } from "@/theory";
import type { JamTargetPitchClasses } from "@/theory-coaches";
import type { FretboardWood } from "@/theme";
import { noteName } from "@/tunings";
import {
  COMPACT_INTERVAL_LABELS,
  FRET_MARKERS,
  INTERVAL_LABELS,
  type ChordShape,
  type CoordinateOutline,
  type CoordinatePosition,
  type FretLabelMode,
  type TheoryLayer,
  type TheoryPanel,
} from "./fretboard-geometry";

export interface TheoryFretboardViewProps {
  tuning: number[];
  wood: FretboardWood;
  effectiveCompact: boolean;
  androidPractice: boolean;
  compactAndroid: boolean;
  mobileFretControls: boolean;
  landscapeLearning: boolean;
  fittedFocus: boolean;
  fittedFrets: number[];
  firstFret: number;
  lastFret: number;
  boardViewBox: string;
  fittedGrid: string;
  usesOpenStrings: boolean;
  selectFretWindow: boolean;
  androidBoardChoice: "auto" | "all" | number;
  onSelectAndroidBoardChoice: (choice: "auto" | "all" | number) => void;
  currentLesson: LessonSync | null;
  focusedCoordinate: boolean;
  activeDrillSpotlight: DrillBoardSpotlight | null;
  boardLayer: TheoryLayer;
  boardPositionId: string;
  drillLock: DrillBoardConstraint;
  onSelectBoardPosition: (id: string) => void;
  coordinateOutlines: CoordinateOutline[];
  drillWindowOutline: { x: number; w: number; label: string; center: number } | null;
  lessonSpotlightRect: { x: number; y: number; w: number; h: number } | null;
  drillTrajectories: { key: string; d: string; kind: "move" | "slide" | "legato" }[];
  capsules: boolean;
  picked: ChordShape;
  onToggleIdentifyOpenString: (string: number, openMidi: number) => void;
  lessonShape?: ChordShape;
  lessonChordPitches?: Set<number>;
  activeJam: JamTargetPitchClasses | null;
  activeShape?: ChordShape;
  allowed: Set<number>;
  chord: string;
  identified: string[];
  boardRoot: number;
  displayDrillStep: DrillStep | null;
  displayDrillNext: DrillStep | null;
  isDrillPreviewing: boolean;
  drillPreRoll: boolean;
  animated?: { string: number; fret: number };
  selected?: { string: number; fret: number; seq: number; stepKey?: string };
  labels: FretLabelMode;
  fingerAnchorFret?: number;
  fingerPosition?: CoordinatePosition;
  panel: TheoryPanel;
  onHoverCell: (cell: { string: number; fret: number; midi: number } | null) => void;
  onAuditionMidi: (midi: number[]) => void;
  onClickCell: (cell: { string: number; fret: number; midi: number; pc: number; hadDrag: boolean }) => void;
}

export function TheoryFretboardView(props: TheoryFretboardViewProps) {
  const {
    tuning, wood, effectiveCompact, androidPractice, compactAndroid, mobileFretControls,
    landscapeLearning, fittedFocus, fittedFrets, firstFret, lastFret, boardViewBox, fittedGrid,
    usesOpenStrings, selectFretWindow, androidBoardChoice, onSelectAndroidBoardChoice,
    currentLesson, focusedCoordinate, activeDrillSpotlight, boardLayer, boardPositionId,
    drillLock, onSelectBoardPosition, coordinateOutlines, drillWindowOutline,
    lessonSpotlightRect, drillTrajectories, capsules, picked, onToggleIdentifyOpenString,
    lessonShape, lessonChordPitches, activeJam, activeShape, allowed, chord, identified,
    boardRoot, displayDrillStep, displayDrillNext, isDrillPreviewing, drillPreRoll,
    animated, selected, labels, fingerAnchorFret, fingerPosition, panel,
    onHoverCell, onAuditionMidi, onClickCell,
  } = props;

  const [focusedFretCell, setFocusedFretCell] = useState<{ string: number; fret: number }>({ string: 5, fret: 0 });
  const fretboardGridRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const lastDragKey = useRef("");

  useEffect(() => {
    const endDrag = () => { draggingRef.current = false; lastDragKey.current = ""; };
    window.addEventListener("pointerup", endDrag);
    window.addEventListener("pointercancel", endDrag);
    return () => { window.removeEventListener("pointerup", endDrag); window.removeEventListener("pointercancel", endDrag); };
  }, []);

  const activeFretCell = {
    string: Math.max(0, Math.min(5, focusedFretCell.string)),
    fret: fittedFrets.includes(focusedFretCell.fret) ? focusedFretCell.fret : (fittedFrets[0] ?? 0),
  };
  const activeLessonFocus = currentLesson?.focus;

  function moveCellFocus(event: React.KeyboardEvent<HTMLButtonElement>, string: number, fret: number) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const fretIdx = fittedFrets.indexOf(fret);
    let nextString = string, nextFretIdx = fretIdx;
    if (event.key === "ArrowLeft") nextFretIdx = Math.max(0, fretIdx - 1);
    else if (event.key === "ArrowRight") nextFretIdx = Math.min(fittedFrets.length - 1, fretIdx + 1);
    else if (event.key === "ArrowUp") nextString = Math.min(5, string + 1);
    else if (event.key === "ArrowDown") nextString = Math.max(0, string - 1);
    else if (event.key === "Home") nextFretIdx = 0;
    else if (event.key === "End") nextFretIdx = fittedFrets.length - 1;
    else return;
    const nextFret = fittedFrets[nextFretIdx];
    if (nextFret === undefined || (nextString === string && nextFret === fret)) return;
    event.preventDefault();
    setFocusedFretCell({ string: nextString, fret: nextFret });
    fretboardGridRef.current?.querySelector<HTMLButtonElement>(`button[data-cell-string="${nextString}"][data-cell-fret="${nextFret}"]`)?.focus();
  }

  function stringBadge(index: number, string: number, open: number) {
    return boardLayer === "identify" ? (
      <button type="button" className="theory-string-name fretboard-string-badge cursor-pointer"
        aria-label={(index + 1) + " 弦：切换空弦或哑音"} aria-pressed={picked[string] === 0}
        onClick={() => onToggleIdentifyOpenString(string, open)}>
        <small>{index + 1}</small><strong>{noteName(open).replace(/-?\d+$/, "")}</strong>
      </button>
    ) : (
      <span className="theory-string-name fretboard-string-badge" title={noteName(open)}>
        <small>{index + 1}</small><strong>{noteName(open).replace(/-?\d+$/, "")}</strong>
      </span>
    );
  }

  const renderString = (open: number, index: number) => {
    const string = 5 - index;
    const spans = capsules && boardLayer === "caged"
      ? coordinateOutlines.map(({ position }) => position.frets[string]).filter((f) => f.length >= 2).map((f) => [Math.min(...f), Math.max(...f)])
      : [];
    const renderCell = (fret: number) => {
      const midi = open + fret;
      const spansHere = spans.filter(([left, right]) => left <= fret && right >= fret);
      const capsuleEdge = spansHere.length
        ? [spansHere.every(([left]) => fret === left) ? "start" : "", spansHere.every(([, right]) => fret === right) ? "end" : ""].filter(Boolean).join(" ") || "inside"
        : undefined;
      const pc = pitchClass(midi);
      const cellKey = `${string}:${fret}`;
      const inDrillSpotlight = !activeDrillSpotlight ? true
        : activeDrillSpotlight.kind === "window" ? fret >= activeDrillSpotlight.minFret && fret <= activeDrillSpotlight.maxFret
        : activeDrillSpotlight.keys.has(cellKey);
      const drillSpotlightDot = activeDrillSpotlight?.kind === "window" ? activeDrillSpotlight.chromatic && inDrillSpotlight : Boolean(activeDrillSpotlight && inDrillSpotlight);
      const lessonVoicing = !!lessonShape && boardLayer !== "chord" && (lessonChordPitches ? lessonChordPitches.has(pc) : lessonShape[string] === fret);
      const visible = lessonVoicing || drillSpotlightDot || (activeJam
        ? (activeJam.roots.includes(pc) || activeJam.chordTones.includes(pc) || activeJam.colorTones.includes(pc) || allowed.has(pc))
        : activeShape ? activeShape[string] === fret
          : boardLayer === "chord" ? false : allowed.has(pc) || (boardLayer === "3nps" && coordinateOutlines.some(({ position }) => position.frets[string].includes(fret))));
      const focusedFret = lessonVoicing || (activeDrillSpotlight ? inDrillSpotlight : !focusedCoordinate || !coordinateOutlines.length || coordinateOutlines.some(({ position }) => position.frets[string].includes(fret)));
      const chordName = boardLayer === "chord" ? chord : boardLayer === "identify" ? identified[0] : undefined;
      const displayRoot = displayDrillStep?.key ?? (chordName ? parseKeyName(chordName).root : boardRoot);
      const semi = pitchClass(midi - displayRoot);
      const role = !visible ? undefined : semi === 0 ? "root" : (semi === 3 || semi === 4) ? "third" : semi === 7 ? "fifth" : "scale";
      const jamRole = activeJam && visible ? (activeJam.roots.includes(pc) ? "root" : activeJam.chordTones.includes(pc) ? "chord" : activeJam.colorTones.includes(pc) ? "color" : "passing") : undefined;
      const lessonDim = Boolean(activeLessonFocus && ((activeLessonFocus.strings?.length && !activeLessonFocus.strings.includes(string)) || (activeLessonFocus.minFret !== undefined && fret < activeLessonFocus.minFret) || (activeLessonFocus.maxFret !== undefined && fret > activeLessonFocus.maxFret)));
      const playing = (animated?.string === string && animated.fret === fret) || displayDrillStep?.notes.some((note) => note.string === string && note.fret === fret);
      const nextUp = !playing && displayDrillNext?.notes.some((note) => note.string === string && note.fret === fret);
      const fingerText = labels === "finger" && fingerAnchorFret !== undefined ? drillFingerLabel(fret, fingerAnchorFret, boardLayer === "3nps" ? fingerPosition?.frets[string] : undefined) : undefined;
      return (
        <button key={fret} type="button" className="theory-cell"
          tabIndex={activeFretCell.string === string && activeFretCell.fret === fret ? 0 : -1}
          data-cell-string={string} data-cell-fret={fret}
          aria-label={`${index + 1} 弦 ${fret} 品 ${noteName(midi)}`}
          title={`${index + 1} 弦 ${fret} 品 · ${noteName(midi)} · ${INTERVAL_LABELS[semi]}${fingerText ? ` · 建议 ${fingerText} 指` : ""}（按住拖动可滑音试听）`}
          aria-pressed={boardLayer === "identify" ? visible : selected?.string === string && selected.fret === fret}
          data-scale={visible || undefined} data-role={role} data-jam-role={jamRole} data-open={fret === 0 || undefined}
          data-string-row={index} data-last-fret={fret === MAX_FRET || undefined}
          data-inlay={(fret === 12 ? index === 1 || index === 3 : FRET_MARKERS.has(fret) && index === 2) || undefined}
          data-caged-context={!activeShape && !focusedFret || undefined}
          data-lesson-dim={lessonDim || undefined} data-lesson-voicing={lessonVoicing || undefined}
          data-practice={playing || undefined} data-practice-accent={playing && displayDrillStep?.accent ? "" : undefined}
          data-practice-preview={playing && isDrillPreviewing ? "" : undefined}
          data-practice-next={nextUp || undefined} data-practice-preroll={nextUp && drillPreRoll ? "" : undefined}
          data-caged-capsule={capsuleEdge} data-anatomy-voicing={panel === "anatomy" && activeShape && visible ? "" : undefined}
          onFocus={() => setFocusedFretCell({ string, fret })}
          onKeyDown={(event) => moveCellFocus(event, string, fret)}
          onPointerDown={(event) => {
            if (selectFretWindow || event.button !== 0 || boardLayer === "identify") return;
            if (event.pointerType !== "touch") { draggingRef.current = true; lastDragKey.current = cellKey; }
            onAuditionMidi([midi]);
          }}
          onPointerEnter={() => {
            onHoverCell({ string, fret, midi });
            if (!draggingRef.current || boardLayer === "identify" || lastDragKey.current === cellKey) return;
            lastDragKey.current = cellKey;
            onAuditionMidi([midi]);
          }}
          onPointerLeave={() => onHoverCell(null)}
          onClick={() => onClickCell({ string, fret, midi, pc, hadDrag: Boolean(lastDragKey.current) })}>
          {(visible || playing || nextUp) && (
            <span>
              {labels === "name" ? pitchNames[pc]
                : labels === "interval" ? (compactAndroid && (!fittedFocus || landscapeLearning) ? COMPACT_INTERVAL_LABELS[semi] : INTERVAL_LABELS[semi])
                : fingerText ?? degreeLabel(midi, displayRoot)}
            </span>
          )}
        </button>
      );
    };
    return (
      <div className="theory-string" key={string}>
        {stringBadge(index, string, open)}
        {fittedFrets.map(renderCell)}
      </div>
    );
  };

  return (
    <>
      {mobileFretControls && !usesOpenStrings && (
        <div className="android-fret-windows" role="group" aria-label="指板显示范围">
          {[0, 6, 12].map((fret) => (
            <button key={fret} type="button"
              aria-pressed={fittedFocus && (androidBoardChoice === fret || (androidBoardChoice === "auto" && firstFret === fret && lastFret === fret + 5))}
              onClick={() => onSelectAndroidBoardChoice(fret)}>{fret}–{fret + 5} 品</button>
          ))}
          <button type="button" aria-pressed={!fittedFocus} onClick={() => onSelectAndroidBoardChoice(!fittedFocus ? 0 : "all")}>
            {!fittedFocus ? "全览地图" : "返回全览"}
          </button>
          {currentLesson && androidBoardChoice !== "auto" && <button type="button" onClick={() => onSelectAndroidBoardChoice("auto")}>跟随课程</button>}
          {!currentLesson && (focusedCoordinate || activeDrillSpotlight?.kind === "window") && typeof androidBoardChoice !== "string" && (
            <button type="button" onClick={() => onSelectAndroidBoardChoice("auto")}>跟随把位</button>
          )}
        </div>
      )}
      {mobileFretControls && !usesOpenStrings && !fittedFocus && (
        <p className="text-[11.5px] text-muted-foreground" role="status">
          {currentLesson?.quiz || boardLayer === "identify" || panel === "deck" || panel === "ear"
            ? "全览点选：可直接点音；如果格子太小，用上方品位按钮放大。"
            : "全览把位地图：点击任意品位区间进入 6 品清晰窗口试听，随时可一键返回全览。"}
        </p>
      )}
      {compactAndroid && usesOpenStrings ? (
        <div className="android-open-string-panel" aria-label="空弦试听">
          <div><strong>认识六根空弦</strong><small>从 6 弦到 1 弦，点按试听</small></div>
          <div className="android-open-strings">
            {tuning.map((midi, string) => (
              <button key={string} type="button" aria-label={(6 - string) + " 弦空弦 " + noteName(midi)}
                aria-pressed={selected?.string === string && selected.fret === 0}
                onClick={() => onClickCell({ string, fret: 0, midi, pc: pitchClass(midi), hadDrag: false })}>
                <span>{6 - string} 弦</span><strong>{noteName(midi)}</strong>
              </button>
            ))}
          </div>
          <button className="android-open-string-full" type="button" onClick={() => onSelectAndroidBoardChoice("all")}>查看全指板</button>
        </div>
      ) : (
        <div className="fretboard-scroll" data-compact={effectiveCompact || undefined}
          data-android-fit={androidPractice ? (fittedFocus ? "position" : "all") : undefined}
          data-android-fit-wide={androidPractice && fittedFocus && fittedFrets.length > 6 ? "" : undefined}>
          <div ref={fretboardGridRef} className="theory-fretboard" style={{ gridTemplateColumns: fittedGrid }}
            role="grid" data-wood={wood} data-caged={coordinateOutlines.length > 0 || !!drillWindowOutline || undefined}
            aria-label="六弦指板（方向键移动品位，回车或空格试听）">
            {(!!coordinateOutlines.length || !!drillWindowOutline) && (
              <div className="fretboard-caged-overlay" aria-label="可见指板把位">
                <svg viewBox={boardViewBox} preserveAspectRatio="none" aria-hidden="true">
                  {coordinateOutlines.map(({ position, color, path, chainState }) => (
                    <polygon key={position.id} points={path}
                      fill={color} fillOpacity={chainState === "active" ? 0.22 : chainState === "dim" ? 0.03 : focusedCoordinate ? 0.14 : 0.065}
                      stroke={color} strokeOpacity={chainState === "active" ? 0.95 : chainState === "dim" ? 0.24 : focusedCoordinate ? 0.8 : 0.5}
                      strokeWidth={chainState === "active" ? 2.2 : chainState === "dim" ? 1 : focusedCoordinate ? 1.65 : 1.2}
                      vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
                  ))}
                  {drillWindowOutline && (
                    <rect x={drillWindowOutline.x} y={0.5} width={drillWindowOutline.w} height={59} rx={0.6}
                      fill="#2F855A" fillOpacity={0.13} stroke="#3DA870" strokeOpacity={0.82} strokeWidth={1.65} vectorEffect="non-scaling-stroke" />
                  )}
                </svg>
                {coordinateOutlines.map(({ position, marker, color, label, center, chainState }) => (
                  <button key={position.id} type="button" className="fretboard-caged-mark" disabled={drillLock !== "none"}
                    data-chain-state={chainState} title={label} aria-label={label} aria-pressed={boardPositionId === position.id}
                    style={{ left: `clamp(24px, ${center}%, calc(100% - 24px))`, backgroundColor: color }}
                    onClick={() => { if (drillLock === "none") onSelectBoardPosition(boardPositionId === position.id ? "" : position.id); }}>{marker}</button>
                ))}
                {drillWindowOutline && (
                  <span className="fretboard-caged-mark" style={{ left: `clamp(24px, ${drillWindowOutline.center}%, calc(100% - 24px))`, backgroundColor: "#2F855A", cursor: "default" }}>
                    {drillWindowOutline.label}
                  </span>
                )}
              </div>
            )}
            {lessonSpotlightRect && (
              <div className="fretboard-trajectory-overlay" aria-hidden="true">
                <svg viewBox={boardViewBox} preserveAspectRatio="none">
                  <rect x={lessonSpotlightRect.x} y={lessonSpotlightRect.y} width={lessonSpotlightRect.w} height={lessonSpotlightRect.h}
                    rx="1.6" fill="rgba(35, 107, 70, 0.06)" stroke="#236b46" strokeWidth="1.6" strokeDasharray="4 2.5" vectorEffect="non-scaling-stroke" />
                </svg>
              </div>
            )}
            {drillTrajectories.length > 0 && (
              <div className="fretboard-trajectory-overlay" aria-hidden="true">
                <svg viewBox={boardViewBox} preserveAspectRatio="none">
                  <defs>
                    <marker id="drill-arrow-head" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M 0 1 L 7 4 L 0 7 z" fill="#2563eb" /></marker>
                    <marker id="drill-arrow-slide" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="5.5" markerHeight="5.5" orient="auto-start-reverse"><path d="M 0 1 L 7 4 L 0 7 z" fill="#d97706" /></marker>
                    <marker id="drill-arrow-legato" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="5.5" markerHeight="5.5" orient="auto-start-reverse"><path d="M 0 1 L 7 4 L 0 7 z" fill="#16a34a" /></marker>
                  </defs>
                  {drillTrajectories.map((traj) => (
                    <path key={traj.key} d={traj.d} fill="none"
                      stroke={traj.kind === "slide" ? "#d97706" : traj.kind === "legato" ? "#16a34a" : "#2563eb"}
                      strokeWidth={traj.kind === "move" ? "1.65" : "2.1"}
                      strokeDasharray={traj.kind === "move" ? "3.5 2.2" : undefined}
                      markerEnd={traj.kind === "slide" ? "url(#drill-arrow-slide)" : traj.kind === "legato" ? "url(#drill-arrow-legato)" : "url(#drill-arrow-head)"}
                      vectorEffect="non-scaling-stroke" />
                  ))}
                </svg>
              </div>
            )}
            {[...tuning].reverse().map(renderString)}
            <span />
            {fittedFrets.map((fret) => (
              <span className="theory-fret-number" data-fret-marker={FRET_MARKERS.has(fret) || undefined} key={fret}><span>{fret}</span></span>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
