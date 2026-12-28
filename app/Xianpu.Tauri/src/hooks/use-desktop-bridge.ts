import { importPlatformOpenCommand, importScoreBytesCommand } from "@/api/score-commands";
import type { ScoreActivation } from "@/services/score-activation";
import type { ScoreImportService } from "@/services/score-import";
import { freezeForDesktopAction, persistBeforeDesktopAction } from "@/desktop-save";
import { flushNotebook, useNotebook } from "@/notebook-store";
import { settleDrillProgress } from "@/drill-progress-store";
import { settleRealSongDeck } from "@/real-song-deck";
import { usePlatform } from "@/platform";
import { isMacOpenShortcut } from "@/platform/macos";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { confirm } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from "react";
import { isPracticeHotkeyBlocked } from "@/backing-tempo";
import { guitarTones, type GuitarTone, type Message, type OpenScore } from "@/session";
import { decodeShareInput, looksLikeShareInput } from "@/share-code";
import { setWebAudioMuted } from "@/web-audio-output";
import {
  functionKeyModes,
  numberedModes,
  upload,
  type ComposeTab,
  type DesktopTrayState,
  type OverlayDrawer,
  type StudioMode,
} from "@/api/studio-types";

export interface UseDesktopBridgeOptions {
  mode: StudioMode;
  busy: boolean;
  busyRef: MutableRefObject<boolean>;
  current: OpenScore | null;
  libraryEditOpen: boolean;
  hasLibraryEdit: () => boolean;
  drawer: OverlayDrawer;
  menu: "none" | "import" | "export";
  practiceMixerOpen: boolean;
  tabSection: number;
  previewedTab: { id: string; section: number; paused?: boolean } | null;
  scoreScroll: RefObject<HTMLElement | null>;
  setDrawer: Dispatch<SetStateAction<OverlayDrawer>>;
  setMenu: Dispatch<SetStateAction<"none" | "import" | "export">>;
  setComposeTab: Dispatch<SetStateAction<ComposeTab>>;
  setPracticeMixerOpen: Dispatch<SetStateAction<boolean>>;
  setLyricTool: Dispatch<SetStateAction<boolean>>;
  setStamp: Dispatch<SetStateAction<boolean>>;
  setCommandOpen: Dispatch<SetStateAction<boolean>>;
  setSidebarOpen: Dispatch<SetStateAction<boolean>>;
  setComposeTone: Dispatch<SetStateAction<GuitarTone>>;
  setAutoTabClick: Dispatch<SetStateAction<boolean>>;
  setPracticeScroll: Dispatch<SetStateAction<boolean>>;
  switchMode: (next: StudioMode) => void;
  adjustZoom: (step: number) => void;
  resetZoom: () => void;
  saveCurrentScore: () => void;
  flushComposeDraft?: () => Promise<boolean>;
  history: (action: "undo" | "redo") => Promise<unknown>;
  perform: <T>(action: () => Promise<T>) => Promise<T | undefined>;
  scoreActivation: ScoreActivation;
  scoreImport: ScoreImportService;
  togglePaperTabPreview: (section: number) => Promise<void>;
  stopPaperTabPreview?: () => Promise<void>;
  onPracticePrimaryAction?: () => void;
  onTrayCheckUpdate?: () => void;
  onMacOpenFile?: () => void;
  onStepSong?: (delta: -1 | 1) => void;
  onEditFromPractice?: () => void;
  onTurnPracticePage?: (delta: -1 | 1) => void;
  onOpenShortcuts?: () => void;
  message: Message;
}

export function useDesktopBridge({
  mode,
  busy,
  busyRef,
  current,
  libraryEditOpen,
  hasLibraryEdit,
  drawer,
  menu,
  practiceMixerOpen,
  tabSection,
  previewedTab,
  scoreScroll,
  setDrawer,
  setMenu,
  setComposeTab,
  setPracticeMixerOpen,
  setLyricTool,
  setStamp,
  setCommandOpen,
  setSidebarOpen,
  setComposeTone,
  setAutoTabClick,
  setPracticeScroll,
  switchMode,
  adjustZoom,
  resetZoom,
  saveCurrentScore,
  flushComposeDraft,
  history,
  perform,
  scoreActivation,
  scoreImport,
  togglePaperTabPreview,
  stopPaperTabPreview,
  onPracticePrimaryAction,
  onTrayCheckUpdate,
  onMacOpenFile,
  onStepSong,
  onEditFromPractice,
  onTurnPracticePage,
  onOpenShortcuts,
  message,
}: UseDesktopBridgeOptions) {
  const { windowsShell, macosShell } = usePlatform();
  const platformFileOpen = windowsShell || macosShell;
  const [desktopTray, setDesktopTray] = useState<DesktopTrayState>();
  const [practiceFullscreen, setPracticeFullscreen] = useState(false);
  const fullscreenSwitching = useRef(false);
  const canPracticeFullscreen = macosShell || Boolean(desktopTray?.practiceFullscreen);

  useEffect(() => {
    if (!macosShell) return;
    let cancelled = false;
    let dispose: (() => void) | undefined;
    void listen("stringnote-macos-fullscreen-exited", () => setPracticeFullscreen(false))
      .then((unlisten) => { if (cancelled) unlisten(); else dispose = unlisten; })
      .catch(() => undefined);
    return () => { cancelled = true; dispose?.(); };
  }, [macosShell]);

  const changePracticeFullscreen = useCallback((enabled: boolean) => {
    if (!canPracticeFullscreen || fullscreenSwitching.current) return;
    fullscreenSwitching.current = true;
    void invoke("set_practice_fullscreen", { enabled })
      .then(() => {
        fullscreenSwitching.current = false;
        setPracticeFullscreen(enabled);
      }, (error) => {
        fullscreenSwitching.current = false;
        message(String(error), true);
      });
  }, [canPracticeFullscreen, message]);

  useEffect(() => {
    if (mode !== "practice" && practiceFullscreen) changePracticeFullscreen(false);
  }, [mode, practiceFullscreen, changePracticeFullscreen]);

  const withDesktopSave = useCallback(async (action: () => Promise<void>, quitting = false) => {
    if (!windowsShell) throw new Error("此操作仅适用于 Windows。");
    if (busyRef.current || scoreActivation.isSwitching() || useNotebook.getState().locked) {
      throw new Error("当前操作还在进行，请稍后重试。");
    }
    if (hasLibraryEdit() || (quitting && document.querySelector('dialog[open]:not([data-appearance="settings"])'))) {
      throw new Error("请先保存或关闭当前弹窗，再退出。");
    }
    busyRef.current = true;
    useNotebook.setState({ locked: true });
    try {
      await freezeForDesktopAction(() => persistBeforeDesktopAction([
        ...(flushComposeDraft ? [{
          name: "歌词草稿",
          save: async () => {
            if (!(await flushComposeDraft())) throw new Error("原位歌词尚未保存成功");
          },
        }] : []),
        { name: "收集本", save: flushNotebook },
        { name: "练功历史", save: settleDrillProgress },
        { name: "真歌库设置", save: settleRealSongDeck },
      ], action));
    } finally {
      useNotebook.setState({ locked: false });
      busyRef.current = false;
    }
  }, [busyRef, flushComposeDraft, hasLibraryEdit, scoreActivation, windowsShell]);

  const handledExit = useRef<number | null>(null);
  const onExitRequest = useEffectEvent(async (token: number) => {
    if (handledExit.current === token) return;
    handledExit.current = token;
    try {
      await withDesktopSave(() => invoke("finish_windows_exit", { token, saved: true }), true);
    } catch (error) {
      await invoke("finish_windows_exit", { token, saved: false }).catch(() => {
        // If IPC failed too, the native token may still be pending. Let the user retry it.
        if (handledExit.current === token) handledExit.current = null;
      });
      message(`未退出弦笺：${String(error)}。数据仍保留在当前窗口。`, true);
    }
  });

  useEffect(() => {
    if (!windowsShell) return;
    let active = true;
    let dispose: (() => void) | undefined;
    void listen<number>("stringnote-windows-exit-request", ({ payload }) => {
      if (active) void onExitRequest(payload);
    }).then(async (unlisten) => {
      if (!active) { unlisten(); return; }
      dispose = unlisten;
      const token = await invoke<number | null>("pending_windows_exit");
      if (active && token !== null) void onExitRequest(token);
    }).catch((error) => {
      if (active) message("无法连接安全退出功能：" + String(error), true);
    });
    return () => { active = false; dispose?.(); };
  }, [message, windowsShell]);

  // System tray events
  useEffect(() => {
    if (!windowsShell) return;
    let cancelled = false;
    const unsubscribers: (() => void)[] = [];
    function track(listenResult: Promise<() => void>) {
      void listenResult.then((unsubscribe) => {
        if (cancelled) unsubscribe();
        else unsubscribers.push(unsubscribe);
      }).catch(() => undefined);
    }
    track(listen("stringnote-tray-tuner", () => {
      setMenu("none");
      setDrawer("tuner");
    }));
    track(listen("stringnote-tray-settings", () => {
      setMenu("none");
      setDrawer("settings");
    }));
    track(listen("stringnote-tray-check-update", () => {
      setMenu("none");
      onTrayCheckUpdate?.();
    }));
    track(listen<string>("stringnote-tray-tone", ({ payload }) => {
      const tone = guitarTones.find(({ value }) => value === payload)?.value;
      if (tone) {
        setComposeTone(tone);
        localStorage.setItem("stringnote.composeTone", tone);
      }
    }));
    track(listen("stringnote-tray-follow", () => {
      const enabled = localStorage.getItem("stringnote.autoTabClick") !== "on";
      localStorage.setItem("stringnote.autoTabClick", enabled ? "on" : "off");
      setAutoTabClick(enabled);
    }));
    track(listen<DesktopTrayState>("stringnote-tray-status", ({ payload }) => setDesktopTray(payload)));
    track(listen<boolean>("stringnote-tray-mute", ({ payload }) => setWebAudioMuted(payload)));
    track(listen<string>("stringnote-tray-error", ({ payload }) => message(payload, true)));
    void invoke<DesktopTrayState>("desktop_tray_status").then((status) => {
      if (!cancelled) setDesktopTray(status);
    }).catch(() => undefined);
    return () => { cancelled = true; unsubscribers.forEach((unsubscribe) => unsubscribe()); };
  }, [message, onTrayCheckUpdate, setAutoTabClick, setComposeTone, setDrawer, setMenu, windowsShell]);

  useEffect(() => {
    if (!windowsShell) return;
    let dispose: (() => void) | undefined;
    let active = true;
    void listen<StudioMode>("stringnote-tray-workspace", ({ payload }) => {
      if (!active || !["compose", "practice", "drill", "theory"].includes(payload)) return;
      setDrawer("none");
      switchMode(payload);
    }).then((unlisten) => { if (active) dispose = unlisten; else unlisten(); }).catch(() => undefined);
    return () => { active = false; dispose?.(); };
  }, [setDrawer, switchMode, windowsShell]);

  // Requests can arrive before the WebView starts listening.
  const [externalOpenVersion, setExternalOpenVersion] = useState(0);
  const externalOpenInFlight = useRef(false);
  const externalOpenNeedsRescan = useRef(false);
  const externalOpenLastAttempt = useRef<number | null>(null);
  const externalOpenDialogObserver = useRef<MutationObserver | null>(null);

  useEffect(() => () => {
    externalOpenDialogObserver.current?.disconnect();
    externalOpenDialogObserver.current = null;
  }, []);
  useEffect(() => {
    if (!platformFileOpen) return;
    let cancelled = false;
    let dispose: (() => void) | undefined;
    void listen("stringnote-platform-open", () => {
      externalOpenLastAttempt.current = null;
      setExternalOpenVersion((version) => version + 1);
    }).then((unlisten) => {
      if (cancelled) unlisten();
      else {
        dispose = unlisten;
        setExternalOpenVersion((version) => version + 1);
      }
    }).catch(() => undefined);
    return () => { cancelled = true; dispose?.(); };
  }, [platformFileOpen]);

  const deferExternalOpen = useEffectEvent(() => {
    // This also covers a draft whose owner is no longer the visible score.
    if (hasLibraryEdit()) return true;
    if (!document.querySelector("dialog[open]")) return false;
    if (!externalOpenDialogObserver.current) {
      const observer = new MutationObserver(() => {
        if (document.querySelector("dialog[open]")) return;
        observer.disconnect();
        externalOpenDialogObserver.current = null;
        setExternalOpenVersion((version) => version + 1);
      });
      externalOpenDialogObserver.current = observer;
      // StudioDialog removes the element on unmount rather than signaling through React here.
      observer.observe(document.body, { attributes: true, attributeFilter: ["open"], childList: true, subtree: true });
    }
    return true;
  });

  const processExternalOpen = useEffectEvent(async () => {
    if (busyRef.current) return;
    if (externalOpenInFlight.current) {
      externalOpenNeedsRescan.current = true;
      return;
    }
    externalOpenInFlight.current = true;
    let attempted = false;
    try {
      const ticket = await invoke<{ id: number; name: string } | null>("pending_platform_open");
      // The user can start editing while the native inbox probe is in flight.
      // Leave the ticket in the inbox until dialogs (including the draft) are closed.
      if (!ticket || ticket.id === externalOpenLastAttempt.current || busyRef.current || deferExternalOpen()) return;
      attempted = true;
      externalOpenLastAttempt.current = ticket.id;
      const confirmed = await confirm(`导入「${ticket.name}」并存到当前曲库？现有曲谱不会被覆盖。`, {
        title: macosShell ? "从访达打开曲谱" : "从 Windows 打开曲谱",
      });
      if (!confirmed) {
        await perform(() => invoke("dismiss_platform_open", { id: ticket.id }));
        return;
      }
      await scoreImport.runImport({
        reason: "externalOpen",
        persist: (_prepared, seq) => importPlatformOpenCommand(ticket.id, seq),
        successMessage: `已打开「${ticket.name}」并存入曲库。`,
      });
    } finally {
      externalOpenInFlight.current = false;
      // Parsing can fail after native code removes the ticket. Scan for the next
      // one even then, but don't repeatedly prompt for the same unresolved id.
      if (attempted || externalOpenNeedsRescan.current) {
        externalOpenNeedsRescan.current = false;
        setExternalOpenVersion((version) => version + 1);
      }
    }
  });

  useEffect(() => {
    if (!platformFileOpen || busy || libraryEditOpen) return;
    void processExternalOpen().catch((error) => message(String(error), true));
  }, [busy, externalOpenVersion, libraryEditOpen, message, platformFileOpen]);

  // Global keyboard shortcuts
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented) return;
      const focus = event.target instanceof Element ? event.target : null;
      // Dialogs and transient menus own their keyboard interactions.
      if (document.querySelector("dialog[open], [role=dialog][aria-modal=true], [role=alertdialog][aria-modal=true], [role=menu][data-state=open], [role=listbox][data-state=open]")
        || focus?.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return;
      if (event.key === "F11" && mode === "practice" && canPracticeFullscreen
        && !focus?.closest("dialog[open], [role=menu]")) {
        event.preventDefault();
        if (!event.repeat) changePracticeFullscreen(!practiceFullscreen);
        return;
      }
      if (event.key === "Escape") {
        if (focus?.closest("dialog[open], [role=menu]")) return;
        if (mode === "practice" && practiceFullscreen && drawer === "none" && menu === "none" && !practiceMixerOpen
          && !focus?.closest("input, textarea, select, [contenteditable], .practice-backing-pair")) {
          event.preventDefault();
          changePracticeFullscreen(false);
          return;
        }
        if (mode === "practice" && !current?.backing && previewedTab?.id === current?.id
          && drawer === "none" && menu === "none" && !practiceMixerOpen && stopPaperTabPreview
          && !focus?.closest("input, textarea, select, [contenteditable]")) {
          event.preventDefault();
          if (!busyRef.current) void stopPaperTabPreview();
          return;
        }
        setDrawer("none");
        setMenu("none");
        setComposeTab("none");
        setPracticeMixerOpen(false);
        setLyricTool(false);
        setStamp(false);
        return;
      }
      if (!event.defaultPrevented && !event.ctrlKey && !event.metaKey && event.altKey && !event.shiftKey
        && mode === "practice" && (event.key === "ArrowLeft" || event.key === "ArrowRight")
        && !(event.target instanceof Element && event.target.closest("dialog[open], input, textarea, select, [contenteditable], [role=menu]"))) {
        event.preventDefault();
        if (!event.repeat && !busyRef.current) onStepSong?.(event.key === "ArrowLeft" ? -1 : 1);
        return;
      }
      if (!event.defaultPrevented && !event.ctrlKey && !event.metaKey && !event.altKey
        && event.key === "?"
        && !(event.target instanceof Element && event.target.closest("dialog[open], input, textarea, select, [contenteditable], [role=menu]"))) {
        event.preventDefault();
        onOpenShortcuts?.();
        return;
      }
      if (mode === "practice" && !event.defaultPrevented && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && !event.isComposing) {
        const targetIsInteractive = event.target instanceof Element
          && Boolean(event.target.closest("input, textarea, select, [contenteditable], [role=slider]"));
        if (!isPracticeHotkeyBlocked(document, targetIsInteractive)) {
          if (event.key === "PageDown" || event.key === "PageUp") {
            if (onTurnPracticePage) {
              event.preventDefault();
              onTurnPracticePage(event.key === "PageDown" ? 1 : -1);
              return;
            }
          }
          if ((event.key === "e" || event.key === "E") && !event.repeat && !busyRef.current && onEditFromPractice) {
            event.preventDefault();
            onEditFromPractice();
            return;
          }
        }
      }
      if (!event.defaultPrevented && !event.altKey && !event.shiftKey &&
        !(event.target instanceof Element && event.target.closest("dialog[open], input, textarea, select, [contenteditable], [role=menu]"))) {
        const modifier = event.ctrlKey || event.metaKey;
        const next = modifier ? numberedModes[event.key] : functionKeyModes[event.key];
        if (next) {
          event.preventDefault();
          if (!event.repeat && !busyRef.current) switchMode(!modifier && next === mode ? "compose" : next);
          return;
        }
      }
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (macosShell && isMacOpenShortcut(event)) {
        event.preventDefault();
        if (!event.repeat && !busyRef.current) onMacOpenFile?.();
        return;
      }
      if (key === "s" && mode === "compose") {
        event.preventDefault();
        if (event.target instanceof HTMLInputElement && event.target.closest(".score-header")) {
          event.target.blur();
          return;
        }
        const lyricForm = event.target instanceof HTMLElement
          ? event.target.closest<HTMLFormElement>("form.paper-lyric-form") : null;
        if (lyricForm) {
          lyricForm.requestSubmit();
          return;
        }
        saveCurrentScore();
        return;
      }
      if (key === "k") {
        event.preventDefault();
        if (!event.repeat) setCommandOpen((openState) => !openState);
        return;
      }
      if (key === "f") {
        event.preventDefault();
        setSidebarOpen(true);
        requestAnimationFrame(() => document.getElementById("library-query")?.focus());
        return;
      }
      if ((mode === "compose" || mode === "practice") && (key === "=" || key === "+")) {
        event.preventDefault();
        adjustZoom(10);
        return;
      }
      if ((mode === "compose" || mode === "practice") && key === "-") {
        event.preventDefault();
        adjustZoom(-10);
        return;
      }
      if ((mode === "compose" || mode === "practice") && key === "0") {
        event.preventDefault();
        resetZoom();
        return;
      }
      if (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable]")) return;
      if (mode !== "compose" || (key !== "z" && key !== "y")) return;
      event.preventDefault();
      if (event.repeat || busyRef.current) return;
      void history(key === "y" || event.shiftKey ? "redo" : "undo");
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [
    adjustZoom, busyRef, canPracticeFullscreen, changePracticeFullscreen, current, drawer, history, macosShell, onEditFromPractice, onMacOpenFile,
    menu, mode, onOpenShortcuts, onStepSong, onTurnPracticePage, practiceFullscreen, practiceMixerOpen, previewedTab, resetZoom, saveCurrentScore, setCommandOpen,
    setComposeTab, setDrawer, setLyricTool, setMenu, setPracticeMixerOpen, setSidebarOpen, setStamp, stopPaperTabPreview,
    switchMode,
  ]);

  // Practice mode Space key (auto-scroll / tab preview)
  const practiceSpace = useEffectEvent((event: KeyboardEvent) => {
    const targetInteractive = Boolean(
      event.target instanceof Element
        && event.target.closest("input, textarea, select, button, [contenteditable], [role=slider]"),
    );
    if (mode !== "practice" || !current || current.backing || event.defaultPrevented || event.repeat ||
      event.code !== "Space" || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.isComposing ||
      isPracticeHotkeyBlocked(document, targetInteractive)) return;
    event.preventDefault();
    if (busyRef.current) return;
    if (onPracticePrimaryAction) {
      onPracticePrimaryAction();
      return;
    }
    if (previewedTab?.id === current.id) {
      void togglePaperTabPreview(previewedTab.section);
      return;
    }
    const selectedTab = current.score.TabSections[tabSection];
    if (selectedTab && current.score.ShowTabSections !== false && !current.score.Lines.length) {
      void togglePaperTabPreview(tabSection);
    } else {
      setPracticeScroll((active) => !active);
    }
  });

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => practiceSpace(event);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // Compose mode clipboard paste (share token / QR card image)
  const handleClipboardPaste = useEffectEvent((event: ClipboardEvent) => {
    if (mode !== "compose") return;
    const localPasteScope = "input, textarea, select, [contenteditable], [role=menu], [data-score-shortcut-scope]";
    if (event.defaultPrevented || busyRef.current || document.querySelector("dialog[open]") ||
      (event.target instanceof Element && event.target.closest(localPasteScope)) ||
      document.activeElement?.closest(localPasteScope)) return;
    const clipboard = event.clipboardData;
    if (!clipboard) return;
    const text = clipboard.getData("text/plain");
    const token = looksLikeShareInput(text);
    const image = token ? null : Array.from(clipboard.items)
      .find((item) => item.kind === "file" && item.type.startsWith("image/"))?.getAsFile();
    if (!token && !image) return;
    event.preventDefault();
    void scoreImport.runImport({
      reason: "import",
      parseStage: "parse",
      preflight: async () => (
        image
          ? await (await import("@/share-card")).decodeScoreFromImageBytes(new Uint8Array(await upload(image, 32)), image.type)
          : await decodeShareInput(text)
      ),
      persist: (score, seq) => importScoreBytesCommand(new TextEncoder().encode(JSON.stringify(score)), seq),
      successMessage: (_opened, score) => `已从剪贴板导入《${score.Title?.trim() || "未命名曲谱"}》。`,
    });
  });

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => handleClipboardPaste(event);
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);

  return {
    desktopTray,
    setDesktopTray,
    practiceFullscreen,
    canPracticeFullscreen,
    changePracticeFullscreen,
    withDesktopSave,
  };
}
