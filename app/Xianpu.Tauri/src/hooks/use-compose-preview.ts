import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { acquireAndroidAudio, playAndroidTabPreview, releaseAndroidAudio, subscribeAndroidBeforePause } from "@/platform/android";
import { readPracticeGain, useSession, type GuitarTone, type Message, type OpenScore } from "@/session";
import type { PracticeTabCursor } from "@/backing-tempo";
import type { StudioMode } from "@/api/studio-types";

export function useComposePreview({
  current, mode, tabTarget, tabSection, autoTabClick, composeTone, setChosenSection,
  updatePracticeTabCursor, message, perform,
}: {
  current: OpenScore | null;
  mode: StudioMode;
  tabTarget: number | null;
  tabSection: number;
  autoTabClick: boolean;
  composeTone: GuitarTone;
  setChosenSection: (section: number) => void;
  updatePracticeTabCursor: (cursor: PracticeTabCursor | null) => void;
  message: Message;
  perform: <T>(action: () => Promise<T>) => Promise<T | undefined>;
}) {
  const [previewedTab, setPreviewedTab] = useState<{
    id: string;
    generation: number;
    revision: number;
    section: number;
    paused: boolean;
    bpm: number;
    tone: GuitarTone;
  } | null>(null);
  const [tabPreviewPreparing, setTabPreviewPreparing] = useState(false);
  const clearPaperTabPreview = useCallback(() => {
    setPreviewedTab(null);
    releaseAndroidAudio("paper-tab");
  }, []);
  useEffect(() => subscribeAndroidBeforePause(clearPaperTabPreview), [clearPaperTabPreview]);
  useEffect(() => {
    if (!previewedTab) return;
    const bpm = current?.score.Bpm ?? 0;
    const valid = current?.id === previewedTab.id && current.revision === previewedTab.revision
      && (mode === "compose" || mode === "practice") && tabTarget === null
      && current.score.ShowTabSections !== false && composeTone === previewedTab.tone
      && (bpm >= 24 && bpm <= 240 ? bpm : 80) === previewedTab.bpm;
    if (valid) return;
    clearPaperTabPreview();
    void invoke("stop_tab_preview", { generation: previewedTab.generation }).catch((error) => message(String(error), true));
  }, [previewedTab, current, mode, tabTarget, composeTone, clearPaperTabPreview, message]);

  const startPaperTabPreview = useCallback(async (section: number, startBar?: number) => {
    return perform(async () => {
      const selected = useSession.getState().current;
      if (!selected) return;
      setChosenSection(section);
      const rawBpm = selected.score.Bpm ?? 0;
      const hasValidScoreBpm = rawBpm >= 24 && rawBpm <= 240;
      const safeBpm = hasValidScoreBpm ? rawBpm : 80;
      setTabPreviewPreparing(true);
      try {
        const generation = await playAndroidTabPreview("paper-tab", selected.id, (generation) => invoke("start_tab_preview", {
          generation,
          request: {
            id: selected.id,
            revision: selected.revision,
            section,
            tone: composeTone,
            bpm: safeBpm,
            clickVolume: autoTabClick ? readPracticeGain("metronome") : null,
            startBar: startBar ?? null,
          },
        }));
        const active = useSession.getState().current;
        if (active?.id !== selected.id || active.revision !== selected.revision) {
          releaseAndroidAudio("paper-tab");
          await invoke("stop_tab_preview", { generation });
          return;
        }
        setPreviewedTab({
          generation,
          id: selected.id,
          revision: selected.revision,
          section,
          paused: false,
          bpm: safeBpm,
          tone: composeTone,
        });
        updatePracticeTabCursor({
          id: selected.id,
          revision: selected.revision,
          section,
          bar: startBar ?? 0,
          column: 0,
        });
        if (!hasValidScoreBpm) {
          message(
            startBar !== undefined
              ? `曲谱未设 BPM，已按默认 80 BPM 从第 ${startBar + 1} 小节试听。`
              : "曲谱未设 BPM，已按默认 80 BPM 试听六线谱。",
          );
        } else {
          message(startBar !== undefined ? `已从第 ${startBar + 1} 小节开始试听。` : "正在试听六线谱。");
        }
        return true;
      } finally {
        setTabPreviewPreparing(false);
      }
    });
  }, [autoTabClick, composeTone, message, perform, setChosenSection, updatePracticeTabCursor]);

  const stopPaperTabPreview = useCallback(async () => {
    await perform(async () => {
      if (!previewedTab) return;
      await invoke("stop_tab_preview", { generation: previewedTab.generation });
      clearPaperTabPreview();
      message("已停止六线谱试听。");
    });
  }, [clearPaperTabPreview, message, perform, previewedTab]);

  const togglePaperTabPreview = useCallback(async (section: number) => {
    const selected = useSession.getState().current;
    if (!selected) return;
    if (previewedTab?.id === selected.id && previewedTab.section === section) {
      await stopPaperTabPreview();
      return;
    }
    await startPaperTabPreview(section);
  }, [previewedTab, startPaperTabPreview, stopPaperTabPreview]);

  const togglePaperTabPause = useCallback(async (section: number) => {
    const selected = useSession.getState().current;
    if (!selected) return;
    if (previewedTab?.id === selected.id && previewedTab.section === section) {
      await perform(async () => {
        const nextPaused = !previewedTab.paused;
        if (!nextPaused) {
          await acquireAndroidAudio("paper-tab");
        }
        const statusResult = await invoke<{ kind: string; paused?: boolean }>("set_tab_preview_paused", {
          generation: previewedTab.generation, paused: nextPaused,
        });
        if (statusResult.kind === "finished") {
          clearPaperTabPreview();
          return;
        }
        const resolvedPaused = statusResult.kind === "paused" || (statusResult.kind === "countIn" && Boolean(statusResult.paused));
        if (resolvedPaused) releaseAndroidAudio("paper-tab");
        setPreviewedTab((previous) => previous?.generation === previewedTab.generation
          ? { ...previous, paused: resolvedPaused } : previous);
        message(resolvedPaused ? "已暂停六线谱试听。" : "已继续六线谱试听。");
      });
      return;
    }
    await startPaperTabPreview(section);
  }, [clearPaperTabPreview, message, perform, previewedTab, startPaperTabPreview]);

  const seekPaperTabBar = useCallback(async (section: number, bar: number) => {
    const selected = useSession.getState().current;
    if (!selected) return;
    if (previewedTab?.id === selected.id && previewedTab.section === section) {
      return perform(async () => {
        const statusResult = await invoke<
          { kind: "playing" | "paused"; bar: number; column: number } | { kind: "finished" } | { kind: "countIn" }
        >("seek_tab_preview", { generation: previewedTab.generation, bar, column: null });
        if (statusResult.kind === "finished") {
          clearPaperTabPreview();
          return;
        }
        if (statusResult.kind === "playing" || statusResult.kind === "paused") {
          setPreviewedTab((previous) => previous?.generation === previewedTab.generation
            ? { ...previous, paused: statusResult.kind === "paused" } : previous);
          updatePracticeTabCursor({
            id: selected.id,
            revision: selected.revision,
            section,
            bar: statusResult.bar,
            column: statusResult.column,
          });
          return { bar: statusResult.bar, column: statusResult.column };
        }
      });
    }
    if (await startPaperTabPreview(section, bar)) return { bar, column: 0 };
  }, [clearPaperTabPreview, perform, previewedTab, startPaperTabPreview, updatePracticeTabCursor]);

  const handleTabPositionChange = useCallback((section: number, pos: { bar: number; column: number }) => {
    const active = useSession.getState().current;
    if (!active) return;
    updatePracticeTabCursor({
      id: active.id,
      revision: active.revision,
      section,
      bar: pos.bar,
      column: pos.column,
    });
  }, [updatePracticeTabCursor]);

  const syncPaperTabPaused = useCallback((paused: boolean) => {
    setPreviewedTab((previous) => previous && previous.paused !== paused ? { ...previous, paused } : previous);
    if (paused) releaseAndroidAudio("paper-tab");
  }, []);

  // Silently pre-warm the active pure-TAB section in Practice mode so first play starts instantaneously.
  useEffect(() => {
    if (
      mode !== "practice"
      || !current
      || current.backing
      || current.score.Lines.length > 0
      || current.score.ShowTabSections === false
      || !current.score.TabSections[tabSection]
      || previewedTab
      || tabTarget !== null
    ) {
      return;
    }
    const rawBpm = current.score.Bpm ?? 0;
    const safeBpm = rawBpm >= 24 && rawBpm <= 240 ? rawBpm : 80;
    const { id, revision } = current;
    const timer = window.setTimeout(() => {
      void invoke("prewarm_tab_preview", {
        request: { id, revision, section: tabSection, bpm: safeBpm, tone: composeTone },
      }).catch(() => undefined);
    }, 400);
    return () => window.clearTimeout(timer);
  }, [composeTone, current, mode, previewedTab, tabSection, tabTarget]);

  return {
    previewedTab, tabPreviewPreparing, clearPaperTabPreview, startPaperTabPreview, stopPaperTabPreview,
    togglePaperTabPreview, togglePaperTabPause, seekPaperTabBar, handleTabPositionChange, syncPaperTabPaused,
  };
}
