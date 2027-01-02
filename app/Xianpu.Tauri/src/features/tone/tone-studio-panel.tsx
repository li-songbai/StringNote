import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { confirm } from "@tauri-apps/plugin-dialog";
import {
  deleteTonePreset,
  fetchToneCatalog,
  inspectSf2Asset,
  saveTonePreset,
  setToneCategoryDefault,
  setToneStudioAb,
  setToneStudioPaused,
  startToneStudioLoop,
  stopToneStudioLoop,
  toggleToneFavorite,
  updateToneStudioDsp,
  updateToneStudioStage1,
} from "@/api/tone-commands";
import type { AbMode, Sf2PresetInfo, StudioSessionKey, ToneCatalog, TonePresetSpec } from "@/api/tone-types";
import { clearGuitarSampleCache } from "@/guitar-sample-bank";
import { acquireAndroidAudio, releaseAndroidAudio } from "@/platform/android";
import {
  categoryLabel,
  clonePreset,
  isAudioSpecChanged,
  isPresetDirty,
  preparePresetForSave,
  rebindDraftForDeletedAsset,
  resolveActiveToneKey,
  resolveProgramAfterSf2Inspect,
} from "@/services/tone-service";
import { syncSharedToneCatalog } from "@/tone-catalog";
import { createToneStudioSession, type ToneStudioPlaybackState } from "@/services/tone-studio-session";
import { readPracticeVolume, type GuitarTone, type Message, type OpenScore } from "@/session";
import { ToneAssetManager } from "./tone-asset-manager";
import { ToneControls } from "./tone-controls";
import { TonePresetSidebar, type ToneFilterCategory } from "./tone-preset-sidebar";
import { TonePreviewBar, type PreviewTemplate } from "./tone-preview-bar";
import { TonePresetHeader, ToneStudioEmptyState, ToneStudioFooter, type ToneRightView } from "./tone-studio-chrome";
import { useToneIo } from "./use-tone-io";
import { buildToneStudioLoopRequest, useToneStudioScoreSync } from "./use-tone-studio-score-sync";

export interface ToneStudioPanelProps {
  current: OpenScore | null;
  initialCategory?: GuitarTone;
  onAppliedCategory?: (category: GuitarTone) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onBusyChange?: (busy: boolean) => void;
  message: Message;
}

export function ToneStudioPanel({
  current,
  initialCategory = "steel",
  onAppliedCategory,
  onDirtyChange,
  onBusyChange,
  message,
}: ToneStudioPanelProps) {
  const [catalog, setCatalog] = useState<ToneCatalog | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = useState<ToneFilterCategory>("all");
  const [rightView, setRightView] = useState<ToneRightView>("tune");
  const [selectedId, setSelectedId] = useState<string>("");
  const [baseline, setBaseline] = useState<TonePresetSpec | null>(null);
  const [draft, setDraft] = useState<TonePresetSpec | null>(null);
  const [sf2Programs, setSf2Programs] = useState<Sf2PresetInfo[]>([]);
  const [sf2ProgramsAssetId, setSf2ProgramsAssetId] = useState<string | null>(null);
  const [inspectingSf2, setInspectingSf2] = useState(false);
  const [busy, setBusy] = useState(false);
  const [playback, setPlayback] = useState<ToneStudioPlaybackState>({ playing: false, paused: false, loopLoading: false, lastError: null });
  const [abMode, setAbMode] = useState<AbMode>("draft_b");

  const draftRef = useRef<TonePresetSpec | null>(null);
  const unmountedRef = useRef(false);
  const inspectSeqRef = useRef(0);
  const sf2AssetIdRef = useRef<string | null>(null);
  sf2AssetIdRef.current = sf2ProgramsAssetId;
  draftRef.current = draft;

  const sessionRef = useRef<ReturnType<typeof createToneStudioSession> | null>(null);
  const buildReqRef = useRef<(tpl: PreviewTemplate, range: [number, number], a?: TonePresetSpec, b?: TonePresetSpec, sec?: number) => ReturnType<typeof buildToneStudioLoopRequest>>(() => null);

  const scoreSync = useToneStudioScoreSync({
    current,
    onScoreRestart: (nextTpl, nextRange, nextSec) => {
      sessionRef.current?.restartIfActive(() => buildReqRef.current(nextTpl, nextRange, undefined, undefined, nextSec));
    },
  });

  const liveRef = useRef({ message, initialCategory, current, scoreSync, abMode, baseline });
  liveRef.current = { message, initialCategory, current, scoreSync, abMode, baseline };

  const ensureSession = useCallback(() => {
    if (!sessionRef.current || sessionRef.current.isDisposed()) {
      sessionRef.current = createToneStudioSession({
        startLoop: async (req) => {
          await acquireAndroidAudio("tone-studio");
          try {
            const started = await startToneStudioLoop(req);
            if (!started) releaseAndroidAudio("tone-studio");
            return started;
          } catch (err) { releaseAndroidAudio("tone-studio"); throw err; }
        },
        updateDsp: updateToneStudioDsp,
        updateStage1: updateToneStudioStage1,
        setAb: setToneStudioAb,
        setPaused: setToneStudioPaused,
        stopLoop: async (s) => { releaseAndroidAudio("tone-studio"); await stopToneStudioLoop(s); },
        onStateChange: (next) => { if (!unmountedRef.current) setPlayback(next); },
        onError: (err) => { if (!unmountedRef.current) liveRef.current.message(String(err), true); },
      });
    }
    return sessionRef.current;
  }, []);

  const refreshCatalogOnly = useCallback(async (): Promise<ToneCatalog | null> => {
    try {
      const next = await fetchToneCatalog();
      syncSharedToneCatalog(next);
      if (!unmountedRef.current) { setCatalog(next); setLoadError(null); }
      return next;
    } catch (err) {
      if (!unmountedRef.current) setLoadError(String(err));
      liveRef.current.message(String(err), true);
      return null;
    }
  }, []);

  const buildLoopRequest = useCallback((tpl: PreviewTemplate, range: [number, number], a?: TonePresetSpec, b?: TonePresetSpec, secOverride?: number) => {
    const live = liveRef.current;
    if (readPracticeVolume("audition") === 0) {
      live.message("吉他当前已静音，请先调高混音台中的「吉他」音量后再试听。", true);
      return null;
    }
    return buildToneStudioLoopRequest({
      current: live.current, hasScoreTab: live.scoreSync.hasScoreTab,
      sectionIndex: secOverride ?? live.scoreSync.activeSectionIndex,
      template: tpl, loopRange: range, baseline: a ?? live.baseline, draft: b ?? draftRef.current, abMode: live.abMode,
    });
  }, []);
  buildReqRef.current = buildLoopRequest;

  const activatePreset = useCallback((preset: TonePresetSpec, syncPreview: boolean, resetView = false) => {
    const session = ensureSession();
    setSelectedId(preset.id);
    const baseCopy = clonePreset(preset), draftCopy = clonePreset(preset);
    liveRef.current.baseline = baseCopy; setBaseline(baseCopy);
    draftRef.current = draftCopy; setDraft(draftCopy);
    inspectSeqRef.current += 1; setInspectingSf2(false); setSf2Programs([]); setSf2ProgramsAssetId(null);
    if (resetView) setRightView("tune");
    session.switchPreset(preset, syncPreview, (a, b) =>
      buildLoopRequest(liveRef.current.scoreSync.template, liveRef.current.scoreSync.loopRange, a, b),
    );
  }, [buildLoopRequest, ensureSession]);

  const loadCatalogAndSelect = useCallback(async (preferId?: string, syncPreview = false, fallbackCategory?: string) => {
    sessionRef.current?.cancelPendingStage1();
    const next = await refreshCatalogOnly();
    if (!next || unmountedRef.current) return;
    const targetId = preferId ?? resolveActiveToneKey(fallbackCategory ?? liveRef.current.initialCategory, next);
    const found = next.presets.find((p) => p.id === targetId) ?? next.presets[0];
    if (found) activatePreset(found, syncPreview);
  }, [activatePreset, refreshCatalogOnly]);

  useEffect(() => {
    unmountedRef.current = false;
    let cancelled = false;
    ensureSession();
    void loadCatalogAndSelect(undefined, false);
    let stopListen: (() => void) | undefined;
    void listen<StudioSessionKey | null>("stringnote-tone-studio-stopped", ({ payload }) => {
      if (!cancelled) { releaseAndroidAudio("tone-studio"); sessionRef.current?.handleHostStopped(payload); }
    }).then((un) => { if (cancelled) un(); else stopListen = un; }).catch(() => undefined);
    return () => {
      cancelled = true; unmountedRef.current = true; stopListen?.();
      sessionRef.current?.dispose(); sessionRef.current = null; releaseAndroidAudio("tone-studio");
    };
  }, [ensureSession, loadCatalogAndSelect]);

  const dirty = Boolean(baseline && draft && isPresetDirty(baseline, draft));
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => { onBusyChange?.(busy); }, [busy, onBusyChange]);
  useEffect(() => () => { onDirtyChange?.(false); onBusyChange?.(false); }, [onDirtyChange, onBusyChange]);

  const visiblePresets = useMemo(
    () => (catalog ? catalog.presets.filter((p) => (filter === "all" ? true : filter === "fav" ? p.favorite : p.category === filter)) : []),
    [catalog, filter],
  );

  const handleDraftChange = useCallback((next: TonePresetSpec) => {
    const prev = draftRef.current;
    draftRef.current = next; setDraft(next);
    if (liveRef.current.abMode !== "draft_b" && prev && isAudioSpecChanged(prev, next)) {
      liveRef.current.abMode = "draft_b"; setAbMode("draft_b"); sessionRef.current?.setAb("draft_b");
    }
    sessionRef.current?.onDraftChanged(prev, next);
  }, []);

  const rebindBaselineForDeletedAsset = useCallback((assetId: string) => {
    setBaseline((prev) => { if (!prev) return prev; const next = rebindDraftForDeletedAsset(prev, assetId); liveRef.current.baseline = next; return next; });
    if (sf2AssetIdRef.current === assetId) { setSf2Programs([]); setSf2ProgramsAssetId(null); }
  }, []);

  const inspectSourceSf2 = useCallback((assetId: string, autoAlign = false) => {
    const seq = ++inspectSeqRef.current;
    setInspectingSf2(true);
    void inspectSf2Asset(assetId).then((programs) => {
      if (unmountedRef.current || inspectSeqRef.current !== seq) return;
      setSf2Programs(programs); setSf2ProgramsAssetId(assetId);
      const cur = draftRef.current;
      if (autoAlign && cur && cur.source.assetId === assetId) {
        const aligned = resolveProgramAfterSf2Inspect(cur, programs);
        if (aligned) handleDraftChange({ ...cur, source: { ...cur.source, ...aligned } });
      }
    }).catch((err) => { if (!unmountedRef.current && inspectSeqRef.current === seq) liveRef.current.message(String(err), true); })
      .finally(() => { if (!unmountedRef.current && inspectSeqRef.current === seq) setInspectingSf2(false); });
  }, [handleDraftChange]);

  const io = useToneIo({
    draftRef, setBusy, setSf2Programs: (p, id) => { setSf2Programs(p); setSf2ProgramsAssetId(id); },
    handleDraftChange, rebindBaselineForDeletedAsset, refreshCatalogOnly, loadCatalogAndSelect, message,
  });

  const runBusy = async (task: () => Promise<void>) => {
    setBusy(true);
    try { await task(); } catch (err) { if (!unmountedRef.current) message(String(err), true); }
    finally { if (!unmountedRef.current) setBusy(false); }
  };

  const saveAndApply = (asNew: boolean) => runBusy(async () => {
    const cur = draftRef.current; if (!cur) return;
    const saved = await saveTonePreset(preparePresetForSave(cur, asNew, liveRef.current.baseline?.name));
    await setToneCategoryDefault(saved.category, saved.id);
    clearGuitarSampleCache(); await loadCatalogAndSelect(saved.id, true);
    onAppliedCategory?.(saved.id);
    message(`已保存并应用「${saved.name}」为${categoryLabel(saved.category)}默认音色。`);
  });

  const applyDefault = () => {
    const cur = draftRef.current; if (!cur) return;
    if (catalog?.readOnly) { onAppliedCategory?.(cur.id); message(`当前为只读曲库，已仅在本次会话应用「${cur.name}」。`); return; }
    void runBusy(async () => {
      await setToneCategoryDefault(cur.category, cur.id);
      clearGuitarSampleCache(); await refreshCatalogOnly();
      onAppliedCategory?.(cur.id);
      message(`已应用「${cur.name}」并设为${categoryLabel(cur.category)}默认音色。`);
    });
  };

  const handleToggleFavorite = () => {
    const cur = draftRef.current; if (!cur || busy || catalog?.readOnly) return;
    const targetId = cur.id, nextFav = !cur.favorite;
    void runBusy(async () => {
      await toggleToneFavorite(targetId, nextFav);
      if (unmountedRef.current) return;
      if (draftRef.current?.id === targetId) draftRef.current = { ...draftRef.current, favorite: nextFav };
      if (liveRef.current.baseline?.id === targetId) liveRef.current.baseline = { ...liveRef.current.baseline, favorite: nextFav };
      setDraft((p) => (p?.id === targetId ? { ...p, favorite: nextFav } : p));
      setBaseline((p) => (p?.id === targetId ? { ...p, favorite: nextFav } : p));
      await refreshCatalogOnly();
    });
  };

  const handleDelete = async () => {
    const cur = draftRef.current; if (!cur || cur.builtin || busy || catalog?.readOnly) return;
    const ok = await confirm(`确定删除自定义音色「${cur.name}」吗？该操作无法撤销。`, { title: "删除自定义音色", kind: "warning" });
    if (!ok || unmountedRef.current) return;
    await runBusy(async () => {
      await deleteTonePreset(cur.id); clearGuitarSampleCache();
      await loadCatalogAndSelect(undefined, true, cur.category);
      if (!unmountedRef.current && liveRef.current.initialCategory === cur.id && draftRef.current) onAppliedCategory?.(draftRef.current.id);
      if (!unmountedRef.current) message("已删除自定义音色。");
    });
  };

  if (!catalog || !draft || !baseline) {
    return <ToneStudioEmptyState error={loadError} onRetry={() => void loadCatalogAndSelect(undefined, false)} />;
  }
  const { tabSections, activeSectionIndex, setSectionIndex, scoreBarCount, hasScoreTab, template, setTemplate, loopRange, setLoopRange } = scoreSync;
  const startCurrent = () => { const req = buildLoopRequest(template, loopRange); if (req) void ensureSession().startLoop(req); };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain p-3.5">
      <input ref={io.fileInputRef} type="file" hidden onChange={(e) => void io.handleFileUpload(e.target.files?.[0])} />
      {catalog.readOnly && (
        <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-800 dark:text-amber-200">
          当前曲库为只读副本：支持实时调音试听与本次会话临时应用，无法保存预设或导入外挂资产。
        </div>
      )}
      <TonePresetSidebar
        filter={filter} onFilterChange={setFilter} presets={visiblePresets}
        selectedId={selectedId} categoryDefaults={catalog.categoryDefaults} onSelect={(p) => activatePreset(p, true, true)}
      />
      <section className="grid content-start gap-3">
        <TonePresetHeader
          draft={draft} readOnly={catalog.readOnly} busy={busy} rightView={rightView} assetCount={catalog.assets.length}
          onNameChange={(name) => handleDraftChange({ ...draft, name })}
          onToggleFavorite={handleToggleFavorite} onRightViewChange={setRightView}
        />
        <TonePreviewBar
          hasScoreTab={hasScoreTab} tabSections={tabSections} sectionIndex={activeSectionIndex} onSectionChange={setSectionIndex}
          scoreBarCount={scoreBarCount} loopStartBar={loopRange[0]} loopEndBar={loopRange[1]} isDirty={dirty}
          onLoopRangeChange={(s, e) => { const next: [number, number] = [s, e]; setLoopRange(next); if (template === "score") sessionRef.current?.restartIfActive(() => buildLoopRequest("score", next)); }}
          template={template} onTemplateChange={(tpl) => { setTemplate(tpl); sessionRef.current?.restartIfActive(() => buildLoopRequest(tpl, loopRange)); }}
          abMode={abMode} onAbModeChange={(next) => { liveRef.current.abMode = next; setAbMode(next); sessionRef.current?.setAb(next, () => buildLoopRequest(template, loopRange)); }}
          playing={playback.playing} paused={playback.paused} loading={playback.loopLoading} error={playback.lastError}
          onPlayToggle={() => { if (!playback.playing) startCurrent(); else sessionRef.current?.togglePause(() => buildLoopRequest(template, loopRange)); }}
          onRetry={startCurrent} onStop={() => sessionRef.current?.stop()}
        />
        {rightView === "tune" ? (
          <ToneControls
            draft={draft} assets={catalog.assets} builtinIrs={catalog.builtinIrs} sf2Programs={sf2Programs}
            sf2ProgramsAssetId={sf2ProgramsAssetId} inspectingSf2={inspectingSf2} readOnly={catalog.readOnly}
            onChange={handleDraftChange} onInspectSourceSf2={inspectSourceSf2}
            onImportIr={() => void io.runImport("ir")} onImportNam={() => void io.runImport("nam")} onImportSf2={() => void io.runImport("sf2")}
          />
        ) : (
          <ToneAssetManager
            assets={catalog.assets} activePreset={draft} isDirty={dirty} readOnly={catalog.readOnly} busy={busy}
            onImportSf2={() => void io.runImport("sf2")} onImportIr={() => void io.runImport("ir")}
            onImportNam={() => void io.runImport("nam")} onImportPack={() => void io.runImport("pack")}
            onExportRecipe={() => void io.handleExportRecipe()} onExportPack={(inc) => void io.handleExportPack(inc)}
            onDeleteAsset={(id) => void io.handleDeleteAsset(id)}
          />
        )}
        <ToneStudioFooter
          draft={draft} dirty={dirty} busy={busy} readOnly={catalog.readOnly}
          isCatDefault={catalog.categoryDefaults[draft.category] === draft.id}
          isActiveTone={resolveActiveToneKey(initialCategory, catalog) === draft.id}
          onReset={() => handleDraftChange(clonePreset(baseline))} onDelete={() => void handleDelete()}
          onSaveAsNew={() => void saveAndApply(true)}
          onSaveAndApply={() => void saveAndApply(draft.builtin || draft.id.startsWith("usr-slot-"))}
          onApplyDefault={applyDefault}
        />
      </section>
    </div>
  );
}
