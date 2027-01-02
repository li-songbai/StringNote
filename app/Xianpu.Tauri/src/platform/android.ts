import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useEffectEvent, useRef } from "react";

export type AndroidAudioPauseReason =
  | "focus-transient"
  | "focus-permanent"
  | "device-disconnected"
  | "background"
  | "background-keep";

export type AndroidAudioPause = {
  position: number | null;
  keepBacking: boolean;
  reason?: AndroidAudioPauseReason;
  resumable?: boolean;
};

export type AndroidAudioResumed = {
  scoreId: string;
  generation: number;
  position: number;
};

const beforePause = new Set<() => void>();
const webAudioPause = new Set<() => void>();
const tunerPause = new Set<() => void>();
const afterPause = new Set<(seconds: number | null, detail: AndroidAudioPause) => void>();
const afterResume = new Set<(detail: AndroidAudioResumed) => void>();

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
type AudioOwner = "backing" | "drill" | "metronome" | "tone-studio" | TabAudioOwner;
const owners = new Set<AudioOwner>();
let focusWork = Promise.resolve();
let interruption = 0;
let backingInterruption = 0;
let backgroundBacking = false;
let transientBackingPaused = false;

export function acquireAndroidAudio(owner: AudioOwner, backgroundTitle?: string): Promise<void> {
  if (!isAndroidUi()) return Promise.resolve();
  const current = () => owner === "backing" ? backingInterruption : interruption;
  const generation = current();
  const task = focusWork.then(async () => {
    const needsReacquire = owner === "backing" && transientBackingPaused;
    if (!owners.has(owner) || needsReacquire) {
      const granted = await invoke<boolean>("android_audio_focus", { acquire: true, backgroundTitle });
      if (!granted || generation !== current() || document.visibilityState === "hidden") {
        if (granted && (!owners.size || backgroundTitle !== undefined)) {
          await invoke("android_audio_focus", { acquire: false, backgroundOnly: owners.size > 0 });
        }
        throw new Error(backgroundTitle !== undefined ? "无法启动后台续播。可回到弦笺重试，或关闭后台续播后播放。" : "音频已被系统中断，请回到弦笺后重新播放。");
      }
      owners.add(owner);
      if (owner === "backing") {
        backgroundBacking = backgroundTitle !== undefined;
        transientBackingPaused = false;
      }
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
    if (owner === "backing") {
      backgroundBacking = false;
      transientBackingPaused = false;
    }
    if (!owners.size || shouldEndBackground) {
      await invoke("android_audio_focus", { acquire: false, backgroundOnly: owners.size > 0 });
    }
  }).catch(console.error);
}

const tabRequests = new Map<TabAudioOwner, symbol>();

export async function playAndroidTabPreview(owner: TabAudioOwner, scoreId: string, start: (generation: number) => Promise<void>): Promise<number> {
  const interruptedAt = interruption;
  const generationPending = invoke<number>("begin_tab_preview", { scoreId });
  if (!isAndroidUi()) {
    const generation = await generationPending;
    await start(generation);
    return generation;
  }
  const request = Symbol();
  tabRequests.set(owner, request);
  try {
    const generation = await generationPending;
    if (interruptedAt !== interruption) throw new Error("试听已被系统中断。");
    await acquireAndroidAudio(owner);
    if (interruptedAt !== interruption || document.visibilityState === "hidden") {
      throw new Error("试听已被系统中断。");
    }
    await start(generation);
    if (interruptedAt !== interruption) throw new Error("试听已被系统中断。");
    return generation;
  } catch (error) {
    if (tabRequests.get(owner) === request) releaseAndroidAudio(owner);
    throw error;
  } finally {
    if (tabRequests.get(owner) === request) tabRequests.delete(owner);
  }
}

function clearAudioFocus(keepBacking: boolean, retainBackingForTransientResume = false) {
  interruption += 1;
  if (keepBacking || retainBackingForTransientResume) {
    for (const owner of owners) if (owner !== "backing") owners.delete(owner);
    if (!keepBacking) {
      // Transient focus loss keeps Kotlin's AudioFocusRequest registered so Android can
      // deliver AUDIOFOCUS_GAIN, while invalidating any in-flight acquireAndroidAudio("backing")
      // and requiring manual resume to re-request OS focus if focus hasn't been regained yet.
      backingInterruption += 1;
      transientBackingPaused = owners.has("backing");
    }
  } else {
    backingInterruption += 1;
    backgroundBacking = false;
    transientBackingPaused = false;
    owners.clear();
  }
}

export function requestAndroidMicrophone(): Promise<boolean> {
  return isAndroidUi() ? invoke<boolean>("android_microphone") : Promise.resolve(true);
}

export function androidWebAudioMayStart() {
  return !isAndroidUi() || document.visibilityState !== "hidden";
}

/** WebView-owned audio can stop immediately, without waiting for the bridge. */
export function subscribeAndroidWebAudioPause(callback: () => void): () => void {
  webAudioPause.add(callback);
  return () => { webAudioPause.delete(callback); };
}

export function subscribeAndroidBeforePause(callback: () => void): () => void {
  beforePause.add(callback);
  return () => { beforePause.delete(callback); };
}

export function subscribeAndroidInterruption(callback: () => void): () => void {
  tunerPause.add(callback);
  return () => { tunerPause.delete(callback); };
}

export function subscribeAndroidAudioPause(
  callback: (seconds: number | null, detail: AndroidAudioPause) => void,
): () => void {
  afterPause.add(callback);
  return () => { afterPause.delete(callback); };
}

export function subscribeAndroidAudioResume(
  callback: (detail: AndroidAudioResumed) => void,
): () => void {
  afterResume.add(callback);
  return () => { afterResume.delete(callback); };
}

export function installAndroidLifecycle(): () => void {
  let disposed = false;
  let nativePause = 0;
  const notifyPause = (payload: AndroidAudioPause) => {
    const { position, keepBacking } = payload;
    const resumable = Boolean(payload.resumable && !keepBacking);
    clearAudioFocus(keepBacking, resumable);
    beforePause.forEach((callback) => callback());
    webAudioPause.forEach((callback) => callback());
    // A system permission dialog may pause the Activity before capture begins.
    tunerPause.forEach((callback) => callback());
    if (!keepBacking) afterPause.forEach((callback) => callback(position, payload));
  };
  const onVisibility = () => {
    if (document.visibilityState !== "hidden") return;
    webAudioPause.forEach((callback) => callback());
    const previous = nativePause;
    void invoke<AndroidAudioPause>("android_pause_for_background").then((state) => {
      // Prefer the native focus/lifecycle event, which may have arrived while this was queued.
      if (!disposed && previous === nativePause && state) notifyPause(state);
    }).catch(console.error);
  };
  const offPause = listen<AndroidAudioPause>("stringnote-android-audio-paused", ({ payload }) => {
    nativePause += 1;
    notifyPause(payload);
  });
  const offResume = listen<AndroidAudioResumed>("stringnote-android-audio-resumed", ({ payload }) => {
    if (!disposed && payload) {
      transientBackingPaused = false;
      afterResume.forEach((callback) => callback(payload));
    }
  });
  void Promise.all([offPause, offResume])
    .then(() => (disposed ? undefined : invoke("android_attach_bridge")))
    .catch(console.error);
  document.addEventListener("visibilitychange", onVisibility);
  return () => {
    disposed = true;
    void offPause.then((remove) => remove()).catch(() => {});
    void offResume.then((remove) => remove()).catch(() => {});
    document.removeEventListener("visibilitychange", onVisibility);
  };
}

type IncomingPack = { token?: string; name?: string };
type AcceptPack = (token: string, name: string) => Promise<boolean>;

/** Coalesce wakeups during lookups and prompts without treating them as consent. */
export function createAndroidInboxDrain(
  ready: () => boolean,
  peek: () => Promise<IncomingPack>,
  accept: AcceptPack,
  onError: (error: unknown) => void,
) {
  let inFlight = false;
  let pending = false;
  let disposed = false;
  let processedToken: string | undefined;
  return {
    async wake() {
      pending = true;
      if (inFlight || disposed) return;
      inFlight = true;
      try {
        while (pending && !disposed && ready()) {
          pending = false;
          let item: IncomingPack;
          try { item = await peek(); }
          catch (error) { if (!disposed) onError(error); continue; }
          if (disposed) return;
          if (!ready()) { pending = true; break; }
          if (!item?.token || !item.name || item.token === processedToken) continue;
          try {
            if (!await accept(item.token, item.name)) break; // a different app operation took the UI lock
          } catch (error) {
            if (!disposed) onError(error);
          }
          processedToken = item.token;
          pending = true; // a cancellation or failed import need not emit another event
        }
      } finally {
        inFlight = false;
      }
    },
    dispose() { disposed = true; },
  };
}

export function useAndroidIncoming(enabled: boolean, busy: boolean, accept: AcceptPack) {
  const ready = useEffectEvent(() => enabled && !busy && document.visibilityState !== "hidden");
  const acceptCurrent = useEffectEvent(accept);
  const wakeOnIdle = useRef<() => void>(() => {});
  useEffect(() => {
    if (!enabled) return;
    const drain = createAndroidInboxDrain(
      ready,
      () => invoke<IncomingPack>("android_incoming"),
      acceptCurrent,
      (error) => console.error("Could not read Android share inbox", error),
    );
    const wake = () => { void drain.wake(); };
    wakeOnIdle.current = wake;
    const off = listen("stringnote-android-incoming", wake);
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    void off.then(wake).catch(console.error);
    return () => {
      drain.dispose();
      wakeOnIdle.current = () => {};
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
      void off.then((remove) => remove()).catch(() => {});
    };
  }, [enabled]);
  useEffect(() => { if (enabled && !busy) wakeOnIdle.current(); }, [enabled, busy]);
}
