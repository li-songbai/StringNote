import { importPlatformOpenCommand, importScoreBytesCommand } from "@/api/score-commands";
import type { ResourceCoordinator } from "@/services/concurrency";
import { retryDynamicImport } from "@/services/lazy-module";
import type { ScoreActivation } from "@/services/score-activation";
import type { ScoreImportService } from "@/services/score-import";
import { freezeForDesktopAction, persistBeforeDesktopAction } from "@/desktop-save";
import { flushNotebook, useNotebook } from "@/notebook-store";
import { settleDrillProgress } from "@/drill-progress-store";
import { settleRealSongDeck } from "@/real-song-deck";
import { usePlatform } from "@/platform";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { confirm } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import { guitarTones, type GuitarTone, type Message } from "@/session";
import { decodeShareInput, looksLikeShareInput } from "@/share-code";
import { setWebAudioMuted } from "@/web-audio-output";
import {
  upload,
  type DesktopTrayState,
  type OverlayDrawer,
  type StudioMode,
} from "@/api/studio-types";

export interface UseDesktopBridgeOptions {
  mode: StudioMode;
  busy: boolean;
  busyRef: MutableRefObject<boolean>;
  resourceCoordinator: ResourceCoordinator;
  libraryEditOpen: boolean;
  hasLibraryEdit: () => boolean;
  setDrawer: Dispatch<SetStateAction<OverlayDrawer>>;
  setMenu: Dispatch<SetStateAction<"none" | "import" | "export">>;
  setComposeTone: Dispatch<SetStateAction<GuitarTone>>;
  setAutoTabClick: Dispatch<SetStateAction<boolean>>;
  switchMode: (next: StudioMode) => void;
  flushComposeDraft?: () => Promise<boolean>;
  perform: <T>(action: () => Promise<T>) => Promise<T | undefined>;
  scoreActivation: ScoreActivation;
  scoreImport: ScoreImportService;
  onTrayCheckUpdate?: () => void;
  message: Message;
}

export function useDesktopBridge({
  mode,
  busy,
  busyRef,
  resourceCoordinator,
  libraryEditOpen,
  hasLibraryEdit,
  setDrawer,
  setMenu,
  setComposeTone,
  setAutoTabClick,
  switchMode,
  flushComposeDraft,
  perform,
  scoreActivation,
  scoreImport,
  onTrayCheckUpdate,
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
    if (resourceCoordinator.isExclusiveLocked() || busyRef.current || scoreActivation.isSwitching() || useNotebook.getState().locked) {
      throw new Error("当前操作还在进行，请稍后重试。");
    }
    if (hasLibraryEdit() || (quitting && document.querySelector('dialog[open]:not([data-appearance="settings"])'))) {
      throw new Error("请先保存或关闭当前弹窗，再退出。");
    }
    const res = await resourceCoordinator.runExclusive(quitting ? "windows-exit" : "desktop-save", async () => {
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
      }
    });
    if (!res.ran) {
      throw new Error("当前操作还在进行，请稍后重试。");
    }
  }, [busyRef, flushComposeDraft, hasLibraryEdit, resourceCoordinator, scoreActivation, windowsShell]);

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
    if (busyRef.current || scoreActivation.isRestoring()) return;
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
      if (!ticket || ticket.id === externalOpenLastAttempt.current || busyRef.current || scoreActivation.isRestoring() || deferExternalOpen()) return;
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

  // Compose mode clipboard paste (share token / QR card image)
  const handleClipboardPaste = useEffectEvent((event: ClipboardEvent) => {
    if (mode !== "compose") return;
    const localPasteScope = "input, textarea, select, [contenteditable], [role=menu], [data-score-shortcut-scope]";
    if (event.defaultPrevented || busyRef.current || scoreActivation.isRestoring() || document.querySelector("dialog[open]") ||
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
          ? await (await retryDynamicImport(() => import("@/share-card"))).decodeScoreFromImageBytes(new Uint8Array(await upload(image, 32)), image.type)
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
