import type { ReactNode } from "react";
import type {
  LibraryCategoryCount,
  LibraryEditModal,
  LibraryScoreMeta,
  LibrarySummary,
  OverlayDrawer,
  StudioMode,
} from "@/api/studio-types";
import type { MutateScore } from "@/services/score-edits";
import type { ImportPipelineOutcome } from "@/services/score-import";
import { hasNonstandardChordTuning, type CustomPaletteChord } from "@/chord-diagram";
import { LazyModuleBoundary, lazyWithRetry } from "@/components/lazy-module-boundary";
import { LegacyMigrationDialog, type LegacyLibraryDetection } from "@/components/legacy-migration-dialog";
import { LibraryDialogs } from "@/components/library-dialogs";
import { NearbyIncomingPrompt } from "@/components/nearby-foreground";
import { RehearsalSetlistDialog } from "@/components/rehearsal-setlist";
import { ConfirmDialog, type DialogFeedback } from "@/components/studio-dialog";
import { StudioDrawerDialog } from "@/components/studio-drawer-dialog";
import type { FretboardSoloContext } from "@/components/theory-studio";
import { Toaster } from "@/components/ui/sonner";
import type { ClipboardShareCandidate } from "@/hooks/use-clipboard-share";
import type { useRehearsalSetlist } from "@/hooks/use-rehearsal-setlist";
import type { Score } from "@/score";
import type { GuitarTone, Message, OpenScore } from "@/session";

type RehearsalSetlistController = ReturnType<typeof useRehearsalSetlist>;

const AddPaletteChord = lazyWithRetry(() => import("@/components/add-palette-chord").then((m) => ({ default: m.AddPaletteChord })));
const ClipboardShareDialog = lazyWithRetry(() => import("@/components/clipboard-share-dialog").then((m) => ({ default: m.ClipboardShareDialog })));
const CommandPalette = lazyWithRetry(() => import("@/components/command-palette").then((m) => ({ default: m.CommandPalette })));
const ShortcutsDialog = lazyWithRetry(() => import("@/components/shortcuts-dialog").then((m) => ({ default: m.ShortcutsDialog })));
const TransposeScoreDialog = lazyWithRetry(() => import("@/components/transpose-score-dialog").then((m) => ({ default: m.TransposeScoreDialog })));

export interface WorkspaceOverlayHostProps {
  mode: StudioMode;
  mobileTask: boolean;
  androidPractice: boolean;
  isDark: boolean;
  busy: boolean;
  status: DialogFeedback;
  current: OpenScore | null;
  openedVersion: number;
  composeTone: GuitarTone;
  paletteLabel: string;
  customKey: string;
  rehearsal: RehearsalSetlistController;
  rows: LibrarySummary[];
  categories: string[];
  categoryCounts: LibraryCategoryCount[];
  newCategory?: string;
  setNewCategory: (value: string | undefined) => void;
  onCreateCategory: (label: string) => void;
  libraryDelete?: LibraryScoreMeta;
  setLibraryDelete: (value: LibraryScoreMeta | undefined) => void;
  onConfirmDeleteSong: (id: string) => void;
  libraryEdit?: LibraryEditModal;
  setLibraryEdit: (value: LibraryEditModal | undefined) => void;
  onSubmitLibraryEdit: (edit: LibraryEditModal) => Promise<boolean>;
  onQuickMoveLibraryCategory: (edit: LibraryEditModal, item: string, value: string) => Promise<boolean>;
  transposeOpen: boolean;
  onCloseTranspose: () => void;
  addingChord: boolean;
  editingPaletteChord?: CustomPaletteChord;
  onClosePaletteChord: () => void;
  onSavePaletteChord: (entry: CustomPaletteChord) => Promise<boolean>;
  legacyPrompt: LegacyLibraryDetection | null;
  onMigrateLegacyDir: (dir: string) => void;
  onPickOtherLegacyDir: () => void;
  onDismissLegacyPrompt: () => void;
  paperTabDelete: { section: number; title: string } | null;
  onClosePaperTabDelete: () => void;
  onConfirmPaperTabDelete: () => Promise<void>;
  clipboardShare: ClipboardShareCandidate | null;
  onCloseClipboardShare: () => void;
  onImportClipboardShare: () => Promise<void>;
  tabWorkbenchNode: ReactNode;
  showDrawerDialog: boolean;
  drawer: OverlayDrawer;
  drawerBusy: boolean;
  shareInitialTab: "export" | "import" | "lan";
  arrangeCurrentSong: boolean;
  fretboardSolo?: FretboardSoloContext;
  settingsContent: ReactNode;
  setDrawer: (next: OverlayDrawer | ((prev: OverlayDrawer) => OverlayDrawer)) => void;
  setDrawerBusy: (value: boolean) => void;
  setInspectChord: (value: string | undefined) => void;
  setRevealTab: (value: number | undefined) => void;
  switchMode: (next: StudioMode) => void;
  mutate: MutateScore;
  flushLyricDraft: () => Promise<boolean>;
  importScoreObject: (
    scoreObj: Score,
    options: {
      successMessage: string;
      onCommitted?: (opened: OpenScore) => void;
      onSavedNotActivated?: () => void;
      inlineErrors?: boolean;
    },
  ) => Promise<ImportPipelineOutcome>;
  refreshLibrary: () => void;
  onImportFile: (file: File) => void;
  onExportScore: () => void;
  commandOpen: boolean;
  onCloseCommand: () => void;
  onSelectSongFromCommand: (id: string) => void;
  onCommandAction: (action: "theme" | "new" | "shortcuts" | Exclude<OverlayDrawer, "none">) => void;
  shortcutsOpen: boolean;
  onCloseShortcuts: () => void;
  onOpenSongFromRehearsal: (id: string) => Promise<unknown>;
  onOpenLanShare: () => void;
  onAppliedToneCategory?: (category: GuitarTone) => void;
  message: Message;
}

export function WorkspaceOverlayHost({
  mode,
  mobileTask,
  androidPractice,
  isDark,
  busy,
  status,
  current,
  openedVersion,
  composeTone,
  paletteLabel,
  customKey,
  rehearsal,
  rows,
  categories,
  categoryCounts,
  newCategory,
  setNewCategory,
  onCreateCategory,
  libraryDelete,
  setLibraryDelete,
  onConfirmDeleteSong,
  libraryEdit,
  setLibraryEdit,
  onSubmitLibraryEdit,
  onQuickMoveLibraryCategory,
  transposeOpen,
  onCloseTranspose,
  addingChord,
  editingPaletteChord,
  onClosePaletteChord,
  onSavePaletteChord,
  legacyPrompt,
  onMigrateLegacyDir,
  onPickOtherLegacyDir,
  onDismissLegacyPrompt,
  paperTabDelete,
  onClosePaperTabDelete,
  onConfirmPaperTabDelete,
  clipboardShare,
  onCloseClipboardShare,
  onImportClipboardShare,
  tabWorkbenchNode,
  showDrawerDialog,
  drawer,
  drawerBusy,
  shareInitialTab,
  arrangeCurrentSong,
  fretboardSolo,
  settingsContent,
  setDrawer,
  setDrawerBusy,
  setInspectChord,
  setRevealTab,
  switchMode,
  mutate,
  flushLyricDraft,
  importScoreObject,
  refreshLibrary,
  onImportFile,
  onExportScore,
  commandOpen,
  onCloseCommand,
  onSelectSongFromCommand,
  onCommandAction,
  shortcutsOpen,
  onCloseShortcuts,
  onOpenSongFromRehearsal,
  onOpenLanShare,
  onAppliedToneCategory,
  message,
}: WorkspaceOverlayHostProps) {
  return (
    <>
      {mode === "practice" && rehearsal.open && (
        <RehearsalSetlistDialog
          setlist={rehearsal}
          currentId={current?.id}
          busy={busy}
          openSong={onOpenSongFromRehearsal}
        />
      )}
      <LibraryDialogs
        busy={busy}
        status={status}
        current={current}
        categories={categories}
        categoryCounts={categoryCounts}
        newCategory={newCategory}
        setNewCategory={setNewCategory}
        onCreateCategory={onCreateCategory}
        libraryDelete={libraryDelete}
        setLibraryDelete={setLibraryDelete}
        onConfirmDelete={onConfirmDeleteSong}
        libraryEdit={libraryEdit}
        setLibraryEdit={setLibraryEdit}
        onSubmitEdit={onSubmitLibraryEdit}
        onQuickMoveCategory={onQuickMoveLibraryCategory}
      />
      {transposeOpen && current && mode === "compose" && (
        <LazyModuleBoundary label="移调" fallback={null}>
          <TransposeScoreDialog
            key={openedVersion}
            currentKey={paletteLabel}
            busy={busy}
            feedback={status}
            close={onCloseTranspose}
            transpose={(edit) => mutate("transpose_score", { edit }, ({ score: updated }) => `已移调至 ${updated.SelectedKey}。`)}
          />
        </LazyModuleBoundary>
      )}
      {(addingChord || editingPaletteChord) && current && mode === "compose" && (
        <LazyModuleBoundary label="自定义和弦指法" fallback={null}>
          <AddPaletteChord
            key={openedVersion}
            keyName={customKey}
            initial={editingPaletteChord}
            tone={composeTone}
            busy={busy}
            feedback={status}
            nonstandardTuning={hasNonstandardChordTuning(current.score)}
            close={onClosePaletteChord}
            save={onSavePaletteChord}
          />
        </LazyModuleBoundary>
      )}
      {legacyPrompt && (
        <LegacyMigrationDialog
          detection={legacyPrompt}
          busy={busy}
          feedback={status}
          onMigrate={onMigrateLegacyDir}
          onPickOther={onPickOtherLegacyDir}
          onDismiss={onDismissLegacyPrompt}
        />
      )}
      {paperTabDelete && (
        <ConfirmDialog
          label="删除六线谱"
          confirmLabel="删除段落"
          busy={busy}
          feedback={status}
          close={onClosePaperTabDelete}
          onConfirm={onConfirmPaperTabDelete}
        >
          确定删除六线谱段落「<strong>{paperTabDelete.title || "未命名段落"}</strong>」吗？删除后可通过撤销恢复。
        </ConfirmDialog>
      )}
      {clipboardShare && (
        <LazyModuleBoundary label="剪贴板分享导入" fallback={null}>
          <ClipboardShareDialog
            candidate={clipboardShare}
            busy={busy}
            feedback={status}
            onClose={onCloseClipboardShare}
            onImport={onImportClipboardShare}
          />
        </LazyModuleBoundary>
      )}
      {mobileTask && tabWorkbenchNode}
      {showDrawerDialog && drawer !== "none" && (
        <StudioDrawerDialog
          drawer={drawer}
          mode={mode}
          mobileTask={mobileTask}
          androidPractice={androidPractice}
          current={current}
          busy={busy}
          drawerBusy={drawerBusy}
          status={status}
          composeTone={composeTone}
          shareInitialTab={shareInitialTab}
          arrangeCurrentSong={arrangeCurrentSong}
          fretboardSolo={fretboardSolo}
          settingsContent={settingsContent}
          setDrawer={setDrawer}
          setDrawerBusy={setDrawerBusy}
          setInspectChord={setInspectChord}
          setRevealTab={setRevealTab}
          switchMode={switchMode}
          mutate={mutate}
          flushLyricDraft={flushLyricDraft}
          importScoreObject={importScoreObject}
          refreshLibrary={refreshLibrary}
          onImportFile={onImportFile}
          onExportScore={onExportScore}
          onAppliedToneCategory={onAppliedToneCategory}
          message={message}
        />
      )}
      {commandOpen && (
        <LazyModuleBoundary label="命令面板" fallback={null}>
          <CommandPalette
            open={commandOpen}
            onClose={onCloseCommand}
            mode={mode}
            songs={rows}
            hasScore={Boolean(current)}
            isDark={isDark}
            onSelectSong={onSelectSongFromCommand}
            onSwitchMode={switchMode}
            onAction={onCommandAction}
          />
        </LazyModuleBoundary>
      )}
      {shortcutsOpen && (
        <LazyModuleBoundary label="快捷键速查" fallback={null}>
          <ShortcutsDialog open={shortcutsOpen} onClose={onCloseShortcuts} />
        </LazyModuleBoundary>
      )}
      <NearbyIncomingPrompt
        busy={busy}
        shareDialogOpen={drawer === "share"}
        onOpenLanShare={onOpenLanShare}
        onImported={refreshLibrary}
        message={message}
      />
      <Toaster
        theme={isDark ? "dark" : "light"}
        position={mobileTask ? "top-center" : "bottom-right"}
        offset={mobileTask ? { top: 52 } : { bottom: mode === "practice" ? 108 : 44, right: 16 }}
      />
    </>
  );
}
