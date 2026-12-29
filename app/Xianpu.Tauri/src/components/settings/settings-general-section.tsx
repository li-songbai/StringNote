import { invoke } from "@tauri-apps/api/core";
import type { KeyboardEvent } from "react";
import { Keyboard, Minus, Monitor, Moon, Plus, Sun } from "lucide-react";
import type { DesktopTrayState } from "@/api/studio-types";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { guitarTones, type GuitarTone, type Message } from "@/session";
import {
  saveDrillCountInPreference,
  saveTunerA4Preference,
  TUNER_A4_DEFAULT,
  TUNER_A4_MAX,
  TUNER_A4_MIN,
} from "@/services/preferences";
import type { FretboardWood, ThemeMode } from "@/theme";

export function SettingsGeneralSection({
  inlineAndroid,
  busy,
  isDark,
  themeMode,
  setThemeMode,
  fretboardWood,
  setFretboardWood,
  defaultTone,
  setDefaultTone,
  drillCountIn,
  setDrillCountIn,
  tunerA4,
  setTunerA4,
  desktopTray,
  setDesktopTray,
  onOpenShortcuts,
  perform,
  message,
  onRadioGroupKeyDown,
}: {
  inlineAndroid: boolean;
  busy: boolean;
  isDark: boolean;
  themeMode: ThemeMode;
  setThemeMode: (mode: ThemeMode) => void;
  fretboardWood: FretboardWood;
  setFretboardWood: (wood: FretboardWood) => void;
  defaultTone: GuitarTone;
  setDefaultTone: (tone: GuitarTone) => void;
  drillCountIn: boolean;
  setDrillCountIn: (enabled: boolean) => void;
  tunerA4: number;
  setTunerA4: (hz: number) => void;
  desktopTray?: DesktopTrayState;
  setDesktopTray: (next: DesktopTrayState) => void;
  onOpenShortcuts?: () => void;
  perform: <T>(task: () => Promise<T>) => Promise<T | undefined>;
  message: Message;
  onRadioGroupKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
}) {
  return (
    <>
      <section className="settings-card">
        <div>
          <h3>外观与指板</h3>
          <p className="mt-0.5">自定义明暗主题与指板材质；暗色主题默认乌木，浅色主题默认枫木，各主题独立记忆。</p>
        </div>
        <div className="divide-y divide-border/70 rounded-xl border border-border/80 bg-secondary/45 px-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div>
              <div className="text-[13px] font-medium text-foreground">界面主题</div>
              <div className="mt-0.5 text-xs text-muted-foreground">谱面纸张、指板与托盘菜单同步切换；静态导出 PNG / PDF 始终保持白底。</div>
            </div>
            <div className="inline-flex rounded-lg border border-border bg-card p-0.5" role="radiogroup" aria-label="界面主题" onKeyDown={onRadioGroupKeyDown}>
              {([["light", "浅色", Sun], ["dark", "深色", Moon], ["system", "跟随系统", Monitor]] as const).map(([value, label, Icon]) => {
                const active = themeMode === value;
                return (
                  <button key={value} type="button" role="radio" aria-checked={active} tabIndex={active ? 0 : -1}
                    onClick={() => setThemeMode(value)}
                    className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2.5 text-xs font-medium outline-none transition focus-visible:ring-2 focus-visible:ring-ring ${
                      active ? "bg-accent font-semibold text-accent-foreground shadow-2xs" : "text-muted-foreground hover:text-foreground"
                    }`}>
                    <Icon className="size-3.5" aria-hidden="true" />
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div>
              <div className="text-[13px] font-medium text-foreground">指板木色（当前{isDark ? "深色" : "浅色"}主题）</div>
              <div className="mt-0.5 text-xs text-muted-foreground">切换明暗主题时会自动恢复对应主题下的木色偏好。</div>
            </div>
            <div className="inline-flex rounded-lg border border-border bg-card p-0.5" role="radiogroup" aria-label="指板木色" onKeyDown={onRadioGroupKeyDown}>
              {([["ebony", "乌木"], ["rosewood", "玫瑰木"], ["maple", "枫木"]] as readonly [FretboardWood, string][]).map(([value, label]) => {
                const active = fretboardWood === value;
                return (
                  <button key={value} type="button" role="radio" aria-checked={active} tabIndex={active ? 0 : -1}
                    onClick={() => setFretboardWood(value)}
                    className={`inline-flex h-7 cursor-pointer items-center rounded-md px-2.5 text-xs font-medium outline-none transition focus-visible:ring-2 focus-visible:ring-ring ${
                      active ? "bg-accent font-semibold text-accent-foreground shadow-2xs" : "text-muted-foreground hover:text-foreground"
                    }`}>
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      <section className="settings-card">
        <div>
          <h3>练琴与工具默认值</h3>
          <p className="mt-0.5">统一配置默认试听音色、练功预备拍与调音器标准音高。</p>
        </div>
        <div className="divide-y divide-border/70 rounded-xl border border-border/80 bg-secondary/45 px-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div>
              <div className="text-[13px] font-medium text-foreground">默认吉他音色</div>
              <div className="mt-0.5 text-xs text-muted-foreground">用于曲谱试听、指板点按与练功示范音，可在「声音与音色」替换 .sf2。</div>
            </div>
            <div className="inline-flex flex-wrap rounded-lg border border-border bg-card p-0.5" role="radiogroup" aria-label="默认吉他音色" onKeyDown={onRadioGroupKeyDown}>
              {guitarTones.map(({ value, label }) => {
                const active = defaultTone === value;
                return (
                  <button key={value} type="button" role="radio" aria-checked={active} tabIndex={active ? 0 : -1}
                    onClick={() => { setDefaultTone(value); message(`默认吉他音色已切换为：${label}`); }}
                    className={`inline-flex h-7 cursor-pointer items-center rounded-md px-2.5 text-xs font-medium outline-none transition focus-visible:ring-2 focus-visible:ring-ring ${
                      active ? "bg-accent font-semibold text-accent-foreground shadow-2xs" : "text-muted-foreground hover:text-foreground"
                    }`}>
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
          <label className="flex cursor-pointer items-center justify-between gap-4 py-3">
            <div>
              <div className="text-[13px] font-medium text-foreground">每日练功默认开启预备 4 拍</div>
              <div className="mt-0.5 text-xs text-muted-foreground">开始跟练前先打 4 拍木鱼倒计时，方便左手就位。</div>
            </div>
            <Switch checked={drillCountIn} onCheckedChange={(checked) => { setDrillCountIn(checked); saveDrillCountInPreference(checked); }} />
          </label>
          <div className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div>
              <div className="text-[13px] font-medium text-foreground">调音器标准音高 (A4)</div>
              <div className="mt-0.5 text-xs text-muted-foreground">国际标准为 440 Hz，部分管弦或复古录音常用 432 / 442 Hz。</div>
            </div>
            <div className="inline-flex items-center gap-1.5">
              <div className="inline-flex items-center gap-0.5 rounded-lg border border-border bg-card p-0.5">
                <Button type="button" size="xs" variant="ghost" className="h-6 w-6 p-0" aria-label="降低 1 Hz"
                  disabled={tunerA4 <= TUNER_A4_MIN}
                  onClick={() => { const next = Math.max(TUNER_A4_MIN, tunerA4 - 1); setTunerA4(next); saveTunerA4Preference(next); }}>
                  <Minus className="size-3.5" aria-hidden="true" />
                </Button>
                <span className="min-w-[54px] text-center font-mono text-xs font-semibold tabular-nums text-foreground">{tunerA4} Hz</span>
                <Button type="button" size="xs" variant="ghost" className="h-6 w-6 p-0" aria-label="提高 1 Hz"
                  disabled={tunerA4 >= TUNER_A4_MAX}
                  onClick={() => { const next = Math.min(TUNER_A4_MAX, tunerA4 + 1); setTunerA4(next); saveTunerA4Preference(next); }}>
                  <Plus className="size-3.5" aria-hidden="true" />
                </Button>
              </div>
              {tunerA4 !== TUNER_A4_DEFAULT && (
                <Button type="button" size="xs" variant="ghost" className="h-7 px-2 text-xs text-muted-foreground"
                  onClick={() => { setTunerA4(TUNER_A4_DEFAULT); saveTunerA4Preference(TUNER_A4_DEFAULT); }}>
                  恢复 440
                </Button>
              )}
            </div>
          </div>
        </div>
      </section>

      {(!inlineAndroid && (desktopTray?.available || onOpenShortcuts)) && (
        <section className="settings-card">
          <div>
            <h3>桌面与快捷操作</h3>
            <p className="mt-0.5">控制系统托盘驻留行为与桌面快捷键说明。</p>
          </div>
          <div className="divide-y divide-border/70 rounded-xl border border-border/80 bg-secondary/45 px-3.5">
            {desktopTray?.available && (
              <label className="flex cursor-pointer items-center justify-between gap-4 py-3">
                <div>
                  <div className="text-[13px] font-medium text-foreground">关闭窗口时隐藏到系统托盘</div>
                  <div className="mt-0.5 text-xs text-muted-foreground">点击右上角关闭按钮后驻留任务栏托盘，左键一键唤回、右键呼出快捷面板。</div>
                </div>
                <Switch checked={desktopTray.closeToTray} disabled={busy} onCheckedChange={(enabled) => {
                  void perform(async () => {
                    setDesktopTray(await invoke<DesktopTrayState>("set_close_to_tray", { enabled }));
                    message(enabled ? "关闭窗口时会隐藏到托盘，可从托盘退出。" : "关闭窗口时将退出弦笺。");
                  });
                }} />
              </label>
            )}
            {onOpenShortcuts && (
              <div className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div>
                  <div className="text-[13px] font-medium text-foreground">键盘快捷键速查</div>
                  <div className="mt-0.5 text-xs text-muted-foreground">查看写谱、练琴、跟练与缩放的常用快捷键（也可直接按 Ctrl + K 呼出命令面板）。</div>
                </div>
                <Button type="button" size="sm" variant="outline" onClick={onOpenShortcuts}>
                  <Keyboard className="size-3.5" aria-hidden="true" />查看快捷键
                </Button>
              </div>
            )}
          </div>
        </section>
      )}
    </>
  );
}
