import { useEffect, useMemo } from "react";
import { androidWebAudioMayStart, subscribeAndroidWebAudioPause } from "./android";

export function useForegroundWebPreviews() {
  const group = useMemo(() => {
    const contexts = new Map<AudioContext, number | undefined>();
    const close = (audio: AudioContext) => {
      const timer = contexts.get(audio);
      if (!contexts.delete(audio)) return;
      if (timer !== undefined) window.clearTimeout(timer);
      void audio.close().catch(() => undefined);
    };
    const closeAll = () => { for (const audio of contexts.keys()) close(audio); };
    return {
      open() {
        if (!androidWebAudioMayStart()) return null;
        const audio = new AudioContext();
        contexts.set(audio, undefined);
        return audio;
      },
      active: (audio: AudioContext) => contexts.has(audio) && androidWebAudioMayStart(),
      closeAfter(audio: AudioContext, ms: number) {
        if (contexts.has(audio)) contexts.set(audio, window.setTimeout(() => close(audio), ms));
      },
      close, closeAll,
    };
  }, []);
  useEffect(() => {
    const unsubscribe = subscribeAndroidWebAudioPause(group.closeAll);
    return () => { unsubscribe(); group.closeAll(); };
  }, [group]);
  return group;
}
