import { Suspense, lazy, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Mic, QrCode, Sparkles } from "lucide-react";
import { StudioDialog, type DialogFeedback } from "@/components/studio-dialog";
import type { FretboardSoloContext } from "@/components/theory-studio";
import { selectedVoicing, type Voicings } from "@/chord-diagram";
import type { CapoRecommendation } from "@/harmony";
import { invokeBinary } from "@/platform/binary-ipc";
import type { Score } from "@/score";
import { useSession, type GuitarTone, type Message, type OpenScore, type ScoreState } from "@/session";
import type { OverlayDrawer, ScoreRevision, StudioMode } from "@/api/studio-types";

const AiImport = lazy(() => import("@/components/ai-import").then((m) => ({ default: m.AiImport })));
const HarmonyAssistant = lazy(() => import("@/components/harmony-assistant").then((m) => ({ default: m.HarmonyAssistant })));
const SharePanel = lazy(() => import("@/components/share-panel").then((m) => ({ default: m.SharePanel })));
const Tuner = lazy(() => import("@/components/tuner").then((m) => ({ default: m.Tuner })));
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
  perform,
  mutate,
  open,
  refreshLibrary,
  onImportFile,
  onExportScore,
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
  perform: <T>(action: () => Promise<T>) => Promise<T | undefined>;
  mutate: (
    command: string,
    args: Record<string, unknown>,
    feedback: string | ((edited: ScoreState) => string),
    expected?: ScoreRevision,
  ) => Promise<Score | undefined>;
  open: (opened: OpenScore) => void;
  refreshLibrary: () => void;
  onImportFile: (file: File) => void;
  onExportScore: () => void;
  message: Message;
}) {
  return (
    <StudioDialog
      key={drawer}
      label={{
        tuner: "吉他调音器",
        share: "分享与导入曲谱",
        harmony: `选调与和声 · ${current?.score.Title || "当前曲谱"}`,
        ai: "AI 识谱与编排",
        settings: "设置",
      }[drawer]}
      icon={{
        tuner: Mic,
        share: QrCode,
        harmony: Sparkles,
        ai: Sparkles,
        settings: undefined,
      }[drawer]}
      size={drawer === "settings" ? undefined : drawer === "ai" ? "score" : "tool"}
      layout={drawer === "settings" ? "scroll" : "fixed"}
      editor={{
        busy: busy || drawerBusy,
        feedback: drawer === "settings" || drawer === "ai" || drawer === "harmony" ? status : undefined,
      }}
      appearance={drawer === "settings" ? "settings" : undefined}
      className={drawer === "tuner" ? "android-tuner-dialog" : ["ai", "share", "harmony"].includes(drawer) ? "android-tool-dialog" : undefined}
      description={{
        tuner: mobileTask ? undefined : "选择调弦方式，自动识弦或点击单弦锁定并试听基准音。",
        share: mobileTask ? undefined : "通过口令、二维码、曲谱文件或局域网与好友互传曲谱。",
        harmony: "比较变调夹位置和横按次数，查看各段和弦的调内功能与借用关系。",
        ai: "① 选模式并复制提示词 → ② 发给外部 AI → ③ 粘贴谱面 JSON，预检后再确认导入。",
        settings: "管理曲库、备份、声音和窗口偏好。",
      }[drawer]}
      close={() => { if (!busy && !drawerBusy) { setDrawerBusy(false); setDrawer("none"); } }}
    >
      {drawer === "tuner" && (
        <Suspense fallback={lazyFallback}>
          <Tuner compactAndroid={mobileTask} onClose={() => { if (!busy) setDrawer("none"); }} />
        </Suspense>
      )}
      {drawer === "settings" && settingsContent}
      {drawer === "share" && (
        <Suspense fallback={lazyFallback}>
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
            onImport={async (incoming) => !!await perform(async () => {
              const bytes = new TextEncoder().encode(JSON.stringify(incoming));
              open(await invokeBinary<OpenScore>("import_score", bytes));
              if (androidPractice) switchMode("compose");
              refreshLibrary();
              message(`已从分享导入《${incoming.Title || "未命名歌曲"}》。`);
              return true;
            })}
          />
        </Suspense>
      )}
      {drawer === "harmony" && current && (
        <Suspense fallback={lazyFallback}>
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
            onAudition={mode === "compose" ? (names, capo) => void perform(async () => {
              const candidates = await invoke<Voicings>("score_chord_voicings", { names: [...new Set(names)] });
              const frets = names.flatMap((name) => {
                const shape = selectedVoicing(candidates[name]);
                return shape ? [shape.frets] : [];
              });
              if (!frets.length) { message("没有可试听的和弦指法。", true); return; }
              if (frets.length === 1) await invoke("audition_score_chord", { frets: frets[0], capo, tone: composeTone });
              else await invoke("audition_score_progression", { frets, capo, tone: composeTone, bpm: current.score.Bpm || 92 });
            }) : undefined}
            onApplyCapo={(rec: CapoRecommendation) => {
              void perform(async () => {
                const selected = useSession.getState().current;
                if (!selected) return;
                const detailed = await invoke<ScoreState>("apply_capo_recommendation", {
                  id: selected.id, revision: selected.revision, toKey: rec.playKey, capo: rec.capo,
                });
                useSession.getState().acceptEdit(selected.id, detailed);
                refreshLibrary();
                message(`已切换为 ${rec.playKey} 调指法 · 变调夹 ${rec.capo} 品（可撤销）。`);
              });
            }}
          />
        </Suspense>
      )}
      {drawer === "ai" && (
        <Suspense fallback={lazyFallback}>
          <AiImport
            key={JSON.stringify([arrangeCurrentSong, fretboardSolo])}
            arrangeCurrentSong={arrangeCurrentSong}
            initialArrangement={fretboardSolo}
            busy={busy}
            onBusyChange={setDrawerBusy}
            scoreId={current?.id}
            revision={current?.revision}
            currentTitle={current?.score.Title}
            close={() => { if (!busy && !drawerBusy) setDrawer("none"); }}
            message={message}
            importScore={async (incoming, target, preserveIntro, summary) => {
              if (target) {
                const edited = await mutate("append_ai_score", { incoming, preserveIntro }, `已追加谱面，可撤销。 ${summary}`, target);
                if (edited) {
                  if (mode === "compose" && incoming.TabSections.length) {
                    setRevealTab(edited.TabSections.length - incoming.TabSections.length);
                  }
                  setDrawer("none");
                }
                return !!edited;
              } else {
                return !!await perform(async () => {
                  const bytes = new TextEncoder().encode(JSON.stringify(incoming));
                  open(await invokeBinary<OpenScore>("import_score", bytes));
                  refreshLibrary();
                  setDrawer("none");
                  message(`已导入 AI 识谱结果，并存入曲库。 ${summary}`);
                  return true;
                });
              }
            }}
          />
        </Suspense>
      )}
    </StudioDialog>
  );
}
