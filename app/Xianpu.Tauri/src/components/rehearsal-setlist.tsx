import { invoke } from "@tauri-apps/api/core";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, ListMusic, Plus, Search, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { LibrarySummary } from "@/api/studio-types";
import { StudioDialog } from "@/components/studio-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { useRehearsalSetlist } from "@/hooks/use-rehearsal-setlist";
import { REHEARSAL_LIMIT } from "@/rehearsal-setlist";

type Setlist = ReturnType<typeof useRehearsalSetlist>;
const heading = (name: string | undefined) => name?.trim() || "未命名曲谱";

export function RehearsalTransport({ setlist, currentId, busy, step }: {
  setlist: Setlist; currentId?: string; busy: boolean; step: (delta: -1 | 1) => void;
}) {
  const { prev, next } = setlist.neighbors;
  const index = currentId ? setlist.ids.indexOf(currentId) : -1;
  return <div className="inline-flex max-w-full min-w-0 items-center gap-1" aria-label="排练曲单快捷操作">
    <Button type="button" variant={setlist.active ? "secondary" : "outline"} size="sm" className="practice-dock-button"
      aria-haspopup="dialog" disabled={busy} onClick={() => setlist.setOpen(true)}>
      <ListMusic aria-hidden="true" />曲单{setlist.active && index >= 0 ? ` ${index + 1}/${setlist.count}` : ""}
    </Button>
    {setlist.active && <>
      <Button type="button" size="sm" variant="outline" className="practice-dock-button h-9 w-9 shrink-0 p-0"
        aria-label="曲单上一首" title={prev ? heading(setlist.titles.get(prev)) : "没有上一首"} disabled={busy || !prev}
        onClick={() => step(-1)}><ChevronLeft aria-hidden="true" /></Button>
      <Button type="button" size="sm" variant="outline" className="practice-dock-button h-9 w-9 shrink-0 p-0"
        aria-label="曲单下一首" title={next ? heading(setlist.titles.get(next)) : "没有下一首"} disabled={busy || !next}
        onClick={() => step(1)}><ChevronRight aria-hidden="true" /></Button>
      {next && <span className="min-w-0 max-w-32 truncate text-xs text-muted-foreground"
        title={heading(setlist.titles.get(next))}>下一首：{heading(setlist.titles.get(next))}</span>}
    </>}
  </div>;
}

function pageCapacity() {
  const height = window.visualViewport?.height ?? window.innerHeight;
  return height < 355 ? 1 : height < 520 ? 2 : 5;
}

export function RehearsalSetlistDialog({ setlist, currentId, busy, openSong }: {
  setlist: Setlist;
  currentId?: string;
  busy: boolean;
  openSong: (id: string) => Promise<unknown>;
}) {
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<{ query: string; rows: LibrarySummary[]; failed: boolean }>();
  const [page, setPage] = useState(0);
  const [capacity, setCapacity] = useState(pageCapacity);
  const [opening, setOpening] = useState(false);
  const locked = busy || opening;
  const term = query.trim();
  const ids = setlist.ids;
  const pages = Math.max(1, Math.ceil(ids.length / capacity));
  const shownPage = Math.min(page, pages - 1);
  const shownRows = ids.slice(shownPage * capacity, (shownPage + 1) * capacity);

  useEffect(() => {
    const adjust = () => setCapacity(pageCapacity());
    window.addEventListener("resize", adjust);
    window.visualViewport?.addEventListener("resize", adjust);
    return () => {
      window.removeEventListener("resize", adjust);
      window.visualViewport?.removeEventListener("resize", adjust);
    };
  }, []);

  useEffect(() => {
    if (!adding || !term) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void invoke<LibrarySummary[]>("search_library", { query: term, favoritesOnly: false, category: null }).then((rows) => {
        if (!cancelled) setResults({ query: term, rows, failed: false });
      }).catch(() => {
        if (!cancelled) setResults({ query: term, rows: [], failed: true });
      });
    }, 140);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [adding, term]);

  function close() { if (!locked) setlist.setOpen(false); }
  function add(id: string) {
    if (!setlist.add(id)) return;
    setAdding(false);
    setQuery("");
    setResults(undefined);
    setPage(Math.floor(ids.length / capacity));
  }
  async function choose(id: string) {
    if (locked || !setlist.ready || !setlist.titles.has(id)) return;
    if (id === currentId) { close(); return; }
    setOpening(true);
    try {
      if (await openSong(id)) setlist.setOpen(false);
    } finally { setOpening(false); }
  }
  function move(id: string, delta: -1 | 1) {
    const to = ids.indexOf(id) + delta;
    if (setlist.move(id, delta)) setPage(Math.floor(to / capacity));
  }
  const hits = results?.query === term ? results.rows.filter(({ id }) => !ids.includes(id)) : undefined;

  return <StudioDialog label="排练曲单" className="android-tool-dialog" close={close}>
    <section className="grid min-w-0 gap-2 bg-card p-3" aria-label="排练曲单">
      <div className="flex items-center justify-between gap-2">
        <h2 className="m-0 flex items-center gap-1.5 text-sm font-bold"><ListMusic className="size-4" aria-hidden="true" />排练曲单</h2>
        <Button type="button" size="sm" variant="ghost" disabled={locked} onClick={close}>关闭</Button>
      </div>
      {adding ? <>
        <div className="flex min-w-0 items-center gap-1.5">
          <Button type="button" size="sm" variant="ghost" disabled={locked} onClick={() => setAdding(false)}><ChevronLeft />返回曲单</Button>
          <div className="relative min-w-0 flex-1"><Search className="pointer-events-none absolute left-2 top-2.5 size-4 text-muted-foreground" aria-hidden="true" />
            <Input aria-label="搜索要加入的歌曲" className="h-9 pl-8" value={query} maxLength={100}
              placeholder="搜曲名或原唱" onChange={(event) => setQuery(event.target.value)} /></div>
        </div>
        {!term ? <p className="m-0 text-xs text-muted-foreground">在本机曲库里搜索，加入后不会自动打开或播放。</p>
          : results?.query === term && results.failed ? <p role="alert" className="m-0 text-xs text-destructive">无法搜索曲库，请稍后再试。</p>
          : !hits ? <p role="status" className="m-0 text-xs text-muted-foreground">正在搜索…</p>
          : !hits.length ? <p className="m-0 text-xs text-muted-foreground">没有可加入的匹配曲谱。试试别的关键词。</p>
          : <ul className="m-0 grid list-none gap-1 p-0">
            {hits.slice(0, Math.min(4, capacity)).map((row) => <li key={row.id} className="min-w-0">
              <Button type="button" className="w-full justify-between text-left" variant="outline" size="sm" disabled={locked}
                onClick={() => add(row.id)}><span className="min-w-0 truncate">{heading(row.title)}{row.artist ? ` · ${row.artist}` : ""}</span><Plus aria-hidden="true" /></Button>
            </li>)}
            {hits.length > Math.min(4, capacity) && <li className="text-xs text-muted-foreground">继续输入关键词，缩小搜索范围。</li>}
          </ul>}
      </> : <>
        <p className="m-0 text-xs text-muted-foreground">顺序只保存在本机。手动切歌，不会自动播放。</p>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button type="button" size="sm" variant={setlist.active ? "secondary" : "default"} aria-pressed={setlist.active}
            disabled={locked || (!setlist.active && (!setlist.ready || !setlist.titles.size))}
            onClick={() => setlist.setEnabled(!setlist.active)}>{setlist.active ? "退出按曲单切歌" : "按曲单切歌"}</Button>
          <Button type="button" size="sm" variant="outline" disabled={locked || ids.length >= REHEARSAL_LIMIT}
            onClick={() => setAdding(true)}><Plus aria-hidden="true" />添加曲目</Button>
          {currentId && <Button type="button" size="sm" variant="ghost"
            disabled={locked || ids.includes(currentId) || ids.length >= REHEARSAL_LIMIT} onClick={() => add(currentId)}>
            {ids.includes(currentId) ? "当前曲已加入" : "加入当前曲"}
          </Button>}
        </div>
        {setlist.failed && <div className="flex items-center gap-2"><p role="alert" className="m-0 text-xs text-destructive">暂时无法核对曲库。</p>
          <Button type="button" size="sm" variant="outline" disabled={locked} onClick={setlist.retry}>重试</Button></div>}
        {!ids.length ? <p className="m-0 rounded-lg bg-secondary/65 p-2 text-xs text-muted-foreground">曲单还没有歌曲。可以加入当前曲，也可以搜索本机曲库。</p> :
          <ol start={shownPage * capacity + 1} className="m-0 grid min-w-0 list-none gap-1 p-0">
            {shownRows.map((id, index) => {
              const ordinal = shownPage * capacity + index + 1;
              const name = setlist.titles.get(id);
              const missing = setlist.ready && name === undefined;
              const label = missing ? "曲库中找不到" : name === undefined ? "正在核对…" : heading(name);
              return <li key={id} className="flex min-w-0 items-center gap-1 rounded-md border border-border px-1 py-0.5">
                <span className="w-5 shrink-0 text-center text-xs tabular-nums text-muted-foreground">{ordinal}</span>
                <Button type="button" size="sm" variant={id === currentId ? "secondary" : "ghost"} aria-current={id === currentId ? "true" : undefined}
                  disabled={locked || !setlist.ready || missing} className="min-w-0 flex-1 justify-start px-1 text-xs" title={label}
                  onClick={() => void choose(id)}><span className="truncate">{label}</span></Button>
                <Button type="button" size="sm" variant="ghost" className="h-8 w-8 shrink-0 p-0" aria-label={`上移第 ${ordinal} 首`}
                  disabled={locked || ordinal <= 1} onClick={() => move(id, -1)}><ArrowUp aria-hidden="true" /></Button>
                <Button type="button" size="sm" variant="ghost" className="h-8 w-8 shrink-0 p-0" aria-label={`下移第 ${ordinal} 首`}
                  disabled={locked || ordinal >= ids.length} onClick={() => move(id, 1)}><ArrowDown aria-hidden="true" /></Button>
                <Button type="button" size="sm" variant="ghost" className="h-8 w-8 shrink-0 p-0" aria-label={`从曲单移除第 ${ordinal} 首`}
                  disabled={locked} onClick={() => { if (setlist.remove(id)) setPage(Math.max(0, Math.min(shownPage, Math.ceil((ids.length - 1) / capacity) - 1))); }}><X aria-hidden="true" /></Button>
              </li>;
            })}
          </ol>}
        {pages > 1 && <div className="flex items-center justify-between gap-1">
          <Button type="button" size="sm" variant="ghost" disabled={locked || shownPage <= 0} onClick={() => setPage(shownPage - 1)}>上一页</Button>
          <span className="text-xs tabular-nums text-muted-foreground">{shownPage + 1} / {pages} 页 · 共 {ids.length} 首</span>
          <Button type="button" size="sm" variant="ghost" disabled={locked || shownPage + 1 >= pages} onClick={() => setPage(shownPage + 1)}>下一页</Button>
        </div>}
      </>}
    </section>
  </StudioDialog>;
}
