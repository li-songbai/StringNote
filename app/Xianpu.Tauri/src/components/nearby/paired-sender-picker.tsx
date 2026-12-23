import { invoke } from "@tauri-apps/api/core";
import { Check, Guitar, Link2, Search, Send, Star, Unlink, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { LibrarySummary } from "@/api/studio-types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Score } from "@/score";
import type { Message } from "@/session";
import {
  MAX_PACK_AUDIO_BYTES,
  size,
  type NearbyJob,
  type NearbySource,
  type TransferItemRecord,
  type TransferKind,
} from "./nearby-context";

export function PairedSenderPicker({ job, score, source, message, onDisconnect }: {
  job: NearbyJob;
  score?: Score;
  source?: NearbySource;
  message: Message;
  onDisconnect: () => void;
}) {
  const [query, setQuery] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [includeBackingDefault, setIncludeBackingDefault] = useState(true);
  const [kindOverrides, setKindOverrides] = useState<Record<string, TransferKind>>({});
  const [songs, setSongs] = useState<LibrarySummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [sendingKey, setSendingKey] = useState("");
  const [pickerError, setPickerError] = useState("");
  const seenCommitted = useRef(new Set<string>());

  useEffect(() => {
    let stale = false;
    setLoading(true);
    const timer = window.setTimeout(() => {
      void invoke<LibrarySummary[]>("search_library", {
        query: query.trim(),
        favoritesOnly,
        category: null,
      }).then(
        (rows) => { if (!stale) { setSongs(rows); setLoading(false); } },
        () => { if (!stale) { setLoading(false); setPickerError("无法读取曲库列表。"); } },
      );
    }, 120);
    return () => { stale = true; window.clearTimeout(timer); };
  }, [query, favoritesOnly]);

  // Toast whenever a song finishes committing on the receiver.
  useEffect(() => {
    for (const item of job.items ?? []) {
      if (item.status === "committed" && !seenCommitted.current.has(item.itemId)) {
        seenCommitted.current.add(item.itemId);
        message(`《${item.title}》已送达并导入对方曲库。`);
      }
    }
  }, [job.items, message]);

  const orderedSongs = useMemo(() => {
    if (!source?.id) return songs;
    const current = songs.find((s) => s.id === source.id);
    if (!current) return songs;
    return [current, ...songs.filter((s) => s.id !== source.id)];
  }, [songs, source?.id]);

  // Map songId -> latest transfer item record in this session.
  const latestBySong = useMemo(() => {
    const map = new Map<string, TransferItemRecord>();
    for (const item of job.items ?? []) {
      if (item.songId) map.set(item.songId, item);
    }
    return map;
  }, [job.items]);

  function effectiveKind(song: LibrarySummary): TransferKind {
    if (!song.has_backing || (song.backing_bytes ?? 0) > MAX_PACK_AUDIO_BYTES) return "score";
    return kindOverrides[song.id] ?? (includeBackingDefault ? "practicePack" : "score");
  }

  function buildRequest(song: LibrarySummary) {
    const kind = effectiveKind(song);
    const isOpen = source?.id === song.id;
    return {
      songId: song.id,
      revision: isOpen ? source.revision : null,
      score: isOpen && kind === "score" && score ? score : null,
      kind,
    };
  }

  async function sendList(targets: LibrarySummary[], key: string) {
    if (!targets.length || sendingKey) return;
    setSendingKey(key);
    setPickerError("");
    try {
      await invoke("nearby_send_items", {
        sessionId: job.id,
        items: targets.map(buildRequest),
      });
      if (key === "batch") setSelectedIds(new Set());
    } catch (error) {
      setPickerError(String(error) || "发送请求未能发出，请重试。");
    } finally {
      setSendingKey("");
    }
  }

  async function abortItem(itemId: string) {
    setPickerError("");
    try {
      await invoke("nearby_abort_item", { sessionId: job.id, itemId });
    } catch (error) {
      setPickerError(String(error) || "无法取消该曲目。");
    }
  }

  const activeItem = (job.items ?? []).find((item) => item.itemId === job.activeItemId);
  const activePct = activeItem && activeItem.bytes > 0
    ? Math.max(0, Math.min(100, Math.floor((activeItem.transferred / activeItem.bytes) * 100)))
    : undefined;
  const committedCount = (job.items ?? []).filter((item) => item.status === "committed").length;
  const v1Locked = !job.protocolV2 && (job.items?.length ?? 0) > 0;
  const selectedSongs = orderedSongs.filter((song) => selectedIds.has(song.id));

  return (
    <div className="grid min-w-0 gap-2 border-t border-border/70 pt-2">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--tint-border)] bg-accent/60 px-2.5 py-2">
        <div className="grid min-w-0 gap-0.5">
          <span className="flex items-center gap-1.5 font-semibold text-foreground">
            <Link2 className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
            <span className="truncate">已连接：{job.peerLabel || "附近设备"}</span>
          </span>
          <span className="text-[11px] text-muted-foreground">
            {job.protocolV2
              ? `已加密核验 · 点选曲目即可连续发送${committedCount > 0 ? ` · 已送达 ${committedCount} 首` : ""}`
              : "对方版本较旧，本次连接仅支持发送 1 首曲谱"}
          </span>
        </div>
        <Button type="button" size="sm" variant="outline" className="h-8 shrink-0 gap-1 px-2 text-xs" onClick={onDisconnect}>
          <Unlink className="size-3.5" aria-hidden="true" />断开连接
        </Button>
      </div>

      {job.phase === "offering" && (
        <p role="status" className="m-0 rounded-md bg-secondary px-2.5 py-1.5 text-muted-foreground">
          已发出曲谱清单，等待对方确认接收…
        </p>
      )}

      {activeItem && activeItem.status === "transferring" && (
        <div className="grid gap-1.5 rounded-lg border border-border bg-card p-2">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate font-semibold text-foreground">
              正在发送《{activeItem.title}》{activePct !== undefined ? ` · ${activePct}%` : ""}
            </span>
            {job.protocolV2 && (
              <Button type="button" size="sm" variant="ghost" className="h-7 shrink-0 px-2 text-xs"
                onClick={() => void abortItem(activeItem.itemId)}>跳过此首</Button>
            )}
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-secondary" role="progressbar" aria-label="当前曲谱发送进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={activePct ?? 0}>
            <div className="h-full rounded-full bg-primary transition-[width] duration-150" style={{ width: `${activePct ?? 15}%` }} />
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1.5">
        <div className="relative min-w-[140px] flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input type="search" value={query} placeholder="搜索曲库曲名 / 歌手"
            aria-label="搜索待发送曲谱"
            className="h-8 pl-8 text-xs"
            onChange={(event) => setQuery(event.target.value)} />
        </div>
        <Button type="button" size="sm" variant={favoritesOnly ? "secondary" : "outline"}
          aria-pressed={favoritesOnly} className="h-8 gap-1 px-2 text-xs"
          onClick={() => setFavoritesOnly((prev) => !prev)}>
          <Star className="size-3.5" aria-hidden="true" />收藏
        </Button>
        <Button type="button" size="sm" variant={includeBackingDefault ? "secondary" : "outline"}
          aria-pressed={includeBackingDefault} className="h-8 gap-1 px-2 text-xs"
          onClick={() => { setIncludeBackingDefault((prev) => !prev); setKindOverrides({}); }}>
          <Guitar className="size-3.5" aria-hidden="true" />{includeBackingDefault ? "含伴奏" : "仅曲谱"}
        </Button>
      </div>

      {pickerError && <p role="alert" className="m-0 text-destructive">{pickerError}</p>}

      {loading && songs.length === 0 ? (
        <p className="m-0 py-3 text-center text-muted-foreground">正在加载曲库…</p>
      ) : orderedSongs.length === 0 ? (
        <p className="m-0 py-3 text-center text-muted-foreground">没有匹配的曲谱。</p>
      ) : (
        <ul className="m-0 grid list-none gap-1 rounded-lg border border-border bg-card p-1">
          {orderedSongs.map((song) => {
            const record = latestBySong.get(song.id);
            const inFlight = record?.status === "queued" || record?.status === "offering" || record?.status === "transferring";
            const oversizedBacking = song.has_backing && (song.backing_bytes ?? 0) > MAX_PACK_AUDIO_BYTES;
            const kind = effectiveKind(song);
            const checked = selectedIds.has(song.id);
            const rowPct = record?.status === "transferring" && record.bytes > 0
              ? Math.floor((record.transferred / record.bytes) * 100)
              : undefined;

            return (
              <li key={song.id} className="flex min-h-11 items-center gap-2 rounded-md px-2 py-1.5 hover:bg-secondary/50">
                {job.protocolV2 && (
                  <input type="checkbox" className="size-4 shrink-0 accent-[var(--brand)]"
                    aria-label={`选择 ${song.title || "未命名曲谱"}`}
                    checked={checked} disabled={inFlight}
                    onChange={(event) => {
                      setSelectedIds((prev) => {
                        const next = new Set(prev);
                        if (event.target.checked) next.add(song.id);
                        else next.delete(song.id);
                        return next;
                      });
                    }} />
                )}
                <div className="grid min-w-0 flex-1 gap-0.5">
                  <div className="flex items-center gap-1.5">
                    <strong className="truncate text-foreground">{song.title || "未命名曲谱"}</strong>
                    {source?.id === song.id && (
                      <span className="shrink-0 rounded bg-accent px-1 py-0.5 text-[10px] font-medium text-accent-foreground">当前</span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                    {song.artist && <span className="max-w-28 truncate">{song.artist}</span>}
                    {song.has_backing && (
                      oversizedBacking ? (
                        <span>伴奏超 64 MiB（仅发曲谱）</span>
                      ) : (
                        <button type="button"
                          className="rounded border border-border px-1.5 py-0 text-[10px] font-medium text-foreground hover:bg-secondary"
                          onClick={() => setKindOverrides((prev) => ({ ...prev, [song.id]: kind === "practicePack" ? "score" : "practicePack" }))}>
                          {kind === "practicePack"
                            ? `曲谱+伴奏${song.backing_bytes ? ` ${size(song.backing_bytes)}` : ""}`
                            : "仅曲谱"}
                        </button>
                      )
                    )}
                    {record?.status === "committed" && (
                      <span className="inline-flex items-center gap-0.5 font-medium text-primary">
                        <Check className="size-3" aria-hidden="true" />已送达
                      </span>
                    )}
                    {record?.status === "declined" && <span className="text-muted-foreground">对方拒收</span>}
                    {record?.status === "aborted" && <span className="text-muted-foreground">已取消</span>}
                    {record?.status === "failed" && (
                      <span className="truncate text-destructive" title={record.detail || undefined}>
                        失败{record.detail ? `：${record.detail}` : ""}
                      </span>
                    )}
                  </div>
                </div>
                <div className="shrink-0">
                  {record?.status === "queued" ? (
                    <Button type="button" size="sm" variant="ghost" className="h-8 gap-1 px-2 text-xs text-muted-foreground"
                      onClick={() => void abortItem(record.itemId)}>
                      <X className="size-3" aria-hidden="true" />排队中
                    </Button>
                  ) : record?.status === "offering" ? (
                    <span className="px-1.5 text-[11px] text-muted-foreground">待确认</span>
                  ) : record?.status === "transferring" ? (
                    <span className="px-1.5 text-[11px] font-medium tabular-nums text-primary">
                      {rowPct !== undefined ? `${rowPct}%` : "发送中"}
                    </span>
                  ) : (
                    <Button type="button" size="sm" variant={record?.status === "committed" ? "ghost" : "outline"}
                      className="h-8 gap-1 px-2.5 text-xs"
                      disabled={!!sendingKey || v1Locked}
                      onClick={() => void sendList([song], song.id)}>
                      <Send className="size-3" aria-hidden="true" />
                      {record?.status === "committed" ? "再发" : record?.status === "failed" ? "重试" : "发送"}
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {job.protocolV2 && selectedSongs.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-2.5 py-2">
          <span className="font-medium text-foreground">已选 {selectedSongs.length} 首</span>
          <div className="flex items-center gap-1.5">
            <Button type="button" size="sm" variant="ghost" className="h-8 px-2 text-xs"
              disabled={!!sendingKey} onClick={() => setSelectedIds(new Set())}>清空</Button>
            <Button type="button" size="sm" className="h-8 gap-1 px-3 text-xs"
              disabled={!!sendingKey} onClick={() => void sendList(selectedSongs, "batch")}>
              <Send className="size-3.5" aria-hidden="true" />发送已选 ({selectedSongs.length})
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
