import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useEffectEvent, useRef } from "react";

const beforePause = new Set<() => void>();
const tunerPause = new Set<() => void>();
const afterPause = new Set<(seconds: number | null) => void>();

export function isAndroidUi() {
  return typeof document !== "undefined" && document.documentElement.dataset.platform === "android";
}

export function readAndroidClipboard() {
  return invoke<{ focused: boolean; text?: string | null }>("android_read_clipboard");
}

export function syncAndroidSystemBars(dark: boolean) {
  if (!isAndroidUi()) return;
  void invoke("android_set_system_bars", { dark }).catch(() => undefined);
}

type TabAudioOwner = "paper-tab" | "editor-tab";
type AudioOwner = "backing" | "drill" | "metronome" | TabAudioOwner;
const owners = new Set<AudioOwner>();
let focusWork = Promise.resolve();
let interruption = 0;
let backingInterruption = 0;
let backgroundBacking = false;

export function acquireAndroidAudio(owner: AudioOwner, backgroundTitle?: string): Promise<void> {
  if (!isAndroidUi()) return Promise.resolve();
  const current = () => owner === "backing" ? backingInterruption : interruption;
  const generation = current();
  const task = focusWork.then(async () => {
    if (!owners.has(owner)) {
      const granted = await invoke<boolean>("android_audio_focus", { acquire: true, backgroundTitle });
      if (!granted || generation !== current() || document.visibilityState === "hidden") {
        if (granted && (!owners.size || backgroundTitle !== undefined)) {
          await invoke("android_audio_focus", { acquire: false, backgroundOnly: owners.size > 0 });
        }
        throw new Error(backgroundTitle !== undefined ? "无法启动后台续播。可回到弦笺重试，或关闭后台续播后播放。" : "音频已被系统中断，请回到弦笺后重新播放。");
      }
      owners.add(owner);
      if (owner === "backing") backgroundBacking = backgroundTitle !== undefined;
    }
  });
  focusWork = task.catch(() => {});
  return task;
}

export function releaseAndroidAudio(owner: AudioOwner) {
  if (!isAndroidUi()) return;
  focusWork = focusWork.then(async () => {
    if (!owners.delete(owner)) return;
    const shouldEndBackground = owner === "backing" && backgroundBacking;
    if (owner === "backing") backgroundBacking = false;
    if (!owners.size || shouldEndBackground) {
      await invoke("android_audio_focus", { acquire: false, backgroundOnly: owners.size > 0 });
    }
  }).catch(console.error);
}

export async function playAndroidTabPreview(owner: TabAudioOwner, start: () => Promise<void>): Promise<void> {
  if (!isAndroidUi()) return start();
  const generation = interruption;
  try {
    await acquireAndroidAudio(owner);
    if (generation !== interruption || document.visibilityState === "hidden") {
      throw new Error("试听已被系统中断。");
    }
    await start();
    if (generation !== interruption) {
      await invoke("stop_tab_preview");
      throw new Error("试听已被系统中断。");
    }
  } catch (error) {
    releaseAndroidAudio(owner);
    throw error;
  }
}

function clearAudioFocus(keepBacking: boolean) {
  interruption += 1;
  if (keepBacking) {
    for (const owner of owners) if (owner !== "backing") owners.delete(owner);
  } else {
    backingInterruption += 1;
    backgroundBacking = false;
    owners.clear();
  }
}

export function requestAndroidMicrophone(): Promise<boolean> {
  return isAndroidUi() ? invoke<boolean>("android_microphone") : Promise.resolve(true);
}

export function subscribeAndroidBeforePause(callback: () => void): () => void {
  beforePause.add(callback);
  return () => { beforePause.delete(callback); };
}

export function subscribeAndroidInterruption(callback: () => void): () => void {
  tunerPause.add(callback);
  return () => { tunerPause.delete(callback); };
}

export function subscribeAndroidAudioPause(callback: (seconds: number | null) => void): () => void {
  afterPause.add(callback);
  return () => { afterPause.delete(callback); };
}

type AndroidAudioPause = { position: number | null; keepBacking: boolean };

export function installAndroidLifecycle(): () => void {
  let disposed = false;
  let nativePause = 0;
  const notifyPause = ({ position, keepBacking }: AndroidAudioPause) => {
    clearAudioFocus(keepBacking);
    beforePause.forEach((callback) => callback());
    // A system permission dialog may pause the Activity before capture begins.
    tunerPause.forEach((callback) => callback());
    if (!keepBacking) afterPause.forEach((callback) => callback(position));
  };
  const onVisibility = () => {
    if (document.visibilityState !== "hidden") return;
    const previous = nativePause;
    void invoke<AndroidAudioPause>("android_pause_for_background").then((state) => {
      // Prefer the native focus/lifecycle event, which may have arrived while this was queued.
      if (!disposed && previous === nativePause && state) notifyPause(state);
    }).catch(console.error);
  };
  const off = listen<AndroidAudioPause>("stringnote-android-audio-paused", ({ payload }) => {
    nativePause += 1;
    notifyPause(payload);
  });
  void off.then(() => disposed ? undefined : invoke("android_attach_bridge")).catch(console.error);
  document.addEventListener("visibilitychange", onVisibility);
  return () => {
    disposed = true;
    void off.then((remove) => remove()).catch(() => {});
    document.removeEventListener("visibilitychange", onVisibility);
  };
}

export function useAndroidIncoming(enabled: boolean, busy: boolean,
  accept: (token: string, name: string) => Promise<unknown>) {
  const reading = useRef(false);
  const drain = useEffectEvent(async () => {
    if (busy || !enabled || reading.current) return;
    reading.current = true;
    try {
      const item = await invoke<{ token?: string; name?: string }>("android_incoming");
      if (item?.token && item.name) await accept(item.token, item.name);
    } catch (error) { console.error(error); }
    finally { reading.current = false; }
  });
  useEffect(() => {
    if (!enabled) return;
    const wake = () => { void drain(); };
    const off = listen("stringnote-android-incoming", wake);
    window.addEventListener("focus", wake);
    return () => {
      window.removeEventListener("focus", wake);
      void off.then((remove) => remove()).catch(() => {});
    };
  }, [enabled]);
  useEffect(() => { if (enabled && !busy) void drain(); }, [enabled, busy]);
}
