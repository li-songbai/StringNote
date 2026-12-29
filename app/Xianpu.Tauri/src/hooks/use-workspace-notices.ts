import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { toast } from "sonner";
import { classifyIoError, createErrorDeduper } from "@/services/io-errors";

export interface WorkspaceNotice {
  text: string;
  error: boolean;
}

export function useWorkspaceNotices(hasLyricDraftErrorRef: RefObject<() => boolean>) {
  const [status, setStatus] = useState<WorkspaceNotice>({
    text: "就绪 · 请选择曲谱或导入新曲目。",
    error: false,
  });
  const [transientNotice, setTransientNotice] = useState<WorkspaceNotice | null>(null);
  const noticeTimerRef = useRef<number | undefined>(undefined);
  const stickySaveErrorUntilRef = useRef(0);
  const errorDeduperRef = useRef(createErrorDeduper(2500));

  const clearNonErrorNotice = useCallback(() => {
    setTransientNotice((prev) => (prev?.error ? prev : null));
  }, []);

  const message = useCallback((text: string, error = false) => {
    const now = Date.now();
    const hasStickyError = hasLyricDraftErrorRef.current() || now < stickySaveErrorUntilRef.current;
    if (error) {
      const classified = classifyIoError(text);
      if (classified.kind === "cancelled") return;
      const cleanText = classified.message || text;
      stickySaveErrorUntilRef.current = now + 6000;
      if (noticeTimerRef.current !== undefined) window.clearTimeout(noticeTimerRef.current);
      setStatus({ text: cleanText, error: true });
      setTransientNotice({ text: cleanText, error: true });
      if (errorDeduperRef.current.shouldEmit(classified)) {
        toast.error(cleanText, { id: `err:${classified.kind}:${cleanText}`, duration: 4200 });
      }
      return;
    }
    const isSaveSuccess = text.startsWith("已") || text.includes("已保存") || text.includes("已同步");
    if (isSaveSuccess && !hasLyricDraftErrorRef.current()) {
      stickySaveErrorUntilRef.current = 0;
    }
    if (!hasStickyError || isSaveSuccess) {
      setStatus({ text, error: false });
      setTransientNotice({ text, error: false });
      if (noticeTimerRef.current !== undefined) window.clearTimeout(noticeTimerRef.current);
      if (!text.startsWith("正在")) {
        noticeTimerRef.current = window.setTimeout(() => {
          setTransientNotice((prev) => (prev && !prev.error && prev.text === text ? null : prev));
        }, 4200);
      }
    }
    if (text && !text.startsWith("正在")) toast(text, { id: `info:${text}`, duration: 2400 });
  }, [hasLyricDraftErrorRef]);

  useEffect(() => () => {
    if (noticeTimerRef.current !== undefined) window.clearTimeout(noticeTimerRef.current);
  }, []);

  return {
    status,
    setStatus,
    transientNotice,
    clearNonErrorNotice,
    message,
  };
}
