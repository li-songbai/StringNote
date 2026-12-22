import { useEffect, useRef, useState } from "react";
import type { MutableRefObject } from "react";
import type { Score } from "@/score";
import { decodeShareInput, looksLikeShareInput } from "@/share-code";
import { readAndroidClipboard } from "@/platform/android";
import type { OverlayDrawer } from "@/api/studio-types";

export interface ClipboardShareCandidate {
  score: Score;
  raw: string;
}

export function useClipboardShare({
  androidPractice,
  busyRef,
  drawer,
  commandOpen,
}: {
  androidPractice: boolean;
  busyRef: MutableRefObject<boolean>;
  drawer: OverlayDrawer;
  commandOpen: boolean;
}) {
  const [clipboardShare, setClipboardShare] = useState<ClipboardShareCandidate | null>(null);
  const seenClipboardShare = useRef("");

  useEffect(() => {
    let checking = false;
    let disposed = false;
    let retry: number | undefined;
    const checkClipboard = async (remaining = 1) => {
      if (
        disposed ||
        checking ||
        busyRef.current ||
        drawer !== "none" ||
        commandOpen ||
        clipboardShare ||
        document.visibilityState === "hidden"
      ) {
        return;
      }
      if (!androidPractice && !navigator.clipboard?.readText) return;
      checking = true;
      try {
        const item = androidPractice ? await readAndroidClipboard() : undefined;
        if (item && !item.focused) {
          if (remaining) retry = window.setTimeout(() => void checkClipboard(remaining - 1), 300);
          return;
        }
        const text = (item ? item.text ?? "" : await navigator.clipboard.readText()).trim();
        if (disposed || !text || text === seenClipboardShare.current || !looksLikeShareInput(text)) return;
        const decoded = await decodeShareInput(text);
        if (!disposed) {
          seenClipboardShare.current = text;
          setClipboardShare({ score: decoded, raw: text });
        }
      } catch {
        // Permission or damaged contents: the manual paste form gives a specific error.
      } finally {
        checking = false;
      }
    };
    const onFocus = () => {
      window.clearTimeout(retry);
      void checkClipboard();
    };
    window.addEventListener("focus", onFocus);
    if (androidPractice) {
      document.addEventListener("visibilitychange", onFocus);
      onFocus();
    }
    return () => {
      disposed = true;
      window.clearTimeout(retry);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [androidPractice, busyRef, drawer, commandOpen, clipboardShare]);

  return { clipboardShare, setClipboardShare };
}
