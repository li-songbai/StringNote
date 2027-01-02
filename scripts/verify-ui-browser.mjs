#!/usr/bin/env node
/**
 * Zero-dependency production-build browser UI regression suite (UI-01..UI-07).
 *
 * Drives headless Chrome/Edge over raw Chrome DevTools Protocol (CDP) using
 * Node 22+/24 built-in `http`, `fetch`, and `WebSocket` against the real
 * `app/Xianpu.Tauri/dist` production build.
 *
 * Usage:
 *   node scripts/verify-ui-browser.mjs
 *   node scripts/verify-ui-browser.mjs --screenshots <output-dir>
 */

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const distDir = path.join(repoRoot, "app", "Xianpu.Tauri", "dist");

const argv = process.argv.slice(2);
let screenshotDir = null;
let injectFailure = null;
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i] === "--screenshots" && argv[i + 1]) {
    screenshotDir = path.resolve(argv[i + 1]);
    i += 1;
  } else if (argv[i] === "--inject-failure" && argv[i + 1]) {
    injectFailure = argv[i + 1];
    i += 1;
  }
}

if (!fs.existsSync(path.join(distDir, "index.html"))) {
  console.error(`Missing production build at ${distDir}. Run "npm --prefix app/Xianpu.Tauri run build" first.`);
  process.exit(1);
}

if (screenshotDir) {
  fs.mkdirSync(screenshotDir, { recursive: true });
}

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
};

function findBrowserExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error("Could not locate Chrome/Edge/Chromium executable. Set CHROME_PATH to override.");
}

function createDistServer() {
  const rules = new Map();
  const requestCounts = new Map();

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    let pathname = decodeURIComponent(reqUrl.pathname);
    if (pathname === "/") pathname = "/index.html";

    requestCounts.set(pathname, (requestCounts.get(pathname) ?? 0) + 1);

    for (const [pattern, rule] of rules.entries()) {
      if (pathname.includes(pattern)) {
        if (rule.remainingFailures > 0) {
          rule.remainingFailures -= 1;
          res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
          res.end(`Injected failure for ${pathname}`);
          return;
        }
        if (rule.delayMs > 0) {
          const delay = rule.delayMs;
          setTimeout(() => serveFile(pathname, res), delay);
          return;
        }
      }
    }

    serveFile(pathname, res);
  });

  function serveFile(pathname, res) {
    const safeRel = pathname.replace(/^\/+/, "");
    const abs = path.resolve(distDir, safeRel);
    if (!abs.startsWith(distDir) || !fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }
    const ext = path.extname(abs).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
      "Cache-Control": "no-store",
    });
    fs.createReadStream(abs).pipe(res);
  }

  return {
    server,
    rules,
    requestCounts,
    resetCounts() {
      requestCounts.clear();
    },
    start() {
      return new Promise((resolve) => {
        server.listen(0, "127.0.0.1", () => {
          const addr = server.address();
          resolve(`http://127.0.0.1:${addr.port}`);
        });
      });
    },
    stop() {
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.eventHandlers = new Map();
  }

  async connect() {
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      ws.addEventListener("open", () => resolve());
      ws.addEventListener("error", (err) => reject(err));
      ws.addEventListener("message", (event) => {
        const msg = JSON.parse(String(event.data));
        if (typeof msg.id === "number") {
          const entry = this.pending.get(msg.id);
          if (entry) {
            this.pending.delete(msg.id);
            if (msg.error) entry.reject(new Error(`CDP ${entry.method}: ${msg.error.message}`));
            else entry.resolve(msg.result);
          }
          return;
        }
        const handlers = this.eventHandlers.get(msg.method);
        if (handlers) {
          for (const handler of handlers) handler(msg.params, msg.sessionId);
        }
      });
    });
  }

  on(method, handler) {
    if (!this.eventHandlers.has(method)) this.eventHandlers.set(method, new Set());
    this.eventHandlers.get(method).add(handler);
    return () => this.eventHandlers.get(method)?.delete(handler);
  }

  send(method, params = {}, sessionId = undefined) {
    const id = this.nextId++;
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify(payload));
    });
  }

  close() {
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
  }
}

async function launchBrowser() {
  const exe = findBrowserExecutable();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "stringnote-ui-cdp-"));
  const proc = spawn(
    exe,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-background-networking",
      "--mute-audio",
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  const wsUrl = await new Promise((resolve, reject) => {
    let stderrBuf = "";
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for Chrome CDP endpoint. stderr:\n${stderrBuf}`));
    }, 15000);
    proc.stderr.on("data", (chunk) => {
      stderrBuf += chunk.toString();
      const match = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    proc.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Browser exited early with code ${code}. stderr:\n${stderrBuf}`));
    });
  });

  const browser = new CdpClient(wsUrl);
  await browser.connect();

  return {
    browser,
    async close() {
      browser.close();
      try {
        proc.kill();
      } catch {
        // ignore
      }
      await new Promise((r) => setTimeout(r, 250));
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup race on Windows
      }
    },
  };
}

function buildMockTauriScript({ fixtureMode = "empty", theme = "light", autoOpen = true, failCatalog = false } = {}) {
  return `(() => {
    try {
      localStorage.setItem("stringnote:theme:v1", ${JSON.stringify(theme)});
      localStorage.setItem("stringnote.legacyMigrationDismissed", "dismissed");
    } catch {}

    const fixtureMode = ${JSON.stringify(fixtureMode)};
    const autoOpen = ${JSON.stringify(autoOpen)};
    let catalogShouldFail = ${JSON.stringify(failCatalog)};

    function makeMultiPageScore(id, title, artist, category, withBacking = false) {
      const lines = [];
      const sections = ["主歌一", "预副歌", "副歌", "主歌二", "桥段", "尾声副歌"];
      const lyricsPool = [
        "故事的小黄花 从出生那年就飘着 童年的荡秋千 随记忆一直晃到现在",
        "吹着前奏望着天空 我想起花瓣试着掉落 为你翘课的那一天 花落的那一天",
        "刮风这天我试过握着你手 但偏偏雨渐渐大到我看你不见",
        "还要多久我才能在你身边 等到放晴的那天也许我会比较好一点",
        "从前从前有个人爱你很久 但偏偏风渐渐把距离吹得好远",
        "好不容易又能再多爱一天 但故事的最后你好像还是说了拜拜",
      ];
      const chords = ["G", "Em", "C", "D", "Am7", "Bm7"];
      let idx = 0;
      for (const sec of sections) {
        for (let line = 0; line < 5; line += 1) {
          lines.push({
            PartTitle: line === 0 ? sec : "",
            Text: lyricsPool[(idx + line) % lyricsPool.length],
            Chords: [
              { Name: chords[(idx + line) % chords.length], Position: 0, BeforeChar: false },
              { Name: chords[(idx + line + 2) % chords.length], Position: 12, BeforeChar: false },
            ],
            AltLyrics: [],
            IsReferenceLine: false,
            RepeatCount: 1,
          });
        }
        idx += 1;
      }
      return {
        Title: title,
        Artist: artist,
        Category: category,
        OriginalKey: "G",
        SelectedKey: "G",
        Capo: "0",
        Bpm: 92,
        TimeSignature: "4/4",
        ColumnMode: 0,
        ChordDisplayMode: "name",
        ShowChordGuide: true,
        ShowTabSections: true,
        Favorite: id === "song-long",
        CustomChordPalette: [],
        Lines: lines,
        TabSections: [
          {
            Title: "前奏分解和弦",
            Kind: "Intro",
            TimeSignature: "4/4",
            InsertAfterLineIndex: -1,
            CapoFretOverride: 0,
            ShowRhythmStems: true,
            ColumnsPerBar: 8,
            Bars: Array.from({ length: 4 }, (_, barIdx) => ({
              ColumnCount: 8,
              TimeSignature: "4/4",
              ChordMarks: [{ Column: 0, Text: chords[barIdx % chords.length] }],
              Notes: Array.from({ length: 8 }, (_, colIdx) => ({
                Column: colIdx,
                StringIndex: colIdx % 6,
                Fret: String((barIdx + colIdx) % 5),
              })),
              ColumnMetas: [],
            })),
          },
        ],
      };
    }

    const songs = new Map();
    if (fixtureMode === "library") {
      const makeEntry = (id, title, artist, category, favorite, withBacking) => {
        const s = makeMultiPageScore(id, title, artist, category, withBacking);
        s.Favorite = favorite;
        return {
          id,
          revision: 1,
          score: s,
          backing: withBacking ? { bpm: 92, syncOffset: 0, loopA: null, loopB: null, speedRatio: 1, trackName: id + ".wav" } : null,
          history: { step: 0, canUndo: false, canRedo: false },
        };
      };
      songs.set("dup-1", makeEntry("dup-1", "晴天", "周杰伦", "弹唱", true, true));
      songs.set("dup-2", makeEntry("dup-2", "晴天", "指弹改编", "指弹", true, false));
      songs.set("dup-3", makeEntry("dup-3", "晴天", "电吉他版", "电吉他solo", false, true));
      songs.set("solo-fav", makeEntry("solo-fav", "海阔天空", "Beyond", "弹唱", true, false));
      for (let i = 1; i <= 32; i += 1) {
        const id = "song-" + String(i).padStart(2, "0");
        songs.set(
          id,
          makeEntry(
            id,
            "测试曲目 " + String(i).padStart(2, "0"),
            i % 2 === 0 ? "周杰伦" : "朴树",
            i % 3 === 0 ? "指弹" : "弹唱",
            i % 4 === 0,
            i % 5 === 0,
          ),
        );
      }
      if (autoOpen) {
        try {
          localStorage.setItem("stringnote.recentLibrary", JSON.stringify([
            { id: "dup-1", title: "晴天" },
            { id: "dup-2", title: "晴天" },
          ]));
        } catch {}
      }
    }

    if (fixtureMode === "multi" || fixtureMode === "backing" || fixtureMode === "restore") {
      const backingInfo = fixtureMode === "backing"
        ? { bpm: 92, syncOffset: 0, loopA: null, loopB: null, speedRatio: 1, trackName: "晴天原版伴奏.wav" }
        : null;
      songs.set("song-long", {
        id: "song-long",
        revision: 3,
        score: makeMultiPageScore(
          "song-long",
          fixtureMode === "restore"
            ? "待保留旧曲 · 恢复前原稿"
            : "晴天·周杰伦 Acoustic Fingerpicking & Electric Solo 完整版（2026 修订）",
          "周杰伦 Jay Chou",
          "弹唱",
          fixtureMode === "backing",
        ),
        backing: backingInfo,
        history: { step: 1, canUndo: true, canRedo: false },
      });
      songs.set("song-two", {
        id: "song-two",
        revision: 1,
        score: makeMultiPageScore("song-two", "海阔天空 · Beyond 经典电吉他间奏", "Beyond", "电吉他solo", false),
        backing: null,
        history: { step: 0, canUndo: false, canRedo: false },
      });
    }

    if ((fixtureMode === "multi" || fixtureMode === "backing" || fixtureMode === "restore") && autoOpen) {
      try {
        localStorage.setItem("stringnote.recentLibrary", JSON.stringify([{ id: "song-long", title: songs.get("song-long").score.Title }]));
      } catch {}
    }

    let snapshots = fixtureMode === "restore"
      ? [
          { id: "snap-manual-1", kind: "manual", createdAt: Date.parse("2026-12-28T08:30:00Z"), songs: 2 },
          { id: "snap-auto-0", kind: "auto", createdAt: Date.parse("2026-12-27T08:30:00Z"), songs: 1 },
        ]
      : [];
    let activeScoreId = null;
    let activeSeq = 0;
    let nextNewId = 1;
    let backingGen = 0;
    let tabPreviewGen = 0;
    let backingState = { scoreId: null, generation: 0, position: 0, paused: false, finished: false };
    let tabPreviewState = { generation: 0, playing: false, paused: false, bar: 0, column: 0, revision: 1 };
    let metronome = { playing: false, bpm: 80, beats: 4, volume: 0.7, tray_preset: false };
    let trayState = { metronomePlaying: false, metronomeBpm: 90, muted: false };
    let drillProgress = { sessions: [], legacy: { speeds: [], days: [], bests: [] } };
    let notebookCards = [];
    let restoreCommitted = false;
    const callbacks = new Map();
    const listeners = new Map();
    let nextCbId = 1;

    window.__MOCK_TAURI_LOG__ = [];
    window.__MOCK_TAURI_UNKNOWN__ = [];
    window.__MOCK_CONFIRM_LOG__ = [];
    window.__MOCK_CONFIRM_QUEUE__ = [];
    window.__MOCK_FAULT_CONFIG__ = {
      failNotebookReloadAfterCommitCount: 0,
      restoreDelayMs: 0,
      failNextEditCount: 0,
    };
    const songHistories = new Map();
    function ensureHistory(entry) {
      let h = songHistories.get(entry.id);
      if (!h) { h = { stack: [JSON.parse(JSON.stringify(entry.score))], index: 0 }; songHistories.set(entry.id, h); }
      return h;
    }
    function commitScoreMutation(entry, mutator) {
      if ((window.__MOCK_FAULT_CONFIG__?.failNextEditCount || 0) > 0) {
        window.__MOCK_FAULT_CONFIG__.failNextEditCount -= 1;
        throw { code: "IO_WRITE_FAILED", message: "模拟保存失败（用于草稿保留回归）" };
      }
      const h = ensureHistory(entry);
      const nextScore = JSON.parse(JSON.stringify(entry.score));
      mutator(nextScore);
      h.stack = h.stack.slice(0, h.index + 1);
      h.stack.push(nextScore);
      h.index = h.stack.length - 1;
      entry.score = nextScore;
      entry.revision += 1;
      entry.history = { step: h.index, canUndo: h.index > 0, canRedo: h.index < h.stack.length - 1 };
      return { revision: entry.revision, score: JSON.parse(JSON.stringify(entry.score)), history: { ...entry.history } };
    }
    window.__MOCK_TAURI_SET_CATALOG_FAIL__ = (v) => { catalogShouldFail = Boolean(v); };

    function summaryOf(entry) {
      return {
        id: entry.id,
        revision: entry.revision,
        title: entry.score.Title,
        artist: entry.score.Artist || "",
        category: entry.score.Category || "未分类",
        key: entry.score.SelectedKey || entry.score.OriginalKey || "C",
        capo: entry.score.Capo || "0",
        favorite: Boolean(entry.score.Favorite),
        has_backing: Boolean(entry.backing),
        backing_bytes: entry.backing ? 4_200_000 : 0,
        legacy_updated_at: "2026-12-20",
      };
    }

    function filteredRows(args = {}) {
      const q = String(args.query || "").trim().toLowerCase();
      const fav = Boolean(args.favoritesOnly);
      const back = Boolean(args.backingOnly);
      const cat = args.category || "";
      let list = [...songs.values()].map(summaryOf);
      if (fav) list = list.filter((r) => r.favorite);
      if (back) list = list.filter((r) => r.has_backing);
      if (cat) list = list.filter((r) => r.category === cat);
      if (q) {
        list = list.filter((r) => (r.title + " " + r.artist + " " + r.category).toLowerCase().includes(q));
      }
      if (args.sort === "titleAsc") {
        list.sort((a, b) => a.title.localeCompare(b.title, "zh-CN"));
      } else if (args.sort === "backingFirst") {
        list.sort((a, b) => Number(b.has_backing) - Number(a.has_backing));
      }
      return list;
    }

    function categoryCounts() {
      const counts = new Map();
      for (const entry of songs.values()) {
        const label = entry.score.Category || "弹唱";
        const prev = counts.get(label) || { label, songs: 0, favorites: 0, backing: 0 };
        prev.songs += 1;
        if (entry.score.Favorite) prev.favorites += 1;
        if (entry.backing) prev.backing += 1;
        counts.set(label, prev);
      }
      return [...counts.values()];
    }

    function emitEvent(event, payload) {
      const set = listeners.get(event);
      if (!set) return;
      for (const handlerId of set) {
        const cb = callbacks.get(handlerId);
        if (cb) cb({ event, id: handlerId, payload });
      }
    }

    async function mockInvoke(cmd, args = {}) {
      window.__MOCK_TAURI_LOG__.push({ cmd, args });

      if (cmd === "plugin:event|listen") {
        const set = listeners.get(args.event) || new Set();
        set.add(args.handler);
        listeners.set(args.event, set);
        return args.handler;
      }
      if (cmd === "plugin:event|unlisten") {
        listeners.get(args.event)?.delete(args.eventId);
        return null;
      }
      if (cmd === "plugin:event|emit") {
        emitEvent(args.event, args.payload);
        return null;
      }
      if (cmd === "plugin:app|version") return "2.0.12-test";
      if (cmd === "plugin:dialog|confirm" || cmd === "plugin:dialog|message") {
        window.__MOCK_CONFIRM_LOG__.push({ title: args.title ?? "", message: args.message ?? "" });
        const next = window.__MOCK_CONFIRM_QUEUE__.length ? window.__MOCK_CONFIRM_QUEUE__.shift() : true;
        let accepted = Boolean(next);
        if (next && typeof next === "object") {
          if (next.delayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, next.delayMs));
          }
          accepted = Boolean(next.result);
        }
        if (cmd === "plugin:dialog|confirm") return accepted;
        if (args.buttons === "YesNo") return accepted ? "Yes" : "No";
        return accepted ? "Ok" : "Cancel";
      }

      switch (cmd) {
        case "list_library_categories":
          if (catalogShouldFail) throw { code: "IO_READ_FAILED", message: "模拟曲库目录读取失败（磁盘不可访问）" };
          return categoryCounts();
        case "search_library": {
          if (catalogShouldFail) throw { code: "IO_READ_FAILED", message: "模拟曲库目录读取失败（磁盘不可访问）" };
          const delayMs = window.__MOCK_SEARCH_DELAY__?.[String(args.query || "")] || 0;
          if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
          return filteredRows(args);
        }
        case "library_song_navigation": {
          if (catalogShouldFail) throw { code: "IO_READ_FAILED", message: "模拟曲库目录读取失败（磁盘不可访问）" };
          const list = filteredRows(args);
          const idx = list.findIndex((r) => r.id === args.currentId);
          return {
            total: list.length,
            position: idx >= 0 ? idx + 1 : null,
            prevId: idx > 0 ? list[idx - 1].id : null,
            prevTitle: idx > 0 ? list[idx - 1].title : null,
            nextId: idx >= 0 && idx + 1 < list.length ? list[idx + 1].id : null,
            nextTitle: idx >= 0 && idx + 1 < list.length ? list[idx + 1].title : null,
          };
        }
        case "active_playback_score":
          return { scoreId: activeScoreId, activationSeq: activeSeq, nativeEpoch: 1 };
        case "open_library_score": {
          const entry = songs.get(args.id);
          if (!entry) throw { code: "SCORE_NOT_FOUND", message: "曲谱不存在" };
          activeScoreId = entry.id;
          activeSeq = Math.max(activeSeq, Number(args.activationSeq || 1));
          return { ...entry, activated: true };
        }
        case "audition_score_chord": return null;
        case "plugin:dialog|save": return "mock.xianpu.json";
        case "export_score": {
          const song = songs.get(args.id);
          if (!song || song.revision !== args.revision) throw new Error("Stale export");
          return JSON.stringify(song.score);
        }
        case "plugin:fs|write_file": return null;
        case "import_lyrics":
        case "create_score": {
          const id = "created-" + nextNewId++;
          const entry = {
            id,
            revision: 1,
            score: {
              Title: "未命名曲谱",
              Artist: "",
              Category: "弹唱",
              OriginalKey: "C",
              SelectedKey: "C",
              Capo: "0",
              Bpm: 80,
              TimeSignature: "4/4",
              ColumnMode: 0,
              ChordDisplayMode: "name",
              ShowChordOverview: false,
              ShowTabSections: true,
              Favorite: false,
              Tuning: "standard",
              CustomChordPalette: [],
              Lines: [{ PartTitle: "主歌", Text: "", Chords: [], AltLyrics: [], IsReferenceLine: false, RepeatCount: 1 }],
              TabSections: [],
            },
            backing: null,
            history: { canUndo: false, canRedo: false },
          };
          if (cmd === "import_lyrics") {
            const text = new TextDecoder().decode(new Uint8Array(args));
            const [title, lyrics] = text.split(String.fromCharCode(0));
            if (!title || !lyrics) throw new Error("Invalid lyrics frame");
            entry.score.Title = title;
            entry.score.Lines = lyrics.split(String.fromCharCode(10)).map(Text => ({ ...entry.score.Lines[0], Text }));
          }
          songs.set(id, entry);
          activeScoreId = id;
          activeSeq = Math.max(activeSeq, Number(args.activationSeq || 1));
          return { ...entry, activated: true };
        }
        case "delete_library_score": {
          songs.delete(args.id);
          if (activeScoreId === args.id) activeScoreId = null;
          return null;
        }
        case "list_library_custom_chords":
          return [];
        case "list_library_snapshots":
          return snapshots;
        case "restore_library_snapshot": {
          const delayMs = Number(window.__MOCK_FAULT_CONFIG__?.restoreDelayMs || 0);
          if (delayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, delayMs));
          }
          activeSeq = Math.max(activeSeq, Number(args.activationSeq || 1));
          activeScoreId = null;
          songs.clear();
          songs.set("song-restored", {
            id: "song-restored",
            revision: 1,
            score: makeMultiPageScore("song-restored", "快照恢复后的曲谱", "弦笺合成", "弹唱", false),
            backing: null,
            history: { step: 0, canUndo: false, canRedo: false },
          });
          snapshots = [
            { id: "snap-safety-" + Date.now(), kind: "beforeRestore", createdAt: Date.now(), songs: 2 },
            ...snapshots,
          ];
          restoreCommitted = true;
          return { committed: true, playbackCleared: true, playbackCleanupWarning: null };
        }
        case "library_location":
          return { current: "C:\\Synthetic\\Library", defaultPath: "C:\\Synthetic\\Library", pending: null, isCustom: false };
        case "library_storage_stats":
          return { dbBytes: 65536, assetFiles: 0, assetBytes: 0, songCount: songs.size };
        case "desktop_tray_state":
        case "desktop_tray_status":
          return { supported: true, enabled: true, minimizeToTray: true, practiceFullscreen: true };
        case "platform_capabilities":
          return { androidPractice: false, windowsShell: true, macosShell: false, desktopUpdates: false };
        case "pending_platform_open":
        case "pending_windows_exit":
          return null;
        case "set_score_audition_volume":
        case "set_backing_volume":
        case "set_metronome_volume":
        case "warmup_audio_output":
          return null;
        case "render_soundfont_notes":
          return new ArrayBuffer(8);
        case "tone_sources":
        case "soundfont_sources":
          return [];
        case "tone_catalog":
          return {
            presets: [
              { id: "builtin:steel-warm-fingerstyle", name: "温暖指弹", author: "弦笺", category: "steel", favorite: false, builtin: true },
              { id: "builtin:nylon-warm", name: "温润尼龙", author: "弦笺", category: "nylon", favorite: false, builtin: true },
              { id: "builtin:electric-clean", name: "纯净清音", author: "弦笺", category: "electric", favorite: false, builtin: true },
              { id: "builtin:overdrive-blues", name: "布鲁斯微过载", author: "弦笺", category: "overdrive", favorite: false, builtin: true },
            ],
            assets: [],
            categoryDefaults: {
              steel: "builtin:steel-warm-fingerstyle",
              nylon: "builtin:nylon-warm",
              electric: "builtin:electric-clean",
              overdrive: "builtin:overdrive-blues",
            },
            readOnly: false,
            builtinIrs: [],
          };
        case "tone_studio_start":
        case "tone_studio_set_ab":
        case "tone_studio_set_paused":
          return true;
        case "tone_studio_stop":
        case "tone_studio_update_dsp":
        case "tone_studio_update_stage1":
          return null;
        case "studio_tone_state":
        case "studio_tone_status":
          return false;
        case "detect_legacy_wpf_library":
          return null;
        case "score_chord_voicings": {
          const names = Array.isArray(args.names) ? args.names : [];
          const out = {};
          for (const name of names) {
            out[name] = [
              { id: name.toLowerCase() + "-open", family: "C", frets: [null, 3, 2, 0, 1, 0], fingers: [0, 3, 2, 0, 1, 0] },
              { id: name.toLowerCase() + "-barre", family: "E", frets: [3, 5, 5, 4, 3, 3], fingers: [1, 3, 4, 2, 1, 1] },
            ];
          }
          return out;
        }
        case "chord_voicings":
          return [[null, 3, 2, 0, 1, 0]];
        case "identify_chord":
          return ["C"];
        case "score_palette":
          return ["C", "Dm", "Em", "F", "G", "Am", "G7", "Cadd9", "Fmaj7", "Am7"];
        case "metronome_status":
          return metronome;
        case "start_metronome":
          metronome = { playing: true, bpm: Number(args.bpm || 80), beats: Number(args.beats || 4), tray_preset: false };
          emitEvent("stringnote-metronome-changed", metronome);
          return metronome;
        case "stop_metronome":
          metronome = { ...metronome, playing: false };
          emitEvent("stringnote-metronome-changed", metronome);
          return metronome;
        case "release_score_metronome":
          return null;
        case "tray_menu_state":
          return trayState;
        case "tray_menu_action": {
          if (args.action === "tick") trayState = { ...trayState, metronomePlaying: !trayState.metronomePlaying };
          else if (args.action === "mute") trayState = { ...trayState, muted: !trayState.muted };
          else if (args.action === "bpm") trayState = { ...trayState, metronomeBpm: Number(args.value || trayState.metronomeBpm) };
          return trayState;
        }
        case "load_drill_progress":
          return drillProgress;
        case "save_drill_progress":
          drillProgress = args.snapshot || drillProgress;
          return null;
        case "merge_drill_progress":
          return drillProgress;
        case "load_notebook":
        case "load_theory_notebook":
          if (restoreCommitted && (window.__MOCK_FAULT_CONFIG__?.failNotebookReloadAfterCommitCount || 0) > 0) {
            window.__MOCK_FAULT_CONFIG__.failNotebookReloadAfterCommitCount -= 1;
            throw { code: "IO_READ_FAILED", message: "模拟恢复后收集本读取失败" };
          }
          return notebookCards;
        case "save_notebook":
        case "save_theory_notebook":
          if (Array.isArray(args.cards)) notebookCards = args.cards;
          else if (Array.isArray(args.snapshot)) notebookCards = args.snapshot;
          return null;
        case "load_real_song_deck":
          return { songs: [] };
        case "list_real_song_tracks":
          return [];
        case "save_real_song_deck":
          return null;
        case "begin_tab_preview":
          tabPreviewGen += 1;
          return tabPreviewGen;
        case "stop_tab_preview":
          tabPreviewState = { ...tabPreviewState, playing: false, paused: false };
          return null;
        case "prewarm_tab_preview":
          return null;
        case "start_tab_preview":
          tabPreviewState = {
            generation: Number(args.generation || 1),
            playing: true,
            paused: false,
            bar: Number(args.request?.startBar || 0),
            column: 0,
            revision: Number(args.request?.revision || 1),
          };
          return null;
        case "set_tab_preview_paused":
          tabPreviewState = { ...tabPreviewState, paused: Boolean(args.paused) };
          return {
            kind: tabPreviewState.paused ? "paused" : "playing",
            bar: tabPreviewState.bar,
            column: tabPreviewState.column,
            revision: tabPreviewState.revision,
          };
        case "seek_tab_preview":
          tabPreviewState = { ...tabPreviewState, bar: Number(args.bar || 0), column: Number(args.column || 0) };
          return {
            kind: tabPreviewState.paused ? "paused" : "playing",
            bar: tabPreviewState.bar,
            column: tabPreviewState.column,
            revision: tabPreviewState.revision,
          };
        case "tab_preview_status":
          if (!tabPreviewState.playing) return { kind: "finished" };
          return {
            kind: tabPreviewState.paused ? "paused" : "playing",
            bar: tabPreviewState.bar,
            column: tabPreviewState.column,
            revision: tabPreviewState.revision,
          };
        case "begin_backing":
          backingGen += 1;
          backingState = { scoreId: args.scoreId || activeScoreId, generation: backingGen, position: 0, paused: false, finished: false };
          return backingGen;
        case "start_backing": {
          const req = args.request || {};
          const entry = songs.get(activeScoreId);
          const tabBars = entry?.score?.TabSections?.[0]?.Bars?.length || 0;
          const visits = Array.from({ length: tabBars }, (_, bar) => ({
            section: 0,
            bar,
            start: bar * 2.5,
            end: (bar + 1) * 2.5,
            columns: [[bar * 2.5, (bar + 1) * 2.5, 0, 8]],
          }));
          backingState = {
            scoreId: activeScoreId,
            generation: Number(req.generation || backingGen || 1),
            position: Number(req.position || (req.loopRange ? req.loopRange[0] : 0)),
            paused: Boolean(req.paused),
            finished: false,
          };
          return { duration: 180, position: backingState.position, guideVisits: visits, guideFirstNote: visits.length ? 0 : null };
        }
        case "pause_backing":
          backingState = { ...backingState, paused: Boolean(args.paused) };
          return null;
        case "seek_backing":
          backingState = { ...backingState, position: Number(args.seconds || 0) };
          return null;
        case "backing_position":
          return backingState;
        case "stop_backing":
          backingState = { ...backingState, paused: false, finished: true };
          return null;
        case "set_backing_click_gain":
          return null;
        case "preview_backing_guide": {
          const entry = songs.get(args.request?.scoreId || activeScoreId);
          const tabBars = entry?.score?.TabSections?.[0]?.Bars?.length || 0;
          const visits = Array.from({ length: tabBars }, (_, bar) => ({
            section: 0,
            bar,
            start: bar * 2.5,
            end: (bar + 1) * 2.5,
            columns: [[bar * 2.5, (bar + 1) * 2.5, 0, 8]],
          }));
          return { guideVisits: visits, guideFirstNote: visits.length ? 0 : null };
        }
        case "save_practice_settings": {
          const req = args.request || {};
          const entry = songs.get(req.id);
          if (entry && entry.backing) {
            entry.revision += 1;
            entry.backing = {
              ...entry.backing,
              bpm: req.bpm ?? entry.backing.bpm,
              syncOffset: req.syncOffset ?? entry.backing.syncOffset,
              loopA: req.loopRange ? req.loopRange[0] : null,
              loopB: req.loopRange ? req.loopRange[1] : null,
              speedRatio: req.speedRatio ?? entry.backing.speedRatio,
            };
            return [entry.revision, entry.backing];
          }
          return [1, { bpm: 92, syncOffset: 0, loopA: null, loopB: null, speedRatio: 1 }];
        }
        case "set_practice_fullscreen":
        case "set_audio_muted":
        case "nearby_status":
          return { active: false, running: false, peers: [] };
        case "backing_duration":
          return 180;
        case "tab_midi_steps":
          return [];
        case "transpose_score": {
          const entry = songs.get(args.id);
          if (!entry) throw { code: "SCORE_NOT_FOUND", message: "曲谱不存在" };
          entry.revision += 1;
          if (args.edit?.toKey) entry.score.SelectedKey = args.edit.toKey;
          return { ...entry, activated: true };
        }
        case "edit_score_details": {
          const entry = songs.get(args.id);
          if (!entry) throw { code: "SCORE_NOT_FOUND", message: "曲谱不存在" };
          entry.revision += 1;
          if (args.details) {
            if (typeof args.details.title === "string") entry.score.Title = args.details.title;
            if (typeof args.details.artist === "string") entry.score.Artist = args.details.artist;
            if (typeof args.details.category === "string") entry.score.Category = args.details.category;
          }
          return { revision: entry.revision, score: entry.score, history: entry.history };
        }
        case "set_score_favorite": {
          const entry = songs.get(args.id);
          if (!entry) throw { code: "SCORE_NOT_FOUND", message: "曲谱不存在" };
          entry.revision += 1;
          entry.score.Favorite = Boolean(args.favorite);
          return { revision: entry.revision, score: entry.score, history: entry.history };
        }
        case "edit_lyric": {
          const entry = songs.get(args.id);
          if (!entry) throw { code: "SCORE_NOT_FOUND", message: "曲谱不存在" };
          return commitScoreMutation(entry, (s) => {
            const line = s.Lines[args.lineIndex];
            if (line) line.Text = String(args.text ?? "");
          });
        }
        case "edit_lyric_structure": {
          const entry = songs.get(args.id);
          if (!entry) throw { code: "SCORE_NOT_FOUND", message: "曲谱不存在" };
          return commitScoreMutation(entry, (s) => {
            const ed = args.edit || {};
            if (ed.kind === "updateStackedRows" && Array.isArray(ed.rows)) {
              for (const row of ed.rows) {
                const line = s.Lines[row.index];
                if (line) { line.Text = String(row.text ?? line.Text); line.AltLyrics = Array.isArray(row.alternate) ? [...row.alternate] : []; }
              }
            } else if (ed.kind === "split") {
              const line = s.Lines[ed.index];
              if (line) {
                const text = String(ed.text ?? line.Text);
                const pos = Math.max(0, Math.min(Number(ed.position ?? text.length), text.length));
                line.Text = text.slice(0, pos);
                s.Lines.splice(ed.index + 1, 0, { Text: text.slice(pos), AltLyrics: [], Chords: [], IsReferenceLine: false, RepeatCount: 1 });
              }
            }
          });
        }
        case "edit_chord": {
          if (window.__holdChord) await new Promise(resolve => { window.__releaseChord = resolve; });
          const entry = songs.get(args.id);
          if (!entry) throw { code: "SCORE_NOT_FOUND", message: "曲谱不存在" };
          return commitScoreMutation(entry, (s) => {
            const line = s.Lines[args.lineIndex];
            const ed = args.edit || {};
            if (!line) return;
            if (ed.kind === "set") {
              const pos = Number(ed.position || 0);
              const before = Boolean(ed.beforeChar);
              const name = String(ed.name || "").trim();
              const existingIdx = line.Chords.findIndex((c) => c.Position === pos && Boolean(c.BeforeChar) === before);
              if (existingIdx >= 0) line.Chords[existingIdx] = { ...line.Chords[existingIdx], Name: name };
              else line.Chords.push({ Name: name, Position: pos, BeforeChar: before });
            } else if (ed.kind === "remove") {
              line.Chords.splice(Number(ed.chordIndex), 1);
            } else if (ed.kind === "setVoicing") {
              const target = line.Chords[Number(ed.chordIndex)];
              if (target) target.ShapeId = String(ed.shapeId || "");
            }
          });
        }
        case "move_chord": {
          const entry = songs.get(args.id);
          if (!entry) throw { code: "SCORE_NOT_FOUND", message: "曲谱不存在" };
          return commitScoreMutation(entry, (s) => {
            const req = args.request || {};
            const srcLine = s.Lines[req.lineIndex];
            const dstLine = s.Lines[req.targetLineIndex ?? req.lineIndex];
            if (!srcLine || !dstLine) return;
            const [moved] = srcLine.Chords.splice(Number(req.chordIndex), 1);
            if (!moved) return;
            moved.Position = Number(req.position || 0);
            moved.BeforeChar = Boolean(req.beforeChar);
            dstLine.Chords.push(moved);
          });
        }
        case "move_score_history": {
          const entry = songs.get(args.id);
          if (!entry) throw { code: "SCORE_NOT_FOUND", message: "曲谱不存在" };
          const h = ensureHistory(entry);
          if (args.action === "undo" && h.index > 0) h.index -= 1;
          else if (args.action === "redo" && h.index < h.stack.length - 1) h.index += 1;
          entry.score = JSON.parse(JSON.stringify(h.stack[h.index]));
          entry.revision += 1;
          entry.history = { step: h.index, canUndo: h.index > 0, canRedo: h.index < h.stack.length - 1 };
          return { revision: entry.revision, score: JSON.parse(JSON.stringify(entry.score)), history: { ...entry.history } };
        }
        case "set_score_column_mode":
        case "set_score_chord_presentation":
        case "edit_score_header": {
          const entry = songs.get(args.id);
          if (!entry) throw { code: "SCORE_NOT_FOUND", message: "曲谱不存在" };
          entry.revision += 1;
          return { revision: entry.revision, score: entry.score, history: entry.history };
        }
        case "undo_score":
        case "redo_score": {
          const entry = songs.get(args.id);
          if (!entry) throw { code: "SCORE_NOT_FOUND", message: "曲谱不存在" };
          return { ...entry, activated: true };
        }
        default:
          window.__MOCK_TAURI_UNKNOWN__.push({ cmd, args });
          throw new Error("UNHANDLED_MOCK_TAURI_COMMAND: " + cmd);
      }
    }

    window.__TAURI_INTERNALS__ = {
      invoke: mockInvoke,
      transformCallback(callback, once = false) {
        const id = nextCbId++;
        callbacks.set(id, (data) => {
          if (once) callbacks.delete(id);
          callback(data);
        });
        return id;
      },
      unregisterCallback(id) {
        callbacks.delete(id);
      },
      convertFileSrc(filePath) {
        return filePath;
      },
      metadata: {
        currentWindow: { label: "main" },
        currentWebview: { label: "main", windowLabel: "main" },
      },
    };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
      unregisterListener(event, eventId) {
        listeners.get(event)?.delete(eventId);
        callbacks.delete(eventId);
      },
    };
  })();`;
}

async function createPage(browser, { width = 1240, height = 760, initScript = null } = {}) {
  const { browserContextId } = await browser.send("Target.createBrowserContext");
  const { targetId } = await browser.send("Target.createTarget", {
    url: "about:blank",
    browserContextId,
  });
  const { sessionId } = await browser.send("Target.attachToTarget", { targetId, flatten: true });
  await browser.send("Page.enable", {}, sessionId);
  await browser.send("Runtime.enable", {}, sessionId);
  await browser.send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  }, sessionId);

  const exceptions = [];
  const offException = browser.on("Runtime.exceptionThrown", (params, sid) => {
    if (sid !== sessionId) return;
    const detail = params.exceptionDetails;
    exceptions.push(detail.exception?.description || detail.text || "Unknown runtime exception");
  });

  if (initScript) {
    await browser.send("Page.addScriptToEvaluateOnNewDocument", { source: initScript }, sessionId);
  }

  async function evaluate(expression) {
    const res = await browser.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    }, sessionId);
    if (res.exceptionDetails) {
      throw new Error(`Page eval error: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`);
    }
    return res.result.value;
  }

  async function waitFor(predicateJs, { timeoutMs = 10000, description = "condition" } = {}) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const value = await evaluate(`Boolean(${predicateJs})`);
      if (value) return value;
      await new Promise((r) => setTimeout(r, 80));
    }
    const diag = await evaluate(`({
      unknownIpc: window.__MOCK_TAURI_UNKNOWN__ || [],
      logTail: (window.__MOCK_TAURI_LOG__ || []).slice(-12),
      dialogs: Array.from(document.querySelectorAll("dialog")).map(d => ({ open: d.open, cls: d.className, text: d.textContent?.slice(0, 80) })),
      alerts: Array.from(document.querySelectorAll('[role="alert"]')).map(a => a.textContent?.slice(0, 120)),
      text: (document.body?.innerText || "").slice(0, 300),
    })`).catch(() => null);
    throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${description}\nexceptions=${JSON.stringify(exceptions)}\ndiag=${JSON.stringify(diag)}`);
  }

  async function setViewport(w, h) {
    await browser.send("Emulation.setDeviceMetricsOverride", {
      width: w,
      height: h,
      deviceScaleFactor: 1,
      mobile: false,
    }, sessionId);
    await evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
  }

  async function pressKey(key, { code = key, modifiers = 0, text = undefined } = {}) {
    const base = { key, code, modifiers };
    if (text !== undefined) base.text = text;
    await browser.send("Input.dispatchKeyEvent", { type: "keyDown", ...base }, sessionId);
    await browser.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, modifiers }, sessionId);
    await new Promise((r) => setTimeout(r, 90));
  }

  async function clickSelector(selector) {
    await evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
    const point = await evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: "nearest", inline: "nearest" });
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`);
    assert.ok(point, `Expected visible clickable element for selector: ${selector}`);
    await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y }, sessionId);
    await browser.send("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", buttons: 1, clickCount: 1 }, sessionId);
    await browser.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", buttons: 0, clickCount: 1 }, sessionId);
    await new Promise((r) => setTimeout(r, 150));
  }

  async function clickButtonText(textSubstring, { rootSelector = "body" } = {}) {
    await evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
    const point = await evaluate(`(() => {
      const root = document.querySelector(${JSON.stringify(rootSelector)});
      if (!root) return null;
      const buttons = Array.from(root.querySelectorAll('button, [role="tab"], [role="menuitem"]'));
      const match = buttons.find((el) => {
        if (el.disabled || el.getAttribute("aria-disabled") === "true" || el.hasAttribute("data-disabled")) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const label = ((el.textContent || "") + " " + (el.getAttribute("aria-label") || "")).trim();
        return label.includes(${JSON.stringify(textSubstring)});
      });
      if (!match) return null;
      match.scrollIntoView({ block: "nearest", inline: "nearest" });
      const rect = match.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`);
    assert.ok(point, `Expected visible enabled button matching "${textSubstring}" inside ${rootSelector}`);
    await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y }, sessionId);
    await browser.send("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", buttons: 1, clickCount: 1 }, sessionId);
    await browser.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", buttons: 0, clickCount: 1 }, sessionId);
    await new Promise((r) => setTimeout(r, 150));
  }

  async function capture(name) {
    if (!screenshotDir) return;
    const { data } = await browser.send("Page.captureScreenshot", { format: "png" }, sessionId);
    fs.writeFileSync(path.join(screenshotDir, `${name}.png`), Buffer.from(data, "base64"));
  }

  async function assertHealthyLayout(label, { checkTargets = true } = {}) {
    const report = await evaluate(`(() => {
      const docOverflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
      const rootOverflow = (document.getElementById("root")?.scrollWidth || 0) - window.innerWidth;
      const header = document.querySelector("header.studio-header");
      const checkOverlap = (container) => {
        if (!container) return [];
        const items = Array.from(container.querySelectorAll("button"))
          .filter((el) => {
            const r = el.getBoundingClientRect();
            const cs = getComputedStyle(el);
            return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none";
          })
          .map((el) => ({ label: (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 24), rect: el.getBoundingClientRect() }));
        const overlaps = [];
        for (let i = 0; i < items.length; i += 1) {
          for (let j = i + 1; j < items.length; j += 1) {
            const a = items[i].rect, b = items[j].rect;
            const ix = Math.min(a.right, b.right) - Math.max(a.left, b.left);
            const iy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
            if (ix > 2 && iy > 2) overlaps.push([items[i].label, items[j].label]);
          }
        }
        return overlaps;
      };
      const smallTargets = [];
      if (${JSON.stringify(checkTargets)}) {
        const scopes = [
          document.querySelector("header.studio-header"),
          document.querySelector("nav.studio-modes"),
          document.querySelector('[role="dialog"][aria-label="弦笺托盘快捷菜单"]'),
        ].filter(Boolean);
        for (const scope of scopes) {
          for (const btn of scope.querySelectorAll("button")) {
            const r = btn.getBoundingClientRect();
            const cs = getComputedStyle(btn);
            if (r.width <= 0 || r.height <= 0 || cs.display === "none" || cs.visibility === "hidden") continue;
            if (r.width < 23.5 || r.height < 23.5) {
              smallTargets.push({
                label: (btn.getAttribute("aria-label") || btn.textContent || "").trim(),
                width: Math.round(r.width),
                height: Math.round(r.height),
              });
            }
          }
        }
      }
      return {
        docOverflow,
        rootOverflow,
        headerOverlaps: checkOverlap(header),
        toolbarOverlaps: checkOverlap(document.querySelector(".compose-toolbar .compose-tools")),
        smallTargets,
        unknownIpc: window.__MOCK_TAURI_UNKNOWN__ || [],
      };
    })()`);

    assert.deepEqual(report.unknownIpc, [], `[${label}] Unhandled mock Tauri IPC calls: ${JSON.stringify(report.unknownIpc)}`);
    assert.ok(report.docOverflow <= 1, `[${label}] Horizontal document overflow: ${report.docOverflow}px`);
    assert.ok(report.rootOverflow <= 1, `[${label}] Horizontal #root overflow: ${report.rootOverflow}px`);
    assert.deepEqual(report.headerOverlaps, [], `[${label}] Overlapping header buttons: ${JSON.stringify(report.headerOverlaps)}`);
    assert.deepEqual(report.toolbarOverlaps, [], `[${label}] Overlapping compose toolbar buttons: ${JSON.stringify(report.toolbarOverlaps)}`);
    assert.deepEqual(report.smallTargets, [], `[${label}] Buttons smaller than 24x24px: ${JSON.stringify(report.smallTargets)}`);
  }

  return {
    sessionId,
    exceptions,
    async goto(url) {
      await browser.send("Page.navigate", { url }, sessionId);
    },
    evaluate,
    waitFor,
    setViewport,
    pressKey,
    clickSelector,
    clickButtonText,
    capture,
    assertHealthyLayout,
    async dispose() {
      offException();
      try {
        await browser.send("Target.closeTarget", { targetId });
      } catch {
        // ignore
      }
      try {
        await browser.send("Target.disposeBrowserContext", { browserContextId });
      } catch {
        // ignore
      }
    },
  };
}

async function runSuite() {
  const distServer = createDistServer();
  const baseUrl = await distServer.start();
  const launched = await launchBrowser();
  const { browser } = launched;
  const results = [];

  async function step(name, fn) {
    const start = Date.now();
    await fn();
    const ms = Date.now() - start;
    results.push({ name, ms });
    console.log(`PASS ${name} (${ms}ms)`);
  }

  try {
    // ------------------------------------------------------------------
    // UI-01: Unmodified cold boot (main + tray), idle stability, recovery
    // ------------------------------------------------------------------
    await step("UI-01.1 Unmodified cold boot (/) + idle stability", async () => {
      distServer.resetCounts();
      const page = await createPage(browser, { width: 1240, height: 760, initScript: buildMockTauriScript({ fixtureMode: "empty" }) });
      try {
        await page.goto(`${baseUrl}/`);
        await page.waitFor(`document.querySelector("header.studio-header") && document.querySelector(".studio-welcome")`, {
          description: "main workspace header and welcome card",
        });
        assert.deepEqual(page.exceptions, [], `Uncaught exceptions on cold boot: ${page.exceptions.join("; ")}`);
        const countsAtReady = new Map(distServer.requestCounts);
        await new Promise((r) => setTimeout(r, 1100));
        for (const [asset, count] of distServer.requestCounts.entries()) {
          if (asset.endsWith(".js")) {
            assert.equal(count, countsAtReady.get(asset), `Idle chunk request count grew for ${asset}`);
          }
        }
        await page.assertHealthyLayout("ui01-main-empty-1240x760");
        await page.capture("01-compose-empty-light-1240x760");
      } finally {
        await page.dispose();
      }
    });

    await step("UI-01.2 Unmodified cold boot (/?tray=1) + tray actions", async () => {
      const page = await createPage(browser, { width: 280, height: 380, initScript: buildMockTauriScript({ fixtureMode: "empty" }) });
      try {
        await page.goto(`${baseUrl}/?tray=1`);
        await page.waitFor(`document.querySelector('[role="dialog"][aria-label="弦笺托盘快捷菜单"]')`, {
          description: "tray menu dialog",
        });
        await page.assertHealthyLayout("ui01-tray-280x380");
        await page.clickButtonText("节拍器");
        await page.waitFor(`document.body.innerText.includes("节拍器已开")`, { description: "tray metronome toggled on" });
        await page.clickButtonText("提高 5 BPM");
        await page.waitFor(`document.body.innerText.includes("95")`, { description: "tray BPM incremented to 95" });
        await page.clickButtonText("全局静音");
        await page.waitFor(`document.body.innerText.includes("已静音")`, { description: "tray muted" });
        await page.capture("02-tray-280x380");
        const actions = await page.evaluate(`window.__MOCK_TAURI_LOG__.filter(x => x.cmd === "tray_menu_action").map(x => x.args.action)`);
        assert.deepEqual(actions, ["tick", "bpm", "mute"]);
        assert.deepEqual(page.exceptions, []);
      } finally {
        await page.dispose();
      }
    });

    await step("UI-01.3 Lazy chunk transient failure auto-recovery + persistent failure manual retry", async () => {
      const page = await createPage(browser, { width: 1240, height: 760, initScript: buildMockTauriScript({ fixtureMode: "empty" }) });
      try {
        await page.goto(`${baseUrl}/`);
        await page.waitFor(`document.querySelector(".studio-welcome")`, { description: "app ready" });

        // Transient failure (fails first request, succeeds on auto retry)
        distServer.rules.set("shortcuts-dialog", { remainingFailures: 1, delayMs: 0 });
        await page.clickButtonText("快捷键");
        await page.waitFor(`document.querySelector('dialog[open]')?.textContent?.includes("乐手快捷键速查")`, {
          description: "ShortcutsDialog auto-recovered after 1 transient chunk failure",
        });
        await page.pressKey("Escape");
        await page.waitFor(`!document.querySelector('dialog[open]')`, { description: "ShortcutsDialog closed" });

        // Persistent failure on command-palette -> renders alert with module label & manual retry -> recover
        distServer.rules.set("command-palette", { remainingFailures: 99, delayMs: 0 });
        await page.clickSelector('button[aria-label*="快捷命令"]');
        await page.waitFor(`document.querySelector('[role="alert"]')?.textContent?.includes("命令面板")`, {
          description: "LazyModuleBoundary error alert with module label",
        });
        const alertText = await page.evaluate(`document.querySelector('[role="alert"]').textContent`);
        assert.ok(!alertText.includes("[object Object]"), `Alert should not show [object Object]: ${alertText}`);
        distServer.rules.delete("command-palette");
        await page.clickButtonText("重试加载");
        await page.waitFor(`document.querySelector('dialog[open].studio-command-dialog')`, {
          description: "CommandPalette mounted after manual retry",
        });
        await page.pressKey("Escape");
        await page.waitFor(`!document.querySelector('dialog[open]')`, { description: "CommandPalette closed" });
      } finally {
        distServer.rules.clear();
        await page.dispose();
      }
    });

    await step("UI-01.4 In-app lazy entries open, close, and reopen cleanly", async () => {
      const page = await createPage(browser, { width: 1240, height: 760, initScript: buildMockTauriScript({ fixtureMode: "multi" }) });
      try {
        await page.goto(`${baseUrl}/`);
        await page.waitFor(`document.querySelector("#paper") && document.querySelector(".compose-toolbar")`, {
          description: "multi-song score rendered",
        });

        // Settings inline view open -> close -> reopen
        await page.clickSelector("#open-settings");
        await page.waitFor(`document.querySelector(".studio-inline-view")?.textContent?.includes("设置与曲库备份")`, {
          description: "SettingsPanel opened",
        });
        await page.clickButtonText("返回工作区");
        await page.waitFor(`!document.querySelector(".studio-inline-view")`, { description: "SettingsPanel closed" });
        await page.clickSelector("#open-settings");
        await page.waitFor(`document.querySelector(".studio-inline-view")`, { description: "SettingsPanel reopened" });
        await page.clickButtonText("返回工作区");

        // Tab workbench open -> close
        await page.clickButtonText("六线谱");
        await page.waitFor(`document.querySelector('[role="menu"]')`, { description: "Tab menu opened" });
        await page.clickButtonText("编辑「前奏分解和弦」");
        await page.waitFor(`document.querySelector(".tab-workbench")`, { description: "TabWorkbench opened" });
        await page.clickButtonText("返回谱面");
        await page.waitFor(`!document.querySelector(".tab-workbench")`, { description: "TabWorkbench closed" });

        // Drill & Theory workspaces
        await page.clickSelector('nav.studio-modes button[aria-label="每日练功"]');
        await page.waitFor(`document.querySelector(".daily-gym-stage")`, { description: "Drill workspace opened" });
        await page.clickSelector('nav.studio-modes button[aria-label="扒谱与指板"]');
        await page.waitFor(`document.querySelector(".theory-fretboard")`, { description: "Theory workspace opened" });
        await page.clickSelector('nav.studio-modes button[aria-label="写谱编曲"]');
        await page.waitFor(`document.querySelector(".compose-toolbar")`, { description: "Returned to compose" });

        assert.deepEqual(page.exceptions, []);
      } finally {
        await page.dispose();
      }
    });

    // ------------------------------------------------------------------
    // UI-02 + UI-05: Multi-song long title, light & dark, narrow breakpoints
    // ------------------------------------------------------------------
    await step("UI-02 & UI-05 Long title, dark theme, narrow toolbar collapsing & multi-page practice", async () => {
      const page = await createPage(browser, { width: 1240, height: 760, initScript: buildMockTauriScript({ fixtureMode: "multi", theme: "light" }) });
      try {
        await page.goto(`${baseUrl}/`);
        await page.waitFor(`document.querySelector("#paper") && document.querySelector(".compose-toolbar")`, {
          description: "multi-song compose view",
        });
        await page.assertHealthyLayout("ui02-compose-light-1240x760");
        await page.capture("03-compose-multi-light-1240x760");

        // Verify full long title preserved in title tooltip
        const hasTitleTooltip = await page.evaluate(`Boolean(document.querySelector('.studio-context-title[title*="晴天·周杰伦"]'))`);
        assert.ok(hasTitleTooltip, "Expected full long song title tooltip in header");

        // Toggle to dark theme and verify health
        await page.clickSelector('header button[aria-label*="深色"]');
        await page.waitFor(`document.documentElement.classList.contains("dark")`, { description: "dark theme applied" });
        await page.assertHealthyLayout("ui02-compose-dark-1240x760");
        await page.capture("04-compose-multi-dark-1240x760");

        // Resize to 900x620 and verify workspace name + toolbar
        await page.setViewport(900, 620);
        await page.assertHealthyLayout("ui05-compose-900x620");
        await page.capture("05-compose-multi-dark-900x620");

        // Resize to 800x600 -> UI-08 auto-collapses sidebar; manually open sidebar to verify narrow toolbar collapses Layout into "更多"
        await page.setViewport(800, 600);
        await page.waitFor(`!document.querySelector("#studio-library")`, {
          description: "UI-08 auto-collapses sidebar when resizing wide->narrow with active score",
        });
        await page.clickSelector('header button[aria-controls="studio-library"]');
        await page.waitFor(`document.querySelector('.compose-toolbar[data-compact-toolbar="true"]')`, {
          description: "compose toolbar enters compact mode at 800x600 with sidebar manually opened",
        });
        const inlineLayoutButtons = await page.evaluate(`Array.from(document.querySelectorAll('.compose-toolbar .compose-document-tools > button')).filter(b => b.textContent.includes('排版')).length`);
        assert.equal(inlineLayoutButtons, 0, "Inline 排版 button should collapse into 更多 menu on narrow toolbar");
        await page.assertHealthyLayout("ui05-compose-800x600-sidebar-open");
        await page.capture("06-compose-narrow-800x600");

        // Switch to Practice mode on multi-page score & verify scrolling to last bar clears PracticeDock
        await page.setViewport(900, 620);
        await page.clickSelector('nav.studio-modes button[aria-label="上琴练曲"]');
        await page.waitFor(`document.querySelector(".practice-dock") && document.querySelector("#paper")`, {
          description: "practice mode with score",
        });
        await page.assertHealthyLayout("ui05-practice-900x620");
        const scrollClearance = await page.evaluate(`(() => {
          const main = document.querySelector("main");
          const dock = document.querySelector(".practice-dock");
          main.scrollTop = main.scrollHeight;
          const paperRect = document.querySelector("#paper").getBoundingClientRect();
          const dockRect = dock.getBoundingClientRect();
          return { scrollable: main.scrollHeight > main.clientHeight, paperBottom: paperRect.bottom, dockTop: dockRect.top };
        })()`);
        assert.ok(scrollClearance.paperBottom <= scrollClearance.dockTop + 2, `Score bottom (${scrollClearance.paperBottom}) overlaps PracticeDock top (${scrollClearance.dockTop})`);
        await page.capture("07-practice-multi-900x620");
      } finally {
        await page.dispose();
      }
    });

    // ------------------------------------------------------------------
    // UI-03: Drill first screen at 800x600 & 900x620, directory & fretboard
    // ------------------------------------------------------------------
    await step("UI-03 Drill 800x600 & 900x620 first-screen, directory drawer, fretboard views", async () => {
      const page = await createPage(browser, { width: 800, height: 600, initScript: buildMockTauriScript({ fixtureMode: "empty", theme: "light" }) });
      try {
        await page.goto(`${baseUrl}/`);
        await page.waitFor(`document.querySelector('nav.studio-modes button[aria-label="每日练功"]')`, { description: "nav ready" });
        await page.clickSelector('nav.studio-modes button[aria-label="每日练功"]');
        await page.waitFor(`document.querySelector(".daily-gym-stage .daily-gym-start")`, { description: "drill stage rendered" });
        await page.assertHealthyLayout("ui03-drill-800x600");

        // Core 800x600 closing condition: current exercise title + Start button visible above 600px fold WITHOUT scrolling!
        const firstScreen = await page.evaluate(`(() => {
          const title = document.querySelector(".daily-gym-session-heading h3");
          const start = document.querySelector(".daily-gym-start");
          const narrowBar = document.querySelector(".daily-gym-narrow-bar");
          const dirVisible = Boolean(document.querySelector(".daily-gym-library"));
          const board = document.querySelector(".theory-fretboard");
          const cells = Array.from(document.querySelectorAll(".theory-fretboard .theory-cell"));
          const boardRect = board?.getBoundingClientRect();
          return {
            titleText: title?.textContent?.trim(),
            titleRect: title?.getBoundingClientRect().toJSON(),
            startRect: start?.getBoundingClientRect().toJSON(),
            hasNarrowBar: Boolean(narrowBar),
            dirVisible,
            cellCount: cells.length,
            boardWidth: boardRect?.width || 0,
            viewportH: window.innerHeight,
          };
        })()`);
        assert.ok(firstScreen.hasNarrowBar, "Expected collapsible narrow directory bar at 800x600");
        assert.equal(firstScreen.dirVisible, false, "Directory should start collapsed on 800x600 so session is first-screen");
        assert.ok(firstScreen.titleRect.top >= 0 && firstScreen.titleRect.bottom <= 600, `Exercise title below fold at 800x600: ${JSON.stringify(firstScreen.titleRect)}`);
        assert.ok(firstScreen.startRect.top >= 0 && firstScreen.startRect.bottom <= 600, `Start button below fold at 800x600: ${JSON.stringify(firstScreen.startRect)}`);
        assert.equal(firstScreen.cellCount, 6 * 18, "All 6 strings x 18 frets rendered");
        await page.capture("08-drill-800x600-first-screen");

        // Open narrow directory -> pick another exercise -> auto-closes directory & updates current exercise!
        await page.clickButtonText("切换练习", { rootSelector: ".daily-gym-narrow-bar" });
        await page.waitFor(`document.querySelector(".daily-gym-library")`, { description: "narrow directory opened" });
        const pickedTitle = await page.evaluate(`(() => {
          const items = Array.from(document.querySelectorAll('.daily-gym-library [aria-label="练习目录"] button'));
          const second = items[1];
          return second?.getAttribute("title") || "";
        })()`);
        await page.evaluate(`document.querySelectorAll('.daily-gym-library [aria-label="练习目录"] button')[1].click()`);
        await page.waitFor(`!document.querySelector(".daily-gym-library")`, { description: "directory auto-closed after picking exercise" });
        const newTitle = await page.evaluate(`document.querySelector(".daily-gym-session-heading h3").textContent.trim()`);
        assert.equal(newTitle, pickedTitle, "Exercise should switch to picked item");

        // Toggling fretboard compact/full/hidden & resizing to 900x620 must NOT reset selected exercise!
        await page.clickButtonText("完整", { rootSelector: ".theory-board-card" });
        await page.clickButtonText("隐藏", { rootSelector: ".theory-board-card" });
        await page.clickButtonText("紧凑", { rootSelector: ".theory-board-card" });
        await page.setViewport(900, 620);
        await page.waitFor(`document.querySelector(".daily-gym-library")`, { description: "side-by-side directory visible at 900x620" });
        const afterResizeTitle = await page.evaluate(`document.querySelector(".daily-gym-session-heading h3").textContent.trim()`);
        assert.equal(afterResizeTitle, pickedTitle, "Resizing & toggling board must not reset current exercise");
        await page.assertHealthyLayout("ui03-drill-900x620");
        await page.capture("09-drill-900x620-side-by-side");
      } finally {
        await page.dispose();
      }
    });

    // ------------------------------------------------------------------
    // UI-04: Practice empty state (standalone metronome), error & filter states
    // ------------------------------------------------------------------
    await step("UI-04 Practice empty state hides score controls & keeps standalone metronome; error state & dedup", async () => {
      const page = await createPage(browser, { width: 1240, height: 760, initScript: buildMockTauriScript({ fixtureMode: "empty", theme: "light" }) });
      try {
        await page.goto(`${baseUrl}/`);
        await page.waitFor(`document.querySelector(".studio-welcome")`, { description: "compose empty state" });

        // Verify sidebar does NOT duplicate "新建空白曲谱" inside empty list
        const sidebarDupBtn = await page.evaluate(`Array.from(document.querySelectorAll('#library-results button')).some(b => b.textContent.includes('新建空白曲谱'))`);
        assert.equal(sidebarDupBtn, false, "Sidebar empty list should explain library purpose instead of duplicating central CTA");

        // Switch to Practice with empty library
        await page.clickSelector('nav.studio-modes button[aria-label="上琴练曲"]');
        await page.waitFor(`document.querySelector('.studio-welcome[data-welcome-mode="practice"]')`, {
          description: "practice-specific empty welcome state",
        });
        const practiceEmptyCheck = await page.evaluate(`(() => {
          const welcomeText = document.querySelector(".studio-welcome")?.textContent || "";
          const dockButtons = Array.from(document.querySelectorAll(".practice-dock button")).map(b => (b.textContent || b.getAttribute("aria-label") || "").trim());
          const hasZoom = Boolean(document.querySelector('footer button[aria-label="放大谱面"]'));
          return { welcomeText, dockButtons, hasZoom };
        })()`);
        assert.ok(practiceEmptyCheck.welcomeText.includes("还没有可练习的曲谱"), `Expected practice empty guidance, got: ${practiceEmptyCheck.welcomeText}`);
        assert.ok(!practiceEmptyCheck.dockButtons.some((t) => t.includes("滚屏") || t.includes("绑定伴奏") || t.includes("全屏")),
          `Targetless score controls should be hidden in empty PracticeDock: ${JSON.stringify(practiceEmptyCheck.dockButtons)}`);
        assert.equal(practiceEmptyCheck.hasZoom, false, "Zoom controls should not appear in footer without an active score");

        // Standalone metronome starts & stops cleanly!
        await page.clickButtonText("节拍器", { rootSelector: ".practice-dock" });
        await page.waitFor(`window.__MOCK_TAURI_LOG__.some(x => x.cmd === "start_metronome")`, { description: "standalone metronome started" });
        await page.clickButtonText("BPM", { rootSelector: ".practice-dock" });
        await page.waitFor(`window.__MOCK_TAURI_LOG__.some(x => x.cmd === "stop_metronome")`, { description: "standalone metronome stopped" });
        await page.capture("10-practice-empty-standalone-1240x760");
      } finally {
        await page.dispose();
      }

      // Controlled catalog load failure -> shows error state (NOT empty-library welcome) + deduplicates duplicate error toasts!
      const errPage = await createPage(browser, { width: 1240, height: 760, initScript: buildMockTauriScript({ fixtureMode: "empty", failCatalog: true }) });
      try {
        await errPage.goto(`${baseUrl}/`);
        await errPage.waitFor(`document.querySelector(".studio-welcome")?.textContent?.includes("曲库读取失败")`, {
          description: "catalog error welcome state",
        });
        const errorToastCount = await errPage.evaluate(`document.querySelectorAll('[data-sonner-toast][data-type="error"]').length`);
        assert.equal(errorToastCount, 1, `Duplicate simultaneous catalog errors should deduplicate to 1 toast, got ${errorToastCount}`);

        // Recover via Retry button
        await errPage.evaluate(`window.__MOCK_TAURI_SET_CATALOG_FAIL__(false)`);
        await errPage.clickButtonText("重试读取曲库");
        await errPage.waitFor(`document.querySelector(".studio-welcome")?.textContent?.includes("新建空白曲谱")`, {
          description: "recovered to empty compose welcome after retry",
        });
      } finally {
        await errPage.dispose();
      }
    });

    // ------------------------------------------------------------------
    // UI-06: Dialog focus entry/return, nested Esc, post-close Space guard, toast bounds
    // ------------------------------------------------------------------
    await step("UI-06 Dialog focus, single-layer nested Esc, post-close Space guard & short-window footer reachability", async () => {
      const page = await createPage(browser, { width: 800, height: 600, initScript: buildMockTauriScript({ fixtureMode: "multi", theme: "light" }) });
      try {
        await page.goto(`${baseUrl}/`);
        await page.waitFor(`document.querySelector("#paper")`, { description: "score ready" });

        // 1. Open ShortcutsDialog from left-rail trigger button -> Esc closes -> focus returns to trigger -> first Space does NOT reopen!
        await page.clickSelector('nav.studio-modes button[aria-label*="快捷键"]');
        await page.waitFor(`document.querySelector('dialog[open]')`, { description: "ShortcutsDialog opened" });
        const focusInDialog = await page.evaluate(`Boolean(document.querySelector('dialog[open]')?.contains(document.activeElement))`);
        assert.ok(focusInDialog, "Focus should enter ShortcutsDialog on open");
        const footerReachable = await page.evaluate(`(() => {
          const btn = document.querySelector('dialog[open] .studio-dialog-footer button');
          const r = btn?.getBoundingClientRect();
          return Boolean(r && r.bottom <= window.innerHeight && r.top >= 0);
        })()`);
        assert.ok(footerReachable, "Dialog footer Close button should remain reachable inside 800x600 viewport");

        await page.pressKey("Escape");
        await page.waitFor(`!document.querySelector('dialog[open]')`, { description: "ShortcutsDialog closed on Esc" });
        await new Promise((r) => setTimeout(r, 80));
        const returnedToTrigger = await page.evaluate(`document.activeElement?.getAttribute("aria-label")?.includes("快捷键")`);
        assert.ok(returnedToTrigger, "Focus should return to trigger button after dialog closes");

        // Press Space right after closing dialog -> MUST NOT reopen ShortcutsDialog!
        await page.pressKey(" ", { code: "Space", text: " " });
        await new Promise((r) => setTimeout(r, 300));
        const reopened = await page.evaluate(`Boolean(document.querySelector('dialog[open]'))`);
        assert.equal(reopened, false, "First Space after closing dialog must NOT re-click the trigger button!");

        // 2. Open TransposeScoreDialog via "编排" menu -> open nested StudioSelect -> first Esc closes ONLY select, second Esc closes dialog!
        await page.clickButtonText("编排", { rootSelector: ".compose-toolbar" });
        await page.waitFor(`document.querySelector('[role="menu"]')`, { description: "arrangement menu opened" });
        await page.clickButtonText("按调名批量移调", { rootSelector: '[role="menu"]' });
        await page.waitFor(`document.querySelector('dialog[open]')?.textContent?.includes("按调名批量移调")`, {
          description: "TransposeScoreDialog opened",
        });
        await page.capture("11-dialog-transpose-800x600");
        const actionsReachable = await page.evaluate(`(() => {
          const btns = Array.from(document.querySelectorAll('dialog[open] .studio-dialog-actions button'));
          return btns.length >= 2 && btns.every((b) => {
            const r = b.getBoundingClientRect();
            return r.top >= 0 && r.bottom <= window.innerHeight;
          });
        })()`);
        assert.ok(actionsReachable, "TransposeScoreDialog Confirm & Cancel buttons should stay inside 800x600 viewport");
        await page.clickSelector('dialog[open] button[role="combobox"]');
        await page.waitFor(`document.querySelector('[role="listbox"][data-state="open"]')`, { description: "nested StudioSelect opened" });
        await page.pressKey("Escape");
        await page.waitFor(`!document.querySelector('[role="listbox"][data-state="open"]')`, { description: "nested StudioSelect closed on 1st Esc" });
        const dialogStillOpen = await page.evaluate(`Boolean(document.querySelector('dialog[open]'))`);
        assert.ok(dialogStillOpen, "Parent TransposeScoreDialog must stay open after closing nested Select with Esc");
        await page.pressKey("Escape");
        await page.waitFor(`!document.querySelector('dialog[open]')`, { description: "TransposeScoreDialog closed on 2nd Esc" });

        // 3. Space inside library search input inserts a space and NEVER triggers practice scroll!
        await page.clickSelector('nav.studio-modes button[aria-label="上琴练曲"]');
        await page.waitFor(`document.querySelector(".practice-dock")`, { description: "practice mode ready" });
        await page.clickSelector('header button[aria-controls="studio-library"]');
        await page.waitFor(`document.querySelector("#library-query")`, { description: "library sidebar expanded in practice mode" });
        await page.clickSelector("#library-query");
        await page.pressKey(" ", { code: "Space", text: " " });
        const inputVal = await page.evaluate(`document.getElementById("library-query").value`);
        assert.equal(inputVal, " ", "Space inside search input must type a space");
        const scrollActive = await page.evaluate(`document.querySelector('.practice-dock-scroll')?.getAttribute("aria-pressed")`);
        assert.notEqual(scrollActive, "true", "Space inside search input must NOT start practice scroll");

        // 4. In Practice mode, closing ShortcutsDialog and pressing Space must NOT reopen ShortcutsDialog and instead controls practice!
        await page.clickSelector('nav.studio-modes button[aria-label*="快捷键"]');
        await page.waitFor(`document.querySelector('dialog[open]')`, { description: "ShortcutsDialog opened in practice mode" });
        await page.pressKey("Escape");
        await page.waitFor(`!document.querySelector('dialog[open]')`, { description: "ShortcutsDialog closed in practice mode" });
        await page.pressKey(" ", { code: "Space", text: " " });
        await new Promise((r) => setTimeout(r, 250));
        const reopenedInPractice = await page.evaluate(`Boolean(document.querySelector('dialog[open]'))`);
        assert.equal(reopenedInPractice, false, "First Space after closing dialog in Practice mode must NOT reopen dialog");
        const scrollStartedInPractice = await page.evaluate(`document.querySelector('.practice-dock-scroll')?.getAttribute("aria-pressed")`);
        assert.equal(scrollStartedInPractice, "true", "First Space after closing dialog in Practice mode should toggle practice scroll");

        assert.deepEqual(page.exceptions, []);
      } finally {
        await page.dispose();
      }
    });

    // ------------------------------------------------------------------
    // UI-08: Narrow compose sidebar temporary collapse, manual override & resize
    // ------------------------------------------------------------------
    await step("UI-08 Narrow compose sidebar auto-collapse, manual override, inspector isolation & resize", async () => {
      const page = await createPage(browser, { width: 800, height: 600, initScript: buildMockTauriScript({ fixtureMode: "multi", theme: "light" }) });
      try {
        await page.goto(`${baseUrl}/`);
        await page.waitFor(`document.querySelector("#paper canvas#score") && !document.querySelector("#studio-library")`, {
          description: "800x600 startup restore auto-collapses sidebar so score paper gets full reading width",
        });
        await page.assertHealthyLayout("ui08-compose-800x600-auto-collapsed");
        await page.capture("12-compose-800x600-auto-collapsed");

        const collapsedMetrics = await page.evaluate(`(() => {
          const paper = document.querySelector("#paper canvas#score")?.getBoundingClientRect();
          const zoomText = document.querySelector('footer button[title*="适应窗口"]')?.textContent?.trim() || "";
          return { width: Math.round(paper?.width || 0), zoom: Number(zoomText.replace("%", "")) };
        })()`);
        assert.ok(collapsedMetrics.width >= 600, `Expected collapsed 800x600 canvas >= 600px, got ${collapsedMetrics.width}px`);
        assert.ok(collapsedMetrics.zoom >= 72, `Expected collapsed 800x600 fit zoom >= 72%, got ${collapsedMetrics.zoom}%`);

        // A resize outside compose must give the same reading width on return as a narrow startup.
        const visitPractice = async (resizeWhileAway) => {
          await page.clickSelector('nav.studio-modes button[aria-label="上琴练曲"]');
          await page.waitFor('document.querySelector(".practice-dock-scroll")', { description: "practice mounted" });
          if (resizeWhileAway) await page.setViewport(800, 600);
          await page.clickSelector('nav.studio-modes button[aria-label="写谱编曲"]');
          await page.waitFor('document.querySelector(".compose-toolbar")', { description: "returned to compose" });
        };
        await page.setViewport(1240, 760);
        await page.waitFor('document.querySelector("#studio-library")', { description: "wide compose restored library" });
        await visitPractice(true);
        await page.waitFor(`!document.querySelector("#studio-library") &&
          Math.round(document.querySelector("#paper canvas#score")?.getBoundingClientRect().width) === ${collapsedMetrics.width}`, {
          description: "return from resized practice restores narrow compose reading width",
        });

        // Manually open sidebar -> canvas shrinks, and switching to Song 2 MUST preserve user's open sidebar!
        await page.clickSelector('header button[aria-controls="studio-library"]');
        await page.waitFor(`document.querySelector("#studio-library")`, { description: "user manually opened sidebar at 800x600" });
        const openMetrics = await page.evaluate(`Math.round(document.querySelector("#paper canvas#score")?.getBoundingClientRect()?.width || 0)`);
        assert.ok(openMetrics < collapsedMetrics.width - 120, `Open sidebar (${openMetrics}px) should be noticeably narrower than auto-collapsed (${collapsedMetrics.width}px)`);

        await page.clickButtonText("海阔天空", { rootSelector: "#studio-library" });
        await page.waitFor(`document.querySelector('.studio-context-title')?.textContent?.includes("海阔天空")`, {
          description: "switched to Song 2 while sidebar stayed open",
        });
        const stayedOpenOnSwitch = await page.evaluate(`Boolean(document.querySelector("#studio-library") && document.querySelector('#studio-library .studio-library-row[aria-current="true"]')?.textContent?.includes("海阔天空"))`);
        assert.ok(stayedOpenOnSwitch, "Manually opened sidebar must stay open after switching songs and highlight active song");

        // Open & close Right Inspector (Tuner) -> temporarily hides sidebar, then restores it because user had opened it!
        await page.clickSelector('header button[aria-label="吉他实时调音器"]');
        await page.waitFor(`document.querySelector(".studio-inspector") && !document.querySelector("#studio-library")`, {
          description: "inspector temporarily collapsed manually opened sidebar",
        });
        await page.clickSelector('.studio-inspector button[aria-label="收起侧板"]');
        await page.waitFor(`!document.querySelector(".studio-inspector") && document.querySelector("#studio-library")`, {
          description: "closing inspector restored manually opened sidebar",
        });

        await visitPractice(false);
        await page.waitFor('document.querySelector("#studio-library")', {
          description: "return from practice respects manually reopened library",
        });

        // Keyboard-resizing splitter must NOT collapse sidebar!
        await page.clickSelector('.studio-resizer');
        await page.pressKey("ArrowRight");
        const openAfterSplit = await page.evaluate(`Boolean(document.querySelector("#studio-library"))`);
        assert.ok(openAfterSplit, "Adjusting sidebar splitter must preserve open sidebar");

        // Set manual zoom (click Zoom In) and verify 800 -> 900 -> 1240 -> 800 preserves manual zoom and restores wide layout
        await page.clickSelector('header button[aria-controls="studio-library"]'); // manual close
        await page.waitFor(`!document.querySelector("#studio-library")`, { description: "user manually closed sidebar" });
        await page.clickSelector('footer button[aria-label="放大谱面"]');
        const manualZoom = await page.evaluate(`document.querySelector('footer button[title*="适应窗口"]')?.textContent?.trim()`);
        await page.setViewport(1240, 760);
        const closedAtWide = await page.evaluate(`!document.querySelector("#studio-library")`);
        assert.ok(closedAtWide, "Widening to 1240x760 must NOT reopen a sidebar that user manually closed");
        const zoomAfterWide = await page.evaluate(`document.querySelector('footer button[title*="适应窗口"]')?.textContent?.trim()`);
        assert.equal(zoomAfterWide, manualZoom, "Resizing across breakpoints must preserve user manual zoom");
        await page.assertHealthyLayout("ui08-after-resize-1240x760");
      } finally {
        await page.dispose();
      }

      // Separate auto-collapsed session: verify widening 800 -> 900 -> 1240 restores auto-collapsed sidebar,
      // and empty library at 800x600 keeps sidebar open until score creation!
      const autoPage = await createPage(browser, { width: 800, height: 600, initScript: buildMockTauriScript({ fixtureMode: "empty", theme: "light" }) });
      try {
        await autoPage.goto(`${baseUrl}/`);
        await autoPage.waitFor(`document.querySelector("#studio-library") && document.querySelector(".studio-welcome")`, {
          description: "empty library at 800x600 keeps sidebar open so user can find library",
        });
        await autoPage.clickButtonText("新建空白曲谱", { rootSelector: ".studio-welcome" });
        await autoPage.waitFor(`document.querySelector("#paper") && !document.querySelector("#studio-library")`, {
          description: "creating first score at 800x600 auto-collapses sidebar once",
        });
        // Opening & closing inspector while auto-collapsed MUST NOT reopen sidebar!
        await autoPage.clickSelector('header button[aria-label="吉他实时调音器"]');
        await autoPage.waitFor(`document.querySelector(".studio-inspector")`, { description: "inspector opened while narrow-collapsed" });
        await autoPage.clickSelector('.studio-inspector button[aria-label="收起侧板"]');
        await autoPage.waitFor(`!document.querySelector(".studio-inspector")`, { description: "inspector closed" });
        const stillCollapsed = await autoPage.evaluate(`!document.querySelector("#studio-library")`);
        assert.ok(stillCollapsed, "Closing inspector must NOT reopen a narrow-compose auto-collapsed sidebar");

        // Widening 800 -> 900 -> 1240 restores auto-collapsed sidebar cleanly!
        await autoPage.setViewport(900, 620);
        await autoPage.setViewport(1240, 760);
        await autoPage.waitFor(`document.querySelector("#studio-library")`, {
          description: "widening to 1240x760 restores auto-collapsed sidebar",
        });
        assert.deepEqual(autoPage.exceptions, []);
      } finally {
        await autoPage.dispose();
      }
    });

    // ------------------------------------------------------------------
    // UI-09: Practice dock primary action clarity, collapsing & backing transport
    // ------------------------------------------------------------------
    await step("UI-09 Practice dock primary action clarity, compact collapsing & backing playback", async () => {
      // 1. Multi-page score without backing: silent scroll vs TAB preview + compact collapsing at 900x620 & 800x600
      const page = await createPage(browser, { width: 900, height: 620, initScript: buildMockTauriScript({ fixtureMode: "multi", theme: "light" }) });
      try {
        await page.goto(`${baseUrl}/`);
        await page.waitFor(`document.querySelector("#paper")`, { description: "score loaded" });
        await page.clickSelector('nav.studio-modes button[aria-label="上琴练曲"]');
        await page.waitFor(`document.querySelector('.practice-dock[data-compact-dock="true"]')`, {
          description: "compact practice dock active at 900x620",
        });
        await page.assertHealthyLayout("ui09-practice-compact-light-900x620");
        await page.capture("13-practice-dock-900x620-compact");

        // Verify duplicate inline "绑定伴奏" and "编辑当前处 / 改谱" are folded into overflowMenu at 900x620
        const dockCheck = await page.evaluate(`(() => {
          const dock = document.querySelector(".practice-dock");
          const scrollBtn = dock.querySelector(".practice-dock-scroll");
          const r = scrollBtn?.getBoundingClientRect();
          const hit = r ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
          const inlineTexts = Array.from(dock.querySelectorAll("button")).map((b) => (b.textContent || b.getAttribute("aria-label") || "").trim());
          return {
            scrollText: scrollBtn?.textContent?.trim(),
            centerClickable: Boolean(hit && scrollBtn?.contains(hit)),
            hasInlineAttach: inlineTexts.some((t) => t.includes("绑定伴奏")),
            hasInlineEdit: inlineTexts.some((t) => t.includes("编辑当前处")),
          };
        })()`);
        assert.ok(dockCheck.scrollText?.includes("开始滚屏"), `Expected explicit silent-scroll verb "开始滚屏", got: ${dockCheck.scrollText}`);
        assert.ok(dockCheck.centerClickable, "Primary scroll button center must be clickable (not occluded)");
        assert.equal(dockCheck.hasInlineAttach, false, "绑定伴奏 should fold into 更多 menu on compact dock");
        assert.equal(dockCheck.hasInlineEdit, false, "改谱 should fold into 更多 menu on compact dock");

        // Verify folded items are accessible inside overflowMenu, then close and check scroll clearance
        await page.clickSelector('.practice-dock button[aria-label="更多练琴与伴奏操作"]');
        await page.waitFor(`document.querySelector('[role="menu"]')?.textContent?.includes("绑定伴奏")`, {
          description: "overflow menu exposes folded 绑定伴奏 & 改谱 actions",
        });
        await page.pressKey("Escape");
        await page.waitFor(`!document.querySelector('[role="menu"]')`, { description: "overflow menu closed" });

        // Switch to TAB preview mode -> start -> pause -> resume -> resize must not restart -> stop!
        await page.clickButtonText("六线谱", { rootSelector: ".practice-dock" });
        await page.waitFor(`Boolean(document.querySelector(".practice-dock .practice-dock-play")?.textContent?.includes("试听"))`, {
          description: "switched primary action to TAB preview",
        });
        await page.clickSelector(".practice-dock .practice-dock-play");
        await page.waitFor(`window.__MOCK_TAURI_LOG__.filter(x => x.cmd === "start_tab_preview").length === 1`, {
          description: "TAB preview started once",
        });
        await page.waitFor(`Boolean(document.querySelector(".practice-dock .practice-dock-play")?.textContent?.includes("暂停试听"))`, {
          description: "TAB preview transitioned to 暂停试听",
        });
        await page.clickSelector(".practice-dock .practice-dock-play");
        await page.waitFor(`Boolean(document.querySelector(".practice-dock .practice-dock-play")?.textContent?.includes("继续试听"))`, {
          description: "TAB preview paused to 继续试听",
        });
        await page.clickSelector(".practice-dock .practice-dock-play");
        await page.waitFor(`Boolean(document.querySelector(".practice-dock .practice-dock-play")?.textContent?.includes("暂停试听"))`, {
          description: "TAB preview resumed to 暂停试听",
        });
        await page.setViewport(800, 600);
        await page.setViewport(1240, 760);
        const tabStartsAfterResize = await page.evaluate(`window.__MOCK_TAURI_LOG__.filter(x => x.cmd === "start_tab_preview").length`);
        assert.equal(tabStartsAfterResize, 1, "Resizing dock across breakpoints must NOT restart TAB preview");
        await page.clickSelector('.practice-dock button[aria-label*="停止六线谱试听"]');
        await page.waitFor(`window.__MOCK_TAURI_LOG__.some(x => x.cmd === "stop_tab_preview")`, {
          description: "TAB preview stopped cleanly",
        });

        // Start TAB preview again, stop via Escape -> focus returns to <main tabIndex=-1> WITHOUT a native browser outline box
        await page.clickSelector(".practice-dock .practice-dock-play");
        await page.waitFor(`window.__MOCK_TAURI_LOG__.filter(x => x.cmd === "start_tab_preview").length === 2`, {
          description: "TAB preview restarted for Esc focus check",
        });
        await page.pressKey("Escape");
        await page.waitFor(`window.__MOCK_TAURI_LOG__.filter(x => x.cmd === "stop_tab_preview").length >= 2`, {
          description: "Escape stopped TAB preview",
        });
        const mainFocusCheck = await page.evaluate(`(() => {
          const el = document.activeElement;
          const style = el ? getComputedStyle(el) : null;
          return {
            tag: el?.tagName ?? null,
            outlineStyle: style?.outlineStyle ?? null,
            outlineWidth: style?.outlineWidth ?? null,
          };
        })()`);
        assert.equal(mainFocusCheck.tag, "MAIN", `Expected Escape in practice to return focus to MAIN, got: ${mainFocusCheck.tag}`);
        assert.equal(mainFocusCheck.outlineStyle, "none", `Programmatic focus on <main> must not draw a browser outline box (got ${mainFocusCheck.outlineStyle} ${mainFocusCheck.outlineWidth})`);
      } finally {
        await page.dispose();
      }

      // 2. Backing-bound score: clear 播放伴奏 / 暂停伴奏 / 继续伴奏 / 停止 + dark & light across breakpoints
      const backingPage = await createPage(browser, { width: 900, height: 620, initScript: buildMockTauriScript({ fixtureMode: "backing", theme: "dark" }) });
      try {
        await backingPage.goto(`${baseUrl}/`);
        await backingPage.waitFor(`document.querySelector("#paper")`, { description: "backing score loaded" });
        await backingPage.clickSelector('nav.studio-modes button[aria-label="上琴练曲"]');
        await backingPage.waitFor(`document.querySelector("#backing-play")`, { description: "backing transport rendered" });
        const isDark = await backingPage.evaluate(`document.documentElement.classList.contains("dark")`);
        assert.equal(isDark, true, "Backing dark-mode verification page must actually render in dark mode");
        await backingPage.assertHealthyLayout("ui09-practice-backing-dark-900x620");
        await backingPage.capture("14-practice-backing-900x620");

        const playLabelIdle = await backingPage.evaluate(`document.querySelector("#backing-play")?.textContent?.trim()`);
        assert.ok(playLabelIdle?.includes("播放伴奏"), `Expected explicit "播放伴奏" button label, got: ${playLabelIdle}`);

        await backingPage.clickSelector("#backing-play");
        await backingPage.waitFor(`document.querySelector("#backing-play")?.textContent?.includes("暂停伴奏")`, {
          description: "backing transitioned to playing (暂停伴奏)",
        });
        const backingStarts = await backingPage.evaluate(`window.__MOCK_TAURI_LOG__.filter(x => x.cmd === "start_backing").length`);
        assert.equal(backingStarts, 1, "Backing should start exactly once");

        // Pause via Space, then Stop via Stop button
        await backingPage.pressKey(" ", { code: "Space", text: " " });
        await backingPage.waitFor(`document.querySelector("#backing-play")?.textContent?.includes("继续伴奏")`, {
          description: "Space paused backing (继续伴奏)",
        });
        await backingPage.clickSelector("#backing-stop");
        await backingPage.waitFor(`document.querySelector("#backing-play")?.textContent?.includes("播放伴奏")`, {
          description: "Stop reset backing to 播放伴奏",
        });

        await backingPage.setViewport(800, 600);
        await backingPage.assertHealthyLayout("ui09-practice-backing-dark-800x600");
        await backingPage.setViewport(1240, 760);
        await backingPage.assertHealthyLayout("ui09-practice-backing-dark-1240x760");
        assert.deepEqual(backingPage.exceptions, []);
      } finally {
        await backingPage.dispose();
      }
    });

    // 11. R8 & R10 Settings restore flow:
    //     - Canceling restore confirmation performs 0 native restores, leaves no stuck busy state,
    //       and keeps the open old score immediately editable in Compose.
    //     - Rapid duplicate confirmation executes strictly 1 native restore (single-flight).
    //     - Post-commit auxiliary reload failure (load_theory_notebook) displays explicit partial-failure
    //       alert banner; clicking "重试加载失败项" reloads ONLY the failed item without re-invoking restore.
    await step("R8/R10 Settings restore: cancel keeps score editable, single-flight confirm & partial reload retry", async () => {
      const page = await createPage(browser, {
        width: 1240,
        height: 760,
        initScript: buildMockTauriScript({ fixtureMode: "restore" }),
      });
      try {
        await page.goto(`${baseUrl}/`);
        await page.waitFor(`document.querySelector("#paper")`, { description: "restore fixture score rendered" });

        // Open Settings -> Backup & Migration tab
        await page.clickSelector("#open-settings");
        await page.waitFor(
          `Array.from(document.querySelectorAll('.studio-inline-view [role="tab"]')).some(b => (b.textContent || "").includes("备份与迁移"))`,
          { description: "settings panel tabs loaded" },
        );
        await page.clickButtonText("备份与迁移", { rootSelector: ".studio-inline-view" });
        await page.waitFor(
          `Array.from(document.querySelectorAll(".studio-inline-view button")).some(b => (b.textContent || "").includes("恢复选中快照") && !b.disabled)`,
          { description: "restore snapshot button ready" },
        );

        // 1. Cancel confirmation -> 0 native restore calls, no stuck busy, old score still editable!
        await page.evaluate(`window.__MOCK_CONFIRM_QUEUE__.push(false)`);
        await page.clickButtonText("恢复选中快照", { rootSelector: ".studio-inline-view" });
        await page.waitFor(`window.__MOCK_CONFIRM_LOG__.length === 1`, { description: "cancel confirmation recorded" });
        const cancelCheck = await page.evaluate(`(() => {
          const restoreBtn = Array.from(document.querySelectorAll(".studio-inline-view button"))
            .find(b => (b.textContent || "").includes("恢复选中快照"));
          return {
            confirmMsg: window.__MOCK_CONFIRM_LOG__[0]?.message || "",
            restoreCalls: window.__MOCK_TAURI_LOG__.filter(x => x.cmd === "restore_library_snapshot").length,
            buttonDisabled: Boolean(restoreBtn?.disabled),
          };
        })()`);
        assert.match(cancelCheck.confirmMsg, /恢复范围/, "confirm dialog must describe replace scope");
        assert.match(cancelCheck.confirmMsg, /恢复前/, "confirm dialog must describe safety snapshot & rollback");
        assert.equal(cancelCheck.restoreCalls, 0, "canceling restore must perform 0 native restore calls");
        assert.equal(cancelCheck.buttonDisabled, false, "restore button must not be stuck busy after cancel");

        // Close Settings and verify old score is still editable in Compose!
        await page.clickButtonText("返回工作区", { rootSelector: ".studio-inline-view" });
        await page.waitFor(`!document.querySelector(".studio-inline-view")`, {
          description: "settings inline view closed after cancel",
        });
        const titleEdited = await page.evaluate(`(() => {
          const input = document.querySelector('#paper input[aria-label="曲名"], #paper input[placeholder*="曲名"]');
          if (!input) return false;
          input.focus();
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
          setter?.call(input, "取消恢复后继续编辑的曲名");
          input.dispatchEvent(new Event("input", { bubbles: true }));
          return true;
        })()`);
        assert.equal(titleEdited, true, "Score title input must be editable in Compose after canceling restore");
        await page.waitFor(
          `document.querySelector('#paper input[aria-label="曲名"], #paper input[placeholder*="曲名"]')?.value === "取消恢复后继续编辑的曲名"`,
          { description: "React committed edited title draft" },
        );
        await page.pressKey("Enter");
        await page.waitFor(
          `window.__MOCK_TAURI_LOG__.some(x => x.cmd === "edit_score_details" && x.args?.details?.title === "取消恢复后继续编辑的曲名")`,
          { description: "old score edit persisted after canceling restore" },
        );

        // 2. Reopen Settings -> Backup, inject one-shot load_theory_notebook failure after commit,
        //    and fire rapid duplicate clicks on "恢复选中快照" while confirm is delayed!
        await page.clickSelector("#open-settings");
        await page.waitFor(
          `Array.from(document.querySelectorAll('.studio-inline-view [role="tab"]')).some(b => (b.textContent || "").includes("备份与迁移"))`,
          { description: "settings reopened with tabs loaded" },
        );
        await page.clickButtonText("备份与迁移", { rootSelector: ".studio-inline-view" });
        await page.waitFor(
          `Array.from(document.querySelectorAll(".studio-inline-view button")).some(b => (b.textContent || "").includes("恢复选中快照") && !b.disabled)`,
          { description: "restore snapshot button ready for commit test" },
        );

        await page.evaluate(`(() => {
          window.__MOCK_FAULT_CONFIG__.failNotebookReloadAfterCommitCount = 1;
          window.__MOCK_FAULT_CONFIG__.restoreDelayMs = 40;
          window.__MOCK_CONFIRM_QUEUE__.push({ result: true, delayMs: 80 }, { result: true, delayMs: 80 });
          const btn = Array.from(document.querySelectorAll(".studio-inline-view button"))
            .find(b => (b.textContent || "").includes("恢复选中快照"));
          // Rapid double-click to verify single-flight confirmation & restore guard.
          btn.click();
          btn.click();
        })()`);

        // Wait for the partial-failure banner and enabled "重试加载失败项" button (proving busy cleared!)
        await page.waitFor(
          `(() => {
            const alert = Array.from(document.querySelectorAll('.studio-inline-view [role="alert"]'))
              .find(el => (el.textContent || "").includes("曲库已恢复，部分附属数据加载失败"));
            const retryBtn = alert && Array.from(alert.querySelectorAll("button"))
              .find(b => (b.textContent || "").includes("重试加载失败项"));
            return Boolean(alert && retryBtn && !retryBtn.disabled);
          })()`,
          { timeoutMs: 8000, description: "partial auxiliary failure banner rendered with enabled retry button" },
        );

        const afterPartialFailure = await page.evaluate(`(() => {
          const alert = Array.from(document.querySelectorAll('.studio-inline-view [role="alert"]'))
            .find(el => (el.textContent || "").includes("曲库已恢复，部分附属数据加载失败"));
          return {
            confirmCount: window.__MOCK_CONFIRM_LOG__.length,
            restoreCalls: window.__MOCK_TAURI_LOG__.filter(x => x.cmd === "restore_library_snapshot").length,
            notebookLoads: window.__MOCK_TAURI_LOG__.filter(x => x.cmd === "load_theory_notebook").length,
            alertText: alert?.textContent || "",
          };
        })()`);
        assert.equal(afterPartialFailure.confirmCount, 2, "rapid double-click must trigger strictly 1 confirmation (2 total incl. cancel)");
        assert.equal(afterPartialFailure.restoreCalls, 1, "rapid double-click must invoke restore_library_snapshot strictly once");
        assert.match(afterPartialFailure.alertText, /收集本/, "partial-failure banner must identify failed auxiliary store");

        // 3. Click "重试加载失败项" -> reloads ONLY the failed notebook store, clears banner, restore count stays 1!
        await page.clickButtonText("重试加载失败项", { rootSelector: ".studio-inline-view" });
        await page.waitFor(
          `!Array.from(document.querySelectorAll('.studio-inline-view [role="alert"]'))
            .some(el => (el.textContent || "").includes("曲库已恢复，部分附属数据加载失败"))`,
          { timeoutMs: 6000, description: "partial failure banner cleared after targeted retry" },
        );

        const afterRetry = await page.evaluate(`(() => ({
          restoreCalls: window.__MOCK_TAURI_LOG__.filter(x => x.cmd === "restore_library_snapshot").length,
          notebookLoads: window.__MOCK_TAURI_LOG__.filter(x => x.cmd === "load_theory_notebook").length,
          unknownCommands: window.__MOCK_TAURI_UNKNOWN__.map(x => x.cmd),
        }))()`);
        assert.equal(afterRetry.restoreCalls, 1, "targeted retry must NEVER re-invoke restore_library_snapshot");
        assert.ok(
          afterRetry.notebookLoads > afterPartialFailure.notebookLoads,
          "targeted retry must re-invoke load_theory_notebook",
        );
        assert.deepEqual(afterRetry.unknownCommands, [], "restore flow must have zero unhandled mock commands");
        await page.assertHealthyLayout("r8-r10-settings-restore-1240x760");
        assert.deepEqual(page.exceptions, []);
      } finally {
        await page.dispose();
      }
    });

    if (injectFailure === "blank") {
      await step("UI-10 Negative fault check: blank root must fail", async () => {
        const page = await createPage(browser, { width: 1240, height: 760, initScript: buildMockTauriScript({ fixtureMode: "empty" }) });
        try {
          await page.goto(`${baseUrl}/`);
          await page.waitFor(`document.querySelector(".studio-welcome")`, { description: "ready" });
          await page.evaluate(`document.getElementById("root").innerHTML = ""`);
          const nonEmpty = await page.evaluate(`(document.getElementById("root")?.innerHTML || "").trim().length > 0`);
          assert.ok(nonEmpty, "Injected blank #root detected as failure");
        } finally {
          await page.dispose();
        }
      });
    } else if (injectFailure === "occluded") {
      await step("UI-10 Negative fault check: occluded primary button must fail", async () => {
        const page = await createPage(browser, { width: 900, height: 620, initScript: buildMockTauriScript({ fixtureMode: "multi" }) });
        try {
          await page.goto(`${baseUrl}/`);
          await page.waitFor(`document.querySelector("#paper")`, { description: "ready" });
          await page.clickSelector('nav.studio-modes button[aria-label="上琴练曲"]');
          await page.waitFor(`document.querySelector(".practice-dock-scroll")`, { description: "dock ready" });
          await page.evaluate(`(() => {
            const shield = document.createElement("div");
            shield.style.cssText = "position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,0.2)";
            document.body.appendChild(shield);
          })()`);
          const clickable = await page.evaluate(`(() => {
            const btn = document.querySelector(".practice-dock-scroll");
            const r = btn.getBoundingClientRect();
            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return Boolean(hit && btn.contains(hit));
          })()`);
          assert.ok(clickable, "Injected occlusion over primary button detected as failure");
        } finally {
          await page.dispose();
        }
      });
    }

    await step("C8 Empty library: blank, cancelled file picker, lyrics, example and help re-entry", async () => {
      for (const path of ["blank", "file", "example"]) {
        const page = await createPage(browser, { width: 1240, height: 760, initScript: buildMockTauriScript({ fixtureMode: "empty" }) });
        try {
          await page.goto(baseUrl + "/");
          await page.waitFor('document.querySelector(".studio-welcome")', { description: "empty welcome" });
          if (path === "file") {
            await page.evaluate(`(() => {
              const file = document.querySelector("#file");
              file.onclick = e => { e.preventDefault(); window.__fileOpened = true; };
              [...document.querySelectorAll(".studio-welcome button")].find(b => b.textContent.includes("导入曲谱")).click();
              file.dispatchEvent(new Event("cancel", { bubbles: true }));
            })()`);
            assert.ok(await page.evaluate('window.__fileOpened && !window.__MOCK_TAURI_LOG__.some(x => /^(create_score|import_)/.test(x.cmd))'));
            await page.evaluate(`(() => {
              const file = document.querySelector("#file");
              const data = new DataTransfer();
              data.items.add(new File(["第一行歌词"], "首谱测试.txt"));
              file.files = data.files;
              file.dispatchEvent(new Event("change", { bubbles: true }));
            })()`);
          } else {
            await page.clickButtonText(path === "blank" ? "新建空白曲谱" : "打开示例");
          }
          await page.waitFor('!document.querySelector(".studio-welcome") && window.__MOCK_TAURI_LOG__.some(x => ["create_score","import_lyrics"].includes(x.cmd))', { description: "activated " + path });
          if (path === "blank") continue;
          await page.waitFor('document.querySelector("[data-lyric-slot]")', { description: "editable lyrics" });
          const title = path === "example" ? "我的第一首谱" : "首谱测试";
          assert.ok(await page.evaluate('document.body.innerText.includes(' + JSON.stringify(title) + ')'));
          if (path !== "example") continue;
          for (let i = 0; i < 2; i++) {
            await page.clickButtonText("快捷键");
            await page.waitFor('document.querySelector("dialog[open] summary")', { description: "first score help" });
            await page.evaluate('document.querySelector("dialog[open] summary").click()');
            assert.ok(await page.evaluate('document.querySelector("dialog[open] details[open]").innerText.includes("自动保存")'));
            await page.pressKey("Escape");
            await page.waitFor('!document.querySelector("dialog[open]")', { description: "close help" });
          }
          const openPicker = async (index, key) => {
            await page.evaluate('(() => { const el = document.querySelectorAll("[data-lyric-slot]")[' + index + ']; el.focus(); el.dispatchEvent(new KeyboardEvent("keydown",{key:"' + key + '",bubbles:true,cancelable:true})); })()');
            await page.waitFor('document.querySelector("[aria-label=谱面和弦名称]")?.value === "' + key + '"', { description: "picker " + key });
          };
          await openPicker(0, "C");
          await page.evaluate('window.__holdChord = true');
          await page.evaluate('document.querySelector("form[aria-label=谱面和弦]").requestSubmit()');
          await page.waitFor('!!window.__releaseChord', { description: "first submit pending" });
          await openPicker(1, "G");
          await page.evaluate('window.__holdChord = false; window.__releaseChord()');
          await page.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');
          assert.ok(await page.evaluate('document.activeElement?.value === "G"'), "late reply must preserve next picker focus and draft");
          await page.pressKey("Escape");
          const chord = 'document.querySelector("[data-chord-primary][tabindex=\\"0\\"]:not([data-needs-fingering])")';
          await page.waitFor(chord, { description: "first chord saved" });
          await page.evaluate(chord + ".focus()");
          await page.pressKey("Enter", { text: "\r" });
          await page.waitFor('document.querySelector("form[aria-label=谱面和弦]")?.innerText.includes("E 型")', { description: "voicing options" });
          await page.clickButtonText("E 型", { rootSelector: "form[aria-label=谱面和弦]" });
          await page.clickButtonText("试听当前把位");
          await page.evaluate('document.querySelector("form[aria-label=谱面和弦]").requestSubmit()');
          await page.waitFor('!document.querySelector("form[aria-label=谱面和弦]") && window.__MOCK_TAURI_LOG__.some(x=>x.cmd==="audition_score_chord")', { description: "voicing audition and save" });
          await page.evaluate(`(() => {
            const file = document.querySelector("#file");
            const data = new DataTransfer();
            data.items.add(new File(["切曲验证"], "第二份谱.txt"));
            file.files = data.files;
            file.dispatchEvent(new Event("change", { bubbles: true }));
          })()`);
          await page.waitFor('document.body.innerText.includes("第二份谱") && !document.querySelector("[data-chord-line]")', { description: "switched to second score" });
          await page.clickButtonText("我的第一首谱", { rootSelector: "#studio-library" });
          await page.waitFor(chord, { description: "saved chord after reopening" });
          await page.clickButtonText("导出");
          const jsonItem = 'Array.from(document.querySelectorAll("[role=menuitem]")).find(x=>x.textContent.includes("导出 .xianpu.json"))';
          await page.waitFor(jsonItem, { description: "JSON export item" });
          await page.evaluate(jsonItem + ".click()");
          await page.waitFor('window.__MOCK_TAURI_LOG__.some(x=>x.cmd==="plugin:fs|write_file")', { description: "JSON written to mock filesystem" });
          const exported = await page.evaluate('JSON.parse(new TextDecoder().decode(new Uint8Array(window.__MOCK_TAURI_LOG__.find(x=>x.cmd==="plugin:fs|write_file").args)))');
          assert.equal(exported.Lines[0].Chords[0].ShapeId, "c-barre");
          assert.equal(exported.Title, title);
        } finally { await page.dispose(); }
      }
    });

    await step("C1 Compose efficiency & correction matrix (8-bar flow, 0 focus loss, IME/dual/EOL/AltLyrics/move/undo/redo/reopen/fail)", async () => {
      const page = await createPage(browser, { width: 1280, height: 820, initScript: buildMockTauriScript({ fixtureMode: "multi" }) });
      try {
        await page.goto(`${baseUrl}/`);
        await page.waitFor(`document.querySelector('[data-lyric-slot][data-line="0"]')`, { description: "compose slots ready" });
        const report = await page.evaluate(`(async () => {
          const nextFrame = () => new Promise(r => requestAnimationFrame(() => r()));
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
          const waitUntil = async (fn, msg, ms = 4000) => {
            const dl = performance.now() + ms;
            while (performance.now() < dl) { const v = fn(); if (v) return v; await nextFrame(); }
            throw new Error("Timeout: " + msg);
          };

          // 1. C1-1: 8-bar continuous keyboard chord entry (A-G -> Shift+Enter advance + R repeat last chord), track focus losses.
          let focusLosses = 0;
          let actions = 0;
          const t0 = performance.now();
          const startSlot = document.querySelector('[data-lyric-slot][data-line="1"][data-position="0"]');
          startSlot.scrollIntoView({ block: "center" });
          startSlot.focus();
          await nextFrame();
          const sequence = [
            { kind: "type", seed: "C", full: "C" },
            { kind: "repeat" },
            { kind: "type", seed: "G", full: "G" },
            { kind: "repeat" },
            { kind: "type", seed: "A", full: "Am" },
            { kind: "repeat" },
            { kind: "type", seed: "F", full: "F" },
            { kind: "repeat" },
          ];
          for (let i = 0; i < sequence.length; i++) {
            const active = document.activeElement;
            if (!active || !active.matches("[data-lyric-slot]")) focusLosses += 1;
            const step = sequence[i];
            if (step.kind === "type") {
              active.dispatchEvent(new KeyboardEvent("keydown", { key: step.seed, bubbles: true, cancelable: true }));
              actions += 1;
              const form = await waitUntil(() => document.querySelector('form[aria-label="谱面和弦"]'), "picker open " + i);
              const input = form.querySelector('input[aria-label="谱面和弦名称"]');
              if (step.full !== step.seed) {
                setter.call(input, step.full);
                input.dispatchEvent(new Event("input", { bubbles: true }));
                await nextFrame();
              }
              input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true }));
              actions += 1;
              await waitUntil(() => !document.querySelector('form[aria-label="谱面和弦"]'), "picker close " + i);
              await nextFrame();
            } else {
              active.dispatchEvent(new KeyboardEvent("keydown", { key: "r", bubbles: true, cancelable: true }));
              actions += 1;
              await nextFrame(); await nextFrame();
              // Advance 1 slot with ArrowRight
              document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
              actions += 1;
              await nextFrame();
            }
            if (!document.activeElement?.matches("[data-lyric-slot]")) focusLosses += 1;
          }
          const flowMs = Math.round(performance.now() - t0);

          // 2. C1-2: IME composition Enter must NOT close inline lyric overlay, and save-failure preserves draft + position!
          const line2Slot = document.querySelector('[data-lyric-slot][data-line="2"][data-position="0"]');
          line2Slot.scrollIntoView({ block: "center" });
          line2Slot.focus();
          line2Slot.dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true, cancelable: true }));
          const lyricInput = await waitUntil(() => document.querySelector('input[aria-label="原位歌词"]'), "lyric overlay open");
          setter.call(lyricInput, "中文输入法未提交草稿");
          lyricInput.dispatchEvent(new Event("input", { bubbles: true }));
          await nextFrame();
          lyricInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true }));
          await nextFrame();
          if (!document.querySelector('input[aria-label="原位歌词"]')) throw new Error("IME Enter closed lyric overlay prematurely");
          window.__MOCK_FAULT_CONFIG__.failNextEditCount = 1;
          lyricInput.closest("form").requestSubmit();
          await nextFrame(); await nextFrame();
          const stillInput = document.querySelector('input[aria-label="原位歌词"]');
          if (!stillInput || stillInput.value !== "中文输入法未提交草稿") throw new Error("Save failure lost lyric draft");
          // Retry save succeeds cleanly
          stillInput.closest("form").requestSubmit();
          await waitUntil(() => !document.querySelector('input[aria-label="原位歌词"]'), "lyric saved on retry");
          await nextFrame();

          // 3. C1-2: Dual same-char (BeforeChar=true + BeforeChar=false) & end-of-line chord + voicing + toggleBefore + undo/redo + switch/reopen!
          const line3Slots = Array.from(document.querySelectorAll('[data-lyric-slot][data-line="3"]'));
          const eolSlot = line3Slots[line3Slots.length - 1];
          eolSlot.scrollIntoView({ block: "center" });
          eolSlot.click();
          const eolForm = await waitUntil(() => document.querySelector('form[aria-label="谱面和弦"]'), "eol picker");
          const eolInput = eolForm.querySelector('input[aria-label="谱面和弦名称"]');
          setter.call(eolInput, "Dm7");
          eolInput.dispatchEvent(new Event("input", { bubbles: true }));
          await nextFrame();
          eolForm.requestSubmit();
          await waitUntil(() => !document.querySelector('form[aria-label="谱面和弦"]'), "eol chord saved");
          await nextFrame();

          // Insert BeforeChar=true chord on line 3 pos 0 alongside existing/on-char chord
          const pos0Slot = document.querySelector('[data-lyric-slot][data-line="3"][data-position="0"]');
          pos0Slot.click();
          const beforeForm = await waitUntil(() => document.querySelector('form[aria-label="谱面和弦"]'), "before picker");
          const beforeCb = beforeForm.querySelector('input[type="checkbox"]');
          if (beforeCb && !beforeCb.checked) beforeCb.click();
          const beforeInput = beforeForm.querySelector('input[aria-label="谱面和弦名称"]');
          setter.call(beforeInput, "Em7");
          beforeInput.dispatchEvent(new Event("input", { bubbles: true }));
          await nextFrame();
          beforeForm.requestSubmit();
          await waitUntil(() => !document.querySelector('form[aria-label="谱面和弦"]'), "before chord saved");
          await nextFrame();

          // Verify chord save-failure preserves picker draft & stays open
          pos0Slot.click();
          const failForm = await waitUntil(() => document.querySelector('form[aria-label="谱面和弦"]'), "fail picker");
          const failInput = failForm.querySelector('input[aria-label="谱面和弦名称"]');
          setter.call(failInput, "Cmaj9");
          failInput.dispatchEvent(new Event("input", { bubbles: true }));
          await nextFrame();
          window.__MOCK_FAULT_CONFIG__.failNextEditCount = 1;
          failForm.requestSubmit();
          await nextFrame(); await nextFrame();
          const preservedInput = document.querySelector('form[aria-label="谱面和弦"] input[aria-label="谱面和弦名称"]');
          if (!preservedInput || preservedInput.value !== "Cmaj9") throw new Error("Chord save failure lost picker draft");
          document.querySelector('form[aria-label="谱面和弦"]').dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
          await waitUntil(() => !document.querySelector('form[aria-label="谱面和弦"]'), "picker escaped");

          // Undo & Redo via Ctrl+Z / Ctrl+Y then switch song & reopen
          document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }));
          await nextFrame(); await nextFrame();
          document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "y", ctrlKey: true, bubbles: true, cancelable: true }));
          await nextFrame(); await nextFrame();
          const beforeSwitchChords = Array.from(document.querySelectorAll('[data-chord-line="3"]')).map(el => el.getAttribute("aria-label") + "@" + el.dataset.chordPosition);
          return { focusLosses, actions, flowMs, beforeSwitchChords };
        })()`);
        assert.equal(report.focusLosses, 0, `C1-1 8-bar flow had ${report.focusLosses} focus losses`);
        assert.ok(report.beforeSwitchChords.some((c) => c.startsWith("Dm7 ")), "end-of-line chord Dm7 persisted after undo/redo");
        assert.ok(report.beforeSwitchChords.some((c) => c.startsWith("Em7 ")), "BeforeChar chord Em7 persisted after undo/redo");
        // Switch away to Song 2 and reopen Song 1 -> exact chord & lyric parity!
        await page.clickButtonText("海阔天空", { rootSelector: "#studio-library" });
        await page.waitFor(`document.querySelector("#score")?.getAttribute("aria-label")?.includes("海阔天空")`, { description: "switched to song 2" });
        await page.clickButtonText("晴天", { rootSelector: "#studio-library" });
        await page.waitFor(`document.querySelector("#score")?.getAttribute("aria-label")?.includes("晴天")`, { description: "reopened song 1" });
        const afterReopenChords = await page.evaluate(`Array.from(document.querySelectorAll('[data-chord-line="3"]')).map(el => el.getAttribute("aria-label") + "@" + el.dataset.chordPosition)`);
        assert.deepEqual(afterReopenChords, report.beforeSwitchChords, "C1-2 chords/anchors must survive switch & reopen identically");
        assert.deepEqual(page.exceptions, []);
      } finally {
        await page.dispose();
      }
    });

    await step("C7 Mobile narrow last-line editing & layout switches (390x664 / 390x420 soft keyboard, scroll stability, portrait/landscape/tablet)", async () => {
      const page = await createPage(browser, { width: 390, height: 664, initScript: buildMockTauriScript({ fixtureMode: "multi" }) });
      try {
        await page.goto(`${baseUrl}/`);
        await page.waitFor(`document.querySelector('[data-lyric-slot]')`, { description: "mobile narrow slots ready" });
        // 1. Scroll to the LAST line of the multi-line score
        const lastEdit = await page.evaluate(`(async () => {
          const nextFrame = () => new Promise(r => requestAnimationFrame(() => r()));
          const waitUntil = async (fn, msg, ms = 4000) => {
            const dl = performance.now() + ms;
            while (performance.now() < dl) { const v = fn(); if (v) return v; await nextFrame(); }
            throw new Error("Timeout: " + msg);
          };
          const main = document.querySelector("main");
          const allSlots = Array.from(document.querySelectorAll("[data-lyric-slot]"));
          const lastLine = Math.max(...allSlots.map(el => Number(el.dataset.line)));
          const lastSlot = document.querySelector('[data-lyric-slot][data-line="' + lastLine + '"][data-position="0"]');
          lastSlot.scrollIntoView({ block: "end" });
          await nextFrame(); await nextFrame();
          const scrollBefore = main.scrollTop;

          // Edit lyric on last line (should render inside modal dialog, 100% inside 390x664 viewport)
          lastSlot.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
          const lyricInput = await waitUntil(() => document.querySelector('input[aria-label="原位歌词"]'), "last-line lyric input");
          const saveBtn = lyricInput.closest("form").querySelector('button[type="submit"]');
          const rIn = lyricInput.getBoundingClientRect();
          const rBtn = saveBtn.getBoundingClientRect();
          const lyricVisible664 = rIn.top >= 0 && rIn.bottom <= window.innerHeight && rBtn.top >= 0 && rBtn.bottom <= window.innerHeight && rBtn.right <= window.innerWidth;
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
          setter.call(lyricInput, "末行窄屏编辑测试句");
          lyricInput.dispatchEvent(new Event("input", { bubbles: true }));
          await nextFrame();
          lyricInput.closest("form").requestSubmit();
          await waitUntil(() => !document.querySelector('input[aria-label="原位歌词"]'), "last-line lyric saved");
          await nextFrame(); await nextFrame();
          const scrollAfterLyric = main.scrollTop;

          // Open chord picker on last line
          const lastSlotAfter = document.querySelector('[data-lyric-slot][data-line="' + lastLine + '"][data-position="0"]');
          lastSlotAfter.click();
          const chordForm = await waitUntil(() => document.querySelector('form[aria-label="谱面和弦"]'), "last-line chord picker");
          const chordInput = chordForm.querySelector('input[aria-label="谱面和弦名称"]');
          const chordBtn = chordForm.querySelector('button[type="submit"]');
          const crIn = chordInput.getBoundingClientRect();
          const crBtn = chordBtn.getBoundingClientRect();
          const chordVisible664 = crIn.top >= 0 && crIn.bottom <= window.innerHeight && crBtn.bottom <= window.innerHeight && crBtn.right <= window.innerWidth;
          return { lastLine, scrollBefore, scrollAfterLyric, lyricVisible664, chordVisible664 };
        })()`);
        assert.ok(lastEdit.lyricVisible664, "C7-1 last-line lyric input & save button must fit inside 390x664");
        assert.ok(lastEdit.chordVisible664, "C7-1 last-line chord picker input & submit must fit inside 390x664");
        assert.ok(Math.abs(lastEdit.scrollAfterLyric - lastEdit.scrollBefore) <= 120, `C7-1 scroll jumped unexpectedly after last-line lyric save (${lastEdit.scrollBefore} -> ${lastEdit.scrollAfterLyric})`);

        // 2. Simulate soft keyboard popping up while last-line chord picker is open (390x664 -> 390x420)!
        await page.setViewport(390, 420);
        const keyboardRes = await page.evaluate(`(async () => {
          const nextFrame = () => new Promise(r => requestAnimationFrame(() => r()));
          await nextFrame(); await nextFrame();
          const form = document.querySelector('form[aria-label="谱面和弦"]');
          if (!form) return { survivedKeyboard: false };
          const input = form.querySelector('input[aria-label="谱面和弦名称"]');
          const submit = form.querySelector('button[type="submit"]');
          const ri = input.getBoundingClientRect();
          const rs = submit.getBoundingClientRect();
          const visible420 = ri.top >= 0 && ri.bottom <= 420 && rs.top >= 0 && rs.bottom <= 420 && rs.right <= 390;
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
          setter.call(input, "Am7");
          input.dispatchEvent(new Event("input", { bubbles: true }));
          await nextFrame();
          form.requestSubmit();
          const dl = performance.now() + 3000;
          while (performance.now() < dl && document.querySelector('form[aria-label="谱面和弦"]')) await nextFrame();
          return { survivedKeyboard: true, visible420, closed: !document.querySelector('form[aria-label="谱面和弦"]') };
        })()`);
        assert.equal(keyboardRes.survivedKeyboard, true, "C7-1 chord picker must NOT vanish when soft keyboard shrinks viewport to 390x420");
        assert.equal(keyboardRes.visible420, true, "C7-1 chord input & submit must remain visible inside 390x420 soft-keyboard viewport");
        assert.equal(keyboardRes.closed, true, "C7-1 chord insert on last line must confirm & close cleanly");

        // 3. C7-3 Layout switches: portrait (390x844) -> landscape (844x390) -> tablet split (768x640) -> wide (1240x760)
        // Verify active song & practice dock stay intact without remounting/losing state!
        await page.setViewport(390, 844);
        await page.setViewport(844, 390);
        await page.setViewport(768, 640);
        await page.setViewport(1240, 760);
        const afterResizeTitle = await page.evaluate(`document.querySelector("#score")?.getAttribute("aria-label") || ""`);
        assert.ok(afterResizeTitle.includes("晴天"), "C7-3 active song must remain intact across portrait/landscape/tablet/wide switches");
        assert.deepEqual(page.exceptions, []);
      } finally {
        await page.dispose();
      }
    });

    // ------------------------------------------------------------------
    // C5: Practice hard-passage loop, fullscreen & dock collapse preservation
    // ------------------------------------------------------------------
    await step("C5 Practice hard-passage loop, fullscreen & dock collapse preservation, and segment recovery", async () => {
      const page = await createPage(browser, { width: 1240, height: 760, initScript: buildMockTauriScript({ fixtureMode: "backing", theme: "light" }) });
      try {
        await page.goto(`${baseUrl}/`);
        await page.waitFor(`document.querySelector("#paper")`, { description: "C5 backing score loaded" });
        await page.clickSelector('nav.studio-modes button[aria-label="上琴练曲"]');
        await page.waitFor(`document.querySelectorAll(".score-playhead .score-bar-hit").length >= 2`, {
          description: "C5 ScorePlayhead bar hitboxes rendered",
        });

        // 1. Select 2 bars on score (click bar 0, Shift+click bar 1) -> AB loop set
        await page.evaluate(`(() => {
          const bars = document.querySelectorAll(".score-playhead .score-bar-hit");
          bars[0].click();
          bars[1].dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: true }));
        })()`);
        await page.waitFor(`document.querySelector('.practice-backing-loop[data-loop-active]')`, {
          description: "C5 2-bar A-B loop activated from score selection",
        });

        // 2. Slow speed to 0.75x
        await page.clickSelector("#backing-speed");
        await page.waitFor(`Array.from(document.querySelectorAll('[data-dock-popover="nonmodal"] button')).some(b => b.textContent?.trim() === "0.75x")`, {
          description: "C5 speed popover opened",
        });
        await page.clickButtonText("0.75x", { rootSelector: '[data-dock-popover="nonmodal"]' });
        await page.waitFor(`document.querySelector("#backing-speed")?.textContent?.includes("0.75x") && !document.querySelector("#backing-play")?.disabled`, {
          description: "C5 speed lowered to 0.75x",
        });
        await page.pressKey("Escape");
        await page.waitFor(`!document.querySelector('[data-dock-popover="nonmodal"]')`, {
          description: "C5 speed popover closed",
        });

        // 3. Start playback & verify position inside loop, then toggle fullscreen + collapse bottom dock!
        await page.clickSelector("#backing-play");
        await page.waitFor(`document.querySelector("#backing-play")?.textContent?.includes("暂停伴奏")`, {
          description: "C5 backing started playing inside 2-bar loop",
        });
        const startsBeforeToggle = await page.evaluate(`window.__MOCK_TAURI_LOG__.filter(x => x.cmd === "start_backing").length`);

        await page.clickSelector('.practice-dock button[aria-label="全屏看谱"]');
        await page.waitFor(`document.querySelector("header.studio-header")?.hidden === true`, {
          description: "C5 entered practice fullscreen",
        });
        await page.clickSelector('.practice-dock button[aria-label="收起练琴底栏"]');
        await page.waitFor(`document.querySelector('.practice-dock[data-dock-collapsed="true"]')`, {
          description: "C5 collapsed practice bottom dock",
        });

        // Expand dock & exit fullscreen -> assert loop, 0.75x speed, and active playback were NOT lost or remounted!
        await page.clickSelector('.practice-dock button[aria-label="展开练琴底栏"]');
        await page.waitFor(`!document.querySelector('.practice-dock[data-dock-collapsed="true"]')`, {
          description: "C5 expanded practice bottom dock",
        });
        await page.clickSelector('.practice-dock button[aria-label="退出全屏"]');
        await page.waitFor(`document.querySelector("header.studio-header")?.hidden === false`, {
          description: "C5 exited practice fullscreen",
        });

        const preserved = await page.evaluate(`({
          speedText: document.querySelector("#backing-speed")?.textContent?.trim() || "",
          playText: document.querySelector("#backing-play")?.textContent?.trim() || "",
          loopActive: Boolean(document.querySelector(".practice-backing-loop[data-loop-active]")),
          starts: window.__MOCK_TAURI_LOG__.filter(x => x.cmd === "start_backing").length,
          stops: window.__MOCK_TAURI_LOG__.filter(x => x.cmd === "stop_backing").length,
        })`);
        assert.ok(preserved.speedText.includes("0.75x"), `C5 speed must remain 0.75x after fullscreen/dock toggle, got ${preserved.speedText}`);
        assert.ok(preserved.playText.includes("暂停伴奏"), `C5 playback must stay active after fullscreen/dock toggle, got ${preserved.playText}`);
        assert.equal(preserved.loopActive, true, "C5 A-B loop selection must stay active after fullscreen/dock toggle");
        assert.equal(preserved.starts, startsBeforeToggle, "C5 fullscreen & dock collapse must NOT restart backing playback");
        assert.equal(preserved.stops, 0, "C5 fullscreen & dock collapse must NOT unmount Backing or stop playback");

        // 4. Restore 1.00x speed & clear A-B loop
        await page.clickSelector("#backing-speed");
        await page.waitFor(`Array.from(document.querySelectorAll('[data-dock-popover="nonmodal"] button')).some(b => b.textContent?.trim() === "1.00x")`, {
          description: "C5 speed popover opened to restore 1.00x",
        });
        await page.clickButtonText("1.00x", { rootSelector: '[data-dock-popover="nonmodal"]' });
        await page.waitFor(`document.querySelector("#backing-speed")?.textContent?.includes("1.00x")`, {
          description: "C5 speed restored to 1.00x",
        });
        await page.clickSelector('.practice-backing-loop button[aria-label="清除 A–B 循环"]');
        await page.waitFor(`!document.querySelector(".practice-backing-loop[data-loop-active]")`, {
          description: "C5 A-B loop cleared cleanly",
        });
        assert.deepEqual(page.exceptions, []);
      } finally {
        await page.dispose();
      }
    });

    // ------------------------------------------------------------------
    // C6: Library combined filters, duplicate titles, keyboard nav, scroll restore & rapid search
    // ------------------------------------------------------------------
    await step("C6 Library combined filters, duplicate titles, keyboard nav, scroll restore & latest-only search", async () => {
      const page = await createPage(browser, { width: 1240, height: 760, initScript: buildMockTauriScript({ fixtureMode: "library", theme: "light" }) });
      try {
        await page.goto(`${baseUrl}/`);
        await page.waitFor(`document.querySelectorAll("#library-results .studio-library-row").length >= 30`, {
          description: "C6 library rows rendered",
        });

        // 1. Combined filters: Favorites + Backing + Category ("弹唱")
        await page.clickButtonText("收藏", { rootSelector: "#studio-library" });
        await page.clickButtonText("伴奏", { rootSelector: "#studio-library" });
        await page.clickSelector('#studio-library button[aria-label="按分类筛选或管理分类"]');
        await page.waitFor(`Array.from(document.querySelectorAll('[role="menuitem"]')).some(el => el.textContent?.includes("弹唱"))`, {
          description: "C6 category dropdown opened",
        });
        await page.evaluate(`Array.from(document.querySelectorAll('[role="menuitem"]')).find(el => el.textContent?.includes("弹唱"))?.click()`);
        await page.waitFor(`document.querySelector('#studio-library button[aria-label="按分类筛选或管理分类"]')?.textContent?.includes("弹唱")`, {
          description: "C6 category 弹唱 selected while keeping Favorites & Backing active",
        });
        const combinedBeforeQuery = await page.evaluate(`({
          favPressed: Array.from(document.querySelectorAll("#studio-library button")).find(b => b.textContent?.includes("收藏"))?.getAttribute("aria-pressed"),
          backPressed: Array.from(document.querySelectorAll("#studio-library button")).find(b => b.textContent?.includes("伴奏"))?.getAttribute("aria-pressed"),
          titles: Array.from(document.querySelectorAll("#library-results .studio-library-row")).map(r => r.textContent || ""),
        })`);
        assert.equal(combinedBeforeQuery.favPressed, "true", "C6 selecting Category must NOT clear Favorites filter");
        assert.equal(combinedBeforeQuery.backPressed, "true", "C6 selecting Category must NOT clear Backing filter");
        assert.ok(combinedBeforeQuery.titles.some(t => t.includes("晴天") && t.includes("周杰伦")), "C6 combined filter must include 晴天 · 周杰伦");
        assert.ok(combinedBeforeQuery.titles.every(t => t.includes("弹唱")), "C6 combined filter must only include 弹唱 songs");

        // 2. Clear filters -> all 36 songs restored, open second duplicate-title song, verify Recent dropdown disambiguation
        await page.clickButtonText("全部", { rootSelector: "#studio-library" });
        await page.waitFor(`document.querySelectorAll("#library-results .studio-library-row").length === 36`, {
          description: "C6 clearing filters restored all 36 songs",
        });
        await page.evaluate(`Array.from(document.querySelectorAll("#library-results .studio-library-row")).find(el => el.textContent?.includes("指弹改编"))?.click()`);
        await page.waitFor(`document.querySelector('#library-results .studio-library-row[aria-current="true"]')?.textContent?.includes("指弹改编")`, {
          description: "C6 opened second duplicate-title song",
        });
        await page.clickSelector('#studio-library button[aria-label="最近打开的曲谱"]');
        await page.waitFor(`document.querySelectorAll('[role="menuitem"]').length >= 2`, {
          description: "C6 recent dropdown opened",
        });
        const recentTexts = await page.evaluate(`Array.from(document.querySelectorAll('[role="menuitem"]')).map(el => el.textContent?.trim() || "")`);
        assert.ok(recentTexts.some(t => t.includes("晴天") && t.includes("周杰伦")), `C6 recent dropdown should disambiguate duplicate title 1, got ${JSON.stringify(recentTexts)}`);
        assert.ok(recentTexts.some(t => t.includes("晴天") && t.includes("指弹改编")), `C6 recent dropdown should disambiguate duplicate title 2, got ${JSON.stringify(recentTexts)}`);
        await page.pressKey("Escape");

        // 3. Keyboard navigation (ArrowDown from #library-query -> list, End -> last)
        await page.clickSelector("#library-query");
        await page.pressKey("ArrowDown");
        await page.pressKey("End");
        const navFocus = await page.evaluate(`(() => {
          const rows = Array.from(document.querySelectorAll("#library-results .studio-library-row"));
          return { lastFocused: document.activeElement === rows[rows.length - 1], scrollTop: document.getElementById("library-results")?.scrollTop || 0 };
        })()`);
        assert.equal(navFocus.lastFocused, true, "C6 End key must move focus to last library row");
        assert.ok(navFocus.scrollTop > 100, `C6 End key must scroll library list down (got scrollTop=${navFocus.scrollTop})`);

        // 4. Scroll position restoration across mode switch (Compose -> Practice -> Compose)
        const savedScrollTop = navFocus.scrollTop;
        await page.clickSelector('nav.studio-modes button[aria-label="上琴练曲"]');
        await page.waitFor(`!document.querySelector("#studio-library")`, { description: "C6 entered Practice mode" });
        await page.clickSelector('nav.studio-modes button[aria-label="写谱编曲"]');
        await page.waitFor(`document.querySelector("#library-results")`, { description: "C6 returned to Compose mode" });
        const restoredScrollTop = await page.evaluate(`document.getElementById("library-results")?.scrollTop || 0`);
        assert.ok(Math.abs(restoredScrollTop - savedScrollTop) <= 8, `C6 returning to library must restore scrollTop (${savedScrollTop} -> ${restoredScrollTop})`);

        // 5. Rapid consecutive search with out-of-order IPC responses: ONLY latest query result may display!
        await page.evaluate(`(async () => {
          window.__MOCK_SEARCH_DELAY__ = { "海阔": 320, "晴天": 10 };
          const input = document.getElementById("library-query");
          const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
          setVal.call(input, "海阔");
          input.dispatchEvent(new Event("input", { bubbles: true }));
          await new Promise(r => setTimeout(r, 200));
          setVal.call(input, "晴天");
          input.dispatchEvent(new Event("input", { bubbles: true }));
        })()`);
        await page.waitFor(`(() => {
          const rows = Array.from(document.querySelectorAll("#library-results .studio-library-row"));
          return rows.length === 3 && rows.every(r => r.textContent?.includes("晴天"));
        })()`, { description: "C6 latest search 晴天 rendered" });
        await new Promise((resolve) => setTimeout(resolve, 420));
        const afterStaleTitles = await page.evaluate(`Array.from(document.querySelectorAll("#library-results .studio-library-row")).map(r => r.textContent || "")`);
        assert.equal(afterStaleTitles.length, 3, "C6 stale slow search response must NOT overwrite latest search");
        assert.ok(afterStaleTitles.every(t => t.includes("晴天")), "C6 only latest query 晴天 rows may be shown");
        assert.deepEqual(page.exceptions, []);
      } finally {
        await page.dispose();
      }
    });

    await step("A5 Browser canvas: PNG roundtrip and static A4 page pixels", async () => {
      const app = path.dirname(distDir);
      const { buildSync } = createRequire(path.join(app, "package.json"))("esbuild");
      const bundle = buildSync({
        entryPoints: [path.join(app, "tests/static-export-browser.ts")],
        platform: "browser", format: "iife", globalName: "staticExport",
        bundle: true, write: false, minify: true,
      });
      const page = await createPage(browser);
      try {
        const result = await page.evaluate(bundle.outputFiles[0].text + "\nstaticExport.verifyStaticExport()");
        assert.ok(result.pages >= 2);
        if (process.env.XIANPU_TEST_PDF_PACKET) {
          fs.writeFileSync(process.env.XIANPU_TEST_PDF_PACKET, Buffer.from(result.packet, "base64"), { flag: "wx" });
        }
      } finally {
        await page.dispose();
      }
    });
    console.log(`\nUI_BROWSER_REGRESSION_PASS (${results.length} suites passed)`);
  } finally {
    await launched.close();
    await distServer.stop();
  }
}

runSuite().catch((error) => {
  console.error("\nUI_BROWSER_REGRESSION_FAIL:", error);
  process.exit(1);
});
