import type { ComponentProps, RefObject } from "react";
import { EarTrainer } from "@/components/ear-trainer";
import { RealSongDeck } from "@/components/real-song-deck";
import { TheoryDrill } from "@/components/theory-drill";
import { TheoryGroove } from "@/components/theory-groove";
import { TheoryLessons, type LessonSync } from "@/components/theory-lessons";
import { ChordAnatomy, TheoryNotebook, type AnatomyNote, type AnatomyPlayback } from "@/components/theory-workbench";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { CagedShapeLetter, DrillBoardConstraint, DrillBoardSpotlight, DrillPositionBounds, DrillStep } from "@/features/theory";
import type { DeckBridge, DeckKeyChoice } from "@/real-song-deck";
import type { Score } from "@/score";
import type { GuitarTone, Message } from "@/session";
import { scales, type ScaleId } from "@/theory";
import type { JamTargetPitchClasses } from "@/theory-coaches";
import type { ProgressionStep, scoreGrooveProgression } from "@/theory-groove";
import type { LessonProgression } from "@/theory-lessons";
import type { NotebookSnapshot as Snapshot, TheoryNote } from "@/theory-notebook";
import type { ChordShape, TheoryLayer, TheoryPanel } from "./fretboard-geometry";

export interface TheoryWorkbenchStageProps {
  stageRef: RefObject<HTMLDivElement | null>;
  workbenchId: string;
  panel: TheoryPanel;
  compactAndroid: boolean;
  landscapeLearning: boolean;
  root: number;
  scale: ScaleId;
  boardScale: ScaleId;
  boardLayer: TheoryLayer;
  layer: TheoryLayer;
  tuning: number[];
  tone: GuitarTone;
  activePositionId: string;
  practiceBounds?: DrillPositionBounds;
  boardVisible: boolean;
  onBoardConstraint: (lock: DrillBoardConstraint) => void;
  onBoardSpotlight: (spotlight: DrillBoardSpotlight | null) => void;
  onSelectDrillLayer: (next: "caged" | "3nps") => void;
  onSyncDrillScale: (scale: ScaleId) => void;
  onSelectDrillShape: (letter: CagedShapeLetter, scale?: ScaleId) => void;
  onDrillStep: (step: DrillStep | null, next?: DrillStep | null, meta?: { preRoll?: boolean; highSpeed?: boolean }) => void;
  onDrillPreviewStep: (step: DrillStep | null, next?: DrillStep | null) => void;
  onDrillFocusChange: (focused: boolean) => void;
  onToggleFocusBoard?: () => void;
  saveDrill: (score: Score) => void;
  insertDrill?: ComponentProps<typeof TheoryDrill>["insert"];
  grooveMounted: boolean;
  addedChord?: { id: number; step: ProgressionStep };
  importedGrooveChords?: { id: number; steps: ProgressionStep[] };
  songGroove?: ReturnType<typeof scoreGrooveProgression>;
  insertGroove?: ComponentProps<typeof TheoryGroove>["insert"];
  canInsertGrooveInterlude?: boolean;
  onGrooveShape: (shape: ChordShape | null) => void;
  onJamTarget: (target: JamTargetPitchClasses | null) => void;
  onInspectGrooveChord: (chordName: string) => void;
  warmupRequest: number;
  earFretPick?: { pc: number; seq: number };
  onExportEarToGroove: (steps: ProgressionStep[]) => void;
  deckFretPick?: { pc: number };
  onPreviewDeckKey: (choice: DeckKeyChoice | undefined) => void;
  deckBridge?: DeckBridge;
  chord: string;
  picked: ChordShape;
  identified: string[];
  shapes: ChordShape[];
  customAnatomyShape: ChordShape | null;
  shapeIndex: number;
  anatomyLoading: boolean;
  onReverseAnatomy: (reverse: boolean) => void;
  onChangeAnatomyChord: (name: string) => void;
  onClearPicked: () => void;
  onSelectShapeIndex: (index: number) => void;
  onCustomAnatomyVoicing: (frets: ChordShape | null) => void;
  onAuditionAnatomy: (points: AnatomyNote[], style: AnatomyPlayback) => void;
  onAddAnatomyToGroove: (name: string, frets: ChordShape) => void;
  notebookReady: boolean;
  notes: TheoryNote<Snapshot>[];
  activeNote?: TheoryNote<Snapshot>;
  importingNotes: boolean;
  notebookLocked: boolean;
  notebookSaveState: "idle" | "saving" | "failed";
  onSelectNoteId: (id: string) => void;
  onCaptureNote: () => void;
  onRestoreNote: (saved: Snapshot) => void;
  onRemoveNote: (id: string) => void;
  onImportOldNotes: (file: File) => void;
  onRetrySaveNotebook: () => void;
  onReplaceNoteSnapshot: () => void;
  onPatchNote: (patch: Partial<TheoryNote<Snapshot>>) => void;
  onLoadNotebook: () => void;
  selectedCell?: { string: number; fret: number; seq: number; stepKey?: string };
  onSyncFromLesson: (sync: LessonSync) => void;
  onPlayLessonScale: () => void;
  onPlayLessonChord: () => void;
  onPlayLessonProgression: (progression: LessonProgression) => void;
  onOpenTuner?: () => void;
  message: Message;
}

export function TheoryWorkbenchStage(props: TheoryWorkbenchStageProps) {
  const { panel, workbenchId, compactAndroid, landscapeLearning, root, scale, tuning, tone, message } = props;
  return (
    <div className="theory-workbench-stage outline-none focus:outline-none"
      data-android-landscape-stage={landscapeLearning || undefined}
      ref={props.stageRef} tabIndex={compactAndroid ? -1 : undefined}
      id={`${workbenchId}-panel`} role="tabpanel" aria-labelledby={`${workbenchId}-${panel}`}>
      {panel === "drill" && (
        <TheoryDrill
          root={root} boardScale={props.boardScale} boardLayer={props.boardLayer === "3nps" ? "3nps" : "caged"}
          tuning={tuning} tone={tone} position={props.activePositionId} positionBounds={props.practiceBounds}
          onBoardConstraint={props.onBoardConstraint} onBoardSpotlight={props.onBoardSpotlight}
          onSelectLayer={props.onSelectDrillLayer} onSyncScale={props.onSyncDrillScale} onSelectShape={props.onSelectDrillShape}
          onStep={props.onDrillStep} onPreviewStep={props.onDrillPreviewStep} onFocusChange={props.onDrillFocusChange}
          boardVisible={props.boardVisible} onToggleBoard={props.onToggleFocusBoard}
          save={props.saveDrill} insert={props.insertDrill} message={message}
        />
      )}
      {props.grooveMounted && (
        <Card className="studio-groove-pane min-h-0 flex-1 overflow-y-auto rounded-2xl border-border p-5" style={{ boxShadow: "var(--shadow-card)" }} hidden={panel !== "groove"}>
          <TheoryGroove
            root={root} minor={scales[scale].minor} scaleId={scale} tuning={tuning} tone={tone}
            active={panel === "groove"} addedChord={props.addedChord} importedChords={props.importedGrooveChords}
            initialSteps={props.songGroove?.steps} initialBpm={props.songGroove?.bpm}
            insert={props.insertGroove} canInsertInterlude={props.canInsertGrooveInterlude}
            onShape={props.onGrooveShape} onJamTarget={props.onJamTarget}
            onInspectChord={props.onInspectGrooveChord} save={props.saveDrill} message={message}
          />
        </Card>
      )}
      {panel === "ear" && (
        <EarTrainer root={root} minor={scales[scale].minor} tone={tone} message={message}
          warmupRequest={props.warmupRequest} fretPick={props.earFretPick} onExportToGroove={props.onExportEarToGroove} />
      )}
      {panel === "deck" && (
        <RealSongDeck message={message} minor={scales[scale].minor} tone={tone}
          fretPick={props.deckFretPick} previewKey={props.onPreviewDeckKey} bridge={props.deckBridge}
          compactMobile={compactAndroid && !landscapeLearning} />
      )}
      {panel === "anatomy" && (
        <ChordAnatomy root={root} degrees={scales[scale].intervals} tuning={tuning}
          reverse={props.layer === "identify"} onReverse={props.onReverseAnatomy}
          chord={props.chord} onChord={props.onChangeAnatomyChord} picked={props.picked} onClear={props.onClearPicked}
          matches={props.identified} shapes={props.shapes} shape={props.customAnatomyShape ?? props.shapes[props.shapeIndex]}
          shapeIndex={props.shapeIndex} onShape={props.onSelectShapeIndex} onCustomVoicing={props.onCustomAnatomyVoicing}
          loading={props.anatomyLoading} play={props.onAuditionAnatomy} addToGroove={props.onAddAnatomyToGroove}
          compactMobile={compactAndroid && !landscapeLearning} />
      )}
      {panel === "notebook" && (props.notebookReady ? (
        <TheoryNotebook<Snapshot> notes={props.notes} active={props.activeNote} onSelect={props.onSelectNoteId}
          onAdd={props.onCaptureNote} onRestore={props.onRestoreNote} onRemove={props.onRemoveNote}
          importing={props.importingNotes} onImport={props.onImportOldNotes} locked={props.notebookLocked}
          saveState={props.notebookSaveState} onRetrySave={props.onRetrySaveNotebook}
          onReplaceSnapshot={props.onReplaceNoteSnapshot} onChange={props.onPatchNote} />
      ) : (
        <Button type="button" variant="outline" onClick={props.onLoadNotebook}>读取收集本 / 重试</Button>
      ))}
      {panel === "lessons" && (
        <TheoryLessons tuning={tuning} lastClick={props.selectedCell} onSync={props.onSyncFromLesson}
          onPlayScale={props.onPlayLessonScale} onPlayChord={props.onPlayLessonChord}
          onPlayProgression={props.onPlayLessonProgression} onOpenTuner={props.onOpenTuner} />
      )}
    </div>
  );
}
