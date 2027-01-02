import type { MutateScore } from "@/services/score-edits";
import { createLatestQuery } from "@/services/concurrency";
import { classifyIoError } from "@/services/io-errors";
import type { ImportPipelineOutcome } from "@/services/score-import";
import { useMemo, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { LazyModuleBoundary, lazyWithRetry } from "@/components/lazy-module-boundary";
import { StudioInspector, type DialogFeedback } from "@/components/studio-dialog";
import type { FretboardSoloContext } from "@/components/theory-studio";
import { selectedVoicing, type Voicings } from "@/chord-diagram";
import type { CapoRecommendation } from "@/harmony";
import type { Score } from "@/score";
import { useSession, type GuitarTone, type Message, type OpenScore } from "@/session";
import type { OverlayDrawer, StudioMode } from "@/api/studio-types";

const AiImport = lazyWithRetry(() => import("@/components/ai-import").then((m) => ({ default: m.AiImport })));
const HarmonyAssistant = lazyWithRetry(() => import("@/components/harmony-assistant").then((m) => ({ default: m.HarmonyAssistant })));
const SharePanel = lazyWithRetry(() => import("@/components/share-panel").then((m) => ({ default: m.SharePanel })));
const ToneStudioPanel = lazyWithRetry(() => import("@/features/tone").then((m) => ({ default: m.ToneStudioPanel })));
const Tuner = lazyWithRetry(() => import("@/components/tuner").then((m) => ({ default: m.Tuner })));
const lazyFallback = <div className="flex items-center justify-center p-8 text-xs text-muted-foreground">正在加载模块…</div>;

export function StudioDrawerDialog({
  drawer,
  mode,
  mobileTask,
  androidPractice,
  current,
  busy,
  drawerBusy,
  status,
  composeTone,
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
  onAppliedToneCategory,
  message,
}: {
  drawer: Exclude<OverlayDrawer, "none">;
  mode: StudioMode;
  mobileTask: boolean;
  androidPractice: boolean;
  current: OpenScore | null;
  busy: boolean;
  drawerBusy: boolean;
  status: DialogFeedback;
  composeTone: GuitarTone;
  shareInitialTab: "export" | "import" | "lan";
  arrangeCurrentSong: boolean;
  fretboardSolo?: FretboardSoloContext;
  settingsContent: ReactNode;
  setDrawer: (drawer: OverlayDrawer) => void;
  setDrawerBusy: (busy: boolean) => void;
  setInspectChord: (chord: string) => void;
  setRevealTab: (section: number) => void;
  switchMode: (next: StudioMode) => void;
  mutate: MutateScore;
  flushLyricDraft: () => Promise<boolean>;
  importScoreObject: (score: Score, options: {
    successMessage: string;
    onCommitted?: (opened: OpenScore) => void;
    onSavedNotActivated?: () => void;
    inlineErrors?: boolean;
  }) => Promise<ImportPipelineOutcome>;
  refreshLibrary: () => void;
  onImportFile: (file: File) => void;
  onExportScore: () => void;
  onAppliedToneCategory?: (category: GuitarTone) => void;
  message: Message;
}) {
  const [aiDirty, setAiDirty] = useState(false);
  const [toneDirty, setToneDirty] = useState(false);
  const harmonyAuditionQuery = useMemo(() => createLatestQuery<Voicings>(), []);
  if (drawer === "settings") return null;
  void settingsContent;
  return (
    <StudioInspector
      key={drawer}
      label={{
        tuner: "吉他调音器",
        tone: "音色中心与实时调音台",
        share: "分享与导入曲谱",
        harmony: `选调与和声 · ${current?.score.Title || "当前曲谱"}`,
        ai: "AI 识谱与编排",
      }[drawer]}
      mobile={mobileTask}
      wide={drawer === "ai" || drawer === "harmony" || drawer === "tone"}
      busy={busy || drawerBusy}
      dirty={(drawer === "ai" && aiDirty) || (drawer === "tone" && toneDirty)}
      dirtyPrompt={drawer === "tone"
        ? "音色中心还有未保存的调音修改，确定放弃并关闭吗？"
        : "AI 导入框里还有未导入的内容，确定放弃并关闭吗？"}
      feedback={drawer === "ai" || drawer === "harmony" || drawer === "tone" ? status : undefined}
      mobileClassName={drawer === "tuner" ? "android-tuner-dialog" : "android-tool-dialog"}
      close={() => { if (!busy && !drawerBusy) { setAiDirty(false); setToneDirty(false); setDrawerBusy(false); setDrawer("none"); } }}
    >
      {drawer === "tone" && (
        <LazyModuleBoundary label="音色中心" fallback={lazyFallback}>
          <ToneStudioPanel
            current={current}
            initialCategory={composeTone}
            onAppliedCategory={onAppliedToneCategory}
            onDirtyChange={setToneDirty}
            onBusyChange={setDrawerBusy}
            message={message}
          />
        </LazyModuleBoundary>
      )}
      {drawer === "tuner" && (
        <LazyModuleBoundary label="吉他调音器" fallback={lazyFallback}>
          <Tuner compactAndroid={mobileTask} onClose={() => { if (!busy) setDrawer("none"); }} />
        </LazyModuleBoundary>
      )}
      {drawer === "share" && (
        <LazyModuleBoundary label="分享与导入" fallback={lazyFallback}>
          <SharePanel
            score={current?.score}
            initialTab={shareInitialTab}
            busy={busy}
            onBusyChange={setDrawerBusy}
            close={() => { if (!busy && !drawerBusy) setDrawer("none"); }}
            message={message}
            nearbyScore={current ? { id: current.id, revision: current.revision, hasBacking: !!current.backing } : undefined}
            onLanImported={refreshLibrary}
            onImportFile={onImportFile}
            onExportScore={onExportScore}
            onImport={(incoming) => importScoreObject(incoming, {
              successMessage: `已从分享导入《${incoming.Title || "未命名歌曲"}》。`,
              onCommitted: () => { if (androidPractice) switchMode("compose"); },
              inlineErrors: true,
            })}
          />
        </LazyModuleBoundary>
      )}
      {drawer === "harmony" && current && (
        <LazyModuleBoundary label="选调与和声" fallback={lazyFallback}>
          <HarmonyAssistant
            score={current.score}
            busy={busy}
            close={() => { if (!busy) setDrawer("none"); }}
            onInspectChord={(chordName) => {
              if (busy) return;
              setDrawer("none");
              setInspectChord(chordName);
              switchMode("theory");
            }}
            onAudition={mode === "compose" ? (names, capo) => {
              void harmonyAuditionQuery
                .run(() => invoke<Voicings>("score_chord_voicings", { names: [...new Set(names)] }))
                .then(async (result) => {
                  if (result.stale) return;
                  if (!result.ok) { message(String(result.error), true); return; }
                  const frets = names.flatMap((name) => {
                    const shape = selectedVoicing(result.value[name]);
                    return shape ? [shape.frets] : [];
                  });
                  if (!frets.length) { message("没有可试听的和弦指法。", true); return; }
                  try {
                    if (frets.length === 1) await invoke("audition_score_chord", { frets: frets[0], capo, tone: composeTone });
                    else await invoke("audition_score_progression", { frets, capo, tone: composeTone, bpm: current.score.Bpm || 80 });
                  } catch (error) {
                    message(String(error), true);
                  }
                });
            } : undefined}
            onApplyCapo={(rec: CapoRecommendation) => {
              void mutate("apply_capo_recommendation", { toKey: rec.playKey, capo: rec.capo },
                `已切换为 ${rec.playKey} 调指法 · 变调夹 ${rec.capo} 品（可撤销）。`, current);
            }}
          />
        </LazyModuleBoundary>
      )}
      {drawer === "ai" && (
        <LazyModuleBoundary label="AI 识谱与编排" fallback={lazyFallback}>
          <AiImport
            key={JSON.stringify([arrangeCurrentSong, fretboardSolo])}
            arrangeCurrentSong={arrangeCurrentSong}
            initialArrangement={fretboardSolo}
            busy={busy}
            onBusyChange={setDrawerBusy}
            onDirtyChange={setAiDirty}
            scoreId={current?.id}
            revision={current?.revision}
            currentTitle={current?.score.Title}
            close={() => { if (!busy && !drawerBusy) setDrawer("none"); }}
            message={message}
            importScore={async (incoming, target, preserveIntro, summary) => {
              if (target) {
                if (!(await flushLyricDraft())) {
                  return { ok: false, cancelled: true };
                }
                const latest = useSession.getState().current;
                if (!latest || latest.id !== target.id || latest.revision !== target.revision) {
                  return {
                    ok: false,
                    error: classifyIoError(new Error("曲谱版本已变更，未追加旧预检。请返回重新预检后再追加。")),
                  };
                }
                const edited = await mutate("append_ai_score", { incoming, preserveIntro }, `已追加谱面，可撤销。 ${summary}`, target);
                if (edited) {
                  if (mode === "compose" && incoming.TabSections.length) {
                    setRevealTab(edited.TabSections.length - incoming.TabSections.length);
                  }
                  setDrawer("none");
                  return { ok: true };
                }
                return { ok: false };
              }
              const outcome = await importScoreObject(incoming, {
                successMessage: `已导入 AI 识谱结果，并存入曲库。 ${summary}`,
                onCommitted: () => setDrawer("none"),
                onSavedNotActivated: () => setDrawer("none"),
                inlineErrors: true,
              });
              if (outcome.status === "activated" || outcome.status === "saved_not_activated") {
                return { ok: true };
              }
              if (outcome.status === "cancelled") {
                return { ok: false, cancelled: true };
              }
              return { ok: false, error: outcome.error };
            }}
          />
        </LazyModuleBoundary>
      )}
    </StudioInspector>
  );
}
