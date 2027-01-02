import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState, type RefObject } from "react";
import { BACKING_MAX_BPM, BACKING_MIN_BPM, clampScoreBpm, SCORE_MAX_BPM, SCORE_MIN_BPM } from "@/backing-tempo";
import { releaseAndroidAudio, subscribeAndroidBeforePause } from "@/platform/android";
import type { GuitarTone, Message } from "@/session";
import type { TabSection } from "@/tab";
import type { TabPreviewStatus } from "./tab-editor-model";

let nextEditorPreviewSession = 0;

export interface UseTabEditorPreviewParams {
  scoreBpm?: number;
  initialTone: GuitarTone;
  track?: TabSection;
  selectedSection: number;
  loopBars?: [number, number];
  pending: boolean;
  hasPendingGridWrites: () => boolean;
  mountedRef: RefObject<boolean>;
  previewButton: RefObject<HTMLButtonElement | null>;
  staffPreview: RefObject<HTMLDivElement | null>;
  previewGeneration: { readonly current: number | undefined };
  startPreview: (options: {
    section: number;
    bpm: number;
    tone: GuitarTone;
    countIn: boolean;
    loopBars?: [number, number];
    editorSession: string;
  }) => Promise<true | undefined>;
  stopPreview: () => Promise<true | undefined>;
  message: Message;
}

function useTabPreviewPolling(
  previewing: boolean,
  previewGeneration: { readonly current: number | undefined },
  message: Message,
  onFinished: () => void,
  onPlaying: (bar: number, column: number, revision: number) => void,
  onCountIn: (beat: number, total: number) => void,
) {
  useEffect(() => {
    if (!previewing) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const status = await invoke<TabPreviewStatus>("tab_preview_status", { generation: previewGeneration.current });
        if (cancelled) return;
        if (status.kind === "finished") { onFinished(); return; }
        if (status.kind === "playing") onPlaying(status.bar, status.column, status.revision);
        else onCountIn(status.beat, status.total);
        timer = setTimeout(poll, status.kind === "countIn" ? 120 : 50);
      } catch (error) {
        if (cancelled) return;
        onFinished();
        message(String(error), true);
      }
    }
    void poll();
    return () => { cancelled = true; clearTimeout(timer); };
    // Callbacks update stable state setters / refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewing, message, previewGeneration]);
}

function useTabLiveLoopSync(
  loopRequest: RefObject<{ session: string; revision: number; bpm: number; tone: GuitarTone } | undefined>,
  mountedRef: RefObject<boolean>,
  previewing: boolean,
  loopEnabled: boolean,
  canPreview: boolean,
  effectiveBpm: number,
  previewTone: GuitarTone,
  setPendingLoopRevision: (rev: number | undefined) => void,
  message: Message,
) {
  useEffect(() => {
    const current = loopRequest.current;
    if (!previewing || !loopEnabled || !canPreview || !current || (current.bpm === effectiveBpm && current.tone === previewTone)) return;
    const next = { ...current, revision: current.revision + 1, bpm: effectiveBpm, tone: previewTone };
    loopRequest.current = next;
    setPendingLoopRevision(next.revision);
    void invoke("update_tab_editor_loop", next).catch((error) => {
      if (!mountedRef.current || loopRequest.current !== next) return;
      setPendingLoopRevision(undefined);
      message(String(error), true);
    });
  }, [loopRequest, mountedRef, previewing, loopEnabled, canPreview, effectiveBpm, previewTone, setPendingLoopRevision, message]);
}

export function useTabEditorPreview(params: UseTabEditorPreviewParams) {
  const {
    scoreBpm, initialTone, track, selectedSection, loopBars, pending,
    hasPendingGridWrites, mountedRef, previewButton, staffPreview,
    previewGeneration, startPreview, stopPreview, message,
  } = params;
  const [previewing, setPreviewing] = useState(false);
  const [countInBeat, setCountInBeat] = useState<{ beat: number; total: number }>();
  const [playhead, setPlayhead] = useState<{ bar: number; column: number }>();
  const [countIn, setCountIn] = useState(false);
  const [previewBpm, setPreviewBpm] = useState(String(clampScoreBpm(scoreBpm && scoreBpm > 0 ? scoreBpm : 92)));
  const [previewSpeed, setPreviewSpeed] = useState(100);
  const [previewTone, setPreviewTone] = useState<GuitarTone>(initialTone);
  useEffect(() => { setPreviewTone(initialTone); }, [initialTone]);
  const [playingSettings, setPlayingSettings] = useState<{ bpm: number; tone: GuitarTone; countIn: boolean }>();
  const [pendingLoopRevision, setPendingLoopRevision] = useState<number>();
  const [activeLoopRevision, setActiveLoopRevision] = useState(0);
  const loopRequest = useRef<{ session: string; revision: number; bpm: number; tone: GuitarTone } | undefined>(undefined);
  const returnToStaff = useRef(false);

  const effectiveBpm = Math.min(BACKING_MAX_BPM, Math.max(BACKING_MIN_BPM, Number(previewBpm) * previewSpeed / 100));
  const canPreview = Boolean(track?.Bars.length && Number.isInteger(Number(previewBpm)) && Number(previewBpm) >= SCORE_MIN_BPM && Number(previewBpm) <= SCORE_MAX_BPM);
  const loopEnabled = Boolean(loopBars);
  const nextPreviewSettings = Boolean(
    previewing && playingSettings && (playingSettings.countIn !== countIn || (!loopEnabled && (playingSettings.bpm !== effectiveBpm || playingSettings.tone !== previewTone))),
  );

  useEffect(() => {
    const dispose = subscribeAndroidBeforePause(() => {
      loopRequest.current = undefined;
      setPlayhead(undefined); setCountInBeat(undefined); setPendingLoopRevision(undefined); setPreviewing(false);
    });
    return () => { dispose(); releaseAndroidAudio("editor-tab"); };
  }, []);
  useEffect(() => { if (!previewing) releaseAndroidAudio("editor-tab"); }, [previewing]);

  useTabPreviewPolling(
    previewing, previewGeneration, message,
    () => { loopRequest.current = undefined; setPlayhead(undefined); setPreviewing(false); },
    (bar, column, revision) => {
      setActiveLoopRevision(revision); setCountInBeat(undefined);
      setPlayhead((prev) => (prev?.bar === bar && prev.column === column ? prev : { bar, column }));
    },
    (beat, total) => setCountInBeat((prev) => (prev?.beat === beat && prev.total === total ? prev : { beat, total })),
  );
  useTabLiveLoopSync(loopRequest, mountedRef, previewing, loopEnabled, canPreview, effectiveBpm, previewTone, setPendingLoopRevision, message);

  useEffect(() => {
    if (previewing) previewButton.current?.focus();
    else if (returnToStaff.current) { returnToStaff.current = false; staffPreview.current?.focus({ preventScroll: true }); }
  }, [previewing, previewButton, staffPreview]);

  const stopPreviewIfRunning = async () => {
    if (!previewing) return true;
    if (!(await stopPreview())) return false;
    loopRequest.current = undefined; setPlayhead(undefined); setPreviewing(false);
    return true;
  };
  const togglePreview = async () => {
    if (pending || hasPendingGridWrites()) return;
    if (previewing) { await stopPreviewIfRunning(); return; }
    if (!canPreview) return;
    const settings = { bpm: effectiveBpm, tone: previewTone, countIn };
    const session = `${performance.timeOrigin}-${++nextEditorPreviewSession}`;
    if (await startPreview({ section: selectedSection, loopBars, editorSession: session, ...settings })) {
      loopRequest.current = { session, revision: 0, bpm: settings.bpm, tone: settings.tone };
      setActiveLoopRevision(0); setPendingLoopRevision(undefined); setPlayingSettings(settings);
      setCountInBeat(undefined); returnToStaff.current = true; setPreviewing(true);
    }
  };
  return {
    previewing, countInBeat, playhead, countIn, setCountIn, previewBpm, setPreviewBpm,
    previewSpeed, setPreviewSpeed, effectiveBpm, previewTone, setPreviewTone, canPreview,
    pendingLoopRevision, activeLoopRevision, nextPreviewSettings, togglePreview, stopPreviewIfRunning,
  };
}
