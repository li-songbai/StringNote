import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useState } from "react";
import { usePlatform } from "@/platform";
import { StudioDialog } from "@/components/studio-dialog";
import {
  Compass, Flame, Guitar, Keyboard, Moon, Music, PenLine, Plus, QrCode, Settings, Sparkles, Sun, X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator, CommandShortcut,
} from "@/components/ui/command";
import type { LibrarySummary, StudioMode } from "@/api/studio-types";

export type CommandSongItem = {
  id: string;
  title: string;
  artist: string;
  category: string;
};

const MAX_VISIBLE_SONGS = 30;
const SEARCH_BACKEND_LIMIT = 200;

export function CommandPalette({
  open,
  onClose,
  mode = "compose",
  songs,
  hasScore,
  isDark,
  onSelectSong,
  onSwitchMode,
  onAction,
}: {
  open: boolean;
  onClose: () => void;
  mode?: StudioMode;
  songs: CommandSongItem[];
  hasScore: boolean;
  isDark: boolean;
  onSelectSong: (id: string) => void;
  onSwitchMode: (mode: StudioMode) => void;
  onAction: (action: "new" | "ai" | "tuner" | "tone" | "harmony" | "share" | "settings" | "theme" | "shortcuts") => void;
}) {
  const { macosShell } = usePlatform();
  const mod = macosShell ? "⌘" : "Ctrl+";
  const [search, setSearch] = useState("");
  const [catalogSongs, setCatalogSongs] = useState<CommandSongItem[] | null>(null);

  useEffect(() => {
    if (!open) {
      setSearch("");
      return;
    }
    let cancelled = false;
    const trimmed = search.trim();
    const timer = setTimeout(() => {
      void invoke<LibrarySummary[]>("search_library", {
        query: trimmed,
        favoritesOnly: false,
        category: null,
      }).then((results) => {
        if (!cancelled && Array.isArray(results)) {
          setCatalogSongs(results);
        }
      }).catch(() => undefined);
    }, trimmed ? 120 : 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, search]);

  const sourceSongs = catalogSongs ?? songs;
  const matchedSongs = useMemo(() => {
    const tokens = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!tokens.length) return sourceSongs;
    return sourceSongs.filter((song) => {
      const hay = `${song.title} ${song.artist} ${song.category}`.toLowerCase();
      return tokens.every((token) => hay.includes(token));
    });
  }, [search, sourceSongs]);

  const visibleSongs = matchedSongs.slice(0, MAX_VISIBLE_SONGS);

  if (!open) return null;

  const run = (fn: () => void) => {
    onClose();
    fn();
  };

  const hitBackendLimit = sourceSongs.length >= SEARCH_BACKEND_LIMIT;
  const songHeading = matchedSongs.length > MAX_VISIBLE_SONGS
    ? hitBackendLimit
      ? `快速打开曲谱（显示前 ${MAX_VISIBLE_SONGS} 首，请继续缩小范围）`
      : `快速打开曲谱（显示前 ${MAX_VISIBLE_SONGS} / 已匹配 ${matchedSongs.length} 首，继续输入缩小范围）`
    : `快速打开曲谱 (${matchedSongs.length})`;

  return (
    <StudioDialog label="弦笺快捷命令" close={onClose} className="studio-command-dialog">
        <Command label="弦笺快捷命令">
          <CommandInput
            value={search}
            onValueChange={setSearch}
            placeholder="搜索全部曲库歌曲、工作区或快捷命令..."
            autoFocus
            endAdornment={
              <Button type="button" size="icon-xs" variant="ghost" aria-label="关闭命令面板" className="shrink-0 text-muted-foreground" onClick={onClose}>
                <X className="size-3.5" aria-hidden="true" />
              </Button>
            }
          />
          <CommandList>
            <CommandEmpty>未找到匹配的曲谱或命令。</CommandEmpty>

            <CommandGroup heading="工作区切换">
              <CommandItem onSelect={() => run(() => onSwitchMode("compose"))}>
                <PenLine className="size-3.5 text-[var(--brand-ink)]" aria-hidden="true" />写谱编曲
                <CommandShortcut>{mod}1</CommandShortcut>
              </CommandItem>
              <CommandItem onSelect={() => run(() => onSwitchMode("practice"))}>
                <Music className="size-3.5 text-[var(--brand-ink)]" aria-hidden="true" />上琴练曲
                <CommandShortcut>{mod}2 · F5</CommandShortcut>
              </CommandItem>
              <CommandItem onSelect={() => run(() => onSwitchMode("drill"))}>
                <Flame className="size-3.5 text-[var(--brand-ink)]" aria-hidden="true" />每日练功
                <CommandShortcut>{mod}3 · F7</CommandShortcut>
              </CommandItem>
              <CommandItem onSelect={() => run(() => onSwitchMode("theory"))}>
                <Compass className="size-3.5 text-[var(--brand-ink)]" aria-hidden="true" />扒谱与指板
                <CommandShortcut>{mod}4 · F6</CommandShortcut>
              </CommandItem>
            </CommandGroup>

            <CommandSeparator />

            <CommandGroup heading="常用工具">
              <CommandItem onSelect={() => run(() => onAction("new"))}>
                <Plus className="size-3.5 text-[var(--brand-ink)]" aria-hidden="true" />新建空白曲谱
              </CommandItem>
              <CommandItem onSelect={() => run(() => onAction("ai"))}>
                <Sparkles className="size-3.5 text-[var(--brand-ink)]" aria-hidden="true" />AI 识谱与电吉他编排
              </CommandItem>
              {hasScore && (
                <CommandItem onSelect={() => run(() => onAction("harmony"))}>
                  <Sparkles className="size-3.5 text-[var(--brand-ink)]" aria-hidden="true" />
                  {mode === "compose" || mode === "practice"
                    ? "智能选调与全曲和声透视"
                    : "切回写谱并打开智能选调与和声透视"}
                </CommandItem>
              )}
              <CommandItem onSelect={() => run(() => onAction("share"))}>
                <QrCode className="size-3.5 text-primary" aria-hidden="true" />口令分享 / 二维码名片卡
              </CommandItem>
              <CommandItem onSelect={() => run(() => onAction("tuner"))}>
                <Guitar className="size-3.5 text-primary" aria-hidden="true" />打开吉他实时调音器
              </CommandItem>
              <CommandItem onSelect={() => run(() => onAction("tone"))}>
                <Sparkles className="size-3.5 text-primary" aria-hidden="true" />打开音色中心与实时调音台
              </CommandItem>
              <CommandItem onSelect={() => run(() => onAction("settings"))}>
                <Settings className="size-3.5 text-muted-foreground" aria-hidden="true" />打开设置与曲库备份
              </CommandItem>
              <CommandItem onSelect={() => run(() => onAction("theme"))}>
                {isDark ? <Sun className="size-3.5 text-amber-500" aria-hidden="true" /> : <Moon className="size-3.5 text-primary" aria-hidden="true" />}
                {isDark ? "切换为浅色工作室主题" : "切换为夜间练琴深色主题"}
              </CommandItem>
              <CommandItem onSelect={() => run(() => onAction("shortcuts"))}>
                <Keyboard className="size-3.5 text-primary" aria-hidden="true" />查看快捷键速查卡
                <CommandShortcut>?</CommandShortcut>
              </CommandItem>
            </CommandGroup>

            {visibleSongs.length > 0 && (
              <>
                <CommandSeparator />
                <CommandGroup heading={songHeading}>
                  {visibleSongs.map((song) => (
                    <CommandItem
                      key={song.id}
                      value={`${song.title} ${song.artist} ${song.category}`}
                      onSelect={() => run(() => onSelectSong(song.id))}
                    >
                      <Music className="size-3.5 text-muted-foreground" aria-hidden="true" />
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
          <div className="flex flex-none items-center justify-between border-t border-border bg-secondary/45 px-3.5 py-2 text-[11px] text-muted-foreground">
            <span>↑↓ 选择 · Enter 执行 · Esc 关闭</span>
            <span>输入关键词可直搜全部曲库</span>
          </div>
        </Command>
    </StudioDialog>
  );
}
