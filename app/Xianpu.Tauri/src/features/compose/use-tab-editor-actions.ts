import { chooseSaveDestination as save } from "@/platform/file-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import type { RefObject } from "react";
import { exportTabMidi, type TabMidiStep } from "@/midi-export";
import type { Score } from "@/score";
import type { GuitarTone, Message, ScoreState, TabBarSettings, TabEdit } from "@/session";
import { tabColumnExpression, tabDuration, tabTitle, type TabBar, type TabNote, type TabSection } from "@/tab";
type TabColumnMeta = TabBar["ColumnMetas"][number];
import { remapTabLoopForInsertion } from "@/tab-block";
import {
  computeNextGridCell,
  computeNextMarkLoop,
  remapLoopAfterSingleBarEdit,
  resolveArmedConnection,
  resolveTypedFretInput,
  type ArmedConnectionState,
  type BarPattern,
  type HistoryDirection,
  type RecentDigitState,
  type TabLoop,
  type TabSelection,
} from "./tab-editor-model";

export interface TabEditorActionContext {
  score: Score;
  track?: TabSection;
  measure?: TabBar;
  note?: TabNote;
  rhythm?: TabColumnMeta;
  selectedSection: number;
  selectedBar: number;
  selectedColumn: number;
  columns: number;
  barCount: number;
  stringIndex: number;
  gridCell: string;
  loop?: TabLoop;
  loopBars?: [number, number];
  busy: boolean;
  pending: boolean;
  previewing: boolean;
  hasBacking: boolean;
  title: string;
  effectiveBpm: number;
  previewTone: GuitarTone;
  fragment?: File;
  fragmentBusy: boolean;
  copiedBar?: { source: TabBar; number: number };
  sourceBlock?: { track: TabSection; range: [number, number] };
  blockRange?: [number, number];
  history: ScoreState["history"];
  mountedRef: RefObject<boolean>;
  gridScroller: RefObject<HTMLDivElement | null>;
  staffPreview: RefObject<HTMLDivElement | null>;
  gridWrites: RefObject<Promise<void> | undefined>;
  blockInsertBusy: RefObject<boolean>;
  recentDigit: RefObject<RecentDigitState | undefined>;
  armedConnectionRef: RefObject<ArmedConnectionState | undefined>;
  selectionHistory: RefObject<Map<number, { before: TabSelection; after: TabSelection }>>;
  commitTab: (edit: TabEdit) => Promise<(ScoreState & { changed: boolean }) | undefined>;
  moveHistory: (action: HistoryDirection) => Promise<ScoreState | undefined>;
  stopPreviewIfRunning: () => Promise<boolean>;
  loadMidiSteps: (section: number) => Promise<TabMidiStep[]>;
  message: Message;
  setSection: (v: number) => void;
  setBar: (v: number) => void;
  setColumn: (v: number) => void;
  setString: (v: number) => void;
  setLoop: (v: TabLoop | undefined) => void;
  setArmedConnection: (v: ArmedConnectionState | undefined) => void;
  setCopiedBar: (v: { source: TabBar; number: number } | undefined) => void;
  setBlockOpen: (v: boolean) => void;
  setBlockPicks: (v: { first: number; last?: number } | undefined | ((prev: { first: number; last?: number } | undefined) => { first: number; last?: number } | undefined)) => void;
  setCopiedBlock: (v: { track: TabSection; range: [number, number] } | undefined) => void;
  setBlockHint: (v: string) => void;
  setPendingPattern: (v: { measure: TabBar; id: BarPattern } | undefined) => void;
  setFragment: (v: File | undefined) => void;
  setFragmentBusy: (v: boolean) => void;
  barSettingsOf: (bar?: TabBar) => TabBarSettings;
}

function buildCoreTabGridActions(ctx: TabEditorActionContext) {
  const updateArmedConnection = (armed: ArmedConnectionState | undefined) => {
    ctx.armedConnectionRef.current = armed;
    ctx.setArmedConnection(armed);
  };
  const resetGridInput = () => {
    ctx.recentDigit.current = undefined;
    updateArmedConnection(undefined);
  };
  const focusGridCell = (targetColumn: number, string = ctx.stringIndex) => {
    requestAnimationFrame(() => ctx.gridScroller.current
      ?.querySelector<HTMLButtonElement>(`[data-cell="${string}-${targetColumn}"]`)?.focus());
  };
  const applySelection = (selection: TabSelection) => {
    resetGridInput();
    ctx.setSection(selection.section);
    ctx.setBar(selection.bar);
    ctx.setColumn(selection.column);
    ctx.setString(selection.string);
    ctx.setLoop(selection.loop);
  };
  const editTab = async (edit: TabEdit, nextSelection?: (saved: Score, before: TabSelection) => TabSelection) => {
    const before: TabSelection = {
      section: ctx.selectedSection, bar: ctx.selectedBar, column: ctx.selectedColumn,
      string: ctx.stringIndex, loop: ctx.loopBars ? ctx.loop : undefined,
    };
    const edited = await ctx.commitTab(edit);
    if (!edited) return;
    const { step } = edited.history;
    if (edited.changed) {
      for (const key of ctx.selectionHistory.current.keys()) {
        if (key >= step || key <= step - 50) ctx.selectionHistory.current.delete(key);
      }
    }
    if (nextSelection) {
      const after = nextSelection(edited.score, before);
      if (edited.changed) ctx.selectionHistory.current.set(step, { before, after });
      applySelection(after);
    }
    return edited.score;
  };
  const queueGridEdit = (edit: TabEdit) => {
    const write = (ctx.gridWrites.current ?? Promise.resolve()).then(async () => {
      if (ctx.mountedRef.current) await editTab(edit);
    }).finally(() => {
      if (ctx.gridWrites.current === write) ctx.gridWrites.current = undefined;
    });
    ctx.gridWrites.current = write;
  };
  const typeFret = (key: string) => {
    const { nextRecent, edit } = resolveTypedFretInput({
      key, nowMs: performance.now(), gridCell: ctx.gridCell, section: ctx.selectedSection,
      bar: ctx.selectedBar, column: ctx.selectedColumn, stringIndex: ctx.stringIndex,
      previous: ctx.recentDigit.current, armed: ctx.armedConnectionRef.current,
    });
    ctx.recentDigit.current = nextRecent;
    updateArmedConnection(undefined);
    queueGridEdit(edit);
  };
  const armConnection = (key: string, link: 1 | 2 | 3) => {
    const armed = resolveArmedConnection({
      key, link, gridCell: ctx.gridCell, previous: ctx.recentDigit.current, savedFret: ctx.note?.Fret,
    });
    if (!armed) return;
    updateArmedConnection(armed);
    ctx.recentDigit.current = undefined;
  };
  return { resetGridInput, focusGridCell, editTab, queueGridEdit, typeFret, armConnection, applySelection };
}

function buildBlockActions(
  ctx: TabEditorActionContext,
  core: ReturnType<typeof buildCoreTabGridActions>,
) {
  const pickBlockEdge = (edge: "first" | "last") => {
    if (ctx.selectedBar < 0 || ctx.busy || ctx.sourceBlock) return;
    ctx.setBlockHint("");
    ctx.setBlockPicks((prev) => (edge === "first"
      ? { first: ctx.selectedBar, ...(prev?.last !== undefined && { last: prev.last }) }
      : { first: prev?.first ?? ctx.selectedBar, last: ctx.selectedBar }));
  };
  const copyBlock = () => {
    if (!ctx.track || !ctx.blockRange || ctx.busy) return;
    ctx.setCopiedBlock({ track: ctx.track, range: ctx.blockRange });
    ctx.setBlockHint("");
  };
  const insertBlock = async () => {
    if (!ctx.sourceBlock || ctx.busy || ctx.selectedBar < 0 || ctx.gridWrites.current || ctx.blockInsertBusy.current) return;
    ctx.blockInsertBusy.current = true;
    const [startBar, endBar] = ctx.sourceBlock.range;
    const afterBar = ctx.selectedBar;
    const size = endBar - startBar + 1;
    const remapped = ctx.loopBars && remapTabLoopForInsertion(ctx.loopBars, afterBar, size);
    try {
      const saved = await core.editTab({ kind: "duplicateBarBlock", section: ctx.selectedSection, startBar, endBar, afterBar },
        (result, before) => ({
          ...before, bar: afterBar + 1, column: 0,
          loop: remapped ? { section: ctx.selectedSection, count: result.TabSections[ctx.selectedSection].Bars.length, bars: remapped } : undefined,
        }));
      if (!saved || !ctx.mountedRef.current) return;
      ctx.setBlockOpen(false);
      ctx.message(`已插入 ${size} 个小节，可一次撤销。${ctx.loopBars && !remapped ? "插入点切开了试听循环，请重选 A–B。" : ""}${ctx.hasBacking ? "伴奏文件未变，请重新核对同步。" : ""}`);
      core.focusGridCell(0);
    } finally { ctx.blockInsertBusy.current = false; }
  };
  return { pickBlockEdge, copyBlock, insertBlock };
}

function buildBarAndBlockActions(
  ctx: TabEditorActionContext,
  core: ReturnType<typeof buildCoreTabGridActions>,
) {
  const remapLoop = (at: number, insert: boolean) =>
    remapLoopAfterSingleBarEdit(ctx.loopBars, ctx.selectedSection, ctx.barCount, at, insert);
  const shiftSlot = (insert: boolean) => {
    if (!ctx.measure || ctx.busy) return;
    void core.editTab({ kind: "shiftSlot", section: ctx.selectedSection, bar: ctx.selectedBar, column: ctx.selectedColumn, insert },
      (saved, before) => ({ ...before, loop: before.loop && { ...before.loop, count: saved.TabSections[before.section].Bars.length } }));
  };
  const copyBar = () => {
    if (ctx.busy || !ctx.measure) return;
    ctx.setCopiedBar({ source: { ...ctx.measure, ColumnCount: ctx.columns }, number: ctx.selectedBar + 1 });
    core.focusGridCell(ctx.selectedColumn);
  };
  const pasteBar = async () => {
    if (ctx.busy || !ctx.measure || !ctx.copiedBar) return;
    if (await core.editTab({ kind: "pasteBar", section: ctx.selectedSection, bar: ctx.selectedBar, source: ctx.copiedBar.source },
      (_, before) => ({ ...before, column: 0 }))) core.focusGridCell(0);
  };
  const duplicateBar = async () => {
    if (ctx.busy || !ctx.measure) return;
    if (await core.editTab({ kind: "duplicateBar", section: ctx.selectedSection, bar: ctx.selectedBar },
      (_, before) => ({ ...before, bar: ctx.selectedBar + 1, column: 0, loop: remapLoop(ctx.selectedBar + 1, true) }))) core.focusGridCell(0);
  };
  const insertBar = async () => {
    if (ctx.busy) return;
    await core.editTab({ kind: "insertBar", section: ctx.selectedSection, afterBar: ctx.selectedBar },
      (_, before) => ({ ...before, bar: ctx.selectedBar + 1, column: 0, loop: remapLoop(ctx.selectedBar + 1, true) }));
  };
  const removeBar = async () => {
    if (ctx.busy || ctx.barCount <= 1) return;
    await core.editTab({ kind: "removeBar", section: ctx.selectedSection, bar: ctx.selectedBar },
      (saved, before) => ({ ...before, bar: Math.min(ctx.selectedBar, saved.TabSections[ctx.selectedSection].Bars.length - 1),
        column: 0, loop: remapLoop(ctx.selectedBar, false) }));
  };
  return { remapLoop, shiftSlot, ...buildBlockActions(ctx, core), copyBar, pasteBar, duplicateBar, insertBar, removeBar };
}

function buildNoteAndIoActions(
  ctx: TabEditorActionContext,
  core: ReturnType<typeof buildCoreTabGridActions>,
) {
  const changeHistory = async (action: HistoryDirection) => {
    if (ctx.pending || ctx.gridWrites.current || !(action === "undo" ? ctx.history.canUndo : ctx.history.canRedo)) return;
    const gridHadFocus = ctx.gridScroller.current?.contains(document.activeElement);
    if (!(await ctx.stopPreviewIfRunning())) return;
    const edited = await ctx.moveHistory(action);
    if (!edited) return;
    const step = edited.history.step + (action === "undo" ? 1 : 0);
    const selection = ctx.selectionHistory.current.get(step)?.[action === "undo" ? "before" : "after"];
    if (selection) {
      core.applySelection(selection);
      if (gridHadFocus) core.focusGridCell(selection.column, selection.string);
    } else core.resetGridInput();
  };
  const importFragment = async () => {
    if (!ctx.fragment || ctx.fragmentBusy || ctx.busy) return;
    ctx.setFragmentBusy(true);
    try {
      if (ctx.fragment.size > 16 * 1024 * 1024) throw Error("六线谱片段不能超过 16 MiB。");
      const text = await ctx.fragment.text();
      if (!ctx.mountedRef.current) return;
      if (await core.editTab({ kind: "importFragment", section: ctx.selectedSection, text })) {
        ctx.setFragment(undefined); ctx.setBar(0); ctx.setColumn(0); ctx.setString(0);
      }
    } catch (error) { ctx.message(String(error), true); }
    finally { ctx.setFragmentBusy(false); }
  };
  const exportFragment = async (midi = false) => {
    if (!ctx.track || ctx.fragmentBusy || ctx.busy) return;
    ctx.setFragmentBusy(true);
    try {
      const fragmentTitle = ctx.title.trim() || tabTitle(ctx.track);
      const name = fragmentTitle.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/, "");
      const bytes = midi
        ? exportTabMidi(fragmentTitle, ctx.effectiveBpm, ctx.track.TimeSignature || "4/4", ctx.previewTone,
            await ctx.loadMidiSteps(ctx.selectedSection), ctx.track.Bars)
        : new TextEncoder().encode(JSON.stringify({ ...ctx.track, Title: fragmentTitle, CapoFretOverride: ctx.track.CapoFretOverride ?? null }, null, 2));
      if (!ctx.mountedRef.current) return;
      const path = await save({
        defaultPath: `${name || "六线谱片段"}.${midi ? "mid" : "xianputab.json"}`,
        filters: [{ name: midi ? "标准 MIDI" : "六线谱片段", extensions: [midi ? "mid" : "json"] }],
      });
      if (!path || !ctx.mountedRef.current) return;
      await writeFile(path, bytes);
      ctx.message(midi ? "已导出当前谱段 MIDI。" : "已导出六线谱片段。");
    } catch (error) { ctx.message(String(error), true); }
    finally { ctx.setFragmentBusy(false); }
  };
  const moveFret = async (delta: number) => {
    const targetString = ctx.stringIndex + delta;
    if (ctx.busy || !ctx.note || targetString < 0 || targetString > 5) return;
    const edited = await core.editTab({
      kind: "moveFret", section: ctx.selectedSection, bar: ctx.selectedBar, column: ctx.selectedColumn,
      stringIndex: ctx.stringIndex, targetString,
    });
    if (!edited) return;
    ctx.setString(targetString);
    requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(`#tab-editor [data-cell="${targetString}-${ctx.selectedColumn}"]`)?.focus());
  };
  return { changeHistory, importFragment, exportFragment, moveFret };
}

export function buildTabEditorActions(ctx: TabEditorActionContext) {
  const core = buildCoreTabGridActions(ctx);
  const bars = buildBarAndBlockActions(ctx, core);
  const io = buildNoteAndIoActions(ctx, core);
  const setNote = (value: string) => {
    if (ctx.measure) void core.editTab({
      kind: "setFret", section: ctx.selectedSection, bar: ctx.selectedBar, column: ctx.selectedColumn,
      stringIndex: ctx.stringIndex, fret: value,
    });
  };
  const applyBarPattern = async (pattern: BarPattern) => {
    if (ctx.busy || !ctx.measure) return;
    if (await core.editTab({ kind: "applyBarPattern", section: ctx.selectedSection, bar: ctx.selectedBar, pattern })) {
      ctx.setPendingPattern(undefined);
      ctx.setColumn(0);
    }
  };
  const setCellArticulation = (change: { technique: number } | { link: number }) => {
    if (!ctx.note || ctx.busy) return;
    void core.editTab({ kind: "setArticulation", section: ctx.selectedSection, bar: ctx.selectedBar, column: ctx.selectedColumn, stringIndex: ctx.stringIndex, ...change });
  };
  const setCellRhythm = (change: { duration: number } | { strum: number } | { tuplet: number }) => {
    if (ctx.busy) return;
    const nextExpression = "duration" in change ? undefined : { ...tabColumnExpression(ctx.rhythm), ...change };
    void core.editTab({
      kind: "setRhythm", section: ctx.selectedSection, bar: ctx.selectedBar, column: ctx.selectedColumn,
      duration: "duration" in change ? change.duration : tabDuration(ctx.rhythm),
      dotted: !!ctx.rhythm?.Dotted, rest: !!ctx.rhythm?.IsRest, expression: nextExpression,
    });
  };
  const moveGridCell = (key: string, backwards: boolean) => {
    if (!ctx.track) return false;
    const next = computeNextGridCell({
      key, backwards, track: ctx.track, selectedBar: ctx.selectedBar,
      selectedColumn: ctx.selectedColumn, columns: ctx.columns, stringIndex: ctx.stringIndex,
    });
    if (!next) return false;
    core.resetGridInput();
    ctx.setBar(next.bar);
    ctx.setColumn(next.column);
    ctx.setString(next.stringIndex);
    if (document.activeElement !== ctx.staffPreview.current) core.focusGridCell(next.column, next.stringIndex);
    return true;
  };
  const markLoop = () => {
    if (!ctx.track || !ctx.measure || ctx.busy || ctx.previewing) return;
    ctx.setLoop(computeNextMarkLoop(ctx.loopBars, ctx.selectedSection, ctx.barCount, ctx.selectedBar));
  };
  const updateBarRepeat = (change: Partial<Pick<TabBarSettings, "repeatStart" | "repeatEnd" | "repeatCount" | "alternateEnding" | "preserveImportedEnding">>) => {
    if (!ctx.measure || ctx.busy) return;
    void core.editTab({ kind: "configureBar", section: ctx.selectedSection, bar: ctx.selectedBar, settings: { ...ctx.barSettingsOf(ctx.measure), ...change } });
  };
  return { ...core, ...bars, ...io, setNote, applyBarPattern, setCellArticulation, setCellRhythm, moveGridCell, markLoop, updateBarRepeat };
}
