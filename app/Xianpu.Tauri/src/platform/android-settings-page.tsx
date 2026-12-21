import { useEffect, useEffectEvent, useRef, type ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";

const settingsHistoryKey = "stringnoteAndroidSettings";

export function useAndroidSettingsBack(active: boolean, close: () => void, blocked = false) {
  const onClose = useEffectEvent(close);
  const isBlocked = useEffectEvent(() => blocked);
  useEffect(() => {
    if (!active) return;
    const inSettings = () => window.history.state?.[settingsHistoryKey] === true;
    // Wry's Android Back callback navigates WebView history when there is an entry.
    // Keep the same URL and React workspace; Back only closes this settings page.
    if (!inSettings()) window.history.pushState({ ...window.history.state, [settingsHistoryKey]: true }, "");
    const pop = () => {
      if (inSettings()) return;
      if (isBlocked()) {
        window.history.pushState({ ...window.history.state, [settingsHistoryKey]: true }, "");
        return;
      }
      onClose();
    };
    window.addEventListener("popstate", pop);
    return () => {
      window.removeEventListener("popstate", pop);
      if (inSettings()) window.history.back();
    };
  }, [active]);
}

export function AndroidSettingsPage({ busy = false, close, children }: { busy?: boolean; close: () => void; children: ReactNode }) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => { title.current?.focus({ preventScroll: true }); }, []);
  return <section className="android-settings-page" aria-labelledby="android-settings-title">
    <header className="android-settings-bar">
      <Button type="button" size="icon" variant="ghost" aria-label="返回工作区" disabled={busy} onClick={close}>
        <ArrowLeft className="size-5" aria-hidden="true" />
      </Button>
      <h1 ref={title} tabIndex={-1} id="android-settings-title">设置</h1>
    </header>
    {children}
  </section>;
}
