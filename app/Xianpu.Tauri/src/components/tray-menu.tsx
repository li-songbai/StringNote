import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  AppWindow,
  Compass,
  Flame,
  Guitar,
  Metronome,
  Mic,
  Minus,
  Music2,
  PenLine,
  Plus,
  Power,
  Settings,
  Volume2,
  VolumeX,
} from "lucide-react";
import { applyTheme, loadThemeMode } from "@/theme";

type TrayState = {
  metronomePlaying: boolean;
  metronomeBpm: number;
  muted: boolean;
};

const WORKSPACES = [
  { id: "compose", label: "写谱", icon: PenLine },
  { id: "practice", label: "练琴", icon: Music2 },
  { id: "drill", label: "练功", icon: Flame },
  { id: "theory", label: "指板", icon: Compass },
] as const;

export function TrayMenu() {
  const [state, setState] = useState<TrayState>({
    metronomePlaying: false,
    metronomeBpm: 90,
    muted: false,
  });
  const [notice, setNotice] = useState<string | null>(null);

  const syncTheme = useCallback(() => {
    applyTheme(loadThemeMode());
  }, []);

  useEffect(() => {
    syncTheme();
    void invoke<TrayState>("tray_menu_state").then(setState).catch(() => undefined);

    const onStorage = () => syncTheme();
    const onFocus = () => {
      syncTheme();
      setNotice(null);
      void invoke<TrayState>("tray_menu_state").then(setState).catch(() => undefined);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        void invoke("tray_menu_action", { action: "hide" }).catch(() => undefined);
      }
    };
    const media = window.matchMedia?.("(prefers-color-scheme: dark)");
    const onMedia = () => syncTheme();

    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", onFocus);
    window.addEventListener("keydown", onKeyDown);
    media?.addEventListener?.("change", onMedia);

    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<TrayState>("stringnote-tray-menu-sync", (event) => {
      syncTheme();
      setNotice(null);
      if (event.payload) setState(event.payload);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    }).catch(() => undefined);

    return () => {
      disposed = true;
      unlisten?.();
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("keydown", onKeyDown);
      media?.removeEventListener?.("change", onMedia);
    };
  }, [syncTheme]);

  const run = useCallback(async (action: string, value?: string) => {
    setNotice(null);
    try {
      const next = await invoke<TrayState>("tray_menu_action", { action, value });
      setState(next);
    } catch (error) {
      setNotice(String(error));
    }
  }, []);

  const stepBpm = (delta: number) => {
    const next = Math.max(30, Math.min(240, state.metronomeBpm + delta));
    void run("bpm", String(next));
  };

  const focusRing = "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-card";

  return (
    <div
      className="flex h-screen w-screen select-none flex-col overflow-hidden border border-border/90 bg-card text-foreground"
      role="dialog"
      aria-label="弦笺托盘快捷菜单"
    >
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/80 bg-secondary/45 px-3 py-2.5 dark:bg-white/[0.03]">
        <div className="flex min-w-0 items-center gap-2">
          <span className="grid size-7 shrink-0 place-items-center rounded-lg border border-[var(--tint-border)] bg-accent text-[var(--brand-ink)]">
            <Guitar className="size-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <div className="truncate text-[13px] font-bold leading-tight text-foreground">弦笺</div>
            <div className="truncate text-[11px] leading-tight text-muted-foreground">
              {state.muted
                ? "全局静音中"
                : state.metronomePlaying
                  ? `节拍器 · ${state.metronomeBpm} BPM`
                  : "后台运行中"}
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void run("show")}
          className={`inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-input bg-card px-2.5 text-[11.5px] font-semibold text-foreground shadow-2xs transition hover:border-[var(--tint-border)] hover:bg-accent hover:text-accent-foreground dark:border-white/15 dark:bg-white/[0.08] dark:hover:bg-accent ${focusRing}`}
        >
          <AppWindow className="size-3.5 text-[var(--brand-ink)]" aria-hidden="true" />
          打开
        </button>
      </div>

      {/* High-frequency tools */}
      <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto px-2.5 py-2">
        <button
          type="button"
          onClick={() => void run("tuner")}
          className={`flex h-9 shrink-0 w-full cursor-pointer items-center justify-between rounded-xl border border-border/60 bg-secondary/65 px-2.5 text-left text-[12.5px] font-medium text-foreground transition hover:border-[var(--tint-border)] hover:bg-accent hover:text-accent-foreground dark:border-white/[0.08] dark:bg-white/[0.045] dark:hover:bg-accent ${focusRing}`}
        >
          <span className="inline-flex items-center gap-2">
            <Mic className="size-4 text-[var(--brand-ink)]" aria-hidden="true" />
            打开调音器
          </span>
          <span className="text-[11px] text-muted-foreground">实时识弦</span>
        </button>

        {/* Inline metronome toggle + BPM stepper */}
        <div
          className={`flex shrink-0 items-center justify-between gap-1.5 rounded-xl border px-2.5 py-1.5 transition ${
            state.metronomePlaying
              ? "border-[var(--tint-border)] bg-accent/70"
              : "border-border/60 bg-secondary/65 dark:border-white/[0.08] dark:bg-white/[0.045]"
          }`}
        >
          <button
            type="button"
            onClick={() => void run("tick")}
            aria-pressed={state.metronomePlaying}
            className={`inline-flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md text-left text-[12.5px] font-medium text-foreground ${focusRing}`}
          >
            <Metronome
              className={`size-4 shrink-0 ${state.metronomePlaying ? "text-[var(--brand-ink)]" : "text-muted-foreground"}`}
              aria-hidden="true"
            />
            <span className="truncate">{state.metronomePlaying ? "节拍器已开" : "节拍器"}</span>
          </button>
          <div className="inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-border/80 bg-card p-0.5 dark:border-white/12 dark:bg-black/25">
            <button
              type="button"
              aria-label="降低 5 BPM"
              title={state.metronomeBpm <= 30 ? "已达最低 30 BPM" : "降低 5 BPM"}
              disabled={state.metronomeBpm <= 30}
              onClick={() => stepBpm(-5)}
              className={`grid size-6 cursor-pointer place-items-center rounded-md text-muted-foreground transition hover:bg-secondary hover:text-foreground dark:hover:bg-white/10 disabled:pointer-events-none disabled:opacity-40 ${focusRing}`}
            >
              <Minus className="size-3.5" aria-hidden="true" />
            </button>
            <span className="min-w-[34px] text-center font-mono text-[11.5px] font-semibold tabular-nums text-foreground">
              {state.metronomeBpm}
            </span>
            <button
              type="button"
              aria-label="提高 5 BPM"
              title={state.metronomeBpm >= 240 ? "已达最高 240 BPM" : "提高 5 BPM"}
              disabled={state.metronomeBpm >= 240}
              onClick={() => stepBpm(5)}
              className={`grid size-6 cursor-pointer place-items-center rounded-md text-muted-foreground transition hover:bg-secondary hover:text-foreground dark:hover:bg-white/10 disabled:pointer-events-none disabled:opacity-40 ${focusRing}`}
            >
              <Plus className="size-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Global mute toggle */}
        <button
          type="button"
          onClick={() => void run("mute")}
          aria-pressed={state.muted}
          className={`flex h-9 shrink-0 w-full cursor-pointer items-center justify-between rounded-xl border px-2.5 text-left text-[12.5px] font-medium transition ${focusRing} ${
            state.muted
              ? "border-destructive/35 bg-destructive/10 text-destructive"
              : "border-border/60 bg-secondary/65 text-foreground hover:border-border hover:bg-secondary dark:border-white/[0.08] dark:bg-white/[0.045] dark:hover:border-white/15 dark:hover:bg-white/[0.08]"
          }`}
        >
          <span className="inline-flex items-center gap-2">
            {state.muted ? (
              <VolumeX className="size-4" aria-hidden="true" />
            ) : (
              <Volume2 className="size-4 text-muted-foreground" aria-hidden="true" />
            )}
            全局静音
          </span>
          <span className={`rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${
            state.muted ? "bg-destructive/15 text-destructive" : "bg-card text-muted-foreground dark:bg-white/[0.09] dark:text-foreground/85"
          }`}>
            {state.muted ? "已静音" : "正常"}
          </span>
        </button>

        {notice && (
          <div role="alert" className="shrink-0 truncate rounded-lg bg-destructive/10 px-2 py-1 text-[11px] text-destructive" title={notice}>
            {notice}
          </div>
        )}

        {/* Quick workspaces 2x2 */}
        <div className="mt-0.5 grid shrink-0 grid-cols-2 gap-1.5" role="group" aria-label="快速进入工作区">
          {WORKSPACES.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => void run("workspace", id)}
              className={`flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-border/90 bg-card text-[12px] font-medium text-foreground shadow-2xs transition hover:border-[var(--tint-border)] hover:bg-accent hover:text-accent-foreground dark:border-white/14 dark:bg-white/[0.07] dark:hover:bg-accent ${focusRing}`}
            >
              <Icon className="size-3.5 text-[var(--brand-ink)]" aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Footer */}
      <div className="grid shrink-0 grid-cols-2 gap-1 border-t border-border/80 bg-secondary/35 p-1.5 dark:bg-white/[0.025]">
        <button
          type="button"
          onClick={() => void run("settings")}
          className={`inline-flex h-7.5 cursor-pointer items-center justify-center gap-1.5 rounded-lg text-[12px] font-medium text-foreground/80 transition hover:bg-card hover:text-foreground dark:hover:bg-white/[0.08] ${focusRing}`}
        >
          <Settings className="size-3.5" aria-hidden="true" />
          设置
        </button>
        <button
          type="button"
          onClick={() => void run("quit")}
          className={`inline-flex h-7.5 cursor-pointer items-center justify-center gap-1.5 rounded-lg text-[12px] font-medium text-foreground/80 transition hover:bg-destructive/12 hover:text-destructive ${focusRing}`}
        >
          <Power className="size-3.5" aria-hidden="true" />
          退出弦笺
        </button>
      </div>
    </div>
  );
}
