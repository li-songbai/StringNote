import { invoke } from "@tauri-apps/api/core";
import type { Dispatch, RefObject, SetStateAction } from "react";
import type { ScoreHeaderEdit } from "@/api/score-types";
import type { ComposeTab, StudioMode } from "@/api/studio-types";
import type { CustomPaletteChord, Voicings } from "@/chord-diagram";
import { ComposeToolbar } from "@/components/compose-toolbar";
import { LazyModuleBoundary, lazyWithRetry } from "@/components/lazy-module-boundary";
import { ScoreArrangement } from "@/components/score-arrangement";
import { ScorePaperStage } from "@/components/score-paper-stage";
import type { DialogFeedback } from "@/components/studio-dialog";
import { StudioWelcome } from "@/components/studio-welcome";
import type { FretboardSoloContext } from "@/components/theory-studio";
import { lyricStructureEditFeedback } from "@/features/library";
import type { useComposePreview } from "@/hooks/use-compose-preview";
import type { ActiveLyricDraft } from "@/lyric-draft";
import { AndroidDisclosure } from "@/platform/android-disclosure";
import type { ReadingMode } from "@/reading-mode";
import type { DeckBridgeInput } from "@/real-song-deck";
import type { Score, ScoreLayout } from "@/score";
import type { MutateScore } from "@/services/score-edits";
import type { ImportPipelineOutcome } from "@/services/score-import";
import type { GuitarTone, Message, OpenScore, TabPlacement } from "@/session";
import type { scoreGrooveProgression } from "@/theory-groove";

type ActivePaperTabPreview = ReturnType<typeof useComposePreview>["previewedTab"];

const TheoryStudio = lazyWithRetry(() => import("@/components/theory-studio").then((m) => ({ default: m.TheoryStudio })));
const lazyFallback = <div className="flex items-center justify-center p-8 text-xs text-muted-foreground">正在加载模块…</div>;

export interface WorkspaceMainStageProps {
  mode: StudioMode;
  mobileTask: boolean;
  current: OpenScore | null;
  busy: boolean;
  status: DialogFeedback;
  openedVersion: number;
  composeTone: GuitarTone;
  onChangeStandaloneTone: (next: GuitarTone) => void;
  onChangeSongTone: (next: GuitarTone) => void;
  songGroove?: ReturnType<typeof scoreGrooveProgression>;
  setSongGroove: Dispatch<SetStateAction<ReturnType<typeof scoreGrooveProgression> | undefined>>;
  inspectChord?: string;
  onOpenTuner: () => void;
  onOpenToneStudio?: () => void;
  onOpenAiSoloFromFretboard: (context: FretboardSoloContext) => void;
  onOpenAiSoloForSong: () => void;
  onOpenAiImport: () => void;
  onOpenHarmony: () => void;
  onOpenTranspose: () => void;
  onOpenBulkLyrics: () => void;
  onCompactSongLyrics: (target: OpenScore) => void;
  transferDeckToScore: (input: DeckBridgeInput, createNew: boolean) => void;
  importScoreObject: (
    scoreObj: Score,
    options: {
      successMessage: string;
      onCommitted?: (opened: OpenScore) => void;
      onSavedNotActivated?: () => void;
      inlineErrors?: boolean;
    },
  ) => Promise<ImportPipelineOutcome>;
  switchMode: (next: StudioMode) => void;
  categories: string[];
  libraryCount: number;
  filteredRowCount: number;
  hasLibraryFilters: boolean;
  sidebarOpen: boolean;
  catalogReady: boolean;
  catalogError: string | null;
  isSwitchingScore: boolean;
  welcomeResumeSong: { id: string; title: string } | null;
  onImportExample: (file: File) => void;
  onImportFileClick: () => void;
  onCreateBlank: () => void;
  onOpenLibrary: () => void;
  onResumeSong: (id: string) => void;
  onClearFilters: () => void;
  onRetryCatalog: () => void;
  onOpenSettings: () => void;
  tabSection: number;
  setChosenSection: Dispatch<SetStateAction<number>>;
  composeTab: ComposeTab;
  setComposeTab: Dispatch<SetStateAction<ComposeTab>>;
  tabToolsOpen: boolean;
  setTabToolsOpen: Dispatch<SetStateAction<boolean>>;
  lineArrangement?: { panel: "insert" | "stack" | "order"; line: number; seq: number };
  setLineArrangement: Dispatch<SetStateAction<{ panel: "insert" | "stack" | "order"; line: number; seq: number } | undefined>>;
  focusLine?: { index: number; seq: number };
  setFocusLine: Dispatch<SetStateAction<{ index: number; seq: number } | undefined>>;
  setRevealLine: Dispatch<SetStateAction<number | undefined>>;
  setRevealTab: Dispatch<SetStateAction<number | undefined>>;
  tabTarget: number | null;
  setTabTarget: Dispatch<SetStateAction<number | null>>;
  openTabEditorAt: (section: number, bar?: number) => void;
  stamp: boolean;
  setStamp: Dispatch<SetStateAction<boolean>>;
  lyricTool: boolean;
  setLyricTool: Dispatch<SetStateAction<boolean>>;
  pickedChord: string;
  setPickedChord: Dispatch<SetStateAction<string>>;
  paletteLabel: string;
  customKey: string;
  palette: string[];
  allCustomChords: CustomPaletteChord[];
  activeVoicings: Voicings;
  setEditingPaletteChord: Dispatch<SetStateAction<CustomPaletteChord | undefined>>;
  setAddingChord: Dispatch<SetStateAction<boolean>>;
  onRemoveCustomChord: (key: string, name: string) => Promise<boolean>;
  onSaveFingeringSuggestion: (entry: CustomPaletteChord) => Promise<void>;
  columnMode: 0 | 1 | 2;
  chordDisplay: "name" | "diagram" | "first-diagram" | "degree";
  overview: boolean;
  onOptimizeVoicings: (target: Score) => void;
  chordToolbar: HTMLDivElement | null;
  setChordToolbar: Dispatch<SetStateAction<HTMLDivElement | null>>;
  previewedTab: ActivePaperTabPreview;
  practiceTabActive: boolean;
  clearPaperTabPreview: () => void;
  onSyncPaperTabPaused: (paused: boolean) => void;
  onTabPositionChange: (section: number, pos: { bar: number; column: number }) => void;
  onSeekPaperTabBar: (section: number, bar: number) => Promise<void | { bar: number; column: number }>;
  onInsertTabSection: (placement: TabPlacement) => Promise<void>;
  onTogglePaperTabPreview: (section: number) => Promise<void>;
  onRemovePaperTab: (section: number, title: string) => Promise<void>;
  onSaveHeader: (edit: ScoreHeaderEdit) => Promise<Score | undefined>;
  onLyricDraftChange: (draft: ActiveLyricDraft | null) => void;
  onArrangementDraftChange: (draft: { dirty: boolean; discard: () => void } | null) => void;
  layout?: ScoreLayout;
  printFitsPng?: boolean;
  readingMode: ReadingMode;
  onChangeReadingMode: (next: ReadingMode) => void;
  paged: boolean;
  a4: boolean;
  setA4: Dispatch<SetStateAction<boolean>>;
  pageIndex: number;
  setPage: Dispatch<SetStateAction<number>>;
  onTurnScorePage: (next: number) => void;
  activeZoom: number;
  paperViewport: RefObject<HTMLDivElement | null>;
  canvas: RefObject<HTMLCanvasElement | null>;
  practiceScroll: boolean;
  mutate: MutateScore;
  message: Message;
}

export function WorkspaceMainStage(props: WorkspaceMainStageProps) {
  const { mode, current, busy, status, openedVersion, composeTone, mutate, message, switchMode } = props;

  if (mode === "drill") {
    return (
      <LazyModuleBoundary label="每日练功" fallback={lazyFallback}>
        <TheoryStudio
          key="mode-drill"
          mode="drill"
          initialPanel="drill"
          initialTone={composeTone}
          onToneChange={props.onChangeStandaloneTone}
          insertDrill={current && !busy ? async (source) => {
            const updated = await mutate(
              "edit_tab",
              { edit: { kind: "insertSection", source, placement: { kind: "outro" } } },
              "练习六线谱已插入当前曲谱末尾，可撤销。",
            );
            if (updated) {
              props.setRevealTab(updated.TabSections.length - 1);
              switchMode("compose");
            }
          } : undefined}
          songContext={{ key: current?.score.SelectedKey || current?.score.OriginalKey, capo: current?.score.Capo, fingeringKey: !!current?.score.SelectedKey }}
          close={() => switchMode("compose")}
          message={message}
          saveDrill={(drill) => {
            void props.importScoreObject(drill, { successMessage: "练习六线谱已存入曲库。" });
          }}
        />
      </LazyModuleBoundary>
    );
  }

  if (mode === "theory") {
    return (
      <LazyModuleBoundary label="扒谱与指板" fallback={lazyFallback}>
        <TheoryStudio
          key="mode-theory"
          mode="theory"
          initialPanel={props.inspectChord ? "anatomy" : props.songGroove ? "groove" : "lessons"}
          initialChord={props.inspectChord}
          initialTone={composeTone}
          onToneChange={props.onChangeStandaloneTone}
          songGroove={props.songGroove}
          onOpenTuner={props.onOpenTuner}
          songContext={{ key: current?.score.SelectedKey || current?.score.OriginalKey, capo: current?.score.Capo, fingeringKey: !!current?.score.SelectedKey }}
          deckBridge={{ currentTitle: current ? current.score.Title || "未命名曲谱" : undefined, busy, transfer: props.transferDeckToScore }}
          onSoloFromFretboard={props.onOpenAiSoloFromFretboard}
          canInsertGrooveInterlude={!!current?.score.Lines.length}
          insertGroove={props.songGroove && current ? async (source, kind) => {
            const placement = kind === "interlude"
              ? { kind, afterLine: Math.min(3, current.score.Lines.length - 1) }
              : { kind };
            const updated = await mutate(
              "edit_tab",
              { edit: { kind: "insertSection", source, placement } },
              `已插入伴奏六线谱，共 ${source.Bars.length} 小节，可撤销。`,
            );
            if (updated) {
              props.setRevealTab(updated.TabSections.length - 1);
              switchMode("compose");
            }
          } : undefined}
          close={() => switchMode("compose")}
          message={message}
          saveDrill={(drill) => {
            void props.importScoreObject(drill, { successMessage: "练习六线谱已存入曲库。" });
          }}
        />
      </LazyModuleBoundary>
    );
  }

  if (!current) {
    return (
      <StudioWelcome
        mode={mode}
        busy={busy}
        libraryCount={props.libraryCount}
        filteredRowCount={props.filteredRowCount}
        hasFilters={props.hasLibraryFilters}
        sidebarOpen={props.sidebarOpen}
        catalogReady={props.catalogReady}
        restoring={props.isSwitchingScore}
        catalogError={props.catalogError}
        resumeSong={props.welcomeResumeSong}
        onImportExample={props.onImportExample}
        onImportFile={props.onImportFileClick}
        onCreateBlank={props.onCreateBlank}
        onOpenLibrary={props.onOpenLibrary}
        onResumeSong={props.onResumeSong}
        onClearFilters={props.onClearFilters}
        onRetryCatalog={props.onRetryCatalog}
        onOpenSettings={props.onOpenSettings}
        onSwitchToCompose={() => switchMode("compose")}
        onOpenDrill={() => switchMode("drill")}
        onOpenTheory={() => switchMode("theory")}
      />
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-[1140px] flex-col gap-2.5">
      {mode === "compose" && (
        <AndroidDisclosure
          key={current.id}
          compact={props.mobileTask}
          label="写谱工具"
          hint="改词 · 和弦 · 编排 · 排版"
          forceOpen={props.composeTab !== "none" || props.tabToolsOpen || Boolean(props.lineArrangement)}
        >
          <ComposeToolbar
            compactAndroid={props.mobileTask}
            categories={props.categories}
            arrangementControl={
              <ScoreArrangement
                key={`${openedVersion}-${props.lineArrangement?.seq ?? 0}`}
                target={{ id: current.id, revision: current.revision }}
                score={current.score}
                busy={busy}
                feedback={status}
                initialPanel={props.lineArrangement?.panel}
                onPanelClose={() => props.setLineArrangement(undefined)}
                onDraftChange={props.onArrangementDraftChange}
                focusLine={props.lineArrangement?.line ?? props.focusLine?.index}
                previewEdits={async (edits) => {
                  try {
                    return await invoke<Score>("preview_lyric_structure", { id: current.id, revision: current.revision, edits });
                  } catch (error) {
                    message(String(error), true);
                    return undefined;
                  }
                }}
                edit={async (edit, reveal, expected) => {
                  const changed = await mutate(
                    "edit_lyric_structure",
                    { edit },
                    lyricStructureEditFeedback(edit, current.score),
                    expected,
                  );
                  if (changed && reveal !== undefined) {
                    props.setRevealLine(reveal);
                    props.setFocusLine((previous) => ({ index: reveal, seq: (previous?.seq ?? 0) + 1 }));
                  }
                  return changed;
                }}
                action={(action) => {
                  if (action === "batch") props.onOpenBulkLyrics();
                  else if (action === "compact") props.onCompactSongLyrics(current);
                  else if (action === "tab") props.setTabToolsOpen(true);
                  else props.onOpenTranspose();
                }}
              />
            }
            tabSection={props.tabSection}
            selectSection={props.setChosenSection}
            current={current}
            busy={busy}
            status={status}
            openedVersion={openedVersion}
            stamp={props.stamp}
            setStamp={props.setStamp}
            lyricTool={props.lyricTool}
            setLyricTool={props.setLyricTool}
            pickedChord={props.pickedChord}
            setPickedChord={props.setPickedChord}
            paletteLabel={props.paletteLabel}
            customKey={props.customKey}
            palette={props.palette}
            customChords={props.allCustomChords}
            composeVoicings={props.activeVoicings}
            setEditingPaletteChord={props.setEditingPaletteChord}
            onRemoveCustomChord={props.onRemoveCustomChord}
            setAddingChord={props.setAddingChord}
            columnMode={props.columnMode}
            chordDisplay={props.chordDisplay}
            overview={props.overview}
            composeTone={composeTone}
            setComposeTone={(next) => {
              const resolved = typeof next === "function" ? next(composeTone) : next;
              props.onChangeSongTone(resolved);
            }}
            onOptimizeVoicings={props.onOptimizeVoicings}
            setChordToolbar={props.setChordToolbar}
            tabToolsOpen={props.tabToolsOpen}
            setTabToolsOpen={props.setTabToolsOpen}
            focusLine={props.focusLine}
            previewedTab={props.previewedTab}
            onInsertTabSection={props.onInsertTabSection}
            onOpenSongGroove={() => {
              void import("@/theory-groove").then(({ scoreGrooveProgression }) => {
                props.setSongGroove(scoreGrooveProgression(current.score));
                switchMode("theory");
              });
            }}
            onOpenAiSolo={props.onOpenAiSoloForSong}
            onTogglePaperTabPreview={props.onTogglePaperTabPreview}
            onSelectTabTarget={(section) => props.openTabEditorAt(section, 0)}
            onOpenBulkLyrics={props.onOpenBulkLyrics}
            onOpenToneStudio={props.onOpenToneStudio}
            onEnterPractice={() => switchMode("practice")}
            composeTab={props.composeTab}
            setComposeTab={props.setComposeTab}
            layout={props.layout}
            printFitsPng={props.printFitsPng}
            readingMode={props.readingMode}
            onChangeReadingMode={props.onChangeReadingMode}
            paged={props.paged}
            a4={props.a4}
            setA4={props.setA4}
            pageIndex={props.pageIndex}
            onTurnScorePage={props.onTurnScorePage}
            mutate={mutate}
          />
        </AndroidDisclosure>
      )}
      <ScorePaperStage
        categories={props.categories}
        saveFingeringSuggestion={props.onSaveFingeringSuggestion}
        compactAndroid={props.mobileTask}
        mode={mode}
        current={current}
        busy={busy}
        status={status}
        openedVersion={openedVersion}
        paged={props.paged}
        pageIndex={props.pageIndex}
        setPage={props.setPage}
        activeZoom={props.activeZoom}
        layout={props.layout}
        paperViewport={props.paperViewport}
        canvas={props.canvas}
        focusLine={props.focusLine}
        setFocusLine={props.setFocusLine}
        setLineArrangement={props.setLineArrangement}
        setRevealLine={props.setRevealLine}
        setRevealTab={props.setRevealTab}
        tabTarget={props.tabTarget}
        setTabTarget={props.setTabTarget}
        tabSection={props.tabSection}
        practiceTabActive={props.practiceTabActive}
        previewedTab={props.previewedTab}
        clearPaperTabPreview={props.clearPaperTabPreview}
        onSyncPaperTabPaused={props.onSyncPaperTabPaused}
        onTabPositionChange={props.onTabPositionChange}
        onSeekPaperTabBar={props.onSeekPaperTabBar}
        chordToolbar={props.chordToolbar}
        pickedChord={props.pickedChord}
        setPickedChord={props.setPickedChord}
        palette={props.palette}
        stamp={props.stamp}
        composeVoicings={props.activeVoicings}
        composeTone={composeTone}
        lyricTool={props.lyricTool}
        setLyricTool={props.setLyricTool}
        practiceScroll={props.practiceScroll}
        onOpenHarmony={props.onOpenHarmony}
        onOpenTranspose={props.onOpenTranspose}
        onOptimizeVoicings={props.onOptimizeVoicings}
        onInsertTabSection={props.onInsertTabSection}
        onOpenLyricEditor={() => props.setComposeTab("score")}
        onOpenBulkLyricsEditor={props.onOpenBulkLyrics}
        onOpenAiImport={props.onOpenAiImport}
        onTogglePaperTabPreview={props.onTogglePaperTabPreview}
        onRemovePaperTab={props.onRemovePaperTab}
        onSaveHeader={props.onSaveHeader}
        onLyricDraftChange={props.onLyricDraftChange}
        mutate={mutate}
        message={message}
      />
    </div>
  );
}
