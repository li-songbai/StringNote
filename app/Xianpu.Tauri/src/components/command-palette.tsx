import {
  Compass, Flame, Guitar, Keyboard, Moon, Music, PenLine, Plus, QrCode, Settings, Sparkles, Sun,
} from "lucide-react";
import {
  Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator, CommandShortcut,
} from "@/components/ui/command";

export type CommandSongItem = {
  id: string;
  title: string;
  artist: string;
  category: string;
};

export function CommandPalette({
  open,
  onClose,
  songs,
  hasScore,
  isDark,
  onSelectSong,
  onSwitchMode,
  onAction,
}: {
  open: boolean;
  onClose: () => void;
  songs: CommandSongItem[];
  hasScore: boolean;
  isDark: boolean;
  onSelectSong: (id: string) => void;
  onSwitchMode: (mode: "compose" | "practice" | "drill" | "theory") => void;
  onAction: (action: "new" | "ai" | "tuner" | "harmony" | "share" | "settings" | "theme" | "shortcuts") => void;
}) {
  if (!open) return null;

  const run = (fn: () => void) => {
    onClose();
    fn();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-zinc-950/35 px-4 pt-[12vh] backdrop-blur-[2px] animate-in fade-in-0 duration-150"
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div className="w-full max-w-[540px] overflow-hidden rounded-2xl border border-border bg-card shadow-2xl animate-in zoom-in-95 fade-in-0 duration-150">
        <Command label="弦笺快捷命令">
          <CommandInput placeholder="搜索曲库歌曲、工作区或快捷命令..." autoFocus />
          <CommandList>
            <CommandEmpty>未找到匹配的曲谱或命令。</CommandEmpty>

            <CommandGroup heading="工作区切换">
              <CommandItem onSelect={() => run(() => onSwitchMode("compose"))}>
                <PenLine className="size-3.5 text-primary" />写谱编曲
                <CommandShortcut>Ctrl+1</CommandShortcut>
              </CommandItem>
              <CommandItem onSelect={() => run(() => onSwitchMode("practice"))}>
                <Music className="size-3.5 text-primary" />上琴练曲
                <CommandShortcut>Ctrl+2</CommandShortcut>
              </CommandItem>
              <CommandItem onSelect={() => run(() => onSwitchMode("drill"))}>
                <Flame className="size-3.5 text-primary" />每日练功
                <CommandShortcut>Ctrl+3</CommandShortcut>
              </CommandItem>
              <CommandItem onSelect={() => run(() => onSwitchMode("theory"))}>
                <Compass className="size-3.5 text-primary" />扒谱与指板
                <CommandShortcut>Ctrl+4</CommandShortcut>
              </CommandItem>
            </CommandGroup>

            <CommandSeparator />

            <CommandGroup heading="常用工具">
              <CommandItem onSelect={() => run(() => onAction("new"))}>
                <Plus className="size-3.5 text-primary" />新建空白曲谱
              </CommandItem>
              <CommandItem onSelect={() => run(() => onAction("ai"))}>
                <Sparkles className="size-3.5 text-primary" />AI 识谱与电吉他编排
              </CommandItem>
              {hasScore && (
                <CommandItem onSelect={() => run(() => onAction("harmony"))}>
                  <Sparkles className="size-3.5 text-primary" />智能选调与全曲和声透视
                </CommandItem>
              )}
              <CommandItem onSelect={() => run(() => onAction("share"))}>
                <QrCode className="size-3.5 text-primary" />口令分享 / 二维码名片卡
              </CommandItem>
              <CommandItem onSelect={() => run(() => onAction("tuner"))}>
                <Guitar className="size-3.5 text-primary" />打开吉他实时调音器
              </CommandItem>
              <CommandItem onSelect={() => run(() => onAction("settings"))}>
                <Settings className="size-3.5 text-muted-foreground" />打开设置与曲库备份
              </CommandItem>
              <CommandItem onSelect={() => run(() => onAction("theme"))}>
                {isDark ? <Sun className="size-3.5 text-amber-500" /> : <Moon className="size-3.5 text-primary" />}
                {isDark ? "切换为浅色工作室主题" : "切换为夜间练琴深色主题"}
              </CommandItem>
              <CommandItem onSelect={() => run(() => onAction("shortcuts"))}>
                <Keyboard className="size-3.5 text-primary" />查看快捷键速查卡
                <CommandShortcut>?</CommandShortcut>
              </CommandItem>
            </CommandGroup>

            {songs.length > 0 && (
              <>
                <CommandSeparator />
                <CommandGroup heading={`快速打开曲谱 (${songs.length})`}>
                  {songs.slice(0, 30).map((song) => (
                    <CommandItem
                      key={song.id}
                      value={`${song.title} ${song.artist} ${song.category}`}
                      onSelect={() => run(() => onSelectSong(song.id))}
                    >
                      <Music className="size-3.5 text-muted-foreground" />
                      <span className="truncate font-medium">{song.title || "未命名歌曲"}</span>
                      <span className="ml-auto truncate text-[11px] text-muted-foreground">
                        {[song.artist, song.category].filter(Boolean).join(" · ")}
                      </span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              </>
            )}
          </CommandList>
        </Command>
      </div>
    </div>
  );
}
