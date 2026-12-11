import { invoke } from "@tauri-apps/api/core";
import { confirm, save } from "@tauri-apps/plugin-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import { FolderOpen, Maximize2, Minimize2, Redo2, Star, Undo2, ZoomIn, ZoomOut } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import { Backing } from "@/components/backing";
import { AiImport } from "@/components/ai-import";
import { HarmonyAssistant } from "@/components/harmony-assistant";
import { Metronome } from "@/components/metronome";
import { ScoreEditor } from "@/components/score-editor";
import { ScorePlayhead } from "@/components/score-playhead";
import { ScoreDetails } from "@/components/score-details";
import { SharePanel } from "@/components/share-panel";
import { TabEditor } from "@/components/tab-editor";
import { Tuner } from "@/components/tuner";
import { TheoryStudio } from "@/components/theory-studio";
import type { CapoRecommendation } from "@/harmony";
import { exportScoreMidi } from "@/midi-export";
import { embedScoreInPng } from "@/share-code";
import { decodeScoreFromImageBytes } from "@/share-card";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import type { GuitarProImport } from "@/guitar-pro";
import { canvasPng, renderPdf } from "@/print";
import { drawScore, hitTestScore, layoutScore } from "@/score";
import { useSession, type BackingInfo, type OpenScore, type ScoreState } from "@/session";

type LibrarySummary = { id: string; title: string; artist: string; category: string; favorite: boolean };

function takeFile(event: ChangeEvent<HTMLInputElement>) {
  const file = event.currentTarget.files?.item(0);
  event.currentTarget.value = "";
  return file;
}

async function upload(file: File, limit: number) {
  if (file.size > limit * 1024 * 1024) throw new Error(`文件超过 ${limit} MiB。`);
  return file.arrayBuffer();
}

function namedUpload(name: string, bytes: ArrayBuffer) {
  const prefix = new TextEncoder().encode(name.replaceAll("\0", ""));
  const payload = new Uint8Array(prefix.length + 1 + bytes.byteLength);
  payload.set(prefix);
  payload.set(new Uint8Array(bytes), prefix.length + 1);
  return payload;
}

export function App() {
  const current = useSession((state) => state.current);
  const score = current?.score;
  const [status, setStatus] = useState({ text: "请选择曲谱、练琴包或 LRC / TXT 歌词文件。", error: false });
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [query, setQuery] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [category, setCategory] = useState("");
  const [categories, setCategories] = useState<string[]>([]);
  const [rows, setRows] = useState<LibrarySummary[]>([]);
  const [libraryVersion, setLibraryVersion] = useState(0);
  const [openedVersion, setOpenedVersion] = useState(0);
  const [metronomeVersion, setMetronomeVersion] = useState(0);
  const [a4, setA4] = useState(false);
  const [page, setPage] = useState(0);
  const [guitarPro, setGuitarPro] = useState<GuitarProImport>();
  const [drawer, setDrawer] = useState<"none" | "ai" | "tuner" | "theory" | "harmony" | "share">("none");
  const [sidebarTab, setSidebarTab] = useState<"library" | "score" | "tab" | "details">("library");
  const [focusLine, setFocusLine] = useState<{ index: number; seq: number }>();
  const [focusMode, setFocusMode] = useState(false);
  const [zoom, setZoom] = useState(100);
  const toggleDrawer = (target: "ai" | "tuner" | "theory" | "harmony" | "share") =>
    setDrawer((prev) => prev === target ? "none" : target);
  const layout = useMemo(() => score ? layoutScore(document.createElement("canvas"), score) : undefined, [score]);
  const paged = !!layout && (a4 || !layout.fitsPng);
  const pageIndex = layout ? Math.min(page, layout.pages.length - 1) : 0;

  const message = useCallback((text: string, error = false) => setStatus({ text, error }), []);
  const refreshLibrary = () => setLibraryVersion((version) => version + 1);

  useEffect(() => {
    let cancelled = false;
    void invoke<string[]>("list_library_categories").then((items) => {
      if (cancelled) return;
      setCategories(items);
      setCategory((selected) => items.includes(selected) ? selected : "");
    }).catch((error) => {
      if (!cancelled) message(String(error), true);
    });
    return () => { cancelled = true; };
  }, [libraryVersion, message]);

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const results = await invoke<LibrarySummary[]>("search_library", { query, favoritesOnly, category: category || null });
        if (!cancelled) setRows(results);
      } catch (error) {
        if (!cancelled) message(String(error), true);
      }
    }, query ? 150 : 0);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [query, favoritesOnly, category, libraryVersion, message]);

  useLayoutEffect(() => {
    if (!layout || !canvas.current) return;
    drawScore(canvas.current, layout, paged ? pageIndex : undefined);
  }, [layout, paged, pageIndex]);

  const perform = useCallback(async <T,>(action: () => Promise<T>): Promise<T | undefined> => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      return await action();
    } catch (error) {
      message(String(error), true);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [message]);

  const mutate = useCallback((command: string, args: Record<string, unknown>, feedback: string | ((edited: ScoreState) => string)) => {
    return perform(async () => {
      const selected = useSession.getState().current;
      if (!selected) return;
      const edited = await invoke<ScoreState>(command, { id: selected.id, revision: selected.revision, ...args });
      useSession.getState().acceptEdit(selected.id, edited);
      message(typeof feedback === "string" ? feedback : feedback(edited));
      setLibraryVersion((version) => version + 1);
      return edited.score;
    });
  }, [message, perform]);

  const history = useCallback((action: "undo" | "redo") => {
    const state = useSession.getState().current?.history;
    if (action === "undo" ? !state?.canUndo : !state?.canRedo) return;
    void mutate("move_score_history", { action }, action === "undo" ? "已撤销谱面编辑。" : "已重做谱面编辑。");
  }, [mutate]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key === "Escape") {
        setDrawer("none");
        return;
      }
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "f") {
        event.preventDefault();
        setFocusMode(false);
        setSidebarTab("library");
        requestAnimationFrame(() => document.getElementById("library-query")?.focus());
        return;
      }
      if (key === "=" || key === "+") {
        event.preventDefault();
        setZoom((z) => Math.min(150, z + 10));
        return;
      }
      if (key === "-") {
        event.preventDefault();
        setZoom((z) => Math.max(70, z - 10));
        return;
      }
      if (key === "0") {
        event.preventDefault();
        setZoom(100);
        return;
      }
      if (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable]")) return;
      if (key !== "z" && key !== "y") return;
      event.preventDefault();
      history(key === "y" || event.shiftKey ? "redo" : "undo");
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [history]);

  function open(opened: OpenScore) {
    setPage(0);
    setOpenedVersion((version) => version + 1);
    useSession.getState().open(opened);
  }

  function importScore(event: ChangeEvent<HTMLInputElement>) {
    const file = takeFile(event);
    if (!file) return;
    void perform(async () => {
      setGuitarPro(undefined);
      if (/\.(gp[345]|gpx|gp)$/i.test(file.name)) {
        const bytes = await upload(file, 16);
        const { loadGuitarPro } = await import("@/guitar-pro");
        const imported = loadGuitarPro(bytes, file.name);
        if (imported.tracks.length === 1) await importGuitarProTrack(imported, 0);
        else {
          setGuitarPro(imported);
          message("请选择要导入的 Guitar Pro 轨道。");
        }
        return;
      }
      if (/\.(png|jpe?g|webp)$/i.test(file.name)) {
        const bytes = new Uint8Array(await upload(file, 32));
        const extracted = await decodeScoreFromImageBytes(bytes, file.type || "image/png");
        open(await invoke<OpenScore>("import_score", new TextEncoder().encode(JSON.stringify(extracted))));
        message(`已从图片还原曲谱《${extracted.Title || file.name}》，并存入曲库。`);
        refreshLibrary();
        return;
      }
      const lyric = /\.(lrc|txt)$/i.test(file.name);
      const bytes = await upload(file, lyric ? 2 : 64);
      if (lyric) {
        open(await invoke<OpenScore>("import_lyrics", namedUpload(file.name.slice(0, -4), bytes)));
      } else {
        open(await invoke<OpenScore>("import_score", bytes));
      }
      message(`已打开 ${file.name}，并存入曲库。`);
      refreshLibrary();
    });
  }

  async function importGuitarProTrack(imported: GuitarProImport, index: number) {
    const { convertGuitarPro } = await import("@/guitar-pro");
    const { bytes, warnings } = convertGuitarPro(imported, imported.tracks[index]);
    open(await invoke<OpenScore>("import_score", bytes));
    setGuitarPro(undefined);
    refreshLibrary();
    message([`已导入 ${imported.name}，并存入曲库。`, ...warnings].join(" "));
  }

  function attachBacking(event: ChangeEvent<HTMLInputElement>) {
    const file = takeFile(event);
    if (!file) return;
    void perform(async () => {
      const selected = useSession.getState().current;
      if (!selected) return;
      const bytes = await upload(file, 64);
      const updated = await invoke<OpenScore>("attach_backing", namedUpload(file.name, bytes), {
        headers: { "x-score-id": selected.id, "x-score-revision": String(selected.revision) },
      });
      useSession.getState().open(updated);
      setOpenedVersion((version) => version + 1);
      message("伴奏已保存到曲库。");
    });
  }

  function importBackup(event: ChangeEvent<HTMLInputElement>) {
    const file = takeFile(event);
    if (!file) return;
    void perform(async () => {
      const result = await invoke<{ added: number; skipped: number; backing_tracks: number }>(
        "import_legacy_library", await upload(file, 128),
      );
      const tracks = result.backing_tracks ? `。其中 ${result.backing_tracks} 条旧伴奏可通过练琴包导入` : "";
      message(`已导入 ${result.added} 首，跳过 ${result.skipped} 首已导入曲谱${tracks}。`);
      refreshLibrary();
    });
  }

  function exportLibraryBackup() {
    void perform(async () => {
      const path = await save({
        defaultPath: "stringnote-backup.zip",
        filters: [{ name: "弦笺整库备份", extensions: ["zip"] }],
      });
      if (!path) return;
      const archive = await invoke<ArrayBuffer>("export_library_backup");
      await writeFile(path, new Uint8Array(archive));
      message("已导出整库备份。");
    });
  }

  function restoreLibraryBackup(event: ChangeEvent<HTMLInputElement>) {
    const file = takeFile(event);
    if (!file) return;
    void perform(async () => {
      if (!await confirm("恢复备份将替换当前曲库。是否继续？", { title: "恢复整库备份", kind: "warning" })) return;
      const result = await invoke<{ songs: number; assets: number }>(
        "restore_library_backup", await upload(file, 512),
      );
      useSession.getState().clear();
      setOpenedVersion((version) => version + 1);
      setPage(0);
      message(`已恢复整库备份：${result.songs} 首曲谱、${result.assets} 份伴奏资源。`);
      refreshLibrary();
    });
  }

  function openLibraryScore(id: string) {
    void perform(async () => {
      open(await invoke<OpenScore>("open_library_score", { id }));
      message("已打开曲库曲谱。");
    });
  }

  function exportFile(extension: "xianpu.json" | "xianpu.zip" | "png" | "pdf" | "mid") {
    void perform(async () => {
      if (!current || !layout || (extension === "png" && !layout.fitsPng)) return;
      const title = current.score.Title.trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/, "");
      const filters = { "xianpu.json": { name: "弦笺曲谱", extensions: ["json"] },
        "xianpu.zip": { name: "弦笺练琴包", extensions: ["zip"] },
        png: { name: "PNG", extensions: ["png"] }, pdf: { name: "PDF", extensions: ["pdf"] },
        mid: { name: "标准 MIDI", extensions: ["mid"] } };
      const path = await save({ defaultPath: `${title || "弦笺曲谱"}.${extension}`, filters: [filters[extension]] });
      if (!path) return;
      let bytes: Uint8Array;
      if (extension === "pdf") {
        bytes = await renderPdf(layout, (index) => message(`正在生成第 ${index} / ${layout.pages.length} 页…`));
      } else if (extension === "png") {
        const output = document.createElement("canvas");
        drawScore(output, layout);
        const rawPng = new Uint8Array(await (await canvasPng(output)).arrayBuffer());
        bytes = await embedScoreInPng(rawPng, current.score);
      } else if (extension === "mid") {
        bytes = exportScoreMidi(current.score);
      } else if (extension === "xianpu.zip") {
        const archive = await invoke<ArrayBuffer>("export_practice_pack", { id: current.id, revision: current.revision });
        bytes = new Uint8Array(archive);
      } else {
        const json = await invoke<string>("export_score", { id: current.id, revision: current.revision });
        bytes = new TextEncoder().encode(json);
      }
      await writeFile(path, bytes);
      message({ "xianpu.json": "已导出曲谱。", "xianpu.zip": "已导出练琴包。",
        png: "已导出高清 PNG（含隐形曲谱数据）。", pdf: "已导出 A4 PDF。", mid: "已导出标准 MIDI 文件。" }[extension]);
    });
  }

  return (
    <>
      <header className="app-header">
        <h1>弦笺</h1>
        <Button type="button" variant="outline" disabled={busy} onClick={() => void perform(async () => {
          open(await invoke<OpenScore>("create_score"));
          setQuery("");
          setFavoritesOnly(false);
          setCategory("");
          refreshLibrary();
          message("已新建曲谱。");
        })}>新建曲谱</Button>
        <Button asChild><label className="picker"><FolderOpen aria-hidden="true" />导入曲谱
          <Input id="file" type="file" aria-label="导入曲谱、歌词或名片卡图片" accept=".json,.zip,.lrc,.txt,.gp3,.gp4,.gp5,.gpx,.gp,.png,.jpg,.jpeg,.webp" disabled={busy} onChange={importScore} />
        </label></Button>
        <Button type="button" variant="outline" disabled={busy} aria-expanded={drawer === "ai"}
          onClick={() => toggleDrawer("ai")}>AI 识谱与编排</Button>
        <Button type="button" variant="outline" disabled={busy} aria-expanded={drawer === "share"}
          onClick={() => toggleDrawer("share")}>口令分享</Button>
        {current && <Button type="button" variant="outline" disabled={busy} aria-expanded={drawer === "harmony"}
          onClick={() => toggleDrawer("harmony")}>选调/和声</Button>}
        <Button type="button" variant="outline" aria-expanded={drawer === "tuner"}
          onClick={() => toggleDrawer("tuner")}>调音器</Button>
        <Button type="button" variant="outline" aria-expanded={drawer === "theory"}
          onClick={() => toggleDrawer("theory")}>乐理指板</Button>
        {current && <Button variant="outline" asChild><label className="picker">
          {current.backing ? "更换伴奏" : "添加伴奏"}
          <Input type="file" aria-label={current.backing ? "更换伴奏" : "添加伴奏"} accept=".wav,.mp3,.flac,.ogg,.m4a,.mp4"
            disabled={busy} onChange={attachBacking} />
        </label></Button>}
        <Button id="undo" variant="outline" disabled={busy || !current?.history.canUndo} onClick={() => history("undo")}
          title="Ctrl/⌘ + Z" aria-keyshortcuts="Control+Z Meta+Z"><Undo2 aria-hidden="true" />撤销</Button>
        <Button id="redo" variant="outline" disabled={busy || !current?.history.canRedo} onClick={() => history("redo")}
          title="Ctrl/⌘ + Y" aria-keyshortcuts="Control+Y Meta+Y Control+Shift+Z Meta+Shift+Z"><Redo2 aria-hidden="true" />重做</Button>
        <Button id="save-score" variant="outline" disabled={busy || !current} onClick={() => exportFile("xianpu.json")}>导出曲谱</Button>
        <Button id="save-png" variant="outline" disabled={busy || !layout?.fitsPng} onClick={() => exportFile("png")}>导出 PNG</Button>
        <Button id="save-pdf" variant="outline" disabled={busy || !layout} onClick={() => exportFile("pdf")}>导出 PDF</Button>
        <Button id="save-midi" variant="outline" disabled={busy || !current} onClick={() => exportFile("mid")}>导出 MIDI</Button>
        <Button id="toggle-focus" type="button" variant={focusMode ? "default" : "outline"} aria-pressed={focusMode}
          onClick={() => setFocusMode((v) => !v)} title="隐藏侧栏，进入专注练琴宽屏视图">
          {focusMode ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
          {focusMode ? "退出专注" : "专注练琴"}
        </Button>
      </header>
      <p id="status" role="status" className={status.error ? "error" : undefined}>{status.text}</p>

      {drawer === "tuner" && <Tuner onClose={() => setDrawer("none")} />}
      {drawer === "share" && <SharePanel score={current?.score} busy={busy} close={() => setDrawer("none")} message={message}
        onImport={(incoming) => {
          void perform(async () => {
            const bytes = new TextEncoder().encode(JSON.stringify(incoming));
            open(await invoke<OpenScore>("import_score", bytes));
            refreshLibrary();
            message(`已从分享口令导入《${incoming.Title || "未命名歌曲"}》。`);
          });
        }} />}
      {drawer === "harmony" && current && <HarmonyAssistant score={current.score} busy={busy}
        close={() => setDrawer("none")}
        onApplyCapo={(rec: CapoRecommendation) => {
          void perform(async () => {
            const selected = useSession.getState().current;
            if (!selected) return;
            const transposed = await invoke<ScoreState>("transpose_score", {
              id: selected.id, revision: selected.revision, edit: { kind: "byKey", targetKey: rec.playKey },
            });
            useSession.getState().acceptEdit(selected.id, transposed);
            const detailed = await invoke<ScoreState>("edit_score_details", {
              id: selected.id, revision: transposed.revision,
              details: {
                title: transposed.score.Title,
                artist: transposed.score.Artist ?? "",
                category: transposed.score.Category ?? "",
                originalKey: transposed.score.OriginalKey ?? "",
                capo: rec.capo,
                bpm: transposed.score.Bpm ?? 72,
              },
            });
            useSession.getState().acceptEdit(selected.id, detailed);
            setLibraryVersion((version) => version + 1);
            message(`已切换为 ${rec.playKey} 调指法 · 变调夹 ${rec.capo} 品（可撤销）。`);
          });
        }} />}
      {drawer === "theory" && <TheoryStudio close={() => setDrawer("none")} message={message} saveDrill={(drill) => {
        void perform(async () => {
          const bytes = new TextEncoder().encode(JSON.stringify(drill));
          open(await invoke<OpenScore>("import_score", bytes));
          refreshLibrary();
          message("练习六线谱已存入曲库。");
        });
      }} />}
      {drawer === "ai" && <AiImport busy={busy} scoreId={current?.id} revision={current?.revision} close={() => setDrawer("none")}
        message={message} importScore={(incoming, append, preserveIntro) => {
          if (append) {
            void mutate("append_ai_score", { incoming, preserveIntro }, "已追加谱面，可撤销。");
          } else {
            void perform(async () => {
              const bytes = new TextEncoder().encode(JSON.stringify(incoming));
              open(await invoke<OpenScore>("import_score", bytes));
              refreshLibrary();
              message("已导入 AI 识谱结果，并存入曲库。");
            });
          }
        }} />}
      {guitarPro && <form className="guitar-pro-track" onSubmit={(event) => {
        event.preventDefault();
        const index = Number(new FormData(event.currentTarget).get("track"));
        void perform(() => importGuitarProTrack(guitarPro, index));
      }}>
        <label>Guitar Pro 轨道 <NativeSelect name="track" disabled={busy}>
          {guitarPro.tracks.map((staff, index) => <option key={index} value={index}>
            {staff.track.index + 1} · {staff.track.name.trim() || "吉他"} · {staff.bars.length} 小节
          </option>)}
        </NativeSelect></label>
        <Button type="submit" disabled={busy}>导入轨道</Button>
        <Button type="button" variant="outline" disabled={busy} onClick={() => {
          setGuitarPro(undefined);
          message("已取消 Guitar Pro 导入。");
        }}>取消</Button>
      </form>}
      <Metronome key={`${openedVersion}-${metronomeVersion}`} scoreBpm={score?.Bpm} message={message} />
      {current?.backing && <Backing key={openedVersion} info={current.backing} message={message}
        scoreId={current.id} revision={current.revision} sections={current.score.TabSections}
        onSyncedClick={() => setMetronomeVersion((version) => version + 1)}
        saveSettings={(bpm, syncOffset, loopRange) => void perform(async () => {
          const selected = useSession.getState().current;
          if (!selected) return;
          const [revision, backing] = await invoke<[number, BackingInfo]>("save_practice_settings", {
            id: selected.id, revision: selected.revision, bpm, syncOffset, loopRange,
          });
          useSession.getState().open({ ...selected, revision, backing });
          message("已保存练琴设置。");
        })}
        exportPack={() => exportFile("xianpu.zip")} exportDisabled={busy} />}
      <main className={focusMode ? "focus-mode" : undefined}>
        {!focusMode && <div className="sidebar">
          <nav className="sidebar-tabs" aria-label="侧栏切换">
            <Button type="button" size="sm" variant={sidebarTab === "library" ? "default" : "outline"}
              onClick={() => setSidebarTab("library")}>曲库</Button>
            {current && <>
              <Button type="button" size="sm" variant={sidebarTab === "score" ? "default" : "outline"}
                onClick={() => setSidebarTab("score")}>词/和弦</Button>
              <Button type="button" size="sm" variant={sidebarTab === "tab" ? "default" : "outline"}
                onClick={() => setSidebarTab("tab")}>六线谱</Button>
              <Button type="button" size="sm" variant={sidebarTab === "details" ? "default" : "outline"}
                onClick={() => setSidebarTab("details")}>信息</Button>
            </>}
          </nav>
          {sidebarTab === "library" && <Card id="library" className="panel">
            <h2>曲库</h2>
            <label htmlFor="library-query">搜索曲库</label>
            <Input id="library-query" type="search" value={query} placeholder="歌名、歌词或和弦"
              onChange={(event) => setQuery(event.target.value)} />
            <label htmlFor="library-category">分类筛选</label>
            <NativeSelect id="library-category" value={category} onChange={(event) => setCategory(event.target.value)}>
              <option value="">所有分类</option>
              {categories.map((item) => <option key={item} value={item}>{item}</option>)}
            </NativeSelect>
            <label className="check"><Input type="checkbox" checked={favoritesOnly}
              onChange={(event) => setFavoritesOnly(event.target.checked)} />只看收藏</label>
            {current && <Button type="button" variant="outline" aria-pressed={!!score?.Favorite}
              disabled={busy} onClick={() => void mutate("set_score_favorite", { favorite: !score?.Favorite },
                score?.Favorite ? "已取消收藏。" : "已收藏曲谱。")}>
              <Star aria-hidden="true" fill={score?.Favorite ? "currentColor" : "none"} />收藏当前曲谱
            </Button>}
            <ul id="library-results" aria-label="曲库搜索结果">
              {rows.length ? rows.map((row) => <li key={row.id}>
                <Button variant="ghost" type="button" disabled={busy}
                  aria-current={row.id === current?.id} onClick={() => openLibraryScore(row.id)}>
                  <span className="inline-flex items-center gap-1">
                    {row.favorite && <Star fill="currentColor" aria-label="已收藏" role="img" />}
                    {row.title || "未命名歌曲"}
                  </span>
                  <small>{[row.artist, row.category].filter(Boolean).join(" · ")}</small>
                </Button>
              </li>) : <li>{query.trim() || favoritesOnly || category ? "没有匹配曲谱。" : "曲库暂无曲谱。"}</li>}
            </ul>
            <Button variant="outline" asChild><label className="picker backup-picker">导入旧版曲库备份
              <Input id="legacy-backup" type="file" aria-label="导入旧版曲库备份" accept=".db" disabled={busy}
                onChange={importBackup} />
            </label></Button>
            <div className="flex flex-wrap gap-2">
              <Button id="export-library-backup" type="button" variant="outline" disabled={busy}
                onClick={exportLibraryBackup}>导出整库备份</Button>
              <Button variant="outline" asChild><label className="picker backup-picker">恢复整库备份
                <Input id="restore-library-backup" type="file" aria-label="恢复整库备份" accept=".zip" disabled={busy}
                  onChange={restoreLibraryBackup} />
              </label></Button>
            </div>
          </Card>}
          {current && sidebarTab === "details" &&
            <ScoreDetails key={`details-${openedVersion}`} score={current.score} busy={busy}
              saveDetails={(details) => void mutate("edit_score_details", { details }, "已保存曲谱信息。")} />}
          {current && sidebarTab === "score" &&
            <ScoreEditor key={`score-${openedVersion}`} score={current.score} busy={busy} focusLine={focusLine}
              editLyric={(lineIndex, text, alternate) => void mutate("edit_lyric", { lineIndex, text, alternate }, "已修改歌词。")}
              editStructure={(edit) => mutate("edit_lyric_structure", { edit }, {
                insert: "已插入歌词行。", remove: "已删除歌词行。", setPartTitle: "已更新段落标题。",
                swapParts: "已调整段落顺序。",
              }[edit.kind])}
              editChord={(lineIndex, edit) => void mutate("edit_chord", { lineIndex, edit },
                edit.kind === "remove" ? "已删除和弦。" : "已保存和弦。")}
              moveChord={(lineIndex, chordIndex, position, beforeChar) =>
                void mutate("move_chord", { lineIndex, chordIndex, position, beforeChar }, "已移动和弦。")}
              transpose={(edit) => void mutate("transpose_score", { edit }, ({ score: edited }) =>
                `已移调至 ${edited.SelectedKey}。`)} />}
          {current && sidebarTab === "tab" &&
            <TabEditor key={`tab-${openedVersion}`} score={current.score} busy={busy}
              message={message}
              startPreview={(section, bpm, tone) => perform(async () => {
                await invoke("start_tab_preview", { id: current.id, revision: current.revision, section, bpm, tone });
                return true as const;
              })}
              stopPreview={() => perform(async () => {
                await invoke("stop_tab_preview");
                return true as const;
              })}
              editTab={(edit) => mutate("edit_tab", { edit }, "已保存六线谱。")} />}
        </div>}
        <section id="paper" hidden={!current} aria-label="谱面预览">
          <div className="paper-toolbar">
            <Button id="toggle-a4" type="button" size="sm" variant="outline" disabled={busy || !layout?.fitsPng} aria-pressed={paged}
              onClick={() => setA4(!a4)}>{paged && layout?.fitsPng ? "连续预览" : "A4 分页"}</Button>
            {paged && <nav id="a4-controls" aria-label="A4 分页">
              <Button id="a4-previous" type="button" size="sm" variant="outline" disabled={pageIndex === 0}
                onClick={() => setPage(pageIndex - 1)}>上一页</Button>
              <output id="a4-page" aria-live="polite">{layout ? `${pageIndex + 1} / ${layout.pages.length}` : ""}</output>
              <Button id="a4-next" type="button" size="sm" variant="outline" disabled={!layout || pageIndex >= layout.pages.length - 1}
                onClick={() => setPage(pageIndex + 1)}>下一页</Button>
            </nav>}
            <div className="paper-zoom">
              <Button type="button" size="sm" variant="outline" disabled={zoom <= 70} title="Ctrl/⌘ + -"
                onClick={() => setZoom((z) => Math.max(70, z - 10))}><ZoomOut aria-hidden="true" /></Button>
              <Button type="button" size="sm" variant="ghost" title="Ctrl/⌘ + 0 重置 100%"
                onClick={() => setZoom(100)}>{zoom}%</Button>
              <Button type="button" size="sm" variant="outline" disabled={zoom >= 150} title="Ctrl/⌘ + +"
                onClick={() => setZoom((z) => Math.min(150, z + 10))}><ZoomIn aria-hidden="true" /></Button>
            </div>
          </div>
          <div className="score-viewport">
            <div className="score-preview" style={{ width: `${zoom}%` }}>
              <canvas ref={canvas} id="score" role="img" onClick={(event) => {
                if (!layout) return;
                const rect = event.currentTarget.getBoundingClientRect();
                if (rect.height <= 0) return;
                const hit = hitTestScore(layout, (event.clientY - rect.top) / rect.height, paged ? pageIndex : undefined);
                if (!hit) return;
                setFocusMode(false);
                if (hit.kind === "line") {
                  setSidebarTab("score");
                  setFocusLine((prev) => ({ index: hit.lineIndex, seq: (prev?.seq ?? 0) + 1 }));
                } else {
                  setSidebarTab("tab");
                }
              }} />
              {layout && <ScorePlayhead layout={layout} page={paged ? pageIndex : undefined} />}
            </div>
          </div>
        </section>
      </main>
    </>
  );
}
