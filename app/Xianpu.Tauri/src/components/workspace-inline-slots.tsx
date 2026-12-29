import { invoke } from "@tauri-apps/api/core";
import type { RefObject } from "react";
import { toast } from "sonner";
import type { HistoryAction, ScoreState } from "@/api/score-types";
import type { StudioMode } from "@/api/studio-types";
import { STRUCTURAL_TAB_EDIT_KINDS } from "@/command-queue";
import { LazyModuleBoundary, lazyWithRetry } from "@/components/lazy-module-boundary";
import type { SettingsPanelProps } from "@/components/settings-panel";
import type { DialogFeedback } from "@/components/studio-dialog";
import type { useScoreMutations } from "@/hooks/use-score-mutations";
import { playAndroidTabPreview } from "@/platform/android";
import {
  readPracticeGain,
  useSession,
  type GuitarTone,
  type Message,
  type OpenScore,
} from "@/session";

const SettingsPanel = lazyWithRetry(() => import("@/components/settings-panel").then((m) => ({ default: m.SettingsPanel })));
const TabWorkbench = lazyWithRetry(() => import("@/components/tab-workbench").then((m) => ({ default: m.TabWorkbench })));
const lazyFallback = <div className="flex items-center justify-center p-8 text-xs text-muted-foreground">正在加载模块…</div>;

export function WorkspaceSettingsSlot(props: SettingsPanelProps) {
  return (
    <LazyModuleBoundary label="设置与备份" fallback={lazyFallback}>
      <SettingsPanel {...props} />
    </LazyModuleBoundary>
  );
}

export interface WorkspaceTabWorkbenchSlotProps {
  openedVersion: number;
  tabTarget: number;
  tabInitialBar: number;
  mobileTask: boolean;
  returnToPractice: boolean;
  composeTone: GuitarTone;
  onToneChange: (next: GuitarTone) => void;
  mode: StudioMode;
  status: DialogFeedback;
  current: OpenScore;
  busy: boolean;
  autoTabClick: boolean;
  editorGeneration: RefObject<number | undefined>;
  tabSyncHintShownRef: RefObject<boolean>;
  moveHistory: (action: HistoryAction) => Promise<ScoreState | undefined>;
  close: () => void;
  perform: <T>(action: () => Promise<T>, intent?: "reconcile-restore" | "stop-preview") => Promise<T | undefined>;
  mutateState: ReturnType<typeof useScoreMutations>["mutateState"];
  message: Message;
}

export function WorkspaceTabWorkbenchSlot({
  openedVersion, tabTarget, tabInitialBar, mobileTask, returnToPractice, composeTone,
  onToneChange, mode, status, current, busy, autoTabClick, editorGeneration,
  tabSyncHintShownRef, moveHistory, close, perform, mutateState, message,
}: WorkspaceTabWorkbenchSlotProps) {
  return (
    <LazyModuleBoundary label="六线谱编辑器" fallback={lazyFallback}>
      <TabWorkbench
        key={`${openedVersion}-${tabTarget}-${tabInitialBar}`}
        inline={!mobileTask}
        backLabel={returnToPractice ? "返回练琴" : "返回谱面"}
        initialSection={tabTarget}
        initialBar={tabInitialBar}
        initialTone={composeTone}
        onToneChange={onToneChange}
        hasBacking={!!current.backing}
        feedback={mode === "compose" ? status : undefined}
        history={current.history}
        moveHistory={moveHistory}
        score={current.score}
        busy={busy}
        message={message}
        close={close}
        loadMidiSteps={(section) => invoke("tab_midi_steps", { id: current.id, revision: current.revision, section })}
        startPreview={(options) => perform(async () => {
          editorGeneration.current = await playAndroidTabPreview("editor-tab", current.id, (generation) => invoke("start_tab_preview", {
            generation,
            request: {
              id: current.id, revision: current.revision, fromEditor: true, ...options,
              clickVolume: autoTabClick ? readPracticeGain("metronome") : null,
            },
          }));
          return true as const;
        })}
        previewGeneration={editorGeneration}
        stopPreview={() => perform(async () => {
          const generation = editorGeneration.current;
          if (generation !== undefined) await invoke("stop_tab_preview", { generation });
          if (editorGeneration.current === generation) editorGeneration.current = undefined;
          return true as const;
        }, "stop-preview")}
        commitTab={async (edit) => {
          const selected = useSession.getState().current;
          const revision = selected?.revision;
          const edited = await mutateState("edit_tab", { edit }, "已保存六线谱。");
          if (edited && edited.revision !== revision && selected?.backing && STRUCTURAL_TAB_EDIT_KINDS.has(edit.kind) && !tabSyncHintShownRef.current) {
            tabSyncHintShownRef.current = true;
            toast("六线谱结构已变化，练琴时建议核对伴奏对齐。", { duration: 4500 });
          }
          return edited && { ...edited, changed: edited.revision !== revision };
        }}
      />
    </LazyModuleBoundary>
  );
}
