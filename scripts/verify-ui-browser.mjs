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
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i] === "--screenshots" && argv[i + 1]) {
    screenshotDir = path.resolve(argv[i + 1]);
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
      localStorage.setItem("stringnote.theme", ${JSON.stringify(theme)});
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
    if (fixtureMode === "multi") {
      songs.set("song-long", {
        id: "song-long",
        revision: 3,
        score: makeMultiPageScore(
          "song-long",
          "晴天·周杰伦 Acoustic Fingerpicking & Electric Solo 完整版（2026 修订）",
          "周杰伦 Jay Chou",
          "弹唱",
          false,
        ),
        backing: null,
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

    if (fixtureMode === "multi" && autoOpen) {
      try {
        localStorage.setItem("stringnote.recentLibrary", JSON.stringify([{ id: "song-long", title: songs.get("song-long").score.Title }]));
      } catch {}
    }

    let activeScoreId = null;
    let activeSeq = 0;
    let nextNewId = 1;
    let metronome = { playing: false, bpm: 80, beats: 4, tray_preset: false };
    let trayState = { metronomePlaying: false, metronomeBpm: 90, muted: false };
    let drillProgress = { sessions: [], legacy: { speeds: [], days: [], bests: [] } };
    let notebook = { cards: [] };
    const callbacks = new Map();
    const listeners = new Map();
    let nextCbId = 1;

    window.__MOCK_TAURI_LOG__ = [];
    window.__MOCK_TAURI_UNKNOWN__ = [];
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

      switch (cmd) {
        case "list_library_categories":
          if (catalogShouldFail) throw { code: "IO_READ_FAILED", message: "模拟曲库目录读取失败（磁盘不可访问）" };
          return categoryCounts();
        case "search_library":
          if (catalogShouldFail) throw { code: "IO_READ_FAILED", message: "模拟曲库目录读取失败（磁盘不可访问）" };
          return filteredRows(args);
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
          return [];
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
          return [];
        case "studio_tone_state":
          return false;
        case "detect_legacy_wpf_library":
          return null;
        case "score_chord_voicings": {
          const names = Array.isArray(args.names) ? args.names : [];
          const out = {};
          for (const name of names) {
            out[name] = { selected: 0, voicings: [{ frets: [null, 3, 2, 0, 1, 0], fingers: [0, 3, 2, 0, 1, 0], baseFret: 1 }] };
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
        case "load_notebook":
          return notebook;
        case "save_notebook":
          notebook = args.snapshot || notebook;
          return null;
        case "load_real_song_deck":
          return { songs: [] };
        case "save_real_song_deck":
          return null;
        case "stop_tab_preview":
        case "stop_backing":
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
        case "set_score_column_mode":
        case "set_score_chord_presentation":
        case "edit_score_details":
        case "edit_score_header": {
          const entry = songs.get(args.id);
          if (!entry) throw { code: "SCORE_NOT_FOUND", message: "曲谱不存在" };
          entry.revision += 1;
          return { ...entry, activated: true };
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

        // Resize to 800x600 with sidebar OPEN -> toolbar width < 640px -> Layout folded into "更多"
        await page.setViewport(800, 600);
        await page.waitFor(`document.querySelector('.compose-toolbar[data-compact-toolbar="true"]')`, {
          description: "compose toolbar enters compact mode at 800x600 with sidebar open",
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
