import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import type { Message } from "@/session";
import { addRehearsalSong, loadRehearsalSetlist, moveRehearsalSong, rehearsalNeighbors, saveRehearsalSetlist } from "@/rehearsal-setlist";

type Lookup = { key: string; libraryVersion: number; titles: Map<string, string>; failed: boolean };

export function useRehearsalSetlist(currentId: string | undefined, libraryVersion: number, inPractice: boolean, message: Message) {
  const [ids, setIds] = useState(loadRehearsalSetlist);
  const saved = useRef(ids);
  const [enabled, setEnabled] = useState(false);
  const [open, setOpen] = useState(false);
  const [lookup, setLookup] = useState<Lookup>();
  const [retryTick, setRetryTick] = useState(0);
  const lookupKey = [...ids].sort().join(",");
  const lookupReady = !ids.length || (lookup?.key === lookupKey && lookup.libraryVersion === libraryVersion);
  const ready = lookupReady && (!ids.length || !lookup?.failed);
  const active = enabled && inPractice && ids.length > 0;

  useEffect(() => {
    if (!inPractice) { setOpen(false); setEnabled(false); }
  }, [inPractice]);

  useEffect(() => {
    if (!inPractice || !lookupKey) return;
    let cancelled = false;
    void invoke<[string, string][]>("rehearsal_song_titles", { ids: lookupKey.split(",") }).then((rows) => {
      if (cancelled) return;
      setLookup({ key: lookupKey, libraryVersion, titles: new Map(rows), failed: false });
    }).catch(() => {
      if (cancelled) return;
      setLookup({ key: lookupKey, libraryVersion, titles: new Map(), failed: true });
    });
    return () => { cancelled = true; };
  }, [inPractice, lookupKey, libraryVersion, retryTick]);

  function update(next: string[] | undefined) {
    if (!next) return false;
    try { saveRehearsalSetlist(next); }
    catch { message("曲单没有保存，请检查本机存储后重试。", true); return false; }
    saved.current = next;
    setIds(next);
    if (!next.length) setEnabled(false);
    return true;
  }

  const titles = lookup?.titles ?? new Map<string, string>();
  const neighbors = rehearsalNeighbors(ids, (id) => ready && titles.has(id), currentId);
  return {
    ids, open, setOpen, active, setEnabled,
    titles, ready, failed: lookupReady && !!ids.length && !!lookup?.failed,
    retry: () => { setLookup(undefined); setRetryTick((value) => value + 1); },
    neighbors, count: ids.length,
    add: (id: string) => update(addRehearsalSong(saved.current, id)),
    move: (id: string, delta: -1 | 1) => update(moveRehearsalSong(saved.current, id, delta)),
    remove: (id: string) => update(saved.current.includes(id) ? saved.current.filter((key) => key !== id) : undefined),
  };
}
