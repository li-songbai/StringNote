import { invoke } from "@tauri-apps/api/core";
import { confirm, save } from "@tauri-apps/plugin-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import {
  BookOpen, Compass, Download, Flame, FolderOpen, Guitar, Maximize2, Minimize2,
  Music, PenLine, Plus, Redo2, Share2, Sparkles, Star, Undo2, Upload, ZoomIn, ZoomOut,
} from "lucide-react";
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
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import type { GuitarProImport } from "@/guitar-pro";
import type { CapoRecommendation } from "@/harmony";
import { exportScoreMidi } from "@/midi-export";
import { canvasPng, renderPdf } from "@/print";
import { drawScore, hitTestScore, layoutScore } from "@/score";
import { diatonicChords } from "@/theory-groove";
import { parseKeyName } from "@/harmony";
import { useSession, type BackingInfo, type OpenScore, type ScoreState } from "@/session";
import { decodeScoreFromImageBytes } from "@/share-card";
import { embedScoreInPng } from "@/share-code";

type LibrarySummary = { id: string; title: string; artist: string; category: string; favorite: boolean };
type StudioMode = "compose" | "practice" | "drill" | "theory";
type ComposeTab = "none" | "score" | "tab" | "details";
type OverlayDrawer = "none" | "ai" | "tuner" | "harmony" | "share";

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
  const [status, setStatus] = useState({ text: "就绪 · 请选择曲谱或导入新曲目。", error: false });
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const importFileRef = useRef<HTMLInputElement>(null);
  const legacyDbRef = useRef<HTMLInputElement>(null);
  const restoreZipRef = useRef<HTMLInputElement>(null);
  const autoOpenedRef = useRef(false);

  const [query, setQuery] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [category, setCategory] = useState("");
  const [categories, setCategories] = useState<string[]>([]);
  const [rows, setRows] = useState<LibrarySummary[]>([]);
  const [libraryVersion, setLibraryVersion] = useState(0);
  const [openedVersion, setOpenedVersion] = useState(0);
  const [metronomeVersion, setMetronomeVersion] = useState(0);

  const [mode, setMode] = useState<StudioMode>("compose");
  const [composeTab, setComposeTab] = useState<ComposeTab>("none");
  const [focusLine, setFocusLine] = useState<{ index: number; seq: number }>();
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [practiceMetronomeOpen, setPracticeMetronomeOpen] = useState(false);
  const switchMode = (next: StudioMode) => {
    setMode(next);
    setSidebarOpen(next === "compose");
  };
  const [drawer, setDrawer] = useState<OverlayDrawer>("none");
  const [menu, setMenu] = useState<"none" | "import" | "export">("none");

  const [a4, setA4] = useState(false);
  const [page, setPage] = useState(0);
  const [zoom, setZoom] = useState(100);
  const [guitarPro, setGuitarPro] = useState<GuitarProImport>();

  const layout = useMemo(() => score ? layoutScore(document.createElement("canvas"), score) : undefined, [score]);
  const paged = !!layout && (a4 || !layout.fitsPng);
  const pageIndex = layout ? Math.min(page, layout.pages.length - 1) : 0;

  const message = useCallback((text: string, error = false) => setStatus({ text, error }), []);
  const refreshLibrary = () => setLibraryVersion((version) => version + 1);
  const toggleDrawer = (target: Exclude<OverlayDrawer, "none">) => {
    setMenu("none");
    setDrawer((prev) => prev === target ? "none" : target);
  };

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

  // Auto-open the first song on startup so the workspace isn't blank
  useEffect(() => {
    if (autoOpenedRef.current || current || !rows.length) return;
    autoOpenedRef.current = true;
    void invoke<OpenScore>("open_library_score", { id: rows[0].id }).then((opened) => {
      setPage(0);
      setOpenedVersion((v) => v + 1);
      useSession.getState().open(opened);
    }).catch(() => {});
  }, [rows, current]);

  useLayoutEffect(() => {
    if (!layout || !canvas.current || (mode !== "compose" && mode !== "practice")) return;
    drawScore(canvas.current, layout, paged ? pageIndex : undefined);
  }, [layout, paged, pageIndex, mode]);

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
        setMenu("none");
        return;
      }
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "f") {
        event.preventDefault();
        setSidebarOpen(true);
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
    if (mode === "drill" || mode === "theory") setMode("compose");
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
    setMenu("none");
    void perform(async () => {
      if (!current || !layout || (extension === "png" && !layout.fitsPng)) return;
      const title = current.score.Title.trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/, "");
      const filters = {
        "xianpu.json": { name: "弦笺曲谱", extensions: ["json"] },
        "xianpu.zip": { name: "弦笺练琴包", extensions: ["zip"] },
        png: { name: "PNG", extensions: ["png"] },
        pdf: { name: "PDF", extensions: ["pdf"] },
        mid: { name: "标准 MIDI", extensions: ["mid"] },
      };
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
      message({
        "xianpu.json": "已导出曲谱。",
        "xianpu.zip": "已导出练琴包。",
        png: "已导出高清 PNG（含隐形曲谱数据）。",
        pdf: "已导出 A4 PDF。",
        mid: "已导出标准 MIDI 文件。",
      }[extension]);
    });
  }

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-zinc-100 text-zinc-900">
      {/* Hidden global file inputs */}
      <input ref={importFileRef} id="file" type="file" hidden accept=".json,.zip,.lrc,.txt,.gp3,.gp4,.gp5,.gpx,.gp,.png,.jpg,.jpeg,.webp" onChange={importScore} />
      <input ref={legacyDbRef} id="legacy-backup" type="file" hidden accept=".db" onChange={importBackup} />
      <input ref={restoreZipRef} id="restore-library-backup" type="file" hidden accept=".zip" onChange={restoreLibraryBackup} />

      {/* Top Studio Header */}
      <header className="relative z-20 flex h-12 shrink-0 items-center justify-between gap-2 border-b border-zinc-200 bg-white px-3.5">
        <div className="flex items-center gap-1.5">
          <Button type="button" size="sm" variant="outline"
            className="h-8 rounded-full border-zinc-200 bg-zinc-50 px-3 text-xs font-semibold text-zinc-800 hover:bg-zinc-100"
            onClick={() => setSidebarOpen((v) => !v)}>
            <BookOpen className="size-3.5 text-[#236B46]" />曲库 ({rows.length})
          </Button>
          {!sidebarOpen && score?.Title && (
            <span className="max-w-[140px] truncate text-xs text-zinc-500">· {score.Title}</span>
          )}
          <div className="relative">
            <Button type="button" size="sm" variant="outline" disabled={busy}
              className="h-8 rounded-full border-[#C5E0CF] bg-[#EEF6F1] px-3 text-xs font-semibold text-[#236B46] hover:bg-[#E1EFE7]"
              onClick={() => setMenu((m) => m === "import" ? "none" : "import")}>
              <Plus className="size-3.5" />导入 ▾
            </Button>
            {menu === "import" && (
              <div className="absolute left-0 top-full mt-1.5 grid w-52 gap-1 rounded-xl border border-zinc-200 bg-white p-1.5 shadow-lg">
                <Button type="button" size="sm" variant="ghost" className="justify-start text-xs"
                  onClick={() => { setMenu("none"); importFileRef.current?.click(); }}>
                  <FolderOpen className="size-3.5 text-[#236B46]" />文件 (GP / LRC / JSON / PNG)
                </Button>
                <Button type="button" size="sm" variant="ghost" className="justify-start text-xs"
                  onClick={() => toggleDrawer("ai")}>
                  <Sparkles className="size-3.5 text-[#236B46]" />AI 识谱与编排
                </Button>
                <Button type="button" size="sm" variant="ghost" className="justify-start text-xs"
                  onClick={() => toggleDrawer("share")}>
                  <Share2 className="size-3.5 text-[#236B46]" />口令 / 二维码名片卡
                </Button>
                <Button type="button" size="sm" variant="ghost" className="justify-start text-xs"
                  onClick={() => { setMenu("none"); legacyDbRef.current?.click(); }}>
                  <Upload className="size-3.5 text-zinc-500" />导入旧版 .db 备份
                </Button>
              </div>
            )}
          </div>
          <Button id="undo" type="button" size="sm" variant="ghost" className="h-8 w-8 p-0 text-zinc-600"
            disabled={busy || !current?.history.canUndo}
            onClick={() => history("undo")} title="撤销 (Ctrl/⌘+Z)"><Undo2 className="size-3.5" /></Button>
          <Button id="redo" type="button" size="sm" variant="ghost" className="h-8 w-8 p-0 text-zinc-600"
            disabled={busy || !current?.history.canRedo}
            onClick={() => history("redo")} title="重做 (Ctrl/⌘+Y)"><Redo2 className="size-3.5" /></Button>
        </div>

        {/* 4-Mode Segmented Switcher (01-editor-workspace.png style) */}
        <nav aria-label="工作区模式" className="flex items-center gap-0.5 rounded-full border border-zinc-200/80 bg-zinc-100 p-0.5">
          {([
            { id: "compose", label: "写谱编曲", icon: PenLine },
            { id: "practice", label: "上琴练曲", icon: Music },
            { id: "drill", label: "每日练功", icon: Flame },
            { id: "theory", label: "扒谱与指板", icon: Compass },
          ] as const).map(({ id, label, icon: Icon }) => {
            const active = mode === id;
            return (
              <button key={id} type="button"
                onClick={() => switchMode(id)}
                className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-3 text-xs transition ${
                  active
                    ? "bg-white font-semibold text-zinc-900 shadow-xs"
                    : "font-medium text-zinc-500 hover:text-zinc-800"
                }`}>
                <Icon className={`size-3.5 ${active ? "text-[#236B46]" : ""}`} />{label}
              </button>
            );
          })}
        </nav>

        {/* Right Tools & Export */}
        <div className="flex items-center gap-1.5">
          {current && (
            <Button type="button" size="sm" variant={drawer === "harmony" ? "secondary" : "ghost"}
              className="h-8 px-2.5 text-xs text-zinc-700" disabled={busy}
              onClick={() => toggleDrawer("harmony")}>★ 选调/和声</Button>
          )}
          <div className="relative">
            <Button type="button" size="sm" disabled={busy || !current}
              className="h-8 rounded-full bg-zinc-900 px-3.5 text-xs font-medium text-white hover:bg-zinc-800"
              onClick={() => setMenu((m) => m === "export" ? "none" : "export")}>
              <Download className="size-3.5" />导出 ▾
            </Button>
            {menu === "export" && current && (
              <div className="absolute right-0 top-full mt-1.5 grid w-48 gap-1 rounded-xl border border-zinc-200 bg-white p-1.5 shadow-lg">
                <Button id="save-png" type="button" size="sm" variant="ghost" className="justify-start text-xs"
                  disabled={!layout?.fitsPng} onClick={() => exportFile("png")}>导出高清 PNG</Button>
                <Button id="save-pdf" type="button" size="sm" variant="ghost" className="justify-start text-xs"
                  disabled={!layout} onClick={() => exportFile("pdf")}>导出 A4 PDF</Button>
                <Button id="save-midi" type="button" size="sm" variant="ghost" className="justify-start text-xs"
                  onClick={() => exportFile("mid")}>导出标准 MIDI</Button>
                <Button id="save-score" type="button" size="sm" variant="ghost" className="justify-start text-xs"
                  onClick={() => exportFile("xianpu.json")}>导出 .xianpu.json</Button>
                {current.backing && (
                  <Button type="button" size="sm" variant="ghost" className="justify-start text-xs"
                    onClick={() => exportFile("xianpu.zip")}>导出练琴包 (.zip)</Button>
                )}
                <Button type="button" size="sm" variant="ghost" className="justify-start text-xs"
                  onClick={() => toggleDrawer("share")}>口令 / 二维码名片卡</Button>
              </div>
            )}
          </div>
          <Button type="button" size="sm" variant={drawer === "tuner" ? "secondary" : "ghost"}
            className="h-8 px-2.5 text-xs text-zinc-700"
            onClick={() => toggleDrawer("tuner")}>
            <Guitar className="size-3.5" />调音
          </Button>
          <Button id="toggle-focus" type="button" size="sm" variant="ghost" className="h-8 w-8 p-0 text-zinc-600"
            onClick={() => setSidebarOpen((v) => !v)} title="切换专注宽屏">
            {sidebarOpen ? <Maximize2 className="size-3.5" /> : <Minimize2 className="size-3.5" />}
          </Button>
        </div>
      </header>

      {/* Main Studio Body */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Library Sidebar */}
        {sidebarOpen && (
          <aside className="flex w-[272px] shrink-0 flex-col border-r border-zinc-200 bg-white">
            <div className="flex items-center justify-between border-b border-zinc-100 px-3 py-2.5">
              <span className="text-xs font-semibold text-zinc-700">本地曲库 · {rows.length}</span>
              <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={busy}
                onClick={() => void perform(async () => {
                  open(await invoke<OpenScore>("create_score"));
                  setQuery("");
                  setFavoritesOnly(false);
                  setCategory("");
                  refreshLibrary();
                  message("已新建曲谱。");
                })}>
                <Plus className="size-3" />新建
              </Button>
            </div>
            <div className="grid gap-2 border-b border-zinc-100 p-2.5">
              <Input id="library-query" type="search" value={query} placeholder="搜索歌名、歌词或和弦..."
                className="h-8 text-xs" onChange={(event) => setQuery(event.target.value)} />
              <div className="flex flex-wrap gap-1">
                <Button type="button" size="sm" className="h-6 rounded-full px-2.5 text-[11px]"
                  variant={!favoritesOnly && !category ? "default" : "outline"}
                  onClick={() => { setFavoritesOnly(false); setCategory(""); }}>全部</Button>
                <Button type="button" size="sm" className="h-6 rounded-full px-2.5 text-[11px]"
                  variant={favoritesOnly ? "default" : "outline"}
                  onClick={() => setFavoritesOnly((v) => !v)}>★ 收藏</Button>
                {categories.map((item) => (
                  <Button key={item} type="button" size="sm" className="h-6 rounded-full px-2.5 text-[11px]"
                    variant={category === item ? "default" : "outline"}
                    onClick={() => setCategory((c) => c === item ? "" : item)}>{item}</Button>
                ))}
              </div>
            </div>
            <ul id="library-results" aria-label="曲库搜索结果" className="flex-1 space-y-1 overflow-y-auto p-2">
              {rows.length ? rows.map((row) => {
                const active = row.id === current?.id;
                return (
                  <li key={row.id}>
                    <button type="button" disabled={busy} aria-current={active}
                      onClick={() => openLibraryScore(row.id)}
                      className={`w-full rounded-lg border px-2.5 py-2 text-left transition ${
                        active
                          ? "border-[#C5E0CF] bg-[#EEF6F1] text-zinc-900"
                          : "border-transparent hover:bg-zinc-50"
                      }`}>
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="truncate text-xs font-semibold">{row.title || "未命名歌曲"}</span>
                        {row.favorite && <Star className="size-3 shrink-0 fill-amber-400 text-amber-400" />}
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-zinc-500">
                        {[row.artist || "未知歌手", row.category || "未分类"].join(" · ")}
                      </div>
                    </button>
                  </li>
                );
              }) : (
                <li className="px-2 py-6 text-center text-xs text-zinc-400">
                  {query.trim() || favoritesOnly || category ? "没有匹配曲谱。" : "曲库暂无曲谱，点击左上角导入或新建。"}
                </li>
              )}
            </ul>
            <div className="flex items-center justify-between gap-1 border-t border-zinc-100 bg-zinc-50/70 px-2.5 py-2">
              {current && (
                <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={busy}
                  onClick={() => void mutate("set_score_favorite", { favorite: !score?.Favorite },
                    score?.Favorite ? "已取消收藏。" : "已收藏曲谱。")}>
                  <Star className={`size-3 ${score?.Favorite ? "fill-amber-400 text-amber-400" : ""}`} />
                  {score?.Favorite ? "已藏" : "收藏"}
                </Button>
              )}
              <Button id="export-library-backup" type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs"
                disabled={busy} onClick={exportLibraryBackup}>导出备份</Button>
              <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs"
                disabled={busy} onClick={() => restoreZipRef.current?.click()}>恢复备份</Button>
            </div>
          </aside>
        )}

        {/* Right Main Workspace */}
        <main className="flex min-w-0 flex-1 flex-col overflow-y-auto p-4">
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

          {/* Mode: 每日练功 */}
          {mode === "drill" && (
            <TheoryStudio key="mode-drill" mode="drill" initialPanel="drill" close={() => switchMode("compose")} message={message} saveDrill={(drill) => {
              void perform(async () => {
                const bytes = new TextEncoder().encode(JSON.stringify(drill));
                open(await invoke<OpenScore>("import_score", bytes));
                refreshLibrary();
                message("练习六线谱已存入曲库。");
              });
            }} />
          )}

          {/* Mode: 扒谱与指板 */}
          {mode === "theory" && (
            <TheoryStudio key="mode-theory" mode="theory" initialPanel="lessons" close={() => switchMode("compose")} message={message} saveDrill={(drill) => {
              void perform(async () => {
                const bytes = new TextEncoder().encode(JSON.stringify(drill));
                open(await invoke<OpenScore>("import_score", bytes));
                refreshLibrary();
                message("练习六线谱已存入曲库。");
              });
            }} />
          )}

          {/* Mode: 写谱编曲 / 上琴练曲 */}
          {(mode === "compose" || mode === "practice") && (
            <>
              {mode === "practice" && (
                <div className="mx-auto mb-3 grid w-full max-w-[1040px] gap-2">
                  {practiceMetronomeOpen && <Metronome key={`${openedVersion}-${metronomeVersion}`} scoreBpm={score?.Bpm} message={message} />}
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
                </div>
              )}

              {current ? (
                <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-3">
                  {/* Compose Editor Toolbar & Expandable Drawer */}
                  {mode === "compose" && (
                    <Card className="p-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Button type="button" size="sm" variant={composeTab === "score" ? "default" : "outline"}
                            onClick={() => setComposeTab((t) => t === "score" ? "none" : "score")}>词与和弦编辑</Button>
                          <Button type="button" size="sm" variant={composeTab === "tab" ? "default" : "outline"}
                            onClick={() => setComposeTab((t) => t === "tab" ? "none" : "tab")}>六线谱编辑 ({current.score.TabSections.length})</Button>
                          <Button type="button" size="sm" variant={composeTab === "details" ? "default" : "outline"}
                            onClick={() => setComposeTab((t) => t === "details" ? "none" : "details")}>曲谱信息 / 变调夹</Button>
                          {composeTab !== "none" && (
                            <Button type="button" size="sm" variant="ghost" onClick={() => setComposeTab("none")}>收起面板</Button>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <Button id="toggle-a4" type="button" size="sm" variant="outline" disabled={busy || !layout?.fitsPng}
                            aria-pressed={paged} onClick={() => setA4(!a4)}>
                            {paged && layout?.fitsPng ? "连续预览" : "A4 分页"}
                          </Button>
                          {paged && (
                            <nav id="a4-controls" aria-label="A4 分页">
                              <Button id="a4-previous" type="button" size="sm" variant="outline" disabled={pageIndex === 0}
                                onClick={() => setPage(pageIndex - 1)}>上一页</Button>
                              <output id="a4-page" aria-live="polite">{layout ? `${pageIndex + 1} / ${layout.pages.length}` : ""}</output>
                              <Button id="a4-next" type="button" size="sm" variant="outline"
                                disabled={!layout || pageIndex >= layout.pages.length - 1}
                                onClick={() => setPage(pageIndex + 1)}>下一页</Button>
                            </nav>
                          )}
                        </div>
                      </div>
                      {/* Quick Diatonic Chord Palette & Score Metadata Strip */}
                      {(() => {
                        const keyInfo = parseKeyName(current.score.SelectedKey || current.score.OriginalKey);
                        const chords = diatonicChords(keyInfo.root, keyInfo.minor);
                        return (
                          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-100 pt-2">
                            <div className="flex flex-wrap items-center gap-1">
                              <span className="mr-1 text-[11px] font-medium text-zinc-500">{keyInfo.label} 调常用和弦:</span>
                              {chords.map((c) => (
                                <Button key={c.degree} type="button" size="sm" variant="outline"
                                  className="h-6 px-2 text-xs font-semibold"
                                  title={`点击复制 ${c.triad} (${c.roman})`}
                                  onClick={() => {
                                    void navigator.clipboard?.writeText(c.triad);
                                    message(`已复制和弦 ${c.triad}（${c.roman}），可在词与和弦面板粘贴使用。`);
                                  }}>
                                  {c.triad}
                                </Button>
                              ))}
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-500">
                              <span className="rounded-md bg-zinc-100 px-2 py-0.5 font-medium text-zinc-700">
                                1 = {current.score.SelectedKey || current.score.OriginalKey || "C"}
                              </span>
                              <span className="rounded-md bg-zinc-100 px-2 py-0.5">
                                {current.score.Capo ? `Capo ${current.score.Capo}` : "不夹变调夹"}
                              </span>
                              <span className="rounded-md bg-zinc-100 px-2 py-0.5 tabular-nums">
                                {current.score.Bpm || 80} BPM
                              </span>
                            </div>
                          </div>
                        );
                      })()}
                      {composeTab === "details" && (
                        <div className="mt-3 border-t border-zinc-100 pt-3">
                          <ScoreDetails key={`details-${openedVersion}`} score={current.score} busy={busy}
                            saveDetails={(details) => void mutate("edit_score_details", { details }, "已保存曲谱信息。")} />
                        </div>
                      )}
                      {composeTab === "score" && (
                        <div className="mt-3 border-t border-zinc-100 pt-3">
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
                              `已移调至 ${edited.SelectedKey}。`)} />
                        </div>
                      )}
                      {composeTab === "tab" && (
                        <div className="mt-3 border-t border-zinc-100 pt-3">
                          <TabEditor key={`tab-${openedVersion}`} score={current.score} busy={busy} message={message}
                            startPreview={(section, bpm, tone) => perform(async () => {
                              await invoke("start_tab_preview", { id: current.id, revision: current.revision, section, bpm, tone });
                              return true as const;
                            })}
                            stopPreview={() => perform(async () => {
                              await invoke("stop_tab_preview");
                              return true as const;
                            })}
                            editTab={(edit) => mutate("edit_tab", { edit }, "已保存六线谱。")} />
                        </div>
                      )}
                    </Card>
                  )}

                  {/* Score Paper */}
                  <section id="paper" aria-label="谱面预览" className="overflow-x-auto rounded-xl border border-zinc-200 bg-white shadow-xs">
                    <div className="score-preview mx-auto" style={{ width: `${zoom}%` }}>
                      <canvas ref={canvas} id="score" role="img" onClick={(event) => {
                        if (!layout) return;
                        const rect = event.currentTarget.getBoundingClientRect();
                        if (rect.height <= 0) return;
                        const hit = hitTestScore(layout, (event.clientY - rect.top) / rect.height, paged ? pageIndex : undefined);
                        if (!hit) return;
                        setMode("compose");
                        if (hit.kind === "line") {
                          setComposeTab("score");
                          setFocusLine((prev) => ({ index: hit.lineIndex, seq: (prev?.seq ?? 0) + 1 }));
                        } else {
                          setComposeTab("tab");
                        }
                      }} />
                      {layout && <ScorePlayhead layout={layout} page={paged ? pageIndex : undefined} />}
                    </div>
                  </section>
                </div>
              ) : (
                <Card className="mx-auto my-12 flex max-w-md flex-col items-center gap-3 p-8 text-center">
                  <Guitar className="size-10 text-[#236B46]" />
                  <h2 className="text-base font-semibold">欢迎使用弦笺 · StringNote</h2>
                  <p className="text-xs text-zinc-500">从左侧曲库选择一首曲谱，或点击上方「导入 / 新建」开始制谱与练琴。</p>
                  <div className="flex gap-2">
                    <Button type="button" size="sm" onClick={() => importFileRef.current?.click()}>导入曲谱</Button>
                    <Button type="button" size="sm" variant="outline" onClick={() => setMode("theory")}>打开乐理指板</Button>
                  </div>
                </Card>
              )}
            </>
          )}
        </main>
      </div>

      {/* Centered Studio Modal Overlay (03 / 05 / 07 / 15) */}
      {drawer !== "none" && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-zinc-950/35 p-4 backdrop-blur-[2px]"
          onClick={(event) => { if (event.target === event.currentTarget) setDrawer("none"); }}>
          <div className="w-full max-w-[820px]">
            {drawer === "tuner" && <Tuner onClose={() => setDrawer("none")} />}
            {drawer === "share" && <SharePanel score={current?.score} busy={busy} close={() => setDrawer("none")} message={message}
              onImport={(incoming) => {
                void perform(async () => {
                  const bytes = new TextEncoder().encode(JSON.stringify(incoming));
                  open(await invoke<OpenScore>("import_score", bytes));
                  refreshLibrary();
                  message(`已从分享导入《${incoming.Title || "未命名歌曲"}》。`);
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
          </div>
        </div>
      )}

      {/* Floating Dark Practice Pill Dock (08-practice-mode.png) */}
      {mode === "practice" && (
        <div className="pointer-events-none fixed bottom-12 left-1/2 z-30 -translate-x-1/2">
          <div className="pointer-events-auto flex items-center gap-1.5 rounded-full bg-zinc-900/95 px-3 py-1.5 text-xs text-zinc-100 shadow-xl backdrop-blur">
            <span className="px-2 text-zinc-400">练琴专注模式</span>
            <Button type="button" size="sm"
              variant={practiceMetronomeOpen ? "secondary" : "ghost"}
              className="h-7 rounded-full px-3 text-xs text-zinc-100 hover:bg-zinc-800 hover:text-white"
              onClick={() => setPracticeMetronomeOpen((v) => !v)}>
              节拍器
            </Button>
            <Button type="button" size="sm" variant="ghost"
              className="h-7 rounded-full px-3 text-xs text-zinc-100 hover:bg-zinc-800 hover:text-white"
              onClick={() => toggleDrawer("tuner")}>
              调音
            </Button>
            {current && (
              <label className="picker inline-flex h-7 cursor-pointer items-center rounded-full px-3 text-xs text-zinc-100 hover:bg-zinc-800">
                {current.backing ? "更换伴奏" : "绑定伴奏"}
                <input type="file" hidden accept=".wav,.mp3,.flac,.ogg,.m4a,.mp4" disabled={busy} onChange={attachBacking} />
              </label>
            )}
            <Button type="button" size="sm" variant="ghost"
              className="h-7 rounded-full px-3 text-xs text-zinc-300 hover:bg-zinc-800 hover:text-white"
              onClick={() => switchMode("compose")}>
              退出练琴
            </Button>
          </div>
        </div>
      )}

      {/* Bottom Status Bar */}
      <footer className="flex h-8 shrink-0 items-center justify-between border-t border-zinc-200 bg-white px-4 text-xs">
        <p id="status" role="status" className={`m-0 truncate ${status.error ? "text-red-600" : "text-zinc-500"}`}>{status.text}</p>
        <div className="flex items-center gap-1 text-zinc-600">
          <Button type="button" size="sm" variant="ghost" className="h-6 px-1.5" disabled={zoom <= 70}
            title="Ctrl/⌘ + -" onClick={() => setZoom((z) => Math.max(70, z - 10))}><ZoomOut className="size-3.5" /></Button>
          <Button type="button" size="sm" variant="ghost" className="h-6 px-2 text-xs tabular-nums"
            title="Ctrl/⌘ + 0 重置 100%" onClick={() => setZoom(100)}>{zoom}%</Button>
          <Button type="button" size="sm" variant="ghost" className="h-6 px-1.5" disabled={zoom >= 150}
            title="Ctrl/⌘ + +" onClick={() => setZoom((z) => Math.min(150, z + 10))}><ZoomIn className="size-3.5" /></Button>
        </div>
      </footer>
    </div>
  );
}
